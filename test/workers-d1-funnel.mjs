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
		const site = await storage.createSite("observations.invalid", "owner-observations");
		const other = await storage.createSite("other-observations.invalid", "owner-other");
		const report = {
			id: "durable-report", domain: site.domain, createdAt: new Date().toISOString(), score: 42,
			claudeBotProbe: { status: "test" }, summary: { status: "warning", recommendation: "test", crawlerAccessible: true, linkHeadersConfigured: false, jsonLdConfigured: false },
			permalink: "/report/durable-report", ogImageUrl: "/og.svg", analysis: { brokenLinks: [], orphanPages: [] },
		};
		await storage.saveAuditReport(report);
		await storage.saveAuditReport({ ...report, score: 99 });
		await storage.saveInstallProbe({ id: "ignored", siteId: site.id, probedAt: report.createdAt,
			probePath: "/missing", status: 404, verdict: "recovered_404", hasLinkHeaders: true,
			hasJsonLd: false, linkHeader: "<https://example.org/>; rel=\"alternate\"", summary: "ok", source: "manual" });
		assert.equal(await storage.getLatestInstallProbe(other.id), null);
		assert.ok((await storage.getTotalSiteCount()) >= 2);
		const liveBefore = await storage.getLiveInstallCount();
		await storage.upsertPage(site.id, { url: `https://${site.domain}/page`, title: "Page", description: "", headings: [] });
		assert.equal(await storage.getLiveInstallCount(), liveBefore);
		await storage.recordSuggestionServed(site.id, "/missing", [`https://${site.domain}/page`]);
		assert.equal(await storage.getLiveInstallCount(), liveBefore + 1);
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
		assert.deepEqual(await storage.getAuditReport(report.id), report);
		assert.equal(await storage.getAuditReport("missing-report"), null);
		const probe = await storage.getLatestInstallProbe(site.id);
		assert.equal(probe.siteId, site.id);
		assert.equal(probe.verdict, "recovered_404");
		assert.equal(probe.hasLinkHeaders, true);
		assert.equal(probe.hasJsonLd, false);
		assert.equal(await storage.getLatestInstallProbe(other.id), null);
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
