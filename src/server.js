'use strict';

const http = require('node:http');
const path = require('node:path');
const { createApp } = require('./app');
const { openDatabase } = require('./db');

const ROOT_DIR = path.join(__dirname, '..');
const DEFAULT_DB_PATH = path.join(ROOT_DIR, 'database', 'bouquets.sqlite');

/** Load local .env values without overriding variables already set by the shell/host. */
function loadLocalEnv(envPath = path.join(ROOT_DIR, '.env')) {
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
}

/** Validate PORT from the environment so bad values fail with a clear message. */
function parsePort(value = process.env.PORT) {
  if (value === undefined || value === '') {
    return 3000;
  }

  const text = String(value);
  if (!/^\d+$/.test(text)) {
    throw new Error(`Invalid PORT value: "${text}". Expected an integer from 0 to 65535.`);
  }

  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT value: "${text}". Expected an integer from 0 to 65535.`);
  }

  return port;
}

/** Start HTTP server and return both handles so callers/tests can close them cleanly. */
async function startServer({
  port = process.env.PORT,
  dbPath = process.env.DATABASE_PATH || DEFAULT_DB_PATH,
  catalogPath = process.env.CATALOG_PATH,
} = {}) {
  const resolvedPort = parsePort(port);
  const db = openDatabase(dbPath);
  const app = createApp({
    db,
    catalogPath,
    blocklistPath: process.env.BLOCKLIST_PATH,
    logPath: process.env.PROMPT_LOG_PATH,
  });
  const server = http.createServer(app);

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(resolvedPort, resolve);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  return { server, db };
}

async function run() {
  loadLocalEnv();

  const { server, db } = await startServer();
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 'unknown';
  console.log(`Server running at http://localhost:${port}`);

  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`${signal} received, shutting down...`);

    server.close((serverError) => {
      let exitCode = 0;

      if (serverError) {
        console.error('Error closing HTTP server:', serverError);
        exitCode = 1;
      }

      try {
        db.close();
      } catch (dbError) {
        console.error('Error closing database:', dbError);
        exitCode = 1;
      }

      process.exitCode = exitCode;
    });

    // Let already-open keep-alive sockets finish while stopping idle connections promptly.
    server.closeIdleConnections?.();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`Failed to start server: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { loadLocalEnv, parsePort, startServer, DEFAULT_DB_PATH };
