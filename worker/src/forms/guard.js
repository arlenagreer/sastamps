/**
 * Abuse guards in front of the form handler, cheapest first: origin, rate,
 * then Turnstile. A flood refused by the first two costs no Turnstile call
 * and no D1 insert. Spec: docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md.
 */

export const RATE_LIMIT = 5;
export const RATE_WINDOW_MS = 10 * 60 * 1000;
export const DAILY_EMAIL_CAP = 100;
export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const SITEVERIFY_TIMEOUT_MS = 5000;
const TOKEN_MAX = 2048; // Turnstile tokens are at most 2048 characters

/**
 * Same-origin posts only. Having no CORS headers stops another site READING
 * the reply; this stops it POSTING. The Origin must equal SITE_ORIGIN; with
 * no Origin at all, Sec-Fetch-Site must say same-origin.
 * @param {Request} request
 * @param {{SITE_ORIGIN?: string}} env
 * @returns {boolean}
 */
export function checkOrigin(request, env) {
  if (!env || !env.SITE_ORIGIN) {return false;}
  const origin = request.headers.get('Origin');
  if (origin !== null) {return origin === env.SITE_ORIGIN;}
  return request.headers.get('Sec-Fetch-Site') === 'same-origin';
}

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Salted SHA-256 of an IP, hex. The IP itself is never stored.
 * @param {string} ip
 * @param {string} salt
 * @returns {Promise<string>}
 */
export async function hashIp(ip, salt) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}\n${ip}`)));
}

/**
 * Count this post against the client's fixed 10-minute window in D1 and say
 * whether it is within RATE_LIMIT. (The Workers Rate Limiting binding only
 * counts over 10 or 60 seconds, so it cannot express this.)
 * @param {{DB: any, IP_SALT?: string}} env
 * @param {string} ip
 * @param {number} now - epoch ms
 * @returns {Promise<{ok: boolean, count: number}>}
 */
export async function checkRate(env, ip, now = Date.now()) {
  if (!env.IP_SALT) {throw new Error('IP_SALT is not set');}
  const ipHash = await hashIp(ip || 'unknown', env.IP_SALT);
  const windowStart = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  const count = await env.DB.prepare(
    'INSERT INTO rate_hits (ip_hash, window_start, count) VALUES (?, ?, 1) ' +
    'ON CONFLICT (ip_hash, window_start) DO UPDATE SET count = count + 1 RETURNING count'
  ).bind(ipHash, windowStart).first('count');
  return { ok: count <= RATE_LIMIT, count };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Verify a Turnstile token with siteverify. Fails closed (owner decision 3):
 * a missing, invalid or unverifiable token is a refusal, including a
 * siteverify timeout or outage.
 *
 * Offline dev only: with env.ENVIRONMENT "dev" on a localhost hostname,
 * env.TURNSTILE_TEST "pass" or "fail" replaces the call. Anywhere else the
 * stub is ignored.
 *
 * @param {string} token - the cf-turnstile-response field
 * @param {string} ip - the client IP (sent as remoteip)
 * @param {string} secret - TURNSTILE_SECRET
 * @param {typeof fetch} [fetchImpl]
 * @param {{env?: Object, hostname?: string, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, verdict?: string, reason?: string}>}
 */
export async function verifyTurnstile(token, ip, secret, fetchImpl = fetch, { env = {}, hostname = '', timeoutMs = SITEVERIFY_TIMEOUT_MS } = {}) {
  if (env.ENVIRONMENT === 'dev' && LOCAL_HOSTS.has(hostname) && ['pass', 'fail'].includes(env.TURNSTILE_TEST)) {
    return env.TURNSTILE_TEST === 'pass' ? { ok: true, verdict: 'stub-pass' } : { ok: false, reason: 'stub-fail' };
  }
  if (!secret) {return { ok: false, reason: 'not-configured' };}
  if (typeof token !== 'string' || !token) {return { ok: false, reason: 'missing-token' };}
  if (token.length > TOKEN_MAX) {return { ok: false, reason: 'token-too-long' };}

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) {body.set('remoteip', ip);}
    const res = await fetchImpl(SITEVERIFY_URL, { method: 'POST', body, signal: controller.signal });
    let outcome;
    try {
      outcome = await res.json();
    } catch {
      return { ok: false, reason: `unreadable siteverify reply (HTTP ${res.status})` };
    }
    if (outcome && outcome.success === true) {return { ok: true, verdict: 'pass' };}
    const codes = outcome && Array.isArray(outcome['error-codes']) ? outcome['error-codes'].join(',') : '';
    return { ok: false, reason: `rejected${codes ? `: ${codes}` : ''}` };
  } catch (error) {
    if (controller.signal.aborted || (error && error.name === 'AbortError')) {return { ok: false, reason: 'timeout' };}
    return { ok: false, reason: `siteverify error: ${(error && error.message) || error}` };
  } finally {
    clearTimeout(timer);
  }
}

const CHICAGO = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
});

function chicagoParts(t) {
  return Object.fromEntries(CHICAGO.formatToParts(new Date(t)).map(({ type, value }) => [type, Number(value)]));
}

// Chicago's offset from UTC at instant t, in ms (negative: -6 h or -5 h).
function chicagoOffset(t) {
  const p = chicagoParts(t);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/**
 * Midnight of the current Chicago day, as an ISO UTC string. Correct on DST
 * change days (the offset is re-read at the candidate midnight).
 * @param {number} now - epoch ms
 * @returns {string}
 */
export function chicagoDayStart(now = Date.now()) {
  const p = chicagoParts(now);
  const localMidnight = Date.UTC(p.year, p.month - 1, p.day);
  let guess = localMidnight - chicagoOffset(now);
  guess = localMidnight - chicagoOffset(guess);
  return new Date(guess).toISOString();
}

/**
 * At most DAILY_EMAIL_CAP emails per Chicago day. Counts today's submissions
 * that were (or are being) emailed: every status but 'skipped'.
 * @param {{DB: any}} env
 * @param {number} now - epoch ms
 * @returns {Promise<{ok: boolean, count: number}>}
 */
export async function dailyCap(env, now = Date.now()) {
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM submissions WHERE received_at >= ? AND email_status <> 'skipped'"
  ).bind(chicagoDayStart(now)).first('n');
  return { ok: count < DAILY_EMAIL_CAP, count };
}
