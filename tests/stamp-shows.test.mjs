/**
 * The stamp show tables: written by hand, so check that each row's hidden end
 * date agrees with the dates a visitor reads, and that finished shows go away.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { showUpcomingShows } from '../js/modules/stamp-shows.js';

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
        for (const { year, dates, name } of list) {
            const first = new Date(`${dates.split('&ndash;')[0]}, ${year} 12:00 UTC`);
            assert.equal(first.getUTCDay(), 5, `${name} should start on a Friday`);
        }
    });
}

test('both pages list the same shows', () => {
    assert.deepEqual(shows('index.html'), shows('meetings.html'));
});

for (const script of ['home', 'meetings']) {
    test(`js/pages/${script}.js puts the lists in order when the page starts`, () => {
        assert.match(read(`js/pages/${script}.js`), /^\s+showUpcomingShows\(\);$/m);
    });
}

function upcoming(rows, limit, now) {
    const list = rows.map(([ends, local]) => ({ dataset: local ? { ends, local: '' } : { ends }, hidden: false }));
    const table = { dataset: limit ? { limit } : {}, hidden: false, querySelectorAll: () => list };
    showUpcomingShows({ querySelectorAll: () => [table] }, new Date(now));
    return { table, shown: list.filter((r) => !r.hidden).map((r) => r.dataset.ends) };
}

test('a show stays through its last day in San Antonio, then goes', () => {
    const rows = [['2027-01-09'], ['2027-04-10']];
    assert.deepEqual(upcoming(rows, null, '2027-01-10T05:30:00Z').shown, ['2027-01-09', '2027-04-10']); // 11:30 PM on the 9th
    assert.deepEqual(upcoming(rows, null, '2027-01-10T06:30:00Z').shown, ['2027-04-10']); // 12:30 AM on the 10th
    assert.equal(upcoming(rows, null, '2027-04-12T12:00:00Z').table.hidden, true);
});

test('a short list shows the next few, and always the next San Antonio show', () => {
    const rows = [['2027-01-09'], ['2027-04-10'], ['2027-06-19'], ['2027-10-09', true], ['2027-10-30'], ['2027-12-01', true]];
    assert.deepEqual(upcoming(rows, '2', '2027-02-01T12:00:00Z').shown, ['2027-04-10', '2027-06-19', '2027-10-09']);
    assert.deepEqual(upcoming(rows, '2', '2027-10-01T12:00:00Z').shown, ['2027-10-09', '2027-10-30']);
});
