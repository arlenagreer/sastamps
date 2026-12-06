/**
 * Pages-compatible path mapping for requests that reach the Worker.
 * Cloudflare serves any path that matches an asset without running the
 * Worker (html_handling "none"), so this only sees paths with no exact file.
 *
 * Live GitHub Pages (checked 2026-12-05): /meetings -> 200 meetings.html,
 * /meetings/ -> 404, unknown -> 404 with the site's 404.html.
 */
export function assetPathFor(pathname) {
  if (pathname === '/') return '/index.html';
  if (pathname.endsWith('/')) return null;
  return pathname.split('/').pop().includes('.') ? null : `${pathname}.html`;
}

const assetRequest = (request, path) => new Request(new URL(path, request.url), request);

async function notFound(request, env) {
  const page = await env.ASSETS.fetch(assetRequest(request, '/404.html'));
  return new Response(page.body, { status: 404, headers: page.headers });
}

export async function serveSite(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);

  const { pathname } = new URL(request.url);
  const mapped = assetPathFor(pathname);
  const res = await env.ASSETS.fetch(mapped ? assetRequest(request, mapped) : request);
  return res.ok ? res : notFound(request, env);
}
