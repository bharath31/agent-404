import type { SiteRecord } from "../types";
import type { D1Database } from "./d1-types";
import { D1Storage } from "./d1-sites";

const NOW = "CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER)";

/** Each invocation claims only one site at a time. Claims expire after two
 * minutes; failed attempts cool down for one hour, allowing the backlog to
 * advance without treating failure as a successful checkpoint. */
export class D1Cron {
 constructor(private readonly db: D1Database, private readonly storage: D1Storage) {}

 async claim(): Promise<{ site: SiteRecord; token: string } | null> {
  const token = crypto.randomUUID();
  const row = await this.db.prepare(`UPDATE sites SET cron_claim_token = ?, cron_claim_until = ${NOW} + 120000, cron_attempt_at = ${NOW}
   WHERE id = (SELECT id FROM sites WHERE verified_at IS NOT NULL
    AND (last_cron_at IS NULL OR last_cron_at < ${NOW} - 72000000)
    AND (cron_attempt_at IS NULL OR cron_attempt_at < ${NOW} - 3600000)
    AND (cron_claim_until IS NULL OR cron_claim_until < ${NOW})
    ORDER BY cron_attempt_at NULLS FIRST, last_cron_at NULLS FIRST, id LIMIT 1)
   RETURNING id`).bind(token).first<{ id: string }>();
  if (!row) return null;
  const site = await this.storage.getSite(row.id);
  if (!site?.verifiedAt) { await this.release(row.id, token); return null; }
  return { site, token };
 }

 async release(id: string, token: string): Promise<void> {
  await this.db.prepare("UPDATE sites SET cron_claim_token = NULL, cron_claim_until = NULL WHERE id = ? AND cron_claim_token = ?").bind(id, token).run();
 }

 /** Transactional guarded prune and checkpoint. The lease, owner, verification
  * generation and due checkpoint must all still match. Delete at most 1000
  * stale pages; the next successful crawl continues any remaining work. */
 async complete(site: SiteRecord, token: string): Promise<{ completed: boolean; pruned: number }> {
  const guard = `id = ? AND cron_claim_token = ? AND cron_claim_until > ${NOW}
   AND owner_sub IS ? AND verification_token = ? AND verified_at IS ?`;
  const args = [site.id, token, site.ownerSub, site.verificationToken, site.verifiedAt ? Date.parse(site.verifiedAt) : null];
  const results = await this.db.batch([
   this.db.prepare(`DELETE FROM pages WHERE id IN (SELECT id FROM pages WHERE site_id = ? AND last_seen < ${NOW} - 2592000000 ORDER BY id LIMIT 1000)
    AND EXISTS (SELECT 1 FROM sites WHERE ${guard})`).bind(site.id, ...args),
   this.db.prepare(`UPDATE sites SET last_cron_at = ${NOW}, cron_claim_token = NULL, cron_claim_until = NULL WHERE ${guard}`).bind(...args),
  ]);
  return { completed: (results[1].meta?.changes ?? 0) === 1, pruned: results[0].meta?.changes ?? 0 };
 }
}
