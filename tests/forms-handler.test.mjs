/**
 * worker/src/forms/handler.js: POST /api/contact and /api/rsvp, record before
 * send, and the daily cron (retry, digest, retention). D1 is real SQLite
 * (tests/lib/fake-d1.mjs); email, siteverify and assets are fakes. Offline.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './lib/fake-d1.mjs';
import { handleForm, runDaily, buildFormNotice, readBodyBounded, MAX_BODY, RETENTION_DAYS, CANDIDATE_LIMIT } from '../worker/src/forms/handler.js';
import worker from '../worker/src/index.js';

const SITE = 'https://www.sastamps.org';
const NOW = Date.UTC(2026, 11, 6, 18, 0, 0);
const MEETINGS = {
  meetings: [
    { id: '2027-01-08', date: '2027-01-08', title: 'Regular Meeting' },
    { id: '2026-12-25', date: '2026-12-25', title: 'No Meeting - Christmas', cancelled: true }
  ]
};

class FakeEmailMessage {
  constructor(from, to, raw) {
    Object.assign(this, { from, to, raw });
  }
}

function setup({ env: over = {}, sendFails = () => false, siteverify = true, now = NOW } = {}) {
  const sent = [];
  const siteverifyCalls = [];
  const env = {
    FORMS_ENABLED: 'true',
    SITE_ORIGIN: SITE,
    ENVIRONMENT: 'production',
    IP_SALT: 'salt',
    TURNSTILE_SECRET: 'ts-secret',
    NOTIFY_TO: 'owner@example.com',
    DB: fakeD1(),
    NOTIFY: {
      async send(message) {
        if (sendFails(message)) {throw new Error('send rejected');}
        sent.push(message);
      }
    },
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        return path === '/data/meetings/meetings.json'
          ? new Response(JSON.stringify(MEETINGS), { headers: { 'content-type': 'application/json' } })
          : new Response('not found', { status: 404 });
      }
    },
    ...over
  };
  const deps = {
    EmailMessage: FakeEmailMessage,
    now: () => now,
    async fetch(url, init) {
      siteverifyCalls.push(String(url));
      const token = new URLSearchParams(await new Response(init.body).text()).get('response');
      return new Response(JSON.stringify({ success: siteverify && token === 'good-token', hostname: new URL(over.SITE_ORIGIN || SITE).hostname }));
    }
  };
  return { env, deps, sent, siteverifyCalls };
}

const CONTACT = {
  name: 'Ann Collector',
  email: 'ann@example.org',
  phone: '',
  subject: 'General Inquiry',
  message: 'When is the next meeting?',
  _honey: '',
  'cf-turnstile-response': 'good-token'
};

const RSVP = {
  name: 'Bob',
  email: 'bob@example.org',
  guests: '2',
  meeting: 'Regular Meeting, Friday, January 8, 2027',
  note: '',
  _honey: '',
  'cf-turnstile-response': 'good-token'
};

function request(path, fields, { headers = {}, method = 'POST', body } = {}) {
  return new Request(`${SITE}${path}`, {
    method,
    headers: {
      Origin: SITE,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'CF-Connecting-IP': '203.0.113.7',
      ...headers
    },
    body: method === 'GET' ? undefined : (body ?? new URLSearchParams(fields).toString())
  });
}

const contact = (t, fields = CONTACT, opts) => handleForm('contact', request('/api/contact', fields, opts), t.env, t.deps);
const rsvp = (t, fields = RSVP, opts) => handleForm('rsvp', request('/api/rsvp', fields, opts), t.env, t.deps);
const inserts = (t) => t.env.DB.calls.filter((sql) => /^INSERT INTO submissions/i.test(sql)).length;
const rawOf = (m) => m.raw;
const header = (raw, name) => (raw.match(new RegExp(`^${name}: (.*)$`, 'mi')) || [])[1];

// ── switch, method, size, origin ────────────────────────────────────────────

test('switch off: 404 and nothing touched', async () => {
  const t = setup({ env: { FORMS_ENABLED: 'false' } });
  const res = await contact(t);
  assert.equal(res.status, 404);
  assert.equal(t.env.DB.calls.length, 0);
  assert.equal(t.siteverifyCalls.length, 0);
});

test('index.js: with FORMS_ENABLED "false" both endpoints are 404 and never reach assets', async () => {
  const t = setup({ env: { FORMS_ENABLED: 'false' } });
  let assetCalls = 0;
  const env = { ...t.env, ASSETS: { fetch: async () => { assetCalls++; return new Response('x'); } } };
  for (const path of ['/api/contact', '/api/rsvp']) {
    const res = await worker.fetch(request(path, CONTACT), env);
    assert.equal(res.status, 404, path);
  }
  assert.equal(assetCalls, 0);
});

test('only POST is routed: anything else is 405', async () => {
  const t = setup();
  const res = await handleForm('contact', request('/api/contact', null, { method: 'GET' }), t.env, t.deps);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'POST');
});

test('a body over 16 KB is refused before parsing', async () => {
  assert.equal(MAX_BODY, 16 * 1024);
  const t = setup();
  const big = await contact(t, { ...CONTACT, message: 'x'.repeat(MAX_BODY) });
  assert.equal(big.status, 413);
  const declared = await contact(t, CONTACT, { headers: { 'Content-Length': String(MAX_BODY + 1) } });
  assert.equal(declared.status, 413);
  assert.equal(inserts(t), 0);
});

// A body that would yield `chunks` chunks of `size` bytes, counting pulls.
function countingStream(chunks, size, fill = 0x61) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream({
    pull(controller) {
      if (state.pulled >= chunks) {
        controller.close();
        return;
      }
      state.pulled++;
      controller.enqueue(new Uint8Array(size).fill(fill));
    },
    cancel() {
      state.cancelled = true;
    }
  }, { highWaterMark: 0 });
  return { stream, state };
}

const streamed = (stream) => new Request(`${SITE}/api/contact`, {
  method: 'POST',
  duplex: 'half',
  headers: { Origin: SITE, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': '203.0.113.7' },
  body: stream
});

test('readBodyBounded: stops and cancels as soon as the body passes MAX_BODY', async () => {
  const { stream, state } = countingStream(1000, 1024); // would be ~1 MB
  const req = streamed(stream);
  assert.equal(req.headers.get('Content-Length'), null);
  assert.equal(await readBodyBounded(req, MAX_BODY), null);
  assert.ok(state.cancelled, 'reader cancelled');
  assert.ok(state.pulled <= 20, `pulled ${state.pulled} of 1000 chunks`);
});

test('readBodyBounded: exactly MAX_BODY bytes is read whole', async () => {
  const { stream } = countingStream(16, 1024);
  const bytes = await readBodyBounded(streamed(stream), MAX_BODY);
  assert.equal(bytes.byteLength, MAX_BODY);
});

test('a streamed body of MAX_BODY + 1 bytes with no Content-Length gets 413, read no further', async () => {
  const t = setup();
  const { stream, state } = countingStream(1000, MAX_BODY + 1);
  const res = await handleForm('contact', streamed(stream), t.env, t.deps);
  assert.equal(res.status, 413);
  assert.ok(state.cancelled, 'reader cancelled');
  assert.equal(state.pulled, 1, 'only the first chunk was pulled');
  assert.equal(inserts(t), 0);
});

test('a streamed body of exactly MAX_BODY with no Content-Length is not refused for size', async () => {
  const t = setup();
  const base = new URLSearchParams(CONTACT).toString();
  const body = new TextEncoder().encode(`${base}&pad=${'x'.repeat(MAX_BODY - base.length - 5)}`);
  assert.equal(body.byteLength, MAX_BODY);
  const stream = new ReadableStream({ start(c) { c.enqueue(body); c.close(); } });
  const res = await handleForm('contact', streamed(stream), t.env, t.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: 'true' });
});

test('a foreign Origin is refused, with no D1 or siteverify call', async () => {
  const t = setup();
  const res = await contact(t, CONTACT, { headers: { Origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).success, 'false');
  assert.equal(t.env.DB.calls.length, 0);
  assert.equal(t.siteverifyCalls.length, 0);
});

test('a flood blocked by checkRate makes no siteverify or D1 insert call', async () => {
  const t = setup();
  for (let i = 0; i < 5; i++) {assert.equal((await contact(t)).status, 200, `post ${i + 1}`);}
  const before = { sv: t.siteverifyCalls.length, ins: inserts(t), sent: t.sent.length };
  for (let i = 0; i < 20; i++) {
    const res = await contact(t);
    assert.equal(res.status, 429);
    assert.equal((await res.json()).success, 'false');
  }
  assert.equal(t.siteverifyCalls.length, before.sv);
  assert.equal(inserts(t), before.ins);
  assert.equal(t.sent.length, before.sent);
});

test('a JSON body is not accepted (415), nothing stored', async () => {
  const t = setup();
  const res = await contact(t, null, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(CONTACT) });
  assert.equal(res.status, 415);
  assert.equal(inserts(t), 0);
});

// ── validation, honeypot, Turnstile ─────────────────────────────────────────

test('invalid fields: 400 success "false", nothing stored or sent', async () => {
  const t = setup();
  const res = await contact(t, { ...CONTACT, email: '"X" <a@example.org>' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.success, 'false');
  assert.ok(body.message);
  assert.equal(inserts(t), 0);
  assert.equal(t.sent.length, 0);
});

test('honeypot: a success reply, no Turnstile call, no insert, no send', async () => {
  const t = setup();
  const res = await contact(t, { ...CONTACT, _honey: 'http://spam.example' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: 'true' });
  assert.equal(t.siteverifyCalls.length, 0);
  assert.equal(inserts(t), 0);
  assert.equal(t.sent.length, 0);
});

test('Turnstile: a missing or invalid token is refused; nothing stored', async () => {
  const t = setup();
  const { 'cf-turnstile-response': _drop, ...noToken } = CONTACT;
  const missing = await contact(t, noToken);
  assert.equal(missing.status, 403);
  const invalid = await contact(t, { ...CONTACT, 'cf-turnstile-response': 'bad-token' });
  assert.equal(invalid.status, 403);
  assert.equal((await invalid.json()).success, 'false');
  assert.equal(inserts(t), 0);
  assert.equal(t.sent.length, 0);
});

// ── record before send ──────────────────────────────────────────────────────

test('a resolving send leaves the row "sent" and replies success "true"', async () => {
  const t = setup();
  const res = await contact(t, { ...CONTACT, to: 'x@example.net', _replyto: 'y@example.net', _cc: 'z@example.net', _subject: 'Injected' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: 'true' });
  const [row] = t.env.DB.rows('submissions');
  assert.equal(row.kind, 'contact');
  assert.equal(row.email_status, 'sent');
  assert.equal(row.turnstile, 'pass');
  assert.equal(row.received_at, new Date(NOW).toISOString());
  assert.deepEqual(Object.keys(JSON.parse(row.fields)).sort(), ['email', 'message', 'name', 'phone', 'subject']);
  assert.equal(t.sent.length, 1);
  const raw = rawOf(t.sent[0]);
  assert.equal(t.sent[0].to, 'owner@example.com');
  assert.equal(t.sent[0].from, 'noreply@sastamps.org');
  assert.equal(header(raw, 'Subject'), 'SAPA website: General Inquiry (from Ann Collector)');
  assert.equal(header(raw, 'Reply-To'), 'ann@example.org');
  assert.equal(header(raw, 'To'), 'owner@example.com');
  assert.ok(!/example\.net|Injected/.test(raw), 'request-supplied recipients and subject have no effect');
  assert.match(raw, /When is the next meeting\?/);
});

test('a rejecting send leaves the row "failed" and replies success "false"', async () => {
  const t = setup({ sendFails: () => true });
  const res = await contact(t);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).success, 'false');
  const [row] = t.env.DB.rows('submissions');
  assert.equal(row.email_status, 'failed');
  assert.match(row.email_error, /send rejected/);
});

test('RSVP: subject as today\'s page builds it; the meeting must be on the schedule', async () => {
  const t = setup();
  const res = await rsvp(t);
  assert.equal(res.status, 200);
  const notice = buildFormNotice('rsvp', { name: 'Bob', email: 'b@example.org', guests: 1, note: '', meeting: 'Regular Meeting, Friday, January 8, 2027', meeting_id: '2027-01-08', meeting_title: 'Regular Meeting', meeting_date: '2027-01-08' }, { id: 1, receivedAt: 'x', env: {} });
  assert.equal(notice.subject, 'SAPA RSVP: Regular Meeting, Friday, January 8, 2027 — Bob (+1 guest)');
  assert.equal(notice.replyTo, 'b@example.org');
  const [row] = t.env.DB.rows('submissions');
  assert.equal(row.kind, 'rsvp');
  assert.equal(row.email_status, 'sent');
  const cancelled = await rsvp(t, { ...RSVP, meeting: '2026-12-25' });
  assert.equal(cancelled.status, 400);
});

test('the RSVP email decodes to the spec\'s subject (RFC 2047 for the em dash)', async () => {
  const t = setup();
  await rsvp(t, { ...RSVP, guests: '0' });
  const raw = rawOf(t.sent[0]);
  const subjectLines = raw.split('\r\n\r\n')[0].match(/^Subject: (.*(?:\r\n .*)*)/m)[1].split('\r\n ');
  const decoded = subjectLines.map((w) => Buffer.from(w.replace(/^=\?UTF-8\?B\?|\?=$/g, ''), 'base64').toString('utf8')).join('');
  assert.equal(decoded, 'SAPA RSVP: Regular Meeting, Friday, January 8, 2027 — Bob (+0 guests)');
  assert.equal(header(raw, 'Reply-To'), 'bob@example.org');
});

test('over the daily cap the submission is stored as "skipped", not sent, and the reply is failure', async () => {
  const t = setup();
  t.env.DB.db.prepare('INSERT INTO email_days (day, n) VALUES (?, ?)').run('2026-12-06', 100);
  const res = await contact(t);
  assert.equal((await res.json()).success, 'false');
  const last = t.env.DB.rows('submissions').at(-1);
  assert.equal(last.email_status, 'skipped');
  assert.equal(t.sent.length, 0);
});

test('staging subjects carry [SAPA UAT test]', async () => {
  const t = setup({ env: { ENVIRONMENT: 'staging' } });
  await contact(t);
  assert.equal(header(rawOf(t.sent[0]), 'Subject'), '[SAPA UAT test] SAPA website: General Inquiry (from Ann Collector)');
});

// ── no-JS post and response shape ───────────────────────────────────────────

test('a no-JS post (Accept: text/html) gets the spec\'s 303', async () => {
  const html = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
  const { 'cf-turnstile-response': _drop, ...noToken } = CONTACT;
  const t = setup();
  const refused = await contact(t, noToken, { headers: html });
  assert.equal(refused.status, 303);
  assert.equal(refused.headers.get('Location'), `${SITE}/contact.html#not-sent`);
  const ok = await contact(t, CONTACT, { headers: html });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('Location'), `${SITE}/contact.html#sent`);
  const failing = setup({ sendFails: () => true });
  const failed = await contact(failing, CONTACT, { headers: html });
  assert.equal(failed.headers.get('Location'), `${SITE}/contact.html#not-sent`);
});

test('no CORS headers on any reply', async () => {
  const t = setup();
  const replies = [
    await contact(t),
    await contact(t, CONTACT, { headers: { Origin: 'https://evil.example' } }),
    await contact(t, { ...CONTACT, email: 'bad' }),
    await rsvp(t)
  ];
  for (const res of replies) {
    for (const name of res.headers.keys()) {
      assert.ok(!name.startsWith('access-control-'), `${name} on ${res.status}`);
    }
    if (res.headers.get('content-type')) {assert.match(res.headers.get('content-type'), /application\/json/);}
  }
});

// ── the daily cron ──────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

function seed(t, rows) {
  const ids = {};
  for (const [key, r] of Object.entries(rows)) {
    const fields = JSON.stringify({ name: key, email: `${key}@example.org`, phone: '', subject: 'Other', message: `message ${key}` });
    const info = t.env.DB.db.prepare('INSERT INTO submissions (kind, received_at, fields, turnstile, email_status, email_error, retried, digested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('contact', r.at, fields, 'pass', r.status, r.error ?? null, r.retried ?? 0, r.digested ?? null);
    ids[key] = Number(info.lastInsertRowid);
  }
  return ids;
}

const byId = (t) => Object.fromEntries(t.env.DB.rows('submissions').map((r) => [r.id, r]));

test('the cron retries once, sends the digest, and deletes only expired rows', async () => {
  // "stillfails" keeps failing; everything else sends.
  const t = setup({ sendFails: (m) => /^Subject: .*from stillfails/m.test(m.raw.split('\r\n\r\n')[0]) });
  const ids = seed(t, {
    expired: { at: iso(NOW - (RETENTION_DAYS + 1) * DAY), status: 'sent' },
    keepold: { at: iso(NOW - (RETENTION_DAYS - 1) * DAY), status: 'sent' },
    recovers: { at: iso(NOW - DAY), status: 'failed', error: 'x' },
    skipped: { at: iso(NOW - DAY), status: 'skipped' },
    stillfails: { at: iso(NOW - DAY), status: 'failed', error: 'x' },
    stuck: { at: iso(NOW - 2 * 60 * 60 * 1000), status: 'pending' },
    fresh: { at: iso(NOW - 60 * 1000), status: 'pending' },
    reported: { at: iso(NOW - 2 * DAY), status: 'failed', retried: 1, digested: iso(NOW - DAY) }
  });
  t.env.DB.db.prepare('INSERT INTO rate_hits (ip_hash, window_start, count) VALUES (?, ?, ?)').run('old', NOW - DAY - 1, 3);
  t.env.DB.db.prepare('INSERT INTO rate_hits (ip_hash, window_start, count) VALUES (?, ?, ?)').run('new', NOW - 60 * 1000, 1);
  for (const day of ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) {
    t.env.DB.db.prepare('INSERT INTO email_days (day, n) VALUES (?, 1)').run(day);
  }

  const summary = await runDaily(t.env, t.deps);
  const rows = byId(t);

  // retention
  assert.equal(rows[ids.expired], undefined, 'expired row deleted');
  assert.ok(rows[ids.keepold], '89-day-old row kept');
  assert.deepEqual(t.env.DB.rows('rate_hits').map((r) => r.ip_hash), ['new']);
  assert.deepEqual(t.env.DB.rows('email_days').map((r) => r.day), ['2026-12-04', '2026-12-05', '2026-12-06']);

  // retries
  assert.equal(rows[ids.recovers].email_status, 'sent');
  assert.equal(rows[ids.skipped].email_status, 'sent');
  assert.equal(rows[ids.stuck].email_status, 'sent');
  assert.equal(rows[ids.stillfails].email_status, 'failed');
  for (const k of ['recovers', 'skipped', 'stuck', 'stillfails']) {assert.equal(rows[ids[k]].retried, 1, k);}
  assert.equal(rows[ids.fresh].email_status, 'pending', 'a fresh pending row is left alone');
  assert.equal(rows[ids.fresh].retried, 0);
  assert.equal(rows[ids.reported].retried, 1, 'an already-retried row is not retried again');
  assert.equal(rows[ids.stillfails].digested_at, iso(NOW), 'reported once: digested_at recorded');
  assert.equal(rows[ids.reported].digested_at, iso(NOW - DAY), 'an already-reported row is not reported again');

  // one digest, listing only what is still unsent from this run
  const digests = t.sent.filter((m) => /not emailed/.test(header(m.raw, 'Subject') || ''));
  assert.equal(digests.length, 1);
  assert.match(digests[0].raw, new RegExp(`#${ids.stillfails}\\b`));
  assert.doesNotMatch(digests[0].raw, new RegExp(`#${ids.recovers}\\b`));
  assert.match(digests[0].raw, /message stillfails/);
  assert.equal(summary.retried, 4);
  assert.equal(summary.unsent, 1);
  assert.equal(summary.digest, true);
});

test('the cron with nothing unsent sends no digest', async () => {
  const t = setup();
  seed(t, { ok: { at: iso(NOW - DAY), status: 'sent' } });
  const summary = await runDaily(t.env, t.deps);
  assert.equal(t.sent.length, 0);
  assert.equal(summary.digest, false);
});

// D1 that throws for statements whose SQL matches `pattern`.
function faulty(db, pattern) {
  const broken = (sql) => {
    const fail = async () => { throw new Error(`D1 down: ${sql.slice(0, 30)}`); };
    const stmt = { sql, bind: () => stmt, first: fail, all: fail, run: fail };
    return stmt;
  };
  return { ...db, prepare: (sql) => (pattern.test(sql) ? broken(sql) : db.prepare(sql)), batch: db.batch };
}

const sendsTo = (t, name) => t.sent.filter((m) => new RegExp(`^Subject: .*from ${name}\\)`, 'm').test(m.raw.split('\r\n\r\n')[0])).length;

test('if the digest itself fails, nothing is retried again; the digest is attempted again tomorrow', async () => {
  let digestUp = false;
  const t = setup({ sendFails: (m) => /^Subject: .*from a\)/m.test(m.raw.split('\r\n\r\n')[0]) || (!digestUp && /not emailed/.test(m.raw)) });
  const ids = seed(t, { a: { at: iso(NOW - DAY), status: 'failed', error: 'x' } });
  const first = await runDaily(t.env, t.deps);
  assert.equal(first.digest, false);
  let row = byId(t)[ids.a];
  assert.equal(row.retried, 1, 'never reset: one poison row cannot be retried daily');
  assert.equal(row.digested_at, null);
  // next day: no second retry, but the digest goes out
  digestUp = true;
  const next = setup({ now: NOW + DAY });
  t.deps.now = next.deps.now;
  const second = await runDaily(t.env, t.deps);
  assert.equal(second.retried, 0);
  assert.equal(second.digest, true);
  row = byId(t)[ids.a];
  assert.equal(row.digested_at, iso(NOW + DAY));
  // the day after: nothing at all
  t.deps.now = () => NOW + 2 * DAY;
  const before = t.sent.length;
  const third = await runDaily(t.env, t.deps);
  assert.equal(third.digest, false);
  assert.equal(t.sent.length, before);
});

test('the cron retries at most CANDIDATE_LIMIT rows a run, oldest first; the rest wait', async () => {
  assert.ok(CANDIDATE_LIMIT <= 10);
  const t = setup();
  const rows = {};
  for (let i = 0; i < CANDIDATE_LIMIT + 5; i++) {rows[`r${i}`] = { at: iso(NOW - DAY), status: 'failed', error: 'x' };}
  seed(t, rows);
  const summary = await runDaily(t.env, t.deps);
  assert.equal(summary.retried, CANDIDATE_LIMIT);
  const all = t.env.DB.rows('submissions');
  assert.equal(all.filter((r) => r.retried === 1).length, CANDIDATE_LIMIT);
  assert.equal(all.filter((r) => r.retried === 0).length, 5);
  assert.equal(all.filter((r) => r.retried === 0)[0].id, CANDIDATE_LIMIT + 1, 'the newest wait');
});

test('the cron uses exactly 18 D1 statements at most (Free allows 50)', async () => {
  // every retry fails, the digest is accepted: the most a run can do
  const t = setup({ sendFails: (m) => /^Subject: .*from r\d+\)/m.test(m.raw.split('\r\n\r\n')[0]) });
  const rows = {};
  for (let i = 0; i < 40; i++) {rows[`r${i}`] = { at: iso(NOW - DAY), status: 'failed', error: 'x' };}
  seed(t, rows);
  t.env.DB.calls.length = 0;
  const summary = await runDaily(t.env, t.deps);
  assert.equal(summary.digest, true);
  assert.equal(t.env.DB.calls.length, 18, t.env.DB.calls.join('\n'));
});

test('a failing status update does not cause a resend the next day', async () => {
  const t = setup();
  const ids = seed(t, { a: { at: iso(NOW - DAY), status: 'failed', error: 'x' } });
  const db = t.env.DB;
  t.env.DB = faulty(db, /^UPDATE submissions SET email_status/);
  await runDaily(t.env, t.deps);
  assert.equal(sendsTo(t, 'a'), 1);
  assert.equal(byId({ env: { DB: db } })[ids.a].retried, 1, 'marked before sending');
  t.env.DB = db;
  t.deps.now = () => NOW + DAY;
  await runDaily(t.env, t.deps);
  assert.equal(sendsTo(t, 'a'), 1, 'not sent again');
});

test('retention still runs when the send phase throws', async () => {
  const t = setup();
  const ids = seed(t, { expired: { at: iso(NOW - (RETENTION_DAYS + 1) * DAY), status: 'sent' } });
  const db = t.env.DB;
  t.env.DB = faulty(db, /^SELECT id, kind/);
  await runDaily(t.env, t.deps);
  assert.equal(byId({ env: { DB: db } })[ids.expired], undefined, 'expired row deleted');
});

test('if the post-send "sent" update throws, the visitor still gets success', async () => {
  const t = setup();
  const db = t.env.DB;
  t.env.DB = faulty(db, /^UPDATE submissions SET email_status = \?, email_error = \? WHERE id/);
  const res = await contact(t);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: 'true' });
  assert.equal(t.sent.length, 1);
});

test('an RSVP for a meeting before today (Chicago) is refused', async () => {
  const t = setup({ now: Date.UTC(2027, 0, 9, 18, 0) }); // Jan 9 in Chicago, after the Jan 8 meeting
  const res = await rsvp(t);
  assert.equal(res.status, 400);
  // 23:30 on Jan 8 in Chicago (05:30 UTC Jan 9) is still the meeting day
  const sameDay = setup({ now: Date.UTC(2027, 0, 9, 5, 30) });
  assert.equal((await rsvp(sameDay)).status, 200);
});

test('a Turnstile token issued for another hostname (staging) is refused in production', async () => {
  const t = setup();
  t.deps.fetch = async () => new Response(JSON.stringify({ success: true, hostname: 'sastamps-site-staging.san-antonio-philatelic-association.workers.dev' }));
  const res = await contact(t);
  assert.equal(res.status, 403);
  assert.equal(inserts(t), 0);
});

const digestOf = (t) => t.sent.find((m) => /not emailed/.test(header(m.raw, 'Subject') || ''));
const decodedBody = (m) => {
  const [head, body] = [m.raw.split('\r\n\r\n')[0], m.raw.slice(m.raw.indexOf('\r\n\r\n') + 4)];
  return /base64/.test(head) ? Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8') : body;
};

test('a backlog beyond tonight\'s retries is stated in the digest', async () => {
  const t = setup({ sendFails: (m) => /^Subject: .*from r\d+\)/m.test(m.raw.split('\r\n\r\n')[0]) });
  const rows = {};
  for (let i = 0; i < CANDIDATE_LIMIT + 5; i++) {rows[`r${i}`] = { at: iso(NOW - DAY), status: 'failed', error: 'x' };}
  seed(t, rows);
  await runDaily(t.env, t.deps);
  assert.match(decodedBody(digestOf(t)), /5 more unsent messages are waiting and will be retried on later nights/);
  assert.match(decodedBody(digestOf(t)), /may already have arrived/);
});

test('a digest goes out for a waiting backlog even when nothing was retried tonight', async () => {
  const t = setup();
  seed(t, { a: { at: iso(NOW - DAY), status: 'failed' }, b: { at: iso(NOW - DAY), status: 'skipped' }, c: { at: iso(NOW - DAY), status: 'failed' } });
  const db = t.env.DB;
  t.env.DB = faulty(db, /^SELECT id, kind, received_at, fields FROM/); // tonight's retry phase fails
  const summary = await runDaily(t.env, t.deps);
  assert.equal(summary.retried, 0);
  assert.equal(summary.digest, true);
  assert.match(decodedBody(digestOf(t)), /3 more unsent messages are waiting and will be retried on later nights/);
});

test('an unreported row expiring tonight is listed in the digest, then deleted', async () => {
  const t = setup();
  const old = iso(NOW - (RETENTION_DAYS + 1) * DAY);
  const ids = seed(t, {
    lost: { at: old, status: 'skipped' }, // never retried, sent or reported
    reportedOld: { at: old, status: 'failed', retried: 1, digested: old },
    sentOld: { at: old, status: 'sent' }
  });
  // tonight's retry phase fails, so only the expiring rule can report "lost"
  const db = t.env.DB;
  t.env.DB = faulty(db, /^SELECT id, kind, received_at, fields FROM/);
  const summary = await runDaily(t.env, t.deps);
  t.env.DB = db;
  assert.equal(summary.digest, true);
  const body = decodedBody(digestOf(t));
  assert.match(body, new RegExp(`#${ids.lost} \\(contact\\).*EXPIRING, being deleted now`));
  assert.match(body, /message lost/);
  assert.doesNotMatch(body, new RegExp(`#${ids.reportedOld}\\b`));
  const rows = byId(t);
  for (const k of ['lost', 'reportedOld', 'sentOld']) {assert.equal(rows[ids[k]], undefined, `${k} deleted`);}
  assert.equal(summary.deleted, 3);
  assert.doesNotMatch(body, /more unsent message/, 'an expiring row is not counted as waiting');
});

test('with a failing digest an expiring unreported row is still deleted (the 90-day promise wins)', async () => {
  const t = setup({ sendFails: () => true });
  const ids = seed(t, { lost: { at: iso(NOW - (RETENTION_DAYS + 1) * DAY), status: 'failed', retried: 1 } });
  const summary = await runDaily(t.env, t.deps);
  assert.equal(summary.digest, false);
  assert.equal(byId(t)[ids.lost], undefined);
  assert.equal(summary.deleted, 1);
});

test('digest accepted but the digested_at update throws: retention still runs', async () => {
  const t = setup({ sendFails: (m) => /^Subject: .*from a\)/m.test(m.raw.split('\r\n\r\n')[0]) });
  const ids = seed(t, { a: { at: iso(NOW - DAY), status: 'failed' }, expired: { at: iso(NOW - (RETENTION_DAYS + 1) * DAY), status: 'sent' } });
  const db = t.env.DB;
  t.env.DB = faulty(db, /^UPDATE submissions SET digested_at/);
  const summary = await runDaily(t.env, t.deps);
  assert.ok(digestOf(t), 'digest sent');
  assert.equal(summary.deleted, 1);
  assert.equal(byId({ env: { DB: db } })[ids.expired], undefined);
});

test('a digest-phase throw leaves retention running', async () => {
  const t = setup();
  const ids = seed(t, { expired: { at: iso(NOW - (RETENTION_DAYS + 1) * DAY), status: 'sent' } });
  const db = t.env.DB;
  t.env.DB = faulty(db, /email_status, email_error FROM submissions/);
  await runDaily(t.env, t.deps);
  assert.equal(byId({ env: { DB: db } })[ids.expired], undefined);
});
