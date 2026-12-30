'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/app');
const { openDatabase } = require('../src/db');
const { buildDesignUrl, parseDesignFromSearch } = require('../src/orders');
const { loadCatalog } = require('../src/catalog');
const {
  GOLDEN_ANGLE_DEG,
  KNOWN_SWATCHES,
  LAYOUT,
  MAX_STEMS,
  swatchColor,
  stemPositions,
  createSvg,
  render,
} = require('../public/js/bouquet-preview');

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
  };
}

// Minimal fake DOM so SVG generation can be asserted in Node without a browser.
function fakeElement(tag) {
  const attrs = new Map();
  return {
    tag,
    attrs,
    children: [],
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
  };
}

function walk(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children || []) {
    walk(child, predicate, found);
  }
  return found;
}

function withFakeDocument(fn) {
  const previous = global.document;
  global.document = {
    createElementNS(namespace, tag) {
      if (namespace !== 'http://www.w3.org/2000/svg') {
        throw new Error(`Unexpected namespace: ${namespace}`);
      }
      return fakeElement(tag);
    },
  };
  try {
    return fn();
  } finally {
    if (previous === undefined) {
      delete global.document;
    } else {
      global.document = previous;
    }
  }
}

// LIFO cleanup queue (server -> SQLite db -> temp dir) so Windows never holds open SQLite files.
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

