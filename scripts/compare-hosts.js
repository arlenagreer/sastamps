#!/usr/bin/env node
/**
 * compare-hosts: fetch the same paths from two hosts and report any that differ.
 *
 *   npm run compare:hosts -- https://www.sastamps.org https://<worker>.workers.dev
 *
 * Redirects are NOT followed: a 301/307 and its Location are compared as
 * answered, since a changed redirect is exactly the difference this tool exists
 * to catch. Compared: status, content type, Location, SHA-256 of the body.
 * Not compared: content-length (compression differs by host) and cache-control
 * (reported only; Pages sends max-age=600).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PAGES_FOR_ROUTE_FORMS = ['meetings', 'about', 'newsletter'];
const PDF_COUNT = 3;

// A redirect to the host's own origin is the same redirect on either host.
function stripOrigin(location, origin) {
  const own = new URL(origin).origin;
  return location.startsWith(`${own}/`) || location === own ? location.slice(own.length) || '/' : location;
}

async function snapshot(origin, urlPath, fetchImpl) {
  const url = new URL(urlPath, origin).href;
  const response = await fetchImpl(url, { method: 'GET', redirect: 'manual' });
  const body = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    type: response.headers.get('content-type') || '',
    location: stripOrigin(response.headers.get('location') || '', origin),
    sha256: crypto.createHash('sha256').update(body).digest('hex'),
    cacheControl: response.headers.get('cache-control') || ''
  };
}

const sameResponse = (a, b) =>
  a.status === b.status && a.type === b.type && a.location === b.location && a.sha256 === b.sha256;

async function compareHosts(a, b, paths, fetchImpl = fetch) {
  const results = [];
  for (const p of paths) {
    const [ra, rb] = await Promise.all([snapshot(a, p, fetchImpl), snapshot(b, p, fetchImpl)]);
    results.push({ path: p, a: ra, b: rb, same: sameResponse(ra, rb) });
  }
  return results;
}

function listFiles(dir, ext) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort();
  } catch (_error) {
    return [];
  }
}

function defaultPaths(siteDir = '_site') {
  const paths = [];
  const sitemap = path.join(siteDir, 'sitemap.xml');
  if (fs.existsSync(sitemap)) {
    const xml = fs.readFileSync(sitemap, 'utf8');
    for (const [, loc] of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
      const u = new URL(loc);
      paths.push(u.pathname + u.search);
    }
  }
  for (const f of listFiles(path.join(siteDir, 'data', 'calendar'), '.ics')) {
    paths.push(`/data/calendar/${f}`);
  }
  paths.push('/calendar/sapa-meetings.ics', '/robots.txt', '/sitemap.xml', '/sw.js');
  for (const [dir, ext] of [['css', '.css'], ['dist/js', '.js']]) {
    const first = listFiles(path.join(siteDir, dir), ext)[0];
    if (first) {paths.push(`/${dir}/${first}`);}
  }
  for (const f of listFiles(path.join(siteDir, 'public', 'newsletter_archive'), '.pdf').slice(0, PDF_COUNT)) {
    paths.push(`/public/newsletter_archive/${f}`);
  }
  for (const page of PAGES_FOR_ROUTE_FORMS) {
    paths.push(`/${page}`, `/${page}/`);
  }
  paths.push('/does-not-exist');
  return [...new Set(paths)];
}

async function main(argv) {
  const [a, b, siteDir] = argv;
  if (!a || !b) {
    console.error('usage: compare-hosts <hostA> <hostB> [siteDir=_site]');
    return 2;
  }
  const results = await compareHosts(a, b, defaultPaths(siteDir || '_site'));
  for (const r of results) {
    const detail = r.same
      ? `${r.a.status}`
      : `${r.a.status} ${r.a.type} ${r.a.location} ${r.a.sha256.slice(0, 8)} vs ` +
        `${r.b.status} ${r.b.type} ${r.b.location} ${r.b.sha256.slice(0, 8)}`;
    console.log(`${r.same ? 'SAME' : 'DIFF'}  ${r.path}  ${detail}  [cache: ${r.a.cacheControl || '-'} | ${r.b.cacheControl || '-'}]`);
  }
  const different = results.filter((r) => !r.same).length;
  console.log(`${results.length} paths, ${results.length - different} same, ${different} different`);
  return different ? 1 : 0;
}

module.exports = { compareHosts, defaultPaths };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error);
      process.exit(2);
    }
  );
}
