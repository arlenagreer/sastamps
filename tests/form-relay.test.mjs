/**
 * sendToRelay (js/config/form-relay.js): the one routine the contact form and
 * the meeting RSVP use. They post to the site's own Worker endpoints
 * (worker/src/forms/handler.js), never a third-party relay. A send is 'sent'
 * only on the handler's own success, 'unconfirmed' only when it went out and
 * timed out, and 'failed' otherwise.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  sendToRelay, refusalText, encodedSize, FORM_ENDPOINTS, CLUB_EMAIL, MAX_BODY_BYTES, TOO_LARGE_MESSAGE
} from '../js/config/form-relay.js';
import { MAX_BODY } from '../worker/src/forms/handler.js';

const realFetch = globalThis.fetch;
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realNavigator) {
    Object.defineProperty(globalThis, 'navigator', realNavigator);
  }
});

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

test('the endpoints are the site\'s own, same-origin paths', () => {
  assert.deepEqual({ ...FORM_ENDPOINTS }, { contact: '/api/contact', rsvp: '/api/rsvp' });
  assert.ok(Object.isFrozen(FORM_ENDPOINTS));
});

test('posts a no-preflight request (Accept only, form-encoded) to the contact endpoint by default', async () => {
  let seen;
  globalThis.fetch = async (url, opts) => { seen = { url, opts }; return reply(200, '{"success":"true"}'); };
  const r = await sendToRelay({ name: 'A', _honey: '' });
  assert.equal(r.outcome, 'sent');
  assert.equal(seen.url, '/api/contact');
  assert.equal(seen.opts.method, 'POST');
  assert.deepEqual(seen.opts.headers, { Accept: 'application/json' });
  assert.ok(seen.opts.body instanceof URLSearchParams);
  assert.equal(seen.opts.body.toString(), 'name=A&_honey=');
});

test('the RSVP posts to its own endpoint, with the Turnstile token as a field', async () => {
  let seen;
  globalThis.fetch = async (url, opts) => { seen = { url, opts }; return reply(200, '{"success":"true"}'); };
  const r = await sendToRelay({ meeting: 'm1', 'cf-turnstile-response': 'tok' }, { endpoint: FORM_ENDPOINTS.rsvp });
  assert.equal(r.outcome, 'sent');
  assert.equal(seen.url, '/api/rsvp');
  assert.equal(seen.opts.body.get('cf-turnstile-response'), 'tok');
});

test('a handler refusal (e.g. Turnstile failed closed, HTTP 403) is a failure, not a send', async () => {
  globalThis.fetch = async () => reply(403, '{"success":"false","message":"We could not confirm this was sent by a person."}');
  const r = await sendToRelay({});
  assert.equal(r.outcome, 'failed');
  assert.match(r.message, /person/);
});

test('"success":"true" with a non-2xx status is still a failure', async () => {
  globalThis.fetch = async () => reply(502, '{"success":"true"}');
  assert.equal((await sendToRelay({})).outcome, 'failed');
});

test('offline is a definite failure and sends nothing', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return reply(200, '{"success":"true"}'); };
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  const r = await sendToRelay({});
  assert.equal(r.outcome, 'failed');
  assert.equal(r.message, 'offline');
  assert.equal(called, false);
});

test('a TypeError from fetch (refused, blocked, network) is a failure', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal((await sendToRelay({})).outcome, 'failed');
});

test('an unreadable reply is a failure, not unconfirmed', async () => {
  globalThis.fetch = async () => reply(502, '<html>Bad gateway</html>');
  const r = await sendToRelay({});
  assert.equal(r.outcome, 'failed');
  assert.match(r.message, /502/);
});

test('a timeout before the answer is unconfirmed', async () => {
  globalThis.fetch = (_url, opts) => new Promise((_resolve, reject) => {
    opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
  const r = await sendToRelay({}, { timeoutMs: 30 });
  assert.equal(r.outcome, 'unconfirmed');
});

test('the timer also covers a stalled body: it ends as unconfirmed instead of hanging', async () => {
  globalThis.fetch = async (_url, opts) => ({
    ok: true,
    status: 200,
    text: () => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })
  });
  const t0 = Date.now();
  const r = await sendToRelay({}, { timeoutMs: 40 });
  assert.equal(r.outcome, 'unconfirmed');
  assert.ok(Date.now() - t0 < 1000);
});

// ── Review fixes: the handler's own reason, and the size cap ────────────────

test('a failure carries the HTTP status, so the page can tell a fixable refusal from an outage', async () => {
  globalThis.fetch = async () => reply(429, '{"success":"false","message":"Too many submissions. Please try again later."}');
  const r = await sendToRelay({});
  assert.equal(r.outcome, 'failed');
  assert.equal(r.status, 429);
});

test('refusalText: 400, 413 and 429 show the handler\'s reason with the club fallback; others show the page\'s own text', () => {
  const fallback = 'Sorry, it could not be sent.';
  for (const status of [400, 413, 429]) {
    const text = refusalText({ outcome: 'failed', status, message: 'Please check: Name is required.' }, fallback);
    assert.ok(text.startsWith('Please check: Name is required.'), text);
    assert.ok(text.includes(CLUB_EMAIL), text);
  }
  for (const r of [{ outcome: 'failed', status: 403, message: 'We could not confirm this was sent by a person.' },
    { outcome: 'failed', status: 502, message: 'x' }, { outcome: 'failed', message: 'offline' },
    { outcome: 'failed', status: 400, message: '' }]) {
    assert.equal(refusalText(r, fallback), fallback, JSON.stringify(r));
  }
});

test('a body over the handler\'s 16 KB cap is refused before posting, with a friendly reason', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return reply(200, '{"success":"true"}'); };
  // Each "é" encodes to 6 bytes (%C3%A9): 3000 of them are about 18 KB.
  const r = await sendToRelay({ message: 'é'.repeat(3000) });
  assert.equal(called, false);
  assert.equal(r.outcome, 'failed');
  assert.equal(r.status, 413);
  assert.equal(r.message, TOO_LARGE_MESSAGE);
  assert.ok(encodedSize({ message: 'é'.repeat(3000) }) > MAX_BODY_BYTES);
  assert.equal(MAX_BODY_BYTES, MAX_BODY, 'the page and the handler must agree on the cap');
  assert.ok(refusalText(r, 'fallback').includes(CLUB_EMAIL));
});

test('a body just under the cap is posted', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return reply(200, '{"success":"true"}'); };
  assert.equal((await sendToRelay({ message: 'a'.repeat(16000) })).outcome, 'sent');
  assert.equal(called, true);
});
