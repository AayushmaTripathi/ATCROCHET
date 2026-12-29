/* ATCROCHET — admin dashboard client. All actions go through authenticated
   JSON API endpoints; the server validates and saves every change. */
(function () {
  'use strict';

  const statusBox = document.getElementById('admin-status');
  let statusTimer = null;

  function showStatus(message, isError) {
    if (!statusBox) return;
    statusBox.textContent = message;
    statusBox.classList.toggle('is-error', Boolean(isError));
    statusBox.hidden = false;
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      statusBox.hidden = true;
    }, 5000);
  }

  function showFormError(form, message) {
    const errorEl = form.querySelector('.admin-error');
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    } else {
      showStatus(message, true);
    }
  }

  function clearFormError(form) {
    const errorEl = form.querySelector('.admin-error');
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
  }

  async function postJson(endpoint, payload) {
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      throw new Error(data.error || 'That change could not be saved.');
    }
    return data;
  }

  function formToPayload(form) {
    const payload = {};
    for (const element of form.elements) {
      if (!element.name || element.disabled) continue;
      if (element.type === 'checkbox') payload[element.name] = element.checked;
      else payload[element.name] = element.value;
    }
    return payload;
  }

  // Inline action forms: order status, availability, review/feedback moderation.
  document.querySelectorAll('.admin-inline-form').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const endpoint = form.dataset.endpoint;
      if (!endpoint) return;
      const submitButton = form.querySelector('button[type="submit"]');
      if (submitButton) submitButton.disabled = true;
      try {
        await postJson(endpoint, formToPayload(form));
        showStatus(form.dataset.success || 'Saved.', false);
        window.location.reload();
      } catch (error) {
        showStatus(error.message, true);
        if (submitButton) submitButton.disabled = false;
      }
    });
  });

  // Add a review (saved as pending).
  const reviewForm = document.getElementById('admin-review-form');
  if (reviewForm) {
    reviewForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearFormError(reviewForm);
      const payload = formToPayload(reviewForm);
      try {
        await postJson('/api/admin/reviews', payload);
        window.location.reload();
      } catch (error) {
        showFormError(reviewForm, error.message);
      }
    });
  }

  // Portfolio image upload with local preview and client-side size check.
  const portfolioForm = document.getElementById('admin-portfolio-form');
  const fileInput = document.getElementById('admin-portfolio-file');
  const previewImage = document.getElementById('admin-portfolio-preview');
  const submitButton = document.getElementById('admin-portfolio-submit');

  if (fileInput && previewImage) {
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        previewImage.hidden = true;
        previewImage.removeAttribute('src');
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        previewImage.src = String(reader.result);
        previewImage.hidden = false;
      });
      reader.readAsDataURL(file);
    });
  }

  if (portfolioForm) {
    portfolioForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearFormError(portfolioForm);
      const file = fileInput && fileInput.files && fileInput.files[0];
      if (!file) {
        showFormError(portfolioForm, 'Choose a PNG, JPEG, GIF, or WebP image.');
        return;
      }
      if (file.size > 2 * 1024 * 1024) {
        showFormError(portfolioForm, 'Images must be 2 MB or smaller.');
        return;
      }

      let imageDataUrl;
      try {
        imageDataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.addEventListener('load', () => resolve(String(reader.result)));
          reader.addEventListener('error', () => reject(new Error('Could not read that image.')));
          reader.readAsDataURL(file);
        });
      } catch (error) {
        showFormError(portfolioForm, error.message);
        return;
      }

      if (submitButton) submitButton.disabled = true;
      try {
        await postJson('/api/admin/portfolio', {
          caption: portfolioForm.elements.caption.value,
          imageDataUrl,
        });
        window.location.reload();
      } catch (error) {
        showFormError(portfolioForm, error.message);
        if (submitButton) submitButton.disabled = false;
      }
    });
  }

  // Sign out.
  const logoutButton = document.getElementById('admin-logout-btn');
  if (logoutButton) {
    logoutButton.addEventListener('click', async () => {
      logoutButton.disabled = true;
      try {
        await postJson('/api/admin/logout');
      } finally {
        window.location.assign('/admin-login');
      }
    });
  }
})();
