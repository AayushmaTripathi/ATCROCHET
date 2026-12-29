'use strict';

const { escapeHtml } = require('./layout');
const { formatMoney } = require('./pricing');

const ORDER_LABELS = { new: 'New', making: 'Making', ready: 'Ready', delivered: 'Delivered' };
const MODERATION_LABELS = { pending: 'Pending', approved: 'Approved', hidden: 'Hidden' };

function statusBadge(status, kind = 'order') {
  const labels = kind === 'order' ? ORDER_LABELS : MODERATION_LABELS;
  const label = labels[status] || status;
  const modifier = ['new', 'pending'].includes(status) ? 'is-new'
    : status === 'approved' || status === 'delivered' ? 'is-good'
      : status === 'hidden' ? 'is-muted' : 'is-active';
  return `<span class="admin-badge ${modifier}">${escapeHtml(label)}</span>`;
}

function emptyState(message) {
  return `<p class="summary-empty">${escapeHtml(message)}</p>`;
}

function formatWhen(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function moderationButtons(table, id, currentStatus) {
  const actions = [
    ['approved', 'Approve'],
    ['hidden', 'Hide'],
    ['pending', 'Pending'],
  ].filter(([status]) => status !== currentStatus);
  return actions.map(([status, label]) => (
    `<form class="admin-inline-form" method="post" data-endpoint="/api/admin/${table}/${id}/status" data-success="${escapeHtml(table === 'reviews' ? 'Review' : 'Feedback')} status updated.">` +
    `  <input type="hidden" name="status" value="${status}">` +
    `  <button class="btn btn-secondary btn-small" type="submit">${label}</button>` +
    '</form>'
  )).join('\n');
}

function renderOrders(orders, currency) {
  if (orders.length === 0) return emptyState('No orders have been placed yet.');
  return `<div class="admin-list">\n${orders.map((order) => {
    const lines = (order.items || []).map((item) => (
      `<li class="summary-line"><span class="summary-line-name">${escapeHtml(item.quantity)} × ${escapeHtml(item.flower_name)} (${escapeHtml(item.color)})</span>` +
      `<span class="summary-line-price">${escapeHtml(formatMoney(item.line_total, currency))}</span></li>`
    )).join('');
    const options = ['new', 'making', 'ready', 'delivered'].map((status) => (
      `<option value="${status}"${status === order.status ? ' selected' : ''}>${ORDER_LABELS[status]}</option>`
    )).join('');

    return [
      `<article class="admin-row" data-order-id="${order.id}">`,
      `  <div class="admin-row-head"><h3>Order ${escapeHtml(order.order_code)}</h3>${statusBadge(order.status)}</div>`,
      '  <dl class="admin-meta">',
      `    <div><dt>Name</dt><dd>${escapeHtml(order.customer_name)}</dd></div>`,
      `    <div><dt>Contact</dt><dd>${escapeHtml(order.contact)}</dd></div>`,
      `    <div><dt>Date needed</dt><dd>${escapeHtml(order.date_needed)}</dd></div>`,
      `    <div><dt>Total</dt><dd>${escapeHtml(formatMoney(order.total, order.currency || currency))}</dd></div>`,
      `    <div><dt>Wrapping / ribbon</dt><dd>${escapeHtml(order.wrapping_color)} / ${escapeHtml(order.ribbon_name)}</dd></div>`,
      `    <div><dt>Placed</dt><dd>${escapeHtml(formatWhen(order.created_at))}</dd></div>`,
      '  </dl>',
      `  <ul class="summary-lines admin-order-lines">${lines}</ul>`,
      order.note ? `  <p class="admin-extra"><strong>Note:</strong> ${escapeHtml(order.note)}</p>` : '',
      order.gift_card_message ? `  <p class="admin-extra"><strong>Gift card:</strong> ${escapeHtml(order.gift_card_message)}</p>` : '',
      `  <form class="admin-inline-form admin-status-form" method="post" data-endpoint="/api/admin/orders/${order.id}/status" data-success="Order status updated.">`,
      `    <label for="order-status-${order.id}" class="visually-hidden">Status for order ${escapeHtml(order.order_code)}</label>`,
      `    <select id="order-status-${order.id}" name="status">${options}</select>`,
      '    <button class="btn btn-primary btn-small" type="submit">Update status</button>',
      '  </form>',
      '</article>',
    ].filter(Boolean).join('\n');
  }).join('\n')}\n</div>`;
}

function renderReports(reports) {
  if (reports.length === 0) return emptyState('No gift idea reports yet.');
  return `<div class="admin-list">\n${reports.map((report) => [
    '<article class="admin-row admin-row-compact">',
    `  <div class="admin-row-head"><h3>Report #${report.id}</h3>${statusBadge(report.status, 'moderation')}</div>`,
    `  <p class="admin-quote">${escapeHtml(report.prompt_text)}</p>`,
    `  <p class="mini-hint">${escapeHtml(formatWhen(report.created_at))}</p>`,
    '</article>',
  ].join('\n')).join('\n')}\n</div>`;
}

function renderRequests(requests) {
  if (requests.length === 0) return emptyState('No custom gift requests yet.');
  return `<div class="admin-list">\n${requests.map((req) => [
    '<article class="admin-row admin-row-compact">',
    `  <div class="admin-row-head"><h3>${escapeHtml(req.name)}</h3>${statusBadge(req.status, 'moderation')}</div>`,
    `  <p class="mini-hint"><strong>Contact:</strong> ${escapeHtml(req.contact)} · ${escapeHtml(formatWhen(req.created_at))}</p>`,
    `  <p class="admin-quote">${escapeHtml(req.prompt_text)}</p>`,
    '</article>',
  ].join('\n')).join('\n')}\n</div>`;
}

function renderAvailability(items, currency) {
  if (items.length === 0) return emptyState('No ready-made items in the catalog yet.');
  return `<div class="admin-list">\n${items.map((item) => {
    const next = item.available ? 'false' : 'true';
    const label = item.available ? 'Mark unavailable' : 'Mark available';
    return [
      `<article class="admin-row admin-row-compact" data-item-id="${escapeHtml(item.id)}">`,
      `  <div class="admin-row-head"><h3>${escapeHtml(item.name)}</h3>${item.available ? statusBadge('approved', 'moderation') : statusBadge('hidden', 'moderation')}</div>`,
      `  <p class="mini-hint">${escapeHtml(formatMoney(item.price, currency))}</p>`,
      `  <form class="admin-inline-form" method="post" data-endpoint="/api/admin/availability" data-success="${escapeHtml(item.name)} availability updated.">`,
      `    <input type="hidden" name="itemId" value="${escapeHtml(item.id)}">`,
      `    <input type="hidden" name="available" value="${next}">`,
      `    <button class="btn btn-secondary btn-small" type="submit">${label}</button>`,
      '  </form>',
      '</article>',
    ].join('\n');
  }).join('\n')}\n</div>`;
}

function renderReviews(reviews) {
  if (reviews.length === 0) return emptyState('No reviews yet. Add the first one above.');
  return `<div class="admin-list">\n${reviews.map((review) => [
    `<article class="admin-row admin-row-compact" data-review-id="${review.id}">`,
    `  <div class="admin-row-head"><span class="mini-hint">Review #${review.id} · ${escapeHtml(formatWhen(review.created_at))}</span>${statusBadge(review.status, 'moderation')}</div>`,
    `  <p class="admin-quote">${escapeHtml(review.text)}</p>`,
    `  <div class="admin-action-row">${moderationButtons('reviews', review.id, review.status)}</div>`,
    '</article>',
  ].join('\n')).join('\n')}\n</div>`;
}

function renderFeedback(feedback) {
  if (feedback.length === 0) return emptyState('No customer feedback yet.');
  return `<div class="admin-list">\n${feedback.map((entry) => [
    `<article class="admin-row admin-row-compact" data-feedback-id="${entry.id}">`,
    `  <div class="admin-row-head"><h3>${escapeHtml(entry.name)} · ${entry.rating}/5 stars</h3>${statusBadge(entry.status, 'moderation')}</div>`,
    `  <p class="admin-quote">${escapeHtml(entry.message)}</p>`,
    `  <p class="mini-hint">${escapeHtml(formatWhen(entry.created_at))}</p>`,
    `  <div class="admin-action-row">${moderationButtons('feedback', entry.id, entry.status)}</div>`,
    '</article>',
  ].join('\n')).join('\n')}\n</div>`;
}

function renderPortfolio(portfolio) {
  if (portfolio.length === 0) return emptyState('No portfolio images uploaded yet. Add one above.');
  return `<div class="portfolio-grid">\n${portfolio.map((item) => [
    '<figure class="portfolio-item">',
    `  <img src="${escapeHtml(item.image_path)}" alt="${escapeHtml(item.caption)}" loading="lazy">`,
    `  <figcaption>${escapeHtml(item.caption)}</figcaption>`,
    '</figure>',
  ].join('\n')).join('\n')}\n</div>`;
}

/** Render the complete admin dashboard body using server-escaped data only. */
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
    `  <div class="paper-card admin-count"><strong>${counts.newOrders}</strong><span>New orders</span></div>`,
    `  <div class="paper-card admin-count"><strong>${counts.newReports}</strong><span>New reports</span></div>`,
    `  <div class="paper-card admin-count"><strong>${counts.newRequests}</strong><span>New requests</span></div>`,
    `  <div class="paper-card admin-count"><strong>${counts.pendingReviews}</strong><span>Pending reviews</span></div>`,
    `  <div class="paper-card admin-count"><strong>${counts.pendingFeedback}</strong><span>Pending feedback</span></div>`,
    '</div>',

    '<section class="menu-section" aria-labelledby="admin-orders-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">orders</p><h2 id="admin-orders-title">Orders</h2></div>',
    `  ${renderOrders(overview.orders, currency)}`,
    '</section>',

    '<div class="scallop-divider" aria-hidden="true"><svg viewBox="0 0 1200 30" preserveAspectRatio="none" focusable="false"><path d="M0 4 Q37.5 26 75 4 T150 4 T225 4 T300 4 T375 4 T450 4 T525 4 T600 4 T675 4 T750 4 T825 4 T900 4 T975 4 T1050 4 T1125 4 T1200 4" fill="none" stroke="#4E2C13" stroke-width="2"/></svg></div>',

    '<section class="menu-section" aria-labelledby="admin-gift-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">gift ideas</p><h2 id="admin-gift-title">Reports &amp; custom requests</h2></div>',
    '  <div class="admin-two-col">',
    '    <div class="paper-card admin-panel"><h3>Result reports</h3>' + renderReports(overview.reports) + '</div>',
    '    <div class="paper-card admin-panel"><h3>“Ask us to make this” requests</h3>' + renderRequests(overview.requests) + '</div>',
    '  </div>',
    '</section>',

    '<section class="menu-section" aria-labelledby="admin-availability-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">on the shelf</p><h2 id="admin-availability-title">Ready-made availability</h2></div>',
    `  ${renderAvailability(overview.readyMade, currency)}`,
    '</section>',

    '<div class="scallop-divider" aria-hidden="true"><svg viewBox="0 0 1200 30" preserveAspectRatio="none" focusable="false"><path d="M0 4 Q37.5 26 75 4 T150 4 T225 4 T300 4 T375 4 T450 4 T525 4 T600 4 T675 4 T750 4 T825 4 T900 4 T975 4 T1050 4 T1125 4 T1200 4" fill="none" stroke="#4E2C13" stroke-width="2"/></svg></div>',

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
    `  ${renderReviews(overview.reviews)}`,
    '</section>',

    '<section class="menu-section" aria-labelledby="admin-feedback-title">',
    '  <div class="admin-section-head"><p class="script-kicker script-kicker-small">visitor notes</p><h2 id="admin-feedback-title">Feedback (/feedback)</h2></div>',
    `  ${renderFeedback(overview.feedback)}`,
    '</section>',

    '<div class="scallop-divider" aria-hidden="true"><svg viewBox="0 0 1200 30" preserveAspectRatio="none" focusable="false"><path d="M0 4 Q37.5 26 75 4 T150 4 T225 4 T300 4 T375 4 T450 4 T525 4 T600 4 T675 4 T750 4 T825 4 T900 4 T975 4 T1050 4 T1125 4 T1200 4" fill="none" stroke="#4E2C13" stroke-width="2"/></svg></div>',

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
    `  ${renderPortfolio(overview.portfolio)}`,
    '</section>',
  ].join('\n');
}

module.exports = { renderAdminOverview };