async function setupHarness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouquet-phase2-'));
  onCleanup(t, () => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const catalogPath = path.join(dir, 'catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify(fixtureCatalogRaw(), null, 2), 'utf8');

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

test('Golden Angle spiral positions are deterministic, centered, and stay inside the canvas', () => {
  assert.equal(GOLDEN_ANGLE_DEG, 137.5);
  assert.deepEqual(stemPositions(0), []);
  assert.deepEqual(stemPositions(-5), []);

  const single = stemPositions(1);
  assert.equal(single.length, 1);
  assert.equal(single[0].x, LAYOUT.bindX);
  assert.equal(single[0].y, LAYOUT.domeY);
  assert.equal(single[0].angleDeg, 0);

  for (const count of [2, 7, 30, 100, 250]) {
    const positions = stemPositions(count);
    assert.equal(positions.length, Math.min(count, MAX_STEMS));
    assert.deepEqual(positions, stemPositions(count), 'Same stem count must give identical positions');
    for (let i = 1; i < positions.length; i += 1) {
      assert.equal(positions[i].angleDeg - positions[i - 1].angleDeg, GOLDEN_ANGLE_DEG);
    }
    for (const pos of positions) {
      assert.ok(pos.x >= 55 && pos.x <= LAYOUT.width - 55, `x out of safe range: ${pos.x}`);
      assert.ok(pos.y >= 35 && pos.y <= 180, `y out of safe range: ${pos.y}`);
    }
  }
});

test('catalog color names map to pastel swatches with no pure black', () => {
  assert.equal(swatchColor('black'), '#3A2318'); // deep espresso, never pure black
  assert.equal(KNOWN_SWATCHES.red, '#D64550');
  assert.equal(KNOWN_SWATCHES.pink, '#F29BB2');
  assert.equal(KNOWN_SWATCHES.yellow, '#F6D55C');
  assert.equal(KNOWN_SWATCHES.kraft, '#C49A6C');

  for (const color of Object.values(KNOWN_SWATCHES)) {
    assert.doesNotMatch(color, /^#000\b|^#000000\b|^rgb\(\s*0\s*,\s*0\s*,\s*0/i);
  }
  // Unknown future catalog colors get a deterministic pastel HSL fallback.
  assert.equal(swatchColor('lavender'), swatchColor('LAVENDER'));
  assert.match(swatchColor('lavender'), /^hsl\(\d+ 55% 72%\)$/);
  assert.equal(swatchColor(null), swatchColor(''));
});

test('SVG builds flower heads, wrapping, and ribbon style from the design', () => {
  withFakeDocument(() => {
    const catalog = fixtureCatalogRaw();
    const design = {
      items: [
        { flowerId: 'rose', color: 'pink', quantity: 2 },
        { flowerId: 'tulip', color: 'yellow', quantity: 1 },
      ],
      wrappingColor: 'black',
      ribbonId: 'organza',
    };
    const svg = createSvg(design, catalog);
    assert.equal(svg.tag, 'svg');
    assert.equal(svg.getAttribute('aria-hidden'), 'true');

    const heads = walk(svg, (n) => n.getAttribute('data-role') === 'flower-head');
    assert.equal(heads.length, 3);
    assert.equal(heads.filter((h) => h.getAttribute('data-flower-id') === 'rose' && h.getAttribute('data-color') === 'pink').length, 2);
    assert.equal(heads.filter((h) => h.getAttribute('data-flower-id') === 'tulip' && h.getAttribute('data-color') === 'yellow').length, 1);

    const wrap = walk(svg, (n) => n.getAttribute('data-role') === 'wrapping');
    assert.equal(wrap.length, 1);
    assert.equal(wrap[0].getAttribute('data-wrap-color'), '#3A2318');

    const ribbon = walk(svg, (n) => n.getAttribute('data-role') === 'ribbon');
    assert.equal(ribbon.length, 1);
    assert.equal(ribbon[0].getAttribute('data-ribbon-style'), 'organza');

    const satinSvg = createSvg({ ...design, ribbonId: 'satin', wrappingColor: 'kraft' }, catalog);
    assert.equal(walk(satinSvg, (n) => n.getAttribute('data-role') === 'ribbon')[0].getAttribute('data-ribbon-style'), 'satin');
    assert.equal(walk(satinSvg, (n) => n.getAttribute('data-role') === 'wrapping')[0].getAttribute('data-wrap-color'), '#C49A6C');

    // Generic doodle bloom fallback for a future flower id, and empty-state safety.
    const genericSvg = createSvg({
      items: [{ flowerId: 'daisy', color: 'lavender', quantity: 1 }],
      wrappingColor: 'white',
      ribbonId: 'satin',
    }, catalog);
    assert.equal(walk(genericSvg, (n) => n.getAttribute('data-role') === 'flower-head').length, 1);

    const emptySvg = createSvg({ items: [], wrappingColor: 'kraft', ribbonId: 'satin' }, catalog);
    assert.equal(walk(emptySvg, (n) => n.getAttribute('data-role') === 'flower-head').length, 0);
    assert.equal(walk(emptySvg, (n) => n.getAttribute('data-role') === 'wrapping').length, 1);
    assert.equal(walk(emptySvg, (n) => n.getAttribute('data-role') === 'ribbon').length, 1);

    // No pure black attribute anywhere in any rendered SVG.
    for (const rootSvg of [svg, satinSvg, genericSvg, emptySvg]) {
      for (const node of walk(rootSvg, () => true)) {
        for (const value of node.attrs.values()) {
          assert.doesNotMatch(value, /#000\b|#000000\b|rgb\(\s*0\s*,\s*0\s*,\s*0/i);
        }
      }
    }
  });
});

test('render replaces container contents and degrades gracefully on failure', () => {
  withFakeDocument(() => {
    const container = fakeElement('div');
    container.appendChild(fakeElement('p'));
    const ok = render(container, { items: [], wrappingColor: 'kraft', ribbonId: 'satin' }, fixtureCatalogRaw());
    assert.equal(ok, true);
    assert.equal(container.children.length, 1);
    assert.equal(container.children[0].getAttribute('data-role'), 'bouquet-preview-svg');

    global.document.createElementNS = () => {
      throw new Error('SVG unavailable');
    };
    const fallback = render(container, { items: [], wrappingColor: 'kraft', ribbonId: 'satin' }, fixtureCatalogRaw());
    assert.equal(fallback, false);
    assert.equal(container.children.length, 1, 'Failed render must not clear existing content');
  });
});

test('GET /customize serves the preview script and container while order API stays intact', async (t) => {
  const { baseUrl, catalogPath } = await setupHarness(t);

  const html = await (await fetch(`${baseUrl}/customize`)).text();
  assert.match(html, /id="bouquet-preview"/);
  assert.match(html, /class="bouquet-preview-wrap"/);
  assert.doesNotMatch(html, /\{\{[a-z_]+\}\}/);
  const previewIndex = html.indexOf('/js/bouquet-preview.js');
  const customizerIndex = html.indexOf('/js/customizer.js');
  assert.ok(previewIndex > 0 && customizerIndex > previewIndex, 'Preview script must load before customizer');

  const jsRes = await fetch(`${baseUrl}/js/bouquet-preview.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type'), /javascript/);
  const jsSource = await jsRes.text();
  assert.doesNotMatch(jsSource, /#000\b|#000000\b|rgba?\(\s*0\s*,\s*0\s*,\s*0/i);
  assert.doesNotMatch(jsSource, /innerHTML/);
  assert.match(jsSource, /137\.5/);

  // Reopen links and order validation are unchanged by the preview.
  const catalog = loadCatalog(catalogPath);
  const design = {
    size: 'medium',
    items: [
      { flowerId: 'rose', color: 'pink', quantity: 2 },
      { flowerId: 'tulip', color: 'yellow', quantity: 1 },
    ],
    wrappingColor: 'white',
    ribbonId: 'organza',
  };
  const reopenUrl = buildDesignUrl({
    ...design,
    totalStems: 3,
    total: 2 * 150 + 120 + 100 + 80,
    currency: 'NPR',
  });
  const restored = parseDesignFromSearch(new URL(reopenUrl, baseUrl).searchParams, catalog);
  assert.equal(restored.hadInvalidInput, false);
  assert.deepEqual(restored.design, design);

  const orderRes = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      design,
      customer: {
        name: 'Preview Tester',
        contact: '@previewtest',
        dateNeeded: '2027-01-13',
        note: '',
        giftCardMessage: '',
      },
      clientTotal: 1, // spoofed; must be ignored
    }),
  });
  assert.equal(orderRes.status, 201);
  const json = await orderRes.json();
  assert.equal(json.ok, true);
  assert.equal(json.total, 600);
  assert.match(json.orderCode, /^ATC-[A-Z2-9]{7}$/);
  assert.equal(json.reopenUrl, reopenUrl);
});

test('Phase 2 brand CSS, no-pure-black rules, and plan phase order', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'styles.css'), 'utf8');
  const customize = fs.readFileSync(path.join(ROOT_DIR, 'views', 'customize.html'), 'utf8');
  const previewJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'bouquet-preview.js'), 'utf8');
  const customizerJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'customizer.js'), 'utf8');
  const plan = fs.readFileSync(path.join(ROOT_DIR, 'docs', 'PLAN.md'), 'utf8');

  for (const content of [css, customize, previewJs, customizerJs]) {
    assert.doesNotMatch(content, /#000\b|#000000\b/i);
    assert.doesNotMatch(content, /rgba?\(\s*0\s*,\s*0\s*,\s*0/i);
    assert.doesNotMatch(content, /(?:color|fill|stroke|background(?:-color)?)\s*[:=]\s*["']?\s*black\b/i);
  }

  assert.match(css, /\.bouquet-preview\s*\{[^}]*max-width:\s*260px/);
  assert.match(css, /\.bouquet-preview svg\s*\{[^}]*width:\s*100%/);
  assert.match(customize, /id="bouquet-preview"[^>]*aria-hidden="true"/);
  assert.match(customizerJs, /window\.BouquetPreview\.render\(/);
  assert.match(customizerJs, /window\.BouquetPreview\.swatchColor/);

  const headings = [...plan.matchAll(/^## Phase (\d+)(?: \(optional\))?: (.+)$/gm)].map((m) => ({
    number: Number(m[1]),
    title: m[2],
  }));
  assert.deepEqual(headings.map((h) => h.number), [0, 1, 2, 3, 4, 5, 6]);
  assert.match(headings[2].title, /Interactive virtual bouquet preview \(2D\)/);
  assert.match(headings[6].title, /3D bouquet preview upgrade/);
});
