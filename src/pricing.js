'use strict';

const { ValidationError } = require('./errors');

const MIN_TOTAL_STEMS = 1;
const MAX_QUANTITY_PER_OPTION = 30;
const MAX_TOTAL_STEMS = 100;
const DEFAULT_SIZE_ID = 'medium';

/** Look up a size option by id, defaulting to medium when missing or invalid. */
function resolveSize(sizeId, catalog) {
  if (!sizeId || typeof sizeId !== 'string') {
    return catalog.size_options.find((s) => s.id === DEFAULT_SIZE_ID) || catalog.size_options[0];
  }
  const size = catalog.size_options.find((s) => s.id === sizeId);
  return size || catalog.size_options.find((s) => s.id === DEFAULT_SIZE_ID) || catalog.size_options[0];
}

/**
 * Compute a quote strictly from server-side catalog prices.
 * Empty item lists are allowed here so live previews can show wrapping/ribbon costs;
 * order submission separately requires at least one stem.
 */
function quoteDesign(design, catalog) {
  const fieldErrors = {};

  if (!design || typeof design !== 'object' || Array.isArray(design)) {
    throw new ValidationError({ design: 'Bouquet design is missing or invalid.' });
  }

  const size = resolveSize(design.size, catalog);
  const maxStems = size.max_stems;

  const flowersById = new Map(catalog.flowers.map((flower) => [flower.id, flower]));
  const ribbonsById = new Map(catalog.ribbons.map((ribbon) => [ribbon.id, ribbon]));

  let wrappingColor = null;
  if (typeof design.wrappingColor === 'string' && catalog.wrapping.colors.includes(design.wrappingColor)) {
    wrappingColor = design.wrappingColor;
  } else {
    fieldErrors.wrappingColor = 'Please choose a wrapping color from the available options.';
  }

  let ribbon = null;
  if (typeof design.ribbonId === 'string' && ribbonsById.has(design.ribbonId)) {
    ribbon = ribbonsById.get(design.ribbonId);
  } else {
    fieldErrors.ribbonId = 'Please choose a ribbon from the available options.';
  }

  const normalizedItems = [];
  const seenCombinations = new Set();
  let totalStems = 0;

  if (!Array.isArray(design.items) || design.items.length > 500) {
    fieldErrors.design = 'Bouquet flower selections must be a valid list.';
  } else {
    for (const item of design.items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        fieldErrors.design = 'Each flower selection must include a flower, color, and quantity.';
        break;
      }

      const flower = typeof item.flowerId === 'string' ? flowersById.get(item.flowerId) : null;
      if (!flower) {
        fieldErrors.design = 'One of the selected flower types is not in the current catalog.';
        break;
      }
      if (typeof item.color !== 'string' || !flower.colors.includes(item.color)) {
        fieldErrors.design = `The color selected for ${flower.name} is not available for that flower.`;
        break;
      }
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY_PER_OPTION) {
        fieldErrors.design = `Quantity for ${flower.name} (${item.color}) must be a whole number from 1 to ${MAX_QUANTITY_PER_OPTION}.`;
        break;
      }

      const key = `${flower.id}\u0000${item.color}`;
      if (seenCombinations.has(key)) {
        fieldErrors.design = `Duplicate selection for ${flower.name} (${item.color}); combine quantities into one line.`;
        break;
      }
      seenCombinations.add(key);

      totalStems += item.quantity;
      normalizedItems.push({
        flowerId: flower.id,
        flowerName: flower.name,
        color: item.color,
        unitPrice: flower.unit_price,
        quantity: item.quantity,
        lineTotal: flower.unit_price * item.quantity,
      });
    }
  }

  if (!fieldErrors.design && totalStems > maxStems) {
    fieldErrors.design = `A ${size.name} bouquet can contain at most ${maxStems} stems (you selected ${totalStems}).`;
  }
  if (!fieldErrors.design && totalStems > MAX_TOTAL_STEMS) {
    fieldErrors.design = `A bouquet can contain at most ${MAX_TOTAL_STEMS} stems (you selected ${totalStems}).`;
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ValidationError(fieldErrors);
  }

  const wrappingCost = catalog.wrapping.cost;
  const ribbonCost = ribbon.cost;
  const total = normalizedItems.reduce((sum, item) => sum + item.lineTotal, 0) + wrappingCost + ribbonCost;

  if (!Number.isSafeInteger(total)) {
    throw new ValidationError({ design: 'The bouquet total is too large to process.' });
  }

  return {
    items: normalizedItems,
    size: size.id,
    sizeName: size.name,
    sizeMaxStems: size.max_stems,
    wrappingColor,
    wrappingCost,
    ribbonId: ribbon.id,
    ribbonName: ribbon.name,
    ribbonCost,
    totalStems,
    currency: catalog.currency,
    total,
  };
}

/** Format whole-unit currency amounts consistently (NPR shown with Rs.). */
function formatMoney(amount, currency) {
  const formattedNumber = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(amount);
  const prefix = currency === 'NPR' ? 'Rs.' : currency;
  return `${prefix} ${formattedNumber}`;
}

module.exports = {
  MIN_TOTAL_STEMS,
  MAX_QUANTITY_PER_OPTION,
  MAX_TOTAL_STEMS,
  quoteDesign,
  formatMoney,
};
