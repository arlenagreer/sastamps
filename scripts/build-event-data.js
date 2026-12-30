/**
 * build-event-data: tell search engines about the club's upcoming meetings.
 *
 * Adds schema.org Event data (JSON-LD) to _site/meetings.html, one entry per
 * coming meeting in data/meetings/meetings.json. Run by `npm run build` after
 * _site/ is assembled; the source page is never changed. Left out: past
 * meetings, "no meeting" dates (type holiday) and members-only meetings. The
 * list is as fresh as the last deploy.
 *
 * meetings.json may lack a title, start time or address. Such a meeting is
 * left out with a warning, never guessed at and never a reason not to deploy:
 * a wrong date in a search result sends people to a locked door.
 */
const fs = require('fs');
const path = require('path');
const { ORIGIN } = require('./build-sitemap');

const PAGE = 'meetings.html';
const ZONE = 'America/Chicago';

const clubDay = (now) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** '2027-01-08' + '7:30 PM' -> '2027-01-08T19:30:00-06:00', with that day's own UTC offset. */
function isoTime(date, time) {
  const m = /^(\d{1,2}):(\d{2})\s?(AM|PM)$/.exec(time || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !m) {
    throw new Error(`build-event-data: cannot read "${date}" "${time}"`);
  }
  const hour = String((+m[1] % 12) + (m[3] === 'PM' ? 12 : 0)).padStart(2, '0');
  // Noon UTC is the same calendar day in San Antonio, and after any 2 am clock change.
  const name = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${date}T12:00:00Z`)).find((p) => p.type === 'timeZoneName').value;
  return `${date}T${hour}:${m[2]}:00${name.replace('GMT', '')}`;
}

function eventFor(meeting) {
  const { date, time, location } = meeting;
  const given = (t) => t && t !== 'N/A';
  const address = location?.address;
  if (!given(meeting.title) || !given(location?.name) || !address?.street || !address.city || !address.state) {
    throw new Error('build-event-data: no title, place or address');
  }
  return {
    '@type': 'Event',
    name: `${meeting.title} - San Antonio Philatelic Association`,
    description: meeting.description,
    startDate: isoTime(date, time.meetingStart),
    ...(given(time.meetingEnd) && { endDate: isoTime(date, time.meetingEnd) }),
    ...(given(time.doorsOpen) && { doorTime: isoTime(date, time.doorsOpen) }),
    eventStatus: `https://schema.org/${meeting.cancelled ? 'EventCancelled' : 'EventScheduled'}`,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    url: ORIGIN + PAGE,
    location: {
      '@type': 'Place',
      name: [location.name, location.building, location.room].filter(given).join(', '),
      address: {
        '@type': 'PostalAddress',
        streetAddress: address.street,
        addressLocality: address.city,
        addressRegion: address.state,
        postalCode: address.zipCode,
        addressCountry: 'US'
      }
    },
    organizer: { '@type': 'Organization', '@id': `${ORIGIN}#organization`, name: 'San Antonio Philatelic Association', url: ORIGIN }
  };
}

/** The coming meetings (today's included), soonest first. */
function upcomingEvents(meetings, now = new Date()) {
  const today = clubDay(now);
  return meetings
    .filter((m) => m.date >= today && m.type !== 'holiday' && !m.requirements?.membershipRequired)
    .sort((a, b) => a.date.localeCompare(b.date))
    .flatMap((m) => {
      try {
        return [eventFor(m)];
      } catch (err) {
        console.warn(`WARNING: the ${m.date} meeting is not described for search engines (${err.message})`);
        return [];
      }
    });
}

/** The page with the events added to its <head>. No meetings: unchanged. */
function addEventData(html, events) {
  if (!events.length) {
    return html;
  }
  if (html.split('</head>').length !== 2) {
    throw new Error(`build-event-data: ${PAGE} needs exactly one </head>`);
  }
  // "<" is escaped so no title or description can close the script element.
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': events }).replace(/</g, '\\u003c');
  return html.replace('</head>', () => `<script type="application/ld+json">${json}</script>\n</head>`);
}

/** Write the events into <site>/meetings.html; returns how many. */
function buildEventData(root, site, now = new Date()) {
  const { meetings } = JSON.parse(fs.readFileSync(path.join(root, 'data/meetings/meetings.json'), 'utf8'));
  const file = path.join(site, PAGE);
  const events = upcomingEvents(meetings, now);
  fs.writeFileSync(file, addEventData(fs.readFileSync(file, 'utf8'), events));
  return events.length;
}

module.exports = { PAGE, isoTime, upcomingEvents, addEventData, buildEventData };
