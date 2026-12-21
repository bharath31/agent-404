import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import robots from "../src/app/robots";
import sitemap from "../src/app/sitemap";
import {
	isKnownPath,
	selfRecovery,
	selfRecoveryJsonLd,
	selfRecoveryLinkHeader,
} from "../src/lib/self-recovery";

describe("homepage integration snippets", () => {
	it("match the real adapter APIs (apiKey, not publicKey/siteId)", async () => {
		const source = await readFile(new URL("../src/app/landing-client.tsx", import.meta.url), "utf8");
		expect(source).toContain('file: "middleware.ts"');
		expect(source).toContain("export const middleware = agent404({");
		expect(source).toContain("agent404Worker({");
		expect(source).toContain('origin: "https://docs.example.com"');
		expect(source).toContain("recoverExpress404(req,");
		expect(source).not.toContain("publicKey:");
		expect(source).not.toContain("siteId:");
		expect(source).not.toContain("agent404Express");
		expect(source).not.toContain('file: "proxy.ts"');
		// The script-tag snippet legitimately uses data-site-id/data-public-key.
		expect(source).toContain('data-site-id="YOUR_SITE_ID"');
		expect(source).toContain('data-public-key="pk_..."');
	});
});

describe("self-recovery (dogfooding)", () => {
	it("ranks the closest known route for a typo", () => {
		const { suggestions, matched } = selfRecovery("/demoo");
		expect(matched).toBe(true);
		expect(suggestions[0].url).toBe("https://agent404.bharath.sh/demo");
	});

	it("falls back to verified destinations when the matcher finds nothing", () => {
		const { suggestions, matched } = selfRecovery("/pricing");
		expect(matched).toBe(false);
		expect(suggestions.map((s) => s.url)).toEqual([
			"https://agent404.bharath.sh/",
			"https://agent404.bharath.sh/demo",
		]);
	});

	it("builds Link header and JSON-LD from the same suggestions", () => {
		const link = selfRecoveryLinkHeader("/pricing");
		expect(link).toContain('<https://agent404.bharath.sh/>; rel="alternate"');
		expect(link).toContain('<https://agent404.bharath.sh/demo>; rel="alternate"');
		const jsonLd = selfRecoveryJsonLd("/pricing") as {
			mainEntity: { itemListElement: { url: string }[] };
		};
		expect(jsonLd.mainEntity.itemListElement.map((item) => item.url)).toEqual([
			"https://agent404.bharath.sh/",
			"https://agent404.bharath.sh/demo",
		]);
	});

	it("only treats unknown page paths as recoverable 404s", () => {
		for (const known of [
			"/",
			"/demo",
			"/demo/",
			"/dashboard",
			"/dashboard/example.com",
			"/api/health",
			"/auth/login",
			"/report/abc",
			"/llms.txt",
			"/sitemap.xml",
			"/robots.txt",
			"/skills/agent-404",
			"/missing.png",
		]) {
			expect(isKnownPath(known), known).toBe(true);
		}
		for (const unknown of ["/pricing", "/docs", "/demoo"]) {
			expect(isKnownPath(unknown), unknown).toBe(false);
		}
	});
});

describe("sitemap and robots", () => {
	it("lists only the public indexable pages", () => {
		expect(sitemap().map((entry) => entry.url)).toEqual([
			"https://agent404.bharath.sh/",
			"https://agent404.bharath.sh/demo",
		]);
	});

	it("points robots at the sitemap", () => {
		expect(robots().sitemap).toBe("https://agent404.bharath.sh/sitemap.xml");
	});
});
