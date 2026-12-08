// Real local-D1 contract tests for the sites/owner/key/trust adapter slice.
// Runs against migrated D1 in workerd (via getPlatformProxy), never mocks.
import assert from "node:assert/strict";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { D1Storage } from "../src/storage/d1-sites.ts";
import { crawlSitemap } from "../src/engine/sitemap.ts";

const NOW = Date.now();

export async function testD1Sites({ config, state }) {
	const [{ binding }] = config.d1_databases;
	let platform;
	const start = async () => {
		platform = await getPlatformProxy({
			configPath: "wrangler.jsonc",
			envFiles: [],
			remoteBindings: false,
			persist: { path: join(state, "v3") },
		});
		return platform.env[binding];
	};
	const stop = async () => {
		await platform?.dispose();
	};

	const db = await start();
	try {
		const storage = new D1Storage(db);
		const count = (sql, ...args) => db.prepare(sql).bind(...args).first().then((r) => r.n);
		const insertPage = (siteId, url) =>
			db.prepare(`INSERT INTO pages (site_id, url, title, description, headings, last_seen) VALUES (?,?,?,?,?,?)`)
				.bind(siteId, url, "title", "", "[]", NOW).run();

		// 0002 ledger applied; sites + pages exist and cascade is declared.
		assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM d1_migrations WHERE name = ?").bind("0002_sites.sql").first()).n, 1);
		const schema = await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pages'").first();
		assert.match(schema.sql, /ON DELETE CASCADE/);

		// --- create/get/list idempotency ---------------------------------------------------
		const created = await storage.createSite("basic.example", "auth0|owner");
		assert.equal(created.domain, "basic.example");
		assert.equal(created.ownerSub, "auth0|owner");
		assert.match(created.apiKey, /^key_/);
		assert.match(created.publicKey, /^pk_/);
		assert.match(created.verificationToken, /^vf_/);
		assert.equal(created.verifiedAt, null);
		assert.equal(await storage.getSite(created.id).then((s) => s.id), created.id);
		assert.equal((await storage.getSiteByDomain("basic.example")).id, created.id);
		assert.equal((await storage.getOwnedSiteByDomain("basic.example", "auth0|owner")).id, created.id);
		assert.equal(await storage.getOwnedSiteByDomain("basic.example", "auth0|other"), null);
		assert.deepEqual(
			(await storage.listSitesByOwner("auth0|owner")).filter((s) => s.domain === "basic.example").map((s) => s.id),
			[created.id],
		);

		// --- concurrent create of the same domain -----------------------------------------
		const sameOwner = await Promise.all([
			storage.createSite("race-same.example", "auth0|A"),
			storage.createSite("race-same.example", "auth0|A"),
		]);
		assert.equal(sameOwner[0].id, sameOwner[1].id);
		assert.equal(sameOwner[0].apiKey, sameOwner[1].apiKey);
		assert.equal(await count("SELECT COUNT(*) AS n FROM sites WHERE domain = ?", "race-same.example"), 1);

		const crossOwner = await Promise.allSettled([
			storage.createSite("race-cross.example", "auth0|A"),
			storage.createSite("race-cross.example", "auth0|B"),
		]);
		assert.equal(crossOwner.filter((r) => r.status === "fulfilled").length, 1);
		assert.equal(crossOwner.filter((r) => r.status === "rejected").length, 1);
		const rejectedCreate = crossOwner.find((r) => r.status === "rejected");
		assert.match(rejectedCreate.reason.message, /duplicate/);
		assert.equal(await count("SELECT COUNT(*) AS n FROM sites WHERE domain = ?", "race-cross.example"), 1);
		const crossOwnerSub = await db.prepare("SELECT owner_sub FROM sites WHERE domain = ?").bind("race-cross.example").first();
		assert(["auth0|A", "auth0|B"].includes(crossOwnerSub.owner_sub));

		// --- claim binds to an unowned row + a still-valid secret -------------------------
		const unownedId = crypto.randomUUID();
		await db.prepare(`INSERT INTO sites (id, domain, api_key, public_key, verification_token, created_at) VALUES (?,?,?,?,?,?)`)
			.bind(unownedId, "unowned.example", "key_unowned", "pk_unowned", "vf_unowned", NOW).run();
		const claims = await Promise.all([
			storage.claimSite("unowned.example", "key_unowned", "auth0|A"),
			storage.claimSite("unowned.example", "key_unowned", "auth0|B"),
		]);
		assert.equal(claims.filter(Boolean).length, 1);
		assert.equal(await count("SELECT COUNT(*) AS n FROM sites WHERE domain = ? AND owner_sub IS NOT NULL", "unowned.example"), 1);

		const wrongKeyId = crypto.randomUUID();
		await db.prepare(`INSERT INTO sites (id, domain, api_key, public_key, verification_token, created_at) VALUES (?,?,?,?,?,?)`)
			.bind(wrongKeyId, "wrong-key.example", "key_wrong", "pk_wrong", "vf_wrong", NOW).run();
		assert.equal(await storage.claimSite("wrong-key.example", "pk_wrong", "auth0|A"), null); // public key cannot claim
		assert.equal(await storage.claimSite("wrong-key.example", "key_nope", "auth0|A"), null);
		assert.equal((await db.prepare("SELECT owner_sub FROM sites WHERE id = ?").bind(wrongKeyId).first()).owner_sub, null);

		// --- current + previous keys and overlap expiry ------------------------------------
		const rotate = await storage.createSite("rotate.example", "auth0|owner");
		const first = await storage.rotateSiteKey(rotate.id, "auth0|owner", "secret", 24);
		assert.equal(first.ok, true);
		assert.notEqual(first.result.key, rotate.apiKey);
		assert((await storage.getSiteByKey(rotate.apiKey))?.keyType === "secret"); // previous still live
		assert((await storage.getSiteByKey(first.result.key))?.keyType === "secret");
		const blocked = await storage.rotateSiteKey(rotate.id, "auth0|owner", "secret", 24);
		assert.deepEqual(blocked, { ok: false, reason: "overlap_active", retryAt: blocked.retryAt });
		assert.equal((await storage.rotateSiteKey(rotate.id, "auth0|other", "secret", 24)).ok, false);
		await db.prepare("UPDATE sites SET previous_api_key_expires_at = 1 WHERE id = ?").bind(rotate.id).run();
		const second = await storage.rotateSiteKey(rotate.id, "auth0|owner", "secret", 24);
		assert.equal(second.ok, true);
		assert.equal(await storage.getSiteByKey(rotate.apiKey), null); // two generations back is dead
		assert((await storage.getSiteByKey(first.result.key))?.keyType === "secret"); // now the previous live key

		const pub = await storage.rotateSiteKey(rotate.id, "auth0|owner", "public", 24);
		assert.equal(pub.ok, true);
		assert((await storage.getSiteByKey(pub.result.key))?.keyType === "public");
		assert((await storage.getSiteByKey(rotate.publicKey))?.keyType === "public");

		// --- verify / reclaim --------------------------------------------------------------
		const verify = await storage.createSite("verify.example", "auth0|owner");
		await storage.rotateReclaimToken(verify.id);
		await storage.markVerified(verify.id);
		const verified = await storage.getSite(verify.id);
		assert(verified.verifiedAt);
		assert.equal(verified.reclaimToken, null);

		const reclaim = await storage.createSite("reclaim.example", "auth0|ownerA");
		await insertPage(reclaim.id, "https://reclaim.example/old");
		const token = await storage.rotateReclaimToken(reclaim.id);
		assert.match(token, /^rc_/);
		assert.equal(await storage.rotateReclaimToken(reclaim.id), token);
		const reclaimed = await storage.reclaimSite(reclaim.id, "auth0|ownerB");
		assert.equal(reclaimed.ownerSub, "auth0|ownerB");
		assert(reclaimed.verifiedAt);
		assert.notEqual(reclaimed.apiKey, reclaim.apiKey);
		assert.notEqual(reclaimed.publicKey, reclaim.publicKey);
		assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", reclaim.id), 0);
		assert.equal(await storage.getSiteByKey(reclaim.apiKey), null);

		// Competing reclaim starts must return the same stored proof challenge.
		const race = await storage.createSite("proof-race.example", "auth0|A");
		const challenges = await Promise.all(Array.from({ length: 8 }, () => storage.rotateReclaimToken(race.id)));
		assert.equal(new Set(challenges).size, 1);
		let snapshot = await storage.getSite(race.id);
		assert.equal(snapshot.reclaimToken, challenges[0]);
		await insertPage(race.id, "https://proof-race.example/original");
		// A verification completing after the proof snapshot makes reclaim stale.
		assert(await storage.markVerifiedIfCurrent(snapshot));
		assert.equal(await storage.reclaimSiteIfCurrent(snapshot, "auth0|B"), null);
		assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", race.id), 1);
		await storage.rotateReclaimToken(race.id);
		snapshot = await storage.getSite(race.id);
		const winners = await Promise.all([
			storage.reclaimSiteIfCurrent(snapshot, "auth0|B"),
			storage.reclaimSiteIfCurrent(snapshot, "auth0|C"),
		]);
		assert.equal(winners.filter(Boolean).length, 1);
		const winner = winners.find(Boolean);
		assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", race.id), 0);
		await insertPage(race.id, "https://proof-race.example/new-owner");
		assert.equal(await storage.reclaimSiteIfCurrent(snapshot, "auth0|D"), null);
		assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", race.id), 1);
		assert.equal(await storage.markVerifiedIfCurrent(snapshot), null);
		assert.equal((await storage.getSite(race.id)).ownerSub, winner.ownerSub);

		// A proof for an unverified generation cannot verify after another owner wins.
		const verifyRace = await storage.createSite("verify-race.example", "auth0|A");
		await storage.rotateReclaimToken(verifyRace.id);
		const verifyProof = await storage.getSite(verifyRace.id);
		assert(await storage.reclaimSiteIfCurrent(verifyProof, "auth0|B"));
		assert.equal(await storage.markVerifiedIfCurrent(verifyProof), null);
		assert.equal((await storage.getSite(verifyRace.id)).ownerSub, "auth0|B");

		// Replacing a challenge invalidates a previously proved token.
		const replaced = await storage.createSite("replaced-proof.example", "auth0|A");
		await storage.rotateReclaimToken(replaced.id);
		const replacedProof = await storage.getSite(replaced.id);
		await insertPage(replaced.id, "https://replaced-proof.example/keep");
		await db.prepare("UPDATE sites SET reclaim_token = ? WHERE id = ?").bind("rc_replacement", replaced.id).run();
		assert.equal(await storage.reclaimSiteIfCurrent(replacedProof, "auth0|B"), null);
		assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", replaced.id), 1);

		// Pause the outbound sitemap response, reclaim while in flight, then release it.
		const delayed = await storage.createSite("delayed-crawl.example", "auth0|A");
		const oldGeneration = await storage.markVerifiedIfCurrent(delayed);
		let release;
		let fetched;
		const started = new Promise((resolve) => { fetched = resolve; });
		const gate = new Promise((resolve) => { release = resolve; });
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async () => {
			fetched(); await gate;
			return new Response("<urlset><url><loc>https://delayed-crawl.example/old</loc></url></urlset>");
		};
		try {
			const crawl = crawlSitemap(delayed.domain, delayed.id, storage, oldGeneration);
			await started;
			await storage.rotateReclaimToken(delayed.id);
			const proof = await storage.getSite(delayed.id);
			assert(await storage.reclaimSiteIfCurrent(proof, "auth0|B"));
			release();
			await crawl;
			assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", delayed.id), 0);
			await storage.requestSiteReindex(delayed.id, "auth0|B");
			await storage.completeSiteReindexIfCurrent(oldGeneration);
			assert.equal((await storage.getSite(delayed.id)).ownerSub, "auth0|B");
			const checkpoint = await db.prepare("SELECT reindex_requested_at, last_cron_at FROM sites WHERE id = ?").bind(delayed.id).first();
			assert.notEqual(checkpoint.reindex_requested_at, null);
			assert.equal(checkpoint.last_cron_at, null);
		} finally { release(); globalThis.fetch = originalFetch; }

		// A failed batch rolls back its page deletion.
		const rollback = await storage.createSite("rollback.example", "auth0|owner");
		await insertPage(rollback.id, "https://rollback.example/p");
		await assert.rejects(db.batch([
			db.prepare("DELETE FROM pages WHERE site_id = ?").bind(rollback.id),
			db.prepare(`INSERT INTO sites (id, domain, api_key, public_key, verification_token, owner_sub, created_at) VALUES (?,?,?,?,?,?,?)`)
				.bind("rollback-dup", rollback.domain, "key_dup", "pk_dup", "vf_dup", "auth0|owner", NOW),
		]));
		assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", rollback.id), 1);

		// --- exact owner/domain deletion cascades ------------------------------------------
		const deleted = await storage.createSite("delete.example", "auth0|owner");
		await insertPage(deleted.id, "https://delete.example/p");
		assert.equal(await storage.deleteOwnedSite(deleted.id, "auth0|owner", "wrong.example"), false);
		assert.equal(await storage.deleteOwnedSite(deleted.id, "auth0|other", "delete.example"), false);
		assert(await storage.getSite(deleted.id));
		assert.equal(await storage.deleteOwnedSite(deleted.id, "auth0|owner", "delete.example"), true);
		assert.equal(await storage.getSite(deleted.id), null);
		assert.equal(await count("SELECT COUNT(*) AS n FROM pages WHERE site_id = ?", deleted.id), 0);

		// --- rejected operations change no rows and expose no other tenant's keys ----------
		const tenantA = await storage.createSite("tenant-a.example", "auth0|A");
		const tenantB = await storage.createSite("tenant-b.example", "auth0|B");
		const before = await db.prepare("SELECT api_key, public_key FROM sites WHERE id = ?").bind(tenantA.id).first();
		assert.equal((await storage.rotateSiteKey(tenantA.id, "auth0|B", "secret", 24)).ok, false);
		assert.deepEqual(await db.prepare("SELECT api_key, public_key FROM sites WHERE id = ?").bind(tenantA.id).first(), before);
		assert.equal(await storage.getOwnedSiteByDomain("tenant-a.example", "auth0|B"), null);
		assert(!(await storage.listSitesByOwner("auth0|B")).some((s) => s.domain === "tenant-a.example"));

		// --- ported page-index methods vs still-failing-closed telemetry ---------------------
		assert.deepEqual(await storage.getStats(tenantA.id), {
			pageCount: 0,
			suggestionsServed: 0,
			lastBeaconAt: null,
		});
		assert((await storage.listSiteSummaries("auth0|A")).some((site) => site.id === tenantA.id));
		assert(!(await storage.listSiteSummaries("auth0|B")).some((site) => site.id === tenantA.id));
		const precision = await storage.getLabelPrecision();
		await storage.recordSuggestionServed(tenantA.id, "https://tenant-a.example/dead", ["https://tenant-a.example/live"], "[0.9]", '["moved"]');
		assert.equal((await storage.getStats(tenantA.id)).suggestionsServed, 1);
		assert.equal((await storage.getStats(tenantB.id)).suggestionsServed, 0);
		await db.prepare("UPDATE suggestion_logs SET label = 'correct' WHERE site_id = ?").bind(tenantA.id).run();
		assert.deepEqual(await storage.getLabelPrecision(), { labeled: precision.labeled + 1, correct: precision.correct + 1 });
		assert.equal(await storage.deleteOwnedSite(tenantA.id, "auth0|A", tenantA.domain), true);
		assert.equal(await count("SELECT COUNT(*) AS n FROM suggestion_logs WHERE site_id = ?", tenantA.id), 0);
	} finally {
		await stop();
	}
	console.log("Local D1 sites: create/claim, competing proof/verify/reclaim, delayed crawl, keys, cascade deletion, tenant isolation, and suggestion counts passed");
}
