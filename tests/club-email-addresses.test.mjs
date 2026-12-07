/**
 * The site shows the club's own forwarding addresses (Cloudflare Email
 * Routing on sastamps.org), never a member's personal mailbox:
 *   info@sastamps.org   - general club contact (forwards to the Vice President)
 *   editor@sastamps.org - the newsletter editor
 * The two personal addresses they replaced must not come back through a page,
 * the meeting data, a script, or the membership application.
 *
 * The contact form's FormSubmit recipient is a separate thing (a relay
 * endpoint, not an address shown to visitors) and is not checked here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import { sourceHash } from '../scripts/membership-application/source-hash.mjs';

const require = createRequire(import.meta.url);
const { deployableFiles, sitePages } = require('../scripts/lib/site');

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const RETIRED = ['loz33@hotmail.com', 'jsdurham4@gmail.com'];
const TEMPLATE = 'scripts/membership-application/application.html';
const APPLICATION_PDF = 'downloads/SAPA_membership_application.pdf';
const TEXT = /\.(html|json|js|mjs|ics|xml|txt|webmanifest|md)$/i;

// Every text source a visitor can be served, plus the docs that tell people
// where to write.
function sources() {
  const deployable = deployableFiles(ROOT);
  const files = new Set(sitePages(ROOT, deployable));
  for (const rel of deployable) {
    if (/^(data|public|js)\//.test(rel) && TEXT.test(rel)) files.add(rel);
  }
  for (const rel of [TEMPLATE, 'sw.js', 'robots.txt', 'site.webmanifest',
    'README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'docs/USER-GUIDE.md']) {
    if (deployable.has(rel)) files.add(rel);
  }
  return [...files];
}

test('no source names a member\'s personal email address', () => {
  const files = sources();
  // Control: the scan reaches the pages, the meeting data and the scripts.
  for (const must of ['contact.html', 'newsletter.html', 'data/meetings/meetings.json', 'js/config/form-relay.js', TEMPLATE]) {
    assert.ok(files.includes(must), `scan includes ${must}`);
  }
  assert.ok(files.length > 50, `scanned ${files.length} files`);
  const hits = [];
  for (const rel of files) {
    const text = read(rel);
    for (const address of RETIRED) {
      if (text.includes(address)) hits.push(`${rel}: ${address}`);
    }
  }
  assert.deepEqual(hits, []);
});

test('contact.html shows info@sastamps.org; newsletter.html shows editor@sastamps.org', () => {
  const contact = read('contact.html');
  assert.match(contact, /href="mailto:info@sastamps\.org"/);
  assert.ok(contact.includes('>info@sastamps.org<'), 'visible text on contact.html');
  const newsletter = read('newsletter.html');
  assert.match(newsletter, /href="mailto:editor@sastamps\.org"/);
  assert.ok(newsletter.includes('>editor@sastamps.org<'), 'visible text on newsletter.html');
});

test('meeting contacts use the club address and keep the officers\' names', () => {
  const { meetings } = JSON.parse(read('data/meetings/meetings.json'));
  const contacts = meetings.map((m) => m.contact).filter(Boolean);
  assert.ok(contacts.length > 70, `${contacts.length} meeting contacts`);
  assert.equal(contacts.filter((c) => c.email !== 'info@sastamps.org').length, 0);
  assert.ok(contacts.filter((c) => c.name === 'Al Lozano, Vice President').length > 70);
});

test('the club address is the one visitors are told to write to when a send fails', async () => {
  const { CLUB_EMAIL } = await import('../js/config/form-relay.js');
  assert.equal(CLUB_EMAIL, 'info@sastamps.org');
});

// The PDF's text is glyph-encoded, so it is checked through its template: the
// PDF records the hash of the sources it was built from, and the template is
// scanned above.
test('the membership application PDF is built from the template that names info@sastamps.org', async () => {
  assert.ok(read(TEMPLATE).includes('info@sastamps.org'));
  const doc = await PDFDocument.load(fs.readFileSync(path.join(ROOT, APPLICATION_PDF)));
  assert.equal(doc.getSubject(), `source sha256 ${sourceHash(ROOT)}`, 'PDF rebuilt from the current template');
});
