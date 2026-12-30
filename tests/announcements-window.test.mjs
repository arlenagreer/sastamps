/**
 * worker/src/announcements/window.js: which announcements show, by
 * America/Chicago calendar day, including both DST changes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chicagoDate, isShowing, isPast, pickCurrent } from '../worker/src/announcements/window.js';

const pub = (show_from, show_until, over = {}) => ({ id: 1, status: 'published', show_from, show_until, ...over });

test('chicagoDate is the local calendar day of an instant', () => {
  assert.equal(chicagoDate(new Date('2026-07-01T04:59:59Z')), '2026-06-30'); // CDT, UTC-5
  assert.equal(chicagoDate(new Date('2026-07-01T05:00:00Z')), '2026-07-01');
  assert.equal(chicagoDate(new Date('2027-01-01T05:59:59Z')), '2026-12-31'); // CST, UTC-6
});

test('the last day runs to midnight Chicago time, on the CDT to CST day', () => {
  const a = pub('2026-10-20', '2026-11-01');
  assert.equal(isShowing(a, new Date('2026-11-02T05:30:00Z')), true); // 23:30 CST Nov 1
  assert.equal(isShowing(a, new Date('2026-11-02T06:00:00Z')), false);
  assert.equal(isPast(a, new Date('2026-11-02T05:30:00Z')), false);
  assert.equal(isPast(a, new Date('2026-11-02T06:00:00Z')), true);
});

test('the first day starts at 00:00 Chicago time, on the CST to CDT day', () => {
  const a = pub('2026-03-08', '2026-03-10');
  assert.equal(isShowing(a, new Date('2026-03-08T05:59:59Z')), false);
  assert.equal(isShowing(a, new Date('2026-03-08T06:00:00Z')), true); // still CST at midnight
  assert.equal(isShowing(a, new Date('2026-03-11T04:59:59Z')), true); // 23:59:59 CDT Mar 10
  assert.equal(isShowing(a, new Date('2026-03-11T05:00:00Z')), false);
});

test('only a published announcement shows; a taken-down one is past', () => {
  const now = new Date('2027-01-10T18:00:00Z');
  assert.equal(isShowing(pub('2027-01-01', '2027-01-31'), now), true);
  assert.equal(isShowing(pub('2027-01-01', '2027-01-31', { status: 'draft' }), now), false);
  assert.equal(isShowing(pub('2027-01-01', '2027-01-31', { status: 'taken_down' }), now), false);
  assert.equal(isPast(pub('2027-01-01', '2027-01-31', { status: 'taken_down' }), now), true);
  assert.equal(isPast(pub('2027-02-01', '2027-02-03'), now), false);
});

test('pickCurrent: at most two, soonest-ending first, then by id, input untouched', () => {
  const now = new Date('2027-01-10T18:00:00Z');
  const list = [
    pub('2027-01-01', '2027-01-31', { id: 1 }),
    pub('2027-01-01', '2027-01-15', { id: 3 }),
    pub('2027-01-01', '2027-01-15', { id: 2 }),
    pub('2027-01-01', '2027-01-09', { id: 4 })
  ];
  assert.deepEqual(pickCurrent(list, now).map((a) => a.id), [2, 3]);
  assert.deepEqual(pickCurrent(list, now, 5).map((a) => a.id), [2, 3, 1]);
  assert.deepEqual(list.map((a) => a.id), [1, 3, 2, 4]);
  assert.deepEqual(pickCurrent([], now), []);
});
