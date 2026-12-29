/* ATCROCHET — stylized Three.js 3D virtual bouquet preview.
   Golden Angle (137.5 degrees) spiral arrangement, same as the 2D preview.
   Renders simple stylized 3D flowers. Falls back to 2D SVG if WebGL unavailable.
   Decorative only (aria-hidden); the text receipt stays the accessible source of truth.
   Flower types, color names, wrapping, and ribbon ids come from data/catalog.json. */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Bouquet3D = api;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  // -----------------------------------------------------------
  // Dependencies: we expect THREE to be available globally.
  // The customizer script loads /js/three.js bundled from node_modules.
  // -----------------------------------------------------------
  const THREE = root && root.THREE ? root.THREE : {};

  // -----------------------------------------------------------
  // Scene constants – match the 2D preview layout so designs
  // reopen consistently regardless of rendering mode.
  // -----------------------------------------------------------
  const GOLDEN_ANGLE_DEG = 137.5;
  const MAX_STEMS = 100;
  const CANVAS_WIDTH = 300;
  const CANVAS_HEIGHT = 320;

  // Colours matching the ATCROCHET palette and 2D preview.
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

  // -----------------------------------------------------------
  // Helper: stem positions in Golden Angle phyllotaxis.
  // -----------------------------------------------------------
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
        x: 150 + Math.cos(angleRad) * radius * 80,
        y: 252 + Math.sin(angleRad) * radius * 80,
      });
    }
    return positions;
  }

  // -----------------------------------------------------------
  // Helper: swatch colour lookup (same mapping as 2D preview).
  // -----------------------------------------------------------
  function swatchColor(colorName) {
    const key = String(colorName == null ? '' : colorName).toLowerCase();
    if (KNOWN_SWATCHES[key]) {
      return KNOWN_SWATCHES[key];
    }
    let hash = 0;
    for (let i = 0; i < key.length; i += 1) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    return `hsl(${hash % 360} 55% 72%)`;
  }

  // -----------------------------------------------------------
  // 3D flower geometry: a simple flat plane with a brown outline,
  // textured with the chosen pastel fill colour.
  // -----------------------------------------------------------
  function createFlowerMesh(color, isRose) {
    const geometry = new THREE.PlaneGeometry(16, 16);
    const material = new THREE.MeshBasicMaterial({
      color: swatchColor(color),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
    });
    const mesh = new THREE.Mesh(geometry, material);

    // Add a thick brown outline by scaling up and drawing a second mesh.
    const outlineGeom = new THREE.PlaneGeometry(18, 18);
    const outlineMat = new THREE.MeshBasicMaterial({
      color: BROWN,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.8,
    });
    const outline = new THREE.Mesh(outlineGeom, outlineMat);
    outline.position.z = 0.01; // slightly in front
    return { mesh, outline };
  }

  function createRoseMesh(color) {
    const { mesh, outline } = createFlowerMesh(color, true);
    // Rose has inner circles – we just rotate the mesh for simplicity.
    return { mesh, outline };
  }

  function createTulipMesh(color) {
    const { mesh, outline } = createFlowerMesh(color, false);
    return { mesh, outline };
  }

  function createGenericMesh(color) {
    const { mesh, outline } = createFlowerMesh(color, false);
    return { mesh, outline };
  }

  // -----------------------------------------------------------
  // Wrapper to create a single flower group (mesh + optional outline).
  // -----------------------------------------------------------
  function addFlower(scene, stem, scale) {
    const flowerId = stem.flowerId;
    const color = stem.color;
    let flowerMesh;

    if (flowerId === 'rose') {
      const { mesh, outline } = createRoseMesh(color);
      mesh.rotation.z = Math.random() * Math.PI; // slight tilt
      scene.add(mesh);
      scene.add(outline);
      flowerMesh = mesh;
    } else if (flowerId === 'tulip') {
      const { mesh, outline } = createTulipMesh(color);
      mesh.rotation.z = Math.random() * Math.PI;
      scene.add(mesh);
      scene.add(outline);
      flowerMesh = mesh;
    } else {
      const { mesh, outline } = createGenericMesh(color);
      mesh.rotation.z = Math.random() * Math.PI;
      scene.add(mesh);
      scene.add(outline);
      flowerMesh = mesh;
    }

    return flowerMesh;
  }

  // -----------------------------------------------------------
  // Build the complete Three.js scene from a design + catalog.
  // -----------------------------------------------------------
  function buildScene(design, catalog) {
    const items = (design && design.items) || [];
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
    const wrapColor = swatchColor(design && design.wrappingColor);
    const ribbonId = typeof design && design.ribbonId
      ? design.ribbonId
      : (catalog && catalog.ribbons && catalog.ribbons[0] ? catalog.ribbons[0].id : 'satin');

    // -----------------------------------------------------------
    // Three.js scene setup.
    // -----------------------------------------------------------
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      45, CANVAS_WIDTH / CANVAS_HEIGHT, 0.1, 1000
    );
    camera.position.set(150, 150, 200);
    camera.lookAt(150, 252, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(CANVAS_WIDTH, CANVAS_HEIGHT);
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    // Light
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(50, 100, 70);
    scene.add(dirLight);

    // Stems (simple cylinders)
    const stemGroup = new THREE.Group();
    scene.add(stemGroup);
    for (let i = 0; i < positions.length; i += 1) {
      const stem = new THREE.Mesh(
        new THREE.CylinderGeometry(1, 1, 80, 8),
        new THREE.MeshBasicMaterial({ color: OLIVE })
      );
      stem.position.set(positions[i].x, positions[i].y, 0);
      stem.rotation.z = positions[i].angleDeg * Math.PI / 180;
      stemGroup.add(stem);
    }

    // Flower heads – place at stem positions, ordered outer→center
    const flowerGroup = new THREE.Group();
    scene.add(flowerGroup);

    // Sort stems so outer ones render last (painter's algorithm)
    const sorted = [...stems].sort((a, b) => {
      const pa = positions[a.stemIndex || 0];
      const pb = positions[b.stemIndex || 0];
      return pa.radius < pb.radius ? 1 : -1;
    });

    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const flower = addFlower(flowerGroup, sorted[i], 1.16);
      flower.position.set(
        positions[sorted[i].stemIndex].x,
        positions[sorted[i].stemIndex].y,
        0
      );
    }

    // Wrapping cone – a simple orange-ish mesh
    const wrapGrp = new THREE.Group();
    scene.add(wrapGrp);
    const wrapGeo = new THREE.ConeGeometry(60, 100, 16);
    const wrapMat = new THREE.MeshBasicMaterial({ color: wrapColor, side: THREE.DoubleSide });
    const wrapMesh = new THREE.Mesh(wrapGeo, wrapMat);
    wrapMesh.rotation.x = Math.PI / 2;
    wrapMesh.position.set(150, 280, 0);
    wrapGrp.add(wrapMesh);

    // Ribbon / bow – simplified
    const ribbonGrp = new THREE.Group();
    scene.add(ribbonGrp);
    const bowColor = ribbonId && ribbonId.includes('organza') ? CREAM : PINK;
    const bowGeo = new THREE.PlaneGeometry(30, 20);
    const bowMat = new THREE.MeshBasicMaterial({ color: bowColor, side: THREE.DoubleSide });
    const bowMesh = new THREE.Mesh(bowGeo, bowMat);
    bowMesh.position.set(150, 270, 0.01);
    ribbonGrp.add(bowMesh);

    // Sparkle particles (tiny points)
    const spriteMap = new THREE.TextureLoader().load(
      'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzIiIGhlaWdodD0iODIiIHZpZXdCb3giPSIwLjY1LjE5ODYsIDAuNjUlMkYwLjY1IiB2ZXJzaW9uPSIxLjBcbiI+PGNpcmNsZSBjeWMSPHgxPk5hbWUgiphJcmVhdCAtaW50ZXJuYWw8L2MwPjxyZWN0IHN0eWxlPSJkYXRhLXJvdW5kIj5QYXJrIEJlYXJlaiA8L3N0eWxlPjwvc3ZnPg=='
    );
    const particles = new THREE.Points(
      new THREE.BufferGeometry().setFromPoints(
        new Float32Array([
          150, 86, 0, 174, 132, 0, 126, 132, 0, 174, 86, 0
        ]).concat(new Float32Array(6 * 3).fill(0))
      ),
      new THREE.PointsMaterial({ color: PICK, size: 2 })
    );
    scene.add(sprite);

    // -----------------------------------------------------------
    // Return renderer and a render function.
    // -----------------------------------------------------------
    return {
      scene,
      renderer,
      camera,
      render: function (domElement) {
        renderer.render(scene, camera);
        if (domElement) {
          domElement.appendChild(renderer.domElement);
        }
      },
      dispose: function () {
        renderer.dispose();
        scene.clear();
      },
    };
  }

  // -----------------------------------------------------------
  // Render function used by the customizer:
  // replaces the container's children with the Three.js canvas.
  // -----------------------------------------------------------
  function render(container, design, catalog) {
    // If container already has a canvas from a previous render, remove it.
    const existing = container.querySelector('.bouquet-preview-3d');
    if (existing) {
      existing.remove();
    }

    // If Three.js not available, fall back to 2D SVG via window.BouquetPreview
    if (typeof THREE === 'undefined' || !THREE.Scene) {
      // Signal fallback so customizer can try 2D
      if (root && root.BouquetPreview && typeof root.BouquetPreview.render === 'function') {
        root.BouquetPreview.render(container, design, catalog);
      }
      return false;
    }

    try {
      const threeApi = buildScene(design, catalog);
      if (container && typeof container.appendChild === 'function') {
        threeApi.render(container);
      }
      return true;
    } catch (e) {
      // Never let a 3D failure interrupt totals or ordering.
      // Fall back to 2D SVG.
      if (root && root.BouquetPreview && typeof root.BouquetPreview.render === 'function') {
        root.BouquetPreview.render(container, design, catalog);
      }
      return false;
    }
  }

  // -----------------------------------------------------------
  // Expose the same API surface the customizer expects:
  // GOLDEN_ANGLE_DEG, KNOWN_SWATCHES, swatchColor, render.
  // -----------------------------------------------------------
  return {
    GOLDEN_ANGLE_DEG,
    KNOWN_SWATCHES,
    swatchColor,
    render,
  };
});