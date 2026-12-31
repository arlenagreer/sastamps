#!/usr/bin/env node
/**
 * test-touch-and-focus: in headless Chrome, against the built _site/:
 * - at phone width, controls that stand on their own are at least 44px in
 *   both directions (calendar days: 44px tall, 36px wide; seven share a row),
 *   and the calendar dates line up under their weekday names;
 * - the meeting details dialog keeps keyboard focus: Tab never leaves it, not
 *   even after a click on its plain text, and Escape returns to the day.
 *
 * Links inside a sentence, breadcrumbs and the skip link are not measured.
 *
 * Exit: 0 pass; 1 fail; 2 only when Chrome or the local server could not
 * start, which bin/ci reports as NOT VERIFIED.
 */
const path = require('path');
const { serve, chromeArgs } = require('./lib/serve');

const SITE = path.join(__dirname, '..', '_site');
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const PAGES = ['index', 'meetings', 'newsletter', 'archive', 'glossary', 'resources',
  'membership', 'about', 'contact', 'search', '404'];
const CONTROLS = [
  '.menu-toggle', '.footer-section li > a:only-child', '.alphabet-btn', '.filter-group input[type="search"]',
  '.filter-group select', '.page-resources .btn-primary', '.page-resources .btn-secondary',
  '.page-resources .btn-outline', 'input.form-control', '.result-title a', '.vc-arrow', '.vc-month', '.vc-year'
].join(',');

let failures = 0;
function check(ok, message) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) {
    failures++;
  }
}

async function checkSizes(browser, base, name) {
  const page = await browser.newPage();
  await page.setViewport(PHONE);
  await page.goto(`${base}${name}.html${name === 'search' ? '?q=stamp' : ''}`, { waitUntil: 'load' });
  const rendered = { meetings: '.vc-date__btn', glossary: '.alphabet-btn', resources: '.btn-read-resource', search: '.result-title a' }[name];
  if (rendered) {
    await page.waitForSelector(rendered, { timeout: 15000 });
  }
  const { measured, small } = await page.evaluate((selector) => {
    const visible = [...document.querySelectorAll(selector)]
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 1 && box.height > 1);
    return {
      measured: visible.length,
      small: visible.filter(({ box }) => box.width < 43.5 || box.height < 43.5).map(({ el, box }) =>
        `${el.className || el.tagName} "${(el.innerText || '').trim().slice(0, 20)}" ${Math.round(box.width)}x${Math.round(box.height)}`)
    };
  }, CONTROLS);
  check(measured > 0 && small.length === 0, `${name}: ${measured} controls at least 44px${small.length ? `; too small: ${small.slice(0, 5).join(', ')}` : ''}`);
  if (name === 'meetings') {
    const days = await page.evaluate(() => {
      const centre = (el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
      const columns = [...document.querySelectorAll('.vc-week__day')].slice(0, 7).map(centre);
      const boxes = [...document.querySelectorAll('.vc-date__btn')];
      return {
        count: boxes.length,
        width: Math.min(...boxes.map((b) => b.getBoundingClientRect().width)),
        height: Math.min(...boxes.map((b) => b.getBoundingClientRect().height)),
        off: Math.max(...boxes.map((b) => Math.min(...columns.map((c) => Math.abs(c - centre(b))))))
      };
    });
    check(days.count >= 28 && days.width >= 36 && days.height >= 43.5, `calendar days are at least 36x44 (${days.width}x${days.height})`);
    check(days.off <= 2, `calendar dates line up with the weekday names (furthest off: ${days.off.toFixed(1)}px)`);
  }
  await page.close();
}

async function checkDialog(browser, base) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 850 });
  await page.goto(`${base}meetings.html`, { waitUntil: 'load' });
  const day = '[data-sapa-meeting="meeting"] .vc-date__btn';
  await page.waitForSelector(day, { timeout: 15000 });
  const inside = () => page.evaluate(() => Boolean(document.activeElement.closest('#event-modal')));
  await page.focus(day);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.closest('#event-modal.modal-open'), { timeout: 5000 });
  let escaped = 0;
  for (let i = 0; i < 24; i++) {
    const back = i >= 12;
    if (back) { await page.keyboard.down('Shift'); }
    await page.keyboard.press('Tab');
    if (back) { await page.keyboard.up('Shift'); }
    escaped += (await inside()) ? 0 : 1;
  }
  check(escaped === 0, `Tab stays in the meeting details (${escaped} of 24 left it)`);
  for (const back of [false, true]) {
    const spot = await page.$eval('#modal-body', (el) => {
      const r = el.getBoundingClientRect();
      return [r.left + 8, r.top + 8];
    });
    await page.mouse.click(...spot);
    const left = !(await inside());
    if (back) { await page.keyboard.down('Shift'); }
    await page.keyboard.press('Tab');
    if (back) { await page.keyboard.up('Shift'); }
    check(left && await inside(), `after a click on its text, ${back ? 'Shift+Tab' : 'Tab'} comes back to the details`);
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('event-modal').style.display === 'none', { timeout: 5000 });
  check(await page.evaluate((s) => document.activeElement.matches(s), day), 'Escape closes the details and returns to the calendar day');
  await page.close();
}

async function main() {
  let browser;
  let server;
  let base;
  try {
    browser = await require('puppeteer').launch({ headless: true, args: chromeArgs() });
    ({ server, base } = await serve(SITE));
  } catch (err) {
    console.error(`test-touch-and-focus: could not start (${err.message.split('\n')[0]}).`);
    if (browser) { await browser.close(); }
    return 2;
  }
  try {
    for (const name of PAGES) {
      await checkSizes(browser, base, name);
    }
    await checkDialog(browser, base);
  } catch (err) {
    check(false, err.message.split('\n')[0]);
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? `test-touch-and-focus: ${failures} FAILED` : 'test-touch-and-focus: all passed');
  return failures ? 1 : 0;
}

main().then((code) => { process.exitCode = code; });
