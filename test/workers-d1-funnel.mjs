// Durable funnel metrics against migrated local workerd D1, including restart.
import assert from "node:assert/strict";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { D1Storage } from "../src/storage/d1-sites.ts";

export async function testD1Funnel({ config, state }) {
	const [{ binding }] = config.d1_databases;
	const start = () => getPlatformProxy({
		configPath: "wrangler.jsonc", envFiles: [], remoteBindings: false,
		persist: { path: join(state, "v3") },
	});
	let platform = await start();
	try {
		let db = platform.env[binding];
		let storage = new D1Storage(db);
		const initial = await storage.getFunnelMetrics();
		await storage.recordFunnelEvent("audit_started", "funnel.example", { source: "contract" });
		await storage.recordFunnelEvent("audit_started", "funnel.example");
		await storage.recordFunnelEvent("audit_completed", "funnel.example");
		await storage.recordFunnelEvent("install_cta_clicked", "funnel.example");
		const row = await db.prepare("SELECT metadata FROM funnel_events WHERE domain = ? AND metadata IS NOT NULL")
			.bind("funnel.example").first();
		assert.deepEqual(JSON.parse(row.metadata), { source: "contract" });
		await platform.dispose();
		platform = await start();
		db = platform.env[binding];
		storage = new D1Storage(db);
		const metrics = await storage.getFunnelMetrics();
		assert.equal(metrics.totalAuditsStarted, initial.totalAuditsStarted + 2);
		assert.equal(metrics.totalAuditsCompleted, initial.totalAuditsCompleted + 1);
		assert.equal(metrics.totalInstallCtaClicks, initial.totalInstallCtaClicks + 1);
		assert.equal(metrics.rates.auditCompletionRate,
			Math.round(metrics.totalAuditsCompleted / metrics.totalAuditsStarted * 1000) / 1000);
	} finally {
		await platform.dispose();
	}
	console.log("Local D1 funnel events and metrics persist across restart");
}
