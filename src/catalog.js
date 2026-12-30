'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_CATALOG_PATH = path.join(__dirname, '..', 'data', 'catalog.json');
const MAX_PRICE = 100_000_000;
const DEFAULT_MAX_STEMS = 100;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidId(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,49}$/i.test(value);
}

function isValidPrice(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_PRICE;
}

function cleanText(value, maxLength) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength
    && !/[\u0000-\u001f\u007f]/i.test(value)
    ? value.trim()
    : null;
}

function validateColorList(colors, label) {
  if (!Array.isArray(colors) || colors.length === 0 || colors.length > 30) {
    throw new Error(`Invalid catalog: ${label} must be a non-empty array of up to 30 colors.`);
  }

  const cleaned = colors.map((color, index) => cleanText(color, 40));
  if (cleaned.some((color) => color === null)) {
    throw new Error(`Invalid catalog: ${label} contains an invalid color name at index ${cleaned.indexOf(null)}.`);
  }
  if (new Set(cleaned).size !== cleaned.length) {
    throw new Error(`Invalid catalog: ${label} contains duplicate color names.`);
  }
  return cleaned;
}

/**
 * Validate and normalize catalog data so prices/options never become NaN or ambiguous.
 * Extra metadata keys such as _note are intentionally ignored.
 */
