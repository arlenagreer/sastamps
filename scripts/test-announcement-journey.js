#!/usr/bin/env node
/**
 * test-announcement-journey: an editor posts an announcement, start to finish,
 * in headless Chrome against the real Worker (`wrangler dev --local`, a fresh
 * local D1, nothing remote) serving _site/, with real mouse clicks.
 *
 * Create (a mistake first), preview, sign-in expires on Publish and nothing is
 * lost, publish, homepage shows it, edit, details page, take down.
 *
 * What is stood in for:
 *  - Cloudflare Access: DEV_FAKE_ACCESS_EMAIL (worker/src/auth.js, devUser). The
 *    expired sign-in is a redirect to another host, as Access answers.
 *  - The homepage's data-enabled flag, "false" until go-live, is set to "true"
 *    in the page as it is served.
 *  - Email: wrangler's local simulator writes each notice to a file.
 *
 * ANNOUNCE_SHOTS=dir saves a screenshot of each step; ANNOUNCE_WIDTH=375 runs
 * it at phone width. Neither is used in bin/ci.
 *
 * Exit: 0 pass; 1 fail; 2 the harness could not start (puppeteer, Chrome,
 * wrangler or its local D1), which bin/ci reports as NOT VERIFIED.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { chromeArgs } = require('./lib/serve');

const REPO = path.resolve(__dirname, '..');
const WRANGLER = path.join(REPO, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const WRANGLER_ENV = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', FORCE_COLOR: '0' };
const EDITOR = 'editor@example.org';
const START_TIMEOUT_MS = 90000;
const WIDTH = Number(process.env.ANNOUNCE_WIDTH) || 1280;
const SHOTS = process.env.ANNOUNCE_SHOTS;

let failures = 0;
function check(cond, message) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${message}`);
  if (!cond) {failures++;}
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
class HarnessError extends Error {}

// ── the local Worker ────────────────────────────────────────────────────────

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
});

async function startWorker() {
  if (!fs.existsSync(WRANGLER)) {throw new HarnessError('wrangler is not installed (npm ci)');}
  if (!fs.existsSync(path.join(REPO, '_site/dist/js/admin.min.js'))) {throw new HarnessError('_site/ is missing or old: run npm run build first');}
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'sastamps-announce-lane-'));
  const d1 = (...args) => spawnSync(process.execPath, [WRANGLER, 'd1', ...args, '--local', '--persist-to', persist],
    { cwd: REPO, env: WRANGLER_ENV, encoding: 'utf8', timeout: 60000 });
  const migrated = d1('migrations', 'apply', 'sastamps-announcements');
  if (migrated.status !== 0) {throw new HarnessError(`local D1 migrations failed: ${migrated.stderr || migrated.stdout}`);}

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const vars = {
    ANNOUNCEMENTS_ENABLED: 'true', ENVIRONMENT: 'dev', SITE_ORIGIN: base, DEV_FAKE_ACCESS_EMAIL: EDITOR, NOTIFY_TO: 'owner@example.org'
  };
  const args = [WRANGLER, 'dev', '--local', '--persist-to', persist, '--ip', '127.0.0.1', '--port', String(port),
    '--inspector-port', String(await freePort()), '--show-interactive-dev-session=false', '--log-level', 'info'];
  for (const [k, v] of Object.entries(vars)) {args.push('--var', `${k}:${v}`);}
  const child = spawn(process.execPath, args, { cwd: REPO, env: WRANGLER_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const emails = [];
  const onData = (chunk) => {
    log += chunk;
    for (const m of String(chunk).matchAll(/Email: (\S+\.eml)/g)) {emails.push(m[1]);}
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  let exited = false;
  child.on('exit', () => { exited = true; });
  const stop = async () => {
    if (!exited) {
      child.kill('SIGTERM');
      for (let i = 0; i < 50 && !exited; i++) {await sleep(100);}
      if (!exited) {child.kill('SIGKILL');}
    }
    fs.rmSync(persist, { recursive: true, force: true });
  };
  for (const t0 = Date.now(); ;) {
    if (exited || Date.now() - t0 > START_TIMEOUT_MS) {
      await stop();
      throw new HarnessError(`wrangler dev did not start:\n${log.slice(-1500)}`);
    }
    if (await fetch(`${base}/404.html`).then((r) => r.ok, () => false)) {break;}
    await sleep(300);
  }
  return { base, emails, d1, stop };
}

// ── the browser ─────────────────────────────────────────────────────────────

async function openPage(browser, base) {
  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: WIDTH < 600 ? 812 : 900, isMobile: WIDTH < 600, hasTouch: WIDTH < 600 });
  const state = { page, problems: [], questions: [], expired: false };
  page.on('pageerror', (error) => state.problems.push(String(error)));
  page.on('console', (msg) => {
    // Fonts and icons come from other sites and are not loaded here.
    if (msg.type() === 'error' && (msg.location().url || base).startsWith(base)) {state.problems.push(msg.text());}
  });
  page.on('requestfailed', (req) => {
    if (req.url().startsWith(base) && !state.expired) {state.problems.push(`failed: ${req.url()}`);}
  });
  page.on('dialog', async (dialog) => {
    state.questions.push(dialog.message());
    await dialog.accept();
  });
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = req.url();
    if (state.expired && url.startsWith(`${base}/api/admin/`)) {
      req.respond({ status: 302, headers: { location: 'https://example.cloudflareaccess.com/cdn-cgi/access/login' } });
    } else if (url === `${base}/`) {
      const html = await (await fetch(url)).text();
      req.respond({ contentType: 'text/html; charset=utf-8', body: html.replace('id="announcements" data-enabled="false"', 'id="announcements" data-enabled="true"') });
    } else if (url.startsWith(base) || url.startsWith('data:') || SHOTS) {
      req.continue();
    } else {
      req.abort('blockedbyclient');
    }
  });
  return state;
}

// Bring the control into view, confirm it is what the pointer would hit, and
// click it with the mouse.
async function click(page, selector, label) {
  const el = await page.waitForSelector(selector, { visible: true, timeout: 5000 }).catch(() => null);
  if (!el) {
    check(false, `${label}: is on the page and visible`);
    return;
  }
  await el.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  let box = await el.boundingBox();
  for (let i = 0; i < 20; i++) {
    await sleep(50);
    const next = await el.boundingBox();
    const still = next.x === box.x && next.y === box.y;
    box = next;
    if (still) {break;}
  }
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const hit = await page.evaluate((sel, px, py) => Boolean(document.elementFromPoint(px, py)?.closest(sel)), selector, x, y);
  check(hit, `${label}: receives the click (elementFromPoint)`);
  await page.mouse.click(x, y);
}

const textOf = (page, selector) => page.$eval(selector, (el) => (el.hidden ? '' : el.textContent.replace(/\s+/g, ' ').trim())).catch(() => null);
const waitForText = (page, selector, pattern) => page.waitForFunction(
  (sel, source) => {
    const el = document.querySelector(sel);
    return Boolean(el && !el.hidden && new RegExp(source).test(el.textContent));
  }, { timeout: 8000 }, selector, pattern.source).then(() => true, () => false);

async function retype(page, selector, text) {
  await page.$eval(selector, (el) => { el.focus(); el.select(); });
  await page.keyboard.type(text);
}
// A date field takes its parts in the browser's own order.
async function typeDate(page, selector, day) {
  const [y, m, d] = day.split('-');
  await page.focus(selector);
  await page.keyboard.type(`${m}${d}${y}`);
  check(await page.$eval(selector, (el) => el.value) === day, `${selector}: the typed date is ${day}`);
}

const chicagoDay = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() + offset * 86400000));

async function journey(browser, worker) {
  const { base, emails, d1 } = worker;
  const s = await openPage(browser, base);
  const { page } = s;
  let shot = 0;
  const snap = async (name) => {
    if (!SHOTS) {return;}
    // From the top, or the fixed header is drawn across the middle.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await sleep(200);
    await page.screenshot({ path: path.join(SHOTS, `${WIDTH}-${String(++shot).padStart(2, '0')}-${name}.png`), fullPage: true });
  };
  const goto = (where) => page.goto(base + where, { waitUntil: 'load' });
  const homepage = async () => {
    const answer = page.waitForResponse((r) => r.url() === `${base}/api/announcements/current`, { timeout: 8000 });
    await goto('/');
    await answer;
    await sleep(200);
    return textOf(page, '#announcements');
  };

  console.log('▸ create: a mistake is explained next to its field');
  await goto('/admin/');
  check(await waitForText(page, '#list', /Nothing yet/), 'the list loads, empty');
  await snap('empty-form');
  await click(page, '#publish', 'Publish with an empty form');
  check(/Write a headline/.test(await textOf(page, '#headline-error')), 'the headline says what is missing');
  check(await page.evaluate(() => document.activeElement.id) === 'headline', 'and has the focus');
  await snap('errors');

  console.log('▸ preview');
  await page.type('#headline', 'Spring <b>Bourse</b>');
  await page.type('#body', 'Come and see the stamps');
  await page.keyboard.down('Shift');
  for (let i = 0; i < 6; i++) {await page.keyboard.press('ArrowLeft');}
  await page.keyboard.up('Shift');
  await click(page, '[data-bold="body"]', 'Make bold');
  await click(page, 'input[value="details"]', 'the details-page choice');
  await page.type('#button_label', 'More details');
  await page.type('#details', 'Doors open at 9.');
  await typeDate(page, '#show_until', chicagoDay(7));
  check(await page.$eval('#preview strong', (el) => el.textContent) === 'stamps', 'the selected word is bold in the preview');
  check(/Spring <b>Bourse<\/b>/.test(await textOf(page, '#preview h2')), 'the headline shows exactly as typed');
  check(await textOf(page, '#headline-error') === '' && await textOf(page, '#problem') === '', 'the errors went away once fixed');
  const previewed = await page.$eval('#announcement-preview', (el) => el.innerHTML);
  await snap('preview');

  console.log('▸ the sign-in expires: nothing is lost');
  s.expired = true;
  await click(page, '#publish', 'Publish, signed out');
  check(await waitForText(page, '#problem', /Your sign-in expired\. Your text is kept\. Sign in again/), 'the page says so, and how to go on');
  await snap('sign-in-expired');
  s.expired = false;
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), click(page, '#problem a', 'Sign in again')]);
  check(await page.$eval('#headline', (el) => el.value) === 'Spring <b>Bourse</b>' && await page.$eval('#details', (el) => el.value) === 'Doors open at 9.'
    && await page.$eval('input[value="details"]', (el) => el.checked), 'the text and choices are back in the form');
  check(await waitForText(page, '#message', /Welcome back/), 'and the page says so');
  await snap('text-restored');

  console.log('▸ publish');
  await click(page, '#publish', 'Publish');
  check(await waitForText(page, '#message', /Published: Spring <b>Bourse<\/b>/), 'the page says it is published');
  check(/On the homepage now/.test(await textOf(page, '#list')), 'the list shows it on the homepage now');
  check(await page.$eval('#headline', (el) => el.value) === '' && await page.evaluate(() => localStorage.length) === 0, 'the form is empty again and no text is kept');
  await snap('published');
  check(/Spring <b>Bourse<\/b> Come and see the stamps More details/.test(await homepage()), 'the homepage shows it');
  const shown = await page.$eval('#announcement-1', (el) => el.innerHTML);
  check(shown.replace('/announcements/spring-b-bourse-b', '/announcements/preview') === previewed, 'exactly as the preview did');
  await snap('homepage');

  console.log('▸ edit');
  await goto('/admin/');
  await click(page, '[data-edit="1"]', 'Edit');
  check(await textOf(page, '#publish') === 'Save changes', 'the button says Save changes');
  check(!await page.$eval('#save-draft', (el) => el.checkVisibility()), 'it cannot go back to being a draft: no Save draft button');
  await retype(page, '#headline', 'Autumn Bourse');
  await snap('editing');
  await click(page, '#publish', 'Save changes');
  check(await waitForText(page, '#message', /Changes saved: Autumn Bourse/), 'the page says it is saved');
  check(/Autumn Bourse/.test(await homepage()), 'the homepage shows the change');

  console.log('▸ someone else takes it down while it is open in the form');
  await goto('/admin/');
  await click(page, '[data-edit="1"]', 'Edit');
  const down = await fetch(`${base}/api/admin/announcements/1/takedown`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{}' });
  check(down.status === 200, `the other person's take-down is saved (${down.status})`);
  await click(page, '#publish', 'Save changes');
  check(await waitForText(page, '#problem', /Not saved\. This announcement was taken down by .*press Publish again/), 'the page says so instead of putting it back up');
  check(await page.$eval('#headline', (el) => el.value) === 'Autumn Bourse', 'the text is still in the form');
  await snap('changed-by-someone');
  s.problems = s.problems.filter((text) => !/status of 409/.test(text)); // the browser logs every 409
  await click(page, '#publish', 'Publish again');
  check(await waitForText(page, '#message', /Published: Autumn Bourse/), 'a second press puts it back up');
  check(/Autumn Bourse/.test(await homepage()), 'and the homepage shows it');

  console.log('▸ details page');
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), click(page, '#announcement-1 .btn', 'the banner\'s button')]);
  check(new URL(page.url()).pathname === '/announcements/spring-b-bourse-b', 'the address did not change with the headline');
  check(/Autumn Bourse.*Doors open at 9\./.test(await textOf(page, 'main')), 'the details page shows the text');
  check(!/has passed/.test(await textOf(page, 'main')), 'and is current');
  const details = page.url();
  await snap('details');

  console.log('▸ take down');
  await goto('/admin/');
  await click(page, '[data-takedown="1"]', 'Take down');
  check(await waitForText(page, '#message', /Taken down: Autumn Bourse/), 'the page says it is down');
  check(s.questions.some((q) => /Take down "Autumn Bourse"\?/.test(q)), 'it asked first');
  await snap('taken-down');
  check(await homepage() === '', 'it is gone from the homepage');
  await page.goto(details, { waitUntil: 'load' });
  check(/This event has passed\./.test(await textOf(page, 'main')), 'the emailed link still works, and says the event has passed');
  await snap('details-passed');

  for (let i = 0; i < 50 && emails.length < 5; i++) {await sleep(100);}
  const subjects = emails.map((file) => (fs.readFileSync(file, 'utf8').match(/^Subject: (.*)$/m) || [])[1].trim());
  check(subjects.length === 5 && [/published/, /edited/, /took down/, /published/, /took down/].every((want, i) => want.test(subjects[i]))
    && subjects.every((x) => x.includes(EDITOR)), `the owner was emailed each time: ${subjects.join(' | ')}`);

  if (SHOTS) {
    // UAT step 6. The form refuses a last day in the past, so time is moved in
    // the database, and the browser's one-minute copy of the answer dropped.
    const cdp = await page.createCDPSession();
    const setDates = async (until) => {
      const done = d1('execute', 'sastamps-announcements', '--command', `UPDATE announcements SET status = 'published', show_from = '2020-01-01', show_until = '${until}' WHERE id = 1`);
      check(done.status === 0, `the last day is set to ${until}`);
      await cdp.send('Network.clearBrowserCache');
    };
    console.log('▸ expiry: the last day was yesterday');
    await setDates(chicagoDay(0));
    check(/Autumn Bourse/.test(await homepage()), 'with today as its last day it shows');
    await setDates(chicagoDay(-1));
    check(await homepage() === '', 'with yesterday as its last day it is gone');
    await snap('homepage-expired');
    await goto('/admin/');
    await click(page, '#past summary', 'the finished ones');
    check(/Autumn Bourse/.test(await textOf(page, '#past')), 'the admin page lists it as finished');
    await snap('admin-finished');
    const axe = path.join(REPO, 'node_modules/axe-core/axe.min.js');
    await page.evaluate(fs.readFileSync(axe, 'utf8'));
    const violations = await page.evaluate(async () => (await window.axe.run()).violations.map((v) => `${v.id} (${v.nodes.map((n) => n.target).join(', ')})`));
    check(violations.length === 0, `axe finds no accessibility problem (${violations.join('; ') || 'none'})`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'nothing sticks out sideways');
  }
  check(s.problems.length === 0, `no console errors or failed requests (${s.problems.join(' | ') || 'none'})`);
  await page.close();
}

async function main() {
  const started = Date.now();
  let worker;
  let browser;
  try {
    worker = await startWorker();
    try {
      browser = await require('puppeteer').launch({ headless: true, args: chromeArgs() });
    } catch (error) {
      throw new HarnessError(`could not launch headless Chrome: ${error.message}`);
    }
    await journey(browser, worker);
  } finally {
    if (browser) {await browser.close();}
    if (worker) {await worker.stop();}
  }
  console.log(`test-announcement-journey: ${failures} failed, ${Math.round((Date.now() - started) / 1000)} s`);
  return failures ? 1 : 0;
}

main().then((code) => process.exit(code), (error) => {
  console.error(`test-announcement-journey: ${error instanceof HarnessError ? error.message : error.stack}`);
  process.exit(error instanceof HarnessError ? 2 : 1);
});
