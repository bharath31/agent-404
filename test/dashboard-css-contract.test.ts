import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * The dashboard markup and its CSS module drifted apart once: 65 `styles.*`
 * references had no matching rule, so those components rendered as raw,
 * browser-default HTML while the rest of the shell looked finished.
 *
 * This guard fails the build if any referenced class is missing again.
 */
describe("dashboard CSS module contract", () => {
	const cssPath = "src/components/dashboard/dashboard.module.css";
	const css = readFileSync(cssPath, "utf8");
	const defined = new Set(
		[...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1]),
	);

	const sources = execSync(
		"find src/components/dashboard src/app/dashboard -name '*.tsx'",
		{ encoding: "utf8" },
	)
		.trim()
		.split("\n")
		.filter(Boolean);

	it("scans the dashboard components and routes", () => {
		expect(sources.length).toBeGreaterThan(10);
		expect(defined.size).toBeGreaterThan(50);
	});

	it("defines every class the dashboard references", () => {
		const missing: string[] = [];
		for (const file of sources) {
			const source = readFileSync(file, "utf8");
			for (const match of source.matchAll(/styles\.([a-zA-Z]\w*)/g)) {
				if (!defined.has(match[1])) missing.push(`${file}: styles.${match[1]}`);
			}
		}
		expect([...new Set(missing)]).toEqual([]);
	});
});
