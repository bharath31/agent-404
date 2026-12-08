-- Public audit funnel events are independent of site ownership, as in Postgres.
CREATE TABLE funnel_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  step TEXT NOT NULL,
  domain TEXT,
  metadata TEXT,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_funnel_events_step ON funnel_events (step);
CREATE INDEX idx_funnel_events_created_at ON funnel_events (created_at);
