import { crawlSitemapResult } from "../../engine/sitemap";
import { invalidateSuggestCache } from "../../engine/suggest-cache";
import { D1Cron } from "../../storage/d1-cron";
import { D1Storage } from "../../storage/d1-sites";
import { D1SuggestionRetention } from "../../storage/d1-suggestion-retention";

/** No vectors or synthetic metrics. The wall-clock budget is checked before
 * each crawl; one crawl can overrun it by its bounded network/DB work. */
export async function runD1Cron(storage: D1Storage) {
 const started = Date.now();
 const cron = new D1Cron(storage.db, storage);
 const results: Array<{ domain: string; crawled: number; pruned: number }> = [];
 let attempted = 0;
 let stoppedForBudget = false;
 let logsPruned: number | null = null;
 try { logsPruned = await new D1SuggestionRetention(storage.db).rollupAndPrune(31, 1000); }
 catch (error) { console.error("D1 suggestion retention failed", error); }
 while (attempted < 15) {
  if (Date.now() - started >= 18000) { stoppedForBudget = true; break; }
  const claim = await cron.claim();
  if (!claim) break;
  attempted++;
  try {
   const crawl = await crawlSitemapResult(claim.site.domain, claim.site.id, storage, claim.site);
   if (crawl.status !== "success") continue;
   const completed = await cron.complete(claim.site, claim.token);
   if (!completed.completed) continue;
   invalidateSuggestCache(claim.site.id);
   results.push({ domain: claim.site.domain, crawled: crawl.count, pruned: completed.pruned });
  } finally { await cron.release(claim.site.id, claim.token); }
 }
 return { ok: true, attempted, processed: results.length, stoppedForBudget, results, logsPruned };
}
