/**
 * Our own sales estimate, inferred from Blizzard's hourly auction snapshots.
 *
 * Between two consecutive snapshots of one house:
 *  - an auction that vanished while its time left was MEDIUM, LONG or VERY_LONG was bought
 *    (units = its quantity);
 *  - one that vanished while it was SHORT most likely expired, so it is counted apart, not sold;
 *  - a stack whose quantity went down sold the difference;
 *  - new auctions and unchanged ones add nothing.
 * Cancellations look exactly like a purchase and cannot be told apart: that noise is accepted
 * (it makes the estimate a little high for items people relist often).
 *
 * Sales are bucketed per item per UTC hour (the hour of the newer snapshot) in daily documents,
 * together with the seconds of snapshot interval each hour covers, so rates are units / covered
 * time and a missing hour never looks like "no sales".
 */

export type TimeLeft = 'SHORT' | 'MEDIUM' | 'LONG' | 'VERY_LONG';

export interface Listing {
  /** Auction id (stable while the auction lives). */
  id: number;
  item: number;
  qty: number;
  /** Price per unit, copper (buyout or unit price; 0 when unknown). */
  unit: number;
  left: TimeLeft;
}

/** [units sold, copper traded, sale events, units that expired] */
export type SaleCell = [units: number, copper: number, events: number, expired: number];

/** Consecutive snapshots further apart than this are not diffed: MEDIUM auctions could expire. */
export const MAX_GAP_SECONDS = 2 * 3600 + 15 * 60;

export type DiffVerdict = 'first' | 'same' | 'gap' | 'ok';

/** Whether a new snapshot can be diffed against the stored one. */
export function diffVerdict(prevSnapshot: number, nextSnapshot: number): DiffVerdict {
  if (!prevSnapshot) return 'first';
  if (nextSnapshot <= prevSnapshot) return 'same';
  if (nextSnapshot - prevSnapshot > MAX_GAP_SECONDS) return 'gap';
  return 'ok';
}

function add(out: Map<number, SaleCell>, item: number, units: number, copper: number, events: number, expired: number) {
  const c = out.get(item) ?? [0, 0, 0, 0];
  c[0] += units;
  c[1] += copper;
  c[2] += events;
  c[3] += expired;
  out.set(item, c);
}

/** Sales per item between two consecutive snapshots. */
export function diffListings(prev: Listing[], next: Listing[]): Map<number, SaleCell> {
  const now = new Map(next.map((l) => [l.id, l]));
  const out = new Map<number, SaleCell>();
  for (const p of prev) {
    const n = now.get(p.id);
    if (!n) {
      if (p.left === 'SHORT') add(out, p.item, 0, 0, 0, p.qty);
      else add(out, p.item, p.qty, p.qty * p.unit, 1, 0);
    } else if (n.qty < p.qty) {
      const sold = p.qty - n.qty;
      add(out, p.item, sold, sold * p.unit, 1, 0);
    }
  }
  return out;
}

// ---------------------------------------------------------------- daily documents

export interface HouseDay {
  /** Snapshot times (unix seconds) already counted, so a replay is skipped. */
  snaps: number[];
  /** Seconds of snapshot interval per UTC hour ("0".."23"). */
  secs: Record<string, number>;
  /** item id → hour → cell. */
  items: Record<string, Record<string, SaleCell>>;
}

export interface SalesDay {
  version: 1;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  houses: Record<string, HouseDay>;
}

export function emptySalesDay(day: string): SalesDay {
  return { version: 1, day, houses: {} };
}

/** Adds one diff (ending at `snapshot`, covering `seconds`) to its day; false if already there. */
export function addInterval(doc: SalesDay, house: number, snapshot: number, seconds: number, cells: Map<number, SaleCell>): boolean {
  const h = (doc.houses[house] ??= { snaps: [], secs: {}, items: {} });
  if (h.snaps.includes(snapshot)) return false;
  h.snaps.push(snapshot);
  const hour = String(new Date(snapshot * 1000).getUTCHours());
  h.secs[hour] = (h.secs[hour] ?? 0) + seconds;
  for (const [item, c] of cells) {
    const hours = (h.items[item] ??= {});
    const cell = (hours[hour] ??= [0, 0, 0, 0]);
    for (let i = 0; i < 4; i++) cell[i] = (cell[i] ?? 0) + (c[i] ?? 0);
  }
  return true;
}

// ---------------------------------------------------------------- derived numbers

