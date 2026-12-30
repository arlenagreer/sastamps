/**
 * worker/src/announcements/format.js: the only path from typed text to HTML.
 * Everything is escaped; links, bold and paragraphs are the only markup.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, formatText } from '../worker/src/announcements/format.js';

test('escapeHtml escapes the five characters and copes with no value', () => {
  assert.equal(escapeHtml(`<a href="x" id='y'>&`), '&lt;a href=&quot;x&quot; id=&#39;y&#39;&gt;&amp;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
});

test('hostile markup is inert', () => {
  assert.equal(formatText('<script>x</script>'), '<p>&lt;script&gt;x&lt;/script&gt;</p>');
  assert.doesNotMatch(formatText('javascript:alert(1)'), /<a/);
  assert.doesNotMatch(formatText('data:text/html,x'), /<a/);
  assert.equal(
    formatText('https://x.org/"onmouseover="alert(1)'),
    '<p><a href="https://x.org/" rel="noopener">https://x.org/</a>&quot;onmouseover=&quot;alert(1)</p>'
  );
  assert.doesNotMatch(formatText('**<img src=x onerror=alert(1)>**'), /<img/);
});

test('bold, a link with a query, and plain text together', () => {
  assert.equal(
    formatText('Hi **Jim** see https://x.org/a?b=1&c=2'),
    '<p>Hi <strong>Jim</strong> see <a href="https://x.org/a?b=1&amp;c=2" rel="noopener">https://x.org/a?b=1&amp;c=2</a></p>'
  );
});

test('curly quotes and emoji pass through', () => {
  assert.equal(formatText('“Stamps” – it’s fun 🎉'), '<p>“Stamps” – it’s fun 🎉</p>');
});

test('punctuation after a link stays outside it', () => {
  for (const end of ['.', ',', ')', '!', '?', '”', '...']) {
    assert.equal(formatText(`see https://x.org/a${end}`), `<p>see <a href="https://x.org/a" rel="noopener">https://x.org/a</a>${end}</p>`);
  }
  // A bracket that belongs to the address stays in it.
  assert.match(formatText('(https://x.org/a_(b))'), /^<p>\(<a href="https:\/\/x\.org\/a_\(b\)"/);
  assert.equal(formatText('https://...'), '<p>https://...</p>');
});

test('a bold link has no asterisk in its href', () => {
  assert.equal(formatText('**https://x.org**'), '<p><strong><a href="https://x.org" rel="noopener">https://x.org</a></strong></p>');
});

test('unpaired or empty bold marks are left as typed', () => {
  assert.equal(formatText('5 ** 2'), '<p>5 ** 2</p>');
  assert.equal(formatText('****'), '<p>****</p>');
});

test('email addresses link; an address inside a URL does not', () => {
  assert.equal(formatText('Write to jim@example.org.'), '<p>Write to <a href="mailto:jim@example.org">jim@example.org</a>.</p>');
  const url = formatText('https://user@host.org/');
  assert.equal((url.match(/<a /g) || []).length, 1);
  assert.doesNotMatch(url, /mailto:/);
});

test('an http link is kept as typed', () => {
  assert.match(formatText('http://x.org'), /href="http:\/\/x\.org"/);
});

test('blank lines make paragraphs, single newlines make breaks', () => {
  assert.equal(formatText('a\nb'), '<p>a<br>b</p>');
  assert.equal(formatText('a\r\n\r\nb'), '<p>a</p><p>b</p>');
  assert.equal(formatText('a\n\n\nb'), '<p>a</p><p>b</p>');
  assert.equal(formatText('\n a \n \n b \n'), '<p>a</p><p>b</p>');
  assert.equal(formatText(''), '');
  assert.equal(formatText(null), '');
});

test('5,000 characters of awkward input format quickly', () => {
  for (const s of ['a', ')', '*', '@', 'a.', 'a@', 'https://', '\n ']) {
    const text = `https://x.org/ ${s.repeat(Math.ceil(5000 / s.length))}`;
    const start = performance.now();
    formatText(text);
    assert.ok(performance.now() - start < 200, JSON.stringify(s));
  }
});
