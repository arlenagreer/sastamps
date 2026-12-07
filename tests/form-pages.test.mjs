/**
 * The page side of the forms cutover (plan Task 17). The repo is public, so
 * nothing written for it names a personal email address: the recipient is a
 * Worker secret, the checks and the browser lane use reserved example
 * domains, and the only address the pages give visitors is the club's
 * fallback, CLUB_EMAIL (js/config/form-relay.js).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLUB_EMAIL } from '../js/config/form-relay.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// Reserved for documentation (RFC 2606): example.com/.org/.net and the .example TLD.
const EXAMPLE = /@(?:[A-Za-z0-9-]+\.)*example(?:\.(?:com|org|net))?$/i;

for (const rel of [
  'scripts/check-site-build.js',
  'scripts/test-forms-journey.js',
  'js/modules/turnstile.js',
  'js/config/form-relay.js',
  'js/modules/rsvp-dialog.js',
  'js/pages/contact.js'
]) {
  test(`${rel} names no email address but example ones and the club's fallback`, () => {
    const found = (read(rel).match(ADDRESS) || []).filter((a) => !EXAMPLE.test(a) && a !== CLUB_EMAIL);
    assert.deepEqual(found, []);
  });
}

test('no page, script or bundle source still posts to FormSubmit', () => {
  for (const rel of ['contact.html', 'meetings.html', 'js/config/form-relay.js', 'js/pages/contact.js', 'js/modules/rsvp-dialog.js']) {
    assert.ok(!read(rel).includes('formsubmit.co'), `${rel} still names formsubmit.co`);
  }
});

test('the RSVP dialog sends the meeting by id and no FormSubmit-only field', () => {
  const src = read('js/modules/rsvp-dialog.js');
  assert.match(src, /meeting: meeting\.id/);
  for (const field of ['_subject', '_template', '_captcha']) {
    assert.ok(!src.includes(field), `rsvp-dialog.js still sends ${field}`);
  }
  assert.match(src, /We keep your reply for up to 90 days so it can\\'t get lost, then delete it\./);
});

test('contact.html caps each field at the handler\'s limit (worker/src/forms/validate.js)', () => {
  const html = read('contact.html');
  for (const [id, max] of [['name', 100], ['email', 200], ['phone', 30]]) {
    const tag = (html.match(new RegExp(`<input[^>]*\\bid="${id}"[^>]*>`)) || [''])[0];
    assert.match(tag, new RegExp(`maxlength="${max}"`), `#${id}`);
  }
});
