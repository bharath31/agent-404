import type {
	PageRecord,
	SiteRecord,
	SiteStats,
	SuggestionLog,
	MatchQualityStats,
	FunnelStep,
	FunnelConversionMetrics,
	RecoveryEvent,
	RecoveryRateStats,
	AgentCategory,
	StandingAuditReport,
	InstallProbe,
} from "../types";
import type { StorageAdapter } from "./interface";
import type {
	ActivityPage,
	ActivityPageOptions,
	IndexedPagePage,
	IndexedPagePageOptions,
	RotateSiteKeyOutcome,
	SiteInstallation,
	SiteKeyKind,
	SiteOverview,
	SiteSettings,
	SiteSummary,
} from "../data/dashboard";
import { dashboardSiteStatus, decodeDashboardCursor, encodeDashboardCursor } from "../data/dashboard";
import { verificationTxtName, wellKnownUrl } from "../engine/domain-verify";
import { normalizePathname } from "../engine/url-normalize";
import type { D1Database } from "./d1-types";

// Use the DB clock inside guarded statements, not the clock at read time, so
// concurrency checks (claim validity, rotation overlap) are race-safe.
const NOW_MS = "CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER)";

interface SiteRow {
	id: string;
	domain: string;
	api_key: string;
	public_key: string | null;
	verified_at: number | null;
	verification_token: string | null;
	reclaim_token: string | null;
	reclaim_requested_at: number | null;
	owner_sub: string | null;
	created_at: number;
	last_cron_at: number | null;
	previous_api_key: string | null;
	previous_api_key_expires_at: number | null;
	previous_public_key: string | null;
	previous_public_key_expires_at: number | null;
	reindex_requested_at: number | null;
	matched_key_type?: "secret" | "public";
}

interface PageRow {
	id: number;
	site_id: string;
	url: string;
	title: string;
	description: string;
	headings: string;
	last_seen: number;
	content_hash: string | null;
}

interface RecoveryRow {
 id: number; site_id: string; dead_url: string; suggested_urls: string; agent_category: AgentCategory;
 user_agent: string | null; client_hash: string | null; created_at: number; recovered: number;
 recovered_url: string | null; recovery_latency_ms: number | null;
}

export class StorageNotPortedError extends Error {
	constructor(method: string) {
		super(`D1 storage does not implement ${method}`);
		this.name = "StorageNotPortedError";
	}
}

export function isStorageNotPortedError(error: unknown): boolean {
	return (
		error instanceof StorageNotPortedError ||
		(error instanceof Error && error.name === "StorageNotPortedError")
	);
}

/** Surfaced so the site-create handler can re-read and return the existing
 * idempotency outcome without exposing another tenant's secret key. */
export class DuplicateSiteError extends Error {
	constructor(cause?: unknown) {
		super(`duplicate site domain: ${cause instanceof Error ? cause.message : String(cause ?? "")}`);
		this.name = "DuplicateSiteError";
	}
}

