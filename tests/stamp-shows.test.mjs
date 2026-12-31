/**
 * The stamp show tables: written by hand, so check that each row's hidden end
 * date agrees with the dates a visitor reads, and that finished shows go away.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { hidePastShows } from '../js/modules/stamp-shows.js';

const read = (page) => readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');

function shows(page) {
    const table = /<table data-stamp-shows[\s\S]*?<\/table>/.exec(read(page))[0];
    const year = /<caption[^>]*>[^<]*(\d{4})/.exec(table)[1];
    const rows = table.split('<tr').slice(2); // [0] is before the table head, [1] is the head
    return rows.map((row) => {
        const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
        return { year, ends: /data-ends="([^"]*)"/.exec(row)?.[1], dates: cells[0], name: cells[1], place: cells[2] };
    });
}

for (const page of ['index.html', 'meetings.html']) {
    test(`${page}: every show has the end date its row shows, in order`, () => {
        const list = shows(page);
        assert.ok(list.length > 0);
        for (const { year, ends, dates, name } of list) {
            const [first, last] = dates.split('&ndash;');
            const lastDay = /[A-Za-z]/.test(last) ? last : `${first.split(' ')[0]} ${last}`;
            const day = new Date(`${lastDay}, ${year} 12:00 UTC`).toISOString().slice(0, 10);
            assert.equal(ends, day, name);
        }
        assert.deepEqual(list.map((s) => s.ends), list.map((s) => s.ends).sort());
    });
}

test('the home page repeats shows from the meetings page exactly', () => {
    const all = shows('meetings.html').map((s) => JSON.stringify(s));
    for (const show of shows('index.html')) {
        assert.ok(all.includes(JSON.stringify(show)), show.name);
    }
});

test('a show stays through its last day in San Antonio, then is hidden', () => {
    const row = { dataset: { ends: '2027-01-09' }, hidden: false };
    const root = { querySelectorAll: () => [row] };
    hidePastShows(root, new Date('2027-01-10T05:30:00Z')); // 11:30 PM on the 9th
    assert.equal(row.hidden, false);
    hidePastShows(root, new Date('2027-01-10T06:30:00Z')); // 12:30 AM on the 10th
    assert.equal(row.hidden, true);
});
