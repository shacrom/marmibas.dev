/**
 * Private price history: one JSON document per UTC day in Vercel Blob (`history/YYYY-MM-DD.json`).
 *
 * A reading is appended when /api/refresh sees a new Umbral dump (source "umbral") and when
 * /api/sync receives a newer Auctionator scan (source "scan"). Appends use the blob ETag
 * compare-and-swap, so concurrent writers never lose readings, and duplicates are skipped.
 *
 * Umbral's rules forbid republishing its raw data: nothing here is exposed by a public
 * endpoint. Future endpoints may only return values derived from it.
 */
import type { ScanRealm } from '../src/core/scan.js';
import type { Faction } from '../src/core/types.js';
import type { HouseSnapshot } from './umbral.js';
import { blobDoc, updateDoc, type DocStore } from './store.js';

/** Umbral row: [min buyout, quantity listed, sold per day, average sale], copper and units. */
export type UmbralPoint = [minp: number, qty: number, spd: number, avg: number];
/** Scan row: [min buyout, units seen on the latest day or null]. */
export type ScanPoint = [price: number, qty: number | null];

export interface UmbralReading {
  source: 'umbral';
  region: string;
  set: string;
  faction: Faction;
  house: number;
  /** Umbral's `updated` (Blizzard publish time), unix seconds. */
  updated: number;
  /** When it was recorded, unix seconds. */
  at: number;
  items: Record<string, UmbralPoint>;
}

export interface ScanReading {
  source: 'scan';
  /** Auctionator realm key, e.g. "Soulseeker Alliance". */
  realm: string;
  /** Scan file time, unix seconds. */
  updated: number;
  at: number;
  items: Record<string, ScanPoint>;
}

export type Reading = UmbralReading | ScanReading;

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
  return r.source === 'umbral' ? `umbral:${r.house}:${r.updated}` : `scan:${r.realm}:${r.updated}`;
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

export function umbralReading(region: string, snap: HouseSnapshot, at: number): UmbralReading {
  const items: Record<string, UmbralPoint> = {};
  for (const [id, p] of Object.entries(snap.prices)) items[id] = [p.minp, p.qty, p.spd, p.avg];
  return { source: 'umbral', region, set: snap.set, faction: snap.faction, house: snap.house, updated: snap.updated, at, items };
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
