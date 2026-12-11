import type { D1Database } from "./d1-types";

/** Atomically summarize and remove at most `limit` old observations.
 *
 * Retention is in whole UTC days; at least 31 days must remain raw so the
 * rolling 30-day dashboard and 7-day live-install queries stay exact. A batch
 * is a D1 transaction: concurrent invocations cannot count the same row, and
 * a failure cannot commit the summary without its corresponding deletion.
 * Repeated calls drain missed days, including late-arriving old observations.
 * Labels and URL-level detail are intentionally discarded after retention.
 */
export class D1SuggestionRetention {
	constructor(private readonly db: D1Database) {}

	async rollupAndPrune(retentionDays: number, limit: number): Promise<number> {
		if (!Number.isSafeInteger(retentionDays) || retentionDays < 31 || retentionDays > 36500)
			throw new RangeError("retentionDays must be an integer between 31 and 36500");
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
			throw new RangeError("limit must be an integer between 1 and 1000");
		// Freeze the database-clock cutoff before the batch, including across UTC midnight.
		const cutoff = await this.db.prepare("SELECT unixepoch(date('now', ?)) * 1000 AS value")
			.bind(`-${retentionDays} days`).first<{ value: number }>();
		if (cutoff?.value == null) throw new Error("D1 could not determine retention cutoff");
		const selection = `SELECT id FROM suggestion_logs
			WHERE created_at < ? ORDER BY created_at, id LIMIT ?`;
		const args = [cutoff.value, limit] as const;
		const results = await this.db.batch([
			this.db.prepare(`INSERT INTO suggestion_daily_rollups (site_id, day, count, last_created_at)
				SELECT site_id, date(created_at / 1000.0, 'unixepoch'), COUNT(*), MAX(created_at)
				FROM suggestion_logs WHERE id IN (${selection}) GROUP BY site_id, date(created_at / 1000.0, 'unixepoch')
				ON CONFLICT (site_id, day) DO UPDATE SET
				count = count + excluded.count, last_created_at = MAX(last_created_at, excluded.last_created_at)`)
				.bind(...args),
			this.db.prepare(`DELETE FROM suggestion_logs WHERE id IN (${selection})`).bind(...args),
		]);
		return results[1].meta?.changes ?? 0;
	}
}