function validateCatalog(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid catalog: root value must be a JSON object.');
  }

  const currency = typeof raw.currency === 'string' && /^[A-Z]{3}$/.test(raw.currency)
    ? raw.currency
    : null;
  if (!currency) {
    throw new Error('Invalid catalog: currency must be a three-letter uppercase code such as NPR.');
  }

  if (!Number.isInteger(raw.lead_time_days) || raw.lead_time_days < 0 || raw.lead_time_days > 3650) {
    throw new Error('Invalid catalog: lead_time_days must be an integer from 0 to 3650.');
  }

  // size_options is optional for backward compatibility; defaults to a single
  // medium size matching the old MAX_TOTAL_STEMS cap.
  let sizeOptions = [];
  if (raw.size_options !== undefined && raw.size_options !== null) {
    if (!Array.isArray(raw.size_options) || raw.size_options.length === 0 || raw.size_options.length > 10) {
      throw new Error('Invalid catalog: size_options must be a non-empty array of up to 10 sizes.');
    }
    const sizeIds = new Set();
    sizeOptions = raw.size_options.map((size) => {
      if (!isPlainObject(size) || !isValidId(size.id)) {
        throw new Error('Invalid catalog: each size needs a simple alphanumeric id.');
      }
      if (sizeIds.has(size.id)) {
        throw new Error(`Invalid catalog: duplicate size id "${size.id}".`);
      }
      sizeIds.add(size.id);
      const name = cleanText(size.name, 80);
      if (!name || !Number.isInteger(size.max_stems) || size.max_stems < 1 || size.max_stems > 200) {
        throw new Error(`Invalid catalog: size "${size.id}" has an invalid name or max_stems (whole number 1+ required).`);
      }
      return { id: size.id, name, max_stems: size.max_stems };
    });
  } else {
    sizeOptions = [{ id: 'medium', name: 'Medium', max_stems: DEFAULT_MAX_STEMS }];
  }

  if (!Array.isArray(raw.flowers) || raw.flowers.length === 0 || raw.flowers.length > 100) {
    throw new Error('Invalid catalog: flowers must be a non-empty array of up to 100 flowers.');
  }

  const flowerIds = new Set();
  const flowers = raw.flowers.map((flower) => {
    if (!isPlainObject(flower) || !isValidId(flower.id)) {
      throw new Error('Invalid catalog: each flower needs a simple alphanumeric id.');
    }
    if (flowerIds.has(flower.id)) {
      throw new Error(`Invalid catalog: duplicate flower id "${flower.id}".`);
    }
    flowerIds.add(flower.id);

    const name = cleanText(flower.name, 80);
    if (!name || !isValidPrice(flower.unit_price)) {
      throw new Error(`Invalid catalog: flower "${flower.id}" has an invalid name or unit_price (whole number 0+ required).`);
    }

    let modelType = null;
    if (flower.model_type !== undefined && flower.model_type !== null) {
      modelType = cleanText(flower.model_type, 40);
      if (!modelType) {
        throw new Error(`Invalid catalog: flower "${flower.id}" has an invalid model_type.`);
      }
    }

    return {
      id: flower.id,
      name,
      unit_price: flower.unit_price,
      colors: validateColorList(flower.colors, `colors for "${flower.id}"`),
      model_type: modelType,
    };
  });

  if (!isPlainObject(raw.wrapping) || !isValidPrice(raw.wrapping.cost)) {
    throw new Error('Invalid catalog: wrapping.cost must be a non-negative whole number.');
  }
  const wrapping = {
    cost: raw.wrapping.cost,
    colors: validateColorList(raw.wrapping.colors, 'wrapping.colors'),
  };

  if (!Array.isArray(raw.ribbons) || raw.ribbons.length === 0 || raw.ribbons.length > 50) {
    throw new Error('Invalid catalog: ribbons must be a non-empty array of up to 50 ribbons.');
  }

  const ribbonIds = new Set();
  const ribbons = raw.ribbons.map((ribbon) => {
    if (!isPlainObject(ribbon) || !isValidId(ribbon.id)) {
      throw new Error('Invalid catalog: each ribbon needs a simple alphanumeric id.');
    }
    if (ribbonIds.has(ribbon.id)) {
      throw new Error(`Invalid catalog: duplicate ribbon id "${ribbon.id}".`);
    }
    ribbonIds.add(ribbon.id);

    const name = cleanText(ribbon.name, 80);
    if (!name || !isValidPrice(ribbon.cost)) {
      throw new Error(`Invalid catalog: ribbon "${ribbon.id}" has an invalid name or cost.`);
    }

    return { id: ribbon.id, name, cost: ribbon.cost };
  });

  // Ready-made bouquets are optional so Phase 0/1 catalog fixtures stay valid.
  // Photos must be local image paths under /images/ or null (doodle placeholder).
  let readyMade = [];
  if (raw.ready_made !== undefined) {
    if (!Array.isArray(raw.ready_made) || raw.ready_made.length > 100) {
      throw new Error('Invalid catalog: ready_made must be an array of up to 100 items.');
    }
    const ids = new Set();
    readyMade = raw.ready_made.map((item) => {
      if (!isPlainObject(item) || !isValidId(item.id)) {
        throw new Error('Invalid catalog: each ready_made item needs a simple alphanumeric id.');
      }
      if (ids.has(item.id)) {
        throw new Error(`Invalid catalog: duplicate ready_made id "${item.id}".`);
      }
      ids.add(item.id);

      const name = cleanText(item.name, 80);
      if (!name || !isValidPrice(item.price)) {
        throw new Error(`Invalid catalog: ready_made item "${item.id}" has an invalid name or price.`);
      }

      let photo = null;
      if (item.photo !== undefined && item.photo !== null) {
        if (typeof item.photo !== 'string'
          || item.photo.length > 160
          || !/^\/images\/[a-z0-9][a-z0-9/_-]*\.(?:jpe?g|png|webp|gif)$/i.test(item.photo)) {
          throw new Error(`Invalid catalog: ready_made item "${item.id}" has an invalid photo path.`);
        }
        photo = item.photo;
      }

      return { id: item.id, name, price: item.price, photo };
    });
  }

  return { currency, lead_time_days: raw.lead_time_days, size_options: sizeOptions, flowers, wrapping, ribbons, ready_made: readyMade };
}

/** Read fresh from disk so price edits apply without restarting the server. */
function loadCatalog(catalogPath = DEFAULT_CATALOG_PATH) {
  const rawText = fs.readFileSync(catalogPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(`Invalid catalog JSON in ${catalogPath}: ${error.message}`);
  }
  return validateCatalog(parsed);
}

module.exports = { DEFAULT_CATALOG_PATH, loadCatalog, validateCatalog };
