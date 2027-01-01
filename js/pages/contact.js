/**
 * Contact Page Bundle
 * Only includes functionality needed for the contact page
 */

import '../utils/footer-year.js';
import { debounce } from '../utils/performance.js';
import { safeQuerySelector } from '../utils/safe-dom.js';
import { addEventListenerWithCleanup } from '../utils/event-cleanup.js';
import { validateEmail, isPlausiblePhone } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';
import { sendToRelay, refusalText, CLUB_EMAIL, FORM_ENDPOINTS } from '../config/form-relay.js';
import { mountTurnstile, CHECK_BUTTON } from '../modules/turnstile.js';
import {
  ERROR_MESSAGES,
  SUCCESS_MESSAGES,
  CSS_CLASSES
} from '../constants/index.js';

const logger = createLogger('ContactPage');

const PHONE_INVALID = 'Please enter a phone number using digits, spaces, dashes or a leading +, for example (210) 555-0123 or +44 20 7946 0958.';

const RELAY_UNCONFIRMED = `We couldn't confirm your message was sent (the connection timed out). It may still arrive, so please wait a few minutes before sending it again, or email us at ${CLUB_EMAIL}.`;

// The Turnstile widget for the contact form (null until the form is set up).
let turnstile = null;

// Contact-specific functionality
function initializeContactPage() {
  // Contact form
  const contactForm = safeQuerySelector('#contact-form');
  if (contactForm) {
    initializeContactForm(contactForm);
  }

  // Contact information
  initializeContactInfo();

  // Back from the handler's no-JavaScript redirect (#sent or #not-sent): the
  // static notice is showing; drop the fragment so a reload or a shared link
  // doesn't repeat it. (The class keeps it shown whether or not the browser
  // re-evaluates :target.)
  const id = window.location.hash.slice(1);
  const notice = (id === 'sent' || id === 'not-sent') ? document.getElementById(id) : null;
  if (notice && window.history.replaceState) {
    notice.classList.add('is-shown');
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    // Dropping the fragment cancels the browser's own scroll to it, so
    // scroll here (html's scroll-padding-top keeps it below the header).
    if (typeof notice.scrollIntoView === 'function') {
      notice.scrollIntoView({ block: 'start' });
    }
  }
}

function initializeContactForm(form) {
  // This script validates; the browser's own checks stay on for visitors
  // without JavaScript (the attribute is not in the HTML for that reason).
  form.noValidate = true;

  // Add real-time validation
  const inputs = form.querySelectorAll('input:not([type="hidden"]):not([name="_honey"]), select, textarea');
  const delayedChecks = [];
  const cancelDelayedChecks = () => delayedChecks.forEach(check => check.cancel());
  inputs.forEach(input => {
    const delayedCheck = debounce(validateField, 500);
    delayedChecks.push(delayedCheck);
    addEventListenerWithCleanup(input, 'blur', validateField);
    addEventListenerWithCleanup(input, input.tagName === 'SELECT' ? 'change' : 'input', delayedCheck);
  });
  // A check still waiting when the form is emptied after a send would call
  // the empty fields errors.
  addEventListenerWithCleanup(form, 'reset', cancelDelayedChecks);
  keepSendButtonStill(form, cancelDelayedChecks);

  // Handle form submission
  addEventListenerWithCleanup(form, 'submit', handleFormSubmission);

  // Turnstile, so the handler accepts the post. If it cannot load, the form
  // still sends and the handler's refusal shows the "email the club" message.
  const slot = form.querySelector('#contact-turnstile');
  if (slot) {
    // While Cloudflare asks the visitor to do the check, a send that is
    // waiting for it says so on its button (the hint shows under the widget).
    turnstile = mountTurnstile(slot, {
      action: 'contact',
      onInteractive: (active) => {
        const button = form.querySelector('#submit-btn');
        if (button && button.disabled) {
          button.textContent = active ? CHECK_BUTTON : 'Sending...';
        }
      }
    });
  }

  // Initialize character counters
  const messageField = form.querySelector('#message');
  if (messageField) {
    initializeCharacterCounter(messageField);
  }
}

// Pressing Send takes focus from the field being edited, and checking that
// field adds or removes its error line, which moves the button: let go, and
// the pointer is no longer on it, so the click is lost. Keep focus where it is
// (and hold any waiting check) until the click has landed. Submitting checks
// every field anyway, and a press let go elsewhere leaves the field focused,
// so it is checked when the visitor leaves it.
function keepSendButtonStill(form, cancelDelayedChecks) {
  const button = form.querySelector('#submit-btn');
  if (!button) {return;}
  // On a touch screen mousedown only comes once the finger lifts, so waiting
  // checks are dropped as soon as it lands.
  addEventListenerWithCleanup(button, 'pointerdown', cancelDelayedChecks);
  addEventListenerWithCleanup(button, 'mousedown', (event) => {
    event.preventDefault();
    cancelDelayedChecks();
  });
  // Then move focus as a press normally would (it also puts a phone's
  // keyboard away). detail is 0 when the click comes from the keyboard.
  addEventListenerWithCleanup(button, 'click', (event) => {
    if (event.detail > 0) {button.focus({ preventScroll: true });}
  });
}

