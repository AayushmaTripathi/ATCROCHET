/* ATCROCHET — admin sign-in client. Submits the password to the server over
   JSON; the server sets the signed HttpOnly session cookie. */
(function () {
  'use strict';

  const form = document.getElementById('admin-login-form');
  const errorBox = document.getElementById('admin-login-error');
  const submitButton = document.getElementById('admin-login-submit');
  if (!form) return;

  function showError(message) {
    if (!errorBox) return;
    errorBox.textContent = message;
    errorBox.hidden = false;
    errorBox.focus();
  }

  function clearError() {
    if (!errorBox) return;
    errorBox.textContent = '';
    errorBox.hidden = true;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();

    const passwordField = form.elements.password;
    const password = passwordField && typeof passwordField.value === 'string' ? passwordField.value : '';
    if (!password.trim()) {
      showError('Enter the admin password.');
      return;
    }

    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = 'Signing in…';
    }

    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        showError(data.error || 'Could not sign in. Please try again.');
        return;
      }
      window.location.assign('/admin');
    } catch {
      showError('Could not reach the server. Please try again.');
    } finally {
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = 'Sign in';
      }
    }
  });
})();
