(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BouquetPricing = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SIZE_ID = 'medium';

  /**
   * Pure live-total mirror of src/pricing.js. Returns the exact same quote shape
   * for a validated design so tests can compare client and server results directly.
   */
  function calculateLiveQuote(design, catalog) {
    const size = resolveSize(design && design.size, catalog);
    const flowersById = new Map(catalog.flowers.map((flower) => [flower.id, flower]));
    const items = [];
    let totalStems = 0;

    for (const item of design.items || []) {
      if (!item.quantity || item.quantity <= 0) {
        continue;
      }
      const flower = flowersById.get(item.flowerId);
      if (!flower) {
        continue;
      }
      const lineTotal = flower.unit_price * item.quantity;
      totalStems += item.quantity;
      items.push({
        flowerId: flower.id,
        flowerName: flower.name,
        color: item.color,
        unitPrice: flower.unit_price,
        quantity: item.quantity,
        lineTotal: lineTotal,
      });
    }

    const wrappingCost = catalog.wrapping.cost;
    const ribbon = catalog.ribbons.find((entry) => entry.id === design.ribbonId) || catalog.ribbons[0];
    const ribbonCost = ribbon.cost;
    const total = items.reduce((sum, item) => sum + item.lineTotal, 0) + wrappingCost + ribbonCost;

    return {
      items: items,
      size: size.id,
      sizeName: size.name,
      sizeMaxStems: size.max_stems,
      wrappingColor: design.wrappingColor,
      wrappingCost: wrappingCost,
      ribbonId: ribbon.id,
      ribbonName: ribbon.name,
      ribbonCost: ribbonCost,
      totalStems: totalStems,
      currency: catalog.currency,
      total: total,
    };
  }

  function resolveSize(sizeId, catalog) {
    if (!sizeId || typeof sizeId !== 'string') {
      return catalog.size_options.find((s) => s.id === DEFAULT_SIZE_ID) || catalog.size_options[0];
    }
    const size = catalog.size_options.find((s) => s.id === sizeId);
    return size || catalog.size_options.find((s) => s.id === DEFAULT_SIZE_ID) || catalog.size_options[0];
  }

  function formatMoney(amount, currency) {
    const formattedNumber = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(amount);
    const prefix = currency === 'NPR' ? 'Rs.' : currency;
    return `${prefix} ${formattedNumber}`;
  }

  return {
    calculateLiveQuote: calculateLiveQuote,
    formatMoney: formatMoney,
    resolveSize: resolveSize,
  };
});
