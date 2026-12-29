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
  SHOP_TIMEZONE,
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

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VIEWS_DIR = path.join(__dirname, '..', 'views');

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

function renderReadyMadeGrid(items, currency) {
  if (items.length === 0) {
    return '<p class="summary-empty">No ready-made bouquets are listed right now. You can still build your own!</p>';
  }
  const cards = items.map((item, index) => {
    const doodleId = PLACEHOLDER_DOODLES[index % PLACEHOLDER_DOODLES.length];
    const photoHtml = item.photo
      ? '<img src="' + escapeHtml(item.photo) + '\" alt="' + escapeHtml(item.name) + ' bouquet\" loading=\"lazy\">'
      : [
          '<div class="photo-placeholder">',
          '  <svg class="doodle" aria-hidden="true" focusable="false"><use href="#' + doodleId + '"></use></svg>',
          '  <span>Photo coming soon</span>',
          '</div>',
        ].join('\n');
    const availabilityHtml = item.available
      ? '<span class="stock-badge is-available">Available</span>'
      : '<span class="stock-badge is-unavailable">Currently unavailable</span>';

    return [
      '<article class="readymade-card paper-card' + (item.available ? '' : ' is-sold-out') + '\" data-item-id="' + escapeHtml(item.id) + '">',
      '  <div class="readymade-photo">' + photoHtml + availabilityHtml + '</div>',
      '  <div class="readymade-info">',
      '    <h3>' + escapeHtml(item.name) + '</h3>',
      '    <p class="readymade-price">' + escapeHtml(formatMoney(item.price, currency)) + '</p>',
      '  </div>',
      '</article>',
    ].join('\n');
  });
  return '<div class="readymade-grid">\n' + cards.join('\n') + '\n</div>';
}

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
      '  <div class="rating-stars" role="img" aria-label="' + entry.rating + ' out of 5 stars">' + stars + '</div>',
      '  <blockquote>' + escapeHtml(entry.message) + '</blockquote>',
      '  <p class="feedback-author">— ' + escapeHtml(entry.name) + '</p>',
      '</li>',
    ].join('\n');
  });
  return '<ul class="feedback-list">\n' + cards.join('\n') + '\n</ul>';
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

