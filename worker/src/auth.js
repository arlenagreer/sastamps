/**
 * The Worker's own check of who is calling the admin API. Cloudflare Access
 * already stands in front of it; this holds if Access is ever misconfigured or
 * bypassed. Only a verified token counts, never a header's word alone.
 */
const JWKS_MS = 10 * 60 * 1000;
const REFETCH_MS = 30 * 1000;
const SKEW_S = 60;
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

let jwksCache = null;

export function clearJwksCache() {
  jwksCache = null;
}

async function defaultFetchJwks(teamDomain) {
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) {throw new Error(`Access keys: HTTP ${res.status}`);}
  return res.json();
}

function decode(part) {
  const binary = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}
const decodeJson = (part) => JSON.parse(new TextDecoder().decode(decode(part)));

// The signing key for `kid`. A kid the cached set lacks means Cloudflare may
// have rotated its keys: ask again, but not more than every 30 s, or made-up
// tokens could cause a request each.
async function findKey(kid, teamDomain, fetchJwks) {
  const now = Date.now();
  const fresh = jwksCache && jwksCache.teamDomain === teamDomain && now - jwksCache.at < JWKS_MS;
  const pick = () => jwksCache.keys.find((k) => k.kid === kid && k.kty === 'RSA');
  if (fresh && (pick() || now - jwksCache.at < REFETCH_MS)) {return pick();}
  const { keys } = await fetchJwks(teamDomain);
  jwksCache = { teamDomain, keys, at: now };
  return pick();
}

function claimsHold(claims, env) {
  const now = Date.now() / 1000;
  return claims.iss === `https://${env.ACCESS_TEAM_DOMAIN}` &&
    [].concat(claims.aud).includes(env.ACCESS_AUD) &&
    Number.isFinite(claims.exp) && claims.exp > now - SKEW_S &&
    Number.isFinite(claims.nbf) && claims.nbf <= now + SKEW_S;
}

/**
 * @param {Request} request
 * @param {{ACCESS_TEAM_DOMAIN?: string, ACCESS_AUD?: string, ADMIN_EMAILS?: string}} env
 * @param {(teamDomain: string) => Promise<{keys: Object[]}>} [fetchJwks]
 * @returns {Promise<{email: string}|null>} null unless everything checks out
 */
export async function verifyAccess(request, env, fetchJwks = defaultFetchJwks) {
  try {
    const token = request.headers.get('Cf-Access-Jwt-Assertion');
    const allowed = (env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !allowed.length) {return null;}

    const parts = token.split('.');
    if (parts.length !== 3) {return null;}
    const header = decodeJson(parts[0]);
    const claims = decodeJson(parts[1]);
    // The cheap checks first, so a junk token never causes a key fetch.
    if (header.alg !== 'RS256' || !claimsHold(claims, env)) {return null;}
    const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
    if (!allowed.includes(email)) {return null;}

    const jwk = await findKey(header.kid, env.ACCESS_TEAM_DOMAIN, fetchJwks);
    if (!jwk) {return null;}
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, RS256, false, ['verify']);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    return await crypto.subtle.verify(RS256.name, key, decode(parts[2]), signed) ? { email } : null;
  } catch (error) {
    console.error('admin: token refused', error.message);
    return null;
  }
}

/**
 * The stand-in sign-in for `wrangler dev`, where there is no Access. Both the
 * ENVIRONMENT and the address must say this is a developer's own machine; the
 * deployed configurations fail the first, and any real host fails the second.
 * @returns {{email: string}|null}
 */
export function devUser(request, env) {
  const local = ['localhost', '127.0.0.1'].includes(new URL(request.url).hostname);
  return env.ENVIRONMENT === 'dev' && local && env.DEV_FAKE_ACCESS_EMAIL ? { email: env.DEV_FAKE_ACCESS_EMAIL } : null;
}
