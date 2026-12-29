/* ATCROCHET — gift idea helper. Plain JavaScript, no frameworks.
   Server owns the blocklist, prompt logging, rate limiting, reports, and requests.
   On a passing check we lazily import local Three.js for a placeholder 3D shape,
   with a doodle fallback if WebGL or the module is unavailable. */
(function () {
  'use strict';

  const BLOCKED_FALLBACK = 'Your idea contains inappropriate content, please modify and try again.';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const PREVIEW_HEIGHT = 220;

  let currentIdea = '';
  let activeRenderer = null;
  let activeScene = null;
  let animationId = null;
  let resizeObserver = null;

  function disposePreview() {
    if (animationId !== null) {
      cancelAnimationFrame(animationId);
      animationId = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (activeScene) {
      activeScene.traverse((object) => {
        object.geometry?.dispose?.();
        if (Array.isArray(object.material)) object.material.forEach((m) => m.dispose?.());
        else object.material?.dispose?.();
      });
      activeScene = null;
    }
    if (activeRenderer) {
      activeRenderer.dispose();
      activeRenderer.domElement.remove();
      activeRenderer = null;
    }
  }

  function renderDoodleFallback(container) {
    disposePreview();
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'doodle gift-fallback-doodle');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#doodle-flower');
    svg.appendChild(use);
    const hint = document.createElement('p');
    hint.className = 'mini-hint';
    hint.textContent = '3D preview coming soon';
    container.replaceChildren(svg, hint);
  }

  async function showThreeShape(container) {
    disposePreview();
    try {
      const THREE = await import('/vendor/three/three.module.js');
      if (!container.isConnected) return;

      const width = Math.max(200, container.clientWidth || 260);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, width / PREVIEW_HEIGHT, 0.1, 100);
      camera.position.set(0, 0.4, 5.1);

      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, PREVIEW_HEIGHT);
      renderer.setClearColor(0xFFFAEB, 1);
      renderer.domElement.setAttribute('aria-hidden', 'true');
      container.replaceChildren(renderer.domElement);

      // Pastel stylized placeholder bloom; the real 3D idea generator comes later.
      const group = new THREE.Group();
      const bloom = new THREE.Mesh(
        new THREE.TorusKnotGeometry(0.92, 0.28, 96, 16),
        new THREE.MeshStandardMaterial({ color: 0xF29BB2, roughness: 0.55 }),
      );
      group.add(bloom);
      group.add(new THREE.Mesh(
        new THREE.SphereGeometry(0.4, 24, 16),
        new THREE.MeshStandardMaterial({ color: 0xFFFFFF, roughness: 0.6 }),
      ));
      const leafRing = new THREE.Mesh(
        new THREE.TorusGeometry(1.45, 0.08, 10, 48),
        new THREE.MeshStandardMaterial({ color: 0xBFD8B8, roughness: 0.6 }),
      );
      leafRing.rotation.x = Math.PI * 0.4;
      group.add(leafRing);
      scene.add(group);

      scene.add(new THREE.AmbientLight(0xFFFAEB, 2.2));
      const keyLight = new THREE.DirectionalLight(0xFFFFFF, 2);
      keyLight.position.set(3, 4, 5);
      scene.add(keyLight);
      const rimLight = new THREE.DirectionalLight(0xFFD0DB, 1.1);
      rimLight.position.set(-3, -2, 2);
      scene.add(rimLight);

      activeRenderer = renderer;
      activeScene = scene;
      const reduceMotion = window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      function tick(timestamp) {
        if (activeRenderer !== renderer) return;
        if (!reduceMotion) {
          group.rotation.y = timestamp * 0.00035;
          group.rotation.x = Math.sin(timestamp * 0.00025) * 0.18;
        }
        renderer.render(scene, camera);
        animationId = requestAnimationFrame(tick);
      }
      animationId = requestAnimationFrame(tick);

      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
          const nextWidth = Math.max(200, container.clientWidth || 260);
          camera.aspect = nextWidth / PREVIEW_HEIGHT;
          camera.updateProjectionMatrix();
          renderer.setSize(nextWidth, PREVIEW_HEIGHT);
          if (reduceMotion) renderer.render(scene, camera);
        });
        resizeObserver.observe(container);
      }
    } catch {
      renderDoodleFallback(container);
    }
  }

  function init() {
    const ideaForm = document.getElementById('gift-idea-form');
    const ideaInput = document.getElementById('gift-idea-input');
    if (!ideaForm || !ideaInput) return;

    const ideaCount = document.getElementById('gift-idea-count');
    const ideaError = document.getElementById('gift-idea-error');
    const errorSummary = document.getElementById('gift-error-summary');
    const errorList = document.getElementById('gift-error-list');
    const checkBtn = document.getElementById('gift-check-btn');

    const resultSection = document.getElementById('gift-result-section');
    const blockedBox = document.getElementById('gift-blocked');
    const blockedText = document.getElementById('gift-blocked-text');
    const passedBox = document.getElementById('gift-passed');
    const threeContainer = document.getElementById('gift-3d-preview');
    const reportArea = document.getElementById('gift-report-area');
    const reportBtn = document.getElementById('report-idea-btn');
    const reportStatus = document.getElementById('gift-report-status');
    const askBtn = document.getElementById('ask-to-make-btn');
    const requestForm = document.getElementById('gift-request-form');
    const requestStatus = document.getElementById('gift-request-status');
    const requestSubmit = document.getElementById('gift-request-submit');
    const requestSummary = document.getElementById('gift-request-error-summary');
    const requestErrorList = document.getElementById('gift-request-error-list');
    const requestName = document.getElementById('gift-request-name');
    const requestContact = document.getElementById('gift-request-contact');
    const requestNameError = document.getElementById('gift-request-name-error');
    const requestContactError = document.getElementById('gift-request-contact-error');

    function updateCount() {
      ideaCount.textContent = `${ideaInput.value.length} / 1000`;
    }
    ideaInput.addEventListener('input', () => {
      updateCount();
      ideaError.hidden = true;
      ideaError.textContent = '';
      ideaInput.removeAttribute('aria-invalid');
      errorSummary.hidden = true;
      errorList.replaceChildren();
      // Editing the idea clears an old result so actions always match the visible text.
      if (!resultSection.hidden) {
        resultSection.hidden = true;
        disposePreview();
      }
    });
    updateCount();

    function showIdeaErrors(fieldErrors, fallbackMessage) {
      errorList.replaceChildren();
      const source = fieldErrors && typeof fieldErrors === 'object' ? fieldErrors : {};
      const entries = Object.entries(source).filter(([, message]) => typeof message === 'string' && message.trim());
      if (entries.length > 0) {
        for (const [, message] of entries) {
          const li = document.createElement('li');
          li.textContent = message;
          errorList.appendChild(li);
        }
        const ideaMessage = source.idea || entries[0][1];
        ideaError.textContent = ideaMessage;
        ideaError.hidden = false;
        ideaInput.setAttribute('aria-invalid', 'true');
      } else {
        const li = document.createElement('li');
        li.textContent = fallbackMessage || 'We could not check your idea right now. Please try again shortly.';
        errorList.appendChild(li);
      }
      errorSummary.hidden = false;
      errorSummary.focus();
    }

    function clearRequestErrors() {
      requestSummary.hidden = true;
      requestErrorList.replaceChildren();
      for (const [input, errorEl] of [
        [requestName, requestNameError],
        [requestContact, requestContactError],
      ]) {
        errorEl.hidden = true;
        errorEl.textContent = '';
        input.removeAttribute('aria-invalid');
      }
    }

    function showRequestErrors(fieldErrors, fallbackMessage) {
      clearRequestErrors();
      const source = fieldErrors && typeof fieldErrors === 'object' ? fieldErrors : {};
      const entries = Object.entries(source).filter(([, message]) => typeof message === 'string' && message.trim());
      if (entries.length > 0) {
        for (const [, message] of entries) {
          const li = document.createElement('li');
          li.textContent = message;
          requestErrorList.appendChild(li);
        }
        if (source.name) {
          requestNameError.textContent = source.name;
          requestNameError.hidden = false;
          requestName.setAttribute('aria-invalid', 'true');
        }
        if (source.contact) {
          requestContactError.textContent = source.contact;
          requestContactError.hidden = false;
          requestContact.setAttribute('aria-invalid', 'true');
        }
      } else {
        const li = document.createElement('li');
        li.textContent = fallbackMessage || 'We could not save your request right now. Please try again shortly.';
        requestErrorList.appendChild(li);
      }
      requestSummary.hidden = false;
      requestSummary.focus();
    }

    ideaForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (checkBtn.disabled) return;
      errorSummary.hidden = true;
      ideaError.hidden = true;
      ideaInput.removeAttribute('aria-invalid');

      checkBtn.disabled = true;
      try {
        const response = await fetch('/api/gift-ideas', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idea: ideaInput.value.trim() }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) {
          if (response.status === 429) {
            showIdeaErrors({}, data.error);
          } else {
            showIdeaErrors(data.fieldErrors, data.error);
          }
          return;
        }

        currentIdea = ideaInput.value.trim();
        resultSection.hidden = false;
        reportArea.hidden = false;
        reportBtn.disabled = false;
        reportStatus.hidden = true;
        askBtn.disabled = false;
        requestForm.hidden = true;
        requestStatus.hidden = true;
        clearRequestErrors();

        if (data.allowed) {
          blockedBox.hidden = true;
          passedBox.hidden = false;
          showThreeShape(threeContainer);
        } else {
          passedBox.hidden = true;
          blockedBox.hidden = false;
          blockedText.textContent = data.message || BLOCKED_FALLBACK;
          disposePreview();
          threeContainer.replaceChildren();
        }
      } catch {
        showIdeaErrors({}, 'We could not check your idea right now. Please try again shortly.');
      } finally {
        checkBtn.disabled = false;
      }
    });

    reportBtn.addEventListener('click', async () => {
      if (reportBtn.disabled || !currentIdea) return;
      reportBtn.disabled = true;
      reportStatus.hidden = true;
      try {
        const response = await fetch('/api/gift-reports', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idea: currentIdea }),
        });
        const data = await response.json().catch(() => ({}));
        reportStatus.textContent = response.ok && data.ok
          ? 'Thanks—your report has been saved for our shop.'
          : (data.error || 'We could not save your report right now. Please try again shortly.');
        reportStatus.hidden = false;
        if (!response.ok || !data.ok) reportBtn.disabled = false;
      } catch {
        reportStatus.textContent = 'We could not save your report right now. Please try again shortly.';
        reportStatus.hidden = false;
        reportBtn.disabled = false;
      }
    });

    askBtn.addEventListener('click', () => {
      requestForm.hidden = false;
      askBtn.disabled = true;
      requestName.focus();
    });

    requestForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (requestSubmit.disabled || !currentIdea) return;
      clearRequestErrors();
      requestStatus.hidden = true;

      requestSubmit.disabled = true;
      try {
        const response = await fetch('/api/gift-requests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            idea: currentIdea,
            name: requestName.value.trim(),
            contact: requestContact.value.trim(),
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) {
          showRequestErrors(data.fieldErrors, data.error);
          return;
        }
        requestForm.reset();
        requestForm.hidden = true;
        requestStatus.hidden = false;
      } catch {
        showRequestErrors({}, 'We could not save your request right now. Please try again shortly.');
      } finally {
        requestSubmit.disabled = false;
      }
    });

    for (const input of [requestName, requestContact]) {
      input.addEventListener('input', () => clearRequestErrors());
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
