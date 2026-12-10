/**
 * Private sales estimate storage, run from /api/refresh (see src/core/sales.ts for the method).
 *
 * Blob documents (all private):
 *  - sales/v3/state/{house}.json  last snapshot's cooking auctions (id, item, qty, unit, time left)
 *  - sales/v3/days/YYYY-MM-DD.json base cells plus strict and candidate variant unit series,
 *    each with its own UTC-hour coverage seconds
 *  - sales/v3/summary.json         derived rates per house (7 d, 24 h, hour/day-of-week profiles)
 * (v1/v2 documents overcounted relists and are no longer read.)
 * Only the derived per-day rates reach the page (`/api/data`), never snapshots or history.
 *
 * At most one download per house per hour, and only when Blizzard's Last-Modified changed.
 * Without Blizzard credentials nothing runs and nothing is read.
 */
import {
  addInterval,
  diffListings,
  diffVerdict,
  emptyStats,
  type DiffStats,
  emptySalesDay,
  estimateHouse,
  publicEstimate,
  type SalesVariants,
  type HouseEstimate,
  type Listing,
  type OwnSales,
  type SalesDay,
  type TimeLeft,
} from '../src/core/sales.js';
import { buildDepthSnapshot, type MarketDepth } from '../src/core/depth.js';
import { blizzardEnv, fetchHouseAuctions, type BlizzardEnv, type Fetcher, type HouseAuctions, type Modified } from './blizzard.js';
import { cacheGet, cacheSet } from './cache.js';
import { blizzardReading, dayOf, recordHistory } from './history.js';
import { blobDoc, StoreConflict, updateDoc, type DocStore } from './store.js';

/**
 * Whether /api/data sends the private estimate to the page. It stays off until the snapshot-diff
 * method is calibrated against the owner's real sales. Collection and private summaries keep running.
 */
export const SALES_ESTIMATE_PUBLIC = false;

/** Never download a house more often than this. */
export const MIN_DOWNLOAD_SECONDS = 3600;
/** A summary older than this is not shown (the cron stopped). */
export const SUMMARY_MAX_AGE = 6 * 3600;
const DAYS_KEPT = 8;
const SUMMARY_KEY = 'sales:v3:summary';
/** Summaries are rebuilt about hourly; a cached one older than this is re-read. */
const SUMMARY_FRESH_SECONDS = 65 * 60;

const LEFT: TimeLeft[] = ['SHORT', 'MEDIUM', 'LONG', 'VERY_LONG'];
/** [auction id, item id, quantity, unit price, time left index] */
type PackedListing = [number, number, number, number, number];

export interface HouseState {
  version: 1;
  house: number;
  /** Snapshot time of `listings` (unix seconds), 0 = none yet. */
  snapshot: number;
  modified: Modified;
  downloadedAt: number;
  listings: PackedListing[];
}

export interface SalesSummary {
  version: 1;
  at: number;
  houses: Record<string, HouseEstimate>;
}

export const emptyHouseState = (house: number): HouseState => ({
  version: 1,
  house,
  snapshot: 0,
  modified: { auctions: null, commodities: null },
  downloadedAt: 0,
  listings: [],
});
export const emptySummary = (): SalesSummary => ({ version: 1, at: 0, houses: {} });

export const pack = (l: Listing): PackedListing => [l.id, l.item, l.qty, l.unit, LEFT.indexOf(l.left)];
export const unpack = ([id, item, qty, unit, left]: PackedListing): Listing => ({ id, item, qty, unit, left: LEFT[left] ?? 'SHORT' });

export interface SalesStores {
  state: (house: number) => DocStore<HouseState>;
  day: (day: string) => DocStore<SalesDay>;
  summary: () => DocStore<SalesSummary>;
}

export const blobSalesStores: SalesStores = {
  state: (house) => blobDoc(`sales/v3/state/${house}.json`, () => emptyHouseState(house)),
  day: (day) => blobDoc(`sales/v3/days/${day}.json`, () => emptySalesDay(day)),
  summary: () => blobDoc('sales/v3/summary.json', emptySummary),
};

export interface SalesDeps {
  env: BlizzardEnv | null;
  stores: SalesStores;
  fetcher: Fetcher;
  now: () => number;
  fetchHouse: typeof fetchHouseAuctions;
  /** Share the summary through the server cache (off in tests). */
  cache: boolean;
}

