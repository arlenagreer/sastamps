/**
 * Screen-reader users navigate by heading level, so no page may skip one
 * (an h1 followed by an h3 with no h2). The design detector flagged
 * contact.html and glossary.html for this on 2026-12-05.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SITE_PAGES } = require('../scripts/build-search-index');
const ROOT = path.resolve(import.meta.dirname, '..');

// Heading levels in document order; script bodies are not the outline.
const levels = (html) => [...html.replace(/<script\b[\s\S]*?<\/script>/gi, '')
  .matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));

for (const { file } of SITE_PAGES) {
  test(`${file} never skips a heading level`, () => {
    const seen = levels(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    assert.ok(seen.length > 0, 'no headings read');
    seen.forEach((level, i) => {
      if (i > 0) assert.ok(level <= seen[i - 1] + 1, `h${seen[i - 1]} then h${level} (heading ${i + 1})`);
    });
  });
}
