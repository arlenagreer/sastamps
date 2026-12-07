/**
 * Server-side validation for the contact form and the meeting RSVP
 * (spec: docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md).
 * Pure: no I/O. Whatever the page did, only these fields, in these shapes,
 * ever reach storage or an email.
 *
 * Each validator returns {ok, spam, clean, errors}:
 * - spam: the honeypot was filled. ok is true so the bot gets the normal
 *   reply, and the caller stores and sends nothing.
 * - clean: the allowlisted fields only, trimmed. Unknown fields (to, _cc,
 *   _replyto, bcc, _subject...) are dropped, never echoed.
 * - errors: {field: message} for the first problem with each field.
 */

// The <select id="subject"> options on contact.html (a test keeps them equal).
export const CONTACT_SUBJECTS = Object.freeze([
  'General Inquiry',
  'Membership Information',
  'Meeting Questions',
  'Newsletter Inquiry',
  'Event Information',
  'Website Feedback',
  'Other'
]);

// js/modules/rsvp-dialog.js (a test keeps them equal).
export const MAX_GUESTS = 9;
export const NOTE_MAX = 500;

const NAME_MAX = 100;
const EMAIL_MAX = 200;
const PHONE_MAX = 30;
const MESSAGE_MAX = 5000;

// Any C0 control or DEL. CR and LF are what header injection needs; the rest
// have no business in a name, address, phone number or subject either.
const CONTROL = /[\u0000-\u001f\u007f]/;

// An address goes into the Reply-To header raw, so it must be printable
// ASCII (no internationalised addresses; they would need SMTPUTF8).
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?';
// One bare addr-spec: a local part with no whitespace, comma, semicolon,
// angle bracket, quote, parenthesis, bracket, backslash, colon or second @,
// then a dotted domain. No display names, no lists, no quoted local parts.
const BARE_EMAIL = new RegExp(`^[^\\s@,;<>"'()\\[\\]\\\\:]+@${LABEL}(?:\\.${LABEL})+$`);

/**
 * @param {string} value
 * @returns {boolean}
 */
export function isBareEmail(value) {
  return typeof value === 'string' && value.length <= EMAIL_MAX && PRINTABLE_ASCII.test(value) && BARE_EMAIL.test(value);
}

// Free text (message, note): CRLF and lone CR become LF, and every other C0
// control and DEL is removed. Newline and tab stay.
const STRIP_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const freeText = (value) => value.replace(/\r\n?/g, '\n').replace(STRIP_CONTROLS, '').trim();

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * "Friday, January 8, 2027" for "2027-01-08": the same text as the page's
 * formatLongDate (en-US), computed without Intl so it cannot vary by runtime.
 * @param {string} isoDate - YYYY-MM-DD
 * @returns {string}
 */
export function formatLongDate(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[m - 1]} ${d}, ${y}`;
}

/**
 * What today's RSVP page sends as `meeting`: "<title>, <long date>".
 * @param {{title: string, date: string}} meeting
 * @returns {string}
 */
export const meetingLabel = (meeting) => `${meeting.title}, ${formatLongDate(meeting.date)}`;

const text = (fields, key) => {
  const v = fields && Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : '';
  return typeof v === 'string' ? v.trim() : '';
};

const isSpam = (fields) => text(fields, '_honey') !== '';

const SPAM = Object.freeze({ ok: true, spam: true, clean: {}, errors: {} });

function checkName(value, errors) {
  if (!value) {errors.name = 'Name is required.';}
  else if (value.length > NAME_MAX) {errors.name = `Name must be at most ${NAME_MAX} characters.`;}
  else if (CONTROL.test(value)) {errors.name = 'Name must be one line of text.';}
}

function checkEmail(value, errors) {
  if (!value) {errors.email = 'Email is required.';}
  else if (!isBareEmail(value)) {errors.email = 'Email must be one plain address, like name@example.org.';}
}

const result = (clean, errors) => ({ ok: Object.keys(errors).length === 0, spam: false, clean, errors });

/**
 * @param {Object<string, string>} fields - the decoded form body
 * @returns {{ok: boolean, spam: boolean, clean: Object, errors: Object<string, string>}}
 */
export function validateContact(fields) {
  if (isSpam(fields)) {return SPAM;}
  const clean = {
    name: text(fields, 'name'),
    email: text(fields, 'email'),
    phone: text(fields, 'phone'),
    subject: text(fields, 'subject'),
    message: freeText(text(fields, 'message'))
  };
  const errors = {};
  checkName(clean.name, errors);
  checkEmail(clean.email, errors);
  if (clean.phone.length > PHONE_MAX) {errors.phone = `Phone must be at most ${PHONE_MAX} characters.`;}
  else if (CONTROL.test(clean.phone)) {errors.phone = 'Phone must be one line of text.';}
  // An exact option match also rules out CR/LF in the subject.
  if (!CONTACT_SUBJECTS.includes(clean.subject)) {errors.subject = 'Please choose a topic from the list.';}
  if (!clean.message) {errors.message = 'Message is required.';}
  else if (clean.message.length > MESSAGE_MAX) {errors.message = `Message must be at most ${MESSAGE_MAX} characters.`;}
  return result(clean, errors);
}

/**
 * @param {Object<string, string>} fields - the decoded form body
 * @param {Array<{id: string, date: string, title: string, cancelled?: boolean}>} meetings - data/meetings/meetings.json's meetings
 * @param {string} [today] - "YYYY-MM-DD" in America/Chicago; meetings before it are refused
 * @returns {{ok: boolean, spam: boolean, clean: Object, errors: Object<string, string>}}
 */
export function validateRsvp(fields, meetings, today) {
  if (isSpam(fields)) {return SPAM;}
  const errors = {};
  const name = text(fields, 'name');
  const email = text(fields, 'email');
  const guestsRaw = text(fields, 'guests');
  const note = freeText(text(fields, 'note'));
  const wanted = text(fields, 'meeting');

  checkName(name, errors);
  checkEmail(email, errors);

  let guests = 0;
  if (guestsRaw !== '') {
    guests = /^\d{1,2}$/.test(guestsRaw) ? Number(guestsRaw) : NaN;
    if (!(guests >= 0 && guests <= MAX_GUESTS)) {errors.guests = `Guests must be a whole number from 0 to ${MAX_GUESTS}.`;}
  }

  if (note.length > NOTE_MAX) {errors.note = `Note must be at most ${NOTE_MAX} characters.`;}

  // Today's page sends the label ("<title>, <long date>"); the id is accepted
  // too so the page can move to sending it.
  const list = Array.isArray(meetings) ? meetings : [];
  const meeting = wanted ? list.find((m) => m && (m.id === wanted || meetingLabel(m) === wanted)) : undefined;
  if (!meeting) {errors.meeting = 'That meeting is not on the schedule.';}
  else if (meeting.cancelled) {errors.meeting = 'That meeting is cancelled.';}
  else if (today && String(meeting.date) < today) {errors.meeting = 'That meeting has already taken place.';}

  const clean = {
    name,
    email,
    guests: Number.isInteger(guests) ? guests : 0,
    note,
    meeting: meeting ? meetingLabel(meeting) : '',
    meeting_id: meeting ? meeting.id : '',
    meeting_title: meeting ? meeting.title : '',
    meeting_date: meeting ? meeting.date : ''
  };
  return result(clean, errors);
}
