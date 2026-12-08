-- Cron claims are leases, not success checkpoints. Failed attempts cool down
-- independently so an unreachable site cannot monopolize the oldest backlog.
ALTER TABLE sites ADD COLUMN cron_attempt_at INTEGER;
ALTER TABLE sites ADD COLUMN cron_claim_token TEXT;
ALTER TABLE sites ADD COLUMN cron_claim_until INTEGER;
CREATE INDEX idx_sites_cron_due ON sites (cron_attempt_at, last_cron_at, id) WHERE verified_at IS NOT NULL;
