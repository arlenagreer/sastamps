/**
 * A D1 stand-in for node:test, backed by a real in-memory SQLite database
 * (node:sqlite) with every migration in worker/migrations applied, so tests
 * run the handler's actual SQL. Implements the subset of the D1 API the
 * Worker uses: prepare().bind().first()/all()/run(), and batch().
 *
 * `calls` logs every executed statement's SQL, so a test can assert that a
 * request made no INSERT. Not a test file itself (no .test. in the name).
 */
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';

const MIGRATIONS = new URL('../../worker/migrations/', import.meta.url);

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  const calls = [];

  function statement(sql, args = []) {
    const exec = (fn) => {
      calls.push(sql);
      return fn(db.prepare(sql));
    };
    return {
      sql,
      args,
      bind: (...values) => statement(sql, values),
      async first(column) {
        const row = exec((s) => s.get(...args));
        if (row === undefined) {return null;}
        return column ? row[column] : { ...row };
      },
      async all() {
        return { success: true, results: exec((s) => s.all(...args)).map((r) => ({ ...r })) };
      },
      async run() {
        const info = exec((s) => s.run(...args));
        return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
      }
    };
  }

  return {
    calls,
    db,
    prepare: (sql) => statement(sql),
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of statements) {out.push(await s.run());}
        db.exec('COMMIT');
        return out;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    // Test helpers, not D1 API.
    rows: (table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((r) => ({ ...r }))
  };
}
