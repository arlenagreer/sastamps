-- Release 2: homepage announcements.
-- Spec: docs/superpowers/specs/2026-10-22-cloudflare-announcements-design.md.
--
-- Same database as the forms (0001, 0002). Applied by hand before the
-- announcements switch is turned on; nothing reads this table until then.
--
-- Rows are never deleted: an announcement taken down keeps its row, because
-- its details page keeps serving the links already emailed to members.
CREATE TABLE announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Set when the row is created and never changed, for the same reason.
  slug TEXT NOT NULL UNIQUE,
  headline TEXT NOT NULL,
  body TEXT NOT NULL,
  button_label TEXT,
  button_url TEXT,
  details TEXT,
  -- America/Chicago calendar days, "YYYY-MM-DD", both inclusive.
  show_from TEXT NOT NULL,
  show_until TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'taken_down')),
  -- 1 if visitors could see it before it was taken down. A draft, or an
  -- announcement withdrawn before its first day, must not become public by
  -- being taken down.
  was_public INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  -- ISO 8601 UTC (Date.prototype.toISOString).
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Why the owner's notice of the last change was not emailed, or NULL.
  last_notice_error TEXT
);

CREATE INDEX announcements_status ON announcements (status, show_until);
