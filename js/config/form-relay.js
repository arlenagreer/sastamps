/**
 * Where the site's forms go, and the one routine that sends to it (used by the
 * contact form and the meeting RSVP): the site's own Worker endpoints
 * (worker/src/forms/handler.js), same-origin. No recipient is named here or in
 * any page: the Worker holds it as a secret. scripts/check-site-build.js
 * fails the build check if either page posts anywhere else.
 */
export const FORM_ENDPOINTS = Object.freeze({ contact: '/api/contact', rsvp: '/api/rsvp' });

// Where visitors are told to write when a send fails.
export const CLUB_EMAIL = 'loz33@hotmail.com';

// Milliseconds to wait for the relay (answer and body) before giving up.
export const RELAY_TIMEOUT_MS = 30000;

// The handler refuses a body over 16 KB (worker/src/forms/handler.js
// MAX_BODY; a unit test keeps the two equal). The page checks first, so a
// visitor gets a reason instead of a bare failure.
export const MAX_BODY_BYTES = 16 * 1024;
export const TOO_LARGE_MESSAGE = 'Your message is too long to send. Please shorten it.';

// Refusals the visitor can act on: the handler's own reason is worth showing.
const FIXABLE = new Set([400, 413, 429]);

/**
 * Bytes of the form-encoded body sendToRelay would post.
 * @param {Object<string,string>} data
 * @returns {number}
 */
export function encodedSize(data) {
  return new TextEncoder().encode(new URLSearchParams(data).toString()).length;
}

/**
 * The text to show for a failed send. A 400 (a field the handler rejected),
 * 413 (too large) or 429 (too many) gets the handler's own reason, plus the
 * club address to fall back on; anything else gets the page's own message.
 * Callers show it with textContent, never as HTML.
 * @param {{outcome: string, status?: number, message?: string}} result
 * @param {string} fallback - the page's usual "not sent, email the club" text
 * @returns {string}
 */
export function refusalText(result, fallback) {
  const reason = result && FIXABLE.has(result.status) ? String(result.message || '').trim() : '';
  return reason ? `${reason} If it still won't send, please email ${CLUB_EMAIL}.` : fallback;
}

/**
 * Send form fields to the site's form handler.
 *
 * The request is form-encoded with only an Accept header, the body the
 * handler accepts (it refuses JSON). It is also a CORS "simple" request, so
 * nothing ever waits on an OPTIONS preflight (one to the old third-party
 * relay timed out live, 2026-10-02, and the message was lost).
 *
 * Outcomes:
 * - 'sent': the handler stored the fields, emailed them, and said success
 *   "true" with a 2xx status.
 * - 'failed': a definite no. The handler said "false" (a refused Turnstile
 *   token, the rate limit, a stored-but-unsent message...), the browser is
 *   offline, the request was refused before or while it went out (a
 *   TypeError: network error, blocked by an extension or policy), or the
 *   reply was unreadable.
 * - 'unconfirmed': the request went out and we timed out waiting (for the
 *   answer or its body). It may have been delivered.
 *
 * The timer covers reading the body too, so a stalled reply cannot leave a
 * form stuck in "Sending...".
 *
 * @param {Object<string,string>} data - fields to send
 * @param {{endpoint?: string, timeoutMs?: number}} [options] - endpoint: one of FORM_ENDPOINTS
 * A body over MAX_BODY_BYTES is not posted: it fails at once with status
 * 413 and TOO_LARGE_MESSAGE. A handler failure carries the HTTP status.
 *
 * @returns {Promise<{outcome: 'sent'|'failed'|'unconfirmed', message: string, status?: number, error?: Error}>}
 */
export async function sendToRelay(data, { endpoint = FORM_ENDPOINTS.contact, timeoutMs = RELAY_TIMEOUT_MS } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { outcome: 'failed', message: 'offline' };
  }
  if (encodedSize(data) > MAX_BODY_BYTES) {
    return { outcome: 'failed', status: 413, message: TOO_LARGE_MESSAGE };
  }
  // Manual timer, not AbortSignal.timeout (missing before Safari 16).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      body: new URLSearchParams(data)
    });
    const text = await response.text(); // still under the timer
    let result;
    try {
      result = JSON.parse(text);
    } catch (error) {
      return { outcome: 'failed', status: response.status, message: `unreadable reply (HTTP ${response.status})`, error };
    }
    if (response.ok && result && String(result.success) === 'true') {
      return { outcome: 'sent', message: String(result.message || '') };
    }
    return { outcome: 'failed', status: response.status, message: String((result && result.message) || `HTTP ${response.status}`) };
  } catch (error) {
    if (error && error.name === 'AbortError') {
      return { outcome: 'unconfirmed', message: 'timed out', error };
    }
    return { outcome: 'failed', message: (error && error.message) || 'send failed', error };
  } finally {
    clearTimeout(timer);
  }
}
