-- Each row summarizes only observations removed atomically from suggestion_logs.
CREATE TABLE suggestion_daily_rollups (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0),
  last_created_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, day)
) STRICT;
CREATE INDEX idx_suggestion_logs_retention ON suggestion_logs (created_at, id);
