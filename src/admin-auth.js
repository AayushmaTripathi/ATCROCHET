'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const COOKIE_NAME = 'atc_admin_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const ROOT_DIR = path.join(__dirname, '..');

/** Read .env file values as fallback when process.env lacks them. */
function readEnvFile(path) {
  try {
    const content = fs.readFileSync(path, 'utf8');
    const entries = {};
    for (const line of content.split(/\\r?\\n/)) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) entries[m[1]] = m[2];
    }
    return entries;
  } catch {
    return {};
  }
}

/** Admin credentials come only from .env / environment; never from source code. */
function loadAdminConfig(env = process.env) {
  let password = env.ADMIN_PASSWORD;
  let secret = env.SESSION_SECRET;
  // Fallback: read .env file if credentials not yet in process.env
  if (!password || !secret) {
    try {
      const content = fs.readFileSync(path.join(ROOT_DIR, '.env'), 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const pm = line.match(/^ADMIN_PASSWORD=(.*)$/);
        const sm = line.match(/^SESSION_SECRET=(.*)$/);
        if (pm && !password) password = pm[1];
        if (sm && !secret) secret = sm[1];
      }
    } catch {}
  }
  password = password || '';
  secret = secret || '';
  return {
    password: String(password),
    secret: String(secret),
    configured: String(password).length > 0 && String(secret).length >= 16,
  };
}

function constantTimeEqual(a, b) {
  const digestA = crypto.createHash('sha256').update(String(a)).digest();
  const digestB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function verifyPassword(input, expected) {
  if (typeof input !== 'string' || typeof expected !== 'string' || !expected) return false;
  return constantTimeEqual(input, expected);
}

/** HMAC-signed, stateless admin session cookie valid for 12 hours. */
function createSessionToken(secret, nowMs = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ exp: nowMs + SESSION_TTL_SECONDS * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifySessionToken(token, secret, nowMs = Date.now()) {
  if (typeof token !== 'string' || typeof secret !== 'string' || secret.length < 16) return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const expected = crypto.createHmac('sha256', secret).update(parts[0]).digest('base64url');
  if (!constantTimeEqual(parts[1], expected)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return Number.isFinite(payload.exp) && payload.exp > nowMs;
  } catch {
    return false;
  }
}

function parseCookies(header) {
  const cookies = {};
  if (typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function sessionCookieHeader(token, { secure = false, maxAge = SESSION_TTL_SECONDS } = {}) {
  const attributes = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
  ];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}

function clearSessionCookieHeader({ secure = false } = {}) {
  return sessionCookieHeader('', { secure, maxAge: 0 });
}

/** Simple per-IP login throttle so password guessing is slowed down. */
function createLoginRateLimiter({ maxAttempts = 8, windowMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const attempts = new Map();
  return {
    check(key) {
      const current = now();
      for (const [visitor, times] of attempts) {
        const fresh = times.filter((ts) => current - ts < windowMs);
        if (fresh.length === 0) attempts.delete(visitor);
        else attempts.set(visitor, fresh);
      }
      const times = attempts.get(key) || [];
      if (times.length >= maxAttempts) {
        return { allowed: false, retryAfterSeconds: Math.ceil(Math.max(1000, times[0] + windowMs - current) / 1000) };
      }
      times.push(current);
      attempts.set(key, times);
      return { allowed: true, retryAfterSeconds: 0 };
    },
    reset(key) {
      attempts.delete(key);
    },
  };
}

module.exports = {
  COOKIE_NAME,
  SESSION_TTL_SECONDS,
  loadAdminConfig,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  parseCookies,
  sessionCookieHeader,
  clearSessionCookieHeader,
  createLoginRateLimiter,
};
