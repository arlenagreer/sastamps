/** scripts/build-event-data.js: what search engines are told about meetings. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { isoTime, upcomingEvents, addEventData } = require('../scripts/build-event-data');

const { meetings } = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/meetings/meetings.json'), 'utf8'));

test('times carry the San Antonio offset of that date, on both sides of a clock change', () => {
  assert.equal(isoTime('2027-01-08', '7:30 PM'), '2027-01-08T19:30:00-06:00');
  assert.equal(isoTime('2026-07-10', '7:30 PM'), '2026-07-10T19:30:00-05:00');
  assert.equal(isoTime('2026-03-08', '10:00 AM'), '2026-03-08T10:00:00-05:00');
  assert.equal(isoTime('2026-11-01', '12:15 PM'), '2026-11-01T12:15:00-06:00');
});

test('an unreadable date or time is an error, never a guess', () => {
  for (const [d, t] of [['2027-01-08', 'N/A'], ['2027-01-08', undefined], ['Jan 8', '7:30 PM']]) {
    assert.throws(() => isoTime(d, t), /cannot read/);
  }
});

test('every real meeting that takes place can be described, from any day on', () => {
  const events = upcomingEvents(meetings, new Date('2000-01-01T12:00:00Z'));
  assert.equal(events.length, meetings.filter((m) => m.type !== 'holiday' && !m.requirements?.membershipRequired).length);
  assert.ok(events.length > 20);
  for (const e of events) {
    assert.ok(e.location.name && e.location.address.streetAddress && e.location.address.addressLocality, e.name);
    assert.ok(!JSON.stringify(e).includes('N/A'), e.name);
    assert.ok(!e.endDate || Date.parse(e.endDate) > Date.parse(e.startDate), e.name);
  }
});

test('a meeting with something missing is left out; the others stay', () => {
  const good = meetings.find((m) => m.date === '2027-01-08');
  const broken = [
    { ...good, title: undefined },
    { ...good, time: { doorsOpen: '6:30 PM' } },
    { ...good, location: { name: 'MacArthur Park Lutheran Church' } }
  ];
  const events = upcomingEvents([...broken, { ...good, time: { ...good.time, meetingStart: '7:30PM' } }], new Date('2027-01-01T12:00:00Z'));
  assert.deepEqual(events.map((e) => e.startDate), ['2027-01-08T19:30:00-06:00']);
});

test('a cancelled meeting says so, and a members-only one is not advertised', () => {
  const good = meetings.find((m) => m.date === '2027-01-08');
  const events = upcomingEvents([{ ...good, cancelled: true }, { ...good, requirements: { membershipRequired: true } }], new Date('2027-01-01T12:00:00Z'));
  assert.deepEqual(events.map((e) => e.eventStatus), ['https://schema.org/EventCancelled']);
});

test('past meetings and "no meeting" dates are left out; today counts until midnight in San Antonio', () => {
  const dates = (now) => upcomingEvents(meetings, new Date(now)).map((e) => e.startDate.slice(0, 10));
  const fromJan8 = dates('2027-01-09T05:00:00Z'); // 11 pm on Jan 8 in San Antonio
  assert.equal(fromJan8[0], '2027-01-08');
  assert.equal(dates('2027-01-09T07:00:00Z')[0], '2027-01-15');
  assert.ok(!dates('2026-12-30T12:00:00Z').includes('2027-01-01'), 'New Year\'s Day has no meeting');
  assert.ok(!fromJan8.includes('2027-02-12'), 'Presidents Day has no meeting');
});

test('page text cannot break out of the script, and $ patterns are kept as written', () => {
  const html = '<html><head></head><body></body></html>';
  const out = addEventData(html, [{ name: '</script><b>$& $1' }]);
  assert.equal(out.match(/<\/script>/g).length, 1);
  const json = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(out)[1];
  assert.equal(JSON.parse(json)['@graph'][0].name, '</script><b>$& $1');
  assert.equal(addEventData(html, []), html);
});