export interface ItemEstimate {
  /** Units sold per day over the last 7 days of coverage. */
  d7: number;
  /** Units sold per day over the last 24 h of coverage. */
  d1: number;
  /** Copper traded per day (7 days). */
  gold7: number;
  /** Sale events per day (7 days). */
  events7: number;
  /** Average units sold per covered hour, by UTC hour of day (24 values). */
  byHour: number[];
  /** Average units sold per covered day, by UTC day of week (0 = Sunday). */
  byDow: number[];
}

export interface HouseEstimate {
  house: number;
  /** Hours of snapshot coverage in the last 7 days. */
  hours7: number;
  /** Hours of coverage in the last 24 h. */
  hours1: number;
  items: Record<string, ItemEstimate>;
}

const DAY = 86400;
const WEEK = 7 * DAY;

/** Per item rates for one house from its daily documents (any order, any extra days). */
export function estimateHouse(days: SalesDay[], house: number, now: number): HouseEstimate {
  let secs7 = 0;
  let secs1 = 0;
  const hourSecs = new Array<number>(24).fill(0);
  const dowSecs = new Array<number>(7).fill(0);
  const totals = new Map<string, { u7: number; u1: number; c7: number; e7: number; hour: number[]; dow: number[] }>();
  for (const doc of days) {
    const h = doc.houses[house];
    if (!h) continue;
    const base = Date.parse(`${doc.day}T00:00:00Z`) / 1000;
    const dow = new Date(base * 1000).getUTCDay();
    const inWeek = (hr: number) => base + (hr + 1) * 3600 > now - WEEK && base + hr * 3600 <= now;
    const inDay = (hr: number) => base + (hr + 1) * 3600 > now - DAY && base + hr * 3600 <= now;
    for (const [hrKey, s] of Object.entries(h.secs)) {
      const hr = Number(hrKey);
      if (!inWeek(hr)) continue;
      secs7 += s;
      hourSecs[hr] = (hourSecs[hr] ?? 0) + s;
      dowSecs[dow] = (dowSecs[dow] ?? 0) + s;
      if (inDay(hr)) secs1 += s;
    }
    for (const [item, hours] of Object.entries(h.items)) {
      for (const [hrKey, [units, copper, events]] of Object.entries(hours)) {
        const hr = Number(hrKey);
        if (!inWeek(hr)) continue;
        const t = totals.get(item) ?? { u7: 0, u1: 0, c7: 0, e7: 0, hour: new Array(24).fill(0), dow: new Array(7).fill(0) };
        t.u7 += units;
        t.c7 += copper;
        t.e7 += events;
        t.hour[hr] = (t.hour[hr] ?? 0) + units;
        t.dow[dow] = (t.dow[dow] ?? 0) + units;
        if (inDay(hr)) t.u1 += units;
        totals.set(item, t);
      }
    }
  }
  const perDay = (n: number, secs: number) => (secs > 0 ? (n * DAY) / secs : 0);
  const items: Record<string, ItemEstimate> = {};
  for (const [item, t] of totals) {
    items[item] = {
      d7: perDay(t.u7, secs7),
      d1: perDay(t.u1, secs1),
      gold7: perDay(t.c7, secs7),
      events7: perDay(t.e7, secs7),
      byHour: t.hour.map((u, i) => {
        const secs = hourSecs[i] ?? 0;
        return secs > 0 ? (u * 3600) / secs : 0;
      }),
      byDow: t.dow.map((u, i) => perDay(u, dowSecs[i] ?? 0)),
    };
  }
  return { house, hours7: secs7 / 3600, hours1: secs1 / 3600, items };
}

/** What the public page receives: derived rates only. */
export interface OwnSales {
  house: number;
  /** Hours of coverage behind the 7-day rate. */
  hours: number;
  /** When it was computed (unix seconds). */
  at: number;
  /** item id → [sold per day (7 days), sold per day (24 h)], rounded to 0.1. */
  items: Record<string, [d7: number, d1: number]>;
}

/** Hours of coverage needed before the page uses our estimate instead of Umbral's. */
export const OWN_MIN_HOURS = 24;

const round1 = (n: number) => Math.round(n * 10) / 10;

export function publicEstimate(e: HouseEstimate, at: number): OwnSales {
  const items: OwnSales['items'] = {};
  for (const [id, it] of Object.entries(e.items)) items[id] = [round1(it.d7), round1(it.d1)];
  return { house: e.house, hours: Math.floor(e.hours7), at, items };
}

/** Our sold-per-day for an item when the estimate has enough coverage, else null. */
export function ownSoldPerDay(own: OwnSales | null | undefined, item: number): number | null {
  if (!own || own.hours < OWN_MIN_HOURS) return null;
  return own.items[item]?.[0] ?? 0;
}
