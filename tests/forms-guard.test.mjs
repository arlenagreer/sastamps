/**
 * worker/src/forms/guard.js: the abuse guards in front of the form handler.
 * D1 is real SQLite (tests/lib/fake-d1.mjs); siteverify is a fake fetch.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './lib/fake-d1.mjs';
import {
  checkOrigin,
  checkRate,
  hashIp,
  rateKey,
  verifyTurnstile,
  dailyCap,
  chicagoDate,
  RATE_LIMIT,
  DAILY_EMAIL_CAP,
  SITEVERIFY_URL
} from '../worker/src/forms/guard.js';

const SITE = 'https://www.sastamps.org';
const env = (over = {}) => ({ SITE_ORIGIN: SITE, IP_SALT: 'test-salt', DB: fakeD1(), ...over });
const post = (headers) => new Request(`${SITE}/api/contact`, { method: 'POST', headers });

// ── checkOrigin ─────────────────────────────────────────────────────────────

test('checkOrigin: the site\'s own Origin is accepted', () => {
  assert.equal(checkOrigin(post({ Origin: SITE }), env()), true);
});

test('checkOrigin: a foreign Origin is refused, even with Sec-Fetch-Site same-origin', () => {
  for (const origin of ['https://evil.example', 'http://www.sastamps.org', 'https://sastamps.org', 'null', `${SITE}.evil.example`]) {
    assert.equal(checkOrigin(post({ Origin: origin, 'Sec-Fetch-Site': 'same-origin' }), env()), false, origin);
  }
});

test('checkOrigin: with no Origin, only Sec-Fetch-Site same-origin passes', () => {
  assert.equal(checkOrigin(post({ 'Sec-Fetch-Site': 'same-origin' }), env()), true);
  for (const site of ['cross-site', 'same-site', 'none']) {
    assert.equal(checkOrigin(post({ 'Sec-Fetch-Site': site }), env()), false, site);
  }
  assert.equal(checkOrigin(post({}), env()), false, 'neither header');
});

test('checkOrigin: no SITE_ORIGIN configured refuses everything', () => {
  assert.equal(checkOrigin(post({ Origin: SITE }), env({ SITE_ORIGIN: '' })), false);
});

// ── checkRate ───────────────────────────────────────────────────────────────

test('hashIp: salted SHA-256 hex, never the IP itself', async () => {
  const h = await hashIp('203.0.113.7', 'salt-a');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, await hashIp('203.0.113.7', 'salt-b'));
  assert.equal(h, await hashIp('203.0.113.7', 'salt-a'));
});

test('checkRate: the 6th post in a 10-minute window is refused', async () => {
  const e = env();
  const now = Date.UTC(2026, 11, 6, 18, 1, 0);
  assert.equal(RATE_LIMIT, 5);
  for (let i = 1; i <= 5; i++) {
    assert.equal((await checkRate(e, '203.0.113.7', now + i * 1000)).ok, true, `post ${i}`);
  }
  assert.equal((await checkRate(e, '203.0.113.7', now + 6000)).ok, false, 'post 6');
  // another client is unaffected
  assert.equal((await checkRate(e, '198.51.100.1', now + 7000)).ok, true);
  // the next window starts fresh
  assert.equal((await checkRate(e, '203.0.113.7', now + 10 * 60 * 1000)).ok, true);
});

test('checkRate: stores a salted hash, never the IP', async () => {
  const e = env();
  await checkRate(e, '203.0.113.7', Date.now());
  const rows = e.DB.rows('rate_hits');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ip_hash, await hashIp('203.0.113.7', 'test-salt'));
  assert.ok(!JSON.stringify(rows).includes('203.0.113.7'));
});

test('checkRate: without IP_SALT it throws rather than store an unsalted hash', async () => {
  await assert.rejects(checkRate(env({ IP_SALT: '' }), '203.0.113.7', Date.now()), /IP_SALT/);
});

test('rateKey: IPv6 counts per /64; IPv4 and IPv4-mapped per address', () => {
  assert.equal(rateKey('203.0.113.7'), '203.0.113.7');
  assert.equal(rateKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(rateKey('2001:db8:1:2::1'), '2001:db8:1:2::/64');
  assert.equal(rateKey('2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(rateKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(rateKey('::1'), '0:0:0:0::/64');
  assert.notEqual(rateKey('2001:db8:1:3::1'), rateKey('2001:db8:1:2::1'));
});

test('checkRate: two IPv6 addresses in one /64 share a bucket', async () => {
  const e = env();
  const now = Date.UTC(2026, 11, 6, 18, 1, 0);
  for (let i = 0; i < 5; i++) {
    assert.equal((await checkRate(e, i % 2 ? '2001:db8:1:2::1' : '2001:db8:1:2:ffff::9', now)).ok, true);
  }
  assert.equal((await checkRate(e, '2001:db8:1:2:abcd::1', now)).ok, false, 'same /64');
  assert.equal((await checkRate(e, '2001:db8:1:3::1', now)).ok, true, 'next /64');
});

// ── verifyTurnstile ─────────────────────────────────────────────────────────

function fakeSiteverify(reply) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: new URLSearchParams(await new Response(init.body).text()) });
    return typeof reply === 'function' ? reply(init) : new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

test('verifyTurnstile: a missing token fails without calling siteverify', async () => {
  const sv = fakeSiteverify({ success: true });
  const r = await verifyTurnstile('', '203.0.113.7', 'secret', sv.fetchImpl);
  assert.equal(r.ok, false);
  assert.equal(sv.calls.length, 0);
});

test('verifyTurnstile: an invalid token fails', async () => {
  const sv = fakeSiteverify({ success: false, 'error-codes': ['invalid-input-response'] });
  const r = await verifyTurnstile('bad-token', '203.0.113.7', 'secret', sv.fetchImpl);
  assert.equal(r.ok, false);
  assert.match(r.reason, /invalid-input-response/);
});

test('verifyTurnstile: a valid token passes; secret, token and IP are posted to siteverify', async () => {
  const sv = fakeSiteverify({ success: true });
  const r = await verifyTurnstile('good-token', '203.0.113.7', 'secret', sv.fetchImpl);
  assert.equal(r.ok, true);
  assert.equal(sv.calls.length, 1);
  assert.equal(sv.calls[0].url, SITEVERIFY_URL);
  assert.equal(SITEVERIFY_URL, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(sv.calls[0].body.get('secret'), 'secret');
  assert.equal(sv.calls[0].body.get('response'), 'good-token');
  assert.equal(sv.calls[0].body.get('remoteip'), '203.0.113.7');
});

test('verifyTurnstile: a token for another hostname is refused when one is expected', async () => {
  const staging = fakeSiteverify({ success: true, hostname: 'sastamps-site-staging.san-antonio-philatelic-association.workers.dev' });
  const r = await verifyTurnstile('t', 'ip', 'secret', staging.fetchImpl, { expectedHostname: 'www.sastamps.org' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /hostname/);
  const prod = fakeSiteverify({ success: true, hostname: 'www.sastamps.org' });
  assert.equal((await verifyTurnstile('t', 'ip', 'secret', prod.fetchImpl, { expectedHostname: 'www.sastamps.org' })).ok, true);
  const none = fakeSiteverify({ success: true });
  assert.equal((await verifyTurnstile('t', 'ip', 'secret', none.fetchImpl, { expectedHostname: 'www.sastamps.org' })).ok, false, 'no hostname in the reply');
});

test('verifyTurnstile: a siteverify timeout fails closed (owner decision 3)', async () => {
  const hang = (init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const sv = fakeSiteverify(hang);
  const r = await verifyTurnstile('good-token', '203.0.113.7', 'secret', sv.fetchImpl, { timeoutMs: 20 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'timeout');
});

test('verifyTurnstile: a network error or an unreadable reply fails closed', async () => {
  const boom = await verifyTurnstile('t', 'ip', 'secret', async () => { throw new TypeError('network'); });
  assert.equal(boom.ok, false);
  const junk = await verifyTurnstile('t', 'ip', 'secret', async () => new Response('<html>', { status: 502 }));
  assert.equal(junk.ok, false);
});

test('verifyTurnstile: no secret configured fails closed without a call', async () => {
  const sv = fakeSiteverify({ success: true });
  assert.equal((await verifyTurnstile('t', 'ip', '', sv.fetchImpl)).ok, false);
  assert.equal(sv.calls.length, 0);
});

test('verifyTurnstile: the dev stub works only in dev on localhost', async () => {
  const sv = fakeSiteverify({ success: false });
  const dev = { ENVIRONMENT: 'dev', TURNSTILE_TEST: 'pass' };
  const pass = await verifyTurnstile('', 'ip', '', sv.fetchImpl, { env: dev, hostname: 'localhost' });
  assert.equal(pass.ok, true);
  assert.equal(pass.verdict, 'stub-pass');
  const fail = await verifyTurnstile('t', 'ip', '', sv.fetchImpl, { env: { ...dev, TURNSTILE_TEST: 'fail' }, hostname: '127.0.0.1' });
  assert.equal(fail.ok, false);
  assert.equal(sv.calls.length, 0);
});

test('verifyTurnstile: the dev stub is ignored in production and staging, and off localhost', async () => {
  for (const [ENVIRONMENT, hostname] of [['production', 'localhost'], ['staging', 'localhost'], ['dev', 'www.sastamps.org'], [undefined, 'localhost']]) {
    const sv = fakeSiteverify({ success: false });
    const r = await verifyTurnstile('', 'ip', 'secret', sv.fetchImpl, { env: { ENVIRONMENT, TURNSTILE_TEST: 'pass' }, hostname });
    assert.equal(r.ok, false, `${ENVIRONMENT} ${hostname}`);
  }
});

// ── dailyCap ────────────────────────────────────────────────────────────────

test('chicagoDate: the Chicago calendar day, across both offsets and DST change days', () => {
  assert.equal(chicagoDate(Date.UTC(2026, 11, 6, 18, 0)), '2026-12-06'); // CST
  assert.equal(chicagoDate(Date.UTC(2026, 11, 7, 5, 30)), '2026-12-06'); // 23:30 CST
  assert.equal(chicagoDate(Date.UTC(2026, 11, 7, 6, 0)), '2026-12-07'); // 00:00 CST
  assert.equal(chicagoDate(Date.UTC(2027, 6, 5, 4, 59)), '2027-07-04'); // 23:59 CDT
  assert.equal(chicagoDate(Date.UTC(2027, 6, 5, 5, 0)), '2027-07-05'); // 00:00 CDT
  assert.equal(chicagoDate(Date.UTC(2027, 2, 14, 20, 0)), '2027-03-14'); // DST starts
  assert.equal(chicagoDate(Date.UTC(2026, 10, 1, 20, 0)), '2026-11-01'); // DST ends
});

test('dailyCap: 100 emails per Chicago day, counted atomically in email_days', async () => {
  assert.equal(DAILY_EMAIL_CAP, 100);
  const e = env();
  const now = Date.UTC(2026, 11, 6, 18, 0);
  for (let i = 1; i <= 100; i++) {
    assert.deepEqual(await dailyCap(e, now), { ok: true, count: i }, `email ${i}`);
  }
  assert.deepEqual(await dailyCap(e, now), { ok: false, count: 101 });
  assert.deepEqual(e.DB.rows('email_days'), [{ day: '2026-12-06', n: 101 }]);
  // the next Chicago day starts at zero (06:00 UTC in December)
  assert.deepEqual(await dailyCap(e, Date.UTC(2026, 11, 7, 6, 0)), { ok: true, count: 1 });
});

test('dailyCap: two concurrent calls at cap - 1 let exactly one through', async () => {
  const e = env();
  const now = Date.UTC(2026, 11, 6, 18, 0);
  e.DB.db.prepare('INSERT INTO email_days (day, n) VALUES (?, ?)').run('2026-12-06', DAILY_EMAIL_CAP - 1);
  const results = await Promise.all([dailyCap(e, now), dailyCap(e, now)]);
  assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
  // the decision comes from the increment's RETURNING value, never a prior SELECT
  const sql = e.DB.calls.filter((q) => /email_days/.test(q));
  assert.equal(sql.length, 2);
  for (const q of sql) {assert.match(q, /^INSERT INTO email_days[\s\S]*ON CONFLICT[\s\S]*RETURNING n$/);}
  assert.ok(!e.DB.calls.some((q) => /^SELECT/i.test(q)), 'no check-then-act SELECT');
});
