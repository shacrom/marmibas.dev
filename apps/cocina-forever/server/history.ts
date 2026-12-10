/**
 * Private price history: one JSON document per UTC day in Vercel Blob (`history/YYYY-MM-DD.json`).
 *
 * A reading is appended when Blizzard publishes a snapshot (source "blizzard") and when
 * /api/sync receives a newer Auctionator scan (source "scan"). Appends use the blob ETag
 * compare-and-swap, so concurrent writers never lose readings, and duplicates are skipped.
 */
import type { ScanRealm } from '../src/core/scan.js';
import type { Listing } from '../src/core/sales.js';
import { blobDoc, updateDoc, type DocStore } from './store.js';

/** Scan row: [min buyout, units seen on the latest day or null]. */
export type ScanPoint = [price: number, qty: number | null];

export interface ScanReading {
  source: 'scan';
  /** Auctionator realm key, e.g. "Soulseeker Alliance". */
  realm: string;
  /** Scan file time, unix seconds. */
  updated: number;
  at: number;
  items: Record<string, ScanPoint>;
}

/** Blizzard row: [minimum unit price, all units listed, average of the cheapest 15% of units]. */
export interface BlizzardReading {
  source: 'blizzard';
  house: number;
  updated: number;
  at: number;
  items: Record<string, [price: number, qty: number, market?: number]>;
}

export type Reading = ScanReading | BlizzardReading;

export interface HistoryDay {
  version: 1;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  readings: Reading[];
}

export const HISTORY_PREFIX = 'history/';

export function emptyDay(day: string): HistoryDay {
  return { version: 1, day, readings: [] };
}

/** UTC day of a unix time. */
export function dayOf(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

export function historyPath(day: string): string {
  return `${HISTORY_PREFIX}${day}.json`;
}

/** Identity of a reading: the same house + updated, or the same realm + scan time, is a duplicate. */
export function readingKey(r: Reading): string {
  if (r.source === 'blizzard') return `blizzard:${r.house}:${r.updated}`;
  return `scan:${r.realm}:${r.updated}`;
}

/** Adds the readings that are not in `doc` yet (mutates it); returns how many were added. */
export function appendReadings(doc: HistoryDay, readings: Reading[]): number {
  const seen = new Set(doc.readings.map(readingKey));
  let added = 0;
  for (const r of readings) {
    const key = readingKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    doc.readings.push(r);
    added++;
  }
  doc.readings.sort((a, b) => a.updated - b.updated);
  return added;
}

/** Groups readings by the UTC day of their `updated` time. */
export function groupByDay(readings: Reading[]): Map<string, Reading[]> {
  const days = new Map<string, Reading[]>();
  for (const r of readings) {
    const day = dayOf(r.updated);
    days.set(day, [...(days.get(day) ?? []), r]);
  }
  return days;
}

export function blizzardReading(house: number, listings: Listing[], updated: number, at: number): BlizzardReading {
  const items: BlizzardReading['items'] = {};
  const totals = new Map<string, { min: number; qty: number; listings: [number, number][] }>();
  for (const listing of listings) {
    if (!(listing.unit > 0) || !(listing.qty > 0)) continue;
    const key = String(listing.item);
    const old = totals.get(key);
    if (!old) totals.set(key, { min: listing.unit, qty: listing.qty, listings: [[listing.unit, listing.qty]] });
    else {
      old.min = Math.min(old.min, listing.unit);
      old.qty += listing.qty;
      old.listings.push([listing.unit, listing.qty]);
    }
  }
  for (const [id, item] of totals) {
    const wanted = Math.max(1, item.qty * 0.15);
    let remaining = wanted;
    let value = 0;
    for (const [price, qty] of item.listings.sort((a, b) => a[0] - b[0])) {
      const take = Math.min(remaining, qty);
      value += take * price;
      remaining -= take;
      if (remaining <= 0) break;
    }
    items[id] = [item.min, item.qty, Math.round(value / wanted)];
  }
  return { source: 'blizzard', house, updated, at, items };
}

export function scanReadings(realms: ScanRealm[], fileTime: number, at: number): ScanReading[] {
  return realms
    .filter((realm) => Object.keys(realm.items).length > 0)
    .map((realm) => {
      const items: Record<string, ScanPoint> = {};
      for (const [id, it] of Object.entries(realm.items)) items[id] = [it.price, it.qty ?? null];
      return { source: 'scan', realm: realm.key, updated: fileTime, at, items };
    });
}

export type DayStore = (day: string) => DocStore<HistoryDay>;

export const blobDayStore: DayStore = (day) => blobDoc(historyPath(day), () => emptyDay(day));

/** Appends readings to their day documents; returns how many were new. Throws on store errors. */
export async function recordReadings(readings: Reading[], store: DayStore = blobDayStore, backoffMs = 150): Promise<number> {
  let added = 0;
  for (const [day, list] of groupByDay(readings)) {
    const { result } = await updateDoc(store(day), (doc) => appendReadings(doc, list), 5, backoffMs);
    added += result;
  }
  return added;
}

/** Like recordReadings but never throws (null = failed, logged): history must not break refresh or sync. */
export async function recordHistory(readings: Reading[], store: DayStore = blobDayStore, backoffMs = 150): Promise<number | null> {
  if (!readings.length) return 0;
  try {
    return await recordReadings(readings, store, backoffMs);
  } catch (err) {
    console.error('history', err instanceof Error ? err.message : err);
    return null;
  }
}
