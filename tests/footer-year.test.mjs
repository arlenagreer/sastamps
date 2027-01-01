/**
 * The copyright year in the footer: written in the HTML for visitors without
 * JavaScript, and moved on by the page's script each January.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { showCurrentYear } from '../js/utils/footer-year.js';

const root = new URL('../', import.meta.url);
const pages = [...readdirSync(root).filter((f) => f.endsWith('.html')), 'admin/index.html'];

const yearAfter = (written, now) => {
    const el = { textContent: written };
    showCurrentYear({ querySelectorAll: () => [el] }, new Date(now));
    return el.textContent;
};

test('the year moves on in a later year', () => {
    assert.equal(yearAfter('2027', '2028-01-02T12:00:00'), '2028');
});

test('the year stays the same within the year, and never goes back', () => {
    assert.equal(yearAfter('2027', '2027-12-30T12:00:00'), '2027');
    assert.equal(yearAfter('2027', '2001-06-01T12:00:00'), '2027');
});

test('every copyright line has a year the script can find', () => {
    let lines = 0;
    for (const page of pages) {
        for (const line of readFileSync(new URL(page, root), 'utf8').split('\n').filter((l) => l.includes('&copy;'))) {
            assert.match(line, /&copy; <span data-current-year>\d{4}<\/span> San Antonio Philatelic Association/, page);
            lines += 1;
        }
    }
    assert.equal(lines, 12);
});
