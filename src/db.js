'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_code TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL,
    contact TEXT NOT NULL,
    date_needed TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    gift_card_message TEXT NOT NULL DEFAULT '',
    wrapping_color TEXT NOT NULL,
    wrapping_cost INTEGER NOT NULL CHECK (wrapping_cost >= 0),
    ribbon_id TEXT NOT NULL,
    ribbon_name TEXT NOT NULL,
    ribbon_cost INTEGER NOT NULL CHECK (ribbon_cost >= 0),
    currency TEXT NOT NULL,
    total INTEGER NOT NULL CHECK (total >= 0),
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'making', 'ready', 'delivered')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    flower_id TEXT NOT NULL,
    flower_name TEXT NOT NULL,
    color TEXT NOT NULL,
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    line_total INTEGER NOT NULL CHECK (line_total >= 0),
    UNIQUE (order_id, flower_id, color)
  );

  CREATE TABLE IF NOT EXISTS ready_made_availability (
    item_id TEXT PRIMARY KEY,
    available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1))
  );

  CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    message TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'hidden')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gift_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    prompt_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'dismissed')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS gift_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    prompt_text TEXT NOT NULL,
    name TEXT NOT NULL,
    contact TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'done', 'cancelled')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'hidden')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS portfolio (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    image_path TEXT NOT NULL,
    caption TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders (status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items (order_id);
  CREATE INDEX IF NOT EXISTS idx_feedback_status_created ON feedback (status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_gift_reports_status_created ON gift_reports (status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_gift_requests_status_created ON gift_requests (status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_reviews_status_created ON reviews (status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_portfolio_created ON portfolio (created_at DESC, id DESC);
`;

/** Create Phase 1+ tables idempotently so an existing Phase 0 database upgrades safely. */
function initSchema(db) {
  db.exec(SCHEMA_SQL);
}

/**
 * Open (or create) a SQLite database file, configure safe defaults, and ensure tables exist.
 */
function openDatabase(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new TypeError('A non-empty SQLite database path is required.');
  }

  const resolvedPath = filePath === ':memory:' ? filePath : path.resolve(filePath);

  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);

  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');

    if (resolvedPath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }

    // Verify that the file is readable SQLite data before reporting readiness.
    db.prepare('SELECT 1 AS ok').get();
    initSchema(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { openDatabase, initSchema };
