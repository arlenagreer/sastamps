/**
 * POST /api/contact and POST /api/rsvp, and the daily cron.
 * Spec: docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md.
 * Plan: Task 16 of docs/superpowers/plans/2026-10-22-cloudflare-announcements.md.
 *
 * Each post goes through these steps in order; the cheap checks come first so
 * a flood spends no Turnstile call and no D1 insert:
 *  1. switch (FORMS_ENABLED) off: 404
 *  2. method (405 unless POST) and declared body size (16 KB, Content-Length)
 *  3. checkOrigin
 *  4. checkRate
 *  5. form-encoded parsing (JSON is not accepted), reading at most 16 KB
 *  6. validation
 *  7. honeypot: a normal success reply, nothing stored or sent
 *  8. Turnstile
 *  9. the daily cap, then insert the row as 'pending' (or 'skipped' over the cap)
 * 10. notifyOwner, whose onError sink marks the row 'failed'
 * 11. mark the row 'sent'
 * 12. reply: FormSubmit-shaped JSON, or a 303 for a no-JavaScript contact post
 *
 * The reply follows the EMAIL result: success only if the email was accepted.
 * A stored-but-unsent submission answers failure, so the visitor uses the
 * fallback address, and the cron retries it and tells the owner.
 *
 * No CORS headers are ever sent.
 */
import { checkOrigin, checkRate, verifyTurnstile, dailyCap, chicagoDate } from './guard.js';
import { validateContact, validateRsvp } from './validate.js';
import { notifyOwner } from '../notify.js';

export const MAX_BODY = 16 * 1024;
export const RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
// A row still 'pending' after this long was cut off mid-send (the Worker was
// stopped between the insert and the status update): the cron treats it as failed.
const STUCK_PENDING_MS = 60 * 60 * 1000;
// At most this many individual retries per cron run (each is one email and
// one D1 write; D1 allows 50 queries per invocation). The rest go straight
// into the digest, which carries their full text.
const RETRY_LIMIT = 20;
const CANDIDATE_LIMIT = 100;
const MEETINGS_PATH = '/data/meetings/meetings.json';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const failure = (status, message) => json(status, { success: 'false', message });

// A no-JavaScript form post asks for HTML; sendToRelay asks for JSON.
function prefersHtml(request) {
  const accept = request.headers.get('Accept') || '';
  return accept.includes('text/html') && !accept.includes('application/json');
}

// First value of each key: a repeated field cannot smuggle a second value.
function firstValues(params) {
  const out = {};
  for (const [key, value] of params) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) {out[key] = value;}
  }
  return out;
}

/**
 * Read a request body, but never more than `max` bytes: the moment the running
 * count passes it, the stream is cancelled and null returned. This covers a
 * chunked body or a lying Content-Length, which request.arrayBuffer() would
 * buffer up to the platform limit. A missing Content-Length is not a reason to
 * refuse; this cap is what bounds such a body.
 * @param {Request} request
 * @param {number} max
 * @returns {Promise<Uint8Array|null>} the body, or null if it is over max
 */
