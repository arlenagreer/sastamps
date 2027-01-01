#!/usr/bin/env node
/**
 * test-touch-and-focus: in headless Chrome, against the built _site/:
 * - at phone width, controls that stand on their own are at least 44px in
 *   both directions (calendar days are narrower; seven share a row), no page
 *   scrolls sideways, titles of search results stay whole, and the calendar
 *   dates line up under their weekday names;
 * - the meeting details dialog keeps keyboard focus: Tab never leaves it, not
 *   even after a click on its plain text, and Escape returns to the day;
 * - sections with two columns stack at phone width, so their text is not
 *   squeezed, and keep both columns on a wide screen;
 * - paired buttons line up with a gap between them at phone width;
 * - every page's footer shows the current year, also in a later year.
 *
 * Links inside a sentence, breadcrumbs and the skip link are not measured.
 *
 * Only the local server is reached, so a slow network cannot fail it: lunr is
 * answered from node_modules, and every other outside request is refused.
 *
 * Exit: 0 pass; 1 fail; 2 only when Chrome or the local server could not
 * start, which bin/ci reports as NOT VERIFIED.
 */
const fs = require('fs');
const path = require('path');
const { serve, chromeArgs } = require('./lib/serve');

const SITE = path.join(__dirname, '..', '_site');
const PHONE_WIDTHS = [390, 320];
const PAGES = ['index', 'meetings', 'newsletter', 'archive', 'glossary', 'resources',
  'membership', 'about', 'contact', 'search', '404'];
const CONTROLS = [
  '.menu-toggle', '.footer-section li > a:only-child', '.alphabet-btn', '.filter-group input[type="search"]',
  '.filter-group select', '.page-resources .btn-primary', '.page-resources .btn-secondary',
  '.page-resources .btn-outline', 'input.form-control', '.result-title a', '.vc-arrow', '.vc-month', '.vc-year'
].join(',');

let lunr; // loaded in main(), inside the harness guard
let failures = 0;
function check(ok, message) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) {
    failures++;
  }
}

async function openPage(browser, base) {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith(base) || url.startsWith('data:') || url.startsWith('blob:')) {
      request.continue();
    } else if (/\/lunr(@|[./])/.test(url)) {
      request.respond({ contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: lunr });
    } else {
      request.abort();
    }
  });
  return page;
}

async function checkSizes(browser, base, name, width) {
  const page = await openPage(browser, base);
  await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true });
  await page.goto(`${base}${name}.html${name === 'search' ? '?q=stamp' : ''}`, { waitUntil: 'load' });
  const rendered = { meetings: '.vc-date__btn', glossary: '.alphabet-btn', resources: '.btn-read-resource', search: '.result-title a' }[name];
  if (rendered) {
    await page.waitForSelector(rendered, { timeout: 15000 });
  }
  const at = `${name} at ${width}px`;
  const { measured, small, sideways, split } = await page.evaluate((selector) => {
    const visible = [...document.querySelectorAll(selector)]
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 1 && box.height > 1);
    return {
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      split: [...document.querySelectorAll('.result-title a')].filter((a) => getComputedStyle(a).display.includes('flex')).length,
      measured: visible.length,
      small: visible.filter(({ box }) => box.width < 43.5 || box.height < 43.5).map(({ el, box }) =>
        `${el.className || el.tagName} "${(el.innerText || '').trim().slice(0, 20)}" ${Math.round(box.width)}x${Math.round(box.height)}`)
    };
  }, CONTROLS);
  check(measured > 0 && small.length === 0, `${at}: ${measured} controls at least 44px${small.length ? `; too small: ${small.slice(0, 5).join(', ')}` : ''}`);
  check(sideways <= 0, `${at}: does not scroll sideways (${sideways}px)`);
  if (name === 'search') {
    check(split === 0, `${at}: result titles are not split up (${split})`);
  }
  if (name === 'meetings') {
    const minimum = width < 360 ? 30 : 36;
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
    check(days.count >= 28 && days.width >= minimum && days.height >= 43.5, `${at}: calendar days are at least ${minimum}x44 (${days.width}x${days.height})`);
    check(days.off <= 2, `${at}: calendar dates line up with the weekday names (furthest off: ${days.off.toFixed(1)}px)`);
  }
  await page.close();
}

