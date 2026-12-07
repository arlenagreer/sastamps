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
 * The client a post counts against. IPv6 hosts usually hold a whole /64, so
 * one client could rotate through addresses: count per /64 prefix. IPv4 (and
 * IPv4-mapped IPv6) counts per address.
 * @param {string} ip
 * @returns {string}
 */
export function rateKey(ip) {
  const addr = String(ip).trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!addr.includes(':')) {return addr;}
  const mapped = addr.match(/^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) {return mapped[1];}
  const [head, tail] = addr.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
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
  const ipHash = await hashIp(rateKey(ip || 'unknown'), env.IP_SALT);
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
 * @param {{env?: Object, hostname?: string, expectedHostname?: string, timeoutMs?: number}} [options]
 *   expectedHostname: the site's own host. Production and staging share one
 *   widget (one site key), so a token solved on staging must not pass here.
 * @returns {Promise<{ok: boolean, verdict?: string, reason?: string}>}
 */
export async function verifyTurnstile(token, ip, secret, fetchImpl = fetch, { env = {}, hostname = '', expectedHostname = '', timeoutMs = SITEVERIFY_TIMEOUT_MS } = {}) {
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
    if (outcome && outcome.success === true) {
      if (expectedHostname && outcome.hostname !== expectedHostname) {
        return { ok: false, reason: `hostname mismatch: ${String(outcome.hostname).slice(0, 100)}` };
      }
      return { ok: true, verdict: 'pass' };
    }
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
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function chicagoParts(t) {
  return Object.fromEntries(CHICAGO.formatToParts(new Date(t)).map(({ type, value }) => [type, Number(value)]));
}

/**
 * The America/Chicago calendar day of an instant, "YYYY-MM-DD".
 * @param {number} now - epoch ms
 * @returns {string}
 */
export function chicagoDate(now = Date.now()) {
  const p = chicagoParts(now);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Reserve one of today's DAILY_EMAIL_CAP emails (per Chicago day). Atomic:
 * the per-day counter in email_days is incremented first and the decision
 * uses the value the increment RETURNS, so concurrent requests at cap - 1
 * cannot both get through (no check-then-act). A refused call still counts,
 * which only makes the cap stricter.
 * @param {{DB: any}} env
 * @param {number} now - epoch ms
 * @returns {Promise<{ok: boolean, count: number}>}
 */
export async function dailyCap(env, now = Date.now()) {
  const count = await env.DB.prepare(
    'INSERT INTO email_days (day, n) VALUES (?, 1) ' +
    'ON CONFLICT (day) DO UPDATE SET n = n + 1 RETURNING n'
  ).bind(chicagoDate(now)).first('n');
  return { ok: count <= DAILY_EMAIL_CAP, count };
}
