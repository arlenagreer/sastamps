/**
 * What search engines and link previews show for each page. The title and
 * description are repeated in the link-preview tags, so an edit to one copy
 * must not leave the others behind.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { sitePages, deployableFiles } = createRequire(import.meta.url)('../scripts/lib/site.js');

const pages = sitePages(root, deployableFiles(root))
    .map((page) => ({ page, html: readFileSync(path.join(root, page), 'utf8') }))
    .filter(({ html }) => !/<meta\s+name="robots"\s+content="[^"]*noindex/.test(html) && html.includes('og:title'));

const title = (html) => /<title>([^<]*)<\/title>/.exec(html)?.[1];
const meta = (html, key) => new RegExp(`<meta\\s+(?:name|property)="${key}"\\s+content="([^"]*)"`).exec(html)?.[1];

test('every page has its own title and description', () => {
    assert.ok(pages.length >= 9, `only ${pages.length} pages checked`);
    for (const read of [title, (html) => meta(html, 'description')]) {
        const values = pages.map(({ html }) => read(html));
        assert.ok(values.every(Boolean), 'a page has none');
        assert.equal(new Set(values).size, values.length, 'two pages share one');
    }
});

for (const { page, html } of pages) {
    test(`${page}: link previews show the page's own title and description`, () => {
        for (const site of ['og', 'twitter']) {
            const shown = meta(html, `${site}:title`);
            if (site === 'twitter' && shown === undefined) { continue; }
            assert.equal(shown, title(html));
            assert.equal(meta(html, `${site}:description`), meta(html, 'description'));
        }
    });
}

test('the home page says where the stamp club is', () => {
    const home = pages.find(({ page }) => page === 'index.html').html;
    assert.match(title(home), /^Stamp Club in San Antonio, Texas - /);
});
