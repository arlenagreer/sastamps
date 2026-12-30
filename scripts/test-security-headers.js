#!/usr/bin/env node
/**
 * test-security-headers: _headers reaches every kind of response the site
 * gives, and a browser obeys it.
 *
 * Serves _site/ with the real Worker (`wrangler dev --local`), then checks the
 * headers on a page served directly, `/` and an extensionless path (both run
 * the Worker), the 404 page and a PDF, that /_headers itself is not public,
 * and that a page on another origin cannot show ours in a frame while our own
 * pages still load.
 *
 * Exit codes: 0 pass, 1 a finding, 2 could not run (Chrome or wrangler).
 */
'use strict';

const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { chromeArgs } = require('./lib/serve');

const REPO = path.resolve(__dirname, '..');
const WRANGLER = path.join(REPO, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const EXPECTED = {
  'content-security-policy': 'frame-ancestors \'none\'',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin'
};

let failures = 0;
function check(cond, message) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${message}`);
  if (!cond) {failures++;}
}

const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startSite() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [WRANGLER, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port),
    '--inspector-port', String(await freePort()), '--show-interactive-dev-session=false'],
  { cwd: REPO, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    const up = await fetch(`${base}/contact.html`).then((r) => r.ok, () => false);
    if (up) {return { base, stop: () => child.kill('SIGTERM') };}
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  child.kill('SIGKILL');
  throw new Error(`wrangler dev did not start:\n${log.slice(-1500)}`);
}

async function run(browser, base) {
  console.log('▸ every kind of response carries the headers');
  const paths = [['/contact.html', 200], ['/', 200], ['/meetings', 200], ['/no-such-page', 404], ['/robots.txt', 200],
    ['/downloads/SAPA_membership_application.pdf', 200]];
  for (const [p, status] of paths) {
    const res = await fetch(base + p);
    await res.arrayBuffer();
    const wrong = Object.entries(EXPECTED).filter(([k, v]) => res.headers.get(k) !== v).map(([k]) => `${k}: ${res.headers.get(k)}`);
    check(res.status === status && wrong.length === 0, `${p} (${res.status}) ${wrong.join('; ') || 'has all four'}`);
  }
  const config = await fetch(`${base}/_headers`);
  check(config.status === 404, `/_headers is not public (${config.status})`);

  console.log('▸ a browser refuses to frame the site, and still shows it normally');
  const host = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<iframe id="site" src="${base}/contact.html" width="900" height="700"></iframe>`);
  });
  const port = await listen(host);
  const page = await browser.newPage();
  const messages = [];
  page.on('console', (m) => messages.push(m.text()));
  try {
    await page.goto(`http://localhost:${port}/`, { waitUntil: 'load' });
    const frame = await (await page.$('#site')).contentFrame();
    const form = frame ? await frame.$('#contact-form').catch(() => null) : null;
    check(!form, 'the contact form does not appear in another site\'s frame');
    check(messages.some((m) => /frame-ancestors|X-Frame-Options/i.test(m)), 'because the browser enforced the header');
    await page.goto(`${base}/contact.html`, { waitUntil: 'load' });
    check(Boolean(await page.$('#contact-form')), 'the contact page itself still loads with its form');
  } finally {
    await page.close();
    host.close();
  }
}

async function main() {
  let browser;
  let site;
  try {
    browser = await require('puppeteer').launch({ headless: true, args: chromeArgs() });
    site = await startSite();
  } catch (err) {
    console.error(`test-security-headers: could not run (${err.message}).`);
    if (browser) {await browser.close();}
    return 2;
  }
  try {
    await run(browser, site.base);
  } finally {
    site.stop();
    await browser.close();
  }
  console.log(`test-security-headers: ${failures} failure(s)`);
  return failures ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(err);
  process.exit(1);
});