export async function readBodyBounded(request, max) {
  if (!request.body) {return new Uint8Array(0);}
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {break;}
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const uatPrefix = (env) => (env && env.ENVIRONMENT === 'staging' ? '[SAPA UAT test] ' : '');

/**
 * The owner's email for one submission. Subjects are today's FormSubmit
 * subjects, so existing mail filters keep working; staging adds a prefix.
 * Built only from validated fields; the visitor's address goes only in Reply-To.
 * @param {'contact'|'rsvp'} kind
 * @param {Object} clean - validated fields
 * @param {{id: number, receivedAt: string, env: Object}} meta
 * @returns {{subject: string, text: string, replyTo: string}}
 */
export function buildFormNotice(kind, clean, { id, receivedAt, env }) {
  if (kind === 'rsvp') {
    const guests = Number(clean.guests) || 0;
    return {
      subject: `${uatPrefix(env)}SAPA RSVP: ${clean.meeting} — ${clean.name} (+${guests} ${guests === 1 ? 'guest' : 'guests'})`,
      replyTo: clean.email,
      text: [
        `Meeting RSVP #${id}, received ${receivedAt} (UTC)`,
        '',
        `Name:     ${clean.name}`,
        `Email:    ${clean.email}`,
        `Meeting:  ${clean.meeting}`,
        `Guests:   ${guests}`,
        `Note:     ${clean.note || '-'}`,
        '',
        'Reply to this email to answer the visitor.'
      ].join('\n')
    };
  }
  return {
    subject: `${uatPrefix(env)}SAPA website: ${clean.subject || 'Contact form'} (from ${clean.name})`,
    replyTo: clean.email,
    text: [
      `Contact form message #${id}, received ${receivedAt} (UTC)`,
      '',
      `Name:     ${clean.name}`,
      `Email:    ${clean.email}`,
      `Phone:    ${clean.phone || '-'}`,
      `Subject:  ${clean.subject}`,
      '',
      'Message:',
      clean.message,
      '',
      'Reply to this email to answer the visitor.'
    ].join('\n')
  };
}

async function loadMeetings(request, env) {
  const res = await env.ASSETS.fetch(new Request(new URL(MEETINGS_PATH, request.url)));
  if (!res.ok) {throw new Error(`meetings.json: HTTP ${res.status}`);}
  const data = await res.json();
  return Array.isArray(data && data.meetings) ? data.meetings : [];
}

const setStatus = (env, id, status, error = null) =>
  env.DB.prepare('UPDATE submissions SET email_status = ?, email_error = ? WHERE id = ?').bind(status, error, id).run();

/**
 * @param {'contact'|'rsvp'} kind
 * @param {Request} request
 * @param {Object} env - bindings, vars and secrets
 * @param {{EmailMessage: Function, fetch?: typeof fetch, now?: () => number}} deps
 * @returns {Promise<Response>}
 */
export async function handleForm(kind, request, env, deps = {}) {
  // 1. switch
  if (env.FORMS_ENABLED !== 'true') {return new Response('Not found', { status: 404 });}
  // 2. method and declared size
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) {return failure(413, 'The form is too large.');}
  // 3. origin
  if (!checkOrigin(request, env)) {return failure(403, 'Cross-origin posts are not accepted.');}

  const html = kind === 'contact' && prefersHtml(request);
  const reply = (ok, status, message) => {
    if (html) {
      const target = new URL(`/contact.html#${ok ? 'sent' : 'not-sent'}`, env.SITE_ORIGIN);
      return new Response(null, { status: 303, headers: { Location: target.href, 'cache-control': 'no-store' } });
    }
    return ok ? json(200, { success: 'true' }) : failure(status, message);
  };

  const now = deps.now ? deps.now() : Date.now();
  const ip = request.headers.get('CF-Connecting-IP') || '';

  try {
    // 4. rate
    if (!(await checkRate(env, ip, now)).ok) {
      return reply(false, 429, 'Too many submissions. Please try again later.');
    }

    // 5. parse: form-encoded only, 16 KB as read
    const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/x-www-form-urlencoded') {return reply(false, 415, 'Unsupported form encoding.');}
    const bytes = await readBodyBounded(request, MAX_BODY);
    if (!bytes) {return reply(false, 413, 'The form is too large.');}
    const fields = firstValues(new URLSearchParams(new TextDecoder().decode(bytes)));

    // 6. validation (7. the honeypot short-circuits inside it)
    const result = kind === 'rsvp'
      ? validateRsvp(fields, (fields._honey || '').trim() ? [] : await loadMeetings(request, env))
      : validateContact(fields);
    if (!result.ok) {return reply(false, 400, `Please check: ${Object.values(result.errors).join(' ')}`);}
    // 7. honeypot: look like success, store and send nothing
    if (result.spam) {return reply(true, 200);}

    // 8. Turnstile (fails closed)
    const turnstile = await verifyTurnstile(fields['cf-turnstile-response'], ip, env.TURNSTILE_SECRET, deps.fetch || fetch, {
      env,
      hostname: new URL(request.url).hostname
    });
    if (!turnstile.ok) {return reply(false, 403, 'We could not confirm this was sent by a person.');}

    // 9. record before send
    const cap = await dailyCap(env, now);
    const receivedAt = new Date(now).toISOString();
    const id = await env.DB.prepare(
      'INSERT INTO submissions (kind, received_at, fields, turnstile, email_status) VALUES (?, ?, ?, ?, ?) RETURNING id'
    ).bind(kind, receivedAt, JSON.stringify(result.clean), turnstile.verdict, cap.ok ? 'pending' : 'skipped').first('id');
    if (!cap.ok) {return reply(false, 503, 'Saved, but not emailed today. Please email the club.');}

    // 10-11. send, then mark
    const notice = buildFormNotice(kind, result.clean, { id, receivedAt, env });
    const sent = await notifyOwner(env, notice, (message) => setStatus(env, id, 'failed', message), { EmailMessage: deps.EmailMessage });
    if (!sent.ok) {return reply(false, 502, 'Your message was saved but could not be emailed.');}
    await setStatus(env, id, 'sent');
    // 12.
    return reply(true, 200);
  } catch (error) {
    console.error(`forms: ${kind} failed`, error);
    return reply(false, 500, 'Something went wrong.');
  }
}

