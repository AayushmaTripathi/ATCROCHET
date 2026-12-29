'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const { createApp } = require('../src/app');
const { openDatabase } = require('../src/db');
const { loadCatalog, validateCatalog } = require('../src/catalog');
const {
  MAX_QUANTITY_PER_OPTION,
  MAX_TOTAL_STEMS,
  quoteDesign,
  formatMoney,
} = require('../src/pricing');
const { calculateLiveQuote } = require('../public/js/pricing');
const {
  getShopToday,
  getEarliestDate,
  isValidIsoDate,
  validateOrderPayload,
  buildDesignUrl,
  parseDesignFromSearch,
  saveOrder,
} = require('../src/orders');
const { ValidationError } = require('../src/errors');
const { serializeJsonForHtml } = require('../src/layout');

const ROOT_DIR = path.join(__dirname, '..');

// Fixed clock: 2027-01-10 17:45 in Asia/Kathmandu (UTC+5:45).
const FIXED_NOW = new Date('2027-01-10T12:00:00.000Z');
const FIXTURE_EARLIEST = '2027-01-13';

function fixtureCatalogRaw() {
  return {
    currency: 'NPR',
    lead_time_days: 3,
    flowers: [
      { id: 'rose', name: 'Rose', unit_price: 150, colors: ['red', 'pink'] },
      { id: 'tulip', name: 'Tulip', unit_price: 120, colors: ['yellow', 'white'] },
    ],
    wrapping: { cost: 100, colors: ['kraft', 'white', 'black'] },
    ribbons: [
      { id: 'satin', name: 'Satin', cost: 50 },
      { id: 'organza', name: 'Organza', cost: 80 },
    ],
  };
}

// LIFO cleanup queue per test context so resources close in reverse order of creation
// (server -> SQLite db -> temp directory). One hook prevents an earlier hook's error
// from skipping later cleanup and leaving ports or file handles open.
const cleanupQueues = new WeakMap();

