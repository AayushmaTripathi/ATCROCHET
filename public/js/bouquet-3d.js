/* ATCROCHET — Three.js 3D bouquet preview (Phase 6 restyle).
   Plain JavaScript + local Three.js ES module. No downloaded models or textures:
   all shapes are stylized primitives built per model_type and reused across stems.
   Stem slot uses the Golden Angle spiral: angle = slot * 137.5 degrees,
   radius = spacing * sqrt(slot); visible stems capped at 40.
   Drag to rotate, plus slow auto-rotate that pauses while dragging.
   Decorative only (aria-hidden); fillers are never priced or listed in the summary.
   The itemized text receipt remains the source of truth. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Bouquet3D = api;
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  const GOLDEN_ANGLE_DEG = 137.5;
  const MAX_STEMS = 40;
  const THREE_MODULE_URL = '/vendor/three/three.module.js';

  // Brand palette; no pure black anywhere.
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
    orange: '#F6A44A',
    lilac: '#C8A2C8',
    blush: '#F4C2C2',
    'deep pink': '#C74375',
    peach: '#F5CBA7',
    blue: '#6FA8DC',
    green: '#8FBC8F',
    cream: '#FFFDD0',
    rust: '#B7410E',
    purple: '#9B7EBD',
    sage: '#8FBC8F',
  };

  // Ribbon colours follow the catalog ribbon id (name/cost stay in catalog.json).
  const RIBBON_SWATCHES = {
    satin: PINK,
    organza: CREAM,
    grosgrain: MINT,
    twine: '#C49A6C',
  };

  let threePromise = null;
  let activeRenderer = null;

  // Canvas texture cache for petals: base colour gradient + fine veins.
  const petalTextureCache = new Map();

  // Per model_type geometry/material cache: built once, reused across stems.
  const modelGeometryCache = new Map();
  const modelMaterialCache = new Map();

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

  function lightenHex(hex, pct) {
    const c = String(hex).replace('#', '');
    const num = parseInt(c, 16);
    const r = Math.min(255, ((num >> 16) & 0xff) + Math.round(255 * (pct / 100)));
    const g = Math.min(255, ((num >> 8) & 0xff) + Math.round(255 * (pct / 100)));
    const b = Math.min(255, (num & 0xff) + Math.round(255 * (pct / 100)));
    return ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
  }

  function loadThree() {
    if (!threePromise) {
      threePromise = import(THREE_MODULE_URL);
    }
    return threePromise;
  }

  /* Flatten the design into flower stems only. Baby's breath and eucalyptus are
     now paid choices — they appear as stems like any other flower, never as
     automatic free fillers. Each stem keeps its model_type from the catalog so
     positions stay stable when counts change. */
  function flattenStems(design, catalog) {
    const items = design && Array.isArray(design.items) ? design.items : [];
    const flowersById = new Map(catalog && Array.isArray(catalog.flowers)
      ? catalog.flowers.map((f) => [f.id, f])
      : []);
    const stems = [];
    let slot = 0;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const qty = Math.max(0, Math.min(MAX_STEMS - slot, Math.floor(Number(item.quantity) || 0)));
      const flowerId = String(item.flowerId || 'generic');
      const color = String(item.color || '');
      const flower = flowersById.get(flowerId);
      const modelType = flower && flower.model_type ? String(flower.model_type) : flowerId;
      for (let i = 0; i < qty; i += 1) {
        stems.push({ flowerId, color, modelType, slot });
        slot += 1;
      }
      if (slot >= MAX_STEMS) break;
    }
    return stems;
  }

  function disposeActive() {
    if (!activeRenderer) return;
    try {
      if (activeRenderer.animationFrameId != null) {
        cancelAnimationFrame(activeRenderer.animationFrameId);
      }
      petalTextureCache.clear();
      const { renderer, scene, geometries, materials } = activeRenderer;
      renderer.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      if (renderer.domElement && renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      scene.clear();
    } catch {
      // Cleanup is best-effort.
    }
    activeRenderer = null;
  }

  function fallbackTo2D(container, design, catalog) {
    disposeActive();
    if (root && root.BouquetPreview && typeof root.BouquetPreview.render === 'function') {
      return root.BouquetPreview.render(container, design, catalog);
    }
    container.hidden = true;
    return false;
  }

  /* Canvas texture for petals: base colour gradient + fine vein lines. */
  function getPetalTexture(THREE, baseHex) {
    if (petalTextureCache.has(baseHex)) {
      return petalTextureCache.get(baseHex);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    const light = '#' + lightenHex(baseHex, 45);
    const vein = '#' + lightenHex(baseHex, -25);

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Pointed petal shape (teardrop).
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2, canvas.height);
    ctx.bezierCurveTo(
      canvas.width / 2 - 26, canvas.height * 0.78,
      canvas.width / 2 - 34, canvas.height * 0.38,
      canvas.width / 2, canvas.height * 0.05
    );
    ctx.bezierCurveTo(
      canvas.width / 2 + 34, canvas.height * 0.38,
      canvas.width / 2 + 26, canvas.height * 0.78,
      canvas.width / 2, canvas.height
    );
    ctx.closePath();

    // Gradient fill from base at tip to near-white at base.
    const grad = ctx.createLinearGradient(canvas.width / 2, canvas.height, canvas.width / 2, 0);
    grad.addColorStop(0, baseHex);
    grad.addColorStop(0.55, light);
    grad.addColorStop(1, '#FFFFFF');
    ctx.fillStyle = grad;
    ctx.fill();

    // Fine veins.
    ctx.strokeStyle = vein;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2, canvas.height);
    ctx.lineTo(canvas.width / 2, canvas.height * 0.06);
    for (let s = 0; s < 5; s += 1) {
      const t = (s + 1) / 6;
      const y = canvas.height * (1 - t);
      const sweep = Math.sin(t * Math.PI) * 20;
      ctx.moveTo(canvas.width / 2, y);
      ctx.lineTo(canvas.width / 2 - sweep, y * 0.88);
      ctx.moveTo(canvas.width / 2, y);
      ctx.lineTo(canvas.width / 2 + sweep, y * 0.88);
    }
    ctx.stroke();

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    petalTextureCache.set(baseHex, tex);
    return tex;
  }

  function getMaterial(THREE, color, opts) {
    const key = `${color}|${opts && opts.roughness !== undefined ? opts.roughness : 0.85}|${opts && opts.side ? opts.side : 0}|${opts && opts.map ? 'tex' : ''}`;
    if (modelMaterialCache.has(key)) return modelMaterialCache.get(key);
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness: opts && opts.roughness !== undefined ? opts.roughness : 0.85,
      metalness: 0,
      side: opts && opts.side ? opts.side : THREE.FrontSide,
      map: opts && opts.map,
      transparent: opts && opts.transparent,
      opacity: opts && opts.opacity,
    });
    modelMaterialCache.set(key, material);
    return material;
  }

  function addMesh(bouquet, geometry, material, position, rotation, scale) {
    const mesh = new THREE.Mesh(geometry, material);
    if (position) mesh.position.copy(position);
    if (rotation) mesh.rotation.set(rotation.x, rotation.y, rotation.z);
    if (scale) mesh.scale.set(scale.x, scale.y, scale.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bouquet.add(mesh);
    return mesh;
  }

  /* Add a textured petal around a head position. */
  function addPetal(bouquet, THREE, material, head, angle, lift, reach, tilt, scaleZ) {
    const mesh = new THREE.Mesh(geometryCache(THREE, 'petal'), material);
    mesh.position.copy(head);
    mesh.position.x += Math.cos(angle) * reach;
    mesh.position.y += lift;
    mesh.position.z += Math.sin(angle) * reach * 0.72;
    mesh.rotation.set(tilt, angle, 0);
    mesh.scale.set(0.85, 0.85, scaleZ || 1);
    bouquet.add(mesh);
    return mesh;
  }

  /* Shared geometry cache keyed by name. */
  function geometryCache(THREE, name) {
    if (modelGeometryCache.has(name)) return modelGeometryCache.get(name);
    let geometry;
    switch (name) {
      case 'stem':
        geometry = new THREE.CylinderGeometry(0.015, 0.019, 1, 6);
        break;
      case 'petal':
        geometry = new THREE.PlaneGeometry(0.42, 0.85, 2, 4);
        break;
      case 'disc':
        geometry = new THREE.CircleGeometry(0.28, 16);
        break;
      case 'seed':
        geometry = new THREE.SphereGeometry(0.03, 6, 6);
        break;
      case 'trumpet':
        geometry = new THREE.CylinderGeometry(0.18, 0.10, 0.5, 8, 1, true);
        break;
      case 'leaf':
        geometry = new THREE.SphereGeometry(0.11, 8, 8);
        break;
      default:
        geometry = new THREE.SphereGeometry(0.2, 8, 8);
    }
    modelGeometryCache.set(name, geometry);
    return geometry;
  }

  /* ------------------------------------------------------------------
     GROUP 1: Rose, Tulip, Sunflower, Gerbera, Carnation, Lily, Alstroemeria
     ------------------------------------------------------------------ */

  function buildRose(bouquet, THREE, head, flowerColor) {
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 14;
    for (let p = 0; p < petalCount; p += 1) {
      const layer = Math.floor(p / 7);
      const pa = (p / petalCount) * Math.PI * 2 + layer * 0.55;
      const lift = 0.06 + layer * 0.095;
      const reach = 0.14 + layer * 0.085;
      const tilt = 0.55 + layer * 0.3;
      addPetal(bouquet, THREE, petalMat, head, pa, lift, reach, tilt, 1);
    }
    const coreMat = getMaterial(THREE, '#' + lightenHex(flowerColor, 55));
    for (let c = 0; c < 5; c += 1) {
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.055 + c * 0.028, 8, 8), coreMat);
      core.position.copy(head);
      core.position.z += 0.075 + c * 0.038;
      core.scale.set(1 - c * 0.16, 1 - c * 0.16, 1);
      bouquet.add(core);
    }
  }

  function buildTulip(bouquet, THREE, head, flowerColor) {
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 6;
    for (let p = 0; p < petalCount; p += 1) {
      const pa = (p / petalCount) * Math.PI * 2;
      const mesh = new THREE.Mesh(geometryCache(THREE, 'petal'), petalMat);
      mesh.position.copy(head);
      mesh.position.y += 0.13;
      mesh.position.x += Math.cos(pa) * 0.105;
      mesh.position.z += Math.sin(pa) * 0.105;
      mesh.rotation.set(pa * 0.55 + 0.35, pa, 0);
      mesh.scale.set(0.7, 0.85, 1);
      bouquet.add(mesh);
    }
  }

  function buildSunflower(bouquet, THREE, head, flowerColor) {
    // Outer petal ring.
    const outerTex = getPetalTexture(THREE, flowerColor);
    const outerMat = getMaterial(THREE, '#FFFFFF', {
      map: outerTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const outerCount = 12;
    for (let p = 0; p < outerCount; p += 1) {
      const pa = (p / outerCount) * Math.PI * 2;
      addPetal(bouquet, THREE, outerMat, head, pa, 0.0, 0.17, 0.2, 0.85);
    }
    // Inner petal ring (shorter, lighter).
    const innerLight = '#' + lightenHex(flowerColor, 30);
    const innerTex = getPetalTexture(THREE, innerLight);
    const innerMat = getMaterial(THREE, '#FFFFFF', {
      map: innerTex, side: THREE.DoubleSide, transparent: true, opacity: 0.9,
    });
    const innerCount = 8;
    for (let p = 0; p < innerCount; p += 1) {
      const pa = ((p + 0.5) / innerCount) * Math.PI * 2;
      addPetal(bouquet, THREE, innerMat, head, pa, 0.05, 0.10, 0.35, 0.7);
    }
    // Seeded disc center.
    const discMat = getMaterial(THREE, '#B7410E', { roughness: 0.9 });
    const disc = new THREE.Mesh(geometryCache(THREE, 'disc'), discMat);
    disc.position.copy(head);
    disc.position.z += 0.02;
    disc.rotation.x = Math.PI / 2;
    bouquet.add(disc);
    // Seeds around the disc.
    const seedMat = getMaterial(THREE, '#3A2318', { roughness: 0.95 });
    for (let s = 0; s < 14; s += 1) {
      const sa = (s / 14) * Math.PI * 2;
      const seed = new THREE.Mesh(geometryCache(THREE, 'seed'), seedMat);
      seed.position.copy(head);
      seed.position.x += Math.cos(sa) * 0.16;
      seed.position.y += Math.sin(sa) * 0.16;
      seed.position.z += 0.04;
      bouquet.add(seed);
    }
  }

  function buildGerbera(bouquet, THREE, head, flowerColor) {
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 16;
    for (let p = 0; p < petalCount; p += 1) {
      const pa = (p / petalCount) * Math.PI * 2;
      addPetal(bouquet, THREE, petalMat, head, pa, 0.02, 0.15, 0.15, 0.75);
    }
    const centerMat = getMaterial(THREE, '#C49A6C', { roughness: 0.9 });
    const center = new THREE.Mesh(geometryCache(THREE, 'disc'), centerMat);
    center.position.copy(head);
    center.position.z += 0.02;
    center.rotation.x = Math.PI / 2;
    center.scale.set(0.7, 0.7, 1);
    bouquet.add(center);
  }

  function buildCarnation(bouquet, THREE, head, flowerColor) {
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    // Three ruffled layers.
    for (let layer = 0; layer < 3; layer += 1) {
      const layerCount = 10 + layer * 2;
      for (let p = 0; p < layerCount; p += 1) {
        const pa = (p / layerCount) * Math.PI * 2;
        const lift = layer * 0.04;
        const reach = 0.11 + layer * 0.04;
        const tilt = 0.5 + layer * 0.2;
        addPetal(bouquet, THREE, petalMat, head, pa, lift, reach, tilt, 0.9);
      }
    }
    const centerMat = getMaterial(THREE, '#' + lightenHex(flowerColor, 50));
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), centerMat);
    center.position.copy(head);
    center.position.z += 0.1;
    bouquet.add(center);
  }

  function buildLily(bouquet, THREE, head, flowerColor) {
    // 6 trumpet petals curving backward.
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 6;
    for (let p = 0; p < petalCount; p += 1) {
      const pa = (p / petalCount) * Math.PI * 2;
      const mesh = new THREE.Mesh(geometryCache(THREE, 'petal'), petalMat);
      mesh.position.copy(head);
      mesh.position.y += 0.08;
      mesh.position.x += Math.cos(pa) * 0.12;
      mesh.position.z += Math.sin(pa) * 0.12;
      mesh.rotation.set(1.1, pa, 0.3);
      mesh.scale.set(0.9, 1.1, 1);
      bouquet.add(mesh);
    }
    // Stamen tips.
    const stamenMat = getMaterial(THREE, '#F6D55C', { roughness: 0.9 });
    for (let s = 0; s < 5; s += 1) {
      const sa = (s / 5) * Math.PI * 2;
      const stamen = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.18, 6), stamenMat);
      stamen.position.copy(head);
      stamen.position.x += Math.cos(sa) * 0.08;
      stamen.position.y += 0.16;
      stamen.position.z += Math.sin(sa) * 0.08;
      stamen.rotation.set(Math.PI / 2, 0, sa);
      bouquet.add(stamen);
    }
  }

  function buildAlstroemeria(bouquet, THREE, head, flowerColor) {
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 6;
    for (let p = 0; p < petalCount; p += 1) {
      const pa = (p / petalCount) * Math.PI * 2;
      addPetal(bouquet, THREE, petalMat, head, pa, 0.03, 0.13, 0.5, 0.8);
    }
    // Darker throat spots.
    const spotMat = getMaterial(THREE, '#' + lightenHex(flowerColor, -20));
    for (let s = 0; s < 3; s += 1) {
      const sa = (s / 3) * Math.PI * 2;
      const spot = new THREE.Mesh(geometryCache(THREE, 'seed'), spotMat);
      spot.position.copy(head);
      spot.position.x += Math.cos(sa) * 0.05;
      spot.position.y += 0.04;
      spot.position.z += 0.12 + Math.sin(sa) * 0.05;
      bouquet.add(spot);
    }
  }

  /* ------------------------------------------------------------------
     GROUP 2: Peony, Ranunculus, Hydrangea, Chrysanthemum, Lisianthus
     ------------------------------------------------------------------ */

  function buildPeony(bouquet, THREE, head, flowerColor) {
    // Ruffled layered petals, full bloom look.
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    for (let layer = 0; layer < 4; layer += 1) {
      const layerCount = 8 + layer * 2;
      for (let p = 0; p < layerCount; p += 1) {
        const pa = (p / layerCount) * Math.PI * 2;
        const lift = layer * 0.035;
        const reach = 0.10 + layer * 0.05;
        const tilt = 0.45 + layer * 0.25;
        addPetal(bouquet, THREE, petalMat, head, pa, lift, reach, tilt, 0.85);
      }
    }
    const centerMat = getMaterial(THREE, '#' + lightenHex(flowerColor, 40));
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), centerMat);
    center.position.copy(head);
    center.position.z += 0.09;
    bouquet.add(center);
  }

  function buildRanunculus(bouquet, THREE, head, flowerColor) {
    // Many small layered petals, rose-like but denser.
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 18;
    for (let p = 0; p < petalCount; p += 1) {
      const layer = Math.floor(p / 6);
      const pa = (p / petalCount) * Math.PI * 2 + layer * 0.4;
      const lift = layer * 0.03;
      const reach = 0.09 + layer * 0.04;
      const tilt = 0.5 + layer * 0.2;
      addPetal(bouquet, THREE, petalMat, head, pa, lift, reach, tilt, 0.7);
    }
    const centerMat = getMaterial(THREE, '#F6D55C', { roughness: 0.9 });
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), centerMat);
    center.position.copy(head);
    center.position.z += 0.07;
    bouquet.add(center);
  }

  function buildHydrangea(bouquet, THREE, head, flowerColor) {
    // Rounded cluster of small blooms.
    const bloomMat = getMaterial(THREE, flowerColor, { roughness: 0.9 });
    const clusterCount = 14;
    for (let c = 0; c < clusterCount; c += 1) {
      const ca = (c / clusterCount) * Math.PI * 2;
      const cb = Math.acos(1 - 2 * (c / clusterCount));
      const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.045, 6, 6), bloomMat);
      bloom.position.copy(head);
      bloom.position.x += Math.sin(cb) * Math.cos(ca) * 0.11;
      bloom.position.y += Math.cos(cb) * 0.11;
      bloom.position.z += Math.sin(cb) * Math.sin(ca) * 0.11;
      bouquet.add(bloom);
    }
  }

  function buildChrysanthemum(bouquet, THREE, head, flowerColor) {
    // Many narrow pointed petals in flat layers.
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    for (let layer = 0; layer < 3; layer += 1) {
      const layerCount = 12 + layer * 4;
      for (let p = 0; p < layerCount; p += 1) {
        const pa = (p / layerCount) * Math.PI * 2;
        const lift = layer * 0.02;
        const reach = 0.13 + layer * 0.02;
        const tilt = 0.15 + layer * 0.1;
        addPetal(bouquet, THREE, petalMat, head, pa, lift, reach, tilt, 0.55);
      }
    }
  }

  function buildLisianthus(bouquet, THREE, head, flowerColor) {
    // Cup-shaped bloom with ruffled edges.
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 7;
    for (let p = 0; p < petalCount; p += 1) {
      const pa = (p / petalCount) * Math.PI * 2;
      const mesh = new THREE.Mesh(geometryCache(THREE, 'petal'), petalMat);
      mesh.position.copy(head);
      mesh.position.y += 0.10;
      mesh.position.x += Math.cos(pa) * 0.095;
      mesh.position.z += Math.sin(pa) * 0.095;
      mesh.rotation.set(0.85, pa, 0.15);
      mesh.scale.set(0.75, 0.9, 1);
      bouquet.add(mesh);
    }
  }

  /* ------------------------------------------------------------------
     GROUP 3: Snapdragon, Lavender, Daisy, Baby's breath, Eucalyptus
     ------------------------------------------------------------------ */

  function buildSnapdragon(bouquet, THREE, head, flowerColor) {
    // Tubular flowers arranged along a vertical spike.
    const tubeMat = getMaterial(THREE, flowerColor, { roughness: 0.9 });
    const tubeCount = 6;
    for (let t = 0; t < tubeCount; t += 1) {
      const ty = -0.08 + (t / (tubeCount - 1)) * 0.16;
      const tube = new THREE.Mesh(
        new THREE.CylinderGeometry(0.018, 0.012, 0.14, 6),
        tubeMat,
      );
      tube.position.copy(head);
      tube.position.y += ty;
      tube.rotation.x = Math.PI / 2 + Math.sin(t * 0.8) * 0.15;
      bouquet.add(tube);
    }
    // Green calyx at base.
    const calyxMat = getMaterial(THREE, OLIVE, { roughness: 0.9 });
    const calyx = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), calyxMat);
    calyx.position.copy(head);
    calyx.position.y -= 0.10;
    bouquet.add(calyx);
  }

  function buildLavender(bouquet, THREE, head, flowerColor) {
    // Spike of tiny purple flowers along a thin stem.
    const flowerMat = getMaterial(THREE, flowerColor, { roughness: 0.9 });
    const spikeCount = 10;
    for (let s = 0; s < spikeCount; s += 1) {
      const sy = -0.06 + (s / (spikeCount - 1)) * 0.12;
      const flower = new THREE.Mesh(new THREE.SphereGeometry(0.018, 5, 5), flowerMat);
      flower.position.copy(head);
      flower.position.y += sy;
      flower.position.x += Math.cos(s * 1.7) * 0.012;
      flower.position.z += Math.sin(s * 1.7) * 0.012;
      bouquet.add(flower);
    }
  }

  function buildDaisy(bouquet, THREE, head, flowerColor) {
    // Simple white petals around a yellow center.
    const petalTex = getPetalTexture(THREE, flowerColor);
    const petalMat = getMaterial(THREE, '#FFFFFF', {
      map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
    });
    const petalCount = 8;
    for (let p = 0; p < petalCount; p += 1) {
      const pa = (p / petalCount) * Math.PI * 2;
      addPetal(bouquet, THREE, petalMat, head, pa, 0.0, 0.11, 0.1, 0.6);
    }
    const centerMat = getMaterial(THREE, '#F6D55C', { roughness: 0.9 });
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), centerMat);
    center.position.copy(head);
    center.position.z += 0.04;
    bouquet.add(center);
  }

  function buildBabysBreath(bouquet, THREE, head, flowerColor) {
    // Branching twigs with many tiny white blossoms.
    const twigMat = getMaterial(THREE, '#8A9A8A', { roughness: 0.9 });
    const flowerMat = getMaterial(THREE, flowerColor, { roughness: 0.8 });
    const twigCount = 3;
    for (let t = 0; t < twigCount; t += 1) {
      const ta = (t / twigCount) * Math.PI * 2;
      const twig = new THREE.Mesh(
        new THREE.CylinderGeometry(0.005, 0.005, 0.14, 4),
        twigMat,
      );
      twig.position.copy(head);
      twig.position.y += 0.07;
      twig.position.x += Math.cos(ta) * 0.04;
      twig.position.z += Math.sin(ta) * 0.04;
      twig.rotation.set(0.3, ta, 0);
      bouquet.add(twig);
      for (let f = 0; f < 4; f += 1) {
        const fa = (f / 4) * Math.PI * 2;
        const blossom = new THREE.Mesh(new THREE.SphereGeometry(0.016, 5, 5), flowerMat);
        blossom.position.copy(head);
        blossom.position.y += 0.13 + Math.sin(f * 1.5) * 0.02;
        blossom.position.x += Math.cos(fa) * 0.035;
        blossom.position.z += Math.sin(fa) * 0.035;
        bouquet.add(blossom);
      }
    }
  }

  function buildEucalyptus(bouquet, THREE, head, flowerColor) {
    // Thin branches with pairs of round sage-green leaves.
    const branchMat = getMaterial(THREE, '#8A9A8A', { roughness: 0.9 });
    const leafMat = getMaterial(THREE, flowerColor, { roughness: 0.9 });
    const branchCount = 2;
    for (let b = 0; b < branchCount; b += 1) {
      const ba = (b / branchCount) * Math.PI * 2;
      const branch = new THREE.Mesh(
        new THREE.CylinderGeometry(0.008, 0.008, 0.18, 4),
        branchMat,
      );
      branch.position.copy(head);
      branch.position.y += 0.09;
      branch.position.x += Math.cos(ba) * 0.05;
      branch.position.z += Math.sin(ba) * 0.05;
      branch.rotation.set(0.35, ba, 0.1);
      bouquet.add(branch);
      for (let l = 0; l < 3; l += 1) {
        const ly = 0.09 + l * 0.04;
        const lx = Math.cos(ba + l * 0.7) * 0.05;
        const lz = Math.sin(ba + l * 0.7) * 0.05;
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 6), leafMat);
        leaf.position.copy(head);
        leaf.position.y += ly;
        leaf.position.x += lx;
        leaf.position.z += lz;
        leaf.scale.set(0.8, 1.0, 0.8);
        bouquet.add(leaf);
      }
    }
  }

  /* ------------------------------------------------------------------
     Main scene builder
     ------------------------------------------------------------------ */

  function buildBouquet(THREE, design, catalog, width, height) {
    const safeDesign = design && typeof design === 'object' ? design : {};
    const stems = flattenStems(safeDesign, catalog);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(CREAM);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 300);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min((root && root.devicePixelRatio) || 1, 2));
    renderer.setSize(width, height, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.setAttribute('aria-hidden', 'true');
    renderer.domElement.setAttribute('data-role', 'bouquet-preview-3d');
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = 'auto';

    const ambient = new THREE.AmbientLight(0xffffff, 1.1);
    scene.add(ambient);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
    keyLight.position.set(5, 8, 6);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xfff0e8, 0.45);
    fillLight.position.set(-5, 3, 4);
    scene.add(fillLight);

    const bouquet = new THREE.Group();
    bouquet.position.set(0, -0.55, 0);
    scene.add(bouquet);

    const tiePoint = new THREE.Vector3(0, -1.15, 0);
    const spacing = 0.5;

    const materials = [];
    function trackMaterial(m) { materials.push(m); return m; }

    // Stems + flowers (loose and airy).
    stems.forEach((stem) => {
      const i = stem.slot;
      const angleRad = (i * GOLDEN_ANGLE_DEG * Math.PI) / 180;
      const radius = spacing * Math.sqrt(i);
      const head = new THREE.Vector3(
        Math.cos(angleRad) * radius,
        1.35 + Math.sin(i * 0.8) * 0.4 + Math.cos(i * 1.3) * 0.3,
        Math.sin(angleRad) * radius * 0.7,
      );

      // Thin curved green stem from shared tie point to head.
      const direction = new THREE.Vector3().subVectors(head, tiePoint);
      const length = direction.length();
      const stemMesh = new THREE.Mesh(geometryCache(THREE, 'stem'), getMaterial(THREE, OLIVE));
      stemMesh.scale.set(1, length, 1);
      stemMesh.position.copy(tiePoint).addScaledVector(direction, 0.5);
      stemMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
      bouquet.add(stemMesh);

      const flowerColor = swatchColor(stem.color);

      switch (stem.modelType) {
        case 'rose':
          buildRose(bouquet, THREE, head, flowerColor);
          break;
        case 'tulip':
          buildTulip(bouquet, THREE, head, flowerColor);
          break;
        case 'sunflower':
          buildSunflower(bouquet, THREE, head, flowerColor);
          break;
        case 'gerbera':
          buildGerbera(bouquet, THREE, head, flowerColor);
          break;
        case 'carnation':
          buildCarnation(bouquet, THREE, head, flowerColor);
          break;
        case 'lily':
          buildLily(bouquet, THREE, head, flowerColor);
          break;
        case 'alstroemeria':
          buildAlstroemeria(bouquet, THREE, head, flowerColor);
          break;
        case 'peony':
          buildPeony(bouquet, THREE, head, flowerColor);
          break;
        case 'ranunculus':
          buildRanunculus(bouquet, THREE, head, flowerColor);
          break;
        case 'hydrangea':
          buildHydrangea(bouquet, THREE, head, flowerColor);
          break;
        case 'chrysanthemum':
          buildChrysanthemum(bouquet, THREE, head, flowerColor);
          break;
        case 'lisianthus':
          buildLisianthus(bouquet, THREE, head, flowerColor);
          break;
        case 'snapdragon':
          buildSnapdragon(bouquet, THREE, head, flowerColor);
          break;
        case 'lavender':
          buildLavender(bouquet, THREE, head, flowerColor);
          break;
        case 'daisy':
          buildDaisy(bouquet, THREE, head, flowerColor);
          break;
        case 'babys-breath':
          buildBabysBreath(bouquet, THREE, head, flowerColor);
          break;
        case 'eucalyptus':
          buildEucalyptus(bouquet, THREE, head, flowerColor);
          break;
        default:
          // Generic multi-petal bloom.
          const petalTex = getPetalTexture(THREE, flowerColor);
          const petalMat = getMaterial(THREE, '#FFFFFF', {
            map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
          });
          const petalCount = 8;
          for (let p = 0; p < petalCount; p += 1) {
            const pa = (p / petalCount) * Math.PI * 2;
            addPetal(bouquet, THREE, petalMat, head, pa, 0.05, 0.15, 0.6, 0.75);
          }
      }
    });

    // Wrap: flared kraft paper — two overlapping layers, lighter inside,
    // narrow neck, tied with thin green twine + small knot.
    const wrapColor = swatchColor(safeDesign.wrappingColor);
    const outerMat = getMaterial(THREE,
      wrapColor === 'kraft' ? KNOWN_SWATCHES.kraft : wrapColor,
      { side: THREE.DoubleSide, roughness: 0.95 });
    const outerWrap = new THREE.Mesh(
      new THREE.ConeGeometry(1.55, 2.85, 24, 1, true), outerMat);
    outerWrap.position.set(0, -0.32, 0);
    outerWrap.rotation.z = Math.PI;
    bouquet.add(outerWrap);

    const innerMat = getMaterial(THREE,
      wrapColor === 'kraft' ? '#' + lightenHex(KNOWN_SWATCHES.kraft, 30) : '#' + lightenHex(wrapColor, 30),
      { side: THREE.DoubleSide, roughness: 0.9 });
    const innerWrap = new THREE.Mesh(
      new THREE.ConeGeometry(1.28, 2.55, 24, 1, true), innerMat);
    innerWrap.position.set(0, -0.26, 0);
    innerWrap.rotation.z = Math.PI;
    innerWrap.scale.set(0.91, 0.94, 0.91);
    bouquet.add(innerWrap);

    // Uneven folded edges (flared flaps).
    const flapMat = getMaterial(THREE,
      wrapColor === 'kraft' ? '#' + lightenHex(KNOWN_SWATCHES.kraft, 18) : '#' + lightenHex(wrapColor, 22),
      { side: THREE.DoubleSide, roughness: 0.9 });
    for (let f = 0; f < 3; f += 1) {
      const fa = (f / 3) * Math.PI * 2;
      const flap = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.48), flapMat);
      flap.position.set(Math.cos(fa) * 0.92, 0.44, Math.sin(fa) * 0.92);
      flap.rotation.set(0.45, fa, 0.25);
      bouquet.add(flap);
    }

    // Thin green twine + small knot.
    const twineMat = getMaterial(THREE, KNOWN_SWATCHES.sage, { roughness: 0.95 });
    const twine = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.05, 8), twineMat);
    twine.position.set(0, -0.92, 0);
    twine.rotation.z = Math.PI / 2;
    bouquet.add(twine);

    const knot = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 10), twineMat);
    knot.position.set(0, -0.92, 0.34);
    bouquet.add(knot);

    // Auto-fit camera to bouquet contents.
    const box = new THREE.Box3().setFromObject(bouquet);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const fitDistance = maxDim * 1.85;
    camera.position.set(center.x, center.y + maxDim * 0.42, center.z + fitDistance);
    camera.lookAt(center);
    if (width < height) {
      camera.position.set(center.x, center.y + maxDim * 0.32, center.z + fitDistance * 1.12);
      camera.lookAt(center);
    }

    // Interaction: drag to rotate + slow auto-rotate (pauses while dragging).
    let rotationY = 0;
    let rotationX = 0;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let autoRotateAngle = 0;
    let animationFrameId = null;
    const canvas = renderer.domElement;

    function animate() {
      if (!dragging) {
        autoRotateAngle += 0.003;
        bouquet.rotation.y = autoRotateAngle;
        bouquet.rotation.x = Math.sin(autoRotateAngle * 0.4) * 0.04;
      }
      renderer.render(scene, camera);
      animationFrameId = requestAnimationFrame(animate);
    }

    canvas.addEventListener('pointerdown', (event) => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      rotationY += (event.clientX - lastX) * 0.008;
      rotationX = Math.max(-0.4, Math.min(0.4, rotationX + (event.clientY - lastY) * 0.004));
      bouquet.rotation.set(rotationX, rotationY, 0);
      lastX = event.clientX;
      lastY = event.clientY;
      renderer.render(scene, camera);
    });
    const stopDrag = () => { dragging = false; };
    canvas.addEventListener('pointerup', stopDrag);
    canvas.addEventListener('pointercancel', stopDrag);
    canvas.addEventListener('lostpointercapture', stopDrag);

    animate();

    return { renderer, scene, camera, geometries: [], materials, animationFrameId };
  }

  /** Replace the container's contents with the 3D canvas, or fall back to 2D SVG. */
  async function render(container, design, catalog) {
    if (!container || typeof container.replaceChildren !== 'function') return false;
    try {
      const THREE = await loadThree();
      disposeActive();
      const cw = container.clientWidth || 300;
      const ch = container.clientHeight || Math.round(cw * 1.06);
      const width = Math.max(240, Math.min(360, cw));
      const height = Math.max(180, Math.min(420, ch));
      activeRenderer = buildBouquet(THREE, design, catalog, width, height);
      container.hidden = false;
      container.replaceChildren(activeRenderer.renderer.domElement);
      return true;
    } catch {
      return fallbackTo2D(container, design, catalog);
    }
  }

  return {
    GOLDEN_ANGLE_DEG,
    MAX_STEMS,
    KNOWN_SWATCHES,
    swatchColor,
    render,
  };
});
