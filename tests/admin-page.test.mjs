/**
 * The announcements admin page (admin/index.html), its route, and the
 * development sign-in, which must never work on a deployed site.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fakeD1 } from './lib/fake-d1.mjs';
import { devUser } from '../worker/src/auth.js';
import worker from '../worker/src/index.js';

// Wrangler bundles the page as text; do the same for node.
registerHooks({
  load(url, context, next) {
    return url.endsWith('/admin/index.html')
      ? { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(new URL(url), 'utf8'))};` }
      : next(url, context);
  }
});

const root = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(root(path), 'utf8');
const html = read('admin/index.html');

// ── the page ────────────────────────────────────────────────────────────────

test('no inline script or handler, and a policy that allows none', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)];
  assert.deepEqual(scripts.map((m) => [m[1].trim(), m[2]]), [['src="/dist/js/admin.min.js" defer', '']]);
  assert.doesNotMatch(html, /<[^>]+\son[a-z]+=/i);
  assert.match(html, /script-src 'self';/);
  assert.match(html, /connect-src 'self';/);
});

test('its own links and files are absolute and exist, since it lives at /admin/', () => {
  const refs = [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)].map((m) => m[1]).filter((r) => !/^(https?:|mailto:|#)/.test(r));
  assert.ok(refs.length > 15);
  for (const ref of refs) {
    assert.match(ref, /^\//, ref);
    if (/^\/(dist|cdn-cgi)\/|\.min\.css$/.test(ref)) {continue;} // built, or Cloudflare's
    assert.ok(existsSync(root(ref.slice(1))), ref);
  }
  assert.match(read('esbuild.config.js'), /outfile: 'dist\/js\/admin\.min\.js'/);
});

test('every field has a label, a hint and a place for its error', () => {
  for (const id of ['headline', 'body', 'button_label', 'button_url', 'details', 'show_from', 'show_until']) {
    assert.match(html, new RegExp(`<label for="${id}">`), id);
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-describedby="${id}-hint ${id}-error"`), id);
    assert.match(html, new RegExp(`id="${id}-hint"`), id);
    assert.match(html, new RegExp(`id="${id}-error" hidden`), id);
  }
});

test('search engines are told to stay away, and the build does not deploy it as a file', async () => {
  assert.match(html, /<meta name="robots" content="noindex/);
  assert.match(read('robots.txt'), /^Disallow: \/admin\/$/m);
  const { default: site } = await import('../scripts/lib/site.js');
  assert.ok(!site.SITE_DIRS.includes('admin'), 'a file in _site/ is served without the Worker, switch or no switch');
  assert.ok(!site.sitePages(new URL('..', import.meta.url).pathname, site.deployableFiles(new URL('..', import.meta.url).pathname)).some((p) => p.includes('admin')), 'nor listed in the sitemap');
});

// ── the route ───────────────────────────────────────────────────────────────

const SITE = 'https://www.sastamps.org';
const env = (over = {}) => ({
  ANNOUNCEMENTS_ENABLED: 'true',
  ENVIRONMENT: 'production',
  SITE_ORIGIN: SITE,
  DB: fakeD1(),
  ASSETS: { fetch: async (request) => new Response('NOT FOUND', { status: new URL(request.url).pathname === '/404.html' ? 200 : 404 }) },
  ...over
});
const get = (path, e = env(), method = 'GET') => worker.fetch(new Request(SITE + path, { method }), e);

test('switch on: /admin/ is the page, not cached, not indexed, not to be framed', async () => {
  const res = await get('/admin/');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), html);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'none'");
});

test('switch on: /admin goes to /admin/, and nothing else is there', async () => {
  const res = await get('/admin');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `${SITE}/admin/`);
  assert.equal((await get('/admin/index.html')).status, 404);
  assert.equal((await get('/admin/', env(), 'POST')).status, 404);
});

test('switch off: every admin address is the site\'s 404 page', async () => {
  for (const path of ['/admin', '/admin/', '/admin/index.html']) {
    const res = await get(path, env({ ANNOUNCEMENTS_ENABLED: 'false' }));
    assert.equal(res.status, 404, path);
    assert.equal(await res.text(), 'NOT FOUND');
  }
});

// ── the development sign-in ─────────────────────────────────────────────────

const FAKE = { DEV_FAKE_ACCESS_EMAIL: 'dev@example.com' };
const at = (url) => new Request(`${url}/api/admin/announcements`);

test('the development sign-in needs ENVIRONMENT "dev" and a local address, both', () => {
  const dev = { ...FAKE, ENVIRONMENT: 'dev' };
  assert.deepEqual(devUser(at('http://localhost:8787'), dev), { email: 'dev@example.com' });
  assert.deepEqual(devUser(at('http://127.0.0.1:8787'), dev), { email: 'dev@example.com' });
  for (const host of [SITE, 'https://localhost.evil.example', 'http://127.0.0.1.evil.example', 'https://x.workers.dev', 'http://192.168.1.5:8787']) {
    assert.equal(devUser(at(host), dev), null, host);
  }
  for (const ENVIRONMENT of ['production', 'staging', undefined, '', 'DEV', 'development']) {
    assert.equal(devUser(at('http://localhost:8787'), { ...FAKE, ENVIRONMENT }), null, String(ENVIRONMENT));
  }
  for (const email of [undefined, '']) {
    assert.equal(devUser(at('http://localhost:8787'), { ENVIRONMENT: 'dev', DEV_FAKE_ACCESS_EMAIL: email }), null);
  }
});

// The deployed vars themselves, with the flag forced in and the switch on.
const configText = read('wrangler.jsonc');
const deployed = [...configText.matchAll(/"ENVIRONMENT": "([^"]+)"[\s\S]*?"SITE_ORIGIN": "([^"]+)"/g)].map(([, ENVIRONMENT, SITE_ORIGIN]) => ({ ENVIRONMENT, SITE_ORIGIN }));

test('production and staging ignore it, even if it were set, on their own host and on localhost', async () => {
  assert.deepEqual(deployed.map((d) => d.ENVIRONMENT), ['production', 'staging']);
  for (const vars of deployed) {
    for (const host of [vars.SITE_ORIGIN, 'http://localhost:8787']) {
      const e = env({ ...vars, ...FAKE });
      assert.equal((await worker.fetch(at(host), e)).status, 403, `${vars.ENVIRONMENT} ${host}`);
      assert.equal(e.DB.calls.length, 0);
    }
  }
  // The same request does get in under dev, so the 403s above mean something.
  assert.equal((await worker.fetch(at('http://localhost:8787'), env({ ...FAKE, ENVIRONMENT: 'dev' }))).status, 200);
});

test('no deployed configuration sets it, or ENVIRONMENT "dev"', () => {
  for (const file of ['wrangler.jsonc', '.github/workflows/ci.yml', 'package.json']) {
    assert.doesNotMatch(read(file), /DEV_FAKE_ACCESS_EMAIL|"?ENVIRONMENT"?\s*[:=]\s*"?dev/, file);
  }
});
