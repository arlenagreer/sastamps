/**
 * worker/src/announcements/render.js: the homepage banner. The Worker and the
 * admin preview use this one renderer.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpsUrl, renderBanner } from '../worker/src/announcements/render.js';

const item = (over = {}) => ({
  id: 1, slug: 'spring-bourse', headline: 'Spring bourse', body: 'Come along',
  button_label: null, button_url: null, details: null, ...over
});

test('the headline is escaped and the text formatted', () => {
  const html = renderBanner(item({ headline: '<b>Big</b> & "new"', body: 'Hi **Jim**\n\n<i>x</i>' }));
  assert.match(html, /id="announcement-1"/);
  assert.match(html, /<h2[^>]*>&lt;b&gt;Big&lt;\/b&gt; &amp; &quot;new&quot;<\/h2>/);
  assert.match(html, /<p>Hi <strong>Jim<\/strong><\/p><p>&lt;i&gt;x&lt;\/i&gt;<\/p>/);
  assert.doesNotMatch(html, /<[bi]>/);
});

test('no label, no button', () => {
  assert.doesNotMatch(renderBanner(item()), /<a /);
  assert.doesNotMatch(renderBanner(item({ button_url: 'https://x.org/' })), /<a /);
});

test('a web-link button opens in a new tab and says so', () => {
  const html = renderBanner(item({ button_label: 'Buy <now>', button_url: 'https://x.org/?a=1&b="2' }));
  assert.match(html, /<a href="https:\/\/x\.org\/\?a=1&amp;b=%222" class="btn"[^>]*target="_blank" rel="noopener">Buy &lt;now&gt;/);
  assert.match(html, /opens in a new tab/);
});

test('a details button goes to the details page in the same tab', () => {
  const html = renderBanner(item({ button_label: 'Details', details: 'Long text' }));
  assert.match(html, /<a href="\/announcements\/spring-bourse" class="btn"/);
  assert.doesNotMatch(html, /_blank/);
});

test('a button address that is not https gives no button', () => {
  for (const button_url of ['javascript:x', 'http://x.org/', 'data:text/html,x', '//x.org', 'nonsense']) {
    assert.equal(httpsUrl(button_url), null, button_url);
    assert.doesNotMatch(renderBanner(item({ button_label: 'Go', button_url })), /<a /, button_url);
  }
  assert.doesNotMatch(renderBanner(item({ button_label: 'Go' })), /<a /);
});
