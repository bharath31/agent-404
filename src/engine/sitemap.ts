import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { PageRecord, SiteRecord } from "../types";
import type { StorageAdapter } from "../storage/interface";
import { isBlockedInternalHost } from "../lib/ssrf-guard";
import { buildEmbeddingText, generateBatchEmbeddings } from "./embeddings";

const EMBEDDING_BATCH_SIZE = 100;
const MAX_SITEMAP_URLS = 5000;
const FETCH_TIMEOUT_MS = 10_000;

/**
 * Crawl a domain's sitemap.xml and upsert all discovered URLs with embeddings.
 */
export type CrawlResult = { status: "success"; count: number } | { status: "failed"; reason: string };

// Keep the legacy numeric API for callers that do not make maintenance decisions.
export async function crawlSitemap(domain: string, siteId: string, storage: StorageAdapter, snapshot?: SiteRecord): Promise<number> {
	const result = await crawlSitemapResult(domain, siteId, storage, snapshot);
	return result.status === "success" ? result.count : 0;
}

export async function crawlSitemapResult(domain: string, siteId: string, storage: StorageAdapter, snapshot?: SiteRecord): Promise<CrawlResult> {
	try {
		const origin = new URL(`https://${domain}`);
		if (origin.host !== domain.toLowerCase() || origin.username || origin.password || isBlockedInternalHost(origin.hostname)) throw new Error("unsafe domain");
		if (storage.upsertCrawlPages && !snapshot) snapshot = (await storage.getSite(siteId)) ?? undefined;
		if (storage.upsertCrawlPages && (!snapshot?.verifiedAt || snapshot.domain !== domain || snapshot.id !== siteId)) throw new Error("stale site snapshot");
		const urls = await fetchSitemapUrls(origin);
		const pages = urls.map((url) => ({ url, title: titleFromUrl(url), description: "", headings: "[]" }));
		if (pages.length) {
			if (storage.supportsVectorSearch) {
				const embeddings: (number[] | null)[] = [];
				for (let i = 0; i < pages.length; i += EMBEDDING_BATCH_SIZE) {
					embeddings.push(...await generateBatchEmbeddings(pages.slice(i, i + EMBEDDING_BATCH_SIZE).map(buildEmbeddingText)));
				}
				await storage.upsertPages(siteId, pages, embeddings);
			} else if (storage.upsertCrawlPages && snapshot) await storage.upsertCrawlPages(snapshot, pages);
			else await storage.upsertPages(siteId, pages);
		}
		return { status: "success", count: pages.length };
	} catch (err) {
		const reason = err instanceof Error ? err.message : "unknown error";
		console.error(`Failed to crawl sitemap for ${domain}:`, reason);
		return { status: "failed", reason };
	}
}

// Fail closed on malformed, incomplete, cyclic or over-budget documents. Nothing
// is written until the entire tree has been fetched and validated.
async function fetchSitemapUrls(origin: URL): Promise<string[]> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	const pending = [new URL("/sitemap.xml", origin).href];
	const seen = new Set<string>();
	const urls: string[] = [];
	const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, processEntities: true });
	const safeUrl = (value: string, base: string): string => {
		const parsed = new URL(value, base);
		if (parsed.origin !== origin.origin || parsed.protocol !== "https:" || parsed.username || parsed.password || isBlockedInternalHost(parsed.hostname)) throw new Error("unsafe sitemap URL");
		parsed.hash = "";
		return parsed.href;
	};
	try {
		while (pending.length) {
			let url = pending.shift()!;
			if (seen.has(url) || seen.size >= 5) throw new Error("sitemap limit or cycle");
			seen.add(url);
			let response: Response | undefined;
			for (let redirects = 0; redirects <= 3; redirects++) {
				response = await fetch(url, { headers: { "User-Agent": "agent-404-bot/1.0" }, signal: controller.signal, redirect: "manual" });
				if (response.status < 300 || response.status >= 400) break;
				const location = response.headers.get("location");
				await response.body?.cancel();
				if (!location || redirects === 3) throw new Error("redirect limit");
				url = safeUrl(location, url);
			}
			if (!response?.ok) throw new Error(`sitemap HTTP ${response?.status}`);
			if (Number(response.headers.get("content-length")) > 1_000_000) throw new Error("sitemap too large");
			const reader = response.body?.getReader();
			const chunks: Uint8Array[] = [];
			let size = 0;
			if (reader) {
				for (;;) {
					const part = await reader.read();
					if (part.done) break;
					size += part.value.byteLength;
					if (size > 1_000_000) { await reader.cancel(); throw new Error("sitemap too large"); }
					chunks.push(part.value);
				}
			}
			const bytes = new Uint8Array(size); let offset = 0;
			for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
			const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error("invalid sitemap XML");
			const doc = parser.parse(xml);
			const roots = Object.keys(doc).filter((key) => !key.startsWith("?"));
			if (roots.length !== 1 || !["urlset", "sitemapindex"].includes(roots[0])) throw new Error("invalid sitemap root");
			const root = roots[0];
			const node = doc[root];
			if (node !== "" && (typeof node !== "object" || node === null || Array.isArray(node))) throw new Error("invalid sitemap body");
			const tag = root === "urlset" ? "url" : "sitemap";
			if (node !== "" && Object.keys(node).some((key) => key !== tag && !key.includes(":"))) throw new Error("unexpected sitemap element");
			const entries = node === "" ? [] : node[tag] === undefined ? [] : Array.isArray(node[tag]) ? node[tag] : [node[tag]];
			for (const entry of entries) {
				if (!entry || typeof entry !== "object" || typeof entry.loc !== "string" || !entry.loc.trim()) throw new Error("invalid sitemap entry");
				const loc = safeUrl(entry.loc.trim(), url);
				if (root === "sitemapindex") { pending.push(loc); if (pending.length + seen.size > 5) throw new Error("sitemap limit"); }
				else { urls.push(loc); if (urls.length > MAX_SITEMAP_URLS) throw new Error("URL limit"); }
			}
		}
		return urls;
	} finally { clearTimeout(timeout); }
}

function titleFromUrl(url: string): string {
	try {
		const path = new URL(url).pathname;
		const last = path.split("/").filter(Boolean).pop() || "";
		return last.replace(/[-_]/g, " ").replace(/\.\w+$/, "");
	} catch {
		return "";
	}
}
