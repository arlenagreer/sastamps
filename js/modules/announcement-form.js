/**
 * The announcements admin page's logic, apart from the page (js/pages/admin.js).
 * The rules themselves are the Worker's own (worker/src/announcements/), so the
 * page and the server cannot disagree.
 */
import { validate } from '../../worker/src/announcements/validate.js';
import { isPast, isShowing, pickCurrent } from '../../worker/src/announcements/window.js';

/** The form's fields. kind is the button choice: none, link or details. */
export const EMPTY = Object.freeze({
  headline: '', body: '', kind: 'none', button_label: '', button_url: '', details: '', show_from: '', show_until: ''
});

/** People leave https:// out; an address of any other kind is left for validate to refuse. */
export function webAddress(text) {
  const address = text.trim();
  return /^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(address) ? `https://${address}` : address;
}

export function toPayload(fields, status) {
  const { kind, ...rest } = fields;
  return {
    ...rest,
    button_label: kind === 'none' ? '' : rest.button_label,
    button_url: kind === 'link' ? webAddress(rest.button_url) : '',
    details: kind === 'details' ? rest.details : '',
    status
  };
}

export function fieldsFromItem(item) {
  const fields = { ...EMPTY };
  for (const key of Object.keys(EMPTY)) {fields[key] = item[key] || '';}
  fields.kind = item.button_url ? 'link' : item.button_label || item.details ? 'details' : 'none';
  return fields;
}

/** Errors by field. Beyond validate: a chosen button must be complete. */
export function formErrors(fields, now) {
  const payload = toPayload(fields, 'draft');
  const { errors } = validate(payload, now);
  if (fields.kind !== 'none' && !payload.button_label.trim()) {errors.button_label = 'Write the words for the button.';}
  if (fields.kind === 'link' && !payload.button_url) {errors.button_url = 'Write the web address the button opens.';}
  if (fields.kind === 'details') {
    delete errors.button_url; // that field is not on the screen
    if (!payload.details.trim()) {errors.details = 'Write the details page.';}
  }
  return errors;
}

/** For the list. "waiting" is due to show, but the homepage has room for two. */
export function groupItems(items, now) {
  const current = pickCurrent(items, now);
  const groups = { now: current, waiting: [], coming: [], drafts: [], past: [] };
  for (const item of items) {
    if (current.includes(item)) {continue;}
    if (item.status === 'draft') {
      groups.drafts.push(item);
    } else if (isPast(item, now)) {
      groups.past.push(item);
    } else {
      groups[isShowing(item, now) ? 'waiting' : 'coming'].push(item);
    }
  }
  return groups;
}

/**
 * The Bold button: mark the selected words, or unmark them if they are bold.
 * Bold ends with its paragraph, so each selected paragraph is marked.
 * @returns {{text: string, start: number, end: number}|null} null if no word is selected
 */
export function makeBold(text, from, to) {
  const selected = text.slice(from, to);
  if (!selected.trim()) {return null;}
  let start = from + selected.length - selected.trimStart().length;
  let end = to - (selected.length - selected.trimEnd().length);
  if (text.slice(start - 2, start) === '**' && text.slice(end, end + 2) === '**') {
    start -= 2;
    end += 2;
  }
  const words = text.slice(start, end);
  const bare = words.replace(/\*\*/g, '');
  const wasBold = /^\*\*[^*]+\*\*$/.test(words);
  const marked = wasBold ? bare : bare.split(/(\n\s*\n)/).map((part) => (part.trim() ? `**${part}**` : part)).join('');
  const inset = wasBold ? 0 : 2;
  return { text: text.slice(0, start) + marked + text.slice(end), start: start + inset, end: start + marked.length - inset };
}
