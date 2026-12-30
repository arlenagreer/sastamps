/**
 * The announcements table (worker/migrations/0003_announcements.sql).
 * `actor` is the signed-in person's email, `now` epoch ms.
 */
import { chicagoDate } from './window.js';
import { makeSlug } from './validate.js';

const FIELDS = ['headline', 'body', 'button_label', 'button_url', 'details', 'show_from', 'show_until', 'status'];
// Records, before a change, whether visitors could already see the row: that
// decides if its details page keeps serving after a take-down. Bound to today.
const SEEN = "was_public = MAX(was_public, status = 'published' AND show_from <= ?)";
const iso = (now) => new Date(now).toISOString();

export async function listAll(db) {
  const { results } = await db.prepare('SELECT * FROM announcements ORDER BY show_until DESC, id DESC').all();
  return results;
}

/** Every published announcement, whatever its dates (window.js picks by date). */
export async function listCurrent(db) {
  const { results } = await db.prepare("SELECT * FROM announcements WHERE status = 'published'").all();
  return results;
}

export const getById = (db, id) => db.prepare('SELECT * FROM announcements WHERE id = ?').bind(id).first();

export const getBySlug = (db, slug) => db.prepare('SELECT * FROM announcements WHERE slug = ?').bind(slug).first();

/** Adds a row under a new slug. Two saves at the same moment can pick the same one, hence the one retry. */
export async function insert(db, a, actor, now = Date.now()) {
  const attempt = async () => {
    const { results } = await db.prepare('SELECT slug FROM announcements').all();
    const columns = ['slug', ...FIELDS, 'created_by', 'created_at', 'updated_by', 'updated_at'];
    return db.prepare(
      `INSERT INTO announcements (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) RETURNING *`
    ).bind(
      makeSlug(a.headline, new Set(results.map((row) => row.slug))),
      ...FIELDS.map((field) => a[field]),
      actor, iso(now), actor, iso(now)
    ).first();
  };
  try {
    return await attempt();
  } catch (error) {
    if (!/UNIQUE constraint/i.test(String(error && error.message))) {throw error;}
    return attempt();
  }
}

/** Rewrites the typed fields and the status, or gives null if the row is no longer as it was at `seen`. The slug never changes. */
export const update = (db, id, a, actor, now, seen) =>
  db.prepare(
    `UPDATE announcements SET ${SEEN}, ${FIELDS.map((field) => `${field} = ?`).join(', ')}, updated_by = ?, updated_at = ? WHERE id = ? AND updated_at = ? RETURNING *`
  ).bind(chicagoDate(now), ...FIELDS.map((field) => a[field]), actor, iso(now), id, seen).first();

/** Sets the status alone. */
export const setStatus = (db, id, status, actor, now = Date.now()) =>
  db.prepare(
    `UPDATE announcements SET ${SEEN}, status = ?, updated_by = ?, updated_at = ? WHERE id = ? RETURNING *`
  ).bind(chicagoDate(now), status, actor, iso(now), id).first();

export const setNoticeError = (db, id, message) =>
  db.prepare('UPDATE announcements SET last_notice_error = ? WHERE id = ?').bind(message, id).run();
