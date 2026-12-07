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
 * @returns {Promise<{outcome: 'sent'|'failed'|'unconfirmed', message: string, error?: Error}>}
 */
export async function sendToRelay(data, { endpoint = FORM_ENDPOINTS.contact, timeoutMs = RELAY_TIMEOUT_MS } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { outcome: 'failed', message: 'offline' };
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
      return { outcome: 'failed', message: `unreadable reply (HTTP ${response.status})`, error };
    }
    if (response.ok && result && String(result.success) === 'true') {
      return { outcome: 'sent', message: String(result.message || '') };
    }
    return { outcome: 'failed', message: String((result && result.message) || `HTTP ${response.status}`) };
  } catch (error) {
    if (error && error.name === 'AbortError') {
      return { outcome: 'unconfirmed', message: 'timed out', error };
    }
    return { outcome: 'failed', message: (error && error.message) || 'send failed', error };
  } finally {
    clearTimeout(timer);
  }
}
