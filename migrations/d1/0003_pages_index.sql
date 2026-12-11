-- Page-index access structures for the D1 lexical recovery slice (T3).
--
-- The `pages` table already exists (0002_sites.sql) with `UNIQUE(site_id, url)`
-- and `ON DELETE CASCADE`. This migration only adds indexes the T3 reads use:
-- same-site candidate scans ordered by freshness, and the bounded stale prune.
-- D1 stays lexical-only, so there is still no embedding column here.

CREATE INDEX idx_pages_site_last_seen ON pages (site_id, last_seen DESC);