function onCleanup(t, fn) {
  let queue = cleanupQueues.get(t);
  if (!queue) {
    queue = [];
    cleanupQueues.set(t, queue);
    t.after(async () => {
      cleanupQueues.delete(t);
      const errors = [];
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        try {
          await queue[i]();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) {
        throw errors[0];
      }
    });
  }
  queue.push(fn);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouquet-phase1-'));
  onCleanup(t, () => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return dir;
}

function setupHarness(t, catalogOverrides = {}) {
  const dir = makeTempDir(t);
  const catalogRaw = { ...fixtureCatalogRaw(), ...catalogOverrides };
  const catalogPath = path.join(dir, 'catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify(catalogRaw, null, 2), 'utf8');

  const dbPath = path.join(dir, 'shop.sqlite');
  const db = openDatabase(dbPath);
  onCleanup(t, () => {
    if (db.isOpen) db.close();
  });

  const app = createApp({ db, catalogPath, now: () => FIXED_NOW });
  const server = app.listen(0, '127.0.0.1');
  onCleanup(t, async () => {
    const closed = new Promise((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
    await closed;
  });

  return new Promise((resolve, reject) => {
    server.once('listening', () => {
      resolve({
        dir,
        db,
        catalogPath,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
      });
    });
    server.once('error', reject);
  });
}

function validOrderPayload(overrides = {}) {
  return {
    design: {
      items: [
        { flowerId: 'rose', color: 'pink', quantity: 2 },
        { flowerId: 'tulip', color: 'yellow', quantity: 1 },
      ],
      wrappingColor: 'kraft',
      ribbonId: 'satin',
    },
    customer: {
      name: 'Sita Sharma',
      contact: '9812345678',
      dateNeeded: FIXTURE_EARLIEST,
      note: 'Please keep it pastel.',
      giftCardMessage: 'Happy birthday!',
    },
    ...overrides,
  };
}

function countOrders(db) {
  return db.prepare('SELECT COUNT(*) AS count FROM orders').get().count;
}

async function postOrder(baseUrl, body, options = {}) {
  const response = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...options.headers },
    body: options.rawBody !== undefined ? options.rawBody : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Some tests specifically check that responses are JSON.
  }
  return { response, text, json };
}

test('catalog validation accepts valid data and rejects malformed catalogs', () => {
  const raw = fixtureCatalogRaw();
  raw._note = 'Metadata is ignored';
  const catalog = validateCatalog(raw);
  assert.equal(catalog.flowers[0].unit_price, 150);
  assert.equal(catalog.wrapping.cost, 100);
  assert.equal(catalog.currency, 'NPR');

  const badCatalogs = [
    { ...fixtureCatalogRaw(), currency: 'npr' },
    { ...fixtureCatalogRaw(), lead_time_days: -1 },
    { ...fixtureCatalogRaw(), lead_time_days: 1.5 },
    (() => {
      const c = fixtureCatalogRaw();
      c.flowers[0].unit_price = -10;
      return c;
    })(),
    (() => {
      const c = fixtureCatalogRaw();
      c.flowers[0].unit_price = '150';
      return c;
    })(),
    (() => {
      const c = fixtureCatalogRaw();
      c.flowers[1].id = 'rose';
      return c;
    })(),
    (() => {
      const c = fixtureCatalogRaw();
      c.flowers[0].colors = [];
      return c;
    })(),
    (() => {
      const c = fixtureCatalogRaw();
      c.flowers[0].colors = ['red', 'red'];
      return c;
    })(),
    (() => {
      const c = fixtureCatalogRaw();
      c.ribbons[1].id = 'satin';
      return c;
    })(),
    (() => {
      const c = fixtureCatalogRaw();
      c.wrapping.cost = 10.5;
      return c;
    })(),
  ];

  for (const bad of badCatalogs) {
    assert.throws(() => validateCatalog(bad), /Invalid catalog/);
  }
});

test('loadCatalog re-reads prices from disk without restarting the server', (t) => {
  const dir = makeTempDir(t);
  const filePath = path.join(dir, 'catalog.json');
  fs.writeFileSync(filePath, JSON.stringify(fixtureCatalogRaw()), 'utf8');

  assert.equal(loadCatalog(filePath).flowers[0].unit_price, 150);

  const updated = fixtureCatalogRaw();
  updated.flowers[0].unit_price = 175;
  fs.writeFileSync(filePath, JSON.stringify(updated), 'utf8');
  assert.equal(loadCatalog(filePath).flowers[0].unit_price, 175);
});

test('pricing formula, flower-specific colors, and client/server math parity', () => {
  const catalog = validateCatalog(fixtureCatalogRaw());
  const design = {
    items: [
      { flowerId: 'rose', color: 'red', quantity: 2 },
      { flowerId: 'rose', color: 'pink', quantity: 3 },
      { flowerId: 'tulip', color: 'white', quantity: 1 },
    ],
    wrappingColor: 'black',
    ribbonId: 'organza',
  };

  // 2*150 + 3*150 + 1*120 = 870; + wrapping 100 + organza 80 = 1050.
  const serverQuote = quoteDesign(design, catalog);
  assert.equal(serverQuote.total, 1050);
  assert.equal(serverQuote.totalStems, 6);
  assert.equal(serverQuote.wrappingCost, 100);
  assert.equal(serverQuote.ribbonCost, 80);
  assert.equal(serverQuote.items.length, 3);

  const clientQuote = calculateLiveQuote(design, catalog);
  assert.deepEqual(clientQuote, serverQuote);

  // Wrapping and ribbon are added once even for a large bouquet.
  const bigDesign = {
    items: [{ flowerId: 'rose', color: 'pink', quantity: 20 }],
    wrappingColor: 'kraft',
    ribbonId: 'satin',
  };
  const bigQuote = quoteDesign(bigDesign, catalog);
  assert.equal(bigQuote.total, 20 * 150 + 100 + 50);
  assert.deepEqual(calculateLiveQuote(bigDesign, catalog), bigQuote);

  assert.equal(formatMoney(1250, 'NPR'), 'Rs. 1,250');
  assert.equal(formatMoney(1050, 'NPR'), 'Rs. 1,050');

  // Pseudo-randomized parity sweep across many combinations.
  let seed = 1234567;
  const nextRandom = (max) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % max;
  };

  for (let run = 0; run < 60; run += 1) {
    const items = [];
    for (const flower of catalog.flowers) {
      for (const color of flower.colors) {
        const qty = nextRandom(15);
        if (qty > 0) items.push({ flowerId: flower.id, color, quantity: qty });
      }
    }
    const randomDesign = {
      items,
      wrappingColor: catalog.wrapping.colors[nextRandom(catalog.wrapping.colors.length)],
      ribbonId: catalog.ribbons[nextRandom(catalog.ribbons.length)].id,
    };
    assert.deepEqual(calculateLiveQuote(randomDesign, catalog), quoteDesign(randomDesign, catalog));
  }
});

test('quoteDesign rejects unlisted options, wrong flower colors, and bad quantities', () => {
  const catalog = validateCatalog(fixtureCatalogRaw());

  const badDesigns = [
    { items: [{ flowerId: 'lily', color: 'white', quantity: 1 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'tulip', color: 'pink', quantity: 1 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'yellow', quantity: 1 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'red', quantity: '2' }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'red', quantity: 1.5 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'red', quantity: -3 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'red', quantity: 0 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'red', quantity: 31 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    {
      items: [
        { flowerId: 'rose', color: 'red', quantity: 1 },
        { flowerId: 'rose', color: 'red', quantity: 2 },
      ],
      wrappingColor: 'kraft',
      ribbonId: 'satin',
    },
    { items: [{ flowerId: 'rose', color: 'red', quantity: 30 }, { flowerId: 'rose', color: 'pink', quantity: 30 }, { flowerId: 'tulip', color: 'yellow', quantity: 30 }, { flowerId: 'tulip', color: 'white', quantity: 30 }], wrappingColor: 'kraft', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'red', quantity: 1 }], wrappingColor: 'purple', ribbonId: 'satin' },
    { items: [{ flowerId: 'rose', color: 'red', quantity: 1 }], wrappingColor: 'kraft', ribbonId: 'velvet' },
    null,
  ];

  for (const design of badDesigns) {
    assert.throws(
      () => quoteDesign(design, catalog),
      (error) => error instanceof ValidationError && Object.keys(error.fieldErrors).length > 0,
    );
  }
});

test('calendar date helpers and Asia/Kathmandu lead-time boundaries are exact', () => {
  assert.equal(isValidIsoDate('2027-02-28'), true);
  assert.equal(isValidIsoDate('2028-02-29'), true); // leap year
  assert.equal(isValidIsoDate('2027-02-29'), false);
  assert.equal(isValidIsoDate('2027-02-30'), false);
  assert.equal(isValidIsoDate('2027-13-01'), false);
  assert.equal(isValidIsoDate('2027/01/13'), false);
  assert.equal(isValidIsoDate('13-01-2027'), false);

  const catalog = validateCatalog(fixtureCatalogRaw());
  assert.equal(getShopToday(FIXED_NOW), '2027-01-10');
  assert.equal(getEarliestDate(catalog, FIXED_NOW), '2027-01-13');

  // 18:30 UTC is already 00:15 the next day in Kathmandu (UTC+5:45).
  const lateUtc = new Date('2027-01-10T18:30:00.000Z');
  assert.equal(getShopToday(lateUtc), '2027-01-11');
  assert.equal(getEarliestDate(catalog, lateUtc), '2027-01-14');
});

test('validateOrderPayload validates customer fields, lead time, and stem minimums', () => {
  const catalog = validateCatalog(fixtureCatalogRaw());
  const opts = { catalog, now: FIXED_NOW };

  // Valid order ignores spoofed client prices and trims strings.
  const spoofed = validOrderPayload();
  spoofed.total = 1;
  spoofed.design.total = 1;
  spoofed.design.items[0].unitPrice = 1;
  spoofed.customer.name = '  Sita Sharma  ';
  spoofed.customer.note = '  hello  ';
  const { customer, quote } = validateOrderPayload(spoofed, opts);
  assert.equal(quote.total, 570);
  assert.equal(customer.name, 'Sita Sharma');
  assert.equal(customer.note, 'hello');

  // Exact earliest date allowed; one day before rejected.
  assert.doesNotThrow(() => validateOrderPayload(validOrderPayload(), opts));

  const invalidCases = [
    { design: { ...validOrderPayload().design, items: [] }, field: 'design' },
    { customer: { ...validOrderPayload().customer, name: '   ' }, field: 'name' },
    { customer: { ...validOrderPayload().customer, name: 'a'.repeat(81) }, field: 'name' },
    { customer: { ...validOrderPayload().customer, contact: '' }, field: 'contact' },
    { customer: { ...validOrderPayload().customer, contact: 'ab' }, field: 'contact' },
    { customer: { ...validOrderPayload().customer, contact: 'hello world !@#' }, field: 'contact' },
    { customer: { ...validOrderPayload().customer, dateNeeded: '2027-01-12' }, field: 'dateNeeded' },
    { customer: { ...validOrderPayload().customer, dateNeeded: '2027-01-01' }, field: 'dateNeeded' },
    { customer: { ...validOrderPayload().customer, dateNeeded: '2027-02-30' }, field: 'dateNeeded' },
    { customer: { ...validOrderPayload().customer, note: 'x'.repeat(501) }, field: 'note' },
    { customer: { ...validOrderPayload().customer, giftCardMessage: 'g'.repeat(201) }, field: 'giftCardMessage' },
  ];

  for (const { field, ...partial } of invalidCases) {
    const payload = {
      design: partial.design || validOrderPayload().design,
      customer: partial.customer || validOrderPayload().customer,
    };
    assert.throws(
      () => validateOrderPayload(payload, opts),
      (error) => error instanceof ValidationError && Boolean(error.fieldErrors[field]),
      `Expected field error for ${field}`,
    );
  }

  // Social handles and international-style phones are accepted.
  for (const contact of ['+977 981-2345678', '@craftlover', 'craft.lover', 'https://instagram.com/craft.lover']) {
    const payload = validOrderPayload();
    payload.customer.contact = contact;
    assert.doesNotThrow(() => validateOrderPayload(payload, opts), `Expected contact to pass: ${contact}`);
  }

  // Optional text can be omitted.
  const minimal = validOrderPayload();
  delete minimal.customer.note;
  delete minimal.customer.giftCardMessage;
  const minimalResult = validateOrderPayload(minimal, opts);
  assert.equal(minimalResult.customer.note, '');
  assert.equal(minimalResult.customer.giftCardMessage, '');
});

test('reopen URLs round-trip design only and never contain private customer details', () => {
  const catalog = validateCatalog(fixtureCatalogRaw());
  const payload = validOrderPayload();
  payload.customer.name = 'UniquePrivateNameXYZ';
  payload.customer.contact = 'uniquehandle123';
  payload.customer.note = 'secret note text';
  payload.customer.giftCardMessage = 'secret gift message';

  const { quote } = validateOrderPayload(payload, { catalog, now: FIXED_NOW });
  const url = buildDesignUrl(quote);
  assert.ok(url.startsWith('/customize?design='));
  assert.doesNotMatch(url, /UniquePrivateNameXYZ|uniquehandle123|secret/i);

  const parsedUrl = new URL(url, 'http://localhost');
  const { design, hadInvalidInput } = parseDesignFromSearch(parsedUrl.searchParams, catalog);
  assert.equal(hadInvalidInput, false);
  assert.deepEqual(design.items, [
    { flowerId: 'rose', color: 'pink', quantity: 2 },
    { flowerId: 'tulip', color: 'yellow', quantity: 1 },
  ]);
  assert.equal(design.wrappingColor, 'kraft');
  assert.equal(design.ribbonId, 'satin');
  assert.equal(Object.hasOwn(design, 'customer'), false);
});

test('parseDesignFromSearch handles tampered or huge links safely and round-trips large designs', () => {
  // Larger synthetic catalog with 24 flower/color combinations to stress URL length.
  const bigCatalogRaw = fixtureCatalogRaw();
  for (let i = 0; i < 6; i += 1) {
    bigCatalogRaw.flowers.push({
      id: `flower${i}`,
      name: `Flower Number ${i}`,
      unit_price: 100 + i,
      colors: ['red', 'pink', 'yellow', 'white'],
    });
  }
  bigCatalogRaw.wrapping.colors = ['kraft', 'white', 'black', 'pastel-pink'];
  const bigCatalog = validateCatalog(bigCatalogRaw);

  const items = [];
  for (const flower of bigCatalog.flowers) {
    for (const color of flower.colors) {
      items.push({ flowerId: flower.id, color, quantity: 4 });
    }
  }
  for (const item of items) {
    item.quantity = 3; // 28 combinations * 3 = 84 stems, under the 100-stem cap
  }
  const bigQuote = quoteDesign({ items, wrappingColor: 'pastel-pink', ribbonId: 'organza' }, bigCatalog);
  const bigUrl = buildDesignUrl(bigQuote);
  const parsedBig = new URL(bigUrl, 'http://localhost');
  const resultBig = parseDesignFromSearch(parsedBig.searchParams, bigCatalog);
  assert.equal(resultBig.hadInvalidInput, false);
  assert.deepEqual(resultBig.design.items, items);
  assert.equal(resultBig.design.wrappingColor, 'pastel-pink');
  assert.equal(quoteDesign(resultBig.design, bigCatalog).total, bigQuote.total);

  const makeParams = (value, extra = []) => {
    const params = new URLSearchParams();
    params.append('design', value);
    for (const item of extra) params.append('design', item);
    return params;
  };

  const badInputs = [
    ['{not json', false],
    ['[]', false],
    [JSON.stringify({ items: 'nope', wrappingColor: 'kraft', ribbonId: 'satin' }), false],
    [JSON.stringify({ items: [{ flowerId: 'rose', color: '<script>alert(1)</script>', quantity: 1 }] }), false],
    [JSON.stringify({ items: [{ flowerId: 'rose', color: 'red', quantity: -4 }] }), false],
    [JSON.stringify({ items: [{ flowerId: 'rose', color: 'red', quantity: 999 }], wrappingColor: 'kraft', ribbonId: 'satin' }), false],
    [JSON.stringify({ items: [], wrappingColor: 'purple', ribbonId: 'satin' }), false],
    [JSON.stringify({ items: [], wrappingColor: 'kraft', ribbonId: 'unknown' }), false],
    ['{"a":1}', false],
    [`{"pad":"${'x'.repeat(9000)}"}`, false],
  ];

  for (const [rawValue] of badInputs) {
    const parsed = parseDesignFromSearch(makeParams(rawValue), bigCatalog);
    assert.equal(parsed.hadInvalidInput, true);
    assert.ok(Array.isArray(parsed.design.items));
    for (const item of parsed.design.items) {
      assert.ok(item.quantity >= 1 && item.quantity <= MAX_QUANTITY_PER_OPTION);
    }
  }

  // Duplicate design params and oversized item lists fall back safely.
  assert.equal(parseDesignFromSearch(makeParams('{}', ['{}']), bigCatalog).hadInvalidInput, true);

  const mixedDup = parseDesignFromSearch(makeParams(JSON.stringify({
    items: [
      { flowerId: 'rose', color: 'red', quantity: 2 },
      { flowerId: 'rose', color: 'red', quantity: 5 },
    ],
  })), bigCatalog);
  assert.equal(mixedDup.hadInvalidInput, true);
  assert.equal(mixedDup.design.items.length, 1);
  assert.equal(mixedDup.design.items[0].quantity, 2);
});

test('serializeJsonForHtml prevents script-tag breakout', () => {
  const serialized = serializeJsonForHtml({ x: '</script><script>alert("xss")</script>&\u2028' });
  assert.doesNotMatch(serialized, /<script|<\/script>/i);
  assert.deepEqual(JSON.parse(serialized), { x: '</script><script>alert("xss")</script>&\u2028' });
});

test('SQLite schema, idempotent upgrades, foreign keys, and unique constraints', (t) => {
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, 'existing.sqlite');
  const { DatabaseSync } = require('node:sqlite');

  // Simulate a Phase 0 database file that exists without business tables.
  const seedDb = new DatabaseSync(dbPath);
  seedDb.exec('CREATE TABLE phase0_marker (id INTEGER PRIMARY KEY, label TEXT); INSERT INTO phase0_marker (label) VALUES (\'keep-me\');');
  seedDb.close();

  const db = openDatabase(dbPath);
  try {
    assert.deepEqual({ ...db.prepare('SELECT label FROM phase0_marker').get() }, { label: 'keep-me' });
    assert.equal(db.prepare('PRAGMA foreign_keys;').get().foreign_keys, 1);
    assert.equal(countOrders(db), 0);

    const catalog = validateCatalog(fixtureCatalogRaw());
    const { customer, quote } = validateOrderPayload(validOrderPayload(), { catalog, now: FIXED_NOW });
    const saved = saveOrder(db, { customer, quote }, { now: () => FIXED_NOW });

    assert.match(saved.orderCode, /^ATC-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{7}$/);

    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(saved.id);
    assert.equal(row.status, 'new');
    assert.equal(row.total, 570);
    assert.equal(row.wrapping_cost, 100);
    assert.equal(row.ribbon_cost, 50);
    assert.equal(row.currency, 'NPR');
    assert.equal(row.date_needed, FIXTURE_EARLIEST);
    assert.equal(row.gift_card_message, 'Happy birthday!');

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(saved.id);
    assert.equal(items.length, 2);
    assert.equal(items[0].unit_price, 150);
    assert.equal(items[0].line_total, 300);
    assert.equal(items[1].unit_price, 120);
    assert.equal(items[1].line_total, 120);

    // Duplicate (flower_id, color) for the same order is blocked by UNIQUE constraint.
    assert.throws(() => {
      db.prepare(`
        INSERT INTO order_items (order_id, flower_id, flower_name, color, unit_price, quantity, line_total)
        VALUES (?, 'rose', 'Rose', 'pink', 150, 1, 150)
      `).run(saved.id);
    });

    // Reopening the same DB file runs schema init idempotently.
    const reopened = openDatabase(dbPath);
    assert.equal(countOrders(reopened), 1);
    reopened.close();

    // Foreign key cascade removes items with the order.
    db.prepare('DELETE FROM orders WHERE id = ?').run(saved.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM order_items WHERE order_id = ?').get(saved.id).count, 0);
  } finally {
    db.close();
  }
});

test('saveOrder rolls back atomically on mid-insert failure and retries order code collisions', (t) => {
  const dir = makeTempDir(t);
  const db = openDatabase(path.join(dir, 'rollback.sqlite'));
  onCleanup(t, () => {
    if (db.isOpen) db.close();
  });

  const catalog = validateCatalog(fixtureCatalogRaw());
  const { customer, quote } = validateOrderPayload(validOrderPayload(), { catalog, now: FIXED_NOW });

  // First insert a row with a code we will force to collide on the next saveOrder.
  db.prepare(`
    INSERT INTO orders (
      order_code, customer_name, contact, date_needed, note, gift_card_message,
      wrapping_color, wrapping_cost, ribbon_id, ribbon_name, ribbon_cost,
      currency, total, status, created_at
    ) VALUES ('ATC-AAAAAAA', 'Existing', '9800000000', ?, '', '', 'kraft', 100, 'satin', 'Satin', 50, 'NPR', 570, 'new', ?)
  `).run(FIXTURE_EARLIEST, FIXED_NOW.toISOString());

  // Force collision on first generated code ('AAAAAAA'), then allow random values.
  let randomCalls = 0;
  const collisionThenRandom = (max) => {
    randomCalls += 1;
    return randomCalls <= 7 ? 0 : (randomCalls * 7) % max;
  };

  // Force failure when inserting the second order item so the whole order must roll back.
  db.exec(`
    CREATE TRIGGER fail_second_item
    BEFORE INSERT ON order_items
    WHEN NEW.flower_id = 'tulip'
    BEGIN
      SELECT RAISE(ABORT, 'forced test failure');
    END;
  `);

  assert.throws(
    () => saveOrder(db, { customer, quote }, { now: () => FIXED_NOW, randomIntFn: collisionThenRandom }),
    /forced test failure/,
  );

  // Only the pre-seeded order exists; no partial new order or orphan items remain.
  assert.equal(countOrders(db), 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM order_items').get().count, 0);
  assert.ok(randomCalls > 7, 'Expected generateOrderCode to retry after a collision');

  // After removing the fault trigger, saving works normally.
  db.exec('DROP TRIGGER fail_second_item;');
  const saved = saveOrder(db, { customer, quote }, { now: () => FIXED_NOW });
  assert.equal(countOrders(db), 2);
  assert.notEqual(saved.orderCode, 'ATC-AAAAAAA');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM order_items WHERE order_id = ?').get(saved.id).count, 2);
});

test('HTTP Phase 1 routes, live totals, reopen links, and validation security', async (t) => {
  const { db, catalogPath, baseUrl } = await setupHarness(t);

  await t.test('GET /customize renders branded menu cards, lead-time min date, and page-only scripts', async () => {
    const response = await fetch(`${baseUrl}/customize`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /ATCROCHET/);
    assert.match(html, /Build Your Bouquet/);
    assert.match(html, /href="\/customize" aria-current="page">Customizer<\/a>/);
    assert.match(html, new RegExp(`name="dateNeeded" type="date" min="${FIXTURE_EARLIEST}"`));
    assert.match(html, /13 Jan 2027/);
    assert.match(html, /src="\/js\/pricing\.js" defer/);
    assert.match(html, /src="\/js\/customizer\.js" defer/);
    assert.match(html, /id="customizer-bootstrap"/);
    assert.doesNotMatch(html, /\{\{[a-z_]+\}\}/);

    const bootstrapMatch = html.match(/<script type="application\/json" id="customizer-bootstrap">([\s\S]*?)<\/script>/);
    assert.ok(bootstrapMatch, 'Bootstrap JSON block must exist');
    const bootstrap = JSON.parse(bootstrapMatch[1]);
    assert.equal(bootstrap.earliestDate, FIXTURE_EARLIEST);
    assert.equal(bootstrap.catalog.wrapping.cost, 100);
    assert.equal(bootstrap.initialQuote.total, 150); // wrapping 100 + satin 50 when 0 stems

    // Customizer JS is only loaded on the customizer page.
    const homeHtml = await (await fetch(`${baseUrl}/`)).text();
    assert.doesNotMatch(homeHtml, /src="\/js\/customizer\.js"/);
  });

  await t.test('GET /customize pre-fills from reopen URL and handles tampered params safely', async () => {
    const catalog = loadCatalog(catalogPath);
    const { quote } = validateOrderPayload(validOrderPayload(), { catalog, now: FIXED_NOW });
    const reopenUrl = buildDesignUrl(quote);

    const html = await (await fetch(`${baseUrl}${reopenUrl}`)).text();
    const match = html.match(/<script type="application\/json" id="customizer-bootstrap">([\s\S]*?)<\/script>/);
    const bootstrap = JSON.parse(match[1]);
    assert.equal(bootstrap.initialDesign.items.length, 2);
    assert.equal(bootstrap.initialQuote.total, 570);
    assert.doesNotMatch(html, /We adjusted part of that design link/);

    const tamperedUrl = `/customize?design=${encodeURIComponent(JSON.stringify({
      items: [{ flowerId: 'tulip', color: '</script><script>alert(1)</script>', quantity: 2 }],
      wrappingColor: 'purple',
      ribbonId: 'satin',
    }))}`;
    const tamperedResponse = await fetch(`${baseUrl}${tamperedUrl}`);
    const tamperedHtml = await tamperedResponse.text();
    assert.equal(tamperedResponse.status, 200);
    assert.match(tamperedHtml, /We adjusted part of that design link/);
    assert.doesNotMatch(tamperedHtml, /<script>alert\(1\)<\/script>/);
  });

  await t.test('POST /api/orders ignores spoofed prices and persists snapshot to SQLite', async () => {
    const payload = validOrderPayload();
    payload.total = 5;
    payload.customerPrice = 5;
    payload.design = { ...payload.design, total: 5, unit_price: 5 };
    payload.design.items[0] = { ...payload.design.items[0], unit_price: 1, price: 1, lineTotal: 1 };

    const { response, json } = await postOrder(baseUrl, payload);
    assert.equal(response.status, 201);
    assert.equal(json.ok, true);
    assert.match(json.orderCode, /^ATC-/);
    assert.equal(json.total, 570);
    assert.equal(json.totalFormatted, 'Rs. 570');
    assert.equal(json.status, 'new');
    assert.ok(json.reopenUrl.startsWith('/customize?design='));
    assert.doesNotMatch(json.reopenUrl, /Sita|9812345678/);

    const orderRow = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(json.orderCode);
    assert.ok(orderRow);
    assert.equal(orderRow.total, 570);
    assert.equal(orderRow.status, 'new');
    assert.equal(orderRow.contact, '9812345678');

    const itemRows = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderRow.id);
    assert.equal(itemRows.length, 2);
    assert.equal(itemRows[0].unit_price, 150);
    assert.equal(itemRows[1].unit_price, 120);
  });

  await t.test('POST /api/orders rejects tampered designs and bad fields without inserting rows', async () => {
    const base = validOrderPayload();
    const tamperCases = [
      (() => { const p = structuredClone(base); p.design.items = [{ flowerId: 'daisy', color: 'white', quantity: 1 }]; return p; })(),
      (() => { const p = structuredClone(base); p.design.items = [{ flowerId: 'tulip', color: 'pink', quantity: 1 }]; return p; })(),
      (() => { const p = structuredClone(base); p.design.items = [{ flowerId: 'rose', color: 'yellow', quantity: 1 }]; return p; })(),
      (() => { const p = structuredClone(base); p.design.items[0].quantity = '2'; return p; })(),
      (() => { const p = structuredClone(base); p.design.items[0].quantity = 0; return p; })(),
      (() => { const p = structuredClone(base); p.design.items[0].quantity = -1; return p; })(),
      (() => { const p = structuredClone(base); p.design.items[0].quantity = 1.5; return p; })(),
      (() => { const p = structuredClone(base); p.design.items[0].quantity = MAX_QUANTITY_PER_OPTION + 1; return p; })(),
      (() => { const p = structuredClone(base); p.design.items = []; return p; })(),
      (() => { const p = structuredClone(base); p.design.wrappingColor = 'purple'; return p; })(),
      (() => { const p = structuredClone(base); p.design.ribbonId = 'silk'; return p; })(),
      (() => { const p = structuredClone(base); p.customer.name = ''; return p; })(),
      (() => { const p = structuredClone(base); p.customer.contact = ''; return p; })(),
      (() => { const p = structuredClone(base); p.customer.dateNeeded = '2027-01-12'; return p; })(),
      (() => { const p = structuredClone(base); p.customer.dateNeeded = '2027-02-30'; return p; })(),
      (() => { const p = structuredClone(base); p.customer.giftCardMessage = 'x'.repeat(201); return p; })(),
      (() => { const p = structuredClone(base); p.customer.note = 'x'.repeat(501); return p; })(),
      null,
      [],
      'string body',
    ];

    for (const payload of tamperCases) {
      const before = countOrders(db);
      const { response, json } = await postOrder(baseUrl, payload);
      assert.equal(response.status, 400, `Expected 400 for ${JSON.stringify(payload)}`);
      assert.match(response.headers.get('content-type'), /application\/json/);
      assert.equal(json.ok, false);
      assert.equal(typeof json.fieldErrors, 'object');
      assert.equal(countOrders(db), before, 'Rejected order must not insert any rows');
    }

    // Duplicate items and >100 total stems.
    const dup = structuredClone(base);
    dup.design.items.push({ flowerId: 'rose', color: 'pink', quantity: 1 });
    assert.equal((await postOrder(baseUrl, dup)).response.status, 400);

    const tooMany = structuredClone(base);
    tooMany.design.items = [
      { flowerId: 'rose', color: 'red', quantity: 30 },
      { flowerId: 'rose', color: 'pink', quantity: 30 },
      { flowerId: 'tulip', color: 'yellow', quantity: 30 },
      { flowerId: 'tulip', color: 'white', quantity: 30 },
    ];
    assert.ok(tooMany.design.items.reduce((s, i) => s + i.quantity, 0) > MAX_TOTAL_STEMS);
    assert.equal((await postOrder(baseUrl, tooMany)).response.status, 400);
    assert.equal(countOrders(db), 1);
  });

  await t.test('HTTP rejects non-JSON content types, malformed JSON, and oversized bodies cleanly', async () => {
    const before = countOrders(db);

    const textRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'hello',
    });
    await textRes.text();
    assert.equal(textRes.status, 415);
    assert.match(textRes.headers.get('content-type'), /application\/json/);

    const malformed = await postOrder(baseUrl, null, { rawBody: '{"design":' });
    assert.equal(malformed.response.status, 400);
    assert.match(malformed.response.headers.get('content-type'), /application\/json/);
    assert.equal(malformed.json.ok, false);
    assert.doesNotMatch(malformed.text, /at\s+\w+\s+\(/); // no stack trace leaked

    const hugePayload = validOrderPayload();
    hugePayload.customer.note = 'x'.repeat(40_000);
    const huge = await postOrder(baseUrl, hugePayload);
    assert.equal(huge.response.status, 413);
    assert.match(huge.response.headers.get('content-type'), /application\/json/);
    assert.equal(huge.json.ok, false);

    const missingApi = await fetch(`${baseUrl}/api/does-not-exist`);
    await missingApi.text();
    assert.equal(missingApi.status, 404);
    assert.match(missingApi.headers.get('content-type'), /application\/json/);

    assert.equal(countOrders(db), before);
  });

  await t.test('customer text with HTML is parameterized in DB, never echoed raw, and excluded from URL', async () => {
    const payload = validOrderPayload();
    payload.customer.name = '<b>UniqueName</b>';
    payload.customer.contact = '@uniquehandle';
    payload.customer.giftCardMessage = '</script><img src=x onerror=alert(1)>';

    const { response, text, json } = await postOrder(baseUrl, payload);
    assert.equal(response.status, 201);
    assert.equal(JSON.parse(text).ok, true);
    assert.doesNotMatch(text, /<img src=x onerror/); // gift card text isn't even echoed back raw HTML
    assert.doesNotMatch(json.reopenUrl, /UniqueName|uniquehandle|onerror|script/i);

    const saved = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(json.orderCode);
    assert.equal(saved.customer_name, '<b>UniqueName</b>');
    assert.equal(saved.gift_card_message, payload.customer.giftCardMessage);

    const customizeHtml = await (await fetch(`${baseUrl}${json.reopenUrl}`)).text();
    assert.doesNotMatch(customizeHtml, /<img src=x onerror/);
    assert.doesNotMatch(customizeHtml, /UniqueName/);
  });

  await t.test('price edits update new quotes and reopened designs while past orders keep snapshots', async () => {
    const catalog = loadCatalog(catalogPath);
    const { quote: oldQuote } = validateOrderPayload(validOrderPayload(), { catalog, now: FIXED_NOW });
    const oldUrl = buildDesignUrl(oldQuote);
    const oldTotal = oldQuote.total;

    const updatedCatalog = fixtureCatalogRaw();
    updatedCatalog.flowers[0].unit_price = 200; // rose 150 -> 200
    fs.writeFileSync(catalogPath, JSON.stringify(updatedCatalog), 'utf8');

    // Reopening old link uses current catalog prices (rose now 200).
    const html = await (await fetch(`${baseUrl}${oldUrl}`)).text();
    const match = html.match(/<script type="application\/json" id="customizer-bootstrap">([\s\S]*?)<\/script>/);
    const bootstrap = JSON.parse(match[1]);
    assert.equal(bootstrap.initialQuote.items[0].unitPrice, 200);
    assert.equal(bootstrap.initialQuote.total, oldTotal + 100); // 2 roses increased by 50 each

    // New order uses 200; historical order in DB still has 150 snapshot and old total.
    const { response, json } = await postOrder(baseUrl, validOrderPayload());
    assert.equal(response.status, 201);
    assert.equal(json.total, 670);

    const newOrderRose = db.prepare(`
      SELECT oi.unit_price, o.total
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE oi.flower_id = 'rose' AND o.order_code = ?
    `).get(json.orderCode);
    assert.equal(newOrderRose.unit_price, 200);
    assert.equal(newOrderRose.total, 670);

    const priorOrders = db.prepare(`
      SELECT DISTINCT o.total, oi.unit_price
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE oi.flower_id = 'rose' AND o.order_code != ?
    `).all(json.orderCode);
    assert.ok(priorOrders.length >= 1);
    for (const row of priorOrders) {
      assert.equal(row.unit_price, 150);
      assert.equal(row.total, 570);
    }
  });
});

