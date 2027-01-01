/**
 * Keeps the year in the footer's copyright line current, so it does not need
 * an edit every January. The year written in the HTML is what shows without
 * JavaScript. Each page's script imports this file, which is enough to run it.
 */

/**
 * @param {ParentNode} [root]
 * @param {Date} [now]
 */
export function showCurrentYear(root = document, now = new Date()) {
  const year = now.getFullYear();
  for (const el of root.querySelectorAll('[data-current-year]')) {
    // A computer with its clock set wrong must not turn the year back.
    if (year > Number(el.textContent)) {
      el.textContent = String(year);
    }
  }
}

if (typeof document !== 'undefined') {
  showCurrentYear();
}
