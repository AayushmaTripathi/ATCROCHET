/* ATCROCHET — Three.js 3D bouquet preview (Phase 6 restyle).
   Plain JavaScript + local Three.js ES module. No downloaded models or textures:
   all shapes are stylized primitives with shared geometry per shape.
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
  };

  // Ribbon colours follow the catalog ribbon id (name/cost stay in catalog.json).
  const RIBBON_SWATCHES = {
    satin: PINK,
    organza: CREAM,
    grosgrain: MINT,
    twine: '#C49A6C',
  };

  // Filler colours (decoration only — never priced or listed in the summary).
  const EUCALYPTUS_SAGE = '#8FBC8F';
  const BABYS_BREATH = '#FFFFFF';
  const LEAF_GREEN = '#5D8A5D';
  const TWINE_GREEN = '#5D8A5D';
  const KRAFT_INSIDE = '#E8DCC8';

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

  /* Flatten the design into flower stems only. Fillers are decorative and
     added separately in buildBouquet — they never affect pricing or summary.
     Each stem keeps a stable slot so positions do not shift when counts change. */
  function flattenStems(design) {
    const items = design && Array.isArray(design.items) ? design.items : [];
    const stems = [];
    let slot = 0;
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const qty = Math.max(0, Math.min(MAX_STEMS - slot, Math.floor(Number(item.quantity) || 0)));
      const flowerId = String(item.flowerId || 'generic');
      const color = String(item.color || '');
      for (let i = 0; i < qty; i += 1) {
        stems.push({ flowerId, color, slot });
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
  const petalTextureCache = new Map();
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

  /** Build the 3D scene with shared geometry and materials. */
  function buildBouquet(THREE, design, catalog, width, height) {
    const safeDesign = design && typeof design === 'object' ? design : {};
    const stems = flattenStems(safeDesign);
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

    // Shared geometries (one per shape, reused by every stem/filler).
    const geometries = {
      stem: new THREE.CylinderGeometry(0.015, 0.019, 1, 6),
      petal: new THREE.PlaneGeometry(0.42, 0.85, 2, 4),
      eucalyptusBranch: new THREE.CylinderGeometry(0.009, 0.009, 1, 4),
      eucalyptusLeaf: new THREE.SphereGeometry(0.11, 8, 8),
      babysBreathTwig: new THREE.CylinderGeometry(0.005, 0.005, 1, 4),
      babysBreathFlower: new THREE.SphereGeometry(0.022, 6, 6),
      narrowLeaf: new THREE.PlaneGeometry(0.12, 0.55, 1, 3),
      wrapOuter: new THREE.ConeGeometry(1.55, 2.85, 24, 1, true),
      wrapInner: new THREE.ConeGeometry(1.28, 2.55, 24, 1, true),
      twine: new THREE.CylinderGeometry(0.018, 0.018, 1.05, 8),
      knot: new THREE.SphereGeometry(0.065, 10, 10),
    };

    const materialCache = new Map();
    const materials = [];
    function getMaterial(color, opts) {
      const key = `${color}|${opts ? opts.roughness : 0.85}|${opts && opts.side ? opts.side : 0}|${opts && opts.map ? 'tex' : ''}`;
      if (materialCache.has(key)) return materialCache.get(key);
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness: opts && opts.roughness !== undefined ? opts.roughness : 0.85,
        metalness: 0,
        side: opts && opts.side ? opts.side : THREE.FrontSide,
        map: opts && opts.map,
        transparent: opts && opts.transparent,
        opacity: opts && opts.opacity,
      });
      materialCache.set(key, material);
      materials.push(material);
      return material;
    }

    function addMesh(geometry, material, position, rotation, scale) {
      const mesh = new THREE.Mesh(geometry, material);
      if (position) mesh.position.copy(position);
      if (rotation) mesh.rotation.set(rotation.x, rotation.y, rotation.z);
      if (scale) mesh.scale.set(scale.x, scale.y, scale.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      bouquet.add(mesh);
      return mesh;
    }

    // Group rotates as one bouquet when dragged / auto-rotates.
    const bouquet = new THREE.Group();
    bouquet.position.set(0, -0.55, 0);
    scene.add(bouquet);

    // All stems cross at one tie point and fan out below the wrap.
    const tiePoint = new THREE.Vector3(0, -1.15, 0);
    const spacing = 0.5; // fixed so slot positions never shift when counts change.

    // ------------------------------------------------------------------
    // Stems + flowers (loose and airy: different heights, angles, gaps).
    // ------------------------------------------------------------------
    stems.forEach((stem) => {
      const i = stem.slot;
      const angleRad = (i * GOLDEN_ANGLE_DEG * Math.PI) / 180;
      const radius = spacing * Math.sqrt(i);
      // Heads at different heights and angles, facing outward.
      const head = new THREE.Vector3(
        Math.cos(angleRad) * radius,
        1.35 + Math.sin(i * 0.8) * 0.4 + Math.cos(i * 1.3) * 0.3,
        Math.sin(angleRad) * radius * 0.7
      );

      // Thin curved green stem from the shared tie point to the head.
      const direction = new THREE.Vector3().subVectors(head, tiePoint);
      const length = direction.length();
      const stemMesh = new THREE.Mesh(geometries.stem, getMaterial(OLIVE));
      stemMesh.scale.set(1, length, 1);
      stemMesh.position.copy(tiePoint).addScaledVector(direction, 0.5);
      stemMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
      bouquet.add(stemMesh);

      const flowerColor = swatchColor(stem.color);

      if (stem.flowerId === 'rose') {
        // Rose: spiral centre with layered, curled petals.
        const petalTex = getPetalTexture(THREE, flowerColor);
        const petalMat = getMaterial('#FFFFFF', {
          map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
        });
        const petalCount = 14;
        for (let p = 0; p < petalCount; p += 1) {
          const layer = Math.floor(p / 7);
          const pa = (p / petalCount) * Math.PI * 2 + layer * 0.55;
          const lift = 0.06 + layer * 0.095;
          const reach = 0.14 + layer * 0.085;
          const tilt = 0.55 + layer * 0.3;
          const mesh = new THREE.Mesh(geometries.petal, petalMat);
          mesh.position.copy(head);
          mesh.position.x += Math.cos(pa) * reach;
          mesh.position.y += lift;
          mesh.position.z += Math.sin(pa) * reach * 0.72;
          mesh.rotation.set(tilt, pa, 0.2);
          mesh.scale.set(0.85 + layer * 0.16, 0.85 + layer * 0.16, 1);
          bouquet.add(mesh);
        }
        // Tight spiral centre.
        const coreMat = getMaterial('#' + lightenHex(flowerColor, 55));
        for (let c = 0; c < 5; c += 1) {
          const core = new THREE.Mesh(new THREE.SphereGeometry(0.055 + c * 0.028, 8, 8), coreMat);
          core.position.copy(head);
          core.position.z += 0.075 + c * 0.038;
          core.scale.set(1 - c * 0.16, 1 - c * 0.16, 1);
          bouquet.add(core);
        }
      } else if (stem.flowerId === 'tulip') {
        // Tulip: 6 separate cupped petals with pointed tips.
        const petalTex = getPetalTexture(THREE, flowerColor);
        const petalMat = getMaterial('#FFFFFF', {
          map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
        });
        const petalCount = 6;
        for (let p = 0; p < petalCount; p += 1) {
          const pa = (p / petalCount) * Math.PI * 2;
          const mesh = new THREE.Mesh(geometries.petal, petalMat);
          mesh.position.copy(head);
          mesh.position.y += 0.13;
          mesh.position.x += Math.cos(pa) * 0.105;
          mesh.position.z += Math.sin(pa) * 0.105;
          mesh.rotation.set(pa * 0.55 + 0.35, pa, 0);
          mesh.scale.set(0.7, 0.85, 1);
          bouquet.add(mesh);
        }
      } else {
        // Generic: simple multi-petal bloom.
        const petalTex = getPetalTexture(THREE, flowerColor);
        const petalMat = getMaterial('#FFFFFF', {
          map: petalTex, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
        });
        const petalCount = 8;
        for (let p = 0; p < petalCount; p += 1) {
          const pa = (p / petalCount) * Math.PI * 2;
          const mesh = new THREE.Mesh(geometries.petal, petalMat);
          mesh.position.copy(head);
          mesh.position.y += 0.06;
          mesh.position.x += Math.cos(pa) * 0.12;
          mesh.position.z += Math.sin(pa) * 0.12;
          mesh.rotation.set(0.55, pa, 0);
          mesh.scale.set(0.75, 0.8, 1);
          bouquet.add(mesh);
        }
      }
    });

    // ------------------------------------------------------------------
    // Fillers — decoration only, never priced or listed in the summary.
    // Hidden when no flowers are selected.
    // ------------------------------------------------------------------
    if (stems.length > 0) {
      const stemCount = stems.length;

      // Eucalyptus: thin branches with pairs of round sage-green leaves.
      const eucMat = getMaterial(EUCALYPTUS_SAGE, { roughness: 0.9 });
      const eucalyptusCount = Math.min(3, Math.max(1, Math.floor(stemCount / 3)));
      for (let e = 0; e < eucalyptusCount; e += 1) {
        const ea = (e / Math.max(1, eucalyptusCount)) * Math.PI * 2;
        const ex = Math.cos(ea) * 1.12;
        const ez = Math.sin(ea) * 1.12;
        const ey = 0.62 + e * 0.26;
        const branch = new THREE.Mesh(geometries.eucalyptusBranch, eucMat);
        branch.position.set(ex, ey - 0.42, ez);
        branch.rotation.set(0.32, ea, 0.22);
        branch.scale.set(1, 0.78 + e * 0.14, 1);
        bouquet.add(branch);
        for (let l = 0; l < 4; l += 1) {
          const ly = ey + l * 0.125;
          const lx = ex + Math.cos(l * 1.3) * 0.09;
          const lz = ez + Math.sin(l * 1.3) * 0.09;
          const leaf = new THREE.Mesh(geometries.eucalyptusLeaf, eucMat);
          leaf.position.set(lx, ly, lz);
          leaf.scale.set(0.7, 0.9, 0.7);
          bouquet.add(leaf);
          const leaf2 = new THREE.Mesh(geometries.eucalyptusLeaf, eucMat);
          leaf2.position.set(-lx, ly, -lz);
          leaf2.scale.set(0.7, 0.9, 0.7);
          bouquet.add(leaf2);
        }
      }

      // Baby's breath: branching twigs with many tiny white blossoms.
      const bbTwigMat = getMaterial('#8A9A8A', { roughness: 0.9 });
      const bbFlowerMat = getMaterial(BABYS_BREATH, { roughness: 0.8 });
      const bbCount = Math.min(4, Math.max(1, Math.floor(stemCount / 2)));
      for (let b = 0; b < bbCount; b += 1) {
        const ba = (b / Math.max(1, bbCount)) * Math.PI * 2;
        const bx = Math.cos(ba) * 1.42;
        const bz = Math.sin(ba) * 1.42;
        const by = 0.42 + b * 0.16;
        const twig = new THREE.Mesh(geometries.babysBreathTwig, bbTwigMat);
        twig.position.set(bx, by - 0.32, bz);
        twig.rotation.set(0.42, ba, 0.12);
        twig.scale.set(1, 0.62 + b * 0.11, 1);
        bouquet.add(twig);
        for (let f = 0; f < 6; f += 1) {
          const flower = new THREE.Mesh(geometries.babysBreathFlower, bbFlowerMat);
          flower.position.set(
            bx + Math.cos(f * 1.1) * 0.105,
            by + f * 0.052,
            bz + Math.sin(f * 1.1) * 0.105
          );
          bouquet.add(flower);
        }
      }

      // A few long narrow leaves.
      const narrowMat = getMaterial(LEAF_GREEN, { roughness: 0.9 });
      for (let n = 0; n < 3; n += 1) {
        const na = (n / 3) * Math.PI * 2;
        const nx = Math.cos(na) * 0.92;
        const nz = Math.sin(na) * 0.92;
        const leaf = new THREE.Mesh(geometries.narrowLeaf, narrowMat);
        leaf.position.set(nx, 0.32, nz);
        leaf.rotation.set(0.62, na, 0);
        bouquet.add(leaf);
      }
    }

    // ------------------------------------------------------------------
    // Wrap: flared kraft paper — two overlapping layers, uneven folded edges,
    // lighter inside, narrow neck. Tied with thin green twine + small knot.
    // ------------------------------------------------------------------
    const wrapColor = swatchColor(safeDesign.wrappingColor);
    const outerMat = getMaterial(
      wrapColor === 'kraft' ? KNOWN_SWATCHES.kraft : wrapColor,
      { side: THREE.DoubleSide, roughness: 0.95 }
    );
    const outerWrap = new THREE.Mesh(geometries.wrapOuter, outerMat);
    outerWrap.position.set(0, -0.32, 0);
    outerWrap.rotation.z = Math.PI;
    bouquet.add(outerWrap);

    const innerMat = getMaterial(
      wrapColor === 'kraft' ? KRAFT_INSIDE : '#' + lightenHex(wrapColor, 30),
      { side: THREE.DoubleSide, roughness: 0.9 }
    );
    const innerWrap = new THREE.Mesh(geometries.wrapInner, innerMat);
    innerWrap.position.set(0, -0.26, 0);
    innerWrap.rotation.z = Math.PI;
    innerWrap.scale.set(0.91, 0.94, 0.91);
    bouquet.add(innerWrap);

    // Uneven folded edges (flared flaps).
    const flapMat = getMaterial(
      wrapColor === 'kraft' ? '#' + lightenHex(KNOWN_SWATCHES.kraft, 18) : '#' + lightenHex(wrapColor, 22),
      { side: THREE.DoubleSide, roughness: 0.9 }
    );
    for (let f = 0; f < 3; f += 1) {
      const fa = (f / 3) * Math.PI * 2;
      const flap = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.48), flapMat);
      flap.position.set(Math.cos(fa) * 0.92, 0.44, Math.sin(fa) * 0.92);
      flap.rotation.set(0.45, fa, 0.25);
      bouquet.add(flap);
    }

    // Thin green twine around the neck + small knot.
    const twineMat = getMaterial(TWINE_GREEN, { roughness: 0.95 });
    const twine = new THREE.Mesh(geometries.twine, twineMat);
    twine.position.set(0, -0.92, 0);
    twine.rotation.z = Math.PI / 2;
    bouquet.add(twine);

    const knotMat = getMaterial(TWINE_GREEN, { roughness: 0.95 });
    const knot = new THREE.Mesh(geometries.knot, knotMat);
    knot.position.set(0, -0.92, 0.34);
    bouquet.add(knot);

    // ------------------------------------------------------------------
    // Auto-fit camera to the bouquet contents (smooth on mobile too).
    // ------------------------------------------------------------------
    const box = new THREE.Box3().setFromObject(bouquet);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const fitDistance = maxDim * 1.85;
    camera.position.set(center.x, center.y + maxDim * 0.42, center.z + fitDistance);
    camera.lookAt(center);
    if (width < height) {
      // Portrait / mobile: pull back slightly and look more from above.
      camera.position.set(center.x, center.y + maxDim * 0.32, center.z + fitDistance * 1.12);
      camera.lookAt(center);
    }

    // ------------------------------------------------------------------
    // Interaction: drag to rotate + slow auto-rotate (pauses while dragging).
    // ------------------------------------------------------------------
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

    return { renderer, scene, camera, geometries, materials, animationFrameId };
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
