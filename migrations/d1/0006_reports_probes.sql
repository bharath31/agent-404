-- Public standing reports and tenant-owned install observations.
CREATE TABLE audit_reports (
  id TEXT PRIMARY KEY, domain TEXT NOT NULL, created_at INTEGER NOT NULL,
  score INTEGER NOT NULL, claudebot_probe TEXT NOT NULL, summary TEXT NOT NULL,
  permalink TEXT NOT NULL, og_image_url TEXT NOT NULL, analysis TEXT
) STRICT;
CREATE TABLE install_probes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  probed_at INTEGER NOT NULL, probe_path TEXT NOT NULL, status INTEGER NOT NULL,
  verdict TEXT NOT NULL, has_link_headers INTEGER NOT NULL, has_json_ld INTEGER NOT NULL,
  link_header TEXT, summary TEXT, source TEXT NOT NULL
) STRICT;
CREATE INDEX idx_install_probes_site_time ON install_probes(site_id, probed_at DESC, id DESC);
