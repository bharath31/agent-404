import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { getAppBaseUrl } from "../src/config";
import { installationSnippets } from "../src/components/dashboard/installation-controls";
import { RecoveryChart } from "../src/components/dashboard/recovery-chart";
import { RecoveryTrace } from "../src/components/dashboard/recovery-trace";

describe("Next dashboard UI", () => {
	it("renders no-data recovery honestly instead of presenting a false zero", () => {
		const html = renderToStaticMarkup(RecoveryChart({ points: [] }));
		expect(html).toContain("No recovery data for this period");
		expect(html).not.toContain("0%");
	});

	it("uses the four protocol stages as the signature recovery trace", () => {
		const html = renderToStaticMarkup(RecoveryTrace({
			request: "https://example.com/docs/removed",
			match: "https://example.com/docs/current",
			hasProtocolEvidence: true,
			destination: "https://example.com/docs/current",
		}));
		expect(html).toContain("404 request");
		expect(html).toContain("matcher");
		expect(html).toContain("Link / JSON-LD");
		expect(html).toContain("destination");
	});

	it("defines the approved light/dark tokens and reduced-motion fallback", async () => {
		const css = await readFile(new URL("../src/app/globals.css", import.meta.url), "utf8");
		expect(css).toContain("--canvas: #f3f5f2");
		expect(css).toContain("--signal: #138a58");
		expect(css).toContain('--canvas: #080b09');
		expect(css).toContain("--signal: #43d493");
		expect(css).toContain('"Instrument Sans Variable"');
		expect(css).toContain('"IBM Plex Mono"');
		expect(css).toContain("prefers-reduced-motion: reduce");
	});

	it.each([
		[undefined, undefined, "https://agent404.bharath.sh"],
		[undefined, "https://legacy.example", "https://legacy.example"],
		[" https://instance.example/ ", "https://legacy.example", "https://instance.example"],
	])("targets the instance origin in the adapter and HTML snippets (%s, %s)", (appBaseUrl, baseUrl, expected) => {
		vi.stubEnv("APP_BASE_URL", appBaseUrl);
		vi.stubEnv("BASE_URL", baseUrl);
		try {
			const snippets = installationSnippets({ siteId: "site_1", publicKey: "pk_example", apiBase: getAppBaseUrl() });
			for (const framework of ["next", "cloudflare", "express"] as const) {
				expect(snippets[framework].code).toContain(`apiBase: "${expected}"`);
			}
			expect(snippets.html.code).toContain(`src="${expected}/agent-404.min.js"`);
			expect(snippets.html.code).toContain(`data-api-base="${expected}"`);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("ships every site-scoped route as a separate page", async () => {
		const routes = ["page.tsx", "activity/page.tsx", "pages/page.tsx", "installation/page.tsx", "settings/page.tsx"];
		for (const route of routes) {
			const source = await readFile(new URL(`../src/app/dashboard/[domain]/${route}`, import.meta.url), "utf8");
			expect(source.length).toBeGreaterThan(100);
			expect(source).not.toMatch(/\.apiKey\b/);
		}
	});
});
