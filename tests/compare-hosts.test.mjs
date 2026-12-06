/**
 * scripts/compare-hosts.js with a fake fetchImpl: no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compareHosts, defaultPaths } = require('../scripts/compare-hosts.js');

function host(routes) {
  const seen = [];
  const fetchImpl = async (url, options) => {
    const { pathname } = new URL(url);
    seen.push({ url, options });
    const r = routes[pathname] || { status: 404, body: 'nope' };
    const headers = { 'content-type': 'text/html', ...(r.headers || {}) };
    return new Response(r.body ?? '', { status: r.status ?? 200, headers });
  };
  return { fetchImpl, seen };
}

// One fake fetch serving two hosts, keyed by hostname.
function twoHosts(a, b) {
  return async (url, options) => {
    const { hostname } = new URL(url);
    return (hostname === 'a.test' ? a : b).fetchImpl(url, options);
  };
}

test('identical responses are same:true', async () => {
  const routes = { '/x': { body: 'hello' } };
  const out = await compareHosts('https://a.test', 'https://b.test', ['/x'],
    twoHosts(host(routes), host(routes)));
  assert.equal(out.length, 1);
  assert.equal(out[0].path, '/x');
  assert.equal(out[0].same, true);
  assert.equal(out[0].a.status, 200);
  assert.match(out[0].a.sha256, /^[0-9a-f]{64}$/);
});

test('status, content type, Location and body differences flag only that path', async () => {
  const base = {
    '/ok': { body: 'same' },
    '/status': { body: 's' },
    '/type': { body: 't' },
    '/loc': { status: 301, headers: { location: '/one' } },
    '/body': { body: 'one' }
  };
  const other = {
    '/ok': { body: 'same' },
    '/status': { body: 's', status: 500 },
    '/type': { body: 't', headers: { 'content-type': 'text/plain' } },
    '/loc': { status: 301, headers: { location: '/two' } },
    '/body': { body: 'two' }
  };
  const out = await compareHosts('https://a.test', 'https://b.test', Object.keys(base),
    twoHosts(host(base), host(other)));
  const byPath = Object.fromEntries(out.map((r) => [r.path, r.same]));
  assert.deepEqual(byPath, { '/ok': true, '/status': false, '/type': false, '/loc': false, '/body': false });
});

test('cache-control is reported but does not affect same', async () => {
  const a = { '/x': { body: 'b', headers: { 'cache-control': 'max-age=600' } } };
  const b = { '/x': { body: 'b', headers: { 'cache-control': 'public, max-age=0' } } };
  const [r] = await compareHosts('https://a.test', 'https://b.test', ['/x'],
    twoHosts(host(a), host(b)));
  assert.equal(r.same, true);
  assert.equal(r.a.cacheControl, 'max-age=600');
  assert.equal(r.b.cacheControl, 'public, max-age=0');
});

test('uses GET with redirect:manual, so a 307 to /meetings differs from a 200', async () => {
  const a = host({ '/meetings.html': { status: 307, headers: { location: '/meetings' } } });
  const b = host({ '/meetings.html': { body: 'page' } });
  const [r] = await compareHosts('https://a.test', 'https://b.test', ['/meetings.html'],
    twoHosts(a, b));
  assert.equal(a.seen[0].options.redirect, 'manual');
  assert.equal(a.seen[0].options.method, 'GET');
  assert.equal(r.a.status, 307);
  assert.equal(r.a.location, '/meetings');
  assert.equal(r.b.status, 200);
  assert.equal(r.same, false);
});

test('defaultPaths covers sitemap, calendars, PDFs, route forms and a 404', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-hosts-'));
  try {
    fs.writeFileSync(path.join(dir, 'sitemap.xml'),
      '<urlset><url><loc>https://www.sastamps.org/</loc></url>' +
      '<url><loc>https://www.sastamps.org/about.html</loc></url></urlset>');
    fs.mkdirSync(path.join(dir, 'calendar'));
    fs.writeFileSync(path.join(dir, 'calendar', 'sapa-meetings.ics'), 'x');
    fs.mkdirSync(path.join(dir, 'data', 'calendar'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'calendar', '2026-Q1.ics'), 'x');
    fs.mkdirSync(path.join(dir, 'public', 'newsletter_archive'), { recursive: true });
    for (const n of ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']) {
      fs.writeFileSync(path.join(dir, 'public', 'newsletter_archive', n), 'x');
    }
    fs.mkdirSync(path.join(dir, 'css'));
    fs.writeFileSync(path.join(dir, 'css', 'styles.min.css'), 'x');
    fs.mkdirSync(path.join(dir, 'dist', 'js'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'dist', 'js', 'core.js'), 'x');
    const paths = defaultPaths(dir);
    for (const p of ['/robots.txt', '/sitemap.xml', '/sw.js', '/css/styles.min.css', '/dist/js/core.js']) {
      assert.ok(paths.includes(p), `missing ${p}`);
    }
    for (const p of ['/', '/about.html', '/calendar/sapa-meetings.ics', '/data/calendar/2026-Q1.ics',
      '/public/newsletter_archive/a.pdf', '/meetings', '/meetings/', '/does-not-exist']) {
      assert.ok(paths.includes(p), `missing ${p}`);
    }
    assert.equal(paths.filter((p) => p.endsWith('.pdf')).length, 3);
    assert.equal(new Set(paths).size, paths.length, 'no duplicates');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an absolute Location on the host\'s own origin compares equal to the other host\'s', async () => {
  const a = host({ '/x': { status: 301, headers: { location: 'https://a.test/y?q=1' } } });
  const b = host({ '/x': { status: 301, headers: { location: 'https://b.test/y?q=1' } } });
  const [r] = await compareHosts('https://a.test', 'https://b.test', ['/x'], twoHosts(a, b));
  assert.equal(r.a.location, '/y?q=1');
  assert.equal(r.same, true);
});

test('a Location pointing to a different external host still differs', async () => {
  const a = host({ '/x': { status: 301, headers: { location: 'https://a.test/y' } } });
  const b = host({ '/x': { status: 301, headers: { location: 'https://other.test/y' } } });
  const [r] = await compareHosts('https://a.test', 'https://b.test', ['/x'], twoHosts(a, b));
  assert.equal(r.same, false);
});
