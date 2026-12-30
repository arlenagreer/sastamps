/**
 * worker/src/auth.js: the Worker's own check of the Cloudflare Access token.
 * Anything not provably a listed person's current token is null.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyAccess, clearJwksCache } from '../worker/src/auth.js';
import { ACCESS_ENV, TEAM, b64url, claims, makeKey, sign } from './lib/access-token.mjs';

let key;
let other;
before(async () => {
  key = await makeKey('k1');
  other = await makeKey('k2');
});
beforeEach(clearJwksCache);

const request = (token) => new Request('https://www.sastamps.org/api/admin/announcements', {
  headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {}
});

// A JWKS endpoint whose answers are given in turn; the last one repeats.
function jwks(...answers) {
  const fetchJwks = async (domain) => {
    assert.equal(domain, TEAM);
    const keys = answers[Math.min(fetchJwks.calls++, answers.length - 1)];
    return { keys };
  };
  fetchJwks.calls = 0;
  return fetchJwks;
}

const verify = (token, { env = ACCESS_ENV, fetchJwks = jwks([key.jwk]) } = {}) => verifyAccess(request(token), env, fetchJwks);

test('a valid token of a listed person gives their email', async () => {
  assert.deepEqual(await verify(await sign(key, claims())), { email: 'editor@example.com' });
  // Case and the spaces in the list do not matter.
  assert.deepEqual(await verify(await sign(key, claims({ email: 'OWNER@example.com' }))), { email: 'owner@example.com' });
  // aud may be a plain string.
  assert.ok(await verify(await sign(key, claims({ aud: ACCESS_ENV.ACCESS_AUD }))));
});

test('60 s of clock skew is allowed, no more', async () => {
  const s = Math.floor(Date.now() / 1000);
  assert.ok(await verify(await sign(key, claims({ exp: s - 30 }))));
  assert.ok(await verify(await sign(key, claims({ nbf: s + 30 }))));
  assert.equal(await verify(await sign(key, claims({ exp: s - 90 }))), null);
  assert.equal(await verify(await sign(key, claims({ nbf: s + 90 }))), null);
});

test('missing or malformed tokens are refused', async () => {
  for (const token of [undefined, 'x', 'a.b', 'a.b.c', '..', `${b64url('null')}.${b64url('null')}.x`]) {
    assert.equal(await verify(token), null, String(token));
  }
});

test('a bad signature is refused', async () => {
  const good = await sign(key, claims());
  const [h, , s] = good.split('.');
  assert.equal(await verify(`${h}.${b64url(JSON.stringify(claims({ email: 'owner@example.com' })))}.${s}`), null);
  // Signed by another key that claims this kid.
  assert.equal(await verify(await sign(other, claims(), { kid: 'k1' })), null);
});

test('wrong or missing claims are refused', async () => {
  const bad = {
    iss: { iss: 'https://evil.cloudflareaccess.com' }, 'no iss': { iss: undefined },
    aud: { aud: ['other'] }, 'no aud': { aud: undefined }, 'aud substring': { aud: `x${ACCESS_ENV.ACCESS_AUD}x` },
    'no exp': { exp: undefined }, 'text exp': { exp: '9999999999' }, 'no nbf': { nbf: undefined },
    'no email': { email: undefined }, 'email list': { email: ['editor@example.com'] }
  };
  for (const [name, over] of Object.entries(bad)) {
    assert.equal(await verify(await sign(key, claims(over))), null, name);
  }
});

test('only RS256: alg none and an HS256 token signed with the public key are refused', async () => {
  const body = b64url(JSON.stringify(claims()));
  const none = b64url(JSON.stringify({ alg: 'none', kid: 'k1' }));
  assert.equal(await verify(`${none}.${body}.`), null);
  const hs = `${b64url(JSON.stringify({ alg: 'HS256', kid: 'k1' }))}.${body}`;
  const mac = createHmac('sha256', JSON.stringify(key.jwk)).update(hs).digest('base64url');
  assert.equal(await verify(`${hs}.${mac}`), null);
  assert.equal(await verify(await sign(key, claims(), { alg: 'RS512' })), null);
});

test('an email not on the list, or only part of a listed one, is refused', async () => {
  for (const email of ['stranger@example.com', 'editor@example.co', 'ditor@example.com', 'editor@example.com, owner@example.com', '']) {
    assert.equal(await verify(await sign(key, claims({ email }))), null, email);
  }
});

test('missing configuration refuses everyone and fetches nothing', async () => {
  const token = await sign(key, claims());
  const empty = await sign(key, claims({ email: '' }));
  for (const name of Object.keys(ACCESS_ENV)) {
    for (const value of [undefined, '', ' , ']) {
      const fetchJwks = jwks([key.jwk]);
      const env = { ...ACCESS_ENV, [name]: value };
      assert.equal(await verify(token, { env, fetchJwks }), null, `${name}=${value}`);
      assert.equal(await verify(empty, { env, fetchJwks }), null, `${name}=${value}`);
      if (!value) {assert.equal(fetchJwks.calls, 0);}
    }
  }
});

test('the keys are cached', async () => {
  const fetchJwks = jwks([key.jwk]);
  const token = await sign(key, claims());
  await verify(token, { fetchJwks });
  assert.ok(await verify(token, { fetchJwks }));
  assert.equal(fetchJwks.calls, 1);
});

test('an unknown kid refetches the keys, so a rotation does not lock anyone out, but at most every 30 s', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const rotated = jwks([key.jwk], [key.jwk, other.jwk]);
  await verify(await sign(key, claims()), { fetchJwks: rotated });
  assert.equal(await verify(await sign(other, claims()), { fetchJwks: rotated }), null);
  assert.equal(rotated.calls, 1, 'just asked');
  t.mock.timers.tick(31_000);
  assert.deepEqual(await verify(await sign(other, claims()), { fetchJwks: rotated }), { email: 'editor@example.com' });
  assert.equal(rotated.calls, 2);

  clearJwksCache();
  const unchanged = jwks([key.jwk]);
  await verify(await sign(key, claims()), { fetchJwks: unchanged });
  t.mock.timers.tick(31_000);
  for (let i = 0; i < 3; i++) {assert.equal(await verify(await sign(other, claims()), { fetchJwks: unchanged }), null);}
  assert.equal(unchanged.calls, 2);
});

test('a failing key endpoint refuses, and is asked again next time', async () => {
  const token = await sign(key, claims());
  assert.equal(await verify(token, { fetchJwks: async () => { throw new Error('down'); } }), null);
  assert.ok(await verify(token));
});
