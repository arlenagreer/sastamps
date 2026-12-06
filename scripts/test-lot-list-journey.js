#!/usr/bin/env node
/**
 * test-lot-list-journey: a visitor gets from the homepage to the 2026
 * Blue-Chip Auction lot list, in headless Chrome, against _site/ as it
 * deploys. Remove it with the auction announcement after December 11, 2026.
 *
 * The journey, with real clicks: on the homepage, the banner's "View the Lot
 * List" button is the element actually under the pointer (no overlay takes
 * the click) and opens the PDF in a new tab; "Auction Details" goes to
 * blue-chip-auction.html; there, the preview card's "View the lot list"
 * button opens the same PDF. The PDF answers 200 with %PDF- bytes.
 *
 * Exit: 0 pass; 1 fail; 2 only when the harness itself could not start
 * (puppeteer missing, Chrome would not launch, the server would not listen),
 * which bin/ci reports as NOT VERIFIED rather than FAILED.
 */
const fs = require('fs');
const path = require('path');
const { serve, chromeArgs } = require('./lib/serve');

const SITE = path.resolve(__dirname, '..', '_site');
const PDF = 'downloads/2026-blue-chip-auction-lots.pdf';

let failures = 0;
function check(cond, message) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${message}`);
  if (!cond) {failures++;}
}

async function main() {
  if (!fs.existsSync(path.join(SITE, 'index.html'))) {
    console.error('test-lot-list-journey: FAIL _site/index.html is missing (run npm run build).');
    return 1;
  }
  let browser;
  let server;
  let base;
  try {
    const puppeteer = require('puppeteer');
    browser = await puppeteer.launch({ headless: true, args: chromeArgs() });
    ({ server, base } = await serve(SITE));
  } catch (err) {
    console.error(`test-lot-list-journey: could not start the harness (${err.message.split('\n')[0]}).`);
    if (browser) {await browser.close().catch(() => {});}
    return 2;
  }
  try {
    await journey(browser, base);
  } catch (err) {
    check(false, `the journey stopped: ${err.message.split('\n')[0]}`);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`test-lot-list-journey: ${failures} failure(s)`);
  return failures ? 1 : 0;
}

// Third-party requests (fonts, icons) are not under test: block them.
async function openPage(browser, base) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', (req) => (req.url().startsWith(base) || req.url().startsWith('data:') ? req.continue() : req.abort('blockedbyclient')));
  return page;
}

// Scroll the link into view, confirm it is what the pointer would hit, click
// it with the mouse, and return the URL of the tab it opens.
async function clickOpensTab(browser, page, selector, label) {
  await page.bringToFront(); // an earlier click's tab may have the foreground
  const link = await page.$(selector);
  check(Boolean(link), `${label}: the link is on the page`);
  if (!link) {return null;}
  // The site sets scroll-behavior: smooth; measure after an instant scroll,
  // not mid-animation.
  await link.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await link.boundingBox();
  const hit = await page.evaluate((sel, x, y) => {
    const el = document.elementFromPoint(x, y);
    return Boolean(el && el.closest(sel));
  }, selector, box.x + box.width / 2, box.y + box.height / 2);
  check(hit, `${label}: the link receives the click (elementFromPoint)`);
  // A new tab starts at about:blank and then loads the link: wait for the PDF.
  // Only a tab this click opens counts, not one an earlier click left open.
  const before = new Set(browser.targets());
  const opened = browser.waitForTarget((t) => !before.has(t) && t.url().endsWith(PDF), { timeout: 10000 })
    .then((t) => t.url(), () => null);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const url = await opened;
  check(Boolean(url) && url.endsWith(PDF), `${label}: a new tab opens the lot list (${url ?? 'no tab'})`);
  return url;
}

async function journey(browser, base) {
  const page = await openPage(browser, base);
  await page.goto(`${base}index.html`, { waitUntil: 'load' });
  await clickOpensTab(browser, page, `#blue-chip-banner a[href="${PDF}"]`, 'homepage banner');
  await clickOpensTab(browser, page, `#blue-chip-news a[href="${PDF}"]`, 'homepage Club News card');

  // The PDF itself: 200, and a real PDF.
  const pdf = await page.evaluate(async (u) => {
    const r = await fetch(u);
    const b = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, head: String.fromCharCode(...b.slice(0, 5)), size: b.length };
  }, `${base}${PDF}`);
  check(pdf.status === 200 && pdf.head === '%PDF-', `the lot list serves (HTTP ${pdf.status}, ${pdf.size} bytes, starts ${pdf.head})`);

  // Banner -> auction page -> the preview card's button.
  const details = await page.$('#blue-chip-banner a[href="blue-chip-auction.html"]');
  check(Boolean(details), 'homepage banner: "Auction Details" links the auction page');
  if (!details) {return;}
  // The PDF opened in a new tab, which took the foreground; come back first.
  await page.bringToFront();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), details.click()]);
  check(page.url().endsWith('blue-chip-auction.html'), `the auction page opens (${page.url()})`);
  await clickOpensTab(browser, page, `.card a[href="${PDF}"]`, 'auction page preview card');
}

main().then((code) => process.exit(code), (err) => {
  console.error(err);
  process.exit(1);
});
