'use strict';

const { randomInt } = require('node:crypto');
const { ValidationError } = require('./errors');
const {
  MIN_TOTAL_STEMS,
  MAX_QUANTITY_PER_OPTION,
  MAX_TOTAL_STEMS,
  DEFAULT_SIZE_ID,
  quoteDesign,
} = require('./pricing');

const SHOP_TIMEZONE = 'Asia/Kathmandu';
const ORDER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_DESIGN_PARAM_LENGTH = 8192;

const FIELD_LIMITS = {
  nameMax: 80,
  contactMin: 3,
  contactMax: 100,
  noteMax: 500,
  giftCardMax: 200,
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate a real YYYY-MM-DD calendar date (no Feb 30 rollovers). */
function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function addDaysToIsoDate(isoDate, days) {
  if (!isValidIsoDate(isoDate) || !Number.isInteger(days)) {
    throw new Error('Cannot add days to an invalid calendar date.');
  }
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Return today's YYYY-MM-DD in the shop's timezone, independent of server/browser locale. */
function getShopToday(now = new Date(), timeZone = SHOP_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const values = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      values[part.type] = part.value;
    }
  }
  return `${values.year}-${values.month}-${values.day}`;
}

function getEarliestDate(catalog, now = new Date(), timeZone = SHOP_TIMEZONE) {
  return addDaysToIsoDate(getShopToday(now, timeZone), catalog.lead_time_days);
}

