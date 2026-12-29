'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { listReadyMade } = require('./ready-made');

const ORDER_STATUSES = ['new', 'making', 'ready', 'delivered'];
const MODERATION_STATUSES = ['pending', 'approved', 'hidden'];
const MAX_REVIEW_LENGTH = 1000;
const MAX_CAPTION_LENGTH = 160;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

const IMAGE_TYPES = {
  png: { ext: 'png', matches: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpeg: { ext: 'jpg', matches: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  gif: { ext: 'gif', matches: (b) => b.length >= 6 && (b.subarray(0, 6).toString('ascii') === 'GIF87a' || b.subarray(0, 6).toString('ascii') === 'GIF89a') },
  webp: { ext: 'webp', matches: (b) => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasControlChars(text) {
  return /[\u0000-\u001f\u007f]/.test(text);
}

function parseId(value) {
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

/** Load everything the admin dashboard displays, with itemized order lines. */
function getAdminOverview(db, catalog) {
  const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC, id DESC LIMIT 100').all();
  const items = db.prepare('SELECT * FROM order_items ORDER BY order_id, id').all();
  const itemsByOrder = new Map();
  for (const item of items) {
    if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
    itemsByOrder.get(item.order_id).push(item);
  }

  return {
    orders: orders.map((order) => ({ ...order, items: itemsByOrder.get(order.id) || [] })),
    reports: db.prepare('SELECT * FROM gift_reports ORDER BY created_at DESC, id DESC LIMIT 100').all(),
    requests: db.prepare('SELECT * FROM gift_requests ORDER BY created_at DESC, id DESC LIMIT 100').all(),
    feedback: db.prepare('SELECT * FROM feedback ORDER BY created_at DESC, id DESC LIMIT 100').all(),
    reviews: db.prepare('SELECT * FROM reviews ORDER BY created_at DESC, id DESC LIMIT 100').all(),
    portfolio: db.prepare('SELECT * FROM portfolio ORDER BY created_at DESC, id DESC LIMIT 60').all(),
    readyMade: listReadyMade(db, catalog),
  };
}

function getApprovedReviews(db) {
  return db.prepare(`
    SELECT text, created_at FROM reviews
    WHERE status = 'approved'
    ORDER BY created_at DESC, id DESC
    LIMIT 12
  `).all();
}

function getPortfolio(db) {
  return db.prepare('SELECT image_path, caption, created_at FROM portfolio ORDER BY created_at DESC, id DESC LIMIT 12').all();
}

function updateOrderStatus(db, rawId, status) {
  const id = parseId(rawId);
  if (!id || !ORDER_STATUSES.includes(status)) {
    return { ok: false, error: 'Invalid order or status.' };
  }
  const result = db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, id);
  return result.changes === 1
    ? { ok: true }
    : { ok: false, error: 'That order was not found.' };
}

function setReadyMadeAvailability(db, catalog, itemId, available) {
  const validIds = new Set((catalog.ready_made || []).map((item) => item.id));
  if (typeof itemId !== 'string' || !validIds.has(itemId)) {
    return { ok: false, error: 'That ready-made bouquet is not in the catalog.' };
  }
  if (typeof available !== 'boolean' && available !== 0 && available !== 1) {
    return { ok: false, error: 'Availability must be true or false.' };
  }
  db.prepare(`
    INSERT INTO ready_made_availability (item_id, available) VALUES (?, ?)
    ON CONFLICT (item_id) DO UPDATE SET available = excluded.available
  `).run(itemId, available ? 1 : 0);
  return { ok: true };
}

function addReview(db, body, { now = new Date() } = {}) {
  const source = isPlainObject(body) ? body : {};
  const text = typeof source.text === 'string' ? source.text.replace(/\r\n?/g, '\n').trim() : '';
  if (!text || text.length > MAX_REVIEW_LENGTH || hasControlChars(text)) {
    return { ok: false, error: `Write review text (1 to ${MAX_REVIEW_LENGTH} characters).` };
  }
  const result = db.prepare(
    "INSERT INTO reviews (text, status, created_at) VALUES (?, 'pending', ?)",
  ).run(text, now.toISOString());
  return { ok: true, id: Number(result.lastInsertRowid), status: 'pending' };
}

function setModerationStatus(db, table, rawId, status) {
  if (table !== 'reviews' && table !== 'feedback') {
    throw new TypeError('Unsupported moderation table.');
  }
  const id = parseId(rawId);
  if (!id || !MODERATION_STATUSES.includes(status)) {
    return { ok: false, error: 'Invalid entry or status.' };
  }
  const result = db.prepare(`UPDATE ${table} SET status = ? WHERE id = ?`).run(status, id);
  return result.changes === 1
    ? { ok: true }
    : { ok: false, error: 'That entry was not found.' };
}

/**
 * Validate and store a base64 image data URL from the admin upload form.
 * Only real PNG/JPEG/GIF/WebP bytes are accepted (no SVG or executable files),
 * capped at 2 MB. The filename is generated on the server, never trusted from the client.
 */
function addPortfolioImage(db, body, { now = new Date(), uploadsDir } = {}) {
  if (!uploadsDir) throw new TypeError('uploadsDir is required.');
  const source = isPlainObject(body) ? body : {};
  const caption = typeof source.caption === 'string' ? source.caption.replace(/\r\n?/g, ' ').trim() : '';
  if (!caption || caption.length > MAX_CAPTION_LENGTH || hasControlChars(caption)) {
    return { ok: false, error: `Write a caption (1 to ${MAX_CAPTION_LENGTH} characters).` };
  }

  const match = typeof source.imageDataUrl === 'string'
    ? source.imageDataUrl.match(/^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match) {
    return { ok: false, error: 'Choose a PNG, JPEG, GIF, or WebP image.' };
  }
  const mime = match[1];
  const base64 = match[2];
  if (base64.length % 4 !== 0) {
    return { ok: false, error: 'That image appears to be corrupted.' };
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES || buffer.toString('base64') !== base64) {
    return { ok: false, error: 'Images must be valid and 2 MB or smaller.' };
  }
  if (!IMAGE_TYPES[mime].matches(buffer)) {
    return { ok: false, error: 'That file does not match a supported image format.' };
  }

  const filename = `portfolio-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${IMAGE_TYPES[mime].ext}`;
  fs.mkdirSync(uploadsDir, { recursive: true });
  const target = path.join(uploadsDir, filename);
  fs.writeFileSync(target, buffer, { flag: 'wx' });

  try {
    const result = db.prepare(
      'INSERT INTO portfolio (image_path, caption, created_at) VALUES (?, ?, ?)',
    ).run(`/uploads/${filename}`, caption, now.toISOString());
    return { ok: true, id: Number(result.lastInsertRowid), imagePath: `/uploads/${filename}` };
  } catch (error) {
    fs.rmSync(target, { force: true });
    throw error;
  }
}

module.exports = {
  ORDER_STATUSES,
  MODERATION_STATUSES,
  MAX_REVIEW_LENGTH,
  MAX_CAPTION_LENGTH,
  MAX_UPLOAD_BYTES,
  getAdminOverview,
  getApprovedReviews,
  getPortfolio,
  updateOrderStatus,
  setReadyMadeAvailability,
  addReview,
  setModerationStatus,
  addPortfolioImage,
};
