/**
 * The stamp show tables on the home and meetings pages are written by hand, a
 * year at a time. Hide each show once its last day (data-ends) is over in San
 * Antonio, so a finished show never sits under "Upcoming".
 */

import { isClubUpcoming } from '../utils/meeting-calendar.js';

/**
 * @param {ParentNode} [root]
 * @param {Date} [now]
 */
export function hidePastShows(root = document, now = new Date()) {
  for (const row of root.querySelectorAll('[data-stamp-shows] tr[data-ends]')) {
    row.hidden = !isClubUpcoming(row.dataset.ends, now);
  }
}
