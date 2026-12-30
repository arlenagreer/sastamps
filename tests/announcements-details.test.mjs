/**
 * GET /announcements/:slug: who may see a details page, and how it is built
 * from the site's real 404.html.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeD1 } from './lib/fake-d1.mjs';
import { handleDetails, renderDetailsPage } from '../worker/src/announcements/details.js';
import worker from '../worker/src/index.js';

const SITE = 'https://www.sastamps.org';
const SHELL = readFileSync(new URL('../404.html', import.meta.url), 'utf8');
const NOW = Date.parse('2027-01-10T18:00:00Z');

const item = (over = {}) => ({
  id: 1, slug: 'spring-bourse', headline: 'Spring bourse', body: 'Short text', details: 'Long **text**',
  show_from: '2027-01-05', show_until: '2027-01-20', status: 'published', was_public: 0, ...over
});

function setup(over, assets) {
  const DB = fakeD1();
  const row = { ...item(over), created_by: 'a@example.com', created_at: 'x', updated_by: 'a@example.com', updated_at: 'x' };
  const names = Object.keys(row);
  DB.db.prepare(`INSERT INTO announcements (${names}) VALUES (${names.map(() => '?')})`).run(...Object.values(row));
  return {
    ANNOUNCEMENTS_ENABLED: 'true',
    DB,
    ASSETS: assets ?? {
      async fetch(request) {
        assert.equal(request.headers.get('if-none-match'), null);
        return new URL(request.url).pathname === '/404.html'
          ? new Response(SHELL, { headers: { etag: '"shell"', 'content-type': 'text/html' } })
          : new Response('platform 404', { status: 404 });
      }
    }
  };
}

const get = (env, slug = 'spring-bourse', init) =>
  handleDetails(new Request(`${SITE}/announcements/${slug}`, init), env, slug, NOW);

// ── renderDetailsPage ───────────────────────────────────────────────────────

test('the page keeps the shell\'s header and footer and replaces the rest', () => {
  const html = renderDetailsPage(SHELL, item(), NOW);
  for (const part of [/<header>[\s\S]*?<\/header>/, /<footer>[\s\S]*?<\/footer>/, /<meta http-equiv="Content-Security-Policy"[^>]*>/]) {
    assert.ok(html.includes(SHELL.match(part)[0]), String(part));
  }
  assert.match(html, /<title>Spring bourse - San Antonio Philatelic Association<\/title>/);
  assert.match(html, /<main id="main-content"[^>]*>[\s\S]*<h1[^>]*>Spring bourse<\/h1>[\s\S]*<p>Long <strong>text<\/strong><\/p>[\s\S]*<\/main>/);
  assert.match(html, /January 5, 2027/);
  assert.match(html, /January 20, 2027/);
  assert.match(html, /<meta name="description" content="Spring bourse - San Antonio Philatelic Association">/);
  assert.doesNotMatch(html, /404|not found|could not be found|<style>/i);
  assert.doesNotMatch(html, /noindex/);
  assert.doesNotMatch(html, /This event has passed/);
});

test('without details the page shows the banner text', () => {
  assert.match(renderDetailsPage(SHELL, item({ details: null }), NOW), /<p>Short text<\/p>/);
});

test('hostile and awkward text is inert, also "$&" (a replacement pattern)', () => {
  const html = renderDetailsPage(SHELL, item({ headline: '</title><script>x</script> "$&" $1', details: '<img src=x> $& $`' }), NOW);
  assert.doesNotMatch(html, /<script>x|<img src=x>/);
  assert.match(html, /<h1[^>]*>&lt;\/title&gt;&lt;script&gt;x&lt;\/script&gt; &quot;\$&amp;&quot; \$1<\/h1>/);
  assert.match(html, /<p>&lt;img src=x&gt; \$&amp; \$`<\/p>/);
});

test('a past one says so and stays out of search engines', () => {
  for (const over of [{ show_until: '2027-01-09' }, { status: 'taken_down', was_public: 1 }]) {
    const html = renderDetailsPage(SHELL, item(over), NOW);
    assert.match(html, /This event has passed\./);
    assert.match(html, /<meta name="robots" content="noindex/);
  }
});

test('a shell without the parts it needs is an error, not a broken page', () => {
  assert.throws(() => renderDetailsPage('<html></html>', item(), NOW));
});

// ── the route ───────────────────────────────────────────────────────────────

test('current, expired and taken-down announcements are 200', async () => {
  for (const over of [{}, { show_until: '2027-01-09' }, { status: 'taken_down', was_public: 1 }]) {
    const res = await get(setup(over));
    assert.equal(res.status, 200, JSON.stringify(over));
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(res.headers.get('etag'), null);
    assert.match(await res.text(), /Spring bourse<\/h1>/);
  }
});

test('anything the public has never seen is the site\'s 404 page', async () => {
  const hidden = [
    { status: 'draft' }, { status: 'draft', show_until: '2027-01-06' }, { show_from: '2027-01-11' },
    { status: 'taken_down', was_public: 0 }
  ];
  for (const over of hidden) {
    const res = await get(setup(over));
    assert.equal(res.status, 404, JSON.stringify(over));
    const html = await res.text();
    assert.equal(html, SHELL);
  }
  assert.equal((await get(setup(), 'unknown')).status, 404);
});

test('a returning visitor\'s conditional request still gets the page', async () => {
  const res = await get(setup(), 'spring-bourse', { headers: { 'if-none-match': '"shell"' } });
  assert.equal(res.status, 200);
});

test('a database fault is a 503 page that says to try again, not a 404', async (t) => {
  t.mock.method(console, 'error', () => {});
  const res = await get({ ...setup(), DB: undefined });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  assert.match(html, /<header>/);
  assert.match(html, /try again/i);
  assert.match(html, /noindex/);
  // Even with the shell gone there is an answer.
  const bare = await get(setup({}, { fetch: async () => { throw new Error('assets down'); } }));
  assert.equal(bare.status, 503);
});

test('index.js: routed only with the switch on, and only for GET and HEAD', async () => {
  const path = `${SITE}/announcements/spring-bourse`;
  const on = setup({ show_from: '2020-01-01', show_until: '2099-01-01' });
  assert.equal((await worker.fetch(new Request(path), on)).status, 200);
  assert.equal((await worker.fetch(new Request(path, { method: 'HEAD' }), on)).status, 200);
  assert.equal((await worker.fetch(new Request(path, { method: 'POST' }), on)).status, 404);
  assert.equal((await worker.fetch(new Request(`${path}/`), on)).status, 404);
  assert.equal((await worker.fetch(new Request(`${SITE}/announcements/`), on)).status, 404);

  const off = { ...on, ANNOUNCEMENTS_ENABLED: 'false', DB: fakeD1() };
  const res = await worker.fetch(new Request(path), off);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), SHELL);
  assert.equal(off.DB.calls.length, 0);
});
