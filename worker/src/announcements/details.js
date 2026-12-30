/**
 * GET /announcements/:slug: an announcement's own page, in the site's frame.
 *
 * The frame is the built 404.html, the one page whose links all work from any
 * path. Once public, a page keeps serving after its announcement has expired
 * or been taken down, because its link has been emailed to members.
 */
import { serveSite } from '../routes.js';
import { escapeHtml, formatText } from './format.js';
import { getBySlug } from './store.js';
import { chicagoDate, isPast } from './window.js';

const CLUB = 'San Antonio Philatelic Association';
const HTML = 'text/html; charset=utf-8';

// `text` is a function so that a "$&" in typed text is not a replacement pattern.
function swap(html, pattern, text) {
  if (!pattern.test(html)) {throw new Error(`404.html has no ${pattern}`);}
  return html.replace(pattern, text);
}

function fillShell(shellHtml, { title, main, index }) {
  let html = swap(shellHtml, /<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(title)}</title>`);
  html = swap(html, /<meta name="description"[^>]*>/, () => `<meta name="description" content="${escapeHtml(title)}">`);
  html = swap(html, /(?:<!--[^>]*-->\s*)?<style>[\s\S]*?<\/style>\s*/, () => '');
  if (index) {html = swap(html, /<meta name="robots"[^>]*>\s*/, () => '');}
  return swap(html, /(<main id="main-content"[^>]*>)[\s\S]*?(<\/main>)/, (_, open, close) => `${open}
        <section class="section">
            <div class="container announcement-page">
${main}
            </div>
        </section>
    ${close}`);
}

const longDate = (day) => new Date(`${day}T00:00:00Z`)
  .toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });

/**
 * @param {string} shellHtml - the site's 404.html
 * @param {Object} a - the announcement
 * @param {number|Date} now
 * @returns {string}
 */
export function renderDetailsPage(shellHtml, a, now) {
  const past = isPast(a, now);
  // Taken down early, its last day never came: give only the first.
  const until = a.status === 'taken_down' ? '' : `, ${past ? 'shown' : 'showing'} through ${longDate(a.show_until)}`;
  return fillShell(shellHtml, {
    title: `${a.headline} - ${CLUB}`,
    index: !past,
    main: `${past ? '<p class="announcement-past"><strong>This event has passed.</strong></p>\n' : ''}<h1>${escapeHtml(a.headline)}</h1>
${formatText(a.details || a.body)}
<p class="announcement-dates">Posted ${longDate(a.show_from)}${until}.</p>`
  });
}

function isPublic(a, now) {
  if (a.status === 'taken_down') {return a.was_public === 1;}
  return a.status === 'published' && a.show_from <= chicagoDate(now);
}

async function loadShell(request, env) {
  const res = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url)));
  if (!res.ok) {throw new Error(`404.html: HTTP ${res.status}`);}
  return res.text();
}

// Not a 404: the page may well exist, and a search engine would drop it.
async function unavailable(request, env) {
  const headers = { 'cache-control': 'no-store', 'retry-after': '300' };
  const text = 'This page is not available right now. Please try again in a few minutes.';
  try {
    const html = fillShell(await loadShell(request, env), {
      title: `Temporarily unavailable - ${CLUB}`,
      index: false,
      main: `<h1>Temporarily unavailable</h1>\n<p>${text}</p>`
    });
    return new Response(html, { status: 503, headers: { ...headers, 'content-type': HTML } });
  } catch {
    return new Response(text, { status: 503, headers });
  }
}

/**
 * @param {Request} request - a GET or HEAD
 * @param {Object} env
 * @param {string} slug
 * @param {number} [now]
 * @returns {Promise<Response>}
 */
export async function handleDetails(request, env, slug, now = Date.now()) {
  try {
    const a = await getBySlug(env.DB, slug);
    if (!a || !isPublic(a, now)) {return await serveSite(request, env);}
    const html = renderDetailsPage(await loadShell(request, env), a, now);
    return new Response(html, { headers: { 'content-type': HTML, 'cache-control': 'max-age=60' } });
  } catch (error) {
    console.error('announcements: details page failed', error);
    return unavailable(request, env);
  }
}