function validateField(event) {
  const field = event.target;
  const value = field.value.trim();
  const fieldName = field.name || field.id;

  // Clear previous validation
  clearFieldValidation(field);

  // Skip validation if field is empty (unless required)
  if (!value && !field.required) {
    clearFormErrorWhenFixed(field.form);
    return true;
  }

  let isValid = true;
  let errorMessage = '';

  // Field-specific validation
  switch (fieldName) {
  case 'name':
  case 'firstName':
  case 'lastName':
    if (value.length < 2) {
      isValid = false;
      errorMessage = 'Name must be at least 2 characters long';
    }
    break;

  case 'email':
    if (!validateEmail(value)) {
      isValid = false;
      errorMessage = 'Please enter a valid email address';
    }
    break;

  case 'phone':
    if (value && !isPlausiblePhone(value)) {
      isValid = false;
      errorMessage = PHONE_INVALID;
    }
    break;

  case 'message':
    if (value.length < 10) {
      isValid = false;
      errorMessage = 'Message must be at least 10 characters long';
    } else if (value.length > 1000) {
      isValid = false;
      errorMessage = 'Message must be less than 1000 characters';
    }
    break;

  case 'subject':
    if (value.length < 5) {
      isValid = false;
      errorMessage = 'Subject must be at least 5 characters long';
    }
    break;
  }

  // Required field validation
  if (field.required && !value) {
    isValid = false;
    errorMessage = 'This field is required';
  }

  // Show validation result
  if (!isValid) {
    showFieldError(field, errorMessage);
  } else {
    showFieldSuccess(field);
  }

  clearFormErrorWhenFixed(field.form);
  return isValid;
}

// The form-level "Please correct the errors above" goes away as soon as no
// field shows an error, instead of lingering until the next submit.
function clearFormErrorWhenFixed(form) {
  if (!form || form.querySelector('.form-control.error')) {return;}
  const stale = form.querySelector('.form-message.validation-summary');
  if (stale) {stale.remove();}
}

function clearFieldValidation(field) {
  field.classList.remove('error', 'success');
  const errorElement = field.parentNode.querySelector('.field-error');
  if (errorElement) {
    errorElement.remove();
  }
}

function showFieldError(field, message) {
  field.classList.add('error');
  field.classList.remove('success');

  const errorElement = document.createElement('div');
  errorElement.className = 'field-error';
  errorElement.textContent = message;
  errorElement.setAttribute('role', 'alert');

  field.parentNode.appendChild(errorElement);
}

function showFieldSuccess(field) {
  field.classList.add('success');
  field.classList.remove('error');
}

function initializeCharacterCounter(textarea) {
  const maxLength = 1000;
  const counter = document.createElement('div');
  counter.className = 'character-counter';

  const updateCounter = () => {
    const remaining = maxLength - textarea.value.length;
    counter.textContent = `${remaining} characters remaining`;
    counter.className = `character-counter ${remaining < 50 ? 'warning' : ''}`;
  };

  textarea.parentNode.appendChild(counter);
  addEventListenerWithCleanup(textarea, 'input', updateCounter);
  updateCounter();
}

