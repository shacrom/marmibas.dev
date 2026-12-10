/**
 * Our own sales estimate, inferred from Blizzard's hourly auction snapshots.
 *
 * Between two consecutive snapshots of one house:
 *  - a cheap auction that vanished while its time left was MEDIUM, LONG or VERY_LONG was bought
 *    (units = its quantity). Cheap = at most CHEAP_FACTOR × the item's floor price in the older
 *    snapshot (the unit price reached by its cheapest FLOOR_SHARE of listed units);
 *  - one that vanished while SHORT most likely expired, and a dear one (above the cheap cap) was
 *    most likely cancelled to undercut and relist: both are counted apart as gone unsold;
 *  - a stack whose quantity went down sold the difference;
 *  - a vanished listing with an identical new twin (same item, quantity and unit price under a new
 *    id) was relisted, not bought;
 *  - new auctions and unchanged ones add nothing.
 * A second, stricter count runs beside it (see `strict` in diffListings): a cheap vanished listing
 * with any new listing of the same item and quantity (at any price) is taken as cancelled and
 * relisted too. It is a candidate correction, compared with the owner's real sales before it is
 * ever used (src/core/salescheck.ts).
 * Cancelling and relisting is very common (the first production hour counted about 40 % of all
 * listed Longjaw Mud Snapper as "vanished"), which is why only cheap listings count. A cheap
 * listing that was cancelled still looks like a sale: that remaining noise is accepted.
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

/** [units sold, copper traded, sale events, units gone unsold (expired or cancelled)] */
export type SaleCell = [units: number, copper: number, events: number, expired: number];

/** Additional per-item unit counts collected beside the base and existing strict series. */
export interface SalesVariants {
  cheaperFirst?: Map<number, number>;
  cheaperFirstStrict?: Map<number, number>;
  shrinkOnly?: Map<number, number>;
}

/** Share of listed units that defines an item's floor price. */
export const FLOOR_SHARE = 0.1;
/** A vanished listing counts as bought only up to this multiple of the floor price. */
export const CHEAP_FACTOR = 1.25;

/** Units by what happened to them in one diff (all items), for diagnostics. */
export interface DiffStats {
  soldVanished: number;
  /** soldVanished split by the time left the listing had in the older snapshot. */
  vanishedMedium: number;
  vanishedLong: number;
  vanishedVeryLong: number;
  soldShrunk: number;
  short: number;
  dear: number;
  appeared: number;
  /** Units listed in the older snapshot, and how many of its listings kept their id. */
  prevUnits: number;
  persisted: number;
  /** Vanished units matched by an identical new listing (same item, quantity, unit price). */
  relisted: number;
}

export const emptyStats = (): DiffStats => ({
  soldVanished: 0,
  vanishedMedium: 0,
  vanishedLong: 0,
  vanishedVeryLong: 0,
  soldShrunk: 0,
  short: 0,
  dear: 0,
  appeared: 0,
  prevUnits: 0,
  persisted: 0,
  relisted: 0,
});

/** Per item: the unit price reached by the cheapest FLOOR_SHARE of its listed units. */
export function floorPrices(listings: Listing[]): Map<number, number> {
  const byItem = new Map<number, Listing[]>();
  for (const l of listings) if (l.unit > 0) byItem.set(l.item, [...(byItem.get(l.item) ?? []), l]);
  const out = new Map<number, number>();
  for (const [item, list] of byItem) {
    list.sort((a, b) => a.unit - b.unit);
    const total = list.reduce((n, l) => n + l.qty, 0);
    let seen = 0;
    for (const l of list) {
      seen += l.qty;
      if (seen >= total * FLOOR_SHARE) {
        out.set(item, l.unit);
        break;
      }
    }
  }
  return out;
}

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

