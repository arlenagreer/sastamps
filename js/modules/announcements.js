/**
 * Homepage announcements: fills the #announcements placeholder with the
 * banners the Worker renders (worker/src/announcements/current.js), which has
 * already escaped everything in them.
 *
 * The placeholder's data-enabled is the page's half of the release switch.
 * While it is not "true" no request is made at all: the endpoint answers 404
 * until then, and browsers log a failed request as a console error.
 * tests/worker-config.test.mjs keeps it equal to ANNOUNCEMENTS_ENABLED.
 */
import { fetchJSON } from '../utils/fetch-json.js';

export async function showAnnouncements(doc = document, load = fetchJSON) {
  const slot = doc.getElementById('announcements');
  if (!slot || slot.dataset.enabled !== 'true') {return;}
  try {
    const { html } = await load('/api/announcements/current');
    if (typeof html !== 'string' || !html) {return;}
    slot.innerHTML = html;
    slot.hidden = false;
  } catch {
    // No banner is the right outcome; the rest of the page does not need it.
  }
}