async function handleFormSubmission(event) {
  event.preventDefault();

  const form = event.target;
  const submitButton = form.querySelector('button[type="submit"]');
  // The button holds an icon as well as its label: keep the markup, not just
  // the text, so the icon comes back after a send.
  const originalButtonHTML = submitButton.innerHTML;

  // Validate all fields: the required ones, plus the optional phone when
  // filled in, so a number the page calls invalid is never sent anyway.
  const fields = form.querySelectorAll('input[required], select[required], textarea[required]');
  const phoneField = form.querySelector('#phone');
  const toValidate = [...fields];
  if (phoneField && phoneField.value.trim()) {toValidate.push(phoneField);}
  let allValid = true;

  toValidate.forEach(field => {
    if (!validateField({ target: field })) {
      allValid = false;
    }
  });

  // A fresh attempt replaces any earlier no-JavaScript notice (inline style
  // so it also wins over a :target the browser may still be matching).
  for (const notice of [document.getElementById('sent'), document.getElementById('not-sent')]) {
    if (notice) {
      notice.classList.remove('is-shown');
      notice.style.display = 'none';
    }
  }

  if (!allValid) {
    // Take the visitor to the first field to fix (its own error is right
    // under it); the summary stays beside the button.
    const firstInvalid = form.querySelector('.form-control.error');
    showFormMessage(ERROR_MESSAGES.VALIDATION_FAILED, `${CSS_CLASSES.ERROR} validation-summary`, { scroll: !firstInvalid });
    if (firstInvalid) {
      firstInvalid.focus({ preventScroll: true });
      if (typeof firstInvalid.scrollIntoView === 'function') {
        firstInvalid.scrollIntoView({ block: 'center' });
      }
    }
    return;
  }

  // Show loading state
  let sent = false;
  submitButton.disabled = true;
  // If Cloudflare is already asking for the check, say that instead.
  submitButton.textContent = turnstile && turnstile.isInteractive() ? CHECK_BUTTON : 'Sending...';

  try {
    // Collect form data (the visible fields and the _honey spam trap), plus
    // the Turnstile token ('' if Turnstile could not load: the handler then
    // refuses, which shows the "email the club" message below).
    const data = {};
    new FormData(form).forEach((value, key) => { data[key] = value; });
    data['cf-turnstile-response'] = turnstile ? await turnstile.getToken() : '';

    // Send to the site's own handler (js/config/form-relay.js).
    const result = await sendToRelay(data, { endpoint: FORM_ENDPOINTS.contact });
    const { outcome, message, error } = result;

    if (outcome === 'sent') {
      sent = true;
      showFormMessage(SUCCESS_MESSAGES.FORM_SUBMITTED, CSS_CLASSES.SUCCESS);
      form.reset();

      // Clear validation states
      toValidate.forEach(field => clearFieldValidation(field));
    } else {
      // 'unconfirmed' (timed out after sending): it may still arrive.
      // 'failed' (relay said no, offline, refused, unreadable): it did not.
      logger.error('Form submission failed:', outcome, message, error || '');
      // A refusal the visitor can fix (400, 413, 429) shows the handler's
      // own reason with the club address; anything else the usual message.
      showFormMessage(outcome === 'unconfirmed' ? RELAY_UNCONFIRMED
        : refusalText(result, ERROR_MESSAGES.SUBMISSION_FAILED), CSS_CLASSES.ERROR);
    }

  } catch (error) {
    logger.error('Form submission failed:', error);
    showFormMessage(ERROR_MESSAGES.SUBMISSION_FAILED, CSS_CLASSES.ERROR);

  } finally {
    // A token is good once: get a fresh one for the next send (only if this
    // send used one; a check the visitor is still doing is left alone).
    if (turnstile) {turnstile.reset({ quiet: sent });}
    // Restore button state
    submitButton.disabled = false;
    submitButton.innerHTML = originalButtonHTML;
  }
}

function showFormMessage(message, type, { scroll = true } = {}) {
  // Remove existing message
  const existingMessage = document.querySelector('.form-message');
  if (existingMessage) {
    existingMessage.remove();
  }

  // Create new message
  const messageElement = document.createElement('div');
  messageElement.className = `form-message ${type}`;
  messageElement.textContent = message;
  messageElement.setAttribute('role', 'alert');

  // Show it beside the Send button, where the visitor is looking, and bring
  // it into view: at the top of the form it was off-screen on phones, so a
  // send looked like nothing happened. It stays until the next attempt.
  const form = document.querySelector('#contact-form');
  const submitGroup = form.querySelector('#submit-btn')?.closest('.form-group');
  if (submitGroup) {
    submitGroup.insertAdjacentElement('afterend', messageElement);
  } else {
    form.appendChild(messageElement);
  }
  if (scroll && typeof messageElement.scrollIntoView === 'function') {
    messageElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function initializeContactInfo() {
  // Add click-to-copy functionality for contact details
  const contactDetails = document.querySelectorAll('[data-copy]');
  contactDetails.forEach(element => {
    addEventListenerWithCleanup(element, 'click', (e) => {
      const textToCopy = e.target.dataset.copy || e.target.textContent;

      if (navigator.clipboard) {
        navigator.clipboard.writeText(textToCopy).then(() => {
          showCopyFeedback(e.target);
        }).catch(err => {
          logger.error('Failed to copy:', err);
        });
      }
    });
  });
}

function showCopyFeedback(element) {
  const originalText = element.textContent;
  element.textContent = 'Copied!';
  element.style.backgroundColor = '#e8f5e8';

  setTimeout(() => {
    element.textContent = originalText;
    element.style.backgroundColor = '';
  }, 1500);
}

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeContactPage);
} else {
  initializeContactPage();
}
