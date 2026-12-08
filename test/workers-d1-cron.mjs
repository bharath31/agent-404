import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { D1Storage } from '../src/storage/d1-sites.ts';
import { D1Cron } from '../src/storage/d1-cron.ts';
import { runD1Cron } from '../src/lib/http/d1-cron.ts';

export async function testD1Cron({ config, state }) {
 const platform = await getPlatformProxy({ configPath: 'wrangler.jsonc', envFiles: [], remoteBindings: false, persist: { path: join(state, 'v3') } });
 const originalFetch = globalThis.fetch;
 try {
  const db = platform.env[config.d1_databases[0].binding];
  const storage = new D1Storage(db), cron = new D1Cron(db, storage);
  await db.prepare('DELETE FROM sites').run();
  const site = await storage.createSite('cron.example', 'cron-owner');
  await storage.markVerified(site.id);
  await storage.upsertPage(site.id, { url: 'https://cron.example/old', title: '', description: '', headings: '[]' });
  await db.prepare('UPDATE pages SET last_seen = 1 WHERE site_id = ?').bind(site.id).run();
  globalThis.fetch = async () => new Response('failure', { status: 500 });
  let result = await runD1Cron(storage);
  assert.equal(result.processed, 0);
  assert.equal((await db.prepare('SELECT last_cron_at FROM sites WHERE id = ?').bind(site.id).first()).last_cron_at, null);
  assert.equal((await storage.getPages(site.id)).length, 1);
  assert.equal((await runD1Cron(storage)).attempted, 0, 'failure cools down');
  await db.prepare('UPDATE sites SET cron_attempt_at = NULL WHERE id = ?').bind(site.id).run();
  globalThis.fetch = async () => new Response('<urlset/>', { status: 200 });
  result = await runD1Cron(storage);
  assert.equal(result.processed, 1);
  assert.equal(result.results[0].crawled, 0);
  assert.equal(result.results[0].pruned, 1);
  assert.equal((await storage.getPages(site.id)).length, 0);
  assert.equal((await runD1Cron(storage)).attempted, 0);

  // Ownership generation changes during fetch: neither prune nor checkpoint.
  await db.prepare('UPDATE sites SET last_cron_at = NULL, cron_attempt_at = NULL WHERE id = ?').bind(site.id).run();
  await storage.upsertPage(site.id, { url: 'https://cron.example/race', title: '', description: '', headings: '[]' });
  await db.prepare('UPDATE pages SET last_seen = 1 WHERE site_id = ?').bind(site.id).run();
  globalThis.fetch = async (url) => {
   if (!String(url).includes('agent404-probe-')) await db.prepare("UPDATE sites SET owner_sub = 'new-owner', verification_token = 'new-generation' WHERE id = ?").bind(site.id).run();
   return new Response('<urlset/>');
  };
  assert.equal((await runD1Cron(storage)).processed, 0);
  assert.equal((await db.prepare('SELECT last_cron_at FROM sites WHERE id = ?').bind(site.id).first()).last_cron_at, null);
  assert.equal((await storage.getPages(site.id)).length, 1);

  await db.prepare('DELETE FROM sites').run();
  for (let i = 0; i < 17; i++) {
   const s = await storage.createSite(`backlog-${i}.example`, 'owner');
   await storage.markVerified(s.id);
  }
  await storage.createSite('unverified-cron.example', 'owner');
  globalThis.fetch = async () => new Response('<urlset/>');
  const first = await runD1Cron(storage), second = await runD1Cron(storage);
  assert.equal(first.processed, 15);
  assert.equal(second.processed, 2);
  assert.equal((await runD1Cron(storage)).processed, 0);
  await db.prepare('UPDATE sites SET last_cron_at = NULL, cron_attempt_at = NULL WHERE verified_at IS NOT NULL').run();
  const [a, b] = await Promise.all([cron.claim(), cron.claim()]);
  assert(a && b && a.site.id !== b.site.id, 'overlapping claims are distinct');
  assert.equal((await cron.complete(a.site, a.token)).completed, true);
  assert.equal((await cron.complete(a.site, a.token)).completed, false);
  await db.prepare('UPDATE sites SET cron_claim_until = 1 WHERE id = ?').bind(b.site.id).run();
  assert.equal((await cron.complete(b.site, b.token)).completed, false, 'expired lease cannot checkpoint');
  assert.equal((await db.prepare('SELECT last_cron_at FROM sites WHERE id = ?').bind(b.site.id).first()).last_cron_at, null);
  await cron.release(b.site.id, b.token);

  // The prune statement is bounded even if many stale rows exist.
  await db.prepare('DELETE FROM sites WHERE id != ?').bind(a.site.id).run();
  await db.prepare('UPDATE sites SET last_cron_at = NULL, cron_attempt_at = NULL WHERE id = ?').bind(a.site.id).run();
  await db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 1001)
   INSERT INTO pages (site_id, url, last_seen) SELECT ?, 'https://bulk.example/' || n, 1 FROM seq`).bind(a.site.id).run();
  const bulk = await runD1Cron(storage);
  assert.equal(bulk.results[0].pruned, 1000);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM pages WHERE site_id = ?').bind(a.site.id).first()).n, 1);

  // Real D1 overlapping claims, expiry/reclaim and owner-generation races.
  await db.prepare('DELETE FROM sites').run();
  const p1 = await storage.createSite('probe-one.example', 'owner');
  const p2 = await storage.createSite('probe-two.example', 'owner');
  await storage.markVerified(p1.id); await storage.markVerified(p2.id);
  await storage.createSite('probe-unverified.example', 'owner');
  const [x, y] = await Promise.all([cron.claimProbe(), cron.claimProbe()]);
  assert(x && y && x.site.id !== y.site.id);
  assert.equal(await cron.claimProbe(), null, 'unverified site is never claimed');
  const probe = { siteId: x.site.id, probePath: '/test', status: 404, verdict: 'unrecovered_404', hasLinkHeaders: false, hasJsonLd: false, linkHeader: null, summary: 'test', source: 'cron' };
  await db.prepare('UPDATE sites SET probe_claim_until = 1, probe_attempt_at = NULL WHERE id = ?').bind(x.site.id).run();
  const reclaimed = await cron.claimProbe();
  assert.equal(reclaimed.site.id, x.site.id);
  assert.equal(await cron.completeProbe(x.site, x.token, probe), false, 'expired lease cannot write');
  await cron.releaseProbe(x.site.id, x.token);
  assert.equal(await cron.completeProbe(reclaimed.site, reclaimed.token, probe), true, 'old release cannot clear new lease');
  assert.equal(await cron.completeProbe(reclaimed.site, reclaimed.token, probe), false, 'lease is consumed exactly once');
  await cron.releaseProbe(reclaimed.site.id, reclaimed.token);
  await storage.rotateReclaimToken(y.site.id);
  await storage.reclaimSite(y.site.id, 'replacement');
  assert.equal(await cron.completeProbe(y.site, y.token, { ...probe, siteId: y.site.id }), false, 'reclaim invalidates write');
  await cron.releaseProbe(y.site.id, y.token);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM install_probes').first()).n, 1);

  await db.prepare('DELETE FROM sites').run();
  const live = await storage.createSite('scheduled-probe.example', 'owner');
  await storage.markVerified(live.id);
  await storage.createSite('scheduled-unverified.example', 'owner');
  globalThis.fetch = async (url) => String(url).includes('agent404-probe-')
   ? new Response('missing', { status: 404 }) : new Response('<urlset/>');
  const scheduled = await runD1Cron(storage);
  assert.equal(scheduled.probesRan, 1);
  assert.equal(scheduled.processed, 1, 'probe does not starve crawl');
  assert.equal((await storage.getLatestInstallProbe(live.id)).source, 'cron');
  assert.equal((await runD1Cron(storage)).probesRan, 0, 'recent probe is not repeated');

  await db.prepare('DELETE FROM sites').run();
  const race = await storage.createSite('probe-race.example', 'owner');
  await storage.markVerified(race.id);
  globalThis.fetch = async (url) => {
   if (String(url).includes('agent404-probe-')) {
    await storage.rotateReclaimToken(race.id);
    await storage.reclaimSite(race.id, 'new-owner');
    return new Response('missing', { status: 404 });
   }
   return new Response('<urlset/>');
  };
  assert.equal((await runD1Cron(storage)).probesRan, 0);
  assert.equal(await storage.getLatestInstallProbe(race.id), null, 'in-flight fetch cannot write after reclaim');
 } finally { globalThis.fetch = originalFetch; await platform.dispose(); }
 console.log('Local D1 cron failed/empty/race/backlog/overlap contracts passed');
}
