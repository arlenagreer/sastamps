#!/usr/bin/env node
/**
 * a11y-check: run pa11y 10 (axe runner) against every deployed root page in
 * the built _site/, served on a free local port.
 *
 * Replaces `pa11y-ci`, which was never a devDependency, so `test:a11y` had
 * never run. pa11y-ci 4.x would also pull pa11y 9 back in (and with it a
 * known-vulnerable extract-zip), so this drives pa11y directly.
 *
 * Reads .pa11yrc.json `defaults` (runners, standard, timeout, wait, ignore,
 * chromeLaunchConfig). Needs a built _site/ (`npm run build`) and puppeteer's
 * Chrome (installed by `npm ci` unless PUPPETEER_SKIP_DOWNLOAD is set).
 *
 * Exit: 0 no errors; 1 accessibility errors found; 2 could not run
 * (no _site/, no Chrome). bin/ci runs it, so an error blocks a merge.
 *
 * Usage: node scripts/a11y-check.js [page.html ...]
 */
const fs = require('fs');
const path = require('path');
const pa11y = require('pa11y');
const puppeteer = require('puppeteer');
const { sitePages, deployableFiles } = require('./lib/site');
const { serve, chromeArgs } = require('./lib/serve');

const REPO = path.resolve(__dirname, '..');
const SITE = path.join(REPO, '_site');
// Pages tested at once; most of the time is the fixed wait. Each runs in its own
// Chrome: tabs sharing one are throttled in the background, so their fade-ins
// never finish and half-faded text is reported as poor contrast.
const AT_ONCE = 4;
// The calendar marks today, so meetings.html looks different by date: a weekend
// "today" once failed on weekends only. It is checked on fixed days instead: a
// meeting Friday, a Saturday, a Sunday and a plain weekday.
const PAGE_DAYS = { 'meetings.html': ['2027-01-08', '2027-01-09', '2027-01-10', '2027-01-12'] };

const CONFIG = JSON.parse(fs.readFileSync(path.join(REPO, '.pa11yrc.json'), 'utf8')).defaults || {};

// In the page, before its scripts: the clock starts at noon in San Antonio on `day`.
function startClockOn(day) {
  const RealDate = Date;
  const shift = RealDate.parse(`${day}T18:00:00Z`) - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [RealDate.now() + shift]));
    }
    static now() {
      return RealDate.now() + shift;
    }
  };
}

// In the page, before its scripts: this visitor has been here before. On a first
// visit js/font-loading.js dims the page until the web fonts arrive, for up to 3
// seconds, so with slow fonts the check would measure dimmed text (.pa11yrc.json
// waits 2) and report poor contrast that is gone a moment later.
function rememberFonts() {
  localStorage.setItem('fonts-loaded', 'true');
}

// In the page: axe cannot measure text over a photo, so it asks for a human look
// at the hero's text. Measure what it cannot: is this text at least 4.5:1 through
// the hero's overlay over ANY photo? Contrast is worst over a white or a black
// one. Anything unexpected (no overlay, no readable colours) is false.
function readableOverAnyPhoto(selector) {
  const el = document.querySelector(selector);
  const hero = el && el.closest('.hero-overlay');
  if (!hero) {return false;}
  const rgba = (css) => [...css.matchAll(/rgba?\(([^)]*)\)/g)].map((m) => m[1].split(/[\s,/]+/).filter(Boolean).map(Number));
  const luminance = (rgb) => rgb.map((c) => c / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const overlay = getComputedStyle(hero, '::before');
  const text = getComputedStyle(el);
  const [color] = rgba(text.color);
  const stops = rgba(overlay.backgroundImage);
  const covers = overlay.position === 'absolute' && overlay.opacity === '1' && ['top', 'right', 'bottom', 'left'].every((side) => overlay[side] === '0px');
  if (!covers || !stops.length || !color) {return false;}
  const solid = (color[3] ?? 1) * Number(text.opacity); // see-through text takes on what is behind it
  return stops.every(([red, green, blue, alpha = 1]) => [0, 255].every((photo) => {
    const back = [red, green, blue].map((c) => c * alpha + photo * (1 - alpha));
    const ink = luminance(back.map((c, i) => color[i] * solid + c * (1 - solid)));
    const behind = luminance(back);
    return (Math.max(ink, behind) + 0.05) / (Math.min(ink, behind) + 0.05) >= 4.5;
  }));
}

