/**
 * The resource guides: links between guides lead somewhere, and a guide is
 * credited to the club, not to a committee it does not have.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const { resources, metadata } = JSON.parse(
    readFileSync(new URL('../data/members/resources.json', import.meta.url), 'utf8')
);
const ids = new Set(resources.map((r) => r.id));

test('every related guide exists', () => {
    for (const r of resources) {
        assert.deepEqual((r.relatedResources || []).filter((id) => !ids.has(id) || id === r.id), [], r.id);
    }
    assert.equal(metadata.totalResources, resources.length);
});

test('links inside a guide to our own pages lead to a page', () => {
    for (const r of resources) {
        for (const [, target] of r.content.matchAll(/\]\((?!https?:)([^)#]+)[^)]*\)/g)) {
            assert.ok(existsSync(new URL(`../${target}`, import.meta.url)), `${r.id}: ${target}`);
        }
    }
});

test('guides are credited to the club', () => {
    for (const r of resources) {
        assert.equal(r.author.name, 'San Antonio Philatelic Association', r.id);
    }
});
