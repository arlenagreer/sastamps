/**
 * The announcements table (worker/migrations/0003_announcements.sql).
 */

/** Every published announcement, whatever its dates (window.js picks by date). */
export async function listCurrent(db) {
  const { results } = await db.prepare("SELECT * FROM announcements WHERE status = 'published'").all();
  return results;
}
