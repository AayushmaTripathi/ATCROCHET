/* ATCROCHET — Three.js 3D bouquet preview (Phase 6 upgrade).
   Plain JavaScript + local Three.js ES module. No downloaded models or textures:
   all shapes are stylized primitives with shared geometry per shape.
   Stem i uses the Golden Angle spiral: angle = i * 137.5 degrees,
   radius = spacing * sqrt(i); visible stems are capped at 40.
   Drag to rotate only. If WebGL is unavailable, hide the preview and fall back
   to the 2D SVG preview so the totals and order form keep working.
   Decorative only (aria-hidden); the itemized text receipt remains the source of truth. */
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

  function loadThree() {
    if (!threePromise) {
      threePromise = import(THREE_MODULE_URL);
    }
    return threePromise;
  }

  function flattenStems(design) {
    const items = design && Array.isArray(design.items) ? design.items : [];
    const stems = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const qty = Math.max(0, Math.min(MAX_STEMS, Math.floor(Number(item.quantity) || 0)));
      const flowerId = String(item.flowerId || 'generic');
      const color = String(item.color || '');
      for (let i = 0; i < qty && stems.length < MAX_STEMS; i += 1) {
        stems.push({ flowerId, color });
      }
    }
    return stems;
  }

  function disposeActive() {
    if (!activeRenderer) return;
    try {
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

  /** Build the 3D scene with shared geometry and materials. */
  function buildBouquet(THREE, design, catalog, width, height) {
    const safeDesign = design && typeof design === 'object' ? design : {};
    const stems = flattenStems(safeDesign);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(CREAM);

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
    camera.position.set(0, 1.4, 9.2);
    camera.lookAt(0, 0.6, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min((root && root.devicePixelRatio) || 1, 2));
    renderer.setSize(width, height, false);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    renderer.domElement.setAttribute('data-role', 'bouquet-preview-3d');
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = 'auto';

    const ambient = new THREE.AmbientLight(0xffffff, 1.5);
    scene.add(ambient);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
    keyLight.position.set(4, 7, 6);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffe8ef, 0.6);
    fillLight.position.set(-5, 3, 4);
    scene.add(fillLight);

    // One shared geometry per shape, reused by every stem/flower.
    const geometries = {
      stem: new THREE.CylinderGeometry(0.028, 0.038, 1, 7),
      rose: new THREE.SphereGeometry(0.22, 14, 10),
      roseCore: new THREE.SphereGeometry(0.12, 10, 8),
      tulip: new THREE.ConeGeometry(0.19, 0.42, 8),
      generic: new THREE.DodecahedronGeometry(0.2, 0),
      outline: new THREE.SphereGeometry(0.245, 10, 8),
      wrap: new THREE.ConeGeometry(1.28, 2.5, 18, 1, true),
      bowLoop: new THREE.TorusGeometry(0.26, 0.07, 8, 18),
      bowKnot: new THREE.SphereGeometry(0.12, 10, 8),
      sparkle: new THREE.OctahedronGeometry(0.055, 0),
    };

    const materialCache = new Map();
    const materials = [];
    function getMaterial(color, opts) {
      const key = `${color}|${opts ? opts.roughness : 0.8}|${opts && opts.side ? opts.side : 0}`;
      if (materialCache.has(key)) return materialCache.get(key);
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness: opts && opts.roughness !== undefined ? opts.roughness : 0.8,
        metalness: 0,
        side: opts && opts.side ? opts.side : THREE.FrontSide,
      });
      materialCache.set(key, material);
      materials.push(material);
      return material;
    }

    // Group rotates as one bouquet when dragged.
    const bouquet = new THREE.Group();
    bouquet.position.set(0, -0.45, 0);
    scene.add(bouquet);

    // Golden Angle spiral fan. Stem i: angle = i * 137.5 deg, radius = spacing * sqrt(i).
    const spacing = stems.length > 1 ? 1.05 / Math.sqrt(stems.length - 1) : 0;
    const bindPoint = new THREE.Vector3(0, -1.05, 0);
    const materialsForShapes = [getMaterial(BROWN), getMaterial(OLIVE), getMaterial(MINT), getMaterial(CREAM), getMaterial(PINK)];

    stems.forEach((stem, i) => {
      const angleRad = (i * GOLDEN_ANGLE_DEG * Math.PI) / 180;
      const radius = spacing * Math.sqrt(i);
      const head = new THREE.Vector3(
        Math.cos(angleRad) * radius,
        1.55 + Math.sin(angleRad) * radius * 0.42,
        Math.sin(angleRad) * radius * 0.55,
      );

      // Stem cylinder runs from the bound neck to the flower head.
      const direction = new THREE.Vector3().subVectors(head, bindPoint);
      const length = direction.length();
      const stemMesh = new THREE.Mesh(geometries.stem, getMaterial(OLIVE));
      stemMesh.scale.set(1, length, 1);
      stemMesh.position.copy(bindPoint).addScaledVector(direction, 0.5);
      stemMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
      bouquet.add(stemMesh);

      // A soft brown outline backing + the pastel flower head.
      const flowerColor = swatchColor(stem.color);
      const backing = new THREE.Mesh(geometries.outline, getMaterial(BROWN, { roughness: 0.95 }));
      backing.position.copy(head);
      backing.position.z -= 0.03;
      bouquet.add(backing);

      if (stem.flowerId === 'rose') {
        const bloom = new THREE.Mesh(geometries.rose, getMaterial(flowerColor));
        bloom.position.copy(head);
        bouquet.add(bloom);
        const core = new THREE.Mesh(geometries.roseCore, getMaterial(CREAM));
        core.position.copy(head);
        core.position.z += 0.16;
        bouquet.add(core);
      } else if (stem.flowerId === 'tulip') {
        const cup = new THREE.Mesh(geometries.tulip, getMaterial(flowerColor));
        cup.position.copy(head);
        cup.rotation.z = Math.PI;
        bouquet.add(cup);
      } else {
        const bloom = new THREE.Mesh(geometries.generic, getMaterial(flowerColor));
        bloom.position.copy(head);
        bouquet.add(bloom);
      }
    });

    // Wrapping cone around the lower stems.
    const wrapColor = swatchColor(safeDesign.wrappingColor);
    const wrapMesh = new THREE.Mesh(
      geometries.wrap,
      getMaterial(wrapColor, { side: THREE.DoubleSide, roughness: 0.9 }),
    );
    wrapMesh.position.set(0, -0.25, 0);
    wrapMesh.rotation.z = Math.PI;
    bouquet.add(wrapMesh);

    // Ribbon bow at the neck of the wrapping.
    const ribbonId = typeof safeDesign.ribbonId === 'string' ? safeDesign.ribbonId : '';
    const ribbonKey = Object.prototype.hasOwnProperty.call(RIBBON_SWATCHES, ribbonId)
      ? ribbonId
      : (catalog && Array.isArray(catalog.ribbons) && catalog.ribbons[0] ? catalog.ribbons[0].id : 'satin');
    const ribbonColor = RIBBON_SWATCHES[ribbonKey] || swatchColor(ribbonKey);
    const ribbonMaterial = getMaterial(ribbonColor);

    const leftLoop = new THREE.Mesh(geometries.bowLoop, ribbonMaterial);
    leftLoop.position.set(-0.28, -0.95, 0.85);
    leftLoop.rotation.set(0.25, 0.3, 0.4);
    bouquet.add(leftLoop);
    const rightLoop = new THREE.Mesh(geometries.bowLoop, ribbonMaterial);
    rightLoop.position.set(0.28, -0.95, 0.85);
    rightLoop.rotation.set(0.25, -0.3, -0.4);
    bouquet.add(rightLoop);
    const knot = new THREE.Mesh(geometries.bowKnot, ribbonMaterial);
    knot.position.set(0, -0.95, 0.92);
    bouquet.add(knot);

    // Tiny decorative sparkles (static, non-flashing).
    const sparkleMaterial = getMaterial(PINK);
    [[-1.6, 1.7], [1.7, 1.2], [1.4, -1.4]].forEach(([x, y]) => {
      const sparkle = new THREE.Mesh(geometries.sparkle, sparkleMaterial);
      sparkle.position.set(x, y, 0.5);
      bouquet.add(sparkle);
    });

    materials.push(...materialsForShapes);

    // Drag to rotate only: horizontal drag spins around Y, vertical tilts gently.
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let rotationY = 0;
    let rotationX = 0;
    const canvas = renderer.domElement;

    canvas.addEventListener('pointerdown', (event) => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      rotationY += (event.clientX - lastX) * 0.008;
      rotationX = Math.max(-0.35, Math.min(0.35, rotationX + (event.clientY - lastY) * 0.004));
      bouquet.rotation.set(rotationX, rotationY, 0);
      lastX = event.clientX;
      lastY = event.clientY;
      renderer.render(scene, camera);
    });
    const stopDrag = () => { dragging = false; };
    canvas.addEventListener('pointerup', stopDrag);
    canvas.addEventListener('pointercancel', stopDrag);
    canvas.addEventListener('lostpointercapture', stopDrag);

    renderer.render(scene, camera);
    return { renderer, scene, camera, geometries, materials };
  }

  /** Replace the container's contents with the 3D canvas, or fall back to 2D SVG. */
  async function render(container, design, catalog) {
    if (!container || typeof container.replaceChildren !== 'function') return false;
    try {
      const THREE = await loadThree();
      disposeActive();
      const width = Math.max(240, Math.min(360, container.clientWidth || 300));
      const height = Math.round(width * 1.06);
      activeRenderer = buildBouquet(THREE, design, catalog, width, height);
      container.hidden = false;
      container.replaceChildren(activeRenderer.renderer.domElement);
      return true;
    } catch {
      // WebGL or module load failed: hide preview, fall back to 2D SVG.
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
