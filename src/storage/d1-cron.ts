import type { InstallProbe, SiteRecord } from "../types";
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

 /** Independent probe lease; attempts cool down even if a fetch fails. */
 async claimProbe(): Promise<{ site: SiteRecord; token: string } | null> {
  const token = crypto.randomUUID();
  const row = await this.db.prepare(`UPDATE sites SET probe_claim_token = ?, probe_claim_until = ${NOW} + 120000, probe_attempt_at = ${NOW}
   WHERE id = (SELECT s.id FROM sites s WHERE s.verified_at IS NOT NULL
    AND (s.probe_attempt_at IS NULL OR s.probe_attempt_at < ${NOW} - 3600000)
    AND (s.probe_claim_until IS NULL OR s.probe_claim_until < ${NOW})
    AND NOT EXISTS (SELECT 1 FROM install_probes p WHERE p.site_id = s.id AND p.probed_at >= ${NOW} - 172800000)
    ORDER BY s.probe_attempt_at NULLS FIRST, s.id LIMIT 1) RETURNING id`).bind(token).first<{ id: string }>();
  if (!row) return null;
  const site = await this.storage.getSite(row.id);
  if (!site?.verifiedAt) { await this.releaseProbe(row.id, token); return null; }
  return { site, token };
 }

 async releaseProbe(id: string, token: string): Promise<void> {
  await this.db.prepare("UPDATE sites SET probe_claim_token = NULL, probe_claim_until = NULL WHERE id = ? AND probe_claim_token = ?").bind(id, token).run();
 }

 async completeProbe(site: SiteRecord, token: string, probe: Omit<InstallProbe, "id" | "probedAt">): Promise<boolean> {
  if (probe.siteId !== site.id || !site.verifiedAt) return false;
  const guard = `id = ? AND owner_sub IS ? AND verification_token = ? AND verified_at = ?
    AND probe_claim_token = ? AND probe_claim_until > ${NOW}`;
  const args = [site.id, site.ownerSub, site.verificationToken, Date.parse(site.verifiedAt), token];
  const results = await this.db.batch([
   this.db.prepare(`INSERT INTO install_probes
    (site_id, probed_at, probe_path, status, verdict, has_link_headers, has_json_ld, link_header, summary, source)
    SELECT id, ${NOW}, ?, ?, ?, ?, ?, ?, ?, 'cron' FROM sites WHERE ${guard}`).bind(probe.probePath, probe.status, probe.verdict,
     Number(probe.hasLinkHeaders), Number(probe.hasJsonLd), probe.linkHeader, probe.summary, ...args),
   this.db.prepare(`UPDATE sites SET probe_claim_token = NULL, probe_claim_until = NULL WHERE ${guard}`).bind(...args),
  ]);
  return (results[0].meta?.changes ?? 0) === 1;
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
