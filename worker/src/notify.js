/**
 * Notices to the site owner, sent with Cloudflare Email Sending (the `NOTIFY`
 * send_email binding). On the Free plan it delivers only to verified
 * destination addresses, which is all this needs (tested on the account
 * 2026-12-06: docs/cloudflare/limits.md, "Task 4b").
 *
 * The recipient is the `NOTIFY_TO` secret, never a tracked file: the repo is
 * public. The sender is fixed here. Nothing a visitor sends ever chooses a
 * recipient; a visitor's address only ever goes in Reply-To.
 *
 * This module never imports `cloudflare:email`, so node:test can load it. The
 * EmailMessage constructor is passed in (worker/src/index.js imports the real
 * one). Used by the announcements API (release 2) and the form handler
 * (release 3); it imports nothing from either.
 */

export const SENDER = Object.freeze({ address: 'noreply@sastamps.org', name: 'SAPA website' });

const VERBS = { publish: 'published', edit: 'edited', takedown: 'took down' };

const oneLine = (value) => String(value ?? '').replace(/\r\n|\r|\n/g, ' ');

/**
 * The owner's notice for an announcement change (release 2).
 * @param {{action: 'publish'|'edit'|'takedown', actor: string, item: {headline: string, show_from?: string, show_until?: string, details_url?: string}, siteUrl?: string}} args
 * @returns {{subject: string, text: string}}
 */
export function buildNotice({ action, actor, item, siteUrl = 'https://www.sastamps.org' }) {
  const verb = VERBS[action] || oneLine(action);
  const headline = oneLine(item && item.headline);
  const subject = oneLine(`SAPA site: ${oneLine(actor)} ${verb} "${headline}"`);
  const lines = [
    `Headline: ${headline}`,
    `Shows from: ${item && item.show_from ? item.show_from : '-'}`,
    `Shows until: ${item && item.show_until ? item.show_until : '-'}`
  ];
  if (item && item.details_url) {
    lines.push(`Details: ${new URL(item.details_url, siteUrl).href}`);
  }
  lines.push('', `Changed by ${oneLine(actor)}.`);
  return { subject, text: lines.join('\n') };
}

// ── MIME ────────────────────────────────────────────────────────────────────

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const utf8 = (s) => new TextEncoder().encode(s);
const isAscii = (s) => /^[\x00-\x7f]*$/.test(s);

/**
 * A header value made safe: CR and LF become spaces (no header injection),
 * and a non-ASCII value becomes RFC 2047 UTF-8 "B" encoded-words of at most
 * 75 characters each, folded onto continuation lines.
 * @param {string} value
 * @returns {string}
 */
export function encodeHeader(value) {
  const clean = oneLine(value);
  if (isAscii(clean)) {return clean;}
  // 45 bytes encode to 60 base64 characters; with "=?UTF-8?B?" and "?=" a
  // word is 72 characters. Split between code points, never inside one.
  const words = [];
  let chunk = '';
  for (const ch of clean) {
    if (utf8(chunk + ch).length > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) {words.push(chunk);}
  return words.map((w) => `=?UTF-8?B?${bytesToBase64(utf8(w))}?=`).join('\r\n ');
}

// "Sun, 06 Dec 2026 18:00:00 +0000" (RFC 5322).
const rfc5322Date = (date) => date.toUTCString().replace(/GMT$/, '+0000');

/**
 * A complete text/plain message with CRLF line endings.
 * @param {{to: string, replyTo?: string, subject: string, text: string, date?: Date, messageId?: string}} args
 * @returns {string}
 */
export function buildMime({ to, replyTo, subject, text, date = new Date(), messageId }) {
  const id = messageId || `<${crypto.randomUUID()}@sastamps.org>`;
  const body = String(text ?? '').replace(/\r\n|\r|\n/g, '\r\n');
  // 7bit only for printable ASCII, tab and CRLF; any other control (NUL, ESC,
  // DEL), any 8-bit character or an over-long line means base64.
  const plain = /^[\x20-\x7e\t\r\n]*$/.test(body) && body.split('\r\n').every((line) => line.length <= 998);
  const headers = [
    `From: "${SENDER.name}" <${SENDER.address}>`,
    `To: ${oneLine(to)}`
  ];
  // Reply-To is a bare address, so it must be printable ASCII; anything else
  // is left out rather than sent raw (validation already refuses it).
  if (replyTo && /^[\x21-\x7e]+$/.test(replyTo)) {headers.push(`Reply-To: ${replyTo}`);}
  headers.push(
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${rfc5322Date(date)}`,
    `Message-ID: ${oneLine(id)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Transfer-Encoding: ${plain ? '7bit' : 'base64'}`
  );
  const encoded = plain ? body : (bytesToBase64(utf8(body)).match(/.{1,76}/g) || []).join('\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${encoded}\r\n`;
}

/**
 * Email a notice to the owner. Never throws.
 * @param {{NOTIFY?: {send: Function}, NOTIFY_TO?: string}} env
 * @param {{subject: string, text: string, replyTo?: string}} notice
 * @param {(message: string) => void} [onError] - called with the error text on failure
 * @param {{EmailMessage: Function}} deps - the cloudflare:email constructor
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function notifyOwner(env, notice, onError, { EmailMessage } = {}) {
  try {
    if (!env || !env.NOTIFY_TO) {throw new Error('NOTIFY_TO is not set');}
    if (!env.NOTIFY || typeof env.NOTIFY.send !== 'function') {throw new Error('the NOTIFY email binding is missing');}
    if (typeof EmailMessage !== 'function') {throw new Error('no EmailMessage constructor');}
    const raw = buildMime({ to: env.NOTIFY_TO, replyTo: notice.replyTo, subject: notice.subject, text: notice.text });
    await env.NOTIFY.send(new EmailMessage(SENDER.address, env.NOTIFY_TO, raw));
    return { ok: true };
  } catch (error) {
    const message = String((error && error.message) || error || 'send failed').slice(0, 500);
    try {
      if (typeof onError === 'function') {await onError(message);}
    } catch (sinkError) {
      console.error('notifyOwner: onError failed', sinkError);
    }
    return { ok: false, error: message };
  }
}
