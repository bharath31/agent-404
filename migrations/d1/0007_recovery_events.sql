-- Durable recovery observations, tenant-owned and deleted with their site.
CREATE TABLE recovery_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  dead_url TEXT NOT NULL,
  suggested_urls TEXT NOT NULL,
  agent_category TEXT NOT NULL,
  user_agent TEXT,
  client_hash TEXT,
  created_at INTEGER NOT NULL,
  recovered INTEGER NOT NULL DEFAULT 0,
  recovered_url TEXT,
  recovery_latency_ms INTEGER
) STRICT;
CREATE INDEX idx_recovery_events_site_time ON recovery_events(site_id, created_at DESC, id DESC);
