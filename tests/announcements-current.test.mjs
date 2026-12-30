/**
 * GET /api/announcements/current, and the homepage script that shows its
 * answer. Whatever goes wrong, the homepage is the static page with no banner.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeD1 } from './lib/fake-d1.mjs';
import { handleCurrent, clearCurrentCache } from '../worker/src/announcements/current.js';
import { showAnnouncements } from '../js/modules/announcements.js';
import worker from '../worker/src/index.js';

const SITE = 'https://www.sastamps.org';
const URL_CURRENT = `${SITE}/api/announcements/current`;
const NOW = Date.parse('2027-01-10T18:00:00Z');
const EMPTY = { html: '', ids: [] };

beforeEach(clearCurrentCache);

function add(db, over = {}) {
  const a = { slug: `s${Math.random()}`, headline: 'Spring bourse', body: 'Come', show_from: '2027-01-01', show_until: '2027-01-31', status: 'published', ...over };
  db.db.prepare('INSERT INTO announcements (slug, headline, body, show_from, show_until, status, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(a.slug, a.headline, a.body, a.show_from, a.show_until, a.status, 'a@example.com', 'x', 'a@example.com', 'x');
}

const envWith = (DB, over = {}) => ({ ANNOUNCEMENTS_ENABLED: 'true', ENVIRONMENT: 'production', DB, ...over });
const current = (env, now = NOW, opts) => handleCurrent(new Request(URL_CURRENT), env, now, opts);

// ── the endpoint ────────────────────────────────────────────────────────────

test('answers the current banners, soonest-ending first, cacheable for a minute', async () => {
  const db = fakeD1();
  add(db, { show_until: '2027-01-31' });
  add(db, { show_until: '2027-01-12' });
  add(db, { show_until: '2027-01-20' });
  add(db, { status: 'draft' });
  const res = await current(envWith(db));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'max-age=60');
  assert.match(res.headers.get('content-type'), /^application\/json/);
  const { html, ids } = await res.json();
  assert.deepEqual(ids, [2, 3]);
  assert.ok(html.indexOf('id="announcement-2"') < html.indexOf('id="announcement-3"'));
  assert.doesNotMatch(html, /announcement-1"/);
});

test('nothing current is an empty answer', async () => {
  assert.deepEqual(await (await current(envWith(fakeD1()))).json(), EMPTY);
});

test('fails open: any fault is a 200 with no banner, never cached', async () => {
  const rejecting = { prepare: () => ({ all: async () => { throw new Error('D1 down'); } }) };
  const hanging = { prepare: () => ({ all: () => new Promise(() => {}) }) };
  const garbage = { prepare: () => ({ all: async () => ({ results: [null] }) }) };
  for (const [name, db] of Object.entries({ rejecting, hanging, garbage, missing: undefined })) {
    clearCurrentCache();
    const res = await current(envWith(db), NOW, { timeoutMs: 10 });
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get('cache-control'), 'no-store', name);
    assert.deepEqual(await res.json(), EMPTY, name);
  }
});

test('the rows are reused for 60 s, but the window is checked every time', async () => {
  const db = fakeD1();
  add(db, { show_until: '2027-01-10' });
  const lastSecond = Date.parse('2027-01-11T05:59:59Z');
  assert.deepEqual((await (await current(envWith(db), lastSecond)).json()).ids, [1]);
  assert.deepEqual((await (await current(envWith(db), lastSecond + 1000)).json()).ids, []);
  assert.equal(db.calls.length, 1);
  await current(envWith(db), lastSecond + 60_000);
  assert.equal(db.calls.length, 2);
});

test('clearCurrentCache, and ENVIRONMENT "dev", read again at once', async () => {
  const db = fakeD1();
  await current(envWith(db));
  clearCurrentCache();
  await current(envWith(db));
  assert.equal(db.calls.length, 2);
  await current(envWith(db, { ENVIRONMENT: 'dev' }));
  await current(envWith(db, { ENVIRONMENT: 'dev' }));
  assert.equal(db.calls.length, 4);
});

test('a read that was under way when the cache was cleared is not kept', async () => {
  let release;
  const slow = { prepare: () => ({ all: () => new Promise((resolve) => { release = () => resolve({ results: [] }); }) }) };
  const pending = current(envWith(slow));
  clearCurrentCache(); // an admin write lands
  release();
  await pending;
  const db = fakeD1();
  add(db);
  assert.deepEqual((await (await current(envWith(db))).json()).ids, [1]);
});

// ── the route ───────────────────────────────────────────────────────────────

function siteEnv(over) {
  const calls = [];
  return {
    calls,
    ASSETS: {
      async fetch(request) {
        const { pathname } = new URL(request.url);
        calls.push(`${request.method} ${pathname}`);
        return pathname === '/404.html' ? new Response('NOT FOUND') : new Response('platform 404', { status: 404 });
      }
    },
    get DB() { throw new Error('the database was touched'); },
    ...over
  };
}

test('switch off or unset: the site\'s 404 page, and the database is not touched', async () => {
  for (const over of [{}, { ANNOUNCEMENTS_ENABLED: 'false' }]) {
    const res = await worker.fetch(new Request(URL_CURRENT), siteEnv(over));
    assert.equal(res.status, 404);
    assert.equal(await res.text(), 'NOT FOUND');
  }
});

test('switch on: the route answers; only GET and HEAD are allowed', async () => {
  const env = siteEnv({ ANNOUNCEMENTS_ENABLED: 'true' });
  const res = await worker.fetch(new Request(URL_CURRENT), env);
  assert.equal(res.status, 200); // DB throws here: still fails open
  assert.deepEqual(await res.json(), EMPTY);
  const post = await worker.fetch(new Request(URL_CURRENT, { method: 'POST' }), env);
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('Allow'), 'GET, HEAD');
});

// ── the homepage ────────────────────────────────────────────────────────────

const slot = (enabled) => ({ dataset: { enabled }, hidden: true, innerHTML: '' });
const docWith = (element) => ({ getElementById: (id) => (id === 'announcements' ? element : null) });

test('homepage: with the page flag off, no request is made', async () => {
  const requests = [];
  for (const element of [slot('false'), slot(undefined), null]) {
    await showAnnouncements(docWith(element), async (url) => { requests.push(url); });
    if (element) {assert.equal(element.hidden, true);}
  }
  assert.deepEqual(requests, []);
});

test('homepage: with the flag on, the banners go into the placeholder', async () => {
  const element = slot('true');
  await showAnnouncements(docWith(element), async (url) => {
    assert.equal(url, '/api/announcements/current');
    return { html: '<section>x</section>', ids: [1] };
  });
  assert.equal(element.innerHTML, '<section>x</section>');
  assert.equal(element.hidden, false);
});

test('homepage: an error or an odd answer changes nothing and logs nothing', async (t) => {
  const logged = ['error', 'warn', 'log'].map((level) => t.mock.method(console, level, () => {}));
  const answers = [async () => { throw new Error('down'); }, async () => EMPTY, async () => null, async () => ({ html: 5 })];
  for (const answer of answers) {
    const element = slot('true');
    await showAnnouncements(docWith(element), answer);
    assert.equal(element.innerHTML, '');
    assert.equal(element.hidden, true);
  }
  for (const mock of logged) {assert.equal(mock.mock.callCount(), 0);}
});

test('index.html: one hidden, empty placeholder directly before the About section', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal(html.match(/id="announcements"/g)?.length, 1);
  assert.match(html, /<div id="announcements" data-enabled="(true|false)" hidden><\/div>\s*<!-- About Us Section -->/);
});
