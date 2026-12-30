'use strict';

const path = require('node:path');
const express = require('express');
const { escapeHtml, renderPage, renderView, serializeJsonForHtml } = require('./layout');
const { DEFAULT_CATALOG_PATH, loadCatalog } = require('./catalog');
const {
  MIN_TOTAL_STEMS,
  MAX_QUANTITY_PER_OPTION,
  MAX_TOTAL_STEMS,
  quoteDesign,
  formatMoney,
} = require('./pricing');
const {
  getEarliestDate,
  formatDisplayDate,
  validateOrderPayload,
  buildDesignUrl,
  parseDesignFromSearch,
  saveOrder,
} = require('./orders');
const { ValidationError } = require('./errors');
const { listReadyMade } = require('./ready-made');
const {
  validateFeedbackPayload,
  saveFeedback,
  getApprovedFeedback,
} = require('./feedback');
const {
  DEFAULT_BLOCKLIST_PATH,
  DEFAULT_LOG_PATH,
  BLOCKED_MESSAGE,
  loadBlocklist,
  checkIdea,
  validateIdeaText,
  validateContactDetails,
  appendPromptLog,
  createRateLimiter,
  saveGiftReport,
  saveGiftRequest,
} = require('./gift-ideas');
const {
  loadAdminConfig,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  parseCookies,
  sessionCookieHeader,
  clearSessionCookieHeader,
  createLoginRateLimiter,
  COOKIE_NAME,
} = require('./admin-auth');
const {
  getAdminOverview,
  getApprovedReviews,
  getPortfolio,
  updateOrderStatus,
  setReadyMadeAvailability,
  addReview,
  setModerationStatus,
  addPortfolioImage,
} = require('./admin');
const { renderAdminOverview } = require('./admin-view');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');

const TIKTOK_URLS = [
  'https://www.tiktok.com/player/v1/7723929803920887079',
  'https://www.tiktok.com/player/v1/7720739317500382495',
];

const NOT_FOUND_CONTENT = [
  '<section class="paper-card status-card" aria-labelledby="not-found-title">',
  '  <p class="script-kicker">oopsie!</p>',
  '  <h1 id="not-found-title">Page not found</h1>',
  '  <p class="hero-text">That page is not part of the shop yet, or the link is incorrect.</p>',
  '  <div class="button-row">',
  '    <a class="btn btn-primary" href="/">Back to home</a>',
  '    <a class="btn btn-secondary" href="/customize">Build a bouquet</a>',
  '  </div>',
  '</section>',
].join('\n');

const ERROR_CONTENT = [
  '<section class="paper-card status-card" aria-labelledby="error-title">',
  '  <p class="script-kicker">oh no</p>',
  '  <h1 id="error-title">Something went wrong</h1>',
  '  <p><a href="/">Return to the homepage</a></p>',
  '</section>',
].join('\n');

const PLACEHOLDER_DOODLES = ['doodle-rose', 'doodle-tulip', 'doodle-flower'];

/** Phase 3: ready-made item cards with placeholder doodles until real photos exist. */
function renderReadyMadeGrid(items, currency) {
  if (items.length === 0) {
    return '<p class="summary-empty">No ready-made bouquets are listed right now. You can still build your own!</p>';
  }
  const cards = items.map((item, index) => {
    const doodleId = PLACEHOLDER_DOODLES[index % PLACEHOLDER_DOODLES.length];
    const photoHtml = item.photo
      ? `<img src="${escapeHtml(item.photo)}" alt="${escapeHtml(item.name)} bouquet" loading="lazy">`
      : [
          '<div class="photo-placeholder">',
          `  <svg class="doodle" aria-hidden="true" focusable="false"><use href="#${doodleId}"></use></svg>`,
          '  <span>Photo coming soon</span>',
          '</div>',
        ].join('\n');
    const availabilityHtml = item.available
      ? '<span class="stock-badge is-available">Available</span>'
      : '<span class="stock-badge is-unavailable">Currently unavailable</span>';

    return [
      `<article class="readymade-card paper-card${item.available ? '' : ' is-sold-out'}" data-item-id="${escapeHtml(item.id)}">`,
      `  <div class="readymade-photo">${photoHtml}${availabilityHtml}</div>`,
      '  <div class="readymade-info">',
      `    <h3>${escapeHtml(item.name)}</h3>`,
      `    <p class="readymade-price">${escapeHtml(formatMoney(item.price, currency))}</p>`,
      '  </div>',
      '</article>',
    ].join('\n');
  });
  return `<div class="readymade-grid">\n${cards.join('\n')}\n</div>`;
}