/** Render admin dashboard HTML using server-escaped data only. */
function renderAdminOverview(overview, currency) {
  const counts = {
    newOrders: overview.orders.filter((o) => o.status === 'new').length,
    newReports: overview.reports.filter((r) => r.status === 'new').length,
    newRequests: overview.requests.filter((r) => r.status === 'new').length,
    pendingReviews: overview.reviews.filter((r) => r.status === 'pending').length,
    pendingFeedback: overview.feedback.filter((f) => f.status === 'pending').length,
  };

  return [
    '<div class="admin-counts" aria-label="Dashboard summary">',
    '  <div class="paper-card admin-count"><strong>' + counts.newOrders + '</strong><span>New orders</span></div>',
    '  <div class="paper-card admin-count"><strong>' + counts.newReports + '</strong><span>New reports</span></div>',
    '  <div class="paper-card admin-count"><strong>' + counts.newRequests + '</strong><span>New requests</span></div>',
    '  <div class="paper-card admin-count"><strong>' + counts.pendingReviews + '</strong><span>Pending reviews</span></div>',
    '  <div class="paper-card admin-count"><strong>' + counts.pendingFeedback + '</strong><span>Pending feedback</span></div>',
    '</div>',

    '<section class="menu-section" aria-labelledby="admin-orders-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">orders</p><h2 id="admin-orders-title">Orders</h2></div>',
    '  ' + renderOrders(overview.orders, currency),
    '</section>',

    '<div class="scallop-divider" aria-hidden="true"><svg viewBox="0 0 1200 30" preserveAspectRatio="none" focusable="false"><path d="M0 4 Q37.5 26 75 4 T150 4 T225 4 T300 4 T375 4 T450 4 T525 4 T600 4 T675 4 T750 4 T825 4 T900 4 T975 4 T1050 4 T1125 4 T1200 4\" fill="none" stroke="#4E2C13" stroke-width="2"/></svg></div>',

    '<section class="menu-section" aria-labelledby="admin-gift-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">gift ideas</p><h2 id="admin-gift-title">Reports &amp; custom requests</h2></div>',
    '  <div class="admin-two-col">',
    '    <div class="paper-card admin-panel"><h3>Result reports</h3>' + renderReports(overview.reports) + '</div>',
    '    <div class="paper-card admin-panel"><h3>"Ask us to make this" requests</h3>' + renderRequests(overview.requests) + '</div>',
    '  </div>',
    '</section>',

    '<div class="scallop-divider" aria-hidden="true"><svg viewBox="0 0 1200 30" preserveAspectRatio="none" focusable="false"><path d="M0 4 Q37.5 26 75 4 T150 4 T225 4 T300 4 T375 4 T450 4 T525 4 T600 4 T675 4 T750 4 T825 4 T900 4 T975 4 T1050 4 T1125 4 T1200 4\" fill="none" stroke="#4E2C13" stroke-width="2"/></svg></div>',

    '<section class="menu-section" aria-labelledby="admin-reviews-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">kind words</p><h2 id="admin-reviews-title">Reviews (homepage)</h2></div>',
    '  <div class="paper-card admin-panel">',
    '    <h3>Add a review</h3>',
    '    <form id="admin-review-form" class="admin-stack-form" novalidate>',
    '      <div class="admin-error" role="alert" hidden></div>',
    '      <div class="form-field">',
    '        <label for="admin-review-text">Review text <span class="required-mark" aria-hidden="true">*</span></label>',
    '        <textarea id="admin-review-text" name="text" rows="3" maxlength="1000" required></textarea>',
    '        <p class="mini-hint">Saved as pending. Approve it to show on the homepage, or hide it to keep it private.</p>',
    '      </div>',
    '      <div class="submit-area"><button class="btn btn-primary" type="submit">Add review</button></div>',
    '    </form>',
    '  </div>',
    '  ' + renderReviews(overview.reviews),
    '</section>',

    '<section class="menu-section" aria-labelledby="admin-feedback-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">visitor notes</p><h2 id="admin-feedback-title">Feedback (/feedback)</h2></div>',
    '  ' + renderFeedback(overview.feedback),
    '</section>',

    '<div class="scallop-divider" aria-hidden="true"><svg viewBox="0 0 1200 30" preserveAspectRatio="none" focusable="false"><path d="M0 4 Q37.5 26 75 4 T150 4 T225 4 T300 4 T375 4 T450 4 T525 4 T600 4 T675 4 T750 4 T825 4 T900 4 T975 4 T1050 4 T1125 4 T1200 4\" fill="none" stroke="#4E2C13" stroke-width="2"/></svg></div>',

    '<section class="menu-section" aria-labelledby="admin-portfolio-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">scrapbook</p><h2 id="admin-portfolio-title">Portfolio</h2></div>',
    '  <div class="paper-card admin-panel">',
    '    <h3>Upload an image</h3>',
    '    <form id="admin-portfolio-form" class="admin-stack-form" novalidate>',
    '      <div class="admin-error" role="alert" hidden></div>',
    '      <div class="form-field">',
    '        <label for="admin-portfolio-caption">Caption <span class="required-mark" aria-hidden="true">*</span></label>',
    '        <input id="admin-portfolio-caption" name="caption" type="text" maxlength="160" required>',
    '      </div>',
    '      <div class="form-field">',
    '        <label for="admin-portfolio-file">Image (PNG, JPEG, GIF, or WebP, up to 2 MB) <span class="required-mark" aria-hidden="true">*</span></label>',
    '        <input id="admin-portfolio-file" name="image" type="file" accept="image/png,image/jpeg,image/gif,image/webp" required>',
    '        <img id="admin-portfolio-preview" class="admin-upload-preview" alt="Selected image preview" hidden>',
    '      </div>',
    '      <div class="submit-area"><button id="admin-portfolio-submit" class="btn btn-primary" type="submit">Upload image</button></div>',
    '    </form>',
    '  </div>',
    '  ' + renderPortfolio(overview.portfolio),
    '</section>',
  ].join('\n');
}

