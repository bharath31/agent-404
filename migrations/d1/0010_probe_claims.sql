-- Separate leases and cooldowns keep probing independent of sitemap work.
ALTER TABLE sites ADD COLUMN probe_attempt_at INTEGER;
ALTER TABLE sites ADD COLUMN probe_claim_token TEXT;
ALTER TABLE sites ADD COLUMN probe_claim_until INTEGER;
CREATE INDEX idx_sites_probe_due ON sites (probe_attempt_at, id) WHERE verified_at IS NOT NULL;
