// Exercise delayed authenticated work against real local D1 after a reclaim wins.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { D1Storage } from '../src/storage/d1-sites.ts';
import { registerPage } from '../src/engine/indexer.ts';

export async function testD1Generation({ config, state }) {
 const platform = await getPlatformProxy({ configPath: 'wrangler.jsonc', envFiles: [], remoteBindings: false, persist: { path: join(state, 'v3') } });
 try {
  const db = platform.env[config.d1_databases[0].binding];
  const storage = new D1Storage(db);
  const created = await storage.createSite('generation.invalid', 'old-owner');
  await storage.markVerified(created.id);
  await storage.rotateReclaimToken(created.id);
  const snapshot = await storage.getSite(created.id);
  const url = `https://${snapshot.domain}/same`;
  const page = { url, title: 'old', description: '', headings: '[]', contentHash: 'same-hash' };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  // These operations capture the old authorization before yielding to reclaim.
  const delayed = Promise.all([
   gate.then(() => registerPage(storage, snapshot.id, page, snapshot)),
   gate.then(() => storage.recordSuggestionServed(snapshot.id, '/old', [url], undefined, undefined, snapshot)),
   gate.then(() => storage.recordRecoveryEvent(snapshot.id, '/old', [url], 'crawler', undefined, undefined, snapshot)),
   gate.then(() => storage.markRecoveryEventRecovered(snapshot.id, url, 60000, undefined, snapshot)),
   gate.then(() => storage.recordFunnelEvent('install_verified', snapshot.domain, {}, snapshot)),
  ]);
  const claimed = await storage.reclaimSiteIfCurrent(snapshot, 'new-owner');
  assert.ok(claimed);
  await storage.upsertPage(claimed.id, { ...page, title: 'new' });
  await storage.recordRecoveryEvent(claimed.id, '/new', [url], 'crawler');
  release();
  await delayed;
  const pages = await storage.getPages(claimed.id);
  assert.equal(pages.length, 1); assert.equal(pages[0].title, 'new');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM suggestion_logs WHERE site_id = ?').bind(claimed.id).first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM funnel_events WHERE domain = ?").bind(snapshot.domain).first()).n, 0);
  const events = (await db.prepare('SELECT dead_url, recovered FROM recovery_events WHERE site_id = ?').bind(claimed.id).all()).results;
  assert.deepEqual(events.map(e => [e.dead_url, e.recovered]), [['/new', 0]]);
  // The unchanged-hash touch fast path must not update the new owner's page either.
  await db.prepare('UPDATE pages SET last_seen = 1 WHERE site_id = ?').bind(claimed.id).run();
  await storage.touchPage(claimed.id, url, snapshot);
  assert.equal((await db.prepare('SELECT last_seen FROM pages WHERE site_id = ?').bind(claimed.id).first()).last_seen, 1);
  assert.equal(await storage.getPageContentHash(claimed.id, url, snapshot), null);
  // Both the hinted and fallback page reads must use the old authorization
  // snapshot in the SQL statement, not merely check it before reclaim.
  assert.deepEqual(await storage.getPages(claimed.id, { snapshot, pathHint: 'same' }), []);
  assert.deepEqual(await storage.getPages(claimed.id, { snapshot }), []);
  assert.equal((await storage.getPages(claimed.id, { snapshot: claimed }))[0].title, 'new');
 } finally { await platform.dispose(); }
 console.log('Local D1 stale generation write contracts passed');
}