export function salesDeps(overrides: Partial<SalesDeps> = {}): SalesDeps {
  return {
    env: blizzardEnv(),
    stores: blobSalesStores,
    fetcher: fetch,
    now: () => Math.floor(Date.now() / 1000),
    fetchHouse: fetchHouseAuctions,
    cache: true,
    ...overrides,
  };
}

export interface HouseTarget {
  house: number;
  ruleset: number;
}

export type HouseOutcome =
  | { house: number; status: 'recent' | 'unchanged' | 'same' | 'raced' }
  | {
      house: number;
      status: 'baseline' | 'counted';
      snapshot: number;
      kept: number;
      total: number;
      bytes: number;
      /** Seconds since the previous snapshot and unit totals of the diff (counted only). */
      seconds?: number;
      stats?: DiffStats;
    }
  | { house: number; status: 'error'; error: string };

/** One house: download if due, diff against the stored snapshot, store the sales. */
export async function updateHouse(target: HouseTarget, ids: Set<number>, deps: SalesDeps): Promise<HouseOutcome> {
  const { house } = target;
  const env = deps.env;
  if (!env) return { house, status: 'unchanged' };
  const store = deps.stores.state(house);
  const { state, etag } = await store.read();
  const now = deps.now();
  if (now - state.downloadedAt < MIN_DOWNLOAD_SECONDS) return { house, status: 'recent' };
  const got: HouseAuctions | null = await deps.fetchHouse(env, target.ruleset, house, ids, state.modified, deps.fetcher);
  if (!got) return { house, status: 'unchanged' };
  const verdict = diffVerdict(state.snapshot, got.snapshot);
  if (verdict === 'same') return { house, status: 'same' };
  const next: HouseState = {
    version: 1,
    house,
    snapshot: got.snapshot,
    modified: got.modified,
    downloadedAt: now,
    listings: got.listings.map(pack),
  };
  try {
    await store.write(next, etag);
  } catch (err) {
    // Another run stored this house first; it also counted the sales.
    if (err instanceof StoreConflict) return { house, status: 'raced' };
    throw err;
  }
  await recordHistory([blizzardReading(house, got.listings, got.snapshot, now)]);
  const info = { snapshot: got.snapshot, kept: got.listings.length, total: got.total, bytes: got.bytes };
  if (verdict !== 'ok') return { house, status: 'baseline', ...info };
  const stats = emptyStats();
  const strict = new Map<number, number>();
  const variants: SalesVariants = {
    cheaperFirst: new Map(),
    cheaperFirstStrict: new Map(),
    shrinkOnly: new Map(),
  };
  const cells = diffListings(state.listings.map(unpack), got.listings, stats, strict, variants);
  const seconds = got.snapshot - state.snapshot;
  const day = dayOf(got.snapshot);
  await updateDoc(deps.stores.day(day), (doc) => addInterval(doc, house, got.snapshot, seconds, cells, strict, variants), 5, 150);
  return { house, status: 'counted', ...info, seconds, stats };
}

function lastDays(now: number, n: number): string[] {
  return Array.from({ length: n }, (_, i) => dayOf(now - i * 86400));
}

/** Rebuilds the summary of the given houses from the last days. */
export async function rebuildSummary(houses: number[], deps: SalesDeps): Promise<SalesSummary> {
  const now = deps.now();
  const days = await Promise.all(lastDays(now, DAYS_KEPT).map(async (d) => (await deps.stores.day(d).read()).state));
  const summary: SalesSummary = { version: 1, at: now, houses: {} };
  for (const house of houses) summary.houses[house] = estimateHouse(days, house, now);
  await updateDoc(deps.stores.summary(), (doc) => Object.assign(doc, summary), 4, 150);
  if (deps.cache) await cacheSet(SUMMARY_KEY, summary, 15 * 60);
  return summary;
}

/**
 * Cron entry point. No-op without credentials; never throws (a failure only shows in the
 * returned outcomes and the log), so the Umbral refresh is never affected.
 */
