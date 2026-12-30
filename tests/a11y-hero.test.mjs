/**
 * axe cannot measure text over a photo, so scripts/a11y-check.js allows that
 * one finding on the hero. This is what earns the exception: the overlay alone
 * keeps white hero text at WCAG AA (4.5:1) over any photo, even a white one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const styles = readFileSync('css/styles.css', 'utf8');
const critical = readFileSync('css/critical.css', 'utf8');

const luminance = (rgb) => rgb
  .map((c) => c / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);

test('white hero text is readable over any photo', () => {
  const rule = /\.hero-overlay::before\s*\{([^}]*)\}/.exec(styles)[1];
  const stops = [...rule.matchAll(/rgb\((\d+), (\d+), (\d+), ([\d.]+)\)/g)].map((m) => m.slice(1).map(Number));
  assert.equal(stops.length, 2, 'the overlay is a two-stop gradient');
  for (const [r, g, b, alpha] of stops) {
    const overWhite = [r, g, b].map((c) => c * alpha + 255 * (1 - alpha));
    const ratio = 1.05 / (luminance(overWhite) + 0.05);
    assert.ok(ratio >= 4.5, `contrast over a white photo is ${ratio.toFixed(2)}:1`);
  }
});

test('hero text is white, and every photo hero has the overlay', () => {
  assert.match(critical, /\.hero, \.hero h1 \{\s*color: var\(--white\);/);
  assert.match(critical + styles, /--white:\s*(#fff|#ffffff|white)\b/i);
  for (const page of ['about', 'archive', 'contact', 'glossary', 'index', 'meetings', 'membership', 'newsletter', 'resources']) {
    const hero = /<section class="([^"]*\bhero\b[^"]*)"/.exec(readFileSync(`${page}.html`, 'utf8'))[1];
    assert.match(hero, /\bhero-overlay\b/, page);
  }
});
