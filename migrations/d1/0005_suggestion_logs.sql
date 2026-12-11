-- Suggestion observations are tenant-owned and remain raw until safe rollups
-- and retention are implemented. Labels describe actual sampled observations.
CREATE TABLE suggestion_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  dead_url TEXT NOT NULL,
  suggested_urls TEXT NOT NULL,
  scores TEXT,
  match_types TEXT,
  created_at INTEGER NOT NULL,
  label TEXT CHECK (label IN ('correct', 'incorrect')),
  label_notes TEXT,
  labeled_at INTEGER,
  labeled_by TEXT
) STRICT;
CREATE INDEX idx_suggestion_logs_site_time ON suggestion_logs (site_id, created_at, id);
CREATE INDEX idx_suggestion_logs_unlabeled ON suggestion_logs (created_at DESC) WHERE label IS NULL;
