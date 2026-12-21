import { buildJsonLd, buildLinkHeader } from "../../adapters/core";
import { CANONICAL_ORIGIN } from "../config";
import { findSuggestions } from "../engine/matcher";
import type { PageRecord, Suggestion } from "../types";

/**
 * Dogfooding: agent404.bharath.sh runs the same recovery it sells, locally.
 * The hosted site's real routes are a small static list, so suggestions are
 * computed with the production matcher over that list — no API key, no DB,
 * no self-fetch. When the matcher finds nothing confident, fall back to the
 * verified product destinations instead of attaching nothing.
 */

type KnownPage = {
	path: string;
	title: string;
	description: string;
	headings: string[];
};

export const KNOWN_PAGES: KnownPage[] = [
	{
		path: "/",
		title: "Product overview",
		description: "Recovery infrastructure for AI agents: turn dead URLs into useful destinations.",
		headings: ["agent-404", "404 recovery", "install"],
	},
	{
		path: "/demo",
		title: "Live recovery inspector",
		description: "Demo of ranked 404 recovery suggestions.",
		headings: ["demo", "recovery inspector"],
	},
	{
		path: "/dashboard",
		title: "Dashboard",
		description: "Manage sites, installation, and recovery activity.",
		headings: ["dashboard", "sites"],
	},
	{
		path: "/llms.txt",
		title: "llms.txt",
		description: "Agent-readable summary of agent-404.",
		headings: [],
	},
	{
		path: "/skills/agent-404",
		title: "Agent 404 skill",
		description: "Agent skill for installing and using agent-404.",
		headings: ["skill", "install"],
	},
];

const KNOWN_EXACT = new Set([
	...KNOWN_PAGES.map((page) => page.path),
	"/sitemap.xml",
	"/robots.txt",
	"/agent-404.min.js",
	"/banner.svg",
	"/favicon.ico",
	"/icon.svg",
	"/skills/agent-404/SKILL.md",
]);

const KNOWN_PREFIXES = ["/api/", "/auth/", "/dashboard/", "/report/", "/_next/"];

// Same static-asset shape the adapters skip: a missing .png is not a page 404.
const STATIC_EXT =
	/\.(?:js|css|map|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|txt|xml|json|pdf|mp4|webm)$/i;

function normalizePathname(pathname: string): string {
	const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
	return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** True for routes the hosted app actually serves (or static-asset paths). */
export function isKnownPath(pathname: string): boolean {
	const path = normalizePathname(pathname);
	if (KNOWN_EXACT.has(path)) return true;
	if (KNOWN_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
	return STATIC_EXT.test(path);
}

const pageRecords: PageRecord[] = KNOWN_PAGES.map((page, index) => ({
	id: index + 1,
	siteId: "self",
	url: `${CANONICAL_ORIGIN}${page.path}`,
	title: page.title,
	description: page.description,
	headings: JSON.stringify(page.headings),
	lastSeen: "",
}));

const FALLBACK_PATHS = ["/", "/demo"];

export type SelfRecovery = {
	suggestions: Suggestion[];
	/** False when the matcher found nothing and verified destinations were used. */
	matched: boolean;
};

export function selfRecovery(pathname: string): SelfRecovery {
	const path = normalizePathname(pathname);
	const matched = findSuggestions(`${CANONICAL_ORIGIN}${path}`, pageRecords).filter(
		(suggestion) => new URL(suggestion.url).pathname !== path,
	);
	if (matched.length > 0) return { suggestions: matched, matched: true };
	const suggestions = KNOWN_PAGES.filter((page) => FALLBACK_PATHS.includes(page.path)).map(
		(page) => ({
			url: `${CANONICAL_ORIGIN}${page.path}`,
			title: page.title,
			description: page.description,
			score: 0,
			matchType: "related" as const,
		}),
	);
	return { suggestions, matched: false };
}

export function selfRecoveryLinkHeader(pathname: string): string {
	return buildLinkHeader(selfRecovery(pathname).suggestions);
}

export function selfRecoveryJsonLd(pathname: string): object {
	return buildJsonLd(selfRecovery(pathname).suggestions);
}
