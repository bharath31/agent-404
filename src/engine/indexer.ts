import type { PageRecord, SiteRecord } from "../types";
import type { StorageAdapter } from "../storage/interface";
import { generatePageEmbedding } from "./embeddings";
import { invalidateSuggestCache } from "./suggest-cache";

export async function registerPage(
	storage: StorageAdapter,
	siteId: string,
	page: Pick<PageRecord, "url" | "title" | "description" | "headings"> & {
		contentHash?: string | null;
	},
	snapshot?: SiteRecord,
): Promise<{ skipped: boolean }> {
	if (page.contentHash) {
		const existing = await storage.getPageContentHash(siteId, page.url, snapshot);
		if (existing && existing === page.contentHash) {
			await storage.touchPage(siteId, page.url, snapshot);
			return { skipped: true };
		}
	}

	// D1 is lexical-only: skip embedding generation entirely so /api/register
	// never calls the embedding API on the Worker even if credentials exist.
	const embedding = storage.supportsVectorSearch ? await generatePageEmbedding(page) : null;
	await storage.upsertPage(siteId, page, embedding, snapshot);
	invalidateSuggestCache(siteId);
	return { skipped: false };
}

export async function pruneStalePages(
	storage: StorageAdapter,
	siteId: string,
	days: number,
): Promise<number> {
	const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
	return storage.deleteStalePagesOlderThan(siteId, cutoff);
}