test('brand palette, self-hosted fonts, doodle symbols, and no-pure-black rules', async (t) => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'styles.css'), 'utf8');
  const doodles = fs.readFileSync(path.join(ROOT_DIR, 'views', 'doodles.html'), 'utf8');
  const layout = fs.readFileSync(path.join(ROOT_DIR, 'views', 'layout.html'), 'utf8');
  const home = fs.readFileSync(path.join(ROOT_DIR, 'views', 'home.html'), 'utf8');
  const customize = fs.readFileSync(path.join(ROOT_DIR, 'views', 'customize.html'), 'utf8');

  for (const token of ['#FFFAEB', '#4E2C13', '#FFD0DB', '#BFD8B8', '#3A4228']) {
    assert.ok(css.includes(token), `Missing brand color ${token} in CSS`);
  }

  for (const content of [css, doodles, layout, home, customize]) {
    assert.doesNotMatch(content, /#000\b|#000000\b/i);
    assert.doesNotMatch(content, /rgba?\(\s*0\s*,\s*0\s*,\s*0/i);
    assert.doesNotMatch(content, /(?:color|fill|stroke|background(?:-color)?)\s*[:=]\s*["']?\s*black\b/i);
  }

  assert.doesNotMatch(layout, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
  assert.doesNotMatch(layout + home + customize, /Handmade Bouquets/);
  assert.match(layout, /ATCROCHET/);

  // Mobile overflow guards: grids must allow cards to shrink below content min-width,
  // and the hero title must scale relative to its card container on narrow/two-col layouts.
  assert.match(css, /\.home-hero\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.hero-card\s*\{[^}]*container-type:\s*inline-size/);
  assert.match(css, /\.hero-card h1\s*\{[^}]*10\.2cqw/);
  assert.match(css, /:root\s*\{[^}]*color-scheme:\s*light/);

  // All doodle symbols referenced in templates exist in the sprite.
  const definedIds = new Set([...doodles.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(definedIds.size >= 8);
  const htmlRefs = [...(layout + home + customize + doodles).matchAll(/href="#(doodle-[a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(htmlRefs.length > 0);
  for (const ref of htmlRefs) {
    assert.ok(definedIds.has(ref), `Missing SVG symbol #${ref}`);
  }
  const jsSource = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'customizer.js'), 'utf8');
  for (const match of jsSource.matchAll(/'((?:doodle)-[a-z-]+)'/g)) {
    assert.ok(definedIds.has(match[1]), `Missing SVG symbol referenced from JS: ${match[1]}`);
  }

  // Fonts are self-hosted and served locally with OFL license files present.
  const fontFiles = [
    'fredoka-latin-600-normal.woff2',
    'fredoka-latin-700-normal.woff2',
    'pacifico-latin-400-normal.woff2',
    'nunito-latin-400-normal.woff2',
    'Fredoka-OFL.txt',
    'Pacifico-OFL.txt',
    'Nunito-OFL.txt',
  ];
  for (const fontFile of fontFiles) {
    assert.ok(fs.existsSync(path.join(ROOT_DIR, 'public', 'fonts', fontFile)), `Missing ${fontFile}`);
  }

  const { baseUrl } = await setupHarness(t);
  for (const route of [
    '/css/styles.css',
    '/js/pricing.js',
    '/js/customizer.js',
    '/fonts/fredoka-latin-700-normal.woff2',
    '/fonts/pacifico-latin-400-normal.woff2',
    '/fonts/nunito-latin-400-normal.woff2',
  ]) {
    const res = await fetch(`${baseUrl}${route}`);
    assert.equal(res.status, 200, `${route} should return 200`);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.ok(buf.length > 1000, `${route} should not be empty`);
  }

  for (const route of ['/admin']) {
    const res = await fetch(`${baseUrl}${route}`);
    await res.text();
    assert.equal(res.status, 200, `${route} is now built`);
  }
});