function renderOrders(orders, currency) {
  if (orders.length === 0) return '<p class="summary-empty">No orders have been placed yet.</p>';
  return '<div class="admin-list">\n' + orders.map((order) => {
    const lines = (order.items || []).map((item) => (
      '<li class="summary-line"><span class="summary-line-name">' + item.quantity + '× ' + escapeHtml(item.flower_name) + ' (' + escapeHtml(item.color) + ')</span><span class="summary-line-price">' + escapeHtml(formatMoney(item.line_total, currency)) + '</span></li>'
    )).join('');
    const options = ['new', 'making', 'ready', 'delivered'].map((status) => '<option value="' + status + '"' + (status === order.status ? ' selected' : '') + '>' + (ORDER_LABELS[status] || status) + '</option>').join('');
    return [
      '<article class="admin-row" data-order-id="' + order.id + '">',
      '  <div class="admin-row-head"><h3>Order ' + escapeHtml(order.order_code) + '</h3>' + statusBadge(order.status) + '</div>',
      '  <dl class="admin-meta">',
      '    <div><dt>Name</dt><dd>' + escapeHtml(order.customer_name) + '</dd></div>',
      '    <div><dt>Contact</dt><dd>' + escapeHtml(order.contact) + '</dd></div>',
      '    <div><dt>Date needed</dt><dd>' + formatWhen(order.created_at) + '</dd></div>',
      '    <div><dt>Total</dt><dd>' + escapeHtml(formatMoney(order.total, order.currency || currency)) + '</dd></div>',
      '    <div><dt>Wrapping / ribbon</dt><dd>' + escapeHtml(order.wrapping_color) + ' / ' + escapeHtml(order.ribbon_name) + '</dd></div>',
      '    <div><dt>Placed</dt><dd>' + formatWhen(order.created_at) + '</dd></div>',
      '  </dl>',
      '  <ul class="summary-lines admin-order-lines">' + lines + '</ul>',
      order.note ? '<p class="admin-extra"><strong>Note:</strong> ' + escapeHtml(order.note) + '</p>' : '',
      order.gift_card_message ? '<p class="admin-extra"><strong>Gift card:</strong> ' + escapeHtml(order.gift_card_message) + '</p>' : '',
      '  <form class="admin-inline-form admin-status-form" method="post" data-endpoint="/api/admin/orders/' + order.id + '/status" data-success="Order status updated.">',
      '    <label for="order-status-' + order.id + '\" class="visually-hidden">Status for order ' + escapeHtml(order.order_code) + '</label>',
      '    <select id="order-status-' + order.id + '\" name="status">' + options + '</select>',
      '    <button class="btn btn-primary btn-small" type="submit">Update status</button>',
      '  </form>',
      '</article>',
    ].filter(Boolean).join('\n');
  }).join('\n') + '\n</div>';
}

function renderReports(reports) {
  if (reports.length === 0) return '<p class="summary-empty">No gift idea reports yet.</p>';
  return '<div class="admin-list">\n' + reports.map((report) => [
    '<article class="admin-row admin-row-compact">',
    '  <div class="admin-row-head"><h3>Report #' + report.id + '</h3>' + statusBadge(report.status, 'moderation') + '</div>',
    '  <p class="admin-quote">' + escapeHtml(report.prompt_text) + '</p>',
    '  <p class="mini-hint">' + formatWhen(report.created_at) + '</p>',
    '</article>',
  ].join('\n')).join('\n') + '\n</div>';
}

function renderRequests(requests) {
  if (requests.length === 0) return '<p class="summary-empty">No custom gift requests yet.</p>';
  return '<div class="admin-list">\n' + requests.map((req) => [
    '<article class="admin-row admin-row-compact">',
    '  <div class="admin-row-head"><h3>' + escapeHtml(req.name) + '</h3>' + statusBadge(req.status, 'moderation') + '</div>',
    '  <p class="mini-hint"><strong>Contact:</strong> ' + escapeHtml(req.contact) + ' · ' + formatWhen(req.created_at) + '</p>',
    '  <p class="admin-quote">' + escapeHtml(req.prompt_text) + '</p>',
    '</article>',
  ].join('\n')).join('\n') + '\n</div>';
}

function statusBadge(status, kind) {
  const labels = kind === 'order' ? { new: 'New', making: 'Making', ready: 'Ready', delivered: 'Delivered' } : { pending: 'Pending', approved: 'Approved', hidden: 'Hidden' };
  const label = labels[status] || status;
  return '<span class="admin-badge is-' + (['new', 'pending'].includes(status) ? 'new' : status === 'approved' || status === 'delivered' ? 'good' : 'muted') + '\">' + escapeHtml(label) + '</span>';
}

