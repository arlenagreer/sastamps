/**
 * When an announcement shows. Dates are America/Chicago calendar days,
 * "YYYY-MM-DD", so comparing them as text is comparing them in time: an
 * announcement shows from 00:00 on show_from through 23:59:59 on show_until,
 * whatever daylight saving does in between.
 */
import { chicagoDate } from '../forms/guard.js';

export { chicagoDate };

export function isShowing(a, now) {
  const today = chicagoDate(now);
  return a.status === 'published' && a.show_from <= today && today <= a.show_until;
}

export function isPast(a, now) {
  return a.status === 'taken_down' || chicagoDate(now) > a.show_until;
}

/** The announcements to show now: soonest-ending first, then oldest. */
export function pickCurrent(list, now, max = 2) {
  return list
    .filter((a) => isShowing(a, now))
    .sort((a, b) => a.show_until.localeCompare(b.show_until) || a.id - b.id)
    .slice(0, max);
}