export async function recordSales(targets: HouseTarget[], ids: Set<number>, deps: SalesDeps = salesDeps()) {
  if (!deps.env) return { skipped: 'no credentials' as const };
  const outcomes: HouseOutcome[] = [];
  for (const t of targets) {
    try {
      outcomes.push(await updateHouse(t, ids, deps));
    } catch (err) {
      const error = err instanceof Error ? err.message : 'error';
      console.error('sales', t.house, error);
      outcomes.push({ house: t.house, status: 'error', error });
    }
  }
  let summary: { at: number } | { error: string } | null = null;
  if (outcomes.some((o) => o.status === 'counted')) {
    try {
      const s = await rebuildSummary(
        targets.map((t) => t.house),
        deps
      );
      summary = { at: s.at };
    } catch (err) {
      console.error('sales summary', err instanceof Error ? err.message : err);
      summary = { error: 'summary failed' };
    }
  }
  return { houses: outcomes, summary };
}

/**
 * Units listed per price for one house, from the last stored snapshot (the same listings the
 * sales estimate keeps). Only aggregated ladders reach the page, never auction ids or times.
 * Null without credentials, data or on any error.
 */
export async function depthFor(
  house: number,
  deps: Pick<SalesDeps, 'env' | 'stores' | 'now' | 'cache'> = salesDeps(),
  reagentIds: ReadonlySet<number> = new Set()
): Promise<MarketDepth | null> {
  if (!deps.env) return null;
  const key = `sales:v4:depth:${house}:${[...reagentIds].sort((a, b) => a - b).join(',')}`;
  try {
    let depth = deps.cache ? await cacheGet<MarketDepth>(key) : null;
    if (!depth) {
      const { state } = await deps.stores.state(house).read();
      if (!state.snapshot) return null;
      depth = buildDepthSnapshot(state.listings.map(unpack), state.snapshot, undefined, undefined, reagentIds);
      if (deps.cache) await cacheSet(key, depth, 10 * 60);
    }
    if (deps.now() - depth.at > SUMMARY_MAX_AGE) return null;
    return depth;
  } catch (err) {
    console.error('depth read', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Current minimum and total listed units from the same complete snapshot as the depth ladder. */
export async function snapshotPricesFor(
  house: number,
  deps: Pick<SalesDeps, 'env' | 'stores' | 'now'> = salesDeps(),
  reagentIds: ReadonlySet<number> = new Set()
): Promise<{ at: number; items: Record<string, { minp: number; qty: number }>; depth: MarketDepth } | null> {
  if (!deps.env) return null;
  try {
    const { state } = await deps.stores.state(house).read();
    if (!state.snapshot || deps.now() - state.snapshot > SUMMARY_MAX_AGE) return null;
    const listings = state.listings.map(unpack);
    const items: Record<string, { minp: number; qty: number }> = {};
    for (const listing of listings) {
      if (!(listing.unit > 0) || !(listing.qty > 0)) continue;
      const key = String(listing.item);
      const price = items[key];
      if (!price) items[key] = { minp: listing.unit, qty: listing.qty };
      else {
        price.minp = Math.min(price.minp, listing.unit);
        price.qty += listing.qty;
      }
    }
    return { at: state.snapshot, items, depth: buildDepthSnapshot(listings, state.snapshot, undefined, undefined, reagentIds) };
  } catch (err) {
    console.error('snapshot prices read', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Derived per-day rates for one house, or null (no credentials, no data, stale, any error). */
export async function ownSalesFor(
  house: number,
  deps: Pick<SalesDeps, 'env' | 'stores' | 'now' | 'cache'> = salesDeps()
): Promise<OwnSales | null> {
  if (!deps.env) return null;
  try {
    let summary = deps.cache ? await cacheGet<SalesSummary>(SUMMARY_KEY) : null;
    // A cached copy older than one snapshot may predate the latest rebuild: read the blob.
    if (!summary || deps.now() - summary.at > SUMMARY_FRESH_SECONDS) {
      summary = (await deps.stores.summary().read()).state;
      if (deps.cache) await cacheSet(SUMMARY_KEY, summary, 15 * 60);
    }
    const est = summary.houses[house];
    if (!est || deps.now() - summary.at > SUMMARY_MAX_AGE) return null;
    return publicEstimate(est, summary.at);
  } catch (err) {
    console.error('sales read', err instanceof Error ? err.message : err);
    return null;
  }
}
