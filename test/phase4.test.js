'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/app');
const { openDatabase } = require('../src/db');
const {
  DEFAULT_BLOCKLIST_PATH,
  BLOCKED_MESSAGE,
  loadBlocklist,
  checkIdea,
  validateIdeaText,
  validateContactDetails,
  createRateLimiter,
} = require('../src/gift-ideas');

const ROOT_DIR = path.join(__dirname, '..');
const FIXED_NOW = new Date('2027-01-10T12:00:00.000Z');

function fixtureCatalogRaw() {
  return {
    currency: 'NPR',
    lead_time_days: 3,
    flowers: [
      { id: 'rose', name: 'Rose', unit_price: 150, colors: ['red', 'pink'] },
    ],
    wrapping: { cost: 100, colors: ['kraft', 'white', 'black'] },
    ribbons: [{ id: 'satin', name: 'Satin', cost: 50 }],
  };
}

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

async function setupHarness(t, { rateLimiter } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouquet-phase4-'));
  onCleanup(t, () => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const catalogPath = path.join(dir, 'catalog.json');
  fs.writeFileSync(catalogPath, JSON.stringify(fixtureCatalogRaw(), null, 2), 'utf8');
  const blocklistPath = path.join(dir, 'blocklist.txt');
  fs.copyFileSync(DEFAULT_BLOCKLIST_PATH, blocklistPath);
  const logPath = path.join(dir, 'logs', 'prompts.log');

  const db = openDatabase(path.join(dir, 'shop.sqlite'));
  onCleanup(t, () => {
    if (db.isOpen) db.close();
  });

  const app = createApp({
    db,
    catalogPath,
    now: () => FIXED_NOW,
    blocklistPath,
    logPath,
    rateLimiter: rateLimiter || createRateLimiter({ maxRequests: 100 }),
  });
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

  return {
    dir,
    db,
    catalogPath,
    blocklistPath,
    logPath,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('blocklist matches whole words across all four categories and supports live edits', (t) => {
  const { blocklistPath } = setupHarnessSync(t);
  const list = loadBlocklist(blocklistPath);
  assert.ok(list.length > 20);
  assert.ok(!list.some((entry) => entry.startsWith('#')), 'Comments must be ignored');

  const blockedExamples = [
    'A romantic sexual gift',
    'pornography bouquet',
    'I want to kill someone',
    'a bomb-shaped arrangement',
    'racist slogan on the card',
    'hate speech decor',
    'suicide note with flowers',
    'self-harm themed gift',
    'something to hurt myself',
  ];
  for (const idea of blockedExamples) {
    assert.equal(checkIdea(idea, list).allowed, false, `Should block: ${idea}`);
  }

  const allowedExamples = [
    'A pink rose bouquet for my sister’s birthday',
    'Unisex crochet flowers for a neutral gift',
    'A classic white tulip wrap',
    'Pastel fuzzy wire blooms for a thank-you gift',
  ];
  for (const idea of allowedExamples) {
    assert.equal(checkIdea(idea, list).allowed, true, `Should allow: ${idea}`);
  }

  // Editing the file takes effect on the next check without restarting.
  fs.appendFileSync(blocklistPath, '\nunicorn\n', 'utf8');
  assert.equal(checkIdea('A unicorn bouquet', loadBlocklist(blocklistPath)).allowed, false);
  assert.equal(checkIdea('A unicorn bouquet', list).allowed, true, 'Previously loaded list is unchanged');
});

function setupHarnessSync(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouquet-phase4-list-'));
  onCleanup(t, () => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const blocklistPath = path.join(dir, 'blocklist.txt');
  fs.copyFileSync(DEFAULT_BLOCKLIST_PATH, blocklistPath);
  return { dir, blocklistPath };
}

test('idea text, contact details, and per-visitor rate limiter validate clearly', () => {
  assert.deepEqual(validateIdeaText({ idea: '  A mint bouquet  ' }), { error: null, prompt: 'A mint bouquet' });
  assert.match(validateIdeaText({ idea: '' }).error, /1 to 1000/);
  assert.match(validateIdeaText({ idea: 'x'.repeat(1001) }).error, /1 to 1000/);
  assert.match(validateIdeaText({ idea: 'bad\u0000text' }).error, /unsupported/);

  const good = validateContactDetails({ name: 'Maya', contact: '@maya.crafts' });
  assert.deepEqual(good.fieldErrors, {});
  assert.equal(good.name, 'Maya');
  assert.match(validateContactDetails({ name: '', contact: 'nope!' }).fieldErrors.name, /1 to 80/);
  assert.match(validateContactDetails({ name: 'Maya', contact: 'nope!' }).fieldErrors.contact, /phone number or social handle/);

  const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000, now: () => 1000 });
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  assert.equal(limiter.check('1.2.3.4').allowed, true);
  const blocked = limiter.check('1.2.3.4');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  assert.equal(limiter.check('5.6.7.8').allowed, true, 'Other visitors are unaffected');
});

test('GET /gift-ideas serves branded page, client script, and local Three.js module', async (t) => {
  const { baseUrl } = await setupHarness(t);

  const res = await fetch(`${baseUrl}/gift-ideas`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.doesNotMatch(html, /\{\{[a-z_]+\}\}/);
  assert.match(html, /href="\/gift-ideas" aria-current="page"/);
  assert.match(html, /Your text is logged/);
  assert.match(html, /id="gift-idea-form"/);
  assert.match(html, /id="gift-3d-preview"/);
  assert.match(html, /id="report-idea-btn"/);
  assert.match(html, /id="ask-to-make-btn"/);
  assert.match(html, /Your idea contains inappropriate content, please modify and try again\./);
  assert.match(html, /\/js\/gift-ideas\.js/);
  assert.doesNotMatch(html, /#000\b|#000000\b|rgba?\(\s*0\s*,\s*0\s*,\s*0/i);

  for (const route of ['/js/gift-ideas.js', '/vendor/three/three.module.js', '/vendor/three/three.core.js']) {
    const asset = await fetch(`${baseUrl}${route}`);
    assert.equal(asset.status, 200, `${route} should be served`);
    assert.match(asset.headers.get('content-type'), /javascript/);
    assert.ok((await asset.text()).length > 500);
  }
  const clientJs = await (await fetch(`${baseUrl}/js/gift-ideas.js`)).text();
  assert.doesNotMatch(clientJs, /#000\b|#000000\b|innerHTML/);
  assert.match(clientJs, /\/vendor\/three\/three\.module\.js/);
});

test('POST /api/gift-ideas logs every checked prompt with pass/block result', async (t) => {
  const { baseUrl, logPath } = await setupHarness(t);

  const allowed = await postJson(`${baseUrl}/api/gift-ideas`, { idea: 'Pink crochet roses for a birthday' });
  assert.equal(allowed.status, 200);
  const allowedJson = await allowed.json();
  assert.equal(allowedJson.ok, true);
  assert.equal(allowedJson.allowed, true);

  const blocked = await postJson(`${baseUrl}/api/gift-ideas`, { idea: 'A sexual gift idea' });
  assert.equal(blocked.status, 200);
  const blockedJson = await blocked.json();
  assert.equal(blockedJson.allowed, false);
  assert.equal(blockedJson.message, BLOCKED_MESSAGE);

  const invalid = await postJson(`${baseUrl}/api/gift-ideas`, { idea: '   ' });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).fieldErrors.idea, /1 to 1000/);

  const logs = fs.readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(logs.length, 2, 'Only checked prompts are logged, one JSON line each');
  assert.equal(logs[0].result, 'pass');
  assert.equal(logs[0].prompt, 'Pink crochet roses for a birthday');
  assert.equal(logs[0].time, FIXED_NOW.toISOString());
  assert.equal(logs[1].result, 'block');
  assert.equal(logs[1].prompt, 'A sexual gift idea');

  const wrongType = await fetch(`${baseUrl}/api/gift-ideas`, { method: 'POST', body: 'idea=flowers' });
  assert.equal(wrongType.status, 415);
  assert.match(wrongType.headers.get('content-type'), /json/);

  const tooBig = await postJson(`${baseUrl}/api/gift-ideas`, { idea: 'x'.repeat(20_000) });
  assert.equal(tooBig.status, 413);
});

test('reports and "Ask us to make this" requests are validated and saved for the admin', async (t) => {
  const { baseUrl, db } = await setupHarness(t);

  const report = await postJson(`${baseUrl}/api/gift-reports`, { idea: 'Pink roses for my friend' });
  assert.equal(report.status, 201);
  assert.deepEqual(await report.json(), { ok: true, status: 'new', id: 1 });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM gift_reports').get().c, 1);

  const badContact = await postJson(`${baseUrl}/api/gift-requests`, {
    idea: 'Pink roses for my friend',
    name: 'Maya',
    contact: 'not a contact!',
  });
  assert.equal(badContact.status, 400);
  assert.match((await badContact.json()).fieldErrors.contact, /phone number or social handle/);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM gift_requests').get().c, 0);

  // Blocked ideas cannot bypass the check via /api/gift-requests.
  const blockedIdea = await postJson(`${baseUrl}/api/gift-requests`, {
    idea: 'suicide flowers',
    name: 'Maya',
    contact: '@maya',
  });
  assert.equal(blockedIdea.status, 400);
  assert.equal((await blockedIdea.json()).error, BLOCKED_MESSAGE);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM gift_requests').get().c, 0);

  const saved = await postJson(`${baseUrl}/api/gift-requests`, {
    idea: 'Pink crochet roses for my friend',
    name: 'Maya',
    contact: '@maya.crafts',
  });
  assert.equal(saved.status, 201);
  assert.deepEqual(await saved.json(), { ok: true, status: 'new', id: 1 });
  const row = { ...db.prepare('SELECT prompt_text, name, contact, status FROM gift_requests WHERE id = 1').get() };
  assert.deepEqual(row, {
    prompt_text: 'Pink crochet roses for my friend',
    name: 'Maya',
    contact: '@maya.crafts',
    status: 'new',
  });
});

test('per-visitor rate limit returns 429 with Retry-After across gift endpoints', async (t) => {
  const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000 });
  const { baseUrl } = await setupHarness(t, { rateLimiter: limiter });

  const first = await postJson(`${baseUrl}/api/gift-ideas`, { idea: 'A pastel bouquet' });
  assert.equal(first.status, 200);
  const second = await postJson(`${baseUrl}/api/gift-reports`, { idea: 'A pastel bouquet' });
  assert.equal(second.status, 201);
  const third = await postJson(`${baseUrl}/api/gift-ideas`, { idea: 'Another idea' });
  assert.equal(third.status, 429);
  assert.ok(Number(third.headers.get('retry-after')) > 0);
  assert.equal((await third.json()).ok, false);
  assert.match(third.headers.get('content-type'), /json/);
});

test('Phase 4 brand CSS, editable blocklist, and no-pure-black rules', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'styles.css'), 'utf8');
  const view = fs.readFileSync(path.join(ROOT_DIR, 'views', 'gift-ideas.html'), 'utf8');
  const client = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'gift-ideas.js'), 'utf8');
  const server = fs.readFileSync(path.join(ROOT_DIR, 'src', 'gift-ideas.js'), 'utf8');
  const blocklist = fs.readFileSync(DEFAULT_BLOCKLIST_PATH, 'utf8');

  for (const content of [css, view, client, server]) {
    assert.doesNotMatch(content, /#000\b|#000000\b/i);
    assert.doesNotMatch(content, /rgba?\(\s*0\s*,\s*0\s*,\s*0/i);
  }

  assert.match(css, /\.gift-3d-preview\s*\{[^}]*min-height:\s*220px/);
  assert.match(view, /Your text is logged/);
  for (const category of ['# Sexual content', '# Violence', '# Hateful content', '# Self-harm']) {
    assert.ok(blocklist.includes(category), `Blocklist should cover ${category}`);
  }
  assert.match(view, /id="gift-report-area"[\s\S]*id="report-idea-btn"/);
  assert.match(view, /id="ask-to-make-btn"/);
});
