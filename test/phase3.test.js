'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/app');
const { openDatabase } = require('../src/db');
const { validateCatalog, loadCatalog } = require('../src/catalog');
const { listReadyMade } = require('../src/ready-made');
const {
  validateFeedbackPayload,
  saveFeedback,
  getApprovedFeedback,
} = require('../src/feedback');
const { ValidationError } = require('../src/errors');

const ROOT_DIR = path.join(__dirname, '..');
const FIXED_NOW = new Date('2027-01-10T12:00:00.000Z');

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
    ready_made: [
      { id: 'sweet-blush', name: 'Sweet Blush', price: 650, photo: null },
      { id: 'sunny-mint', name: 'Sunny Mint', price: 720, photo: '/images/sunny-mint.webp' },
    ],
  };
}

// LIFO cleanup (server -> SQLite db -> temp dir) avoids Windows file-lock failures.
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
      if (errors.length > 0) throw errors[0];
    });
  }
  queue.push(fn);
}

async function setupHarness(t, catalogOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouquet-phase3-'));
  onCleanup(t, () => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const catalogPath = path.join(dir, 'catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify({ ...fixtureCatalogRaw(), ...catalogOverrides }, null, 2), 'utf8');

  const db = openDatabase(path.join(dir, 'shop.sqlite'));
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

  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return { dir, db, catalogPath, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test('catalog validates optional ready_made items and rejects unsafe or malformed entries', () => {
  const valid = validateCatalog(fixtureCatalogRaw());
  assert.equal(valid.ready_made.length, 2);
  assert.deepEqual(valid.ready_made[0], {
    id: 'sweet-blush',
    name: 'Sweet Blush',
    price: 650,
    photo: null,
  });
  assert.equal(valid.ready_made[1].photo, '/images/sunny-mint.webp');

  // Legacy Phase 0/1 fixture without ready_made stays valid.
  const legacy = fixtureCatalogRaw();
  delete legacy.ready_made;
  assert.deepEqual(validateCatalog(legacy).ready_made, []);

  const badCases = [
    { ready_made: {} },
    { ready_made: [{ id: 'bad id!', name: 'Oops', price: 100 }] },
    { ready_made: [{ id: 'no-price', name: 'Oops' }] },
    { ready_made: [{ id: 'neg-price', name: 'Oops', price: -1 }] },
    { ready_made: [{ id: 'dup', name: 'A', price: 100 }, { id: 'dup', name: 'B', price: 200 }] },
    { ready_made: [{ id: 'bad-photo', name: 'A', price: 100, photo: 'https://example.com/a.png' }] },
    { ready_made: [{ id: 'script-photo', name: 'A', price: 100, photo: '/images/../secret.png' }] },
    { ready_made: [{ id: 'svg-photo', name: 'A', price: 100, photo: '/images/boom.svg' }] },
  ];
  for (const raw of badCases) {
    assert.throws(() => validateCatalog({ ...fixtureCatalogRaw(), ...raw }), /Invalid catalog/, JSON.stringify(raw));
  }
});

test('ready-made availability defaults in DB and preserves admin-only changes', (t) => {
  const { db, catalogPath } = loadCatalogSync(t);
  const catalog = loadCatalog(catalogPath);

  const initial = listReadyMade(db, catalog);
  assert.deepEqual(initial.map((i) => [i.id, i.available]), [
    ['sweet-blush', true],
    ['sunny-mint', true],
  ]);

  // Admin marks one unavailable; subsequent page loads must respect it.
  db.prepare('UPDATE ready_made_availability SET available = 0 WHERE item_id = ?').run('sweet-blush');
  assert.deepEqual(listReadyMade(db, loadCatalog(catalogPath)).map((i) => [i.id, i.available]), [
    ['sweet-blush', false],
    ['sunny-mint', true],
  ]);

  // Adding a new catalog item defaults to available without resetting existing choices.
  const updated = fixtureCatalogRaw();
  updated.ready_made.push({ id: 'cocoa-rose', name: 'Cocoa Rose', price: 800, photo: null });
  fs.writeFileSync(catalogPath, JSON.stringify(updated, null, 2), 'utf8');
  assert.deepEqual(listReadyMade(db, loadCatalog(catalogPath)).map((i) => [i.id, i.available]), [
    ['sweet-blush', false],
    ['sunny-mint', true],
    ['cocoa-rose', true],
  ]);
});

function loadCatalogSync(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouquet-phase3-cat-'));
  onCleanup(t, () => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const catalogPath = path.join(dir, 'catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify(fixtureCatalogRaw(), null, 2), 'utf8');
  const db = openDatabase(path.join(dir, 'shop.sqlite'));
  onCleanup(t, () => {
    if (db.isOpen) db.close();
  });
  return { db, catalogPath };
}

test('GET /ready-made displays names, formatted prices, placeholders, and availability', async (t) => {
  const { baseUrl, db, catalogPath } = await setupHarness(t);
  // Seed DB availability rows before an admin-style availability change.
  listReadyMade(db, loadCatalog(catalogPath));
  db.prepare('UPDATE ready_made_availability SET available = 0 WHERE item_id = ?').run('sunny-mint');

  const res = await fetch(`${baseUrl}/ready-made`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.doesNotMatch(html, /\{\{[a-z_]+\}\}/);
  assert.match(html, /aria-current="page"[^>]*>Ready-made|href="\/ready-made" aria-current="page"/);
  assert.match(html, /Sweet Blush/);
  assert.match(html, /Rs\. 650/);
  assert.match(html, /Photo coming soon/);
  assert.match(html, /Sunny Mint/);
  assert.match(html, /<img src="\/images\/sunny-mint\.webp" alt="Sunny Mint bouquet"/);
  assert.match(html, /Available/);
  assert.match(html, /Currently unavailable/);
  assert.doesNotMatch(html, /#000\b|#000000\b|rgba?\(\s*0\s*,\s*0\s*,\s*0/i);

  // Missing photo placeholder is shown for catalog items with photo: null,
  // and real photo path is allowed when supplied.
  const empty = await setupHarness(t, { ready_made: [] });
  const emptyHtml = await (await fetch(`${empty.baseUrl}/ready-made`)).text();
  assert.match(emptyHtml, /No ready-made bouquets are listed right now/);
  assert.doesNotMatch(emptyHtml, /readymade-card/);

  // HTML in catalog names is escaped, never executed.
  const xss = await setupHarness(t, {
    ready_made: [{ id: 'xss', name: '<img src=x onerror=alert(1)>', price: 100, photo: null }],
  });
  const xssHtml = await (await fetch(`${xss.baseUrl}/ready-made`)).text();
  assert.match(xssHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(xssHtml, /<img src=x onerror/);
});

test('GET /feedback renders the form and only approved public feedback', async (t) => {
  const { baseUrl, db } = await setupHarness(t);
  saveFeedback(db, { name: 'Approved Fan', message: 'Lovely roses!', rating: 5 }, { now: FIXED_NOW });
  saveFeedback(db, { name: 'Pending Person', message: 'Should stay hidden', rating: 4 }, { now: FIXED_NOW });
  saveFeedback(db, { name: 'Hidden Person', message: 'Also hidden', rating: 3 }, { now: FIXED_NOW });
  saveFeedback(db, { name: '<b>Escaped</b>', message: '<script>alert(1)</script>', rating: 2 }, { now: FIXED_NOW });
  db.prepare("UPDATE feedback SET status = 'approved' WHERE name = 'Approved Fan'").run();
  db.prepare("UPDATE feedback SET status = 'approved' WHERE name = '<b>Escaped</b>'").run();
  db.prepare("UPDATE feedback SET status = 'hidden' WHERE name = 'Hidden Person'").run();

  const res = await fetch(`${baseUrl}/feedback`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.doesNotMatch(html, /\{\{[a-z_]+\}\}/);
  assert.match(html, /href="\/feedback" aria-current="page"/);
  assert.match(html, /\/js\/feedback\.js/);
  assert.match(html, /id="feedback-form"/);
  assert.match(html, /Lovely roses!/);
  assert.match(html, /Approved Fan/);
  assert.match(html, /5 out of 5 stars/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)|Should stay hidden|Also hidden/);
  assert.doesNotMatch(html, /#000\b|#000000\b|rgba?\(\s*0\s*,\s*0\s*,\s*0/i);

  const js = await fetch(`${baseUrl}/js/feedback.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.doesNotMatch(await js.text(), /#000\b|#000000\b|innerHTML/);
});

test('feedback validation enforces name, message, rating, and never trusts client status', () => {
  assert.deepEqual(validateFeedbackPayload({ name: '  Asha  ', message: ' So pretty! ', rating: 4 }), {
    name: 'Asha',
    message: 'So pretty!',
    rating: 4,
  });

  assert.throws(() => validateFeedbackPayload({ name: '', message: 'Nice', rating: 5 }), ValidationError);
  assert.throws(() => validateFeedbackPayload({ name: 'Asha', message: '', rating: 5 }), ValidationError);
  assert.throws(() => validateFeedbackPayload({ name: 'Asha', message: 'Nice', rating: 0 }), ValidationError);
  assert.throws(() => validateFeedbackPayload({ name: 'Asha', message: 'Nice', rating: 6 }), ValidationError);
  assert.throws(() => validateFeedbackPayload({ name: 'Asha', message: 'Nice', rating: '5' }), ValidationError);
  assert.throws(() => validateFeedbackPayload({ name: 'A'.repeat(81), message: 'Nice', rating: 5 }), ValidationError);
  assert.throws(() => validateFeedbackPayload({ name: 'Asha', message: 'M'.repeat(1001), rating: 5 }), ValidationError);
  assert.throws(() => validateFeedbackPayload({ name: 'Asha\u0000', message: 'Nice', rating: 5 }), ValidationError);
});

test('POST /api/feedback saves as pending, validates input, and returns JSON errors', async (t) => {
  const { baseUrl, db } = await setupHarness(t);
  const payload = {
    name: 'Nina',
    message: 'Beautiful work, thank you!',
    rating: 5,
    status: 'approved', // client must not be able to approve their own feedback
  };
  const ok = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(ok.status, 201);
  assert.deepEqual(await ok.json(), { ok: true, status: 'pending', id: 1 });
  const row = db.prepare('SELECT name, message, rating, status FROM feedback WHERE id = 1').get();
  assert.deepEqual({ ...row }, { name: 'Nina', message: 'Beautiful work, thank you!', rating: 5, status: 'pending' });
  assert.equal(getApprovedFeedback(db).length, 0, 'Pending feedback must not be public');

  const invalid = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '', message: '', rating: 9 }),
  });
  assert.equal(invalid.status, 400);
  const invalidJson = await invalid.json();
  assert.equal(invalidJson.ok, false);
  assert.deepEqual(Object.keys(invalidJson.fieldErrors).sort(), ['message', 'name', 'rating']);

  const wrongType = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    body: 'name=Nina',
  });
  assert.equal(wrongType.status, 415);
  assert.match(wrongType.headers.get('content-type'), /json/);

  const badJson = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{oops',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).ok, false);

  const tooBig = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Nina', message: 'x'.repeat(20_000), rating: 5 }),
  });
  assert.equal(tooBig.status, 413);
  assert.equal((await tooBig.json()).ok, false);

  const unknownApi = await fetch(`${baseUrl}/api/not-a-route`);
  assert.equal(unknownApi.status, 404);
  assert.match(unknownApi.headers.get('content-type'), /json/);
});

test('Phase 3 CSS and brand guards keep the ATCROCHET palette and responsive layout', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'styles.css'), 'utf8');
  const layout = fs.readFileSync(path.join(ROOT_DIR, 'views', 'layout.html'), 'utf8');
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'catalog.json'), 'utf8'));

  for (const content of [css, layout]) {
    assert.doesNotMatch(content, /#000\b|#000000\b/i);
    assert.doesNotMatch(content, /rgba?\(\s*0\s*,\s*0\s*,\s*0/i);
  }

  assert.match(css, /\.readymade-grid\s*\{[^}]*minmax\(0, 1fr\)/);
  assert.match(css, /\.rating-field \.rating-choice\s*\{[^}]*48px/);
  assert.match(layout, /href="\/ready-made"\{\{readymade_current\}\}/);
  assert.match(layout, /href="\/feedback"\{\{feedback_current\}\}/);

  assert.ok(Array.isArray(catalog.ready_made) && catalog.ready_made.length >= 1);
  assert.match(catalog._ready_made_note, /DUMMY PLACEHOLDERS/i);
  for (const item of catalog.ready_made) {
    assert.ok(Number.isSafeInteger(item.price) && item.price >= 0);
    assert.equal(item.photo, null, 'No fake product photo paths should be invented');
  }
});
