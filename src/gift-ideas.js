'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isValidContact } = require('./orders');

const DEFAULT_BLOCKLIST_PATH = path.join(__dirname, '..', 'data', 'blocklist.txt');
const DEFAULT_LOG_PATH = path.join(__dirname, '..', 'logs', 'prompts.log');
const MAX_IDEA_LENGTH = 1000;
const BLOCKED_MESSAGE = 'Your idea contains inappropriate content, please modify and try again.';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasControlChars(text, allowLineBreaks) {
  const pattern = allowLineBreaks
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/;
  return pattern.test(text);
}

/** Read the shop-editable blocklist fresh on each check so edits need no restart. */
function loadBlocklist(blocklistPath = DEFAULT_BLOCKLIST_PATH) {
  const raw = fs.readFileSync(blocklistPath, 'utf8');
  const entries = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line.replace(/#.*$/, '').trim().toLowerCase();
    if (cleaned && cleaned.length <= 100) entries.add(cleaned);
  }
  return [...entries];
}

/** Match whole words/phrases only so innocent words containing a term are not blocked. */
function checkIdea(text, blocklist) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const phrase of blocklist) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ +/g, '\\s+');
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (pattern.test(normalized)) {
      return { allowed: false, blocked: true };
    }
  }
  return { allowed: true, blocked: false };
}

function validateIdeaText(input) {
  const source = isPlainObject(input) ? input : {};
  const raw = typeof source.idea === 'string' ? source.idea.replace(/\r\n?/g, '\n').trim() : '';
  if (!raw || raw.length > MAX_IDEA_LENGTH) {
    return { error: `Describe your gift idea (1 to ${MAX_IDEA_LENGTH} characters).`, prompt: '' };
  }
  if (hasControlChars(raw, true)) {
    return { error: 'Your idea contains unsupported characters.', prompt: '' };
  }
  return { error: null, prompt: raw };
}

function validateContactDetails(input) {
  const source = isPlainObject(input) ? input : {};
  const fieldErrors = {};
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  if (!name || name.length > 80 || hasControlChars(name, false)) {
    fieldErrors.name = 'Enter your name (1 to 80 characters).';
  }
  const contact = typeof source.contact === 'string' ? source.contact.trim() : '';
  if (!isValidContact(contact)) {
    fieldErrors.contact = 'Enter a valid phone number or social handle (for example, a phone number or @username).';
  }
  return { name, contact, fieldErrors };
}

/** Append one JSON line per checked prompt: time, pass/block result, and the prompt text. */
function appendPromptLog(logPath, entry) {
  const resolved = path.resolve(logPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const line = JSON.stringify({
    time: entry.time instanceof Date ? entry.time.toISOString() : String(entry.time),
    result: entry.result,
    prompt: entry.prompt,
  });
  fs.appendFileSync(resolved, `${line}\n`, 'utf8');
}

/** Simple in-memory per-visitor limit; a restart clears counters, which is fine for this shop. */
function createRateLimiter({ maxRequests = 12, windowMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const hits = new Map();

  return {
    check(key) {
      const current = now();
      for (const [visitor, timestamps] of hits) {
        const fresh = timestamps.filter((ts) => current - ts < windowMs);
        if (fresh.length === 0) hits.delete(visitor);
        else hits.set(visitor, fresh);
      }

      const timestamps = hits.get(key) || [];
      if (timestamps.length >= maxRequests) {
        const retryAfterMs = Math.max(1000, timestamps[0] + windowMs - current);
        return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
      }
      timestamps.push(current);
      hits.set(key, timestamps);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

/** Save a user report about a result for the admin to review in Phase 5. */
function saveGiftReport(db, prompt, { now = new Date() } = {}) {
  const result = db.prepare(
    "INSERT INTO gift_reports (prompt_text, status, created_at) VALUES (?, 'new', ?)",
  ).run(prompt, now.toISOString());
  return { id: Number(result.lastInsertRowid), status: 'new' };
}

/** Save a "Ask us to make this" custom request with contact details for the admin. */
function saveGiftRequest(db, { name, contact, prompt }, { now = new Date() } = {}) {
  const result = db.prepare(`
    INSERT INTO gift_requests (prompt_text, name, contact, status, created_at)
    VALUES (?, ?, ?, 'new', ?)
  `).run(prompt, name, contact, now.toISOString());
  return { id: Number(result.lastInsertRowid), status: 'new' };
}

module.exports = {
  DEFAULT_BLOCKLIST_PATH,
  DEFAULT_LOG_PATH,
  MAX_IDEA_LENGTH,
  BLOCKED_MESSAGE,
  loadBlocklist,
  checkIdea,
  validateIdeaText,
  validateContactDetails,
  appendPromptLog,
  createRateLimiter,
  saveGiftReport,
  saveGiftRequest,
};
