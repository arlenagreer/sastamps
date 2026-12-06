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