function formatWhen(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const ORDER_LABELS = { new: 'New', making: 'Making', ready: 'Ready', delivered: 'Delivered' };

/** Create and configure the Express app. */
function createApp({ db, catalogPath = DEFAULT_CATALOG_PATH, now = () => new Date, logPath = DEFAULT_LOG_PATH, blocklistPath = DEFAULT_BLOCKLIST_PATH, rateLimiter }) {
  const app = express();

  // Serve static files from public/
  app.use(express.static(PUBLIC_DIR));

  // Body parsing for JSON APIs (32kb limit)
  app.use('/api', express.json({ limit: '16kb' }));

  // ============================================================
  // PHASE 1: Customizer page
  // ============================================================
  app.get('/customize', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const catalog = loadCatalog(catalogPath);
      const currentTime = now();
      const earliestDate = getEarliestDate(catalog, currentTime);
      const earliestDateFormatted = formatDisplayDate(earliestDate);

      // Parse reopen URL design parameter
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
        scripts: ['/js/pricing.js', '/js/bouquet-preview.js', '/js/customizer.js'],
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
  // PHASE 3: Ready-made page
  // ============================================================
  app.get('/ready-made', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const catalog = loadCatalog(catalogPath);
      const items = listReadyMade(db, catalog);
      const html = renderView('ready-made.html', {
        title: 'Ready-made | ATCROCHET',
        activePath: '/ready-made',
        scripts: [],
        replacements: {
          ready_made_grid: renderReadyMadeGrid(items, catalog.currency),
        },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // PHASE 3: Feedback page
  // ============================================================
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

  app.post('/api/gift-ideas', (req, res, next) => {
    if (!req.headers['content-type'] || !req.headers['content-type'].includes('application/json')) {
      res.status(415).json({ ok: false, error: 'Please send the request as JSON (Content-Type: application/json).', fieldErrors: {} });
      return;
    }
    const visitor = req.ip || req.socket?.remoteAddress || 'unknown';
    const rateResult = giftRateLimiter.check(visitor);
    if (!rateResult.allowed) {
      res.set('Retry-After', String(rateResult.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: 'Too many requests. Please try again later.',
        retryAfter: rateResult.retryAfterSeconds,
      });
      return;
    }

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

  app.post('/api/gift-reports', (req, res, next) => {
    if (!req.headers['content-type'] || !req.headers['content-type'].includes('application/json')) {
      res.status(415).json({ ok: false, error: 'Please send the request as JSON (Content-Type: application/json).', fieldErrors: {} });
      return;
    }
    const visitor = req.ip || req.socket?.remoteAddress || 'unknown';
    const rateResult = giftReportLimiter.check(visitor);
    if (!rateResult.allowed) {
      res.set('Retry-After', String(rateResult.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: 'Too many requests. Please try again later.',
        retryAfter: rateResult.retryAfterSeconds,
      });
      return;
    }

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

  app.post('/api/gift-requests', (req, res, next) => {
    if (!req.headers['content-type'] || !req.headers['content-type'].includes('application/json')) {
      res.status(415).json({ ok: false, error: 'Please send the request as JSON (Content-Type: application/json).', fieldErrors: {} });
      return;
    }
    const visitor = req.ip || req.socket?.remoteAddress || 'unknown';
    const rateResult = giftRateLimiter.check(visitor);
    if (!rateResult.allowed) {
      res.set('Retry-After', String(rateResult.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: 'Too many requests. Please try again later.',
        retryAfter: rateResult.retryAfterSeconds,
      });
      return;
    }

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

  // All other /api/* routes return JSON 404.
  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'API endpoint not found.' });
  });

  // ============================================================
  // PHASE 5: Admin routes
  // ============================================================

  // Admin login / session
  app.get('/admin-login', (req, res) => {
    try {
      const config = loadAdminConfig();
      if (!config.configured) {
        return res.status(500).send('<p class="summary-empty">Admin not configured. Edit .env to set ADMIN_PASSWORD and SESSION_SECRET.</p>');
      }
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

  app.post('/admin-login', (req, res) => {
    try {
      const config = loadAdminConfig();
      if (!config.configured) {
        return res.status(500).send('Admin not configured.');
      }
      const body = typeof req.body === 'object' && req.body ? req.body : {};
      const password = typeof body.password === 'string' ? body.password.trim() : '';
      if (verifyPassword(password, config.password)) {
        const token = createSessionToken(config.secret, Date.now());
        res.set('Set-Cookie', sessionCookieHeader(token, { secure: process.env.NODE_ENV === 'production' }));
        res.status(302).redirect('/admin');
      } else {
        const html = renderView('admin-login.html', {
          title: 'ATCROCHET | Admin sign in',
          activePath: '/admin-login',
          scripts: ['/js/admin-login.js'],
          replacements: { admin_setup_notice: '<p class="error">The password you entered is incorrect. Please try again.</p>' },
        });
        res.status(200).type('html').send(html);
      }
    } catch (error) {
      next(error);
    }
  });

  app.get('/admin-logout', (req, res) => {
    res.set('Set-Cookie', clearSessionCookieHeader());
    res.redirect('/');
  });

  // Admin dashboard middleware
  function adminMiddleware(req, res, next) {
    try {
      const config = loadAdminConfig();
      if (!config.configured) {
        return res.redirect('/admin-login');
      }
      const cookies = parseCookies(req.headers.cookie || '');
      const token = cookies[COOKIE_NAME];
      if (!token || !verifySessionToken(token, config.secret, Date.now())) {
        return res.redirect('/admin-login');
      }
      req.admin = { token };
      next();
    } catch (error) {
      next(error);
    }
  }

  app.get('/admin', adminMiddleware, (req, res) => {
    try {
      const dbRef = req.app.get ? req.app.get('db') : null;
      if (dbRef) dbRef.prepare('SELECT 1 AS ok').get();
      const catalog = loadCatalog(catalogPath);
      const overview = getAdminOverview(dbRef || db, catalog);
      const html = renderView('admin-dashboard.html', {
        title: 'ATCROCHET | Admin dashboard',
        activePath: '/admin',
        scripts: ['/js/admin-view.js'],
        replacements: { admin_overview: overview },
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/review', adminMiddleware, (req, res) => {
    try {
      const body = typeof req.body === 'object' && req.body ? req.body : {};
      const { reviewId, action } = body;
      if (!reviewId || !['approve', 'hide'].includes(action)) {
        return res.status(400).json({ ok: false, error: 'Invalid review or action.' });
      }
      const result = setModerationStatus(db, 'reviews', reviewId, action === 'approve' ? 'approved' : 'hidden');
      if (result.ok) {
        res.status(200).json({ ok: true });
      } else {
        res.status(400).json({ ok: false, error: result.error });
      }
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/feedback/:id/status', adminMiddleware, (req, res) => {
    try {
      const id = req.params.id;
      const body = typeof req.body === 'object' && req.body ? req.body : {};
      const { status } = body;
      if (!['approved', 'hidden', 'pending'].includes(status)) {
        return res.status(400).json({ ok: false, error: 'Invalid status.' });
      }
      const result = setModerationStatus(db, 'feedback', id, status);
      if (result.ok) {
        res.status(200).json({ ok: true });
      } else {
        res.status(400).json({ ok: false, error: result.error });
      }
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/orders/:id/status', adminMiddleware, (req, res) => {
    try {
      const result = updateOrderStatus(db, req.params.id, req.body.status);
      if (result.ok) {
        res.status(200).json({ ok: true });
      } else {
        res.status(400).json({ ok: false, error: result.error });
      }
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/availability', adminMiddleware, (req, res) => {
    try {
      const body = typeof req.body === 'object' && req.body ? req.body : {};
      const { itemId, available } = body;
      const result = setReadyMadeAvailability(db, catalog, itemId, available);
      if (result.ok) {
        res.status(200).json({ ok: true });
      } else {
        res.status(400).json({ ok: false, error: result.error });
      }
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/add-review', adminMiddleware, (req, res) => {
    try {
      const body = typeof req.body === 'object' && req.body ? req.body : {};
      const result = addReview(db, body);
      if (result.ok) {
        res.status(201).json({ ok: true, id: result.id, status: result.status });
      } else {
        res.status(400).json({ ok: false, error: result.error });
      }
    } catch (error) {
      next(error);
    }
  });

  app.post('/admin/portfolio', adminMiddleware, express.json({ limit: '2mb' }), (req, res) => {
    try {
      const result = addPortfolioImage(db, req.body, { uploadsDir: path.join(__dirname, '..', 'public', 'uploads') });
      if (result.ok) {
        res.status(201).json({ ok: true, imagePath: result.imagePath });
      } else {
        res.status(400).json({ ok: false, error: result.error });
      }
    } catch (error) {
      next(error);
    }
  });

  // ============================================================
  // API errors - always JSON, never HTML
  // ============================================================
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
      res.status(413).json({ ok: false, error: 'That order request is too large.', fieldErrors: {} });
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

  // ============================================================
  // PHASE 0: Homepage
  // ============================================================
  app.get('/', (req, res, next) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      const catalog = loadCatalog(catalogPath);
      const html = renderView('home.html', {
        title: 'ATCROCHET | Home',
        activePath: '/',
        scripts: ['/js/home.js'],
        replacements: {},
      });
      res.status(200).type('html').send(html);
    } catch (error) {
      next(error);
    }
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