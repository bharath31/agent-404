import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { D1Storage } from '../src/storage/d1-sites.ts';
import { D1SuggestionRetention } from '../src/storage/d1-suggestion-retention.ts';

export async function testD1Retention({ config, state }) {
 const platform = await getPlatformProxy({ configPath: 'wrangler.jsonc', envFiles: [], remoteBindings: false, persist: { path: join(state, 'v3') } });
 try {
  const db = platform.env[config.d1_databases[0].binding];
  const storage = new D1Storage(db), retention = new D1SuggestionRetention(db);
  const a = await storage.createSite('retention-a.invalid', 'retention-owner');
  const b = await storage.createSite('retention-b.invalid', 'retention-owner');
  const midnight = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z'), day = 86400000;
  const insert = (site, time) => db.prepare("INSERT INTO suggestion_logs (site_id, dead_url, suggested_urls, created_at) VALUES (?, '/old', '[]', ?)").bind(site, time).run();
  for (const time of [midnight - 100 * day, midnight - 100 * day + 1, midnight - 50 * day, midnight - 31 * day - 1, midnight - 31 * day, midnight - 2 * day, midnight]) await insert(a.id, time);
  await insert(b.id, midnight - 90 * day);
  assert.equal((await storage.getStats(a.id)).suggestionsServed, 7);
  const before = (await storage.listSiteSummaries('retention-owner')).find(s => s.id === a.id);
  assert.equal(before.suggestions30d, 2);
  const oldOnlyBefore = (await storage.listSiteSummaries('retention-owner')).find(s => s.id === b.id);
  await assert.rejects(() => retention.rollupAndPrune(30, 1), RangeError);
  await assert.rejects(() => retention.rollupAndPrune(31, 1001), RangeError);
  const counts = await Promise.all([retention.rollupAndPrune(31, 2), retention.rollupAndPrune(31, 2), retention.rollupAndPrune(31, 2)]);
  assert.equal(counts.reduce((x, y) => x + y, 0), 5);
  assert.equal(await retention.rollupAndPrune(31, 100), 0);
  assert.equal((await storage.getStats(a.id)).suggestionsServed, 7);
  assert.equal((await storage.getStats(b.id)).suggestionsServed, 1);
  const after = (await storage.listSiteSummaries('retention-owner')).find(s => s.id === a.id);
  assert.equal(after.suggestions30d, before.suggestions30d);
  assert.equal(after.lastActivityAt, before.lastActivityAt);
  assert.equal((await storage.listSiteSummaries('retention-owner')).find(s => s.id === b.id).lastActivityAt, oldOnlyBefore.lastActivityAt);
  const rollups = (await db.prepare('SELECT day, count FROM suggestion_daily_rollups WHERE site_id = ? ORDER BY day').bind(a.id).all()).results;
  assert.deepEqual(rollups.map(r => r.count), [2, 1, 1]);
  assert.equal(rollups[0].day, new Date(midnight - 100 * day).toISOString().slice(0, 10));
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM suggestion_logs WHERE site_id = ?').bind(a.id).first()).n, 3);
  // A late old observation increments an existing bucket, rather than replacing it.
  await insert(a.id, midnight - 100 * day + 2);
  assert.equal(await retention.rollupAndPrune(31, 10), 1);
  assert.equal((await storage.getStats(a.id)).suggestionsServed, 8);
  assert.equal((await db.prepare('SELECT count FROM suggestion_daily_rollups WHERE site_id = ? AND day = ?').bind(a.id, rollups[0].day).first()).count, 3);
  await db.prepare('DELETE FROM sites WHERE id = ?').bind(a.id).run();
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM suggestion_daily_rollups WHERE site_id = ?').bind(a.id).first()).n, 0);
 } finally { await platform.dispose(); }
 console.log('Local D1 bounded atomic suggestion retention contracts passed');
}