/** Phase 3: only approved feedback entries are ever shown publicly. */
function renderApprovedFeedback(entries) {
  if (entries.length === 0) {
    return '<p class="summary-empty">No approved feedback yet—check back soon!</p>';
  }
  const cards = entries.map((entry) => {
    const stars = Array.from({ length: entry.rating }, () => (
      '<svg class="doodle doodle-xs" aria-hidden="true" focusable="false"><use href="#doodle-star"></use></svg>'
    )).join('');
    return [
      '<li class="feedback-card paper-card">',
      `  <div class="rating-stars" role="img" aria-label="${entry.rating} out of 5 stars">${stars}</div>`,
      `  <blockquote>${escapeHtml(entry.message)}</blockquote>`,
      `  <p class="feedback-author">— ${escapeHtml(entry.name)}</p>`,
      '</li>',
    ].join('\n');
  });
  return `<ul class="feedback-list">\n${cards.join('\n')}\n</ul>`;
}

/** Phase 5: approved admin reviews for the homepage. */
function renderHomepageReviews(reviews) {
  if (reviews.length === 0) {
    return '<p class="summary-empty">Kind words from our customers will appear here soon.</p>';
  }
  return `<ul class="review-list">\n${reviews.map((review) => [
    '<li class="review-card paper-card">',
    `  <p class="review-quote">“${escapeHtml(review.text)}”</p>`,
    '  <svg class="doodle doodle-xs" aria-hidden="true" focusable="false"><use href="#doodle-heart"></use></svg>',
    '</li>',
  ].join('\n')).join('\n')}\n</ul>`;
}

/** Phase 5: uploaded portfolio images for the homepage. */
function renderHomepagePortfolio(portfolio) {
  if (portfolio.length === 0) {
    return [
      '<div class="portfolio-grid"><div class="photo-placeholder portfolio-placeholder">',
      '  <svg class="doodle" aria-hidden="true" focusable="false"><use href="#doodle-bow"></use></svg>',
      '  <span>Our bouquet photos are coming soon</span>',
      '</div></div>',
    ].join('\n');
  }
  return `<div class="portfolio-grid">\n${portfolio.map((item) => [
    '<figure class="portfolio-item paper-card">',
    `  <img src="${escapeHtml(item.image_path)}" alt="${escapeHtml(item.caption)}" loading="lazy">`,
    `  <figcaption>${escapeHtml(item.caption)}</figcaption>`,
    '</figure>',
  ].join('\n')).join('\n')}\n</div>`;
}

