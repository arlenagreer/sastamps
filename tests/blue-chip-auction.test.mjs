/**
 * The 2026 Blue-Chip Auction announcement (Jim Durham, 2026-10-22): lots are
 * due at the November 6 meeting, and lots submitted on or after November 7 are
 * accepted but may not be verified. The Q4 newsletter's earlier rule ("lots
 * submitted before November 20 are verified") must not survive anywhere a
 * member would read it, or the site would give two different deadlines.
 *
 * Remove this file with the announcement once the auction is over.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { PDFDocument, PDFArray, decodePDFRawStream } from 'pdf-lib';

const require = createRequire(import.meta.url);
const { deployableFiles, sitePages } = require('../scripts/lib/site');
const { SITE_PAGES } = require('../scripts/build-search-index');

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PAGE = 'blue-chip-auction.html';
// Jim Durham's lot list (emailed to members 2026-12-05). Posted as he sent it,
// except that the Consignor column is removed at his request (2026-12-05).
const LOT_LIST = 'downloads/2026-blue-chip-auction-lots.pdf';

// Every href on the page, parsed per <a> tag rather than across attributes.
const hrefs = (html) => [...html.matchAll(/<a\b[^>]*>/gi)]
  .map((m) => /\bhref="([^"]*)"/i.exec(m[0])?.[1]).filter(Boolean);

test('the announcement page carries every rule in Jim\'s announcement', () => {
  const html = read(PAGE).replace(/\s+/g, ' ');
  for (const fact of ['December 11, 2026', 'November 6', 'November 7', 'November 20', 'December 4',
    'up to 15 lots', 'at least $20', 'Catalog number', 'Catalog value', 'Year of the catalog',
    'Opening bid', 'may be rejected', '&ldquo;as is.&rdquo;']) {
    assert.ok(html.includes(fact), `${PAGE} is missing "${fact}"`);
  }
});

test('the homepage links to the announcement above the fold, before the About section', () => {
  const html = read('index.html');
  const banner = html.indexOf('id="blue-chip-banner"');
  assert.ok(banner > 0, 'index.html has no #blue-chip-banner');
  assert.ok(banner < html.indexOf('Celebrating Our Philatelic Heritage'), 'the banner sits below the About section');
  assert.ok(hrefs(html.slice(banner, html.indexOf('</section>', banner))).includes(PAGE), 'the banner does not link to the page');
});

test('the Club News auction card links to the announcement', () => {
  const html = read('index.html');
  const card = html.indexOf('SAPA Annual Blue-Chip Auction</h3>');
  assert.ok(card > 0);
  assert.ok(hrefs(html.slice(card, html.indexOf('</div>', card))).includes(PAGE));
});

// The superseded rule: any statement tying lot submission, receipt or
// verification to November 20, however it is worded.
const STALE_EVENT = /Lot Viewing\s*(?:\/|&amp;|&|and)\s*(?:Lot )?Verification/i;
const STALE = /\b(submi\w*|receiv\w*|verif\w*|due)\b[^.;]*\b(before|after|by|until|through|on) Nov(?:ember|\.)? 20\b/i;

test('nothing deployed still carries the November 20 verification rule', () => {
  // Every page, data file and calendar the site serves, so a copy nobody
  // remembered (the search index reads newsletters.json) cannot hide.
  const deployable = deployableFiles(ROOT);
  const files = [...sitePages(ROOT, deployable),
    ...[...deployable].filter((f) => /^(data|public)\/.*\.(json|ics)$/.test(f))];
  assert.ok(files.length > 50, `only ${files.length} files scanned`);
  for (const rel of files) {
    const text = read(rel);
    assert.doesNotMatch(text, STALE, rel);
    // The schedule wordings that put verification on November 20 itself.
    assert.doesNotMatch(text, STALE_EVENT, rel);
  }
});

const navHrefs = (html) => hrefs(html.slice(html.indexOf('<ul class="nav-menu"'), html.indexOf('</ul>', html.indexOf('<ul class="nav-menu"'))));

test('the page tells newsletter readers that these dates replace the printed one', () => {
  assert.match(read(PAGE).replace(/\s+/g, ' '), /replace the November 20 date printed in the Fourth Quarter 2026 PHILATEX/);
});

test('the banner offers the lot list, and the newsletter page links the update', () => {
  const html = read('index.html');
  const at = html.indexOf('id="blue-chip-banner"');
  assert.ok(at > 0, 'index.html has no #blue-chip-banner');
  const banner = html.slice(at, html.indexOf('</section>', at));
  assert.ok(hrefs(banner).includes(LOT_LIST), 'the banner does not link the lot list');
  // Lots closed on November 6: the banner must not still ask for them.
  assert.doesNotMatch(banner, /submit your lots|how to submit/i);
  const issue = read('newsletter.html');
  const from = issue.indexOf('SAPA Annual Blue-Chip Auction, December 11');
  assert.ok(from > 0, 'newsletter.html no longer lists the auction');
  const tag = [...issue.slice(from, issue.indexOf('</li>', from)).matchAll(/<a\b[^>]*>/gi)]
    .map((m) => m[0]).find((t) => t.includes(`href="${PAGE}"`));
  assert.ok(tag, 'newsletter.html does not link the auction update');
  assert.match(/\bstyle="([^"]*)"/.exec(tag)?.[1] ?? '', /text-decoration:\s*underline/);
});

test('only verified lots are said to be on display', () => {
  const list = JSON.parse(read('data/meetings/meetings.json'));
  const meetings = Array.isArray(list) ? list : list.meetings;
  for (const id of ['2026-11-20', '2026-12-04']) {
    const m = meetings.find((x) => x.id === id);
    for (const line of [...m.agenda.map((a) => a.item), ...(m.specialNotes ?? [])]) {
      if (/lots?\b.*\bon display/i.test(line)) assert.match(line, /verified/i, `${id}: ${line}`);
    }
  }
});

test('the page has the same main navigation as the homepage', () => {
  assert.deepEqual(navHrefs(read(PAGE)), navHrefs(read('index.html')));
});

test('site search indexes the announcement page', () => {
  assert.ok(SITE_PAGES.some((p) => p.file === PAGE && p.keywords.includes('auction') && p.keywords.includes('lot list')
    && !p.keywords.includes('submit lots')));
});

test('the highlights link is underlined, not told apart by color alone', () => {
  const html = read('index.html');
  const start = html.indexOf('Latest Issue Highlights');
  const tag = [...html.slice(start, html.indexOf('</ul>', start)).matchAll(/<a\b[^>]*>/gi)]
    .map((m) => m[0]).find((t) => t.includes(`href="${PAGE}"`));
  assert.ok(tag, 'no link to the page in the highlights');
  assert.match(/\bstyle="([^"]*)"/.exec(tag)?.[1] ?? '', /text-decoration:\s*underline/);
});

// Calendar apps match an imported event by UID; SEQUENCE and LAST-MODIFIED
// tell them the event changed (RFC 5545 3.8.7.4).
test('every changed calendar event is marked as revised', () => {
  const block = (text, uid) => {
    const i = text.indexOf(`UID:${uid}`);
    return text.slice(text.lastIndexOf('BEGIN:VEVENT', i), text.indexOf('END:VEVENT', i));
  };
  for (const day of ['2026-11-06', '2026-11-20', '2026-12-11']) {
    const ymd = day.replaceAll('-', '');
    for (const [rel, uid] of [[`data/calendar/${day}-meeting.ics`, `${ymd}T193000Z-sapa@sastamps.org`],
      ['public/sapa-q4-2026-meetings.ics', `sapa-${day}@sastamps.org`]]) {
      const ev = block(read(rel), uid);
      // Revised again on 2026-12-05 (the lot list), so the auction is at 2.
      const seq = day === '2026-12-11' ? 2 : 1;
      const mod = day === '2026-12-11' ? '20261205' : '20261022';
      assert.match(ev, new RegExp(`^SEQUENCE:${seq}\\r?$`, 'm'), `${rel} ${day}`);
      assert.match(ev, new RegExp(`^LAST-MODIFIED:${mod}T\\d{6}Z\\r?$`, 'm'), `${rel} ${day}`);
    }
  }
});

test('the meeting data says lots are due November 6, and only viewed on November 20', () => {
  const meetings = JSON.parse(read('data/meetings/meetings.json'));
  const list = Array.isArray(meetings) ? meetings : meetings.meetings;
  const byId = Object.fromEntries(list.map((m) => [m.id, m]));
  const text = (m) => JSON.stringify(m);
  assert.match(text(byId['2026-11-06']), /Blue-Chip Auction lots due/);
  assert.doesNotMatch(byId['2026-11-20'].title, /Verification/);
  assert.match(text(byId['2026-12-11']), /November 7/);
});

test('the lot list is a real PDF that the site deploys', () => {
  const bytes = fs.readFileSync(path.join(ROOT, LOT_LIST));
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.match(bytes.subarray(-32).toString('latin1'), /%%EOF\s*$/);
  assert.ok(deployableFiles(ROOT).has(LOT_LIST), `${LOT_LIST} is not deployed`);
});

// Each text object (BT ... ET) of the lot list: where it starts on the page and
// what it says. Jim's Excel export places text with "1 0 0 1 x y Tm"; a
// rewritten file may use "x y Td" or "TD" instead. Both are read.
async function lotListText() {
  const doc = await PDFDocument.load(fs.readFileSync(path.join(ROOT, LOT_LIST)));
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray
      ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
    const ops = streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')).join('\n');
    return [...ops.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)].map(([, body]) => {
      const at = /(-?[\d.]+)\s+-?[\d.]+\s+-?[\d.]+\s+-?[\d.]+\s+(-?[\d.]+)\s+(-?[\d.]+)\s+Tm|(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]\b/.exec(body);
      const text = [...body.matchAll(/\(((?:[^()\\]|\\.)*)\)/g)].map((m) => m[1]).join('');
      return { x: at ? Number(at[2] ?? at[4]) : NaN, text };
    });
  });
}

// The Consignor column was the last one, right of the grid line at x = 695.4.
// Nothing may be written there now except the "Page N of 3" footer, and no
// header may name the column. The names themselves are not listed here: this
// repository is public.
test('the lot list carries no consignor names (Jim, 2026-12-05)', async () => {
  const pages = await lotListText();
  assert.ok(pages.length >= 1);
  pages.forEach((blocks, i) => {
    // Control: the parser reads the table, so an empty result cannot pass.
    assert.ok(blocks.some((b) => b.text === 'Notes'), `page ${i + 1}: no Notes header found`);
    assert.ok(blocks.filter((b) => /^\$[\d,]+\.\d\d$/.test(b.text)).length >= 10, `page ${i + 1}: too few prices read`);
    assert.ok(blocks.every((b) => Number.isFinite(b.x)), `page ${i + 1}: a text object has no position`);
    assert.equal(blocks.filter((b) => b.text === 'Consignor').length, 0, `page ${i + 1}: Consignor header`);
    const right = blocks.filter((b) => b.x > 695.4).map((b) => b.text);
    // A count, not the text: a failure log must not print the names either.
    const names = right.filter((t) => !/^Page \d+ of \d+$/.test(t)).length;
    assert.equal(names, 0, `page ${i + 1}: ${names} text objects in the Consignor column`);
  });
});

// The page tree is not the whole file: an incremental save keeps the old,
// unreferenced content (names included) in the bytes. So the file must be a
// single revision, and no stream anywhere in it may carry the header.
test('the lot list keeps no earlier revision or stray Consignor text', () => {
  const raw = fs.readFileSync(path.join(ROOT, LOT_LIST));
  const latin = raw.toString('latin1');
  // An incremental save chains its trailer to the previous one with /Prev.
  assert.doesNotMatch(latin, /\/Prev\s+\d+/, 'an earlier revision is kept (incremental save)');
  assert.doesNotMatch(latin, /Consignor/, 'uncompressed Consignor text');
  let streams = 0;
  for (const m of latin.matchAll(/(?<!end)stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    let body;
    try { body = zlib.inflateSync(raw.subarray(start, end)).toString('latin1'); } catch { continue; }
    streams += 1;
    const strings = [...body.matchAll(/\(((?:[^()\\]|\\.)*)\)/g)].map((s) => s[1]).join('');
    assert.doesNotMatch(strings, /Consignor/, 'a stream still carries the Consignor header');
  }
  assert.ok(streams >= 3, `only ${streams} streams inflated`);
});

test('the announcement page links the lot list where members preview the lots', () => {
  const html = read(PAGE);
  const at = html.indexOf('Preview the lots</h3>');
  assert.ok(at > 0, 'no "Preview the lots" card');
  const card = html.slice(at, html.indexOf('</div>', at));
  assert.ok(hrefs(card).includes(LOT_LIST), 'the preview card does not link the lot list');
  assert.match(card, /PDF/, 'the link does not say it opens a PDF');
  // Every lot-list link opens a new tab, and says so to screen readers.
  for (const rel of [PAGE, 'index.html']) {
    for (const tag of read(rel).matchAll(new RegExp(`<a\\b[^>]*href="${LOT_LIST}"[^>]*>[\\s\\S]*?</a>`, 'g'))) {
      assert.match(tag[0], /opens in a new tab/, `${rel}: ${tag[0].slice(0, 80)}`);
    }
  }
  // The list has been sent, so the page no longer promises it.
  assert.doesNotMatch(html, /will be emailed/);
});

test('the Club News card links the lot list', () => {
  const html = read('index.html');
  const card = html.indexOf('SAPA Annual Blue-Chip Auction</h3>');
  assert.ok(card > 0, 'no Club News auction card');
  assert.ok(hrefs(html.slice(card, html.indexOf('</div>', card))).includes(LOT_LIST), 'the Club News card does not link the lot list');
});

// Lots closed on November 6 and the list is posted: every place a member
// reads about the auction must say so, not still ask for lots or promise
// a list by email (the meeting cards, modal, calendar files and search all
// read meetings.json and the .ics files, not the page).
test('the meeting data and calendar files point to the posted list, not to submitting lots', () => {
  const list = JSON.parse(read('data/meetings/meetings.json'));
  const meetings = Array.isArray(list) ? list : list.meetings;
  const auction = JSON.stringify(meetings.find((m) => m.id === '2026-12-11'));
  for (const [rel, text] of [['meetings.json 2026-12-11', auction],
    ['data/calendar/2026-12-11-meeting.ics', read('data/calendar/2026-12-11-meeting.ics')],
    ['public/sapa-q4-2026-meetings.ics', read('public/sapa-q4-2026-meetings.ics')]]) {
    assert.match(text, /lot list is posted/i, rel);
    assert.doesNotMatch(text, /will be emailed|may submit|will still be accepted|\bare accepted\b|closed (?:on|at) (?:the )?November 6|Verified lots on display/i, rel);
  }
});

test('the page no longer asks for lots or promises what it does not have', () => {
  const html = read(PAGE).replace(/\s+/g, ' ');
  assert.doesNotMatch(html, /Last meeting to submit|Submit all items|will still be accepted|posted here|Verified lots on display at both|closed on November 6/);
  assert.match(html, /Lot submissions are now closed/);
  // The homepage's newsletter highlights link the update too.
  assert.doesNotMatch(read('index.html'), /lots are now due/i);
});

test('the lot count is not typed by hand where it would drift from the PDF', () => {
  // "up to 15 lots" is the submission rule, not a count of the list.
  for (const rel of [PAGE, 'index.html']) {
    assert.doesNotMatch(read(rel), /PDF, \d+ pages?/, rel);
    const counts = [...read(rel).replace(/<[^>]+>/g, '').matchAll(/(?<!up to )\b\d+ lots\b/gi)];
    assert.deepEqual(counts.map((m) => m[0]), [], rel);
  }
});
