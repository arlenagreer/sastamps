/**
 * GET /api/announcements/current: the homepage's banners as {html, ids}.
 *
 * Fails open. Any fault (D1 down, slow or not bound, a bug in the renderer)
 * answers 200 with no banner, so the homepage stays as it is and the browser
 * logs no failed request.
 */
import { listCurrent } from './store.js';
import { pickCurrent } from './window.js';
import { renderBanner } from './render.js';

const CACHE_MS = 60_000;
// The page is already on screen while this runs, so there is time for a cold
// D1 read, but not for a visitor to have scrolled past.
const TIMEOUT_MS = 2000;

let cache = null;
let generation = 0;

/** Called after every admin write. Other isolates catch up within 60 s. */
export function clearCurrentCache() {
  cache = null;
  generation++;
}

async function publishedRows(env, now, timeoutMs) {
  if (cache && env.ENVIRONMENT !== 'dev' && now - cache.at < CACHE_MS) {return cache.rows;}
  const startedIn = generation;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`D1 took over ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    const rows = await Promise.race([listCurrent(env.DB), timeout]);
    // Not kept if a write landed while it was being read.
    if (startedIn === generation) {cache = { rows, at: now };}
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

const json = (body, cacheControl) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cacheControl }
});

export async function handleCurrent(request, env, now = Date.now(), { timeoutMs = TIMEOUT_MS } = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  try {
    const current = pickCurrent(await publishedRows(env, now, timeoutMs), now);
    return json({ html: current.map(renderBanner).join('\n'), ids: current.map((a) => a.id) }, 'max-age=60');
  } catch (error) {
    console.error('announcements: serving no banner', error);
    return json({ html: '', ids: [] }, 'no-store');
  }
}
