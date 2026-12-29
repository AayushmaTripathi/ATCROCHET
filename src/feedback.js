'use strict';

const { ValidationError } = require('./errors');

const NAME_MAX = 80;
const MESSAGE_MAX = 1000;
const PUBLIC_LIMIT = 30;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasControlChars(text, allowLineBreaks) {
  const pattern = allowLineBreaks
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/;
  return pattern.test(text);
}

/** Server-side validation for public feedback submissions. */
function validateFeedbackPayload(body) {
  const source = isPlainObject(body) ? body : {};
  const fieldErrors = {};

  const name = typeof source.name === 'string' ? source.name.trim() : '';
  if (!name || name.length > NAME_MAX || hasControlChars(name, false)) {
    fieldErrors.name = `Enter your name (1 to ${NAME_MAX} characters).`;
  }

  const message = typeof source.message === 'string' ? source.message.trim() : '';
  if (!message || message.length > MESSAGE_MAX || hasControlChars(message, true)) {
    fieldErrors.message = `Write a short message (1 to ${MESSAGE_MAX} characters).`;
  }

  const rating = source.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    fieldErrors.rating = 'Choose a rating from 1 to 5 stars.';
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ValidationError(fieldErrors);
  }
  return { name, message, rating };
}

/** Save feedback as pending; status is never taken from client input. */
function saveFeedback(db, feedback, { now = new Date() } = {}) {
  const createdAt = now.toISOString();
  const result = db.prepare(`
    INSERT INTO feedback (name, message, rating, status, created_at)
    VALUES (?, ?, ?, 'pending', ?)
  `).run(feedback.name, feedback.message, feedback.rating, createdAt);
  return { id: Number(result.lastInsertRowid), status: 'pending', createdAt };
}

/** Only approved feedback is ever shown publicly. */
function getApprovedFeedback(db) {
  return db.prepare(`
    SELECT name, message, rating, created_at
    FROM feedback
    WHERE status = 'approved'
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `).all(PUBLIC_LIMIT).map((row) => ({
    name: row.name,
    message: row.message,
    rating: row.rating,
    createdAt: row.created_at,
  }));
}

module.exports = {
  NAME_MAX,
  MESSAGE_MAX,
  PUBLIC_LIMIT,
  validateFeedbackPayload,
  saveFeedback,
  getApprovedFeedback,
};
