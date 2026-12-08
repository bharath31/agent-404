-- Sites, owner scoping, credentials, and trust transitions.
--
-- Timestamps are integer UTC milliseconds (see docs/d1-storage.md). NULL means
-- an absent value; booleans/JSON are not used on sites. Keys keep the existing
-- `key_`/`pk_`/`vf_`/`rc_` prefixes and are generated in the adapter, not here.

CREATE TABLE sites (
  id TEXT PRIMARY KEY NOT NULL,
  domain TEXT NOT NULL UNIQUE,
  api_key TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL UNIQUE,
  verification_token TEXT NOT NULL,
  verified_at INTEGER,
  reclaim_token TEXT,
  reclaim_requested_at INTEGER,
  owner_sub TEXT,
  created_at INTEGER NOT NULL,
  last_cron_at INTEGER,
  previous_api_key TEXT,
  previous_api_key_expires_at INTEGER,
  previous_public_key TEXT,
  previous_public_key_expires_at INTEGER,
  reindex_requested_at INTEGER
) STRICT;

-- Owner-scoped lookups plus the credential point reads. Partial indexes keep
-- the still-valid "previous" credentials small; NULL is never scanned for them.
CREATE INDEX idx_sites_domain ON sites (domain);
CREATE INDEX idx_sites_api_key ON sites (api_key);
CREATE INDEX idx_sites_public_key ON sites (public_key);
CREATE INDEX idx_sites_owner_sub ON sites (owner_sub);
CREATE INDEX idx_sites_previous_api_key ON sites (previous_api_key) WHERE previous_api_key IS NOT NULL;
CREATE INDEX idx_sites_previous_public_key ON sites (previous_public_key) WHERE previous_public_key IS NOT NULL;

-- The page index is a site-owned child. It exists in this migration (rather
-- than only the T3 page-index slice) because exact-domain deletion and reclaim
-- must invalidate it in the same guarded batch, and (site_id, url) uniqueness
-- is part of the trust boundary. T3 adds the bounded crawl/upsert and lexical
-- matcher; D1 stays lexical-only, so there is no embedding column.
CREATE TABLE pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  headings TEXT NOT NULL DEFAULT '[]',
  last_seen INTEGER NOT NULL,
  content_hash TEXT,
  UNIQUE (site_id, url)
) STRICT;

CREATE INDEX idx_pages_site_id ON pages (site_id);