/**
 * The daily cron: retry each unsent row once, email the owner one digest of
 * whatever is still unsent, then apply retention.
 * @param {Object} env
 * @param {{EmailMessage: Function, now?: () => number}} deps
 * @returns {Promise<{retried: number, unsent: number, digest: boolean, deleted: number}>}
 */
export async function runDaily(env, deps = {}) {
  const now = deps.now ? deps.now() : Date.now();
  const summary = { retried: 0, unsent: 0, digest: false, deleted: 0 };

  const { results: candidates } = await env.DB.prepare(
    'SELECT id, kind, received_at, fields, email_status, email_error FROM submissions ' +
    "WHERE retried = 0 AND (email_status IN ('failed', 'skipped') OR (email_status = 'pending' AND received_at < ?)) " +
    'ORDER BY id LIMIT ?'
  ).bind(new Date(now - STUCK_PENDING_MS).toISOString(), CANDIDATE_LIMIT).all();

  const updates = [];
  const unsent = [];
  for (const [index, row] of candidates.entries()) {
    let clean = {};
    try {
      clean = JSON.parse(row.fields);
    } catch {
      clean = {};
    }
    const notice = buildFormNotice(row.kind, clean, { id: row.id, receivedAt: row.received_at, env });
    if (index >= RETRY_LIMIT) {
      unsent.push({ row, notice, error: row.email_error || row.email_status });
      updates.push(env.DB.prepare('UPDATE submissions SET retried = 1 WHERE id = ?').bind(row.id));
      continue;
    }
    summary.retried++;
    const sent = await notifyOwner(env, notice, null, { EmailMessage: deps.EmailMessage });
    if (!sent.ok) {unsent.push({ row, notice, error: sent.error });}
    updates.push(env.DB.prepare('UPDATE submissions SET email_status = ?, email_error = ?, retried = 1 WHERE id = ?')
      .bind(sent.ok ? 'sent' : 'failed', sent.ok ? null : sent.error, row.id));
  }
  if (updates.length) {await env.DB.batch(updates);}

  summary.unsent = unsent.length;
  if (unsent.length) {
    const text = [
      `${unsent.length} form ${unsent.length === 1 ? 'submission was' : 'submissions were'} not emailed, even after a retry.`,
      'Each is listed in full below. Reply to the visitor at the address shown.',
      ...unsent.flatMap(({ row, notice, error }) => [
        '',
        '-'.repeat(60),
        `#${row.id} (${row.kind}), received ${row.received_at}. Last error: ${error || 'unknown'}`,
        `Subject: ${notice.subject}`,
        '',
        notice.text
      ])
    ].join('\n');
    const digest = await notifyOwner(env, {
      subject: `${uatPrefix(env)}SAPA website: ${unsent.length} form ${unsent.length === 1 ? 'submission' : 'submissions'} not emailed`,
      text
    }, null, { EmailMessage: deps.EmailMessage });
    summary.digest = digest.ok;
    if (!digest.ok) {
      // Leave them to be retried and reported again tomorrow.
      console.error('forms cron: digest failed', digest.error);
      await env.DB.batch(unsent.map(({ row }) =>
        env.DB.prepare("UPDATE submissions SET retried = 0 WHERE id = ? AND email_status <> 'sent'").bind(row.id)));
    }
  }

  // Retention: submissions after RETENTION_DAYS, rate counters after a day,
  // daily-cap counters once their Chicago day is two days gone.
  const deleted = await env.DB.prepare('DELETE FROM submissions WHERE received_at < ?')
    .bind(new Date(now - RETENTION_DAYS * DAY_MS).toISOString()).run();
  summary.deleted = deleted.meta.changes;
  await env.DB.prepare('DELETE FROM rate_hits WHERE window_start < ?').bind(now - DAY_MS).run();
  await env.DB.prepare('DELETE FROM email_days WHERE day < ?').bind(chicagoDate(now - 2 * DAY_MS)).run();

  return summary;
}
