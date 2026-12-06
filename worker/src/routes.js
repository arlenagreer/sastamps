/**
 * Pages-compatible path mapping for requests that reach the Worker.
 * Cloudflare serves any path that matches an asset without running the
 * Worker (html_handling "none"), so this only sees paths with no exact file.
 *
 * Live GitHub Pages (checked 2026-12-05): /meetings -> 200 meetings.html,
 * /meetings/ -> 404, unknown -> 404 with the site's 404.html.
 */
export function assetPathFor(pathname) {
  if (pathname === '/') {return '/index.html';}
  if (pathname.endsWith('/')) {return null;}
  return pathname.split('/').pop().includes('.') ? null : `${pathname}.html`;
}

function assetRequest(request, path, unconditional = false) {
  // Replace only the pathname: new URL('//evil.com/x', base) would change the host.
  const url = new URL(request.url);
  url.pathname = path;
  url.search = '';
  const out = new Request(url, request);
  if (unconditional) {for (const name of CONDITIONAL) {out.headers.delete(name);}}
  return out;
}

const CONDITIONAL = ['if-none-match', 'if-modified-since', 'if-match', 'if-unmodified-since', 'if-range'];

async function notFound(request, env) {
  // Unconditional: a 304 here would leave the 404 response with an empty body.
  const page = await env.ASSETS.fetch(assetRequest(request, '/404.html', true));
  return new Response(page.body, { status: 404, headers: page.headers });
}

export async function serveSite(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {return env.ASSETS.fetch(request);}

  const { pathname } = new URL(request.url);
  const mapped = assetPathFor(pathname);
  const res = await env.ASSETS.fetch(mapped ? assetRequest(request, mapped) : request);
  // Only a 404 means "no such page"; 304 and other statuses pass through.
  return res.status === 404 ? notFound(request, env) : res;
}