/**
 * Sales per item between two consecutive snapshots; `stats` (optional) gets unit totals.
 *
 * `strict` (optional) gets, per item, the units sold under the stricter relist rule: a vanished
 * cheap listing that the main count takes as bought is taken as relisted when a new listing of the
 * same item and quantity appeared, whatever its price (undercutting sellers cancel and repost the
 * same stack at a new price, which the identical-twin rule cannot see). Each new listing absorbs
 * one vanished listing at most, after the identical twins. It also absorbs real sales whenever
 * someone posts fresh stock of the same stack size in the same interval, so it leans low where
 * the main count leans high; the owner's own sales (a lower bound of the market's) tell which is
 * closer. Shrunk stacks count in both.
 */
export function diffListings(
  prev: Listing[],
  next: Listing[],
  stats: DiffStats = emptyStats(),
  strict?: Map<number, number>,
  variants: SalesVariants = {}
): Map<number, SaleCell> {
  const now = new Map(next.map((l) => [l.id, l]));
  const before = new Set(prev.map((l) => l.id));
  const floor = floorPrices(prev);
  const persistedByItem = new Map<number, Listing[]>();
  for (const p of prev) {
    const n = now.get(p.id);
    if (!n || n.qty !== p.qty) continue;
    const list = persistedByItem.get(p.item);
    if (list) list.push(p);
    else persistedByItem.set(p.item, [p]);
  }
  // New listings by content: a vanished listing with an identical new twin was relisted (or
  // re-identified by Blizzard), not bought.
  const twins = new Map<string, number>();
  const sig = (l: Listing) => `${l.item}:${l.qty}:${l.unit}`;
  for (const n of next) {
    if (before.has(n.id)) continue;
    stats.appeared += n.qty;
    twins.set(sig(n), (twins.get(sig(n)) ?? 0) + 1);
  }
  const out = new Map<number, SaleCell>();
  /** Vanished listings counted as bought, for the stricter count. */
  const bought: Listing[] = [];
  const addStrict = (item: number, units: number) => {
    if (strict) strict.set(item, (strict.get(item) ?? 0) + units);
  };
  for (const p of prev) {
    stats.prevUnits += p.qty;
    const n = now.get(p.id);
    if (!n) {
      const twin = twins.get(sig(p)) ?? 0;
      const cap = (floor.get(p.item) ?? 0) * CHEAP_FACTOR;
      if (twin > 0) {
        twins.set(sig(p), twin - 1);
        stats.relisted += p.qty;
      } else if (p.left === 'SHORT') {
        add(out, p.item, 0, 0, 0, p.qty);
        stats.short += p.qty;
      } else if (p.unit > 0 && p.unit > cap) {
        add(out, p.item, 0, 0, 0, p.qty);
        stats.dear += p.qty;
      } else {
        add(out, p.item, p.qty, p.qty * p.unit, 1, 0);
        bought.push(p);
        stats.soldVanished += p.qty;
        if (p.left === 'MEDIUM') stats.vanishedMedium += p.qty;
        else if (p.left === 'LONG') stats.vanishedLong += p.qty;
        else stats.vanishedVeryLong += p.qty;
      }
    } else {
      stats.persisted++;
      if (n.qty < p.qty) {
        const sold = p.qty - n.qty;
        add(out, p.item, sold, sold * p.unit, 1, 0);
        addStrict(p.item, sold);
        const shrink = variants.shrinkOnly;
        if (shrink) shrink.set(p.item, (shrink.get(p.item) ?? 0) + sold);
        const cheaper = variants.cheaperFirst;
        if (cheaper) cheaper.set(p.item, (cheaper.get(p.item) ?? 0) + sold);
        const cheaperStrict = variants.cheaperFirstStrict;
        if (cheaperStrict) cheaperStrict.set(p.item, (cheaperStrict.get(p.item) ?? 0) + sold);
        stats.soldShrunk += sold;
      }
    }
  }
  if (strict) {
    // New listings the identical twins left unused, by item and quantity.
    const pool = new Map<string, number>();
    for (const [key, n] of twins) {
      if (n <= 0) continue;
      const k = key.slice(0, key.lastIndexOf(':'));
      pool.set(k, (pool.get(k) ?? 0) + n);
    }
    for (const b of bought) {
      const k = `${b.item}:${b.qty}`;
      const n = pool.get(k) ?? 0;
      if (n > 0) pool.set(k, n - 1);
      else addStrict(b.item, b.qty);
    }
  }
  // The variants preserve the base eligibility rules (cheap, non-SHORT, no identical twin),
  // then apply their own explanations for a vanished stack.
  const boughtIds = new Set(bought.map((b) => b.id));
  const newSameSize = new Set<string>();
  for (const l of next) if (!before.has(l.id)) newSameSize.add(`${l.item}:${l.qty}`);
  for (const p of prev) {
    if (now.has(p.id) || !boughtIds.has(p.id)) continue;
    const cheaperPersisted = (persistedByItem.get(p.item) ?? []).some((l) => l.unit > 0 && p.unit > l.unit);
    if (!cheaperPersisted) {
      const m = variants.cheaperFirst;
      if (m) m.set(p.item, (m.get(p.item) ?? 0) + p.qty);
    }
    const sameSizeNew = newSameSize.has(`${p.item}:${p.qty}`);
    if (!cheaperPersisted && !sameSizeNew) {
      const m = variants.cheaperFirstStrict;
      if (m) m.set(p.item, (m.get(p.item) ?? 0) + p.qty);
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
  /**
   * Stricter count (see diffListings): seconds per UTC hour counted with it (absent in hours
   * stored before it existed, so those are never read as zero) and item id → hour → units.
   */
  strictSecs?: Record<string, number>;
  strict?: Record<string, Record<string, number>>;
  /** Cheaper-first, its same-size-relist correction, and shrink-only, with independent coverage. */
  variants?: {
    cheaperFirst?: { secs: Record<string, number>; items: Record<string, Record<string, number>> };
    cheaperFirstStrict?: { secs: Record<string, number>; items: Record<string, Record<string, number>> };
    shrinkOnly?: { secs: Record<string, number>; items: Record<string, Record<string, number>> };
  };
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
export function addInterval(
  doc: SalesDay,
  house: number,
  snapshot: number,
  seconds: number,
  cells: Map<number, SaleCell>,
  strict?: Map<number, number>,
  variants: SalesVariants = {}
): boolean {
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
  if (strict) {
    const secs = (h.strictSecs ??= {});
    secs[hour] = (secs[hour] ?? 0) + seconds;
    const units = (h.strict ??= {});
    for (const [item, n] of strict) {
      if (n <= 0) continue;
      const hours = (units[item] ??= {});
      hours[hour] = (hours[hour] ?? 0) + n;
    }
  }
  for (const key of ['cheaperFirst', 'cheaperFirstStrict', 'shrinkOnly'] as const) {
    const units = variants[key];
    if (!units) continue;
    const series = ((h.variants ??= {})[key] ??= { secs: {}, items: {} });
    series.secs[hour] = (series.secs[hour] ?? 0) + seconds;
    for (const [item, n] of units) {
      if (n <= 0) continue;
      const hours = (series.items[item] ??= {});
      hours[hour] = (hours[hour] ?? 0) + n;
    }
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

/** Hours of coverage needed before our private estimate is available for display. */
export const OWN_MIN_HOURS = 24;

const round1 = (n: number) => Math.round(n * 10) / 10;

export function publicEstimate(e: HouseEstimate, at: number): OwnSales {
  const items: OwnSales['items'] = {};
  for (const [id, it] of Object.entries(e.items)) items[id] = [round1(it.d7), round1(it.d1)];
  return { house: e.house, hours: Math.floor(e.hours7), at, items };
}

/** Our sold-per-day for an item when the estimate has enough coverage and includes the item. */
export function ownSoldPerDay(own: OwnSales | null | undefined, item: number): number | null {
  if (!own || own.hours < OWN_MIN_HOURS) return null;
  return own.items[item]?.[0] ?? null;
}
