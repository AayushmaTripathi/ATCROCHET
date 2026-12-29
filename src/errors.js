'use strict';

/** Input validation failure safe to report to the client without internal details. */
class ValidationError extends Error {
  constructor(fieldErrors, message = 'Please check the highlighted fields and try again.') {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
    this.fieldErrors = fieldErrors || {};
  }
}

module.exports = { ValidationError };