async function checkDialog(browser, base) {
  const page = await openPage(browser, base);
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

// Pages with two-column sections: how wide each first column is at 1152px, in %.
const COLUMN_PAGES = { index: [38], newsletter: [33, 65], membership: [49], glossary: [65] };
const COLUMNS = '.heritage-grid, .grid-cols-2, .grid-cols-1-2, .grid-cols-2-1';

async function checkColumns(browser, base, name, width, stacked) {
  const page = await openPage(browser, base);
  await page.setViewport({ width, height: 850 });
  await page.goto(`${base}${name}.html`, { waitUntil: 'load' });
  const sections = await page.evaluate((selector) => [...document.querySelectorAll(selector)].map((grid) => {
    const [first, second] = [...grid.children].map((el) => el.getBoundingClientRect());
    const whole = grid.getBoundingClientRect().width;
    return {
      below: second.top >= first.bottom,
      shares: [first, second].map((box) => Math.round(box.width / whole * 100))
    };
  }), COLUMNS);
  const buttons = await page.evaluate(() => [...document.querySelectorAll('.btn-second')].map((second) => {
    const a = second.previousElementSibling.getBoundingClientRect();
    const b = second.getBoundingClientRect();
    return { across: b.left - a.right, down: b.top - a.bottom, offset: Math.abs(b.left - a.left) };
  }));
  if (name === 'index' || name === 'newsletter') {
    check(buttons.length === 1 && buttons.every(({ across, down, offset }) =>
      (stacked ? down >= 8 && offset < 1 : across >= 4 || down >= 0)),
    `${name} at ${width}px: paired buttons ${stacked ? 'are lined up with a gap between them' : 'do not overlap'}`);
  }
  const expected = COLUMN_PAGES[name];
  const right = sections.every(({ below, shares }, i) => below === stacked &&
    (stacked ? shares.every((share) => share > 99) : Math.abs(shares[0] - expected[i]) <= 2));
  check(sections.length === expected.length && right,
    `${name} at ${width}px: ${expected.length} two-column section(s) ${stacked ? 'stacked at full width' : 'side by side'} (${sections.map(({ shares }) => shares.join('/')).join(', ')}% of the width)`);
  await page.close();
}

async function checkFooterYear(browser, base, name) {
  const page = await openPage(browser, base);
  await page.evaluateOnNewDocument(() => {
    const later = new Date().getFullYear() + 3;
    const getFullYear = Date.prototype.getFullYear;
    Date.prototype.getFullYear = function () { return getFullYear.call(this) + 3; };
    window.laterYear = String(later);
  });
  await page.goto(`${base}${name}.html`, { waitUntil: 'load' });
  const shown = await page.waitForFunction(() =>
    document.querySelector('.footer-bottom [data-current-year]')?.textContent === window.laterYear, { timeout: 5000 })
    .then(() => true, () => false);
  check(shown, `${name}: the footer year moves on by itself`);
  await page.close();
}

async function main() {
  let browser;
  let server;
  let base;
  try {
    lunr = fs.readFileSync(require.resolve('lunr/lunr.min.js'), 'utf8');
    browser = await require('puppeteer').launch({ headless: true, args: chromeArgs() });
    ({ server, base } = await serve(SITE));
  } catch (err) {
    console.error(`test-touch-and-focus: could not start (${err.message.split('\n')[0]}).`);
    if (browser) { await browser.close(); }
    return 2;
  }
  try {
    for (const width of PHONE_WIDTHS) {
      for (const name of PAGES) {
        await checkSizes(browser, base, name, width);
      }
    }
    for (const [width, stacked] of [[320, true], [390, true], [768, true], [1152, false]]) {
      await Promise.all(Object.keys(COLUMN_PAGES).map((name) => checkColumns(browser, base, name, width, stacked)));
    }
    await Promise.all(PAGES.map((name) => checkFooterYear(browser, base, name)));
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
