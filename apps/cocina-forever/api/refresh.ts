/**
 * GET /api/refresh — run by the Vercel cron every 15 minutes.
 *
 * Polls /houses (small) and downloads a whole house only when Blizzard published a new
 * snapshot, so visitors are served from the cache and never trigger the big download.
 * Vercel sends `Authorization: Bearer $CRON_SECRET`; when the secret is set, other callers
 * are refused.
 *
 * With Blizzard credentials it also feeds our own sales estimate (server/sales.ts): the same
 * houses' auctions, at most once per new Blizzard snapshot and hour. Without them it is skipped.
 */
import { RULESET_IDS } from '../server/blizzard.js';
import { recordSales, type HouseTarget } from '../server/sales.js';
import { foreverEconomyStore, refreshForeverEconomy } from '../server/forevereconomy.js';
import { STATIC_DATA } from '../src/data/static-data.js';
import { findSet, getHouseSnapshot, getHouses, getRecipes, relevantIds, type DataQuery } from '../server/umbral.js';

/** Houses kept warm: the default (EU, PvP, Alliance) and its Blackwater house. */
const WARM: DataQuery[] = [
  { region: 'eu', ruleset: 'pvp', faction: 'alliance' },
  { region: 'eu', ruleset: 'pvp', faction: 'neutral' },
];

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response('Unauthorized', { status: 401 });
  }
  const results: Record<string, unknown>[] = [];
  const targets: HouseTarget[] = [];
  try {
    const recipes = await getRecipes();
    const houses = await getHouses('eu', fetch, true);
    for (const q of WARM) {
      const set = findSet(houses, q.ruleset);
      if (!set) {
        results.push({ ...q, error: 'ruleset not found' });
        continue;
      }
      const { snapshot, downloaded } = await getHouseSnapshot(q.region, set, q.faction, recipes);
      results.push({ ...q, set: set.set, house: snapshot.house, updated: snapshot.updated, downloaded });
      const ruleset = RULESET_IDS[q.ruleset];
      if (ruleset) targets.push({ house: snapshot.house, ruleset });
    }
    results.push({ sales: await recordSales(targets, relevantIds(recipes)) });
    // Provisional sold/day (Forever Economy): last, and never allowed to fail the Blizzard refresh.
    try {
      const foreverEconomy = await refreshForeverEconomy({
        recipes,
        staticData: STATIC_DATA,
        stores: { alliance: foreverEconomyStore('alliance') },
        now: () => Math.floor(Date.now() / 1000),
      });
      results.push({ foreverEconomy });
    } catch (err) {
      results.push({ foreverEconomy: { error: err instanceof Error ? err.message : String(err) } });
    }
    return Response.json({ ok: true, results }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('refresh', err instanceof Error ? err.message : err);
    return Response.json({ ok: false, results }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
