import { isBlockedInternalHost } from "../lib/ssrf-guard";

export interface ClaudeBotProbeResult {
	targetUrl: string;
	status: number;
	hasLinkHeaders: boolean;
	hasJsonLd: boolean;
	hasSuggestions: boolean;
	verdict: "unrecovered_404" | "recovered_404" | "non_404" | "error";
	summary: string;
	headersSnippet: Record<string, string>;
	bodySnippet: string;
	comparison: {
		current: {
			status: number;
			recoverySupported: boolean;
			headers: string[];
			jsonLdFound: boolean;
		};
		withAgent404: {
			status: 404;
			recoverySupported: boolean;
			linkHeader: string;
			jsonLdType: "schema.org/ItemList";
		};
	};
}

const CLAUDEBOT_UA = "Mozilla/5.0 (compatible; ClaudeBot/1.0; +https://www.anthropic.com/claudebot)";

/**
 * Build a dead path that is almost certainly 404 on any site, so the probe
 * exercises the real 404 response rather than a cached or special route.
 * A random segment also defeats any per-path CDN/browser caching of the
 * probe URL itself. `seed` exists for tests (deterministic output).
 */
export function deriveProbePath(seed?: string): string {
	const token = (seed ?? crypto.randomUUID().replace(/-/g, "")).slice(0, 10);
	return `/agent404-probe-${token}`;
}

/**
 * Probe what a dead URL on a domain returns to ClaudeBot today (BAT-39).
 * Tests if the site returns recovery signals (Link headers, schema.org JSON-LD).
 */
export async function probeClaudeBotResponse(
	domain: string,
	path = deriveProbePath(),
): Promise<ClaudeBotProbeResult> {
	const cleanDomain = domain.replace(/^https?:\/\//, "").replace(/\/+$/, "").toLowerCase();
	let origin: URL;
	try {
		origin = new URL(`https://${cleanDomain}`);
		if (origin.host !== cleanDomain || origin.username || origin.password || isBlockedInternalHost(origin.hostname)) throw new Error();
	} catch {
		throw new Error("Invalid or blocked domain");
	}

	const normalizedPath = path.startsWith("/") ? path : `/${path}`;
	const target = new URL(normalizedPath, origin);
	if (target.origin !== origin.origin || target.username || target.password) throw new Error("Invalid probe path");
	const targetUrl = target.href;

	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 6000);

	try {
		const res = await fetch(targetUrl, {
			method: "GET",
			headers: {
				"User-Agent": CLAUDEBOT_UA,
				Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
			},
			signal: controller.signal,
			redirect: "manual",
		});

		// Redirects are not followed: they may point at private network targets.
		// Bound streamed bytes as Content-Length may be absent or dishonest.
		if (res.status >= 300 && res.status < 400) {
			await res.body?.cancel();
			throw new Error("Probe redirect refused");
		}
		if (Number(res.headers.get("content-length")) > 1_000_000) {
			await res.body?.cancel();
			throw new Error("Probe response too large");
		}
		const reader = res.body?.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		if (reader) for (;;) {
			const part = await reader.read();
			if (part.done) break;
			size += part.value.byteLength;
			if (size > 1_000_000) { await reader.cancel(); throw new Error("Probe response too large"); }
			chunks.push(part.value);
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
		const text = new TextDecoder().decode(bytes);
		const bodySnippet = text.slice(0, 500);

		const linkHeader = res.headers.get("link") || "";
		const hasLinkHeaders = linkHeader.toLowerCase().includes("rel=alternate") || linkHeader.toLowerCase().includes('rel="alternate"');
		const hasJsonLd = text.includes("application/ld+json") && text.includes("schema.org");
		const hasSuggestions = text.toLowerCase().includes("suggestions") || text.includes("agent-404");

		let verdict: ClaudeBotProbeResult["verdict"] = "unrecovered_404";
		let summary = "ClaudeBot receives a bare 404 with no recovery signals. The agent will abandon the request or hallucinate.";

		if (res.status !== 404 && res.status >= 200 && res.status < 400) {
			verdict = "non_404";
			summary = `Target returned HTTP ${res.status}. If this is a soft-404, crawlers cannot distinguish missing content from live pages.`;
		} else if (hasLinkHeaders || hasJsonLd) {
			verdict = "recovered_404";
			summary = "Site provides structured recovery information in the response.";
		}

		const headersSnippet: Record<string, string> = {};
		res.headers.forEach((v, k) => {
			if (["content-type", "link", "vary", "server"].includes(k.toLowerCase())) {
				headersSnippet[k] = v;
			}
		});

		return {
			targetUrl,
			status: res.status,
			hasLinkHeaders,
			hasJsonLd,
			hasSuggestions,
			verdict,
			summary,
			headersSnippet,
			bodySnippet,
			comparison: {
				current: {
					status: res.status,
					recoverySupported: hasLinkHeaders || hasJsonLd,
					headers: linkHeader ? [linkHeader] : [],
					jsonLdFound: hasJsonLd,
				},
				withAgent404: {
					status: 404,
					recoverySupported: true,
					linkHeader: `Link: <https://${cleanDomain}/>; rel="alternate"`,
					jsonLdType: "schema.org/ItemList",
				},
			},
		};
	} catch (err: any) {
		return {
			targetUrl,
			status: 0,
			hasLinkHeaders: false,
			hasJsonLd: false,
			hasSuggestions: false,
			verdict: "error",
			summary: `Could not reach ${targetUrl} (${err?.message || "connection error"}).`,
			headersSnippet: {},
			bodySnippet: "",
			comparison: {
				current: {
					status: 0,
					recoverySupported: false,
					headers: [],
					jsonLdFound: false,
				},
				withAgent404: {
					status: 404,
					recoverySupported: true,
					linkHeader: `Link: <https://${cleanDomain}/>; rel="alternate"`,
					jsonLdType: "schema.org/ItemList",
				},
			},
		};
	} finally {
		clearTimeout(timeout);
	}
}
