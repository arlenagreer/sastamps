/**
 * worker/src/notify.js: owner notices sent through Cloudflare Email Sending.
 * The EmailMessage constructor is injected, so this never imports
 * cloudflare:email. Addresses are example.* only: the repo is public.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNotice,
  buildMime,
  encodeHeader,
  notifyOwner,
  SENDER
} from '../worker/src/notify.js';

class FakeEmailMessage {
  constructor(from, to, raw) {
    this.from = from;
    this.to = to;
    this.raw = raw;
  }
}

function fakeEnv({ reject = false, to = 'owner@example.com' } = {}) {
  const sent = [];
  return {
    sent,
    NOTIFY_TO: to,
    NOTIFY: {
      async send(message) {
        if (reject) {throw new Error('destination not verified');}
        sent.push(message);
      }
    }
  };
}

const headersOf = (raw) => raw.split('\r\n\r\n')[0];
const bodyOf = (raw) => raw.slice(raw.indexOf('\r\n\r\n') + 4);

// ── buildNotice (announcements, release 2) ──────────────────────────────────

test('buildNotice: the subject names the actor and the action', () => {
  const item = { headline: 'Spring bourse', show_from: '2027-03-01', show_until: '2027-03-15' };
  const n = buildNotice({ action: 'publish', actor: 'editor@example.org', item, siteUrl: 'https://www.sastamps.org' });
  assert.equal(n.subject, 'SAPA site: editor@example.org published "Spring bourse"');
  assert.match(n.text, /Spring bourse/);
  assert.match(n.text, /2027-03-01/);
  assert.match(n.text, /2027-03-15/);
  assert.equal(buildNotice({ action: 'edit', actor: 'a@example.org', item }).subject, 'SAPA site: a@example.org edited "Spring bourse"');
  assert.equal(buildNotice({ action: 'takedown', actor: 'a@example.org', item }).subject, 'SAPA site: a@example.org took down "Spring bourse"');
});

test('buildNotice: the details link appears only when there is one', () => {
  const base = { headline: 'Auction', show_from: '2027-01-01', show_until: '2027-01-02' };
  const without = buildNotice({ action: 'publish', actor: 'a@example.org', item: base, siteUrl: 'https://www.sastamps.org' });
  assert.doesNotMatch(without.text, /https:\/\//);
  const withLink = buildNotice({ action: 'publish', actor: 'a@example.org', item: { ...base, details_url: '/announcements/auction' }, siteUrl: 'https://www.sastamps.org' });
  assert.match(withLink.text, /https:\/\/www\.sastamps\.org\/announcements\/auction/);
});

test('a headline containing \\r\\nBcc: x@y produces a subject with no line break', () => {
  const item = { headline: 'Hi\r\nBcc: x@example.net', show_from: '2027-01-01', show_until: '2027-01-02' };
  const n = buildNotice({ action: 'publish', actor: 'a@example.org', item });
  assert.doesNotMatch(n.subject, /[\r\n]/);
  const raw = buildMime({ to: 'owner@example.com', subject: n.subject, text: n.text });
  const headerLines = headersOf(raw).split('\r\n');
  assert.ok(!headerLines.some((l) => /^bcc:/i.test(l)), 'no Bcc header line');
});

// ── encodeHeader ────────────────────────────────────────────────────────────

test('encodeHeader: ASCII passes through, CR/LF are stripped', () => {
  assert.equal(encodeHeader('Plain subject'), 'Plain subject');
  assert.equal(encodeHeader('a\r\nb\nc\rd'), 'a b c d');
});

test('encodeHeader: non-ASCII becomes RFC 2047 UTF-8 encoded-words that round-trip', () => {
  const value = 'SAPA RSVP: Meeting — José Müller (+1 guest) ✉️ '.repeat(3);
  const encoded = encodeHeader(value);
  assert.doesNotMatch(encoded, /[^\x20-\x7e\r\n\t]/, 'only printable ASCII');
  const words = encoded.split('\r\n ');
  for (const w of words) {
    assert.match(w, /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    assert.ok(w.length <= 75, `encoded-word too long: ${w.length}`);
  }
  const decoded = words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
  assert.equal(decoded, value);
});

// ── buildMime ───────────────────────────────────────────────────────────────

test('buildMime: CRLF lines, required headers, fixed sender, Reply-To', () => {
  const raw = buildMime({
    to: 'owner@example.com',
    replyTo: 'visitor@example.org',
    subject: 'SAPA website: General Inquiry (from Ann)',
    text: 'line one\nline two',
    date: new Date('2026-12-06T18:00:00Z'),
    messageId: '<abc@sastamps.org>'
  });
  assert.doesNotMatch(raw.replace(/\r\n/g, ''), /[\r\n]/, 'every line ends in CRLF');
  const h = headersOf(raw);
  assert.match(h, /^From: "SAPA website" <noreply@sastamps\.org>$/m);
  assert.match(h, /^To: owner@example\.com$/m);
  assert.match(h, /^Reply-To: visitor@example\.org$/m);
  assert.match(h, /^Subject: SAPA website: General Inquiry \(from Ann\)$/m);
  assert.match(h, /^Date: Sun, 06 Dec 2026 18:00:00 \+0000$/m);
  assert.match(h, /^Message-ID: <abc@sastamps\.org>$/m);
  assert.match(h, /^MIME-Version: 1\.0$/m);
  assert.match(h, /^Content-Type: text\/plain; charset=utf-8$/m);
  assert.equal(bodyOf(raw), 'line one\r\nline two\r\n');
});

test('buildMime: a default Message-ID and Date are generated', () => {
  const h = headersOf(buildMime({ to: 'owner@example.com', subject: 's', text: 't' }));
  assert.match(h, /^Message-ID: <[^@\s]+@sastamps\.org>$/m);
  assert.match(h, /^Date: \w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} \+0000$/m);
});

test('buildMime: a non-ASCII body is base64 and decodes to the text', () => {
  const text = 'Señora Peña wrote:\nÇa va? 🙂';
  const raw = buildMime({ to: 'owner@example.com', subject: 's', text });
  assert.match(headersOf(raw), /^Content-Transfer-Encoding: base64$/m);
  const body = bodyOf(raw);
  for (const line of body.split('\r\n')) {assert.ok(line.length <= 76);}
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), text.replace(/\n/g, '\r\n'));
});

test('buildMime: a line over 998 characters is base64 too', () => {
  const raw = buildMime({ to: 'owner@example.com', subject: 's', text: 'x'.repeat(2000) });
  assert.match(headersOf(raw), /^Content-Transfer-Encoding: base64$/m);
});

test('buildMime: header injection through replyTo or to is impossible', () => {
  const raw = buildMime({ to: 'owner@example.com\r\nBcc: x@example.net', replyTo: 'v@example.org\r\nBcc: y@example.net', subject: 's', text: 't' });
  const lines = headersOf(raw).split('\r\n');
  assert.ok(!lines.some((l) => /^bcc:/i.test(l)));
});

// ── notifyOwner ─────────────────────────────────────────────────────────────

test('notifyOwner: sends one message from the fixed sender to NOTIFY_TO', async () => {
  const env = fakeEnv();
  const result = await notifyOwner(env, { subject: 'Hello', text: 'Body', replyTo: 'v@example.org' }, () => {}, { EmailMessage: FakeEmailMessage });
  assert.deepEqual(result, { ok: true });
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].from, SENDER.address);
  assert.equal(env.sent[0].from, 'noreply@sastamps.org');
  assert.equal(env.sent[0].to, 'owner@example.com');
  assert.match(env.sent[0].raw, /^Reply-To: v@example\.org$/m);
});

test('notifyOwner: a rejecting send never throws; it calls onError and returns the error', async () => {
  const env = fakeEnv({ reject: true });
  const errors = [];
  const result = await notifyOwner(env, { subject: 'Hello', text: 'Body' }, (m) => errors.push(m), { EmailMessage: FakeEmailMessage });
  assert.equal(result.ok, false);
  assert.match(result.error, /destination not verified/);
  assert.deepEqual(errors, [result.error]);
});

test('notifyOwner: a missing NOTIFY_TO or binding is a reported failure, not a throw', async () => {
  const errors = [];
  const noTo = await notifyOwner(fakeEnv({ to: '' }), { subject: 's', text: 't' }, (m) => errors.push(m), { EmailMessage: FakeEmailMessage });
  assert.equal(noTo.ok, false);
  assert.match(noTo.error, /NOTIFY_TO/);
  const noBinding = await notifyOwner({ NOTIFY_TO: 'owner@example.com' }, { subject: 's', text: 't' }, (m) => errors.push(m), { EmailMessage: FakeEmailMessage });
  assert.equal(noBinding.ok, false);
  assert.equal(errors.length, 2);
});

test('notifyOwner: an onError sink that itself throws is contained', async () => {
  const result = await notifyOwner(fakeEnv({ reject: true }), { subject: 's', text: 't' }, () => { throw new Error('sink broke'); }, { EmailMessage: FakeEmailMessage });
  assert.equal(result.ok, false);
});

test('buildMime: control characters (NUL, ESC) in an ASCII body force base64', () => {
  for (const text of ['a\u0000b', 'esc\u001b[31m', 'bell\u0007', 'del\u007f']) {
    const raw = buildMime({ to: 'owner@example.com', subject: 's', text });
    assert.match(headersOf(raw), /^Content-Transfer-Encoding: base64$/m, JSON.stringify(text));
    assert.equal(Buffer.from(bodyOf(raw).replace(/\r\n/g, ''), 'base64').toString('utf8'), text);
  }
  // tabs stay 7bit
  assert.match(headersOf(buildMime({ to: 'owner@example.com', subject: 's', text: 'a\tb' })), /^Content-Transfer-Encoding: 7bit$/m);
});

test('buildMime: a non-ASCII Reply-To is left out rather than sent raw', () => {
  const raw = buildMime({ to: 'owner@example.com', replyTo: 'josé@example.org', subject: 's', text: 't' });
  assert.doesNotMatch(headersOf(raw), /^Reply-To:/m);
});
