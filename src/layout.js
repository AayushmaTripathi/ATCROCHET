'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VIEWS_DIR = path.join(__dirname, '..', 'views');
const SITE_NAME = 'ATCROCHET';

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Serialize JSON for a <script type="application/json"> block without </script> breakout risk. */
function serializeJsonForHtml(value) {
  return JSON.stringify(value)
    .replaceAll('&', '\\u0026')
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

/**
 * Render content inside the shared ATCROCHET layout.
 * All inserted values are inserted literally; content/replacements must already be trusted HTML.
 */
function renderPage({ title, content, activePath = '/', scripts = [], replacements = {} }) {
  const layout = fs.readFileSync(path.join(VIEWS_DIR, 'layout.html'), 'utf8');
  const doodleSprite = fs.readFileSync(path.join(VIEWS_DIR, 'doodles.html'), 'utf8');

  for (const script of scripts) {
    if (!/^\/js\/[a-z0-9-]+\.js$/.test(script)) {
      throw new Error(`Invalid local script path: ${script}`);
    }
  }

  const scriptsHtml = scripts
    .map((script) => `<script src="${escapeHtml(script)}" defer></script>`)
    .join('\n  ');

  // First substitute page-level tokens inside the content fragment (function replacer
  // avoids '$&' style substitutions inside JSON or text).
  const renderedContent = String(content).replace(/\{\{([a-z_]+)\}\}/g, (match, tokenName) => {
    if (!Object.prototype.hasOwnProperty.call(replacements, tokenName)) {
      throw new Error(`Unfilled content token: ${match}`);
    }
    return String(replacements[tokenName]);
  });

  const values = {
    title: escapeHtml(title),
    content: renderedContent,
    home_current: activePath === '/' ? ' aria-current="page"' : '',
    customize_current: activePath === '/customize' ? ' aria-current="page"' : '',
    readymade_current: activePath === '/ready-made' ? ' aria-current="page"' : '',
    giftideas_current: activePath === '/gift-ideas' ? ' aria-current="page"' : '',
    feedback_current: activePath === '/feedback' ? ' aria-current="page"' : '',
    year: String(new Date().getFullYear()),
    doodle_sprite: doodleSprite,
    scripts: scriptsHtml,
  };

  return layout.replace(/\{\{([a-z_]+)\}\}/g, (match, tokenName) => {
    if (!Object.prototype.hasOwnProperty.call(values, tokenName)) {
      throw new Error(`Unfilled layout token: ${match}`);
    }
    return String(values[tokenName]);
  });
}

/** Read an HTML fragment from views/ and render it inside the shared layout. */
function renderView(viewFile, { title, activePath = '/', scripts = [], replacements = {} }) {
  if (!/^[a-z0-9-]+\.html$/.test(viewFile)) {
    throw new Error(`Invalid view file name: ${viewFile}`);
  }

  const content = fs.readFileSync(path.join(VIEWS_DIR, viewFile), 'utf8');
  return renderPage({ title, content, activePath, scripts, replacements });
}

module.exports = {
  SITE_NAME,
  escapeHtml,
  serializeJsonForHtml,
  renderPage,
  renderView,
};
