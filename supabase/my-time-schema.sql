-- ═══════════════════════════════════════════════════════════════════════════
-- My Time (Delivery Time → Time Entries) — calendar links
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Run by hand in the Supabase SQL editor. Safe to re-run.
--
-- The time entries themselves live ONLY in NetSuite (timebill). These two
-- tables hold what NetSuite can't: which Google Calendar meeting an entry came
-- from, and which project/task each recurring meeting goes to.
--
-- Optional: without them, entries still save; meetings just aren't marked as
-- logged and recurring meetings don't pre-fill next week.

-- Which NetSuite entry was made from which calendar event, so a meeting is never
-- logged twice. Several rows per event are allowed (one meeting split across
-- two tasks).
CREATE TABLE IF NOT EXISTS my_time_event_links (
  user_email   text        NOT NULL,
  event_id     text        NOT NULL,   -- Google Calendar event id (one occurrence)
  timebill_id  bigint      NOT NULL,   -- NetSuite timebill internal id
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_email, event_id, timebill_id)
);
CREATE INDEX IF NOT EXISTS my_time_event_links_timebill ON my_time_event_links (user_email, timebill_id);

-- The project/task last used for a recurring meeting, so the Monday status call
-- is pre-filled every week after the first.
CREATE TABLE IF NOT EXISTS my_time_series_defaults (
  user_email          text        NOT NULL,
  recurring_event_id  text        NOT NULL,
  project_id          bigint      NOT NULL,
  task_id             bigint,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_email, recurring_event_id)
);

-- Server-side access only (service role). No policies = no anon/auth access.
ALTER TABLE my_time_event_links     ENABLE ROW LEVEL SECURITY;
ALTER TABLE my_time_series_defaults ENABLE ROW LEVEL SECURITY;