function isUniqueConstraintError(error: unknown): boolean {
	return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

function isoOrNull(ms: number | null): string | null {
	return ms == null ? null : new Date(ms).toISOString();
}

export class D1Storage implements StorageAdapter {
	constructor(readonly db: D1Database) {}

	/** D1 has no vector index. The suggest/crawl paths must dispatch on this
	 * flag *before* generating or looking up embeddings, so an embedding
	 * credential configured in the Worker is never called on this adapter. */
	readonly supportsVectorSearch = false;

	private notPorted(method: string): Promise<never> {
		return Promise.reject(new StorageNotPortedError(method));
	}

	private mapSiteRow(row: SiteRow): SiteRecord {
		return {
			id: row.id,
			domain: row.domain,
			apiKey: row.api_key,
			publicKey: row.public_key ?? "",
			verifiedAt: isoOrNull(row.verified_at),
			verificationToken: row.verification_token ?? "",
			reclaimToken: row.reclaim_token ?? null,
			reclaimRequestedAt: isoOrNull(row.reclaim_requested_at),
			createdAt: new Date(row.created_at).toISOString(),
			ownerSub: row.owner_sub ?? null,
		};
	}

	private mapPageRow(row: PageRow): PageRecord {
		return {
			id: row.id,
			siteId: row.site_id,
			url: row.url,
			title: row.title,
			description: row.description,
			headings: row.headings,
			lastSeen: new Date(row.last_seen).toISOString(),
			contentHash: row.content_hash ?? null,
		};
	}

	async createSite(domain: string, ownerSub: string): Promise<SiteRecord> {
		const id = crypto.randomUUID();
		const apiKey = `key_${crypto.randomUUID().replace(/-/g, "")}`;
		const publicKey = `pk_${crypto.randomUUID().replace(/-/g, "")}`;
		const verificationToken = `vf_${crypto.randomUUID().replace(/-/g, "")}`;
		try {
			const row = await this.db.prepare(`
				INSERT INTO sites (id, domain, api_key, public_key, verification_token, owner_sub, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ${NOW_MS})
				RETURNING *
			`).bind(id, domain, apiKey, publicKey, verificationToken, ownerSub).first<SiteRow>();
			if (!row) throw new Error("D1 site create returned no row");
			return this.mapSiteRow(row);
		} catch (error) {
			if (!isUniqueConstraintError(error)) throw error;
			// Re-read the domain and return the idempotent outcome only when this
			// owner already holds it; otherwise surface the duplicate so the API
			// handler produces its conflict response without exposing a secret.
			const existing = await this.getSiteByDomain(domain);
			if (existing && existing.ownerSub === ownerSub) return existing;
			throw new DuplicateSiteError(error);
		}
	}

	async getSite(id: string): Promise<SiteRecord | null> {
		const row = await this.db.prepare(`SELECT * FROM sites WHERE id = ?`).bind(id).first<SiteRow>();
		return row ? this.mapSiteRow(row) : null;
	}

	async getSiteByApiKey(apiKey: string): Promise<SiteRecord | null> {
		const found = await this.getSiteByKey(apiKey);
		return found?.keyType === "secret" ? found.site : null;
	}

	async getSiteByKey(key: string): Promise<{ site: SiteRecord; keyType: "secret" | "public" } | null> {
		const row = await this.db.prepare(`
			SELECT *,
				CASE
					WHEN api_key = ?
						OR (previous_api_key = ? AND previous_api_key_expires_at > ${NOW_MS})
						THEN 'secret'
					WHEN public_key = ?
						OR (previous_public_key = ? AND previous_public_key_expires_at > ${NOW_MS})
						THEN 'public'
				END AS matched_key_type
			FROM sites
			WHERE api_key = ?
				OR public_key = ?
				OR (previous_api_key = ? AND previous_api_key_expires_at > ${NOW_MS})
				OR (previous_public_key = ? AND previous_public_key_expires_at > ${NOW_MS})
			LIMIT 1
		`).bind(key, key, key, key, key, key, key, key).first<SiteRow>();
		if (!row) return null;
		const keyType = row.matched_key_type;
		if (keyType !== "secret" && keyType !== "public") return null;
		return { site: this.mapSiteRow(row), keyType };
	}

	async getSiteByDomain(domain: string): Promise<SiteRecord | null> {
		const row = await this.db.prepare(`SELECT * FROM sites WHERE domain = ?`).bind(domain).first<SiteRow>();
		return row ? this.mapSiteRow(row) : null;
	}

	async getOwnedSiteByDomain(domain: string, ownerSub: string): Promise<SiteRecord | null> {
		const row = await this.db.prepare(`
			SELECT * FROM sites WHERE domain = ? AND owner_sub = ?
		`).bind(domain, ownerSub).first<SiteRow>();
		return row ? this.mapSiteRow(row) : null;
	}

	async listSitesByOwner(ownerSub: string): Promise<SiteRecord[]> {
		const result = await this.db.prepare(`
			SELECT * FROM sites WHERE owner_sub = ? ORDER BY created_at DESC
		`).bind(ownerSub).all<SiteRow>();
		return (result.results ?? []).map((row) => this.mapSiteRow(row));
	}

	async claimSite(domain: string, apiKey: string, ownerSub: string): Promise<SiteRecord | null> {
		const row = await this.db.prepare(`
			UPDATE sites SET owner_sub = ?
			WHERE domain = ? AND owner_sub IS NULL
				AND (
					api_key = ?
					OR (previous_api_key = ? AND previous_api_key_expires_at > ${NOW_MS})
				)
			RETURNING *
		`).bind(ownerSub, domain, apiKey, apiKey).first<SiteRow>();
		return row ? this.mapSiteRow(row) : null;
	}

	async markVerified(id: string): Promise<void> {
		const result = await this.db.prepare(`
			UPDATE sites SET verified_at = ${NOW_MS}, reclaim_token = NULL, reclaim_requested_at = NULL
			WHERE id = ?
		`).bind(id).run();
		if (!result.success) throw new Error("D1 site verify failed");
	}

	async markVerifiedIfCurrent(site: SiteRecord): Promise<SiteRecord | null> {
		const row = await this.db.prepare(`
			UPDATE sites SET verified_at = ${NOW_MS}, reclaim_token = NULL, reclaim_requested_at = NULL
			WHERE id = ? AND owner_sub IS ? AND verification_token = ? AND verified_at IS NULL
				AND reclaim_token IS ? AND reclaim_requested_at IS ?
			RETURNING *
		`).bind(site.id, site.ownerSub, site.verificationToken, site.reclaimToken,
			site.reclaimRequestedAt ? Date.parse(site.reclaimRequestedAt) : null).first<SiteRow>();
		return row ? this.mapSiteRow(row) : null;
	}

	async rotateReclaimToken(id: string): Promise<string> {
		const token = `rc_${crypto.randomUUID().replace(/-/g, "")}`;
		const row = await this.db.prepare(`
			UPDATE sites SET reclaim_token = COALESCE(reclaim_token, ?),
				reclaim_requested_at = CASE WHEN reclaim_token IS NULL THEN ${NOW_MS} ELSE reclaim_requested_at END
			WHERE id = ? RETURNING reclaim_token
		`).bind(token, id).first<{ reclaim_token: string }>();
		if (!row) throw new Error("D1 reclaim token rotation failed");
		return row.reclaim_token;
	}

	async reclaimSite(id: string, ownerSub: string): Promise<SiteRecord> {
		const site = await this.getSite(id);
		if (!site) throw new Error("D1 reclaim site not found");
		const updated = await this.reclaimSiteIfCurrent(site, ownerSub);
		if (!updated) throw new Error("D1 reclaim snapshot stale");
		return updated;
	}

	async reclaimSiteIfCurrent(site: SiteRecord, ownerSub: string): Promise<SiteRecord | null> {
		if (!site.reclaimToken) return null;
		const apiKey = `key_${crypto.randomUUID().replace(/-/g, "")}`;
		const publicKey = `pk_${crypto.randomUUID().replace(/-/g, "")}`;
		const verificationToken = `vf_${crypto.randomUUID().replace(/-/g, "")}`;
		// Batch is transactional. The delete is guarded by the newly generated,
		// unguessable verification token, so a losing update cannot delete pages.
		const [updated, pagesDeleted] = await this.db.batch<SiteRow>([
			this.db.prepare(`
				UPDATE sites SET api_key = ?, public_key = ?, previous_api_key = NULL,
					previous_api_key_expires_at = NULL, previous_public_key = NULL,
					previous_public_key_expires_at = NULL, verification_token = ?,
					reclaim_token = NULL, reclaim_requested_at = NULL,
					verified_at = ${NOW_MS}, owner_sub = ?
				WHERE id = ? AND owner_sub IS ? AND verification_token = ?
					AND verified_at IS ? AND reclaim_token = ? AND reclaim_requested_at IS ?
				RETURNING *
			`).bind(apiKey, publicKey, verificationToken, ownerSub, site.id, site.ownerSub,
				site.verificationToken, site.verifiedAt ? Date.parse(site.verifiedAt) : null,
				site.reclaimToken, site.reclaimRequestedAt ? Date.parse(site.reclaimRequestedAt) : null),
			this.db.prepare(`DELETE FROM pages WHERE site_id = ? AND EXISTS
				(SELECT 1 FROM sites WHERE id = ? AND verification_token = ?)`)
				.bind(site.id, site.id, verificationToken),
		]);
		if (!updated.success || !pagesDeleted.success) throw new Error("D1 reclaim failed");
		const row = updated.results?.[0];
		return row ? this.mapSiteRow(row) : null;
	}

	async rotateSiteKey(
		siteId: string,
		ownerSub: string,
		kind: SiteKeyKind,
		overlapHours = 24,
	): Promise<RotateSiteKeyOutcome> {
		const hours = Number.isFinite(overlapHours)
			? Math.min(Math.max(Math.trunc(overlapHours), 1), 168)
			: 24;
		const key = `${kind === "secret" ? "key" : "pk"}_${crypto.randomUUID().replace(/-/g, "")}`;
		const update = kind === "secret"
			? this.db.prepare(`
				UPDATE sites
				SET previous_api_key = api_key,
					previous_api_key_expires_at = ${NOW_MS} + ?,
					api_key = ?
				WHERE id = ? AND owner_sub = ?
					AND (previous_api_key_expires_at IS NULL OR previous_api_key_expires_at <= ${NOW_MS})
				RETURNING id, previous_api_key_expires_at AS expires_at, ${NOW_MS} AS rotated_at
			`).bind(hours * 3_600_000, key, siteId, ownerSub)
			: this.db.prepare(`
				UPDATE sites
				SET previous_public_key = public_key,
					previous_public_key_expires_at = ${NOW_MS} + ?,
					public_key = ?
				WHERE id = ? AND owner_sub = ?
					AND (previous_public_key_expires_at IS NULL OR previous_public_key_expires_at <= ${NOW_MS})
				RETURNING id, previous_public_key_expires_at AS expires_at, ${NOW_MS} AS rotated_at
			`).bind(hours * 3_600_000, key, siteId, ownerSub);

		const row = await update.first<{ id: string; expires_at: number; rotated_at: number }>();
		if (row) {
			return {
				ok: true,
				result: {
					siteId: row.id,
					kind,
					key,
					previousKeyExpiresAt: new Date(row.expires_at).toISOString(),
					rotatedAt: new Date(row.rotated_at).toISOString(),
				},
			};
		}

		const existing = await this.db.prepare(
			kind === "secret"
				? `SELECT previous_api_key_expires_at AS expires_at FROM sites WHERE id = ? AND owner_sub = ?`
				: `SELECT previous_public_key_expires_at AS expires_at FROM sites WHERE id = ? AND owner_sub = ?`,
		).bind(siteId, ownerSub).first<{ expires_at: number | null }>();
		if (!existing) return { ok: false, reason: "not_found" };
		const expiresAt = existing.expires_at == null ? null : new Date(existing.expires_at).toISOString();
		if (expiresAt && Date.parse(expiresAt) > Date.now()) {
			return { ok: false, reason: "overlap_active", retryAt: expiresAt };
		}
		return {
			ok: false,
			reason: "overlap_active",
			retryAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
		};
	}

	async requestSiteReindex(
		siteId: string,
		ownerSub: string,
	): Promise<{ id: string; domain: string } | null> {
		const row = await this.db.prepare(`
			UPDATE sites SET reindex_requested_at = ${NOW_MS}, last_cron_at = NULL
			WHERE id = ? AND owner_sub = ?
			RETURNING id, domain
		`).bind(siteId, ownerSub).first<{ id: string; domain: string }>();
		return row ? { id: row.id, domain: row.domain } : null;
	}

	async completeSiteReindex(siteId: string): Promise<void> {
		const result = await this.db.prepare(`
			UPDATE sites SET reindex_requested_at = NULL, last_cron_at = ${NOW_MS} WHERE id = ?
		`).bind(siteId).run();
		if (!result.success) throw new Error("D1 reindex completion failed");
	}

	async completeSiteReindexIfCurrent(site: SiteRecord): Promise<void> {
		const result = await this.db.prepare(`UPDATE sites SET reindex_requested_at = NULL, last_cron_at = ${NOW_MS}
			WHERE id = ? AND verification_token = ? AND owner_sub IS ? AND verified_at IS ?`)
			.bind(site.id, site.verificationToken, site.ownerSub, site.verifiedAt ? Date.parse(site.verifiedAt) : null).run();
		if (!result.success) throw new Error("D1 reindex completion failed");
	}

	async deleteOwnedSite(
		siteId: string,
		ownerSub: string,
		normalizedDomain: string,
	): Promise<boolean> {
		const row = await this.db.prepare(`
			DELETE FROM sites WHERE id = ? AND owner_sub = ? AND domain = ? RETURNING id
		`).bind(siteId, ownerSub, normalizedDomain).first<{ id: string }>();
		return row !== null;
	}

	// --- Not yet ported. These fail closed (503) rather than fabricating data. ---

	async listSiteSummaries(ownerSub: string): Promise<SiteSummary[]> {
		const rows = await this.db.prepare(`SELECT * FROM sites WHERE owner_sub = ?`).bind(ownerSub).all<SiteRow>();
		const summaries = await Promise.all((rows.results ?? []).map(async (row) => {
			const data = await this.dashboardMetrics(this.mapSiteRow(row));
			return { id: row.id, domain: row.domain, status: dashboardSiteStatus({ verified: !!row.verified_at, pageCount: data.pages, probeVerdict: data.probe?.verdict ?? null }),
				verified: !!row.verified_at, pageCount: data.pages, suggestions30d: data.suggestions,
				recoveryRate30d: data.total ? Math.round(data.recovered / data.total * 1000) / 1000 : null,
				lastActivityAt: isoOrNull(data.last), createdAt: new Date(row.created_at).toISOString() };
		}));
		return summaries.sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
	}

	private async dashboardMetrics(site: SiteRecord) {
		const guard = this.generationGuard(site);
		const row = await this.db.prepare(`SELECT
			(SELECT COUNT(*) FROM pages WHERE site_id = ?1) pages,
			(SELECT COUNT(*) FROM suggestion_logs WHERE site_id = ?1 AND created_at >= ${NOW_MS} - 2592000000) suggestions,
			(SELECT COUNT(*) FROM recovery_events WHERE site_id = ?1 AND created_at >= ${NOW_MS} - 2592000000) total,
			(SELECT COUNT(*) FROM recovery_events WHERE site_id = ?1 AND created_at >= ${NOW_MS} - 2592000000 AND recovered = 1) recovered,
			(SELECT AVG(recovery_latency_ms) FROM (SELECT recovery_latency_ms, ROW_NUMBER() OVER (ORDER BY recovery_latency_ms) rn, COUNT(*) OVER () n FROM recovery_events WHERE site_id = ?1 AND created_at >= ${NOW_MS} - 2592000000 AND recovered = 1 AND recovery_latency_ms IS NOT NULL) WHERE rn IN ((n + 1) / 2, (n + 2) / 2)) median,
			(SELECT MAX(t) FROM (SELECT MAX(last_seen) t FROM pages WHERE site_id = ?1 UNION ALL SELECT MAX(created_at) FROM suggestion_logs WHERE site_id = ?1 UNION ALL SELECT MAX(last_created_at) FROM suggestion_daily_rollups WHERE site_id = ?1 UNION ALL SELECT MAX(created_at) FROM recovery_events WHERE site_id = ?1 UNION ALL SELECT MAX(probed_at) FROM install_probes WHERE site_id = ?1)) last WHERE 1=1 ${guard.sql}`).bind(site.id, ...guard.args).first<{pages:number; suggestions:number; total:number; recovered:number; median:number|null; last:number|null}>();
		if (!row) throw new Error('D1 dashboard generation changed');
		return { ...row, probe: await this.getLatestInstallProbe(site.id, site) };
	}

	async getSiteOverview(domain: string, ownerSub: string): Promise<SiteOverview | null> {
		const site = await this.getOwnedSiteByDomain(domain, ownerSub);
		if (!site) return null;
		const [metric, activity, series] = await Promise.all([this.dashboardMetrics(site), this.getActivityPage(site.id, { range: '30d', limit: 8 }, site),
			this.db.prepare(`WITH RECURSIVE days(day) AS (SELECT date('now', '-29 days') UNION ALL SELECT date(day, '+1 day') FROM days WHERE day < date('now'))
			SELECT days.day, COUNT(r.id) suggestions, COALESCE(SUM(r.recovered), 0) recovered FROM days LEFT JOIN recovery_events r ON r.site_id = ? AND r.created_at >= unixepoch(days.day) * 1000 AND r.created_at < unixepoch(days.day, '+1 day') * 1000 WHERE 1=1 ${this.generationGuard(site).sql} GROUP BY days.day ORDER BY days.day`).bind(site.id, ...this.generationGuard(site).args).all<{day:string; suggestions:number; recovered:number}>()]);
		const pageCount = metric.pages, recoveryTotal = metric.total, latestProbe = metric.probe;
		const recoverySeries = (series.results ?? []).map(row => ({ date: row.day, suggestions: row.suggestions, recovered: row.recovered, recoveryRate: row.suggestions ? Math.round(row.recovered / row.suggestions * 1000) / 1000 : null }));
		let recommendedAction: SiteOverview["recommendedAction"];
		const installationHref = `/dashboard/${encodeURIComponent(site.domain)}/installation`;
		if (!site.verifiedAt) {
			recommendedAction = {
				id: "verify",
				title: "Verify this domain",
				description: "Publish one ownership token before agent-404 indexes or probes the site.",
				href: installationHref,
			};
		} else if (pageCount === 0) {
			recommendedAction = {
				id: "index",
				title: "Sync the sitemap",
				description: "Index at least one destination before the matcher can recover a dead URL.",
				href: `/dashboard/${encodeURIComponent(site.domain)}/pages`,
			};
		} else if (!latestProbe) {
			recommendedAction = {
				id: "probe",
				title: "Run the first live probe",
				description: "Check the deployed 404 response for Link headers and recovery metadata.",
				href: installationHref,
			};
		} else if (latestProbe.verdict !== "recovered_404") {
			recommendedAction = {
				id: "repair",
				title: "Repair the live integration",
				description: "The latest probe did not observe a recoverable 404 response.",
				href: installationHref,
			};
		} else if (recoveryTotal === 0) {
			recommendedAction = {
				id: "generate-traffic",
				title: "Test one dead URL",
				description: "The integration is live; make a test request to create its first recovery trace.",
				href: installationHref,
			};
		} else {
			recommendedAction = {
				id: "review",
				title: "Review recent recovery activity",
				description: "Inspect outcomes and URLs to catch matcher regressions early.",
				href: `/dashboard/${encodeURIComponent(site.domain)}/activity`,
			};
		}

		return { site: { id: site.id, domain: site.domain, verified: !!site.verifiedAt, createdAt: site.createdAt },
			status: dashboardSiteStatus({ verified: !!site.verifiedAt, pageCount, probeVerdict: latestProbe?.verdict ?? null }),
			metrics: { indexedPages: pageCount, suggestions30d: metric.suggestions, recovered30d: metric.recovered,
				recoveryRate30d: recoveryTotal ? Math.round(metric.recovered / recoveryTotal * 1000) / 1000 : null,
				medianRecoveryLatencyMs30d: metric.median == null ? null : Math.round(metric.median), lastActivityAt: isoOrNull(metric.last) },
			recoverySeries, recentActivity: activity.items, latestProbe, recommendedAction };
	}

	async getActivityPage(siteId: string, opts: ActivityPageOptions = {}, snapshot?: SiteRecord): Promise<ActivityPage> {
		if (snapshot && snapshot.id !== siteId) throw new Error("D1 site generation mismatch");
		const guard = this.generationGuard(snapshot);
		const hours = opts.range === '24h' ? 24 : opts.range === '7d' ? 168 : 720;
		const where = [`site_id = ?`, `created_at >= ${NOW_MS} - ?`];
		const params: unknown[] = [siteId, hours * 3600000];
		if (opts.agent === 'crawler' || opts.agent === 'browser_agent' || opts.agent === 'human') { where.push('agent_category = ?'); params.push(opts.agent); }
		if (opts.outcome === 'recovered' || opts.outcome === 'unrecovered') { where.push('recovered = ?'); params.push(Number(opts.outcome === 'recovered')); }
		const query = opts.query?.trim().slice(0, 300);
		if (query) { where.push("(dead_url LIKE ? OR COALESCE(recovered_url, '') LIKE ?)"); params.push(`%${query}%`, `%${query}%`); }
		if (opts.cursor) { const c = decodeDashboardCursor(opts.cursor); where.push('(created_at < ? OR (created_at = ? AND id < ?))'); params.push(Date.parse(c.timestamp), Date.parse(c.timestamp), c.id); }
		const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 100);
		const rows = (await this.db.prepare(`SELECT * FROM recovery_events WHERE ${where.join(' AND ')} ${guard.sql} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...params, ...guard.args, limit + 1).all<RecoveryRow>()).results ?? [];
		const visible = rows.slice(0, limit), last = visible.at(-1), hasMore = rows.length > limit;
		return { items: visible.map(row => ({ id: String(row.id), deadUrl: row.dead_url, suggestedUrls: JSON.parse(row.suggested_urls), agentCategory: row.agent_category, userAgent: row.user_agent ?? '', createdAt: new Date(row.created_at).toISOString(), recovered: !!row.recovered, recoveredUrl: row.recovered_url, recoveryLatencyMs: row.recovery_latency_ms })), hasMore,
			nextCursor: hasMore && last ? encodeDashboardCursor({ timestamp: new Date(last.created_at).toISOString(), id: last.id }) : null };
	}

	async getIndexedPagePage(siteId: string, opts: IndexedPagePageOptions = {}, snapshot?: SiteRecord): Promise<IndexedPagePage> {
		if (snapshot && snapshot.id !== siteId) throw new Error("D1 site generation mismatch");
		const guard = this.generationGuard(snapshot);
		const where = ['site_id = ?']; const params: unknown[] = [siteId];
		const query = opts.query?.trim().slice(0, 300);
		if (query) { where.push('(url LIKE ? OR title LIKE ? OR description LIKE ?)'); params.push(...Array(3).fill(`%${query}%`)); }
		if (opts.cursor) { const c = decodeDashboardCursor(opts.cursor); where.push('(last_seen < ? OR (last_seen = ? AND id < ?))'); params.push(Date.parse(c.timestamp), Date.parse(c.timestamp), c.id); }
		const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 100);
		const rows = (await this.db.prepare(`SELECT * FROM pages WHERE ${where.join(' AND ')} ${guard.sql} ORDER BY last_seen DESC, id DESC LIMIT ?`).bind(...params, ...guard.args, limit + 1).all<PageRow>()).results ?? [];
		const visible = rows.slice(0, limit), last = visible.at(-1), hasMore = rows.length > limit;
		return { items: visible.map(row => ({ id: row.id, url: row.url, title: row.title || '', description: row.description || '', lastSeenAt: new Date(row.last_seen).toISOString() })), hasMore,
			nextCursor: hasMore && last ? encodeDashboardCursor({ timestamp: new Date(last.last_seen).toISOString(), id: last.id }) : null };
	}

	async getSiteInstallation(domain: string, ownerSub: string): Promise<SiteInstallation | null> {
		const row = await this.db.prepare(`SELECT s.*, COUNT(p.id) page_count, MAX(p.last_seen) last_indexed_at FROM sites s LEFT JOIN pages p ON p.site_id = s.id WHERE s.domain = ? AND s.owner_sub = ? GROUP BY s.id`).bind(domain, ownerSub).first<SiteRow & {page_count:number; last_indexed_at:number|null}>();
		if (!row) return null;
		return { site: { id: row.id, domain: row.domain, verified: !!row.verified_at, publicKey: row.public_key ?? '', createdAt: new Date(row.created_at).toISOString() }, pageCount: row.page_count, lastIndexedAt: isoOrNull(row.last_indexed_at), reindexRequestedAt: isoOrNull(row.reindex_requested_at), latestProbe: await this.getLatestInstallProbe(row.id, this.mapSiteRow(row)), verification: { dnsTxt: { name: verificationTxtName(row.domain), value: row.verification_token ?? '' }, wellKnown: { url: wellKnownUrl(row.domain), body: row.verification_token ?? '' } } };
	}

	async getSiteSettings(domain: string, ownerSub: string): Promise<SiteSettings | null> {
		const row = await this.db.prepare('SELECT id, domain, public_key, verified_at, created_at, previous_api_key_expires_at, previous_public_key_expires_at FROM sites WHERE domain = ? AND owner_sub = ?').bind(domain, ownerSub).first<SiteRow>();
		if (!row) return null;
		return { site: { id: row.id, domain: row.domain, verified: !!row.verified_at, publicKey: row.public_key ?? '', createdAt: new Date(row.created_at).toISOString() }, rotation: { secretOverlapExpiresAt: isoOrNull(row.previous_api_key_expires_at), publicOverlapExpiresAt: isoOrNull(row.previous_public_key_expires_at) } };
	}

	// Optional for maintenance/internal callers; request paths pass their authenticated
	// snapshot so the condition is evaluated in the same statement as the operation.
	private generationGuard(snapshot?: SiteRecord): { sql: string; args: unknown[] } {
		return snapshot ? {
			sql: " AND EXISTS (SELECT 1 FROM sites AS generation WHERE generation.id = ? AND generation.owner_sub IS ? AND generation.verification_token = ? AND generation.verified_at IS ?)",
			args: [snapshot.id, snapshot.ownerSub, snapshot.verificationToken, snapshot.verifiedAt ? Date.parse(snapshot.verifiedAt) : null],
		} : { sql: "", args: [] };
	}

	private static readonly UPSERT_CHUNK_MAX_ROWS = 200;
	private static readonly UPSERT_CHUNK_MAX_CHARS = 250_000;

	async upsertPage(
		siteId: string,
		page: Pick<PageRecord, "url" | "title" | "description" | "headings"> & {
			contentHash?: string | null;
		},
		_embedding?: number[] | null,
		snapshot?: SiteRecord,
	): Promise<void> {
		// D1 is lexical-only: embeddings are ignored even if a caller passes one.
		await this.upsertPages(siteId, [page], undefined, snapshot);
	}

	async upsertPages(
		siteId: string,
		pages: (Pick<PageRecord, "url" | "title" | "description" | "headings"> & {
			contentHash?: string | null;
		})[],
		_embeddings?: (number[] | null)[],
		snapshot?: SiteRecord,
	): Promise<void> {
		if (pages.length === 0 || (snapshot && snapshot.id !== siteId)) return;
		// One bounded multi-row statement per chunk (byte- and row-capped
		// json_each(?)), never one statement per URL.
		let chunk: Array<{
			url: string;
			title: string;
			description: string;
			headings: string;
			content_hash: string | null;
		}> = [];
		let chars = 0;
		for (const page of pages) {
			const item = {
				url: page.url,
				title: page.title,
				description: page.description,
				headings: page.headings,
				content_hash: page.contentHash ?? null,
			};
			const itemChars = JSON.stringify(item).length;
			if (
				chunk.length > 0 &&
				(chunk.length >= D1Storage.UPSERT_CHUNK_MAX_ROWS ||
					chars + itemChars > D1Storage.UPSERT_CHUNK_MAX_CHARS)
			) {
				await this.upsertPageChunk(siteId, chunk, snapshot);
				chunk = [];
				chars = 0;
			}
			chunk.push(item);
			chars += itemChars;
		}
		if (chunk.length > 0) await this.upsertPageChunk(siteId, chunk, snapshot);
	}

	async upsertCrawlPages(site: SiteRecord, pages: Pick<PageRecord, "url" | "title" | "description" | "headings">[]): Promise<void> {
		if (!site.verifiedAt) return;
		await this.upsertPages(site.id, pages, undefined, site);
	}

	private async upsertPageChunk(
		siteId: string,
		items: Array<{
			url: string;
			title: string;
			description: string;
			headings: string;
			content_hash: string | null;
		}>,
		snapshot?: SiteRecord,
	): Promise<void> {
		const result = await this.db.prepare(`
			INSERT INTO pages (site_id, url, title, description, headings, content_hash, last_seen)
			SELECT ?, value->>'url', value->>'title', value->>'description', value->>'headings', value->>'content_hash', ${NOW_MS}
			FROM json_each(?) WHERE (? IS NULL OR EXISTS (SELECT 1 FROM sites
				WHERE id = ? AND verification_token = ? AND owner_sub IS ? AND verified_at IS ?))
			ON CONFLICT (site_id, url) DO UPDATE SET
				title = EXCLUDED.title,
				description = EXCLUDED.description,
				headings = EXCLUDED.headings,
				content_hash = COALESCE(EXCLUDED.content_hash, pages.content_hash),
				last_seen = EXCLUDED.last_seen
		`).bind(siteId, JSON.stringify(items), snapshot?.verificationToken ?? null, siteId,
			snapshot?.verificationToken ?? null, snapshot?.ownerSub ?? null,
			snapshot?.verifiedAt ? Date.parse(snapshot.verifiedAt) : null).run();
		if (!result.success) throw new Error("D1 pages upsert failed");
	}

	async getPages(
		siteId: string,
		opts?: { limit?: number; pathHint?: string; snapshot?: SiteRecord; credential?: string },
	): Promise<PageRecord[]> {
		if (opts?.snapshot && opts.snapshot.id !== siteId) return [];
		const guard = this.generationGuard(opts?.snapshot);
		const keyGuard = opts?.credential ? ` AND EXISTS (SELECT 1 FROM sites WHERE id = ? AND (api_key = ? OR public_key = ? OR (previous_api_key = ? AND previous_api_key_expires_at > ${NOW_MS}) OR (previous_public_key = ? AND previous_public_key_expires_at > ${NOW_MS})))` : "";
		const keyArgs = opts?.credential ? [siteId, ...Array(4).fill(opts.credential)] : [];
		const limit = Math.min(Math.max(opts?.limit ?? 500, 1), 500);
		const hint = (opts?.pathHint ?? "").replace(/[%_]/g, "").trim();
		if (hint) {
			const like = `%${hint}%`;
			const result = await this.db.prepare(`
				SELECT * FROM pages
				WHERE site_id = ? AND (url LIKE ? OR title LIKE ?) ${guard.sql} ${keyGuard}
				ORDER BY last_seen DESC, id DESC
				LIMIT ?
			`).bind(siteId, like, like, ...guard.args, ...keyArgs, limit).all<PageRow>();
			return (result.results ?? []).map((row) => this.mapPageRow(row));
		}
		const result = await this.db.prepare(`
			SELECT * FROM pages WHERE site_id = ? ${guard.sql} ${keyGuard} ORDER BY last_seen DESC, id DESC LIMIT ?
		`).bind(siteId, ...guard.args, ...keyArgs, limit).all<PageRow>();
		return (result.results ?? []).map((row) => this.mapPageRow(row));
	}

	async getPageContentHash(siteId: string, url: string, snapshot?: SiteRecord): Promise<string | null> {
		if (snapshot && snapshot.id !== siteId) return null;
		const guard = this.generationGuard(snapshot);
		const row = await this.db.prepare(`
			SELECT content_hash FROM pages WHERE site_id = ? AND url = ? ${guard.sql}
		`).bind(siteId, url, ...guard.args).first<{ content_hash: string | null }>();
		return row?.content_hash ?? null;
	}

	async touchPage(siteId: string, url: string, snapshot?: SiteRecord): Promise<void> {
		if (snapshot && snapshot.id !== siteId) return;
		const guard = this.generationGuard(snapshot);
		await this.db.prepare(`
			UPDATE pages SET last_seen = ${NOW_MS} WHERE site_id = ? AND url = ? ${guard.sql}
		`).bind(siteId, url, ...guard.args).run();
	}

	async searchByEmbedding(_siteId: string, _embedding: number[], _limit: number): Promise<PageRecord[]> {
		// D1 has no vector index. The active suggest path dispatches on
		// supportsVectorSearch before this method would be reached; returning
		// empty (never throwing 503) keeps any legacy caller lexical-only safe.
		return [];
	}

	async deleteStalePagesOlderThan(siteId: string, cutoff: string): Promise<number> {
		const cutoffMs = Date.parse(cutoff);
		if (!Number.isFinite(cutoffMs)) return 0;
		const result = await this.db.prepare(`
			DELETE FROM pages WHERE site_id = ? AND last_seen < ?
		`).bind(siteId, cutoffMs).run();
		return result.meta?.changes ?? 0;
	}
	async recordSuggestionServed(
		siteId: string,
		deadUrl: string,
		suggestedUrls: string[],
		scores?: string,
		matchTypes?: string,
		snapshot?: SiteRecord,
	): Promise<void> {
		if (snapshot && snapshot.id !== siteId) return;
		const guard = this.generationGuard(snapshot);
		await this.db.prepare(`
			INSERT INTO suggestion_logs (site_id, dead_url, suggested_urls, scores, match_types, created_at)
			SELECT ?, ?, ?, ?, ?, ${NOW_MS} WHERE 1=1 ${guard.sql}
		`).bind(siteId, deadUrl, JSON.stringify(suggestedUrls), scores ?? null, matchTypes ?? null, ...guard.args).run();
	}
	async getStats(siteId: string, snapshot?: SiteRecord, credential?: string): Promise<SiteStats> {
		if (snapshot && snapshot.id !== siteId) throw new Error("D1 site generation mismatch");
		const guard = this.generationGuard(snapshot);
		const keyGuard = credential ? ` AND EXISTS (SELECT 1 FROM sites WHERE id = ? AND (api_key = ? OR (previous_api_key = ? AND previous_api_key_expires_at > ${NOW_MS})))` : "";
		const row = await this.db.prepare(`SELECT
			(SELECT COUNT(*) FROM pages WHERE site_id = ?1) page_count,
			(SELECT MAX(last_seen) FROM pages WHERE site_id = ?1) last_seen,
			(SELECT COUNT(*) FROM suggestion_logs WHERE site_id = ?1) + COALESCE((SELECT SUM(count) FROM suggestion_daily_rollups WHERE site_id = ?1), 0) count
			WHERE 1=1 ${guard.sql} ${keyGuard}`).bind(siteId, ...guard.args, ...(credential ? [siteId, credential, credential] : [])).first<{page_count:number; last_seen:number|null; count:number}>();
		if (!row) throw new Error("D1 site generation or credential changed");
		return { pageCount: Number(row.page_count), suggestionsServed: Number(row.count), lastBeaconAt: isoOrNull(row.last_seen) };
	}
	getSuggestionLogs(siteId: string, limit: number): Promise<SuggestionLog[]> {
		return this.notPorted("getSuggestionLogs");
	}
	getMatchQualityStats(siteId: string): Promise<MatchQualityStats> {
		return this.notPorted("getMatchQualityStats");
	}
	async recordFunnelEvent(
		step: FunnelStep,
		domain?: string,
		metadata?: Record<string, unknown>,
		snapshot?: SiteRecord,
	): Promise<void> {
		const guard = this.generationGuard(snapshot);
		await this.db.prepare(`
			INSERT INTO funnel_events (step, domain, metadata, created_at)
			SELECT ?, ?, ?, ${NOW_MS} WHERE 1=1 ${guard.sql}
		`).bind(step, domain ?? null, metadata ? JSON.stringify(metadata) : null, ...guard.args).run();
	}
	async getFunnelMetrics(): Promise<FunnelConversionMetrics> {
		const result = await this.db.prepare(`
			SELECT step, COUNT(*) AS count FROM funnel_events GROUP BY step
		`).all<{ step: FunnelStep; count: number }>();
		const counts = new Map((result.results ?? []).map((row) => [row.step, Number(row.count)]));
		const started = counts.get("audit_started") ?? 0;
		const completed = counts.get("audit_completed") ?? 0;
		const shared = counts.get("report_shared") ?? 0;
		const cta = counts.get("install_cta_clicked") ?? 0;
		const registered = counts.get("site_registered") ?? 0;
		const verified = counts.get("install_verified") ?? 0;
		const rate = (num: number, denom: number) => denom > 0 ? Math.round(num / denom * 1000) / 1000 : 0;
		return {
			totalAuditsStarted: started,
			totalAuditsCompleted: completed,
			totalReportsShared: shared,
			totalInstallCtaClicks: cta,
			totalSitesRegistered: registered,
			totalInstallsVerified: verified,
			rates: {
				auditCompletionRate: rate(completed, started),
				reportShareRate: rate(shared, completed),
				installCtaRate: rate(cta, completed),
				registrationRate: rate(registered, cta),
				verificationRate: rate(verified, registered),
				overallFunnelConversion: rate(verified, started),
			},
		};
	}
	async getLabelPrecision(): Promise<{ labeled: number; correct: number }> {
		const row = await this.db.prepare(`
			SELECT COUNT(label) AS labeled, COUNT(*) FILTER (WHERE label = 'correct') AS correct
			FROM suggestion_logs
		`).first<{ labeled: number; correct: number }>();
		return { labeled: Number(row?.labeled ?? 0), correct: Number(row?.correct ?? 0) };
	}
	async recordRecoveryEvent(siteId: string, deadUrl: string, suggestedUrls: string[], agentCategory: AgentCategory, userAgent?: string, clientHash?: string, snapshot?: SiteRecord): Promise<void> {
		if (snapshot && snapshot.id !== siteId) return;
		const guard = this.generationGuard(snapshot);
		await this.db.prepare(`INSERT INTO recovery_events (site_id, dead_url, suggested_urls, agent_category, user_agent, client_hash, created_at) SELECT ?, ?, ?, ?, ?, ?, ${NOW_MS} WHERE 1=1 ${guard.sql}`).bind(siteId, deadUrl, JSON.stringify(suggestedUrls), agentCategory, userAgent ?? null, clientHash ?? null, ...guard.args).run();
	}
	private mapRecovery(row: RecoveryRow): RecoveryEvent {
		return { id: String(row.id), siteId: row.site_id, deadUrl: row.dead_url, suggestedUrls: JSON.parse(row.suggested_urls), agentCategory: row.agent_category, userAgent: row.user_agent ?? '', clientHash: row.client_hash || undefined, createdAt: new Date(row.created_at).toISOString(), recovered: !!row.recovered, recoveredUrl: row.recovered_url || undefined, recoveryLatencyMs: row.recovery_latency_ms ?? undefined };
	}
	async markRecoveryEventRecovered(siteId: string, fetchedUrl: string, windowMs: number, clientHash?: string, snapshot?: SiteRecord): Promise<RecoveryEvent | null> {
		if (snapshot && snapshot.id !== siteId) return null;
		const guard = this.generationGuard(snapshot);
		const rows = (await this.db.prepare(`SELECT * FROM recovery_events WHERE site_id = ? AND recovered = 0 AND created_at > ${NOW_MS} - ? AND (? IS NULL OR client_hash = ?) ${guard.sql} ORDER BY created_at DESC, id DESC LIMIT 50`).bind(siteId, windowMs, clientHash || null, clientHash || null, ...guard.args).all<RecoveryRow>()).results ?? [];
		const match = rows.find(row => (JSON.parse(row.suggested_urls) as string[]).some(url => normalizePathname(url) === normalizePathname(fetchedUrl)));
		if (!match) return null;
		const row = await this.db.prepare(`UPDATE recovery_events SET recovered = 1, recovered_url = ?, recovery_latency_ms = ${NOW_MS} - created_at WHERE id = ? AND site_id = ? AND recovered = 0 AND created_at > ${NOW_MS} - ? AND (? IS NULL OR client_hash = ?) ${guard.sql} RETURNING *`).bind(fetchedUrl, match.id, siteId, windowMs, clientHash || null, clientHash || null, ...guard.args).first<RecoveryRow>();
		return row ? this.mapRecovery(row) : null;
	}
	async getRecoveryRateStats(siteId?: string): Promise<RecoveryRateStats> {
		const rows = (await this.db.prepare(`WITH filtered AS (SELECT * FROM recovery_events WHERE (? IS NULL OR site_id = ?)), latencies AS (SELECT agent_category, recovery_latency_ms, ROW_NUMBER() OVER (PARTITION BY agent_category ORDER BY recovery_latency_ms) rn, COUNT(*) OVER (PARTITION BY agent_category) n FROM filtered WHERE recovered = 1 AND recovery_latency_ms IS NOT NULL), overall_latencies AS (SELECT recovery_latency_ms, ROW_NUMBER() OVER (ORDER BY recovery_latency_ms) rn, COUNT(*) OVER () n FROM filtered WHERE recovered = 1 AND recovery_latency_ms IS NOT NULL) SELECT agent_category category, COUNT(*) total, SUM(recovered) recovered, (SELECT AVG(recovery_latency_ms) FROM latencies l WHERE l.agent_category = f.agent_category AND l.rn IN ((l.n+1)/2, (l.n+2)/2)) median FROM filtered f GROUP BY agent_category UNION ALL SELECT 'overall', COUNT(*), COALESCE(SUM(recovered), 0), (SELECT AVG(recovery_latency_ms) FROM overall_latencies WHERE rn IN ((n+1)/2, (n+2)/2)) FROM filtered`).bind(siteId ?? null, siteId ?? null).all<{category:string; total:number; recovered:number; median:number|null}>()).results ?? [];
		const metric = (category: string) => { const row = rows.find(r => r.category === category); const total = row?.total ?? 0, recovered = row?.recovered ?? 0; return { totalSuggestions: total, recoveredCount: recovered, recoveryRate: total ? Math.round(recovered / total * 1000) / 1000 : 0, medianLatencyMs: row?.median == null ? null : Math.round(row.median) }; };
		return { overall: metric('overall'), byAgentCategory: { crawler: metric('crawler'), browser_agent: metric('browser_agent'), human: metric('human') } };
	}
	async getRecentRecoveryEvents(siteId: string, limit: number): Promise<RecoveryEvent[]> {
		const rows = await this.db.prepare('SELECT * FROM recovery_events WHERE site_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').bind(siteId, limit).all<RecoveryRow>();
		return (rows.results ?? []).map(row => this.mapRecovery(row));
	}
	async saveInstallProbe(probe: InstallProbe): Promise<void> {
		await this.db.prepare(`INSERT INTO install_probes
			(site_id, probed_at, probe_path, status, verdict, has_link_headers, has_json_ld, link_header, summary, source)
			VALUES (?, ${NOW_MS}, ?, ?, ?, ?, ?, ?, ?, ?)`)
			.bind(probe.siteId, probe.probePath, probe.status, probe.verdict,
				Number(probe.hasLinkHeaders), Number(probe.hasJsonLd), probe.linkHeader, probe.summary, probe.source).run();
	}
	async saveInstallProbeForGeneration(probe: InstallProbe, site: SiteRecord): Promise<boolean> {
		if (probe.siteId !== site.id) return false;
		const result = await this.db.prepare(`INSERT INTO install_probes
			(site_id, probed_at, probe_path, status, verdict, has_link_headers, has_json_ld, link_header, summary, source)
			SELECT id, ${NOW_MS}, ?, ?, ?, ?, ?, ?, ?, ? FROM sites
			WHERE id = ? AND owner_sub IS ? AND verification_token = ? AND verified_at IS ?`)
			.bind(probe.probePath, probe.status, probe.verdict, Number(probe.hasLinkHeaders), Number(probe.hasJsonLd),
				probe.linkHeader, probe.summary, probe.source, site.id, site.ownerSub, site.verificationToken,
				site.verifiedAt ? Date.parse(site.verifiedAt) : null).run();
		return (result.meta?.changes ?? 0) === 1;
	}
	async getLatestInstallProbe(siteId: string, snapshot?: SiteRecord): Promise<InstallProbe | null> {
		if (snapshot && snapshot.id !== siteId) return null;
		const guard = this.generationGuard(snapshot);
		const row = await this.db.prepare(`SELECT * FROM install_probes WHERE site_id = ? ${guard.sql}
			ORDER BY probed_at DESC, id DESC LIMIT 1`).bind(siteId, ...guard.args).first<{
			id: number; site_id: string; probed_at: number; probe_path: string; status: number;
			verdict: InstallProbe["verdict"]; has_link_headers: number; has_json_ld: number;
			link_header: string | null; summary: string | null; source: InstallProbe["source"];
		}>();
		return row ? { id: String(row.id), siteId: row.site_id, probedAt: new Date(row.probed_at).toISOString(),
			probePath: row.probe_path, status: row.status, verdict: row.verdict,
			hasLinkHeaders: Boolean(row.has_link_headers), hasJsonLd: Boolean(row.has_json_ld),
			linkHeader: row.link_header, summary: row.summary, source: row.source } : null;
	}
	listSitesNeedingProbe(
		limit: number,
		maxAgeHours: number,
	): Promise<{ id: string; domain: string }[]> {
		return this.notPorted("listSitesNeedingProbe");
	}
	async getLiveInstallCount(): Promise<number> {
		const row = await this.db.prepare(`SELECT COUNT(*) AS count FROM sites s
			WHERE s.domain NOT LIKE '%.example.com' AND s.domain NOT LIKE 'smoke-%'
			AND EXISTS (SELECT 1 FROM pages p WHERE p.site_id = s.id AND p.last_seen > ${NOW_MS} - 604800000)
			AND EXISTS (SELECT 1 FROM suggestion_logs l WHERE l.site_id = s.id AND l.created_at > ${NOW_MS} - 604800000)`)
			.first<{ count: number }>();
		return Number(row?.count ?? 0);
	}
	async getTotalSiteCount(): Promise<number> {
		const row = await this.db.prepare("SELECT COUNT(*) AS count FROM sites").first<{ count: number }>();
		return Number(row?.count ?? 0);
	}
	async saveAuditReport(report: StandingAuditReport): Promise<void> {
		await this.db.prepare(`INSERT INTO audit_reports
			(id, domain, created_at, score, claudebot_probe, summary, permalink, og_image_url, analysis)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`)
			.bind(report.id, report.domain, Date.parse(report.createdAt), report.score,
				JSON.stringify(report.claudeBotProbe), JSON.stringify(report.summary), report.permalink,
				report.ogImageUrl, report.analysis ? JSON.stringify(report.analysis) : null).run();
	}
	async getAuditReport(id: string): Promise<StandingAuditReport | null> {
		const row = await this.db.prepare("SELECT * FROM audit_reports WHERE id = ?").bind(id).first<{
			id: string; domain: string; created_at: number; score: number; claudebot_probe: string;
			summary: string; permalink: string; og_image_url: string; analysis: string | null;
		}>();
		return row ? { id: row.id, domain: row.domain, createdAt: new Date(row.created_at).toISOString(),
			score: row.score, claudeBotProbe: JSON.parse(row.claudebot_probe), summary: JSON.parse(row.summary),
			permalink: row.permalink, ogImageUrl: row.og_image_url,
			analysis: row.analysis ? JSON.parse(row.analysis) : null } : null;
	}
}
