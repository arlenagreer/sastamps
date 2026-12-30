/**
 * Typed text to HTML. The one place an announcement's text becomes markup, in
 * the Worker and in the admin preview alike (so: no regex lookbehind, which
 * older Safari cannot parse).
 *
 * The raw text is cut into pieces first (paragraphs, bold runs, links) and
 * every piece is escaped as it is written out, so nothing typed can become a
 * tag or leave an attribute.
 */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' };

export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

const BOLD = /\*\*([\s\S]+?)\*\*/g;
// A web address, or a bare email address. The lengths are bounded so a long
// run of letters cannot make the search quadratic.
const LINK = /https?:\/\/[^\s<>"]+|[a-z0-9][a-z0-9._+-]{0,63}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}/gi;
const TRAILING = /[.,!?;:'"’”»…)\]}*]/;

// Length of a matched address without the punctuation that follows it in the
// sentence. A closing bracket stays when its opening one is in the address.
function addressLength(url) {
  let unmatched = url.split(')').length - url.split('(').length;
  let end = url.length;
  while (end > 0 && TRAILING.test(url[end - 1])) {
    if (url[end - 1] === ')') {
      if (unmatched <= 0) {break;}
      unmatched--;
    }
    end--;
  }
  return end;
}

const plain = (text) => escapeHtml(text).replace(/\n/g, '<br>');

function linkify(text) {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    let [address] = match;
    let href = `mailto:${address}`;
    let rel = '';
    if (/^https?:\/\//i.test(address)) {
      address = address.slice(0, addressLength(address));
      if (!/^https?:\/\/[^/]/i.test(address)) {continue;}
      href = address;
      rel = ' rel="noopener"';
    }
    out += `${plain(text.slice(last, match.index))}<a href="${escapeHtml(href)}"${rel}>${escapeHtml(address)}</a>`;
    last = match.index + address.length;
  }
  return out + plain(text.slice(last));
}

function inline(text) {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(BOLD)) {
    out += `${linkify(text.slice(last, match.index))}<strong>${linkify(match[1])}</strong>`;
    last = match.index + match[0].length;
  }
  return out + linkify(text.slice(last));
}

/**
 * @param {string} text - as typed: blank lines split paragraphs, `**x**` is bold
 * @returns {string} HTML
 */
export function formatText(text) {
  return String(text ?? '')
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .join('\n')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/^\n|\n$/g, ''))
    .filter(Boolean)
    .map((paragraph) => `<p>${inline(paragraph)}</p>`)
    .join('');
}
