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
// While Cloudflare asks the visitor to interact, wait this long for them.
export const INTERACTIVE_WAIT_MS = 120000;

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

export const CHECK_HINT = 'Please complete the check above to send.';
// What a send button says while its send waits for that check.
export const CHECK_BUTTON = 'Complete the check above';

/**
 * Render a Turnstile widget into `container` (asynchronously) and return a
 * handle for the form that owns it.
 *
 * When Cloudflare wants the visitor to interact (before-interactive-callback),
 * a hint appears under the widget, onInteractive(true) lets the page say so on
 * its button, and getToken waits up to INTERACTIVE_WAIT_MS instead of
 * TOKEN_WAIT_MS. reset() acts only after getToken has handed a token to a
 * send, so a check the visitor is still doing, or a token nobody used, is
 * never thrown away. After a send that went through, reset({ quiet: true })
 * also keeps the hint hidden until the next getToken: a visitor who has just
 * been thanked has nothing left to complete.
 *
 * @param {HTMLElement} container - an empty element inside the form
 * @param {{action?: string, onInteractive?: (active: boolean) => void}} [options]
 *   action: shown in Turnstile analytics
 * @returns {{getToken: (timeoutMs?: number, interactiveMs?: number) => Promise<string>, isInteractive: () => boolean, reset: (options?: {quiet?: boolean}) => void}}
 */
export function mountTurnstile(container, { action, onInteractive } = {}) {
  let token = '';
  let broken = false; // the script did not load, or the widget errored
  let interactive = false; // the visitor is being asked to do the check
  let handedOut = false; // getToken gave the current token to a send
  let quiet = false; // the last send went through and no other has started
  let widgetId = null;
  let api = null;
  let hint = null;
  const waiters = [];
  const settle = () => {
    for (const wake of waiters.splice(0)) {wake();}
  };
  const showHint = () => {
    if (hint) {hint.hidden = !interactive || quiet;}
  };
  const setInteractive = (active) => {
    if (interactive === active) {return;}
    interactive = active;
    showHint();
    if (typeof onInteractive === 'function') {
      try {
        onInteractive(active);
      } catch { /* the page's display only */ }
    }
  };

  loadTurnstile().then((turnstile) => {
    if (!turnstile || !container || container.isConnected === false) {
      broken = true;
      settle();
      return;
    }
    api = turnstile;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof container.insertAdjacentElement === 'function') {
      hint = document.createElement('p');
      hint.className = 'turnstile-hint';
      hint.setAttribute('role', 'status');
      hint.textContent = CHECK_HINT;
      hint.hidden = true;
      container.insertAdjacentElement('afterend', hint);
    }
    try {
      widgetId = turnstile.render(container, {
        sitekey: siteKeyFor(window.location && window.location.hostname),
        action,
        appearance: 'interaction-only',
        // The page sends the token itself, as cf-turnstile-response.
        'response-field': false,
        callback: (value) => {
          token = String(value || '');
          handedOut = false;
          broken = false;
          setInteractive(false);
          settle();
        },
        'expired-callback': () => {
          token = '';
        },
        'error-callback': () => {
          token = '';
          broken = true;
          setInteractive(false);
          settle();
        },
        'before-interactive-callback': () => setInteractive(true),
        'after-interactive-callback': () => setInteractive(false)
      });
    } catch {
      broken = true;
      settle();
    }
  });

  return {
    /**
     * The current token, waiting for one: up to timeoutMs normally, up to
     * interactiveMs (from the call) while the visitor is doing a check.
     * '' when there is none (no script, an errored widget, or no token in
     * time). A non-empty answer counts as handed to a send.
     */
    getToken(timeoutMs = TOKEN_WAIT_MS, interactiveMs = INTERACTIVE_WAIT_MS) {
      quiet = false;
      showHint();
      const give = () => {
        if (token) {handedOut = true;}
        return token;
      };
      if (token || broken) {return Promise.resolve(give());}
      const started = Date.now();
      return new Promise((resolve) => {
        let timer = null;
        const wake = () => {
          clearTimeout(timer);
          resolve(give());
        };
        const expire = () => {
          const left = started + interactiveMs - Date.now();
          if (interactive && left > 0) {
            timer = setTimeout(expire, Math.min(left, 250));
            return;
          }
          const i = waiters.indexOf(wake);
          if (i >= 0) {waiters.splice(i, 1);}
          resolve(give());
        };
        timer = setTimeout(expire, timeoutMs);
        waiters.push(wake);
      });
    },
    /** Whether Cloudflare is waiting for the visitor to do the check. */
    isInteractive() {
      return interactive;
    },
    /**
     * After a send used the token: discard it and ask for a fresh one.
     * quiet: the send went through, so do not prompt for the next check yet.
     */
    reset({ quiet: sent = false } = {}) {
      if (!handedOut) {return;}
      quiet = sent;
      showHint();
      handedOut = false;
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
