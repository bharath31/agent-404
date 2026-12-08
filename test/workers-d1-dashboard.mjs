// Real local D1 dashboard and recovery contracts.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { D1Storage } from '../src/storage/d1-sites.ts';

export async function testD1Dashboard({ config, state }) {
 const platform = await getPlatformProxy({ configPath: 'wrangler.jsonc', envFiles: [], remoteBindings: false, persist: { path: join(state, 'v3') } });
 try {
  const db = platform.env[config.d1_databases[0].binding], storage = new D1Storage(db);
  const a = await storage.createSite('dashboard-a.invalid', 'dashboard-owner-a');
  const b = await storage.createSite('dashboard-b.invalid', 'dashboard-owner-b');
  const probe = { id: 'manual', siteId: a.id, probedAt: new Date().toISOString(), probePath: '/probe', status: 404, verdict: 'unrecovered_404', hasLinkHeaders: false, hasJsonLd: false, linkHeader: null, summary: '', source: 'manual' };
  assert.equal(await storage.saveInstallProbeForGeneration(probe, a), true);
  await db.prepare("UPDATE sites SET owner_sub = 'replacement', verification_token = 'replacement-generation' WHERE id = ?").bind(a.id).run();
  assert.equal(await storage.saveInstallProbeForGeneration(probe, a), false, 'stale probe cannot cross ownership change');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM install_probes WHERE site_id = ?').bind(a.id).first()).n, 1);
  await db.prepare('UPDATE sites SET owner_sub = ?, verification_token = ? WHERE id = ?').bind(a.ownerSub, a.verificationToken, a.id).run();
  await storage.upsertPage(a.id, { url: `https://${a.domain}/alpha`, title: 'Alpha', description: '', headings: [] });
  await storage.upsertPage(a.id, { url: `https://${a.domain}/beta`, title: 'Beta', description: '', headings: [] });
  await storage.upsertPage(b.id, { url: `https://${b.domain}/secret`, title: 'Secret', description: '', headings: [] });
  await db.prepare('UPDATE pages SET last_seen = ? WHERE site_id = ?').bind(Date.now(), a.id).run();
  const p1 = await storage.getIndexedPagePage(a.id, { limit: 1 });
  const p2 = await storage.getIndexedPagePage(a.id, { limit: 1, cursor: p1.nextCursor });
  assert.equal(p1.hasMore, true); assert.notEqual(p1.items[0].id, p2.items[0].id); assert.equal(p2.hasMore, false);
  assert.equal((await storage.getIndexedPagePage(a.id, { query: 'ALPHA' })).items.length, 1);
  await storage.recordSuggestionServed(a.id, '/dead', [`https://${a.domain}/alpha`]);
  await storage.recordRecoveryEvent(a.id, '/dead', [`https://${a.domain}/alpha`], 'crawler', 'agent', 'client-a');
  assert.equal(await storage.markRecoveryEventRecovered(b.id, '/alpha', 60000, 'client-a'), null);
  assert.equal(await storage.markRecoveryEventRecovered(a.id, '/alpha', 60000, 'client-b'), null);
  const results = await Promise.all([storage.markRecoveryEventRecovered(a.id, '/alpha?x=1', 60000, 'client-a'), storage.markRecoveryEventRecovered(a.id, '/alpha', 60000, 'client-a')]);
  assert.equal(results.filter(Boolean).length, 1);
  await storage.recordRecoveryEvent(a.id, '/other', [`https://${a.domain}/beta`], 'human');
  await db.prepare('UPDATE recovery_events SET created_at = ? WHERE site_id = ?').bind(Date.now(), a.id).run();
  await db.prepare('UPDATE recovery_events SET recovery_latency_ms = 100 WHERE site_id = ? AND recovered = 1').bind(a.id).run();
  const first = await storage.getActivityPage(a.id, { limit: 1 });
  const second = await storage.getActivityPage(a.id, { limit: 1, cursor: first.nextCursor });
  assert.equal(first.hasMore, true); assert.notEqual(first.items[0].id, second.items[0].id); assert.equal(second.hasMore, false);
  assert.equal((await storage.getActivityPage(a.id, { agent: 'crawler', outcome: 'recovered', query: '/dead' })).items.length, 1);
  assert.equal((await storage.getActivityPage(b.id)).items.length, 0);
  const summaries = await storage.listSiteSummaries('dashboard-owner-a');
  assert.equal(summaries.length, 1); assert.equal(summaries[0].domain, a.domain); assert.equal(summaries[0].pageCount, 2); assert.equal(summaries[0].suggestions30d, 1); assert.equal(summaries[0].recoveryRate30d, .5);
  assert.ok(!JSON.stringify(summaries).includes(a.apiKey));
  assert.equal(await storage.getSiteOverview(a.domain, 'dashboard-owner-b'), null);
  assert.equal(await storage.getSiteInstallation(a.domain, 'dashboard-owner-b'), null);
  assert.equal(await storage.getSiteSettings(a.domain, 'dashboard-owner-b'), null);
  const overview = await storage.getSiteOverview(a.domain, 'dashboard-owner-a');
  assert.equal(overview.metrics.recovered30d, 1); assert.equal(overview.metrics.medianRecoveryLatencyMs30d, 100); assert.equal(overview.metrics.recoveryRate30d, .5);
  assert.equal(overview.recoverySeries.length, 30); assert.equal(overview.recoverySeries.at(-1).date, new Date().toISOString().slice(0, 10)); assert.equal(overview.recoverySeries.at(-1).suggestions, 2);
  assert.equal((await storage.getSiteInstallation(a.domain, 'dashboard-owner-a')).pageCount, 2);
  assert.equal((await storage.getSiteSettings(a.domain, 'dashboard-owner-a')).site.publicKey, a.publicKey);
  assert.equal((await storage.getRecoveryRateStats(a.id)).overall.recoveryRate, .5);
  assert.equal((await storage.getRecoveryRateStats(b.id)).overall.medianLatencyMs, null);
  const empty = await storage.getSiteOverview(b.domain, 'dashboard-owner-b');
  assert.equal(empty.metrics.recoveryRate30d, null); assert.equal(empty.metrics.medianRecoveryLatencyMs30d, null);
  await storage.recordRecoveryEvent(a.id, '/yesterday', ['/beta'], 'crawler');
  await storage.markRecoveryEventRecovered(a.id, '/beta', 60000);
  const yesterday = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z') - 1;
  await db.prepare("UPDATE recovery_events SET created_at = ?, recovery_latency_ms = 200 WHERE site_id = ? AND dead_url = '/yesterday'").bind(yesterday, a.id).run();
  const twoDays = await storage.getSiteOverview(a.domain, 'dashboard-owner-a');
  assert.equal(twoDays.metrics.medianRecoveryLatencyMs30d, 150);
  assert.equal(twoDays.recoverySeries.at(-2).date, new Date(yesterday).toISOString().slice(0, 10));
  assert.equal(twoDays.recoverySeries.at(-2).suggestions, 1);
  assert.equal(twoDays.recoverySeries.at(-2).recovered, 1);
  assert.equal((await storage.getRecoveryRateStats(a.id)).overall.medianLatencyMs, 150);

  // A reclaim after the owner lookup must not feed the replacement owner's
  // metrics or activity into the old owner's multi-query dashboard.
  const race = await storage.createSite('dashboard-race.invalid', 'race-old');
  const replace = async () => {
   await db.prepare("UPDATE sites SET owner_sub = 'race-new', verification_token = 'race-new-generation' WHERE id = ?").bind(race.id).run();
   await storage.upsertPage(race.id, { url: 'https://dashboard-race.invalid/new-secret', title: 'new-secret', description: '', headings: '[]' });
   await storage.recordRecoveryEvent(race.id, '/new-secret', [], 'human');
  };
  class AfterLookup extends D1Storage {
   async getOwnedSiteByDomain(domain, owner) { const site = await super.getOwnedSiteByDomain(domain, owner); await replace(); return site; }
  }
  await assert.rejects(() => new AfterLookup(db).getSiteOverview(race.domain, 'race-old'), /generation changed/);
  assert.deepEqual((await storage.getActivityPage(race.id, {}, race)).items, []);
  assert.deepEqual((await storage.getIndexedPagePage(race.id, {}, race)).items, []);
  await assert.rejects(() => storage.getStats(race.id, race), /generation/);
  // A change between installation's aggregate query and probe query is guarded.
  await db.prepare('UPDATE sites SET owner_sub = ?, verification_token = ? WHERE id = ?').bind(race.ownerSub, race.verificationToken, race.id).run();
  class BeforeProbe extends D1Storage {
   async getLatestInstallProbe(id, snapshot) { await replace(); return super.getLatestInstallProbe(id, snapshot); }
  }
  const installation = await new BeforeProbe(db).getSiteInstallation(race.domain, 'race-old');
  assert.equal(installation.latestProbe, null);
  const current = await storage.getSite(race.id);
  await db.prepare('UPDATE sites SET api_key = ?, previous_api_key = NULL WHERE id = ?').bind('key_rotated', race.id).run();
  await assert.rejects(() => storage.getStats(race.id, current, current.apiKey), /credential changed/);
  assert.deepEqual(await storage.getPages(race.id, { snapshot: current, credential: current.apiKey }), []);
  assert.equal((await storage.getStats(race.id, current, 'key_rotated')).pageCount, 1);

 } finally { await platform.dispose(); }
 console.log('Local D1 dashboard isolation, pagination, metrics and recovery contracts passed');
}