/** Phase 5: two embedded TikTok videos. */
function renderTikTokVideos() {
  return `<div class="tiktok-grid">\n${TIKTOK_URLS.map((url) => [
    '<div class="tiktok-card paper-card">',
    `  <iframe src="${url}" title="ATCROCHET bouquet video on TikTok" loading="lazy" allow="fullscreen; autoplay; encrypted-media; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`,
    '</div>',
  ].join('\n')).join('\n')}\n</div>`;
}

function requireJson(req, res, next) {
  if (!req.headers['content-type'] || !req.headers['content-type'].includes('application/json')) {
    res.status(415).json({
      ok: false,
      error: 'Please send the request as JSON (Content-Type: application/json).',
      fieldErrors: {},
    });
    return;
  }
  next();
}

/** Accept JSON or URL-encoded form bodies on admin endpoints. */
function parseAdminBody(req, res, next) {
  const contentType = String(req.headers['content-type'] || '');
  if (contentType.includes('application/x-www-form-urlencoded')) {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 3 * 1024 * 1024) {
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        const params = new URLSearchParams(raw);
        req.body = Object.fromEntries(params.entries());
        next();
      } catch {
        res.status(400).json({ ok: false, error: 'Invalid form data.' });
      }
    });
    return;
  }
  express.json({ limit: '3mb' })(req, res, next);
}

/** Create and configure the Express app. */
function createApp({
  db,
  catalogPath = DEFAULT_CATALOG_PATH,
  now = () => new Date,
  logPath = DEFAULT_LOG_PATH,
  blocklistPath = DEFAULT_BLOCKLIST_PATH,
  rateLimiter,
} = {}) {
  const app = express();

  // Serve static files from public/.
  app.use(express.static(PUBLIC_DIR));

  // Body parsing for JSON APIs (16kb keeps large feedback submissions returning 413).
  app.use('/api', express.json({ limit: '16kb' }));

  // ============================================================
  // PHASE 0 / 5: Homepage (approved reviews, portfolio, TikTok)
  // ============================================================
  app.get('/', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const html = renderView('home.html', {
        title: 'ATCROCHET | Home',
        activePath: '/',
        replacements: {
          approved_reviews: renderHomepageReviews(getApprovedReviews(db)),
          portfolio: renderHomepagePortfolio(getPortfolio(db)),
          tiktok_videos: renderTikTokVideos(),
        },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // PHASE 1 + 2 + 6: Customizer page
  // ============================================================
  app.get('/customize', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const catalog = loadCatalog(catalogPath);
      const currentTime = now();
      const earliestDate = getEarliestDate(catalog, currentTime);
      const earliestDateFormatted = formatDisplayDate(earliestDate);

      const searchParams = new URLSearchParams(req.url.split('?')[1] || '');
      const { design, hadInvalidInput } = parseDesignFromSearch(searchParams, catalog);
      const quote = quoteDesign(design, catalog);
      const reopenUrl = buildDesignUrl(quote);

      const bootstrap = {
        catalog,
        limits: {
          minTotalStems: MIN_TOTAL_STEMS,
          maxTotalStems: MAX_TOTAL_STEMS,
          maxQuantityPerOption: MAX_QUANTITY_PER_OPTION,
          sizeOptions: catalog.size_options,
        },
        earliestDate,
        earliestDateFormatted,
        initialDesign: design,
        initialQuote: quote,
        reopenUrl,
        hadInvalidInput,
      };

      const html = renderView('customize.html', {
        title: 'Build Your Bouquet | ATCROCHET',
        activePath: '/customize',
        scripts: ['/js/pricing.js', '/js/bouquet-preview.js', '/js/bouquet-3d.js', '/js/customizer.js'],
        replacements: {
          bootstrap_json: serializeJsonForHtml(bootstrap),
          earliest_date: earliestDate,
          earliest_date_formatted: earliestDateFormatted,
          link_notice: hadInvalidInput
            ? '<p class="mini-hint">We adjusted part of that design link to match the current catalog.</p>'
            : '',
        },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // PHASE 3: Ready-made and feedback pages
  // ============================================================
  app.get('/ready-made', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const catalog = loadCatalog(catalogPath);
      const items = listReadyMade(db, catalog);
      const html = renderView('ready-made.html', {
        title: 'Ready-made | ATCROCHET',
        activePath: '/ready-made',
        replacements: {
          ready_made_grid: renderReadyMadeGrid(items, catalog.currency),
        },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  app.get('/feedback', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const entries = getApprovedFeedback(db);
      const html = renderView('feedback.html', {
        title: 'Your Feedback | ATCROCHET',
        activePath: '/feedback',
        scripts: ['/js/feedback.js'],
        replacements: {
          approved_feedback: renderApprovedFeedback(entries),
        },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // PHASE 4: Gift ideas page
  // ============================================================
  app.get('/gift-ideas', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const html = renderView('gift-ideas.html', {
        title: 'Gift Idea Helper | ATCROCHET',
        activePath: '/gift-ideas',
        scripts: ['/js/gift-ideas.js'],
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // PHASE 1: Orders API
  // ============================================================
  app.post('/api/orders', requireJson, (req, res, next) => {
    try {
      const catalog = loadCatalog(catalogPath);
      const currentTime = now();
      const { customer, quote } = validateOrderPayload(req.body, { catalog, now: currentTime });
      const saved = saveOrder(db, { customer, quote }, { now: () => currentTime });

      res.status(201).json({
        ok: true,
        orderCode: saved.orderCode,
        createdAt: saved.createdAt,
        status: 'new',
        currency: quote.currency,
        total: quote.total,
        totalFormatted: formatMoney(quote.total, quote.currency),
        dateNeeded: customer.dateNeeded,
        dateNeededFormatted: formatDisplayDate(customer.dateNeeded),
        quote,
        reopenUrl: buildDesignUrl(quote),
      });
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // PHASE 3: Feedback API
  // ============================================================
  app.post('/api/feedback', requireJson, (req, res, next) => {
    try {
      // Never trust client-provided status; always save as pending.
      const payload = { ...req.body };
      delete payload.status;
      const validated = validateFeedbackPayload(payload);
      const saved = saveFeedback(db, validated, { now: now() });
      res.status(201).json({ ok: true, status: 'pending', id: saved.id });
    } catch (error) {
      if (error instanceof ValidationError) {
        res.status(400).json({ ok: false, error: error.message, fieldErrors: error.fieldErrors || {} });
        return;
      }
      next(error);
    }
  });

  // ============================================================
  // PHASE 4: Gift ideas API
  // ============================================================
  const giftBlocklist = loadBlocklist(blocklistPath);
  const giftRateLimiter = rateLimiter || createRateLimiter();
  const giftReportLimiter = rateLimiter || createRateLimiter({ maxRequests: 30 });

  function checkGiftRateLimit(req, res, limiter) {
    const visitor = req.ip || req.socket?.remoteAddress || 'unknown';
    const result = limiter.check(visitor);
    if (!result.allowed) {
      res.set('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: 'Too many requests. Please try again later.',
        retryAfter: result.retryAfterSeconds,
      });
      return false;
    }
    return true;
  }

  app.post('/api/gift-ideas', requireJson, (req, res, next) => {
    if (!checkGiftRateLimit(req, res, giftRateLimiter)) return;
    try {
      const { error, prompt } = validateIdeaText(req.body);
      if (error) {
        res.status(400).json({ ok: false, error, fieldErrors: { idea: error } });
        return;
      }

      const blocked = checkIdea(prompt, giftBlocklist);
      const nowTime = now();
      appendPromptLog(logPath, { time: nowTime, result: blocked.blocked ? 'block' : 'pass', prompt });

      if (!blocked.allowed) {
        res.status(200).json({ ok: true, allowed: false, message: BLOCKED_MESSAGE });
        return;
      }
      res.status(200).json({ ok: true, allowed: true, prompt });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/gift-reports', requireJson, (req, res, next) => {
    if (!checkGiftRateLimit(req, res, giftReportLimiter)) return;
    try {
      const { idea } = req.body || {};
      if (!idea || typeof idea !== 'string' || !idea.trim()) {
        res.status(400).json({ ok: false, error: 'Please describe what you would like to report.', fieldErrors: { idea: 'Required.' } });
        return;
      }
      const saved = saveGiftReport(db, idea.trim(), { now: new Date() });
      res.status(201).json({ ok: true, status: saved.status, id: saved.id });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/gift-requests', requireJson, (req, res, next) => {
    if (!checkGiftRateLimit(req, res, giftRateLimiter)) return;
    try {
      const { idea, name, contact } = req.body || {};
      const { error, prompt } = validateIdeaText({ idea });
      if (error) {
        res.status(400).json({ ok: false, error, fieldErrors: { idea: error } });
        return;
      }

      const blocked = checkIdea(prompt, giftBlocklist);
      if (!blocked.allowed) {
        res.status(400).json({ ok: false, error: BLOCKED_MESSAGE, fieldErrors: { idea: BLOCKED_MESSAGE } });
        return;
      }

      const { name: validName, contact: validContact, fieldErrors } = validateContactDetails({ name, contact });
      if (Object.keys(fieldErrors).length > 0) {
        res.status(400).json({ ok: false, error: 'Please check the highlighted fields.', fieldErrors });
        return;
      }

      const saved = saveGiftRequest(db, { name: validName, contact: validContact, prompt }, { now: new Date() });
      res.status(201).json({ ok: true, status: saved.status, id: saved.id });
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // PHASE 5: Admin authentication and dashboard
  // ============================================================
  const loginRateLimiter = createLoginRateLimiter();

  function getVisitorKey(req) {
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  function getAdminSession(req) {
    const config = loadAdminConfig();
    if (!config.configured) return { config, valid: false };
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies[COOKIE_NAME];
    return {
      config,
      valid: Boolean(token && verifySessionToken(token, config.secret, Date.now())),
    };
  }

  function requireAdminApi(req, res, next) {
    const { config, valid } = getAdminSession(req);
    if (!config.configured) {
      res.status(503).json({ ok: false, error: 'Admin is not configured. Set ADMIN_PASSWORD and SESSION_SECRET in .env.' });
      return;
    }
    if (!valid) {
      res.status(401).json({ ok: false, error: 'Please sign in to the admin panel.' });
      return;
    }
    next();
  }

  function requireAdminPage(req, res, next) {
    const { valid } = getAdminSession(req);
    if (!valid) {
      res.redirect('/admin-login');
      return;
    }
    next();
  }

  app.get('/admin-login', (req, res, next) => {
    try {
      const html = renderView('admin-login.html', {
        title: 'ATCROCHET | Admin sign in',
        activePath: '/admin-login',
        scripts: ['/js/admin-login.js'],
        replacements: { admin_setup_notice: '' },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/admin/login', parseAdminBody, (req, res) => {
    const config = loadAdminConfig();
    if (!config.configured) {
      res.status(503).json({ ok: false, error: 'Admin is not configured. Set ADMIN_PASSWORD and SESSION_SECRET in .env.' });
      return;
    }
    const key = getVisitorKey(req);
    const rate = loginRateLimiter.check(key);
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({ ok: false, error: 'Too many sign-in attempts. Please try again later.' });
      return;
    }

    const body = typeof req.body === 'object' && req.body ? req.body : {};
    const password = typeof body.password === 'string' ? body.password.trim() : '';
    if (!verifyPassword(password, config.password)) {
      res.status(401).json({ ok: false, error: 'Incorrect password. Please try again.' });
      return;
    }

    loginRateLimiter.reset(key);
    const token = createSessionToken(config.secret);
    res.set('Set-Cookie', sessionCookieHeader(token, { secure: process.env.NODE_ENV === 'production' }));
    res.status(200).json({ ok: true });
  });

  app.post('/api/admin/logout', (req, res) => {
    res.set('Set-Cookie', clearSessionCookieHeader({ secure: process.env.NODE_ENV === 'production' }));
    res.status(200).json({ ok: true });
  });

  app.get('/api/admin/session', (req, res) => {
    const { valid } = getAdminSession(req);
    if (!valid) {
      res.status(401).json({ ok: false, authenticated: false });
      return;
    }
    res.status(200).json({ ok: true, authenticated: true });
  });

  app.get('/admin', requireAdminPage, (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const catalog = loadCatalog(catalogPath);
      const overview = getAdminOverview(db, catalog);
      const html = renderView('admin-dashboard.html', {
        title: 'ATCROCHET | Admin dashboard',
        activePath: '/admin',
        scripts: ['/js/admin.js'],
        replacements: {
          admin_overview: renderAdminOverview(overview, catalog.currency),
        },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/admin/orders/:id/status', requireAdminApi, parseAdminBody, (req, res) => {
    const result = updateOrderStatus(db, req.params.id, req.body && req.body.status);
    res.status(result.ok ? 200 : 400).json(result.ok ? { ok: true } : { ok: false, error: result.error });
  });

  app.post('/api/admin/availability', requireAdminApi, parseAdminBody, (req, res) => {
    const catalog = loadCatalog(catalogPath);
    const body = req.body || {};
    const available = body.available === true || body.available === 1 || body.available === 'true' || body.available === '1';
    const result = setReadyMadeAvailability(db, catalog, body.itemId, available);
    res.status(result.ok ? 200 : 400).json(result.ok ? { ok: true } : { ok: false, error: result.error });
  });

  app.post('/api/admin/reviews', requireAdminApi, parseAdminBody, (req, res) => {
    const result = addReview(db, req.body, { now: now() });
    res.status(result.ok ? 201 : 400).json(result.ok
      ? { ok: true, id: result.id, status: result.status }
      : { ok: false, error: result.error });
  });

  app.post('/api/admin/reviews/:id/status', requireAdminApi, parseAdminBody, (req, res) => {
    const result = setModerationStatus(db, 'reviews', req.params.id, req.body && req.body.status);
    res.status(result.ok ? 200 : 400).json(result.ok ? { ok: true } : { ok: false, error: result.error });
  });

  app.post('/api/admin/feedback/:id/status', requireAdminApi, parseAdminBody, (req, res) => {
    const result = setModerationStatus(db, 'feedback', req.params.id, req.body && req.body.status);
    res.status(result.ok ? 200 : 400).json(result.ok ? { ok: true } : { ok: false, error: result.error });
  });

  app.post('/api/admin/portfolio', requireAdminApi, parseAdminBody, (req, res) => {
    try {
      const result = addPortfolioImage(db, req.body, { now: now(), uploadsDir: UPLOADS_DIR });
      res.status(result.ok ? 201 : 400).json(result.ok
        ? { ok: true, id: result.id, imagePath: result.imagePath }
        : { ok: false, error: result.error });
    } catch (error) {
      if (error.code === 'EEXIST') {
        res.status(500).json({ ok: false, error: 'Could not save that image. Please try again.' });
        return;
      }
      throw error;
    }
  });

  // All other /api/* routes return JSON 404.
  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'API endpoint not found.' });
  });

  // API errors - always JSON, never HTML.
  app.use('/api', (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    if (err instanceof ValidationError) {
      res.status(400).json({ ok: false, error: err.message, fieldErrors: err.fieldErrors || {} });
      return;
    }
    if (err.type === 'entity.too.large' || err.status === 413) {
      res.status(413).json({ ok: false, error: 'That request is too large.', fieldErrors: {} });
      return;
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      res.status(400).json({
        ok: false,
        error: 'The request body must be a valid JSON object.',
        fieldErrors: {},
      });
      return;
    }

    console.error('API request failed:', err.message);
    res.status(500).json({
      ok: false,
      error: 'We could not process your request right now. Please try again in a moment.',
      fieldErrors: {},
    });
  });

  // Default 404 page.
  app.use((req, res) => {
    const html = renderPage({
      title: 'Page not found | ATCROCHET',
      content: NOT_FOUND_CONTENT,
      activePath: req.path,
    });
    res.status(404).type('html').send(html);
  });

  // Error handler.
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    console.error('Request failed:', err.message);
    const html = renderPage({
      title: 'Something went wrong | ATCROCHET',
      content: ERROR_CONTENT,
      activePath: req.path,
    });
    res.status(500).type('html').send(html);
  });

  return app;
}

module.exports = { createApp };
