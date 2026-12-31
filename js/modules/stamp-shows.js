/**
 * The stamp show tables on the home and meetings pages are written by hand, a
 * year at a time, with the same rows on both. A show goes once its last day
 * (data-ends) is over in San Antonio, so none sits under "Upcoming" after it
 * has finished. A table with data-limit shows only the next few, and always
 * the next one in San Antonio (data-local).
 */

import { isClubUpcoming } from '../utils/meeting-calendar.js';

/**
 * @param {ParentNode} [root]
 * @param {Date} [now]
 */
export function showUpcomingShows(root = document, now = new Date()) {
  for (const table of root.querySelectorAll('[data-stamp-shows]')) {
    const limit = Number(table.dataset.limit) || Infinity;
    let shown = 0;
    let localShown = false;
    for (const row of table.querySelectorAll('tr[data-ends]')) {
      const local = 'local' in row.dataset;
      const show = isClubUpcoming(row.dataset.ends, now) && (shown < limit || (local && !localShown));
      row.hidden = !show;
      if (show) {
        shown += 1;
        localShown = localShown || local;
      }
    }
    table.hidden = shown === 0;
  }
}
