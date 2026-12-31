/**
 * The glossary data: every term fits the schema, and every cross-reference
 * leads to a term that exists (glossary.js shows a missing one as dead text).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

const read = (path) => JSON.parse(readFileSync(new URL(`../data/${path}`, import.meta.url), 'utf8'));
const { terms, categories, metadata } = read('glossary/glossary.json');
const ids = new Set(terms.map((t) => t.id));

test('every term fits the schema', () => {
    const ajv = new Ajv({ allErrors: true, strict: false });
    addFormats(ajv);
    const validate = ajv.compile(read('schemas/glossary.schema.json'));
    for (const term of terms) {
        assert.ok(validate(term), `${term.id}: ${ajv.errorsText(validate.errors)}`);
        // The page and its filters use these, though the schema does not require them.
        assert.ok(term.difficulty, `${term.id} has no difficulty`);
        assert.ok(term.detailedDescription, `${term.id} has no description`);
    }
});

test('ids are unique, and no name belongs to two terms', () => {
    assert.equal(ids.size, terms.length);
    const names = terms.flatMap((t) => [t.term, ...(t.alternateNames || [])]).map((n) => n.toLowerCase());
    assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});

test('every cross-reference leads to another term', () => {
    for (const term of terms) {
        const refs = [...(term.relatedTerms || []), ...(term.seeAlso || []).map((s) => s.termId)];
        assert.deepEqual(refs.filter((id) => !ids.has(id) || id === term.id), [], term.id);
    }
});

test('every category is described, and the stated total is right', () => {
    const described = new Set(categories.map((c) => c.id));
    assert.deepEqual(terms.filter((t) => !described.has(t.category)).map((t) => t.id), []);
    assert.equal(metadata.totalTerms, terms.length);
});
