/**
 * Cloudflare Turnstile on the contact form and the meeting RSVP dialog.
 *
 * The form handler (worker/src/forms/handler.js) verifies the token sent as
 * the `cf-turnstile-response` field before it stores or emails anything, and
 * refuses a missing or bad one (owner decision 3: fail closed). So this module
 * never blocks a send: if Turnstile's script cannot load or the widget errors,
 * getToken() answers '' and the page posts anyway; the handler refuses, and the
 * visitor sees the page's existing "not sent, write to the club" message.
 *
 * The script is loaded only by the pages that hold a form, once, with explicit
 * rendering. The widget appears only if Cloudflare needs the visitor to
 * interact (appearance "interaction-only"); normally nobody sees a puzzle.
 * A token is good for one verification, so callers reset() after every send.
 *
 * Spec: docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md.
 */

// Public by design (every browser receives it). It must equal wrangler.jsonc's
// TURNSTILE_SITE_KEY: scripts/check-site-build.js and a unit test check it.
export const TURNSTILE_SITE_KEY = '0x4AAAAAAGjcbfaDc1PBfmi-';

// Cloudflare's documented always-pass test key, used on localhost (where the
// real key's hostname list does not apply). The handler's matching localhost
// stub is TURNSTILE_TEST="pass" with ENVIRONMENT "dev" (worker/src/forms/guard.js).
export const TEST_SITE_KEY = '1x00000000000000000000AA';

export const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const LOAD_TIMEOUT_MS = 15000;
export const TOKEN_WAIT_MS = 10000;

/**
 * @param {string} hostname
 * @returns {string} the site key for a page on this hostname
 */
export function siteKeyFor(hostname) {
  return LOCAL_HOSTS.has(hostname) ? TEST_SITE_KEY : TURNSTILE_SITE_KEY;
}

let loading = null;

/** Forget the shared script load (tests only). */
export function _resetForTests() {
  loading = null;
}

/**
 * Load Turnstile's script once. Resolves to window.turnstile, or null if it
 * failed to load or took longer than LOAD_TIMEOUT_MS. Never rejects.
 * @returns {Promise<Object|null>}
 */
function loadTurnstile() {
  if (loading) {return loading;}
  loading = new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      resolve(null);
      return;
    }
    if (window.turnstile) {
      resolve(window.turnstile);
      return;
    }
    let done = false;
    const finish = (value) => {
      if (done) {return;}
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), LOAD_TIMEOUT_MS);
    try {
      const script = document.createElement('script');
      script.src = SCRIPT_URL;
      script.async = true;
      script.onload = () => finish(window.turnstile || null);
      script.onerror = () => finish(null);
      document.head.appendChild(script);
    } catch {
      finish(null);
    }
  });
  return loading;
}

/**
 * Render a Turnstile widget into `container` (asynchronously) and return a
 * handle for the form that owns it.
 * @param {HTMLElement} container - an empty element inside the form
 * @param {{action?: string}} [options] - action: shown in Turnstile analytics
 * @returns {{getToken: (timeoutMs?: number) => Promise<string>, reset: () => void}}
 */
export function mountTurnstile(container, { action } = {}) {
  let token = '';
  let broken = false; // the script did not load, or the widget errored
  let widgetId = null;
  let api = null;
  const waiters = [];
  const settle = () => {
    for (const wake of waiters.splice(0)) {wake();}
  };

  loadTurnstile().then((turnstile) => {
    if (!turnstile || !container || container.isConnected === false) {
      broken = true;
      settle();
      return;
    }
    api = turnstile;
    try {
      widgetId = turnstile.render(container, {
        sitekey: siteKeyFor(window.location && window.location.hostname),
        action,
        appearance: 'interaction-only',
        // The page sends the token itself, as cf-turnstile-response.
        'response-field': false,
        callback: (value) => {
          token = String(value || '');
          broken = false;
          settle();
        },
        'expired-callback': () => {
          token = '';
        },
        'error-callback': () => {
          token = '';
          broken = true;
          settle();
        }
      });
    } catch {
      broken = true;
      settle();
    }
  });

  return {
    /**
     * The current token, waiting up to timeoutMs for one; '' when there is
     * none (no script, an errored widget, or no token in time).
     */
    getToken(timeoutMs = TOKEN_WAIT_MS) {
      if (token || broken) {return Promise.resolve(token);}
      return new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          resolve(token);
        };
        const timer = setTimeout(() => {
          const i = waiters.indexOf(wake);
          if (i >= 0) {waiters.splice(i, 1);}
          resolve(token);
        }, timeoutMs);
        waiters.push(wake);
      });
    },
    /** Discard the used token and ask Turnstile for a fresh one. */
    reset() {
      token = '';
      if (!api || widgetId === null || widgetId === undefined) {return;}
      try {
        broken = false; // a fresh token, or a fresh error, will follow
        api.reset(widgetId);
      } catch {
        broken = true;
      }
    }
  };
}
