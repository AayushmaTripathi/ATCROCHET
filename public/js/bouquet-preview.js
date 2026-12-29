/* ATCROCHET — stylized 2D virtual bouquet preview.
   Plain JavaScript + inline SVG, no frameworks or external requests.
   Decorative only (aria-hidden); the text receipt stays the accessible source of truth.
   Flower types, color names, wrapping, and ribbon ids come from data/catalog.json;
   this file only maps those names to the boutique's pastel display palette. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BouquetPreview = api;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const GOLDEN_ANGLE_DEG = 137.5;
  const MAX_STEMS = 100;

  // Thick brown outlines and flat pastel fills match views/doodles.html.
  // No pure black is used anywhere; "black" wrapping maps to deep espresso (#3A2318).
  const BROWN = '#4E2C13';
  const OLIVE = '#3A4228';
  const MINT = '#BFD8B8';
  const CREAM = '#FFFAEB';
  const PINK = '#FFD0DB';

  const KNOWN_SWATCHES = {
    red: '#D64550',
    pink: '#F29BB2',
    yellow: '#F6D55C',
    white: '#FFFFFF',
    kraft: '#C49A6C',
    black: '#3A2318',
  };

  // Center of the stem bundle, fan of flower heads, and SVG canvas size.
  const LAYOUT = {
    width: 300,
    height: 320,
    bindX: 150,
    bindY: 252,
    domeY: 106,
    fanX: 86,
    fanY: 52,
  };

  function swatchColor(colorName) {
    const key = String(colorName == null ? '' : colorName).toLowerCase();
    if (Object.prototype.hasOwnProperty.call(KNOWN_SWATCHES, key)) {
      return KNOWN_SWATCHES[key];
    }
    let hash = 0;
    for (let i = 0; i < key.length; i += 1) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    return `hsl(${hash % 360} 55% 72%)`;
  }

  /**
   * Deterministic Golden Angle (137.5 degrees) phyllotaxis fan.
   * Stem 0 sits centered; each additional stem spirals outward without randomness,
   * so reopening the same design link always draws the same bouquet.
   */
  function stemPositions(count) {
    const total = Math.max(0, Math.min(MAX_STEMS, Math.floor(Number(count) || 0)));
    const positions = [];
    for (let i = 0; i < total; i += 1) {
      const radius = total === 1 ? 0 : Math.sqrt(i / (total - 1));
      const angleDeg = i * GOLDEN_ANGLE_DEG;
      const angleRad = (angleDeg * Math.PI) / 180;
      positions.push({
        stemIndex: i,
        angleDeg,
        radius,
        x: LAYOUT.bindX + Math.cos(angleRad) * radius * LAYOUT.fanX,
        y: LAYOUT.domeY + Math.sin(angleRad) * radius * LAYOUT.fanY,
      });
    }
    return positions;
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [name, value] of Object.entries(attrs)) {
        el.setAttribute(name, String(value));
      }
    }
    return el;
  }

  function append(parent, tag, attrs) {
    // Groups do not paint themselves; fill="none" avoids UA-inherited black fill.
    const safeAttrs = tag === 'g' && (!attrs || !Object.prototype.hasOwnProperty.call(attrs, 'fill'))
      ? { fill: 'none', ...(attrs || {}) }
      : attrs;
    const el = svgEl(tag, safeAttrs);
    parent.appendChild(el);
    return el;
  }

  function stemPath(pos) {
    const midX = LAYOUT.bindX + (pos.x - LAYOUT.bindX) * 0.32;
    const midY = (LAYOUT.bindY + pos.y) / 2 + 12;
    return `M ${LAYOUT.bindX} ${LAYOUT.bindY} Q ${round(midX)} ${round(midY)} ${round(pos.x)} ${round(pos.y)}`;
  }

  function round(value) {
    return Math.round(value * 10) / 10;
  }

  function addLeaf(parent, pos, index) {
    const t = 0.52;
    const lx = LAYOUT.bindX + (pos.x - LAYOUT.bindX) * t;
    const ly = LAYOUT.bindY + (pos.y - LAYOUT.bindY) * t;
    const dir = pos.x < LAYOUT.bindX - 4 ? -1 : pos.x > LAYOUT.bindX + 4 ? 1 : (index % 2 === 0 ? 1 : -1);
    const d = [
      `M ${round(lx)} ${round(ly)}`,
      `Q ${round(lx + dir * 10)} ${round(ly - 17)} ${round(lx + dir * 24)} ${round(ly - 10)}`,
      `Q ${round(lx + dir * 14)} ${round(ly + 3)} ${round(lx)} ${round(ly)} Z`,
    ].join(' ');
    append(parent, 'path', {
      d,
      fill: MINT,
      stroke: BROWN,
      'stroke-width': 1.5,
      'stroke-linejoin': 'round',
      'data-role': 'leaf',
    });
  }

  function addRoseHead(parent, fill) {
    for (let i = 0; i < 5; i += 1) {
      const angle = (i * 72 * Math.PI) / 180;
      append(parent, 'circle', {
        cx: round(Math.cos(angle) * 6.5),
        cy: round(Math.sin(angle) * 6.5),
        r: 8,
        fill,
        stroke: BROWN,
        'stroke-width': 1.7,
      });
    }
    append(parent, 'circle', { cx: 0, cy: 0, r: 7, fill, stroke: BROWN, 'stroke-width': 1.7 });
    append(parent, 'path', {
      d: 'M -3.5 -0.5 C -3.5 -4.5 3.5 -4.5 3.5 -0.5 C 3.5 3.5 -2 3.5 -2 0.5',
      fill: 'none',
      stroke: BROWN,
      'stroke-width': 1.6,
      'stroke-linecap': 'round',
    });
  }

  function addTulipHead(parent, fill) {
    append(parent, 'path', {
      d: 'M 0 12 C -14 9 -15 -6 -8 -13 C -4 -9 -2 -4 0 0 Z',
      fill,
      stroke: BROWN,
      'stroke-width': 1.7,
      'stroke-linejoin': 'round',
    });
    append(parent, 'path', {
      d: 'M 0 12 C 14 9 15 -6 8 -13 C 4 -9 2 -4 0 0 Z',
      fill,
      stroke: BROWN,
      'stroke-width': 1.7,
      'stroke-linejoin': 'round',
    });
    append(parent, 'path', {
      d: 'M 0 12 C -8 4 -8 -11 0 -16 C 8 -11 8 4 0 12 Z',
      fill,
      stroke: BROWN,
      'stroke-width': 1.7,
      'stroke-linejoin': 'round',
    });
  }

  function addGenericHead(parent, fill) {
    for (let i = 0; i < 6; i += 1) {
      const angle = i * 60;
      append(parent, 'ellipse', {
        cx: 0,
        cy: -9,
        rx: 5.5,
        ry: 8,
        fill,
        stroke: BROWN,
        'stroke-width': 1.6,
        transform: `rotate(${angle})`,
      });
    }
    append(parent, 'circle', { cx: 0, cy: 0, r: 4.5, fill: CREAM, stroke: BROWN, 'stroke-width': 1.5 });
  }

  function addFlowerHead(parent, stem, pos, scale) {
    const group = append(parent, 'g', {
      transform: `translate(${round(pos.x)} ${round(pos.y)}) scale(${scale})`,
      'data-role': 'flower-head',
      'data-flower-id': stem.flowerId,
      'data-color': stem.color,
    });
    const fill = swatchColor(stem.color);
    if (stem.flowerId === 'rose') {
      addRoseHead(group, fill);
    } else if (stem.flowerId === 'tulip') {
      addTulipHead(group, fill);
    } else {
      addGenericHead(group, fill);
    }
  }

  function addWrapping(parent, wrapColor) {
    const group = append(parent, 'g', {
      'data-role': 'wrapping',
      'data-wrap-color': wrapColor,
    });
    append(group, 'path', {
      d: 'M 84 196 Q 150 210 216 196 L 158 286 Q 150 294 142 286 Z',
      fill: wrapColor,
      stroke: BROWN,
      'stroke-width': 2.4,
      'stroke-linejoin': 'round',
    });
    append(group, 'path', {
      d: 'M 116 202 L 147 284 M 184 202 L 153 284',
      fill: 'none',
      stroke: BROWN,
      'stroke-opacity': 0.42,
      'stroke-width': 1.4,
      'stroke-linecap': 'round',
    });
  }

  function addRibbon(parent, ribbonId) {
    const key = String(ribbonId || '').toLowerCase();
    const isOrganza = key.includes('organza');
    const bowFill = isOrganza ? CREAM : PINK;
    const group = append(parent, 'g', {
      'data-role': 'ribbon',
      'data-ribbon-style': isOrganza ? 'organza' : 'satin',
    });
    const loopAttrs = {
      fill: bowFill,
      'fill-opacity': isOrganza ? 0.82 : 1,
      stroke: BROWN,
      'stroke-width': 1.9,
      'stroke-linejoin': 'round',
    };
    append(group, 'path', {
      d: 'M 150 214 C 130 198 114 203 118 218 C 122 230 140 226 150 214 Z',
      ...loopAttrs,
    });
    append(group, 'path', {
      d: 'M 150 214 C 170 198 186 203 182 218 C 178 230 160 226 150 214 Z',
      ...loopAttrs,
    });
    append(group, 'path', {
      d: 'M 146 218 Q 138 236 130 250 L 140 246 Q 146 232 150 220 Z',
      ...loopAttrs,
    });
    append(group, 'path', {
      d: 'M 154 218 Q 162 236 170 250 L 160 246 Q 154 232 150 220 Z',
      ...loopAttrs,
    });
    if (isOrganza) {
      append(group, 'path', {
        d: 'M 124 214 Q 136 208 146 214 M 154 214 Q 164 208 176 214',
        fill: 'none',
        stroke: PINK,
        'stroke-width': 1.6,
        'stroke-linecap': 'round',
      });
    }
    append(group, 'rect', {
      x: 143,
      y: 208,
      width: 14,
      height: 12,
      rx: 5,
      fill: bowFill,
      stroke: BROWN,
      'stroke-width': 1.9,
    });
  }

  function addBackground(parent) {
    append(parent, 'rect', {
      x: 6,
      y: 6,
      width: LAYOUT.width - 12,
      height: LAYOUT.height - 12,
      rx: 22,
      fill: CREAM,
      stroke: BROWN,
      'stroke-width': 2,
      'stroke-dasharray': '6 6',
    });
    append(parent, 'circle', { cx: 150, cy: 119, r: 92, fill: PINK, 'fill-opacity': 0.3 });
    const dots = [
      [36, 44], [264, 44], [46, 132], [254, 138], [58, 222], [244, 222],
      [86, 30], [214, 30], [32, 276], [268, 276],
    ];
    for (const [cx, cy] of dots) {
      append(parent, 'circle', { cx, cy, r: 3.5, fill: PINK, 'fill-opacity': 0.85 });
    }
  }

  function addSparkles(parent) {
    const stars = [
      [42, 78, 6, PINK],
      [258, 86, 7, MINT],
      [56, 168, 5, MINT],
      [246, 170, 6, PINK],
    ];
    for (const [x, y, r, fill] of stars) {
      append(parent, 'path', {
        d: `M ${x} ${y - r} L ${x + r * 0.32} ${y - r * 0.32} L ${x + r} ${y} L ${x + r * 0.32} ${y + r * 0.32} L ${x} ${y + r} L ${x - r * 0.32} ${y + r * 0.32} L ${x - r} ${y} L ${x - r * 0.32} ${y - r * 0.32} Z`,
        fill,
        stroke: BROWN,
        'stroke-width': 1.2,
        'stroke-linejoin': 'round',
        'data-role': 'sparkle',
      });
    }
  }

  /** Build the decorative SVG element from a bouquet design and catalog. */
  function createSvg(design, catalog) {
    const safeDesign = design && typeof design === 'object' ? design : {};
    const items = Array.isArray(safeDesign.items) ? safeDesign.items : [];
    const stems = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const qty = Math.max(0, Math.min(MAX_STEMS, Math.floor(Number(item.quantity) || 0)));
      const flowerId = String(item.flowerId || '');
      const color = String(item.color || '');
      for (let i = 0; i < qty && stems.length < MAX_STEMS; i += 1) {
        stems.push({ flowerId, color });
      }
    }

    const positions = stemPositions(stems.length);
    const wrapColor = swatchColor(safeDesign.wrappingColor);
    const ribbonId = typeof safeDesign.ribbonId === 'string'
      ? safeDesign.ribbonId
      : (catalog && Array.isArray(catalog.ribbons) && catalog.ribbons[0] ? catalog.ribbons[0].id : 'satin');

    const svg = svgEl('svg', {
      viewBox: `0 0 ${LAYOUT.width} ${LAYOUT.height}`,
      'aria-hidden': 'true',
      focusable: 'false',
      fill: 'none',
      'data-role': 'bouquet-preview-svg',
    });
    addBackground(svg);

    const stemGroup = append(svg, 'g', { 'data-role': 'stems' });
    positions.forEach((pos, index) => {
      append(stemGroup, 'path', {
        d: stemPath(pos),
        fill: 'none',
        stroke: OLIVE,
        'stroke-width': 2.6,
        'stroke-linecap': 'round',
      });
      if (index % 2 === 0) {
        addLeaf(stemGroup, pos, index);
      }
    });

    // Outer heads first, center head last, for a soft domed cluster.
    const scale = stems.length <= 3 ? 1.16 : stems.length <= 10 ? 1 : 0.9;
    const headGroup = append(svg, 'g', { 'data-role': 'flower-heads' });
    for (let i = positions.length - 1; i >= 0; i -= 1) {
      addFlowerHead(headGroup, stems[i], positions[i], scale);
    }

    addWrapping(svg, wrapColor);
    addRibbon(svg, ribbonId);
    addSparkles(svg);
    return svg;
  }

  /** Replace the container's contents with the current bouquet illustration. */
  function render(container, design, catalog) {
    if (!container || typeof container.replaceChildren !== 'function') {
      return false;
    }
    try {
      container.replaceChildren(createSvg(design, catalog));
      return true;
    } catch {
      // Never let a preview failure interrupt totals or ordering.
      return false;
    }
  }

  return {
    GOLDEN_ANGLE_DEG,
    KNOWN_SWATCHES,
    LAYOUT,
    MAX_STEMS,
    swatchColor,
    stemPositions,
    createSvg,
    render,
  };
});
