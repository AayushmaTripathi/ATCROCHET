'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const { createApp } = require('../src/app');
const { openDatabase } = require('../src/db');
const { escapeHtml } = require('../src/layout');
const { loadLocalEnv, parsePort } = require('../src/server');

const ROOT_DIR = path.join(__dirname, '..');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouquet-phase0-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return dir;
}

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections?.();
  });
}

test('catalog is valid JSON and marks dummy placeholders explicitly', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'catalog.json'), 'utf8'));

  assert.equal(catalog.currency, 'NPR');
  assert.ok(Number.isInteger(catalog.lead_time_days) && catalog.lead_time_days >= 0);
  assert.ok(Array.isArray(catalog.flowers) && catalog.flowers.length >= 2);
  assert.ok(Array.isArray(catalog.ribbons) && catalog.ribbons.length >= 1);
  assert.match(catalog._note, /DUMMY PLACEHOLDERS/);
});

test('SQLite database is created on disk and supports queries', (t) => {
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, 'nested', 'bouquets.sqlite');
  const db = openDatabase(dbPath);

  try {
    assert.equal(fs.existsSync(dbPath), true);
    assert.deepEqual({ ...db.prepare('SELECT 1 AS ok').get() }, { ok: 1 });
    assert.equal(db.prepare('PRAGMA journal_mode;').get().journal_mode, 'wal');
    assert.equal(db.prepare('PRAGMA foreign_keys;').get().foreign_keys, 1);
  } finally {
    db.close();
  }
});

test('port parsing validates environment input', () => {
  assert.equal(parsePort(undefined), 3000);
  assert.equal(parsePort(''), 3000);
  assert.equal(parsePort('0'), 0);
  assert.equal(parsePort('3456'), 3456);

  for (const invalid of ['abc', '-1', '65536', '30.5', '3000abc']) {
    assert.throws(() => parsePort(invalid), /Invalid PORT value/);
  }
});

test('loadLocalEnv ignores a missing .env and loads an existing one without overriding shell values', (t) => {
  const dir = makeTempDir(t);
  const missingPath = path.join(dir, 'missing.env');
  assert.doesNotThrow(() => loadLocalEnv(missingPath));

  const envPath = path.join(dir, '.env');
  const keyA = 'PHASE0_TEST_EXISTING_VALUE';
  const keyB = 'PHASE0_TEST_FILE_VALUE';
  process.env[keyA] = 'from-shell';
  delete process.env[keyB];

  t.after(() => {
    delete process.env[keyA];
    delete process.env[keyB];
  });

  fs.writeFileSync(envPath, `${keyA}=from-file\n${keyB}=loaded\n`, 'utf8');
  loadLocalEnv(envPath);

  assert.equal(process.env[keyA], 'from-shell');
  assert.equal(process.env[keyB], 'loaded');
});

test('escapeHtml escapes values before placing them in HTML', () => {
  assert.equal(escapeHtml('<b>"x"</b> & \'y\''), '&lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; &#39;y&#39;');
});

test('HTTP routes, shared layout, static CSS, and later-phase 404s', async (t) => {
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = openDatabase(dbPath);
  const { server, baseUrl } = await listen(createApp({ db }));

  try {
    await t.test('homepage renders inside shared ATCROCHET layout with working nav and DB check', async () => {
      const response = await fetch(`${baseUrl}/`);
      const html = await response.text();

      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/html/);
      assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
      assert.match(html, /<nav class="site-nav" aria-label="Main navigation">/);
      assert.match(html, /href="\/" aria-current="page">Home<\/a>/);
      assert.match(html, /href="\/customize">Customizer<\/a>/);
      assert.match(html, /<h1 id="homepage-title">ATCROCHET<\/h1>/);
      assert.match(html, /href="\/customize"/);
      assert.match(html, /href="\/css\/styles\.css"/);
      assert.doesNotMatch(html, /Handmade Bouquets/);
      // Phase 5 adds two TikTok iframes; no other iframes are allowed.
      const iframeUrls = [...html.matchAll(/<iframe[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]);
      assert.deepEqual(iframeUrls, [
        'https://www.tiktok.com/player/v1/7723929803920887079',
        'https://www.tiktok.com/player/v1/7720739317500382495',
      ]);
      assert.doesNotMatch(html, /\bNPR\b/);
      assert.doesNotMatch(html, /ADMIN_PASSWORD|SESSION_SECRET/);
    });

    await t.test('shared stylesheet is served', async () => {
      const response = await fetch(`${baseUrl}/css/styles.css`);
      const css = await response.text();

      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/css/);
      assert.match(css, /@media \(min-width: 56rem\)/);
    });

    await t.test('built pages are live while pages from later phases return 404', async () => {
      for (const route of ['/customize', '/ready-made', '/gift-ideas', '/feedback']) {
        const response = await fetch(`${baseUrl}${route}`);
        await response.text();
        assert.equal(response.status, 200, `${route} should be built`);
      }

      for (const route of ['/customizer']) {
        const response = await fetch(`${baseUrl}${route}`);
        const html = await response.text();

        assert.equal(response.status, 404, `${route} should not be built yet`);
        assert.match(response.headers.get('content-type'), /^text\/html/);
        assert.match(html, /<nav class="site-nav"/);
        assert.match(html, /Page not found/);
      }
    });

    await t.test('server templates and source files are not exposed as static files', async () => {
      for (const route of ['/views/layout.html', '/src/server.js', '/data/catalog.json', '/.env']) {
        const response = await fetch(`${baseUrl}${route}`);
        assert.equal(response.status, 404, `${route} must not be publicly served`);
      }
    });
  } finally {
    await closeServer(server);
    db.close();
  }
});

test('node src/server.js entry point starts with one command and serves the homepage', async (t) => {
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, 'runtime.sqlite');
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: '0',
      DATABASE_PATH: dbPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';

  const exited = once(child, 'exit');
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
  });

  try {
    const port = await new Promise((resolve, reject) => {
      const onExit = (code) => {
        clearTimeout(timeout);
        reject(new Error(`Server exited before listening (code ${code}).\nstdout: ${stdout}\nstderr: ${stderr}`));
      };

      const timeout = setTimeout(() => {
        child.off('exit', onExit);
        reject(new Error(`Timed out waiting for server startup.\nstdout: ${stdout}\nstderr: ${stderr}`));
      }, 10000);

      child.stdout.on('data', onData);

      function onData() {
        const match = stdout.match(/http:\/\/localhost:(\d+)/);
        if (match) {
          clearTimeout(timeout);
          child.off('exit', onExit);
          child.stdout.off('data', onData);
          resolve(Number(match[1]));
        }
      }

      child.once('exit', onExit);
    });

    const response = await fetch(`http://127.0.0.1:${port}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /<h1 id="homepage-title">/);
    assert.equal(fs.existsSync(dbPath), true);

    child.kill('SIGTERM');
    let exitTimeout;
    try {
      await Promise.race([
        exited,
        new Promise((_, reject) => {
          exitTimeout = setTimeout(() => reject(new Error('Server did not exit after SIGTERM')), 5000);
        }),
      ]);
    } finally {
      clearTimeout(exitTimeout);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
  }
});
