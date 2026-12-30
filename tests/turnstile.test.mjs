/**
 * js/modules/turnstile.js: the Cloudflare Turnstile widget on the contact form
 * and the RSVP dialog. It must fail closed without ever blocking a send: if the
 * script cannot load, getToken() answers '' at once (the handler then refuses
 * and the page shows its "not sent, write to the club" message), and after
 * each send reset() asks for a fresh token, because a token is good once.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TURNSTILE_SITE_KEY,
  TEST_SITE_KEY,
  SCRIPT_URL,
  TOKEN_WAIT_MS,
  INTERACTIVE_WAIT_MS,
  siteKeyFor,
  mountTurnstile,
  _resetForTests
} from '../js/modules/turnstile.js';

const saved = { window: globalThis.window, document: globalThis.document };
afterEach(() => {
  globalThis.window = saved.window;
  globalThis.document = saved.document;
  _resetForTests();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// A fake document whose <script> loads (or fails) on demand.
function fakeDocument({ onAppend } = {}) {
  const scripts = [];
  return {
    scripts,
    createElement: () => ({}),
    head: {
      appendChild(el) {
        scripts.push(el);
        if (onAppend) {onAppend(el);}
      }
    }
  };
}

// A fake window.turnstile that records calls and hands out numbered tokens.
function fakeTurnstile() {
  const t = { renders: [], resets: 0, issued: 0 };
  t.render = (container, opts) => {
    t.renders.push({ container, opts });
    t.opts = opts;
    setTimeout(() => opts.callback(`token-${++t.issued}`), 0);
    return 'w1';
  };
  t.reset = (id) => {
    assert.equal(id, 'w1');
    t.resets++;
    setTimeout(() => t.opts.callback(`token-${++t.issued}`), 0);
  };
  return t;
}

const container = () => ({ isConnected: true });

test('the page key is the Worker\'s public site key; localhost uses Cloudflare\'s always-pass test key', () => {
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.equal(TURNSTILE_SITE_KEY, wrangler.match(/"TURNSTILE_SITE_KEY":\s*"([^"]+)"/)[1]);
  assert.equal(TEST_SITE_KEY, '1x00000000000000000000AA');
  assert.equal(siteKeyFor('www.sastamps.org'), TURNSTILE_SITE_KEY);
  assert.equal(siteKeyFor('localhost'), TEST_SITE_KEY);
  assert.equal(siteKeyFor('127.0.0.1'), TEST_SITE_KEY);
});

test('the script is Turnstile\'s, explicitly rendered', () => {
  assert.equal(SCRIPT_URL, 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
});

test('a script that fails to load: getToken answers "" at once (fail closed, never blocks the send)', async () => {
  globalThis.window = { location: { hostname: 'www.sastamps.org' } };
  globalThis.document = fakeDocument({ onAppend: (el) => setTimeout(() => el.onerror(new Error('blocked')), 0) });
  const widget = mountTurnstile(container(), { action: 'contact' });
  const t0 = Date.now();
  assert.equal(await widget.getToken(5000), '');
  assert.ok(Date.now() - t0 < 1000, 'getToken waited for a script that had already failed');
  widget.reset(); // harmless with no widget
});

test('a rendered widget hands its token to getToken, and reset gets a fresh one for the next send', async () => {
  const ts = fakeTurnstile();
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: ts };
  globalThis.document = fakeDocument();
  const box = container();
  const widget = mountTurnstile(box, { action: 'rsvp' });
  assert.equal(await widget.getToken(1000), 'token-1');
  assert.equal(ts.renders.length, 1);
  assert.equal(ts.renders[0].container, box);
  assert.equal(ts.opts.sitekey, TURNSTILE_SITE_KEY);
  assert.equal(ts.opts.action, 'rsvp');
  assert.equal(ts.opts['response-field'], false);
  widget.reset();
  assert.equal(ts.resets, 1);
  assert.equal(await widget.getToken(1000), 'token-2');
});

test('the script is loaded once, however many widgets mount', async () => {
  const doc = fakeDocument({
    onAppend: (el) => setTimeout(() => {
      globalThis.window.turnstile = fakeTurnstile();
      el.onload();
    }, 0)
  });
  globalThis.window = { location: { hostname: 'localhost' } };
  globalThis.document = doc;
  const a = mountTurnstile(container(), { action: 'contact' });
  const b = mountTurnstile(container(), { action: 'rsvp' });
  await Promise.all([a.getToken(1000), b.getToken(1000)]);
  assert.equal(doc.scripts.length, 1);
  assert.equal(doc.scripts[0].src, SCRIPT_URL);
  assert.equal(globalThis.window.turnstile.opts.sitekey, TEST_SITE_KEY);
});

test('an expired token is not used; an errored widget answers "" instead of hanging', async () => {
  const ts = fakeTurnstile();
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: ts };
  globalThis.document = fakeDocument();
  const widget = mountTurnstile(container(), { action: 'contact' });
  assert.equal(await widget.getToken(1000), 'token-1');
  ts.opts['expired-callback']();
  ts.opts['error-callback']('300030');
  await tick();
  const t0 = Date.now();
  assert.equal(await widget.getToken(5000), '');
  assert.ok(Date.now() - t0 < 1000);
});

test('no token within the wait: getToken gives up with "" (the handler then refuses)', async () => {
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: { render: () => 'w1', reset() {} } };
  globalThis.document = fakeDocument();
  const widget = mountTurnstile(container(), { action: 'contact' });
  assert.equal(await widget.getToken(30), '');
});

// ── Review fixes: an interactive check, and reset only after a token was used ──

// A widget that first needs the visitor (before-interactive), then issues a
// token after `delayMs` (after-interactive), or never if delayMs is null.
function interactiveTurnstile(delayMs) {
  const t = { resets: 0 };
  t.render = (_container, opts) => {
    t.opts = opts;
    setTimeout(() => {
      opts['before-interactive-callback']();
      if (delayMs !== null) {
        setTimeout(() => {
          opts['after-interactive-callback']();
          opts.callback('token-after-check');
        }, delayMs);
      }
    }, 0);
    return 'w1';
  };
  t.reset = () => { t.resets++; };
  return t;
}

test('while the visitor is doing an interactive check, getToken waits past its normal limit for it', async () => {
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: interactiveTurnstile(120) };
  globalThis.document = fakeDocument();
  const seen = [];
  const widget = mountTurnstile(container(), { action: 'contact', onInteractive: (active) => seen.push(active) });
  // A 30 ms normal wait would give up; the interactive wait (1 s here) does not.
  assert.equal(await widget.getToken(30, 1000), 'token-after-check');
  assert.deepEqual(seen, [true, false]);
});

test('an interactive check that is never finished ends with "" at the interactive limit', async () => {
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: interactiveTurnstile(null) };
  globalThis.document = fakeDocument();
  const widget = mountTurnstile(container(), { action: 'rsvp' });
  await tick();
  const t0 = Date.now();
  assert.equal(await widget.getToken(20, 150), '');
  assert.ok(Date.now() - t0 >= 140, `gave up after ${Date.now() - t0} ms, before the interactive limit`);
});

test('the interactive limit is about two minutes; the normal wait stays short', () => {
  assert.ok(INTERACTIVE_WAIT_MS >= 90000 && INTERACTIVE_WAIT_MS <= 180000, String(INTERACTIVE_WAIT_MS));
  assert.ok(TOKEN_WAIT_MS <= 15000);
});

test('reset only after a token was handed to a send: an unused token (or none) is kept', async () => {
  const ts = fakeTurnstile();
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: ts };
  globalThis.document = fakeDocument();
  const widget = mountTurnstile(container(), { action: 'contact' });
  await tick();
  await tick();
  widget.reset(); // nothing was sent with the token
  assert.equal(ts.resets, 0);
  assert.equal(await widget.getToken(1000), 'token-1');
  widget.reset();
  assert.equal(ts.resets, 1);
  widget.reset(); // the fresh token has not been used yet
  assert.equal(ts.resets, 1);
});

test('an interactive check in progress is not reset by a send that gave up waiting', async () => {
  const ts = interactiveTurnstile(null);
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: ts };
  globalThis.document = fakeDocument();
  const widget = mountTurnstile(container(), { action: 'contact' });
  assert.equal(await widget.getToken(10, 30), '');
  widget.reset();
  assert.equal(ts.resets, 0);
});

test('isInteractive reports a check in progress, so a send started during it can say so at once', async () => {
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: interactiveTurnstile(60) };
  globalThis.document = fakeDocument();
  const widget = mountTurnstile(container(), { action: 'contact' });
  assert.equal(widget.isInteractive(), false);
  await tick();
  await tick();
  assert.equal(widget.isInteractive(), true);
  assert.equal(await widget.getToken(10, 1000), 'token-after-check');
  assert.equal(widget.isInteractive(), false);
});

test('after a send that went through, a new check shows no hint until the next send starts', async () => {
  for (const [quiet, hiddenAfterReset] of [[true, true], [false, false]]) {
    _resetForTests();
    const ts = fakeTurnstile();
    ts.reset = () => ts.opts['before-interactive-callback']();
    let hint = null;
    globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: ts };
    globalThis.document = { ...fakeDocument(), createElement: () => ({ setAttribute() {} }) };
    const widget = mountTurnstile({ isConnected: true, insertAdjacentElement: (_where, el) => { hint = el; } }, { action: 'rsvp' });
    assert.equal(await widget.getToken(1000), 'token-1');
    widget.reset({ quiet });
    assert.equal(widget.isInteractive(), true);
    assert.equal(hint.hidden, hiddenAfterReset, `quiet: ${quiet}`);
    const next = widget.getToken(1000);
    assert.equal(hint.hidden, false, 'the next send asks for the check');
    ts.opts.callback('token-2');
    assert.equal(await next, 'token-2');
    assert.equal(hint.hidden, true);
  }
});

test('a check that began while the send was in flight is hidden once the send has gone through', async () => {
  const ts = fakeTurnstile();
  ts.reset = () => {};
  let hint = null;
  globalThis.window = { location: { hostname: 'www.sastamps.org' }, turnstile: ts };
  globalThis.document = { ...fakeDocument(), createElement: () => ({ setAttribute() {} }) };
  const widget = mountTurnstile({ isConnected: true, insertAdjacentElement: (_where, el) => { hint = el; } }, { action: 'rsvp' });
  await widget.getToken(1000);
  ts.opts['before-interactive-callback']();
  assert.equal(hint.hidden, false);
  widget.reset({ quiet: true });
  assert.equal(hint.hidden, true);
});
