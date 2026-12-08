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
import { recordHistory, umbralReading, type Reading } from '../server/history.js';
import { RULESET_IDS } from '../server/blizzard.js';
import { recordSales, type HouseTarget } from '../server/sales.js';
import { findSet, getHouseSnapshot, getHouses, getRecipes, relevantIds, type DataQuery } from '../server/umbral.js';

/** Houses kept warm: the default (EU, PvP, Alliance) and its Blackwater house. */
const WARM: DataQuery[] = [
  { region: 'eu', ruleset: 'pvp', faction: 'alliance' },
  { region: 'eu', ruleset: 'pvp', faction: 'neutral' },
];

/** `updated` last appended to the history per house in this instance (saves blob reads). */
const recorded = new Map<number, number>();

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response('Unauthorized', { status: 401 });
  }
  const results: Record<string, unknown>[] = [];
  const readings: Reading[] = [];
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
      // Also covers a dump a visitor's request downloaded first; duplicates are skipped.
      if (recorded.get(snapshot.house) !== snapshot.updated) {
        readings.push(umbralReading(q.region, snapshot, Math.floor(Date.now() / 1000)));
      }
    }
    if (readings.length) {
      const added = await recordHistory(readings);
      if (added !== null) for (const r of readings) if (r.source === 'umbral') recorded.set(r.house, r.updated);
      results.push({ history: added ?? 'error' });
    }
    results.push({ sales: await recordSales(targets, relevantIds(recipes)) });
    return Response.json({ ok: true, results }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('refresh', err instanceof Error ? err.message : err);
    return Response.json({ ok: false, results }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
