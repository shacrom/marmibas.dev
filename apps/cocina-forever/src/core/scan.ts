import type { Faction, ItemPrice } from './types.js';

/** Legacy storage shape retained for server/addon.ts to read old state documents. */
export interface ScanItem {
  price: number;
  time: number;
  qty?: number;
}

export interface ScanRealm {
  key: string;
  latestDay: number | null;
  items: Record<string, ScanItem>;
}

export type PriceSource = 'scan' | 'blizzard';

/** Legacy price row used only when server/addon.ts reads an older stored state document. */
export function mergeScanPrices(
  prices: Record<string, ItemPrice>,
  scan: Record<string, ScanItem> | null,
  snapshotTime: number
): { prices: Record<string, ItemPrice>; sources: Record<string, PriceSource> } {
  const sources: Record<string, PriceSource> = {};
  const merged: Record<string, ItemPrice> = {};
  for (const [id, price] of Object.entries(prices)) {
    if (price.minp > 0 && price.qty > 0) {
      merged[id] = price;
      sources[id] = 'blizzard';
    } else merged[id] = { ...price, minp: 0, qty: 0 };
  }
  for (const [id, item] of Object.entries(scan ?? {})) {
    if (!(item.price > 0) || item.time < snapshotTime) continue;
    const base = prices[id];
    merged[id] = { name: base?.name ?? '', icon: base?.icon ?? '', minp: item.price, qty: item.qty ?? 1 };
    sources[id] = 'scan';
  }
  return { prices: merged, sources };
}

const FACTION_SUFFIX: Partial<Record<Faction, string>> = { alliance: ' alliance', horde: ' horde' };

/** Legacy helper used by server/addon.ts when reading an older saved scan. */
export function pickRealm(keys: string[], faction: Faction, remembered?: string | null): { key: string | null; candidates: string[] } {
  const suffix = FACTION_SUFFIX[faction];
  const matching = suffix ? keys.filter((key) => key.toLowerCase().endsWith(suffix)) : [];
  const candidates = matching.length ? matching : keys;
  if (remembered && candidates.includes(remembered)) return { key: remembered, candidates };
  return { key: candidates.length === 1 ? (candidates[0] ?? null) : null, candidates };
}
