/* ATCROCHET — feedback form client. Plain JavaScript, no frameworks.
   Submits to POST /api/feedback; server decides the pending status. */
(function () {
  'use strict';

  const FORM_FIELDS = {
    name: { inputId: 'feedback-name', errorId: 'feedback-name-error' },
    message: { inputId: 'feedback-message', errorId: 'feedback-message-error' },
    rating: { inputId: 'rating-options', errorId: 'feedback-rating-error' },
  };

  function init() {
    const form = document.getElementById('feedback-form');
    const ratingOptions = document.getElementById('rating-options');
    if (!form || !ratingOptions) return;

    const errorSummary = document.getElementById('feedback-error-summary');
    const errorList = document.getElementById('feedback-error-list');
    const successEl = document.getElementById('feedback-success');
    const submitBtn = document.getElementById('feedback-submit');
    const messageInput = document.getElementById('feedback-message');
    const messageCount = document.getElementById('feedback-message-count');

    // Build 1-5 radio choices with SVG star doodles; radio input stays keyboard accessible.
    for (let value = 1; value <= 5; value += 1) {
      const label = document.createElement('label');
      label.className = 'rating-choice';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'rating';
      input.value = String(value);
      input.className = 'visually-hidden';
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('class', 'doodle rating-star');
      icon.setAttribute('aria-hidden', 'true');
      icon.setAttribute('focusable', 'false');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#doodle-star');
      icon.appendChild(use);
      const text = document.createElement('span');
      text.className = 'visually-hidden';
      text.textContent = `${value} ${value === 1 ? 'star' : 'stars'}`;
      label.append(input, icon, text);
      ratingOptions.appendChild(label);
    }

    function updateMessageCount() {
      if (messageCount) messageCount.textContent = `${messageInput.value.length} / 1000`;
    }

    messageInput.addEventListener('input', updateMessageCount);
    updateMessageCount();

    function clearFieldError(key) {
      const config = FORM_FIELDS[key];
      if (!config) return;
      const errorEl = document.getElementById(config.errorId);
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = '';
      }
      const target = document.getElementById(config.inputId);
      if (target) target.removeAttribute('aria-invalid');
    }

    function clearAllErrors() {
      Object.keys(FORM_FIELDS).forEach(clearFieldError);
      errorSummary.hidden = true;
      errorList.replaceChildren();
    }

    function showErrors(fieldErrors, fallbackMessage) {
      clearAllErrors();
      const source = fieldErrors && typeof fieldErrors === 'object' ? fieldErrors : {};
      const entries = Object.entries(source).filter(([, message]) => typeof message === 'string' && message.trim());

      for (const [key, message] of entries) {
        const config = FORM_FIELDS[key];
        if (config) {
          const errorEl = document.getElementById(config.errorId);
          if (errorEl) {
            errorEl.textContent = message;
            errorEl.hidden = false;
          }
          const target = document.getElementById(config.inputId);
          if (target) target.setAttribute('aria-invalid', 'true');
        }
        const li = document.createElement('li');
        li.textContent = message;
        errorList.appendChild(li);
      }

      if (entries.length === 0) {
        const li = document.createElement('li');
        li.textContent = fallbackMessage || 'Please check your note and try again.';
        errorList.appendChild(li);
      }
      errorSummary.hidden = false;
      errorSummary.focus();
    }

    for (const [key, config] of Object.entries(FORM_FIELDS)) {
      const target = document.getElementById(config.inputId);
      if (!target) continue;
      target.addEventListener(key === 'rating' ? 'change' : 'input', () => clearFieldError(key));
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submitBtn.disabled) return;

      clearAllErrors();
      successEl.hidden = true;
      const name = document.getElementById('feedback-name').value.trim();
      const ratingEl = form.querySelector('input[name="rating"]:checked');
      const payload = {
        name,
        message: messageInput.value.trim(),
        rating: ratingEl ? Number(ratingEl.value) : null,
      };

      submitBtn.disabled = true;
      try {
        const response = await fetch('/api/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) {
          showErrors(data.fieldErrors, data.error);
          return;
        }
        form.reset();
        updateMessageCount();
        successEl.hidden = false;
        successEl.focus?.();
      } catch {
        showErrors({}, 'We could not send your feedback right now. Please try again shortly.');
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
