// Real local-D1 contract tests for the page-index + lexical recovery slice (T3).
// Uses migrated D1 in workerd (via getPlatformProxy) plus the active Next API
// handler to prove the end-to-end suggest path without a mock database.
import assert from "node:assert/strict";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { D1Storage } from "../src/storage/d1-sites.ts";
import { crawlSitemap, crawlSitemapResult } from "../src/engine/sitemap.ts";
import { handleApiRequest } from "../src/lib/http/api-handler.ts";

const NOW = Date.now();
const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://pages.example/guides/pricing</loc></url>
  <url><loc>https://pages.example/docs/quickstart</loc></url>
  <url><loc>https://pages.example/blog/hello</loc></url>
</urlset>`;

export async function testD1Pages({ config, state }) {
	const [{ binding }] = config.d1_databases;
	const platform = await getPlatformProxy({
		configPath: "wrangler.jsonc",
		envFiles: [],
		remoteBindings: false,
		persist: { path: join(state, "v3") },
	});
	const db = platform.env[binding];
	const storage = new D1Storage(db);
	const originalFetch = globalThis.fetch;
	const fetches = [];
	const insertRaw = (siteId, url, lastSeen, title = "raw") =>
		db.prepare(
			"INSERT INTO pages (site_id, url, title, description, headings, last_seen) VALUES (?,?,?,?,?,?)",
		).bind(siteId, url, title, "", "[]", lastSeen).run();

	try {
		// 0003 ledger applied and the additive index exists.
		assert.equal(
			(await db.prepare("SELECT COUNT(*) AS n FROM d1_migrations WHERE name = ?").bind("0003_pages_index.sql").first()).n,
			1,
		);
		assert((await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_pages_site_last_seen'").first()));

		// --- upsertPage / getPageContentHash / touchPage ----------------------------------
		const hash = await storage.createSite("hash.example", "auth0|owner");
		await storage.markVerified(hash.id);
		await storage.upsertPage(hash.id, {
			url: "https://hash.example/p",
			title: "P",
			description: "",
			headings: "[]",
			contentHash: "abc",
		});
		assert.equal(await storage.getPageContentHash(hash.id, "https://hash.example/p"), "abc");
		// A null contentHash on re-upsert keeps the existing hash (Postgres parity).
		await storage.upsertPage(hash.id, {
			url: "https://hash.example/p",
			title: "P2",
			description: "",
			headings: "[]",
			contentHash: null,
		});
		assert.equal(await storage.getPageContentHash(hash.id, "https://hash.example/p"), "abc");
		assert.equal((await storage.getPages(hash.id))[0].title, "P2");
		await storage.touchPage(hash.id, "https://hash.example/p");
		assert.equal((await storage.getPages(hash.id))[0].url, "https://hash.example/p");

		// --- upsertPages bounded multi-row write + getPages same-site/order/pathHint ------
		const methods = await storage.createSite("methods.example", "auth0|owner");
		await storage.markVerified(methods.id);
		await storage.upsertPages(methods.id, Array.from({ length: 205 }, (_, i) => ({
			url: `https://methods.example/p/${i}`,
			title: `P${i}`,
			description: "",
			headings: "[]",
		})));
		assert.equal((await storage.getPages(methods.id)).length, 205);
		await storage.upsertPage(methods.id, {
			url: "https://methods.example/alpha/beta",
			title: "Beta Guide",
			description: "",
			headings: "[]",
		});
		const hinted = await storage.getPages(methods.id, { limit: 10, pathHint: "beta" });
		assert(hinted.length > 0);
		assert(hinted.every((p) => p.url.includes("beta") || p.title.includes("beta")));
		assert(hinted.length <= 10);

		const other = await storage.createSite("other.example", "auth0|other");
		await storage.markVerified(other.id);
		await insertRaw(other.id, "https://other.example/guide/pricing", NOW + 1000, "Other Pricing");
		assert((await storage.getPages(methods.id)).every((p) => p.siteId === methods.id));

		// Deterministic ordering (last_seen DESC, id DESC tie-break).
		const order = await storage.createSite("order.example", "auth0|owner");
		await storage.markVerified(order.id);
		await insertRaw(order.id, "https://order.example/old", 1, "Old");
		await insertRaw(order.id, "https://order.example/new", 3, "New");
		await insertRaw(order.id, "https://order.example/mid", 2, "Mid");
		const ordered = await storage.getPages(order.id, { limit: 3 });
		assert.equal(ordered[0].url, "https://order.example/new");
		assert.equal(ordered[1].url, "https://order.example/mid");
		assert.equal(ordered[2].url, "https://order.example/old");

		// --- deleteStalePagesOlderThan -----------------------------------------------------
		const stale = await storage.createSite("stale.example", "auth0|owner");
		await storage.markVerified(stale.id);
		await insertRaw(stale.id, "https://stale.example/old", NOW - 10_000);
		await insertRaw(stale.id, "https://stale.example/live", NOW);
		assert.equal(await storage.deleteStalePagesOlderThan(stale.id, new Date(NOW - 5_000).toISOString()), 1);
		assert.deepEqual((await storage.getPages(stale.id)).map((p) => p.url), ["https://stale.example/live"]);
		assert.equal(await storage.deleteStalePagesOlderThan(stale.id, "not-a-date"), 0);

		// --- getStats + searchByEmbedding --------------------------------------------------
		assert.equal((await storage.getStats(methods.id)).pageCount >= 205, true);
		assert.equal((await storage.getStats(methods.id)).suggestionsServed, 0);
		assert((await storage.getStats(methods.id)).lastBeaconAt);
		assert.deepEqual(await storage.searchByEmbedding(methods.id, [0.1, 0.2, 0.3], 5), []);

		// --- crawlSitemap stores pages and never calls the embedding API -------------------
		const site = await storage.createSite("pages.example", "auth0|owner");
		await storage.markVerified(site.id);
		globalThis.fetch = async (url) => {
			const href = String(url);
			fetches.push(href);
			if (href === "https://pages.example/sitemap.xml") {
				return new Response(SITEMAP, { status: 200, headers: { "Content-Type": "application/xml" } });
			}
			// Any other outbound request is an unexpected embedding/provider call.
			return new Response(JSON.stringify({ success: true, result: { data: [] } }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		};
		const crawled = await crawlSitemap("pages.example", site.id, storage);
		assert.equal(crawled, 3);
		assert.deepEqual(fetches, ["https://pages.example/sitemap.xml"]);
		assert.deepEqual(
			(await storage.getPages(site.id)).map((p) => p.url).sort(),
			[
				"https://pages.example/blog/hello",
				"https://pages.example/docs/quickstart",
				"https://pages.example/guides/pricing",
			],
		);

		// Complete/empty and incomplete outcomes against the real D1 adapter.
		const before = await storage.getPages(site.id);
		globalThis.fetch = async () => new Response("<urlset/>");
		assert.deepEqual(await crawlSitemapResult(site.domain, site.id, storage), { status: "success", count: 0 });
		let calls = 0;
		globalThis.fetch = async () => {
			calls++;
			if (calls === 1) return new Response(`<sitemapindex><sitemap><loc>https://pages.example/a</loc></sitemap><sitemap><loc>https://pages.example/b</loc></sitemap></sitemapindex>`);
			if (calls === 2) return new Response(`<urlset><url><loc>https://pages.example/new</loc></url></urlset>`);
			throw new Error("offline");
		};
		assert.equal((await crawlSitemapResult(site.domain, site.id, storage)).status, "failed");
		assert.deepEqual(await storage.getPages(site.id), before);

		// --- end-to-end suggest: lexical recovery with Link + JSON-LD, zero embeddings -----
		const suggestRequest = (url) =>
			handleApiRequest(
				new Request(`https://agent404.test/api/suggest?url=${encodeURIComponent(url)}`, {
					headers: { "x-api-key": site.apiKey },
				}),
				["suggest"],
				{ storage },
			);
		fetches.length = 0;
		const get = await suggestRequest("https://pages.example/guide/pricing");
		assert.equal(get.status, 200);
		assert.equal(get.headers.get("cache-control"), "private, no-store");
		const body = await get.json();
		assert.equal(body.deadUrl, "https://pages.example/guide/pricing");
		assert(body.suggestions.length > 0);
		assert(body.suggestions.some((s) => s.url === "https://pages.example/guides/pricing"));
		assert(body.suggestions.every((s) => s.url.startsWith("https://pages.example/")));
		assert.match(get.headers.get("link"), /https:\/\/pages\.example\/guides\/pricing/);
		assert(body.jsonLd?.["@context"]);
		assert.deepEqual(fetches, []); // no embedding generation on the D1 path

		const post = await handleApiRequest(
			new Request("https://agent404.test/api/suggest", {
				method: "POST",
				headers: { "x-api-key": site.apiKey, "Content-Type": "application/json" },
				body: JSON.stringify({ url: "https://pages.example/guide/pricing" }),
			}),
			["suggest"],
			{ storage },
		);
		assert.equal(post.status, 200);
		assert.deepEqual(fetches, []);

		// Prime the suggestion path, then transfer the site immediately after key
		// authentication. Neither an application cache hit nor the fallback read
		// may return the new owner's page to the old key.
		const cacheSite = await storage.createSite("cache-race.example", "cache-old");
		await storage.markVerified(cacheSite.id);
		await storage.upsertPage(cacheSite.id, { url: "https://cache-race.example/old-guide", title: "old guide", description: "", headings: "[]" });
		const cacheRequest = (adapter, key) => handleApiRequest(new Request("https://agent404.test/api/suggest?url=https%3A%2F%2Fcache-race.example%2Fguide", { headers: { "x-api-key": key } }), ["suggest"], { storage: adapter });
		const warm = await cacheRequest(storage, cacheSite.apiKey);
		assert.equal(warm.headers.get("cache-control"), "private, no-store");
		assert((await warm.json()).suggestions.some(item => item.url.includes("old-guide")));
		class ReclaimAfterAuth extends D1Storage {
			async getSiteByKey(key) {
				const found = await super.getSiteByKey(key);
				await db.prepare("UPDATE sites SET owner_sub = 'cache-new', verification_token = 'cache-new-generation', api_key = 'key_cache_new' WHERE id = ?").bind(cacheSite.id).run();
				await db.prepare("DELETE FROM pages WHERE site_id = ?").bind(cacheSite.id).run();
				await storage.upsertPage(cacheSite.id, { url: "https://cache-race.example/new-guide", title: "new guide", description: "", headings: "[]" });
				return found;
			}
		}
		const staleResponse = await cacheRequest(new ReclaimAfterAuth(db), cacheSite.apiKey);
		assert.deepEqual((await staleResponse.json()).suggestions, []);
		const fresh = await cacheRequest(storage, "key_cache_new");
		assert((await fresh.json()).suggestions.some(item => item.url.includes("new-guide")));

		// --- unverified sites cannot crawl or serve recovery --------------------------------
		const unverified = await storage.createSite("unverified.example", "auth0|owner");
		const deny = await handleApiRequest(
			new Request(`https://agent404.test/api/suggest?url=${encodeURIComponent("https://unverified.example/dead")}`, {
				headers: { "x-api-key": unverified.apiKey },
			}),
			["suggest"],
			{ storage },
		);
		assert.equal(deny.status, 403);
		const beacon = await handleApiRequest(
			new Request("https://agent404.test/api/register", {
				method: "POST",
				headers: { "x-api-key": unverified.apiKey, "Content-Type": "application/json" },
				body: JSON.stringify({ url: "https://unverified.example/p", title: "P" }),
			}),
			["register"],
			{ storage },
		);
		assert.equal(beacon.status, 403);
		assert.equal((await storage.getPages(unverified.id)).length, 0);
	} finally {
		globalThis.fetch = originalFetch;
		await platform.dispose();
	}
	console.log("Built Worker D1 pages: index ledger, upsert/hash/touch, bounded json_each chunks, same-site ordered getPages, stale prune, lexical getStats/searchByEmbedding, zero-embedding crawl + suggest with Link/JSON-LD, and unverified gates passed");
}
