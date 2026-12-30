/**
 * The homepage banner. The Worker and the admin preview both call this, so
 * the preview is exactly what the homepage shows. The markup is that of the
 * 2026 Blue-Chip Auction banner.
 */
import { escapeHtml, formatText } from './format.js';

/**
 * @param {string} value
 * @returns {string|null} the normalised address, or null unless it is https:
 */
export function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function renderButton(a) {
  if (!a.button_label) {return '';}
  const external = Boolean(a.button_url);
  const href = external ? httpsUrl(a.button_url) : a.details && `/announcements/${a.slug}`;
  if (!href) {return '';}
  const [target, note] = external
    ? [' target="_blank" rel="noopener"', '<span class="sr-only"> (opens in a new tab)</span>']
    : ['', ''];
  return `<div><a href="${escapeHtml(href)}" class="btn" style="background-color: var(--accent); color: var(--dark);"${target}>${escapeHtml(a.button_label)}${note}</a></div>`;
}

/**
 * @param {{id: number, slug: string, headline: string, body: string, button_label?: string, button_url?: string, details?: string}} a
 * @returns {string} HTML
 */
export function renderBanner(a) {
  return `<section class="section" style="padding-top: 1.5rem; padding-bottom: 0;">
  <div class="container">
    <div id="announcement-${escapeHtml(a.id)}" class="announcement-banner" style="background-color: var(--primary); color: white; padding: 1.5rem; border-radius: var(--radius-lg); border: 2px solid var(--accent); box-shadow: var(--shadow-md); display: flex; flex-wrap: wrap; gap: 1rem; justify-content: space-between; align-items: center;">
      <div class="announcement-text">
        <h2 style="color: white; margin-bottom: 0.5rem; font-size: 1.5rem;">${escapeHtml(a.headline)}</h2>
        ${formatText(a.body)}
      </div>
      ${renderButton(a)}
    </div>
  </div>
</section>`;
}
