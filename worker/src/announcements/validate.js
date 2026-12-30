/**
 * What an announcement may contain. Pure, so the admin page can import it.
 */
import { chicagoDate } from './window.js';
import { httpsUrl } from './render.js';

export const LIMITS = Object.freeze({ headline: 100, body: 500, details: 5000, button_label: 30, button_url: 2000 });

const length = (text) => [...text].length; // characters, so an emoji is one

// Text as typed, without control characters (tab and newline stay).
const clean = (value) => (typeof value === 'string'
  ? value.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim()
  : '');
const oneLine = (value) => clean(value).replace(/\s+/g, ' ');

function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {return false;}
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value); // not 2027-02-31
}

/**
 * @param {Object} input - the form's fields; anything else in it is ignored
 * @param {number} [now] - epoch ms
 * @returns {{ok: boolean, errors: Object<string, string>, value: Object}}
 *   value holds the cleaned fields; its status is undefined when none was sent
 */
export function validate(input, now = Date.now()) {
  const raw = input && typeof input === 'object' ? input : {};
  const value = {
    headline: oneLine(raw.headline),
    body: clean(raw.body),
    button_label: oneLine(raw.button_label) || null,
    button_url: clean(raw.button_url) || null,
    details: clean(raw.details) || null,
    show_from: clean(raw.show_from),
    show_until: clean(raw.show_until),
    status: raw.status ?? undefined
  };
  const errors = {};

  if (!value.headline) {errors.headline = 'Write a headline.';}
  if (!value.body) {errors.body = 'Write a line or two of text.';}
  for (const [field, max] of Object.entries(LIMITS)) {
    if (value[field] && length(value[field]) > max) {
      errors[field] = `Use at most ${max} characters (this has ${length(value[field])}).`;
    }
  }

  if (value.button_url && !errors.button_url) {
    const url = httpsUrl(value.button_url);
    if (url) {value.button_url = url;} else {errors.button_url = 'Use a full web address that starts with https://';}
  }
  if (value.button_label && !value.button_url && !value.details) {
    errors.button_url = 'Give the button a web address, or write a details page.';
  }
  if (value.button_url && !value.button_label) {errors.button_label = 'Write the words for the button.';}

  if (!isDate(value.show_from)) {errors.show_from = 'Choose the first day to show it.';}
  if (!isDate(value.show_until)) {
    errors.show_until = 'Choose the last day to show it.';
  } else if (!errors.show_from && value.show_until < value.show_from) {
    errors.show_until = 'The last day is before the first day.';
  } else if (value.show_until < chicagoDate(now)) {
    errors.show_until = 'The last day has already passed.';
  }

  if (![undefined, 'draft', 'published'].includes(value.status)) {errors.status = 'Save it as a draft, or publish it.';}
  return { ok: Object.keys(errors).length === 0, errors, value };
}

const SLUG_MAX = 60;

/**
 * The details page's address for a headline.
 * @param {string} headline
 * @param {Set<string>} existing - slugs already used
 * @returns {string}
 */
export function makeSlug(headline, existing) {
  const words = headline
    .normalize('NFKD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  const cut = (max) => words.slice(0, max).replace(/^-+|-+$/g, '');
  const base = (max) => (/[a-z]/.test(words) ? cut(max) : 'announcement');
  let slug = base(SLUG_MAX);
  for (let n = 2; existing.has(slug); n++) {
    slug = `${base(SLUG_MAX - `-${n}`.length)}-${n}`;
  }
  return slug;
}