async function main() {
  if (!fs.existsSync(SITE)) {
    console.error('a11y-check: _site/ is missing; run npm run build first.');
    return 2;
  }
  const all = sitePages(REPO, deployableFiles(REPO)).filter((p) => fs.existsSync(path.join(SITE, p)));
  const pages = (process.argv.length > 2 ? process.argv.slice(2) : all)
    .flatMap((file) => (PAGE_DAYS[file] || [null]).map((day) => ({ file, day, label: day ? `${file} on ${day}` : file })));
  if (!pages.length) {
    console.error('a11y-check: found no pages to check');
    return 1;
  }

  const browsers = [];
  try {
    while (browsers.length < Math.min(AT_ONCE, pages.length)) {
      browsers[browsers.length] = await puppeteer.launch({ headless: true, args: chromeArgs(), ...(CONFIG.chromeLaunchConfig || {}) });
    }
  } catch (err) {
    console.error(`a11y-check: could not launch headless Chrome (${err.message.split('\n')[0]}).`);
    console.error('a11y-check: run `npx puppeteer browsers install chrome` (or npm ci without PUPPETEER_SKIP_DOWNLOAD).');
    await Promise.all(browsers.map((b) => b.close()));
    return 2;
  }
  const { server, base } = await serve(SITE);
  const ignore = CONFIG.ignore || [];
  console.log(`a11y-check: pa11y ${require('pa11y/package.json').version}, runners ${(CONFIG.runners || ['htmlcs']).join('+')}, ${CONFIG.standard || 'WCAG2AA'}, ignoring: ${ignore.join(', ') || 'nothing'}`);

  let errors = 0;
  let broken = 0;
  let heroes = 0;
  const reports = new Map();
  const queue = [...pages];
  const testPages = async (browser) => {
    for (let page = queue.shift(); page; page = queue.shift()) {
      const lines = [];
      reports.set(page, lines);
      let tab;
      try {
        tab = await browser.newPage();
        await tab.evaluateOnNewDocument(rememberFonts);
        if (page.day) {await tab.evaluateOnNewDocument(startClockOn, page.day);}
        const result = await pa11y(base + page.file, {
          browser,
          page: tab,
          runners: CONFIG.runners,
          standard: CONFIG.standard,
          timeout: CONFIG.timeout,
          wait: CONFIG.wait,
          ignore
        });
        const found = result.issues.filter((i) => i.type === 'error');
        const issues = [];
        for (const issue of found) {
          const unsure = issue.code === 'color-contrast' && issue.runnerExtras?.needsFurtherReview === true;
          if (unsure && await tab.evaluate(readableOverAnyPhoto, issue.selector)) {
            heroes++;
          } else {
            issues[issues.length] = issue;
          }
        }
        errors += issues.length;
        lines.push(`  ${issues.length ? 'FAIL' : 'ok  '} ${page.label}: ${issues.length} error(s)`);
        const byCode = {};
        for (const i of issues) {(byCode[i.code] ||= []).push(i);}
        for (const [code, list] of Object.entries(byCode)) {
          // axe "incomplete" results (it could not decide) are reported as
          // errors too (pa11y's levelCapWhenNeedsReview default); label them.
          const review = list[0].runnerExtras && list[0].runnerExtras.needsFurtherReview ? ' [axe: needs review]' : '';
          lines.push(`         ${code} x${list.length}${review}: ${list[0].message.split('\n')[0]}`);
          for (const i of list.slice(0, 3)) {lines.push(`           ${i.selector}`);}
        }
      } catch (err) {
        broken++;
        lines.push(`  FAIL ${page.label}: pa11y could not test it (${err.message.split('\n')[0]})`);
      } finally {
        await tab?.close().catch(() => {});
      }
    }
  };
  try {
    await Promise.all(browsers.map(testPages));
    for (const page of pages) {console.log(reports.get(page).join('\n'));}
  } finally {
    await Promise.all(browsers.map((b) => b.close()));
    server.close();
  }
  console.log(`a11y-check: ${pages.length} page checks, ${errors} accessibility error(s), ${broken} page(s) not testable (${heroes} texts over a photo measured here instead of by axe)`);
  return errors || broken ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(err);
  process.exit(1);
});
