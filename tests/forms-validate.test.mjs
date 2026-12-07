/**
 * worker/src/forms/validate.js: server-side validation of the contact form
 * and the meeting RSVP, whatever the page did. Spec:
 * docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateContact,
  validateRsvp,
  isBareEmail,
  formatLongDate,
  meetingLabel,
  CONTACT_SUBJECTS,
  MAX_GUESTS,
  NOTE_MAX
} from '../worker/src/forms/validate.js';
import { formatLongDate as pageFormatLongDate } from '../js/utils/meeting-calendar.js';

const MEETINGS = [
  { id: '2027-01-08', date: '2027-01-08', title: 'Regular Meeting' },
  { id: '2027-01-22', date: '2027-01-22', title: 'Auction Night' },
  { id: '2026-12-25', date: '2026-12-25', title: 'No Meeting - Christmas', cancelled: true }
];

const contact = (over = {}) => ({
  name: 'Ann Collector',
  email: 'ann@example.org',
  phone: '(210) 555-0123',
  subject: 'General Inquiry',
  message: 'Hello, when is the next meeting?',
  ...over
});

const rsvp = (over = {}) => ({
  name: 'Bob Philatelist',
  email: 'bob@example.org',
  guests: '2',
  meeting: '2027-01-08',
  note: 'Bringing my album',
  ...over
});

// ── contact ─────────────────────────────────────────────────────────────────

test('a valid contact message is ok and clean holds exactly the allowlist', () => {
  const r = validateContact(contact());
  assert.equal(r.ok, true);
  assert.equal(r.spam, false);
  assert.deepEqual(Object.keys(r.clean).sort(), ['email', 'message', 'name', 'phone', 'subject']);
  assert.deepEqual(r.errors, {});
});

test('contact: values are trimmed', () => {
  const r = validateContact(contact({ name: '  Ann  ', email: ' ann@example.org ' }));
  assert.equal(r.clean.name, 'Ann');
  assert.equal(r.clean.email, 'ann@example.org');
});

test('contact name: 1 to 100 characters', () => {
  assert.equal(validateContact(contact({ name: '' })).ok, false);
  assert.equal(validateContact(contact({ name: '   ' })).ok, false);
  assert.equal(validateContact(contact({ name: 'A' })).ok, true);
  assert.equal(validateContact(contact({ name: 'x'.repeat(100) })).ok, true);
  const long = validateContact(contact({ name: 'x'.repeat(101) }));
  assert.equal(long.ok, false);
  assert.ok(long.errors.name);
});

test('contact email: required, a bare address, at most 200 characters', () => {
  assert.equal(validateContact(contact({ email: '' })).ok, false);
  const local = 'a'.repeat(188);
  assert.equal(validateContact(contact({ email: `${local}@example.org` })).ok, true); // 200
  assert.equal(validateContact(contact({ email: `${local}a@example.org` })).ok, false); // 201
});

test('contact phone: optional, at most 30 characters', () => {
  assert.equal(validateContact(contact({ phone: '' })).ok, true);
  const { phone: _p, ...noPhone } = contact();
  const r = validateContact(noPhone);
  assert.equal(r.ok, true);
  assert.equal(r.clean.phone, '');
  assert.equal(validateContact(contact({ phone: '1'.repeat(30) })).ok, true);
  assert.equal(validateContact(contact({ phone: '1'.repeat(31) })).ok, false);
});

test('contact subject: must be one of the page\'s <select> options', () => {
  const html = readFileSync(new URL('../contact.html', import.meta.url), 'utf8');
  const select = html.match(/<select id="subject"[\s\S]*?<\/select>/)[0];
  const options = [...select.matchAll(/<option value="([^"]+)">/g)].map((m) => m[1]);
  assert.deepEqual([...CONTACT_SUBJECTS], options);
  for (const s of options) {assert.equal(validateContact(contact({ subject: s })).ok, true, s);}
  assert.equal(validateContact(contact({ subject: '' })).ok, false);
  assert.equal(validateContact(contact({ subject: 'Buy cheap pills' })).ok, false);
});

test('contact message: 1 to 5000 characters, newlines allowed', () => {
  assert.equal(validateContact(contact({ message: '' })).ok, false);
  assert.equal(validateContact(contact({ message: 'x' })).ok, true);
  assert.equal(validateContact(contact({ message: 'line 1\r\nline 2' })).ok, true);
  assert.equal(validateContact(contact({ message: 'x'.repeat(5000) })).ok, true);
  assert.equal(validateContact(contact({ message: 'x'.repeat(5001) })).ok, false);
});

test('CR and LF are rejected in every field that reaches a header', () => {
  for (const field of ['name', 'email', 'subject']) {
    for (const bad of ['\r', '\n', '\r\n']) {
      const r = validateContact(contact({ [field]: `Ann${bad}Bcc: x@example.net` }));
      assert.equal(r.ok, false, `${field} with ${JSON.stringify(bad)}`);
      assert.ok(r.errors[field], field);
    }
  }
  assert.equal(validateRsvp(rsvp({ name: 'Bob\r\nBcc: x@example.net' }), MEETINGS).ok, false);
  assert.equal(validateRsvp(rsvp({ email: 'bob@example.org\nBcc: x@example.net' }), MEETINGS).ok, false);
});

test('to, _cc, _replyto, bcc and other unknown fields never reach clean', () => {
  const extra = { to: 'x@example.net', _cc: 'y@example.net', _replyto: 'z@example.net', bcc: 'w@example.net', _subject: 'Injected', _next: 'https://evil.example', from: 'f@example.net' };
  const c = validateContact(contact(extra));
  assert.equal(c.ok, true);
  for (const k of Object.keys(extra)) {assert.ok(!(k in c.clean), k);}
  const r = validateRsvp(rsvp(extra), MEETINGS);
  assert.equal(r.ok, true);
  for (const k of Object.keys(extra)) {assert.ok(!(k in r.clean), k);}
});

test('a filled _honey gives {ok: true, spam: true}', () => {
  const c = validateContact(contact({ _honey: 'http://spam.example' }));
  assert.equal(c.ok, true);
  assert.equal(c.spam, true);
  const r = validateRsvp(rsvp({ _honey: 'x' }), MEETINGS);
  assert.equal(r.ok, true);
  assert.equal(r.spam, true);
  // even when the rest is junk: the bot gets the normal-looking reply
  assert.equal(validateContact({ _honey: 'x' }).spam, true);
  assert.equal(validateContact(contact({ _honey: '' })).spam, false);
});

// ── email rule ──────────────────────────────────────────────────────────────

test('isBareEmail: plain addresses pass', () => {
  for (const e of ['a@b.co', 'first.last+tag@example.org', 'x_y-z@mail.example.com']) {
    assert.equal(isBareEmail(e), true, e);
  }
});

test('a@b.org, c@d.org and "X" <a@b.org> are rejected, and the other forbidden shapes', () => {
  for (const e of [
    'a@b.org, c@d.org', 'a@b.org,c@d.org', 'a@b.org; c@d.org', '"X" <a@b.org>', 'X <a@b.org>', '<a@b.org>',
    'a b@c.org', 'a@b@c.org', 'plain', 'a@', '@b.org', 'a@b', '"a"@b.org', "a'b@c.org", 'a@b.org\tc',
    'a@-b.org', 'a@b..org'
  ]) {
    assert.equal(isBareEmail(e), false, e);
    assert.equal(validateContact(contact({ email: e })).ok, false, e);
  }
});

// ── rsvp ────────────────────────────────────────────────────────────────────

test('a valid RSVP is ok; clean carries the meeting it matched', () => {
  const r = validateRsvp(rsvp(), MEETINGS);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.clean).sort(), ['email', 'guests', 'meeting', 'meeting_date', 'meeting_id', 'meeting_title', 'name', 'note']);
  assert.equal(r.clean.guests, 2);
  assert.equal(r.clean.meeting_id, '2027-01-08');
  assert.equal(r.clean.meeting, 'Regular Meeting, Friday, January 8, 2027');
});

test('RSVP meeting: matched by id or by the label today\'s page sends', () => {
  const byLabel = validateRsvp(rsvp({ meeting: 'Auction Night, Friday, January 22, 2027' }), MEETINGS);
  assert.equal(byLabel.ok, true);
  assert.equal(byLabel.clean.meeting_id, '2027-01-22');
});

test('RSVP meeting: unknown, missing or cancelled meetings are rejected', () => {
  for (const m of ['', '2030-01-01', 'Regular Meeting, Saturday, January 8, 2027', '2026-12-25']) {
    const r = validateRsvp(rsvp({ meeting: m }), MEETINGS);
    assert.equal(r.ok, false, m);
    assert.ok(r.errors.meeting, m);
  }
  assert.equal(validateRsvp(rsvp(), []).ok, false);
});

test('RSVP guests: 0 to the page\'s maximum, whole numbers only; missing means 0', () => {
  assert.equal(MAX_GUESTS, 9);
  assert.equal(validateRsvp(rsvp({ guests: '0' }), MEETINGS).ok, true);
  assert.equal(validateRsvp(rsvp({ guests: '9' }), MEETINGS).ok, true);
  const { guests: _g, ...noGuests } = rsvp();
  assert.equal(validateRsvp(noGuests, MEETINGS).clean.guests, 0);
  for (const g of ['10', '-1', '1.5', 'two', '1e1', ' 3x']) {
    assert.equal(validateRsvp(rsvp({ guests: g }), MEETINGS).ok, false, g);
  }
});

test('RSVP note: optional, at most the page\'s NOTE_MAX', () => {
  assert.equal(NOTE_MAX, 500);
  assert.equal(validateRsvp(rsvp({ note: '' }), MEETINGS).ok, true);
  assert.equal(validateRsvp(rsvp({ note: 'x'.repeat(500) }), MEETINGS).ok, true);
  assert.equal(validateRsvp(rsvp({ note: 'x'.repeat(501) }), MEETINGS).ok, false);
});

test('RSVP name and email follow the contact rules', () => {
  assert.equal(validateRsvp(rsvp({ name: '' }), MEETINGS).ok, false);
  assert.equal(validateRsvp(rsvp({ name: 'x'.repeat(101) }), MEETINGS).ok, false);
  assert.equal(validateRsvp(rsvp({ email: '"X" <a@b.org>' }), MEETINGS).ok, false);
});

test('the page\'s MAX_GUESTS and NOTE_MAX match the server\'s', () => {
  const src = readFileSync(new URL('../js/modules/rsvp-dialog.js', import.meta.url), 'utf8');
  assert.equal(Number(src.match(/const MAX_GUESTS = (\d+);/)[1]), MAX_GUESTS);
  assert.equal(Number(src.match(/const NOTE_MAX = (\d+);/)[1]), NOTE_MAX);
});

test('formatLongDate matches the page\'s for every meeting in meetings.json', () => {
  const { meetings } = JSON.parse(readFileSync(new URL('../data/meetings/meetings.json', import.meta.url), 'utf8'));
  assert.ok(meetings.length > 0);
  for (const m of meetings) {
    assert.equal(formatLongDate(m.date), pageFormatLongDate(m.date), m.date);
    assert.equal(meetingLabel(m), `${m.title}, ${pageFormatLongDate(m.date)}`);
  }
});

test('an email must be ASCII only', () => {
  for (const e of ['josé@example.org', 'ann@exämple.org', 'a\u00a0b@example.org', 'ann@example.org\u200b']) {
    assert.equal(isBareEmail(e), false, e);
    assert.equal(validateContact(contact({ email: e })).ok, false, e);
  }
});

test('message and note: C0 controls stripped except newline and tab; CRLF becomes LF', () => {
  const c = validateContact(contact({ message: 'a\u0000b\r\nc\rd\te\u0007f\u001bg\u007fh' }));
  assert.equal(c.ok, true);
  assert.equal(c.clean.message, 'ab\nc\nd\tefgh');
  const r = validateRsvp(rsvp({ note: 'x\u0000y\r\nz' }), MEETINGS);
  assert.equal(r.clean.note, 'xy\nz');
  // a message of nothing but controls is empty
  assert.equal(validateContact(contact({ message: '\u0000\u0001' })).ok, false);
});

test('RSVP: a meeting before today (as given) is refused; today and later pass', () => {
  assert.equal(validateRsvp(rsvp(), MEETINGS, '2027-01-08').ok, true, 'meeting day');
  assert.equal(validateRsvp(rsvp(), MEETINGS, '2027-01-07').ok, true);
  const past = validateRsvp(rsvp(), MEETINGS, '2027-01-09');
  assert.equal(past.ok, false);
  assert.ok(past.errors.meeting);
});
