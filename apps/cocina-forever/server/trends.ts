/**
 * Usual price of each ingredient over the last days, derived from the private price history
 * (server/history.ts): only summary numbers (median, quartiles, extremes) reach the page, never
 * the readings themselves, as Umbral's rules require.
 */
import type { PriceTrends, TrendPoint } from '../src/core/types.js';
import { cacheGet, cacheSet } from './cache.js';
import { blobDayStore, dayOf, type DayStore, type Reading } from './history.js';

/** Days of history summarised. */
export const TREND_DAYS = 14;
const DAY = 86400;

/** Value at quantile q (0–1) of an ascending list, linear between neighbours. */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return Math.round(a + (b - a) * (pos - lo));
}

/**
 * Summarises the house's Umbral readings of the last `days` days for `ids`: one sample per
 * reading (its minimum buyout, when something was listed).
 */
export function buildTrends(readings: Reading[], house: number, ids: Iterable<number>, now: number, days = TREND_DAYS): PriceTrends {
  const from = now - days * DAY;
  const own = readings
    .filter((r) => r.source === 'umbral' && r.house === house && r.updated >= from && r.updated <= now)
    .sort((a, b) => a.updated - b.updated);
  const items: Record<string, TrendPoint> = {};
  for (const id of ids) {
    const key = String(id);
    const prices: number[] = [];
    let since = 0;
    for (const r of own) {
      if (r.source !== 'umbral') continue;
      const p = r.items[key];
      if (!p || p[0] <= 0 || p[1] <= 0) continue;
      if (!since) since = r.updated;
      prices.push(p[0]);
    }
    if (!prices.length) continue;
    prices.sort((a, b) => a - b);
    items[key] = [quantile(prices, 0.5), quantile(prices, 0.25), quantile(prices, 0.75), prices[0] ?? 0, prices[prices.length - 1] ?? 0, prices.length, since];
  }
  return { at: now, days, items };
}

/** The UTC days (YYYY-MM-DD) touched by the last `days` days, oldest first. */
export function trendDays(now: number, days = TREND_DAYS): string[] {
  const out: string[] = [];
  for (let d = days; d >= 0; d--) out.push(dayOf(now - d * DAY));
  return [...new Set(out)];
}

export interface TrendDeps {
  store: DayStore;
  now: () => number;
  cache: boolean;
}

function trendDeps(): TrendDeps {
  return { store: blobDayStore, now: () => Math.floor(Date.now() / 1000), cache: true };
}

/** Usual prices of `ids` in one house, or null (no storage, no history, any error). Unreadable days are skipped. */
export async function trendsFor(house: number, ids: Iterable<number>, deps: TrendDeps = trendDeps()): Promise<PriceTrends | null> {
  const key = `trends:v1:${house}`;
  try {
    let trends = deps.cache ? await cacheGet<PriceTrends>(key) : null;
    if (!trends) {
      const now = deps.now();
      const docs = await Promise.all(trendDays(now).map((day) => deps.store(day).read().catch(() => null)));
      if (docs.every((d) => d === null)) return null;
      const readings = docs.flatMap((d) => d?.state.readings ?? []);
      trends = buildTrends(readings, house, ids, now);
      if (deps.cache) await cacheSet(key, trends, 30 * 60);
    }
    return Object.keys(trends.items).length ? trends : null;
  } catch (err) {
    console.error('trends', err instanceof Error ? err.message : err);
    return null;
  }
}
