/**
 * worker/src/index.js with a fake env.ASSETS. Mirrors what GitHub Pages
 * answered: /x serves x.html when it exists, /x/ and unknown paths are 404.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

const PAGES = { '/index.html': 'HOME', '/meetings.html': 'MEETINGS', '/404.html': 'NOT FOUND' };

function fakeEnv() {
  const calls = [];
  return {
    calls,
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        calls.push(path);
        return path in PAGES
          ? new Response(PAGES[path], { status: 200, headers: { 'content-type': 'text/html' } })
          : new Response('platform 404', { status: 404 });
      },
    },
  };
}

const get = (env, path) => worker.fetch(new Request(`https://www.sastamps.org${path}`), env);

test('/ is served from /index.html', async () => {
  const res = await get(fakeEnv(), '/');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'HOME');
});

test('/meetings serves /meetings.html', async () => {
  const res = await get(fakeEnv(), '/meetings');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'MEETINGS');
});

test('/meetings/ is the 404 page, as on Pages', async () => {
  const res = await get(fakeEnv(), '/meetings/');
  assert.equal(res.status, 404);
  assert.equal(await res.text(), 'NOT FOUND');
});

test('an unknown path is the 404 page with status 404', async () => {
  const res = await get(fakeEnv(), '/nope');
  assert.equal(res.status, 404);
  assert.equal(await res.text(), 'NOT FOUND');
});

test('a path with an extension passes straight to assets', async () => {
  const env = fakeEnv();
  const res = await get(env, '/meetings.html');
  assert.equal(res.status, 200);
  assert.deepEqual(env.calls, ['/meetings.html']);
});

test('POST is passed through untouched', async () => {
  const env = fakeEnv();
  await worker.fetch(new Request('https://www.sastamps.org/meetings', { method: 'POST' }), env);
  assert.deepEqual(env.calls, ['/meetings']);
});

test('a 304 from assets passes through, not the 404 page', async () => {
  const env = {
    ASSETS: { fetch: async () => new Response(null, { status: 304 }) },
  };
  const req = new Request('https://www.sastamps.org/meetings', { headers: { 'if-none-match': '"abc"' } });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 304);
});

test('the 404 page is fetched without conditional headers', async () => {
  const seen = [];
  const env = {
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        seen.push({ path, inm: request.headers.get('if-none-match'), ims: request.headers.get('if-modified-since') });
        if (path === '/404.html') {
          return request.headers.get('if-none-match')
            ? new Response(null, { status: 304 })
            : new Response('NOT FOUND', { status: 200 });
        }
        return new Response('x', { status: 404 });
      },
    },
  };
  const req = new Request('https://www.sastamps.org/nope', {
    headers: { 'if-none-match': '"abc"', 'if-modified-since': 'Sat, 05 Dec 2026 00:00:00 GMT' },
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), 'NOT FOUND');
  const page = seen.find((c) => c.path === '/404.html');
  assert.equal(page.inm, null);
  assert.equal(page.ims, null);
});

test('a //evil.com/x request stays on the request\'s own host', async () => {
  const hosts = [];
  const env = {
    ASSETS: {
      async fetch(request) {
        hosts.push(new URL(request.url).host);
        return new Response('platform 404', { status: 404 });
      },
    },
  };
  const res = await worker.fetch(new Request('https://www.sastamps.org//evil.com/x'), env);
  assert.equal(res.status, 404);
  assert.ok(hosts.length > 0);
  assert.deepEqual([...new Set(hosts)], ['www.sastamps.org']);
});