/** Format YYYY-MM-DD in UTC so viewer timezones never shift the calendar day. */
function formatDisplayDate(isoDate) {
  if (!isValidIsoDate(isoDate)) {
    throw new Error(`Invalid date for display: ${isoDate}`);
  }
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T00:00:00.000Z`));
}

function hasControlChars(value, allowNewlines = false) {
  const pattern = allowNewlines
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/;
  return pattern.test(value);
}

function cleanOptionalText(value, maxLength, label) {
  if (value === undefined || value === null) {
    return { value: '', error: null };
  }
  if (typeof value !== 'string') {
    return { value: '', error: `${label} must be text.` };
  }
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  if (normalized.length > maxLength) {
    return { value: normalized, error: `${label} must be ${maxLength} characters or fewer.` };
  }
  if (hasControlChars(normalized, true)) {
    return { value: normalized, error: `${label} contains unsupported control characters.` };
  }
  return { value: normalized, error: null };
}

function isValidContact(contact) {
  if (typeof contact !== 'string' || contact.length < FIELD_LIMITS.contactMin || contact.length > FIELD_LIMITS.contactMax) {
    return false;
  }

  const phoneMatch = contact.match(/^\+?[0-9][0-9\s().-]{5,29}$/);
  if (phoneMatch) {
    const digitCount = contact.replace(/\D/g, '').length;
    return digitCount >= 6 && digitCount <= 20;
  }

  // Social handles, usernames, or profile URLs such as @name, name.user, instagram.com/name.
  return /^(?:https?:\/\/)?@?[A-Za-z0-9][A-Za-z0-9._-]{1,60}(?:\/[A-Za-z0-9._/-]{1,50})?$/i.test(contact);
}

function validateCustomerFields(input, { catalog, now = new Date(), timeZone = SHOP_TIMEZONE }) {
  const fieldErrors = {};
  const source = isPlainObject(input) ? input : {};

  const name = typeof source.name === 'string' ? source.name.trim() : '';
  if (!name || name.length > FIELD_LIMITS.nameMax || hasControlChars(name)) {
    fieldErrors.name = `Enter your name (1 to ${FIELD_LIMITS.nameMax} characters).`;
  }

  const contact = typeof source.contact === 'string' ? source.contact.trim() : '';
  if (!isValidContact(contact)) {
    fieldErrors.contact = 'Enter a valid phone number or social handle (for example, a phone number or @username).';
  }

  const earliestDate = getEarliestDate(catalog, now, timeZone);
  const dateNeeded = typeof source.dateNeeded === 'string' ? source.dateNeeded.trim() : '';
  if (!isValidIsoDate(dateNeeded)) {
    fieldErrors.dateNeeded = 'Choose a valid date in YYYY-MM-DD format.';
  } else if (dateNeeded < earliestDate) {
    fieldErrors.dateNeeded = `Choose ${formatDisplayDate(earliestDate)} or later (earliest delivery date with the current lead time).`;
  }

  const noteResult = cleanOptionalText(source.note, FIELD_LIMITS.noteMax, 'Note');
  if (noteResult.error) {
    fieldErrors.note = noteResult.error;
  }

  const giftCardResult = cleanOptionalText(source.giftCardMessage, FIELD_LIMITS.giftCardMax, 'Gift card message');
  if (giftCardResult.error) {
    fieldErrors.giftCardMessage = giftCardResult.error;
  }

  return {
    value: {
      name,
      contact,
      dateNeeded,
      note: noteResult.value,
      giftCardMessage: giftCardResult.value,
    },
    fieldErrors,
  };
}

/** Full server-side order validation; throws ValidationError before any DB write occurs. */
function validateOrderPayload(body, { catalog, now = new Date(), timeZone = SHOP_TIMEZONE } = {}) {
  const source = isPlainObject(body) ? body : {};
  let quote = null;
  const fieldErrors = {};

  try {
    quote = quoteDesign(source.design, catalog);
  } catch (error) {
    if (!(error instanceof ValidationError)) {
      throw error;
    }
    Object.assign(fieldErrors, error.fieldErrors);
  }

  const { value: customer, fieldErrors: customerErrors } = validateCustomerFields(source.customer, {
    catalog,
    now,
    timeZone,
  });
  Object.assign(fieldErrors, customerErrors);

  if (quote && quote.totalStems < MIN_TOTAL_STEMS) {
    fieldErrors.design = 'Please choose at least one flower for your bouquet.';
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ValidationError(fieldErrors);
  }

  return { customer, quote };
}

/** Only non-private bouquet choices go into a shareable reopen URL. */
function buildDesignPayload(quote) {
  return {
    size: quote.size,
    items: quote.items.map((item) => ({
      flowerId: item.flowerId,
      color: item.color,
      quantity: item.quantity,
    })),
    wrappingColor: quote.wrappingColor,
    ribbonId: quote.ribbonId,
  };
}

function buildDesignUrl(quote) {
  const params = new URLSearchParams({ design: JSON.stringify(buildDesignPayload(quote)) });
  return `/customize?${params.toString()}`;
}

function defaultDesign(catalog) {
  return {
    items: [],
    wrappingColor: catalog.wrapping.colors[0],
    ribbonId: catalog.ribbons[0].id,
  };
}

/**
 * Parse a reopen link leniently: keep valid catalog choices, drop/clamp unusable ones,
 * and report whether anything had to be adjusted so the UI can show a notice.
 */
function parseDesignFromSearch(searchParams, catalog) {
  const fallback = defaultDesign(catalog);
  if (!searchParams.has('design')) {
    return { design: fallback, hadInvalidInput: false };
  }

  const values = searchParams.getAll('design');
  if (values.length !== 1 || typeof values[0] !== 'string' || values[0].length > MAX_DESIGN_PARAM_LENGTH) {
    return { design: fallback, hadInvalidInput: true };
  }

  let parsed;
  try {
    parsed = JSON.parse(values[0]);
  } catch {
    return { design: fallback, hadInvalidInput: true };
  }

  if (!isPlainObject(parsed)) {
    return { design: fallback, hadInvalidInput: true };
  }

  let hadInvalidInput = false;
  const flowersById = new Map(catalog.flowers.map((flower) => [flower.id, flower]));
  const sizeById = new Map(catalog.size_options.map((s) => [s.id, s]));
  const defaultSize = catalog.size_options.find((s) => s.id === DEFAULT_SIZE_ID) || catalog.size_options[0];
  const seen = new Set();
  const items = [];
  let totalStems = 0;

  if (!Array.isArray(parsed.items)) {
    hadInvalidInput = true;
  } else {
    for (const rawItem of parsed.items.slice(0, 200)) {
      if (!isPlainObject(rawItem)) {
        hadInvalidInput = true;
        continue;
      }
      const flower = typeof rawItem.flowerId === 'string' ? flowersById.get(rawItem.flowerId) : null;
      if (!flower || typeof rawItem.color !== 'string' || !flower.colors.includes(rawItem.color)) {
        hadInvalidInput = true;
        continue;
      }

      const key = `${flower.id}\u0000${rawItem.color}`;
      if (seen.has(key)) {
        hadInvalidInput = true;
        continue;
      }

      let quantity = rawItem.quantity;
      if (!Number.isInteger(quantity) || quantity < 1) {
        hadInvalidInput = true;
        continue;
      }
      if (quantity > MAX_QUANTITY_PER_OPTION) {
        quantity = MAX_QUANTITY_PER_OPTION;
        hadInvalidInput = true;
      }

      const remainingCapacity = MAX_TOTAL_STEMS - totalStems;
      if (remainingCapacity <= 0) {
        hadInvalidInput = true;
        break;
      }
      if (quantity > remainingCapacity) {
        quantity = remainingCapacity;
        hadInvalidInput = true;
      }

      seen.add(key);
      totalStems += quantity;
      items.push({ flowerId: flower.id, color: rawItem.color, quantity });
    }
  }

  const sizeId = typeof parsed.size === 'string' && sizeById.has(parsed.size)
    ? parsed.size
    : defaultSize.id;
  if (parsed.size !== undefined && sizeId !== parsed.size) {
    hadInvalidInput = true;
  }

  const wrappingColor = typeof parsed.wrappingColor === 'string'
    && catalog.wrapping.colors.includes(parsed.wrappingColor)
    ? parsed.wrappingColor
    : fallback.wrappingColor;
  if (parsed.wrappingColor !== undefined && wrappingColor !== parsed.wrappingColor) {
    hadInvalidInput = true;
  }

  const ribbonIds = new Set(catalog.ribbons.map((ribbon) => ribbon.id));
  const ribbonId = typeof parsed.ribbonId === 'string' && ribbonIds.has(parsed.ribbonId)
    ? parsed.ribbonId
    : fallback.ribbonId;
  if (parsed.ribbonId !== undefined && ribbonId !== parsed.ribbonId) {
    hadInvalidInput = true;
  }

  return {
    design: { size: sizeId, items, wrappingColor, ribbonId },
    hadInvalidInput,
  };
}

function generateOrderCode(db, randomIntFn = randomInt) {
  const selectExisting = db.prepare('SELECT 1 FROM orders WHERE order_code = ?');

  for (let attempt = 0; attempt < 50; attempt += 1) {
    let suffix = '';
    for (let index = 0; index < 7; index += 1) {
      suffix += ORDER_CODE_ALPHABET[randomIntFn(ORDER_CODE_ALPHABET.length)];
    }
    const code = `ATC-${suffix}`;
    if (!selectExisting.get(code)) {
      return code;
    }
  }

  throw new Error('Could not generate a unique order code.');
}

/** Save the order and all item rows atomically inside one SQLite transaction. */
function saveOrder(db, { customer, quote }, { now = () => new Date(), randomIntFn = randomInt } = {}) {
  db.exec('BEGIN IMMEDIATE;');

  try {
    const orderCode = generateOrderCode(db, randomIntFn);
    const createdAt = now().toISOString();

    const insertOrder = db.prepare(`
      INSERT INTO orders (
        order_code, customer_name, contact, date_needed, note, gift_card_message,
        wrapping_color, wrapping_cost, ribbon_id, ribbon_name, ribbon_cost,
        currency, total, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
    `);

    const result = insertOrder.run(
      orderCode,
      customer.name,
      customer.contact,
      customer.dateNeeded,
      customer.note,
      customer.giftCardMessage,
      quote.wrappingColor,
      quote.wrappingCost,
      quote.ribbonId,
      quote.ribbonName,
      quote.ribbonCost,
      quote.currency,
      quote.total,
      createdAt,
    );

    const orderId = Number(result.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO order_items (
        order_id, flower_id, flower_name, color, unit_price, quantity, line_total
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of quote.items) {
      insertItem.run(
        orderId,
        item.flowerId,
        item.flowerName,
        item.color,
        item.unitPrice,
        item.quantity,
        item.lineTotal,
      );
    }

    db.exec('COMMIT;');
    return { id: orderId, orderCode, createdAt };
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // If rollback itself fails, the original database error is still the important one to surface.
    }
    throw error;
  }
}

module.exports = {
  SHOP_TIMEZONE,
  FIELD_LIMITS,
  isValidIsoDate,
  isValidContact,
  addDaysToIsoDate,
  getShopToday,
  getEarliestDate,
  formatDisplayDate,
  validateCustomerFields,
  validateOrderPayload,
  buildDesignPayload,
  buildDesignUrl,
  defaultDesign,
  parseDesignFromSearch,
  generateOrderCode,
  saveOrder,
};
