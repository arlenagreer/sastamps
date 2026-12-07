-- Release 3: the contact form and meeting RSVPs.
-- Spec: docs/superpowers/specs/2026-12-05-contact-rsvp-handler-design.md.
--
-- Numbered 0001 because release 3 ships before release 2 (owner decision 1,
-- 2026-12-05). Release 2's announcements migration becomes 0002.

-- Every accepted submission, recorded BEFORE its email is attempted, so a
-- failed send is never silently lost. Deleted after 90 days by the daily cron.
CREATE TABLE submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('contact', 'rsvp')),
  -- ISO 8601 UTC (Date.prototype.toISOString), so text order is time order.
  received_at TEXT NOT NULL,
  -- The validated fields only, as JSON.
  fields TEXT NOT NULL,
  -- Turnstile's verdict: 'pass', or 'stub-pass' under the local dev stub.
  turnstile TEXT NOT NULL,
  email_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (email_status IN ('pending', 'sent', 'failed', 'skipped')),
  email_error TEXT,
  -- 1 once the daily cron has retried the row (it retries each row once,
  -- then reports it in the digest).
  retried INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX submissions_received_at ON submissions (received_at);
CREATE INDEX submissions_unsent ON submissions (email_status, retried);

-- Rate limit: posts per client per 10-minute window. ip_hash is a salted
-- SHA-256 of the IP (secret IP_SALT), never the IP itself. Rows older than a
-- day are deleted by the daily cron.
CREATE TABLE rate_hits (
  ip_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, window_start)
);

-- Daily email cap: emails reserved per America/Chicago day ("YYYY-MM-DD").
-- Incremented atomically (INSERT ... ON CONFLICT ... RETURNING n), so
-- concurrent posts cannot overshoot the cap. Old days are deleted by the
-- daily cron.
CREATE TABLE email_days (
  day TEXT PRIMARY KEY,
  n INTEGER NOT NULL
);
