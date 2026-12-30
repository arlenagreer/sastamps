/**
 * Cloudflare Access tokens for node:test: a throwaway RSA key pair, a signer
 * and the matching JWKS. Not a test file itself.
 */
export const TEAM = 'example.cloudflareaccess.com';
export const AUD = 'aud-tag';
export const ACCESS_ENV = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD: AUD,
  ADMIN_EMAILS: 'editor@example.com, Owner@Example.com'
};

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

export const b64url = (data) => Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)).toString('base64url');

export async function makeKey(kid) {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid, use: 'sig' };
  return { kid, privateKey, jwk };
}

export function claims(over = {}, now = Date.now()) {
  const s = Math.floor(now / 1000);
  return { iss: `https://${TEAM}`, aud: [AUD], email: 'editor@example.com', iat: s, nbf: s, exp: s + 3600, ...over };
}

export async function sign(key, payload, header = {}) {
  const input = `${b64url(JSON.stringify({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header }))}.${b64url(JSON.stringify(payload))}`;
  return `${input}.${b64url(await crypto.subtle.sign(RS256.name, key.privateKey, new TextEncoder().encode(input)))}`;
}
