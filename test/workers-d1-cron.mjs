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
  globalThis.fetch = async () => {
   await db.prepare("UPDATE sites SET owner_sub = 'new-owner', verification_token = 'new-generation' WHERE id = ?").bind(site.id).run();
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
 } finally { globalThis.fetch = originalFetch; await platform.dispose(); }
 console.log('Local D1 cron failed/empty/race/backlog/overlap contracts passed');
}
