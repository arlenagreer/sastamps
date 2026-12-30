/**
 * js/modules/announcement-form.js: the admin page's logic, without a page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY, fieldsFromItem, formErrors, groupItems, makeBold, toPayload, webAddress } from '../js/modules/announcement-form.js';

const NOW = Date.parse('2027-01-10T18:00:00Z');
const fields = (over = {}) => ({ ...EMPTY, headline: 'Bourse', body: 'Come', show_from: '2027-01-10', show_until: '2027-01-20', ...over });

test('only the fields of the chosen kind of button are sent', () => {
  const all = { button_label: 'Go', button_url: 'https://x.org/', details: 'Text' };
  assert.deepEqual(toPayload(fields({ ...all, kind: 'none' }), 'draft'), {
    headline: 'Bourse', body: 'Come', button_label: '', button_url: '', details: '', show_from: '2027-01-10', show_until: '2027-01-20', status: 'draft'
  });
  const link = toPayload(fields({ ...all, kind: 'link' }), 'published');
  assert.deepEqual([link.button_label, link.button_url, link.details, link.status], ['Go', 'https://x.org/', '', 'published']);
  const details = toPayload(fields({ ...all, kind: 'details' }), 'published');
  assert.deepEqual([details.button_label, details.button_url, details.details], ['Go', '', 'Text']);
});

test('webAddress adds the https:// people leave out, and nothing else', () => {
  assert.equal(webAddress(' www.x.org/a '), 'https://www.x.org/a');
  assert.equal(webAddress('https://x.org'), 'https://x.org');
  for (const as of ['http://x.org', 'javascript:alert(1)', 'my page', '']) {assert.equal(webAddress(as), as);}
});

test('a half-filled button is an error next to the field that is empty', () => {
  const keys = (over) => Object.keys(formErrors(fields(over), NOW));
  assert.deepEqual(keys({}), []);
  assert.deepEqual(keys({ kind: 'link' }).sort(), ['button_label', 'button_url']);
  assert.deepEqual(keys({ kind: 'link', button_label: 'Go' }), ['button_url']);
  assert.deepEqual(keys({ kind: 'link', button_label: 'Go', button_url: 'x.org' }), []);
  assert.deepEqual(keys({ kind: 'details' }).sort(), ['button_label', 'details']);
  assert.deepEqual(keys({ kind: 'details', button_label: 'Go' }), ['details']);
  assert.deepEqual(keys({ kind: 'details', details: 'Text' }), ['button_label']);
  assert.deepEqual(keys({ kind: 'details', button_label: 'Go', details: 'Text' }), []);
});

test('an announcement goes into the form and comes back out unchanged', () => {
  const base = { headline: 'Bourse', body: 'Come', show_from: '2027-01-10', show_until: '2027-01-20' };
  const items = [
    { ...base, button_label: null, button_url: null, details: null },
    { ...base, button_label: 'Go', button_url: 'https://x.org/', details: null },
    { ...base, button_label: 'Go', button_url: null, details: 'Text' }
  ];
  assert.deepEqual(items.map((item) => fieldsFromItem(item).kind), ['none', 'link', 'details']);
  for (const item of items) {
    const sent = toPayload(fieldsFromItem(item), 'published');
    for (const key of Object.keys(item)) {assert.equal(sent[key] || null, item[key], key);}
  }
});

test('groupItems: now, waiting for a place, coming up, drafts, past', () => {
  const a = (id, status, show_from, show_until) => ({ id, status, show_from, show_until });
  const groups = groupItems([
    a(1, 'published', '2027-01-01', '2027-01-31'), a(2, 'published', '2027-01-01', '2027-01-12'), a(3, 'published', '2027-01-01', '2027-01-15'),
    a(4, 'published', '2027-02-01', '2027-02-05'), a(5, 'draft', '2027-01-01', '2027-01-31'), a(6, 'taken_down', '2027-01-01', '2027-01-31'),
    a(7, 'published', '2027-01-01', '2027-01-09'), a(8, 'draft', '2026-01-01', '2026-01-02')
  ], NOW);
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map((x) => x.id)])),
    { now: [2, 3], waiting: [1], coming: [4], drafts: [5, 8], past: [6, 7] });
});

test('makeBold wraps the selected words, without the spaces around them', () => {
  assert.deepEqual(makeBold('Hi Jim there', 2, 7), { text: 'Hi **Jim** there', start: 5, end: 8 });
});

test('makeBold on bold words makes them plain again', () => {
  assert.equal(makeBold('Hi **Jim** there', 5, 8).text, 'Hi Jim there');
  assert.equal(makeBold('Hi **Jim** there', 3, 10).text, 'Hi Jim there');
});

test('makeBold across paragraphs marks each one, or the marks would show', () => {
  assert.equal(makeBold('one\n\ntwo', 0, 8).text, '**one**\n\n**two**');
  assert.equal(makeBold('a **b** c', 0, 9).text, '**a b c**');
});

test('makeBold with nothing selected changes nothing', () => {
  assert.equal(makeBold('Hi', 1, 1), null);
  assert.equal(makeBold('a  b', 1, 3), null);
});
