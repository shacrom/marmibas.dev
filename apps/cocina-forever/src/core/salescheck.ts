/**
 * «Ventas/día: contraste»: our snapshot-diff sales estimate (src/core/sales.ts) checked against
 * the owner's real sales from the Libro de Subasta, and against Umbral/TSM.
 *
 * Why the owner's sales are the yardstick: every unit the owner sold in an interval was also sold
 * by the market in that interval, so they are a strict LOWER BOUND of the market's sales of that
 * item there. Where our estimate for an interval is below what the owner alone sold, the diff
 * missed real sales (for example a sale it classed as a dear cancel). The reverse is not proof
 * of anything: the owner is one seller among many, so being far above the owner is expected.
 * The upper side comes from Umbral/TSM's sold per day, which is REGIONAL (every house of the
 * region together): an estimate for one house above it is certainly too high.
 *
 * Matching hours: the diff puts sales in the UTC hour of the newer snapshot of each interval
 * (start, end]. A sale is placed in the interval whose (start, end] holds its time, so the owner's
 * units and ours land in the same bucket even when the snapshot came 50 minutes after the sale.
 * Only sales with `tventa` (the moment the addon saw the sale) are placed; `t` is when the mail
 * was collected, often hours later, and those sales are only counted apart (`untimed`). Leaving
 * them out keeps the owner's number a lower bound.
 *
 * Which house a sale belongs to: the auction cut says it (5 % faction house, 15 % Blackwater).
 * A sale without a recorded cut is left out (`otherHouse`), never guessed. In a faction house the
 * character's faction (from the addon's `personajes`) must match too when it is known.
 *
 * Only derived numbers come out: per-day rates, shares and counts of hours. No snapshot, listing
 * or Umbral row is included.
 */
import { resolveId, type Libro } from './libro.js';
import { MAX_GAP_SECONDS, type SalesDay } from './sales.js';
import type { Faction } from './types.js';

const DAY = 86400;
/** Cut above this share of the sale price = Blackwater (15 %); below = faction house (5 %). */
const NEUTRAL_CUT = 0.1;
/** Below this much coverage the per-day numbers are flagged as early. */
export const CHECK_MIN_HOURS = 24;

export interface StrictCheck {
  /** Our stricter count (relist by same item and quantity), units per day. */
  perDay: number;
  /** The owner's units per day over the same (stricter-counted) hours. */
  ownerPerDay: number;
  /** Hours of coverage of the stricter count. */
  hours: number;
  /** Hours in which the owner alone sold more than the stricter count. */
  hoursUnder: number;
}

export interface DishCheck {
  id: number;
  /** The owner's units sold in the covered intervals, and per day of coverage. */
  ownerUnits: number;
  ownerPerDay: number;
  /** Our estimate over the same intervals. */
  oursUnits: number;
  oursPerDay: number;
  /** Owner units / our units (null when we counted none). Above 1 = we undercount. */
  share: number | null;
  /** Hours (buckets) in which the owner sold this dish, and how many of them we counted less. */
  hoursWithSales: number;
  hoursUnder: number;
  /** Σ over those hours of (owner − ours): units the diff certainly missed. */
  unitsMissed: number;
  /** Stricter candidate count, null when no hour of the window has it yet. */
  strict: StrictCheck | null;
  /** Umbral/TSM regional sold per day, filled by withUmbral(). */
  umbral: number | null;
}

export interface SalesCheck {
  house: number;
  faction: Faction;
  /** When it was computed, and the covered window (unix seconds). */
  at: number;
  from: number;
  to: number;
  /** Hours of snapshot coverage in the window. */
  hours: number;
  /** The owner's sales in the window left out: no sale time, other house, no coverage. */
  untimed: number;
  otherHouse: number;
  uncovered: number;
  items: DishCheck[];
  /**
   * Factor that brings our estimate to Umbral's level (Σ Umbral / Σ ours over dishes with both),
   * and the share of dishes where ours × factor still covers the owner's sales. Filled by
   * withUmbral(); null without Umbral numbers.
   */
  factor: number | null;
  factorConsistent: number | null;
}

export interface CheckOptions {
  house: number;
  /** Faction of the house (neutral = Blackwater). */
  faction: Faction;
  /** Unix seconds; intervals ending after it are ignored. */
  now: number;
  /** Window length in days (default 7). */
  days?: number;
  appNames?: Map<string, number>;
  /** Only these items (cooking dishes); default every item. */
  isDish?: (id: number) => boolean;
}

interface Interval {
  start: number;
  end: number;
  bucket: string;
}

interface Bucket {
  secs: number;
  strictSecs: number | null;
  day: string;
  hour: string;
}

/** Covered intervals of a house, from the snapshot times kept in the daily documents. */
function intervals(days: SalesDay[], house: number, from: number, now: number): { list: Interval[]; buckets: Map<string, Bucket> } {
  const snaps: { t: number; bucket: string; alone: boolean; secs: number }[] = [];
  const buckets = new Map<string, Bucket>();
  for (const doc of days) {
    const h = doc.houses[house];
    if (!h) continue;
    const perHour = new Map<string, number>();
    for (const s of h.snaps) {
      const hour = String(new Date(s * 1000).getUTCHours());
      perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
    }
    for (const s of h.snaps) {
      if (s <= from || s > now) continue;
      const hour = String(new Date(s * 1000).getUTCHours());
      const bucket = `${doc.day}|${hour}`;
      snaps.push({ t: s, bucket, alone: perHour.get(hour) === 1, secs: h.secs[hour] ?? 0 });
      if (!buckets.has(bucket)) {
        buckets.set(bucket, { secs: h.secs[hour] ?? 0, strictSecs: h.strictSecs?.[hour] ?? null, day: doc.day, hour });
      }
    }
  }
  snaps.sort((a, b) => a.t - b.t);
  const list: Interval[] = [];
  for (let i = 0; i < snaps.length; i++) {
    const s = snaps[i]!;
    const prev = snaps[i - 1];
    // A snapshot alone in its hour covered exactly that hour's seconds; otherwise the previous
    // counted snapshot started its interval (a baseline in between would mean a gap > MAX_GAP).
    const start = s.alone && s.secs > 0 ? s.t - s.secs : prev && s.t - prev.t <= MAX_GAP_SECONDS ? prev.t : null;
    if (start !== null) list.push({ start, end: s.t, bucket: s.bucket });
  }
  return { list, buckets };
}

function find(list: Interval[], t: number): Interval | null {
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const iv = list[mid]!;
    if (t <= iv.start) hi = mid - 1;
    else if (t > iv.end) lo = mid + 1;
    else return iv;
  }
  return null;
}

/** Whether a sale went through the house of `faction`, from its cut and the character's faction. */
function inHouse(v: { bruto: number; comision: number; pj: string }, libro: Pick<Libro, 'personajes'>, faction: Faction): boolean {
  if (!(v.comision > 0) || !(v.bruto > 0)) return false;
  const neutral = v.comision / v.bruto > NEUTRAL_CUT;
  if (faction === 'neutral' || neutral) return neutral && faction === 'neutral';
  const pj = libro.personajes[v.pj]?.faccion?.toLowerCase();
  return pj !== 'alliance' && pj !== 'horde' ? true : pj === faction;
}

/** Per dish: the owner's real sales against our estimate for one house (see the file comment). */
export function checkSales(libro: Pick<Libro, 'ventas' | 'nombres' | 'personajes'>, days: SalesDay[], o: CheckOptions): SalesCheck {
  const from = o.now - (o.days ?? 7) * DAY;
  const { list, buckets } = intervals(days, o.house, from, o.now);
  const appNames = o.appNames ?? new Map<string, number>();
  const wanted = o.isDish ?? (() => true);
  const winFrom = list[0]?.start ?? o.now;
  const winTo = list[list.length - 1]?.end ?? o.now;

  // The owner's units per item per bucket.
  const owner = new Map<number, Map<string, number>>();
  let untimed = 0;
  let otherHouse = 0;
  let uncovered = 0;
  for (const v of libro.ventas) {
    if (v.cant <= 0) continue;
    const when = v.tventa ?? v.t;
    if (when <= winFrom || when > o.now) continue;
    const id = resolveId(v, libro.nombres, appNames);
    if (!id || !wanted(id)) continue;
    if (!inHouse(v, libro, o.faction)) {
      otherHouse += v.cant;
      continue;
    }
    if (v.tventa === undefined) {
      untimed += v.cant;
      continue;
    }
    const iv = find(list, v.tventa);
    if (!iv) {
      uncovered += v.cant;
      continue;
    }
    const m = owner.get(id) ?? new Map<string, number>();
    m.set(iv.bucket, (m.get(iv.bucket) ?? 0) + v.cant);
    owner.set(id, m);
  }

  let secs = 0;
  let strictSecs = 0;
  for (const b of buckets.values()) {
    secs += b.secs;
    strictSecs += b.strictSecs ?? 0;
  }
  const perDay = (n: number, s: number) => (s > 0 ? (n * DAY) / s : 0);
  const items: DishCheck[] = [];
  for (const [id, byBucket] of owner) {
    let ownerUnits = 0;
    let oursUnits = 0;
    let hoursWithSales = 0;
    let hoursUnder = 0;
    let unitsMissed = 0;
    let strictUnits = 0;
    let ownerStrict = 0;
    let strictUnder = 0;
    for (const [key, b] of buckets) {
      const doc = days.find((d) => d.day === b.day)?.houses[o.house];
      const ours = doc?.items[id]?.[b.hour]?.[0] ?? 0;
      const mine = byBucket.get(key) ?? 0;
      ownerUnits += mine;
      oursUnits += ours;
      if (mine > 0) {
        hoursWithSales++;
        if (mine > ours) {
          hoursUnder++;
          unitsMissed += mine - ours;
        }
      }
      if (b.strictSecs !== null) {
        const strict = doc?.strict?.[id]?.[b.hour] ?? 0;
        strictUnits += strict;
        ownerStrict += mine;
        if (mine > strict) strictUnder++;
      }
    }
    if (ownerUnits <= 0) continue;
    items.push({
      id,
      ownerUnits,
      ownerPerDay: perDay(ownerUnits, secs),
      oursUnits,
      oursPerDay: perDay(oursUnits, secs),
      share: oursUnits > 0 ? ownerUnits / oursUnits : null,
      hoursWithSales,
      hoursUnder,
      unitsMissed,
      strict:
        strictSecs > 0
          ? { perDay: perDay(strictUnits, strictSecs), ownerPerDay: perDay(ownerStrict, strictSecs), hours: strictSecs / 3600, hoursUnder: strictUnder }
          : null,
      umbral: null,
    });
  }
  items.sort((a, b) => b.ownerUnits - a.ownerUnits || a.id - b.id);
  return {
    house: o.house,
    faction: o.faction,
    at: o.now,
    from: list.length ? winFrom : 0,
    to: list.length ? winTo : 0,
    hours: secs / 3600,
    untimed,
    otherHouse,
    uncovered,
    items,
    factor: null,
    factorConsistent: null,
  };
}

/**
 * Adds Umbral/TSM's sold per day (`spd`, regional) and the calibration factor. The factor is a
 * proposal only (nothing applies it): it keeps the shape of our hourly profile but takes the level
 * from TSM. It is worth using once `factorConsistent` stays near 1 (ours × factor still covers the
 * owner's sales in almost every dish); while it is well below 1 a single factor does not fit.
 */
export function withUmbral(check: SalesCheck, spd: (id: number) => number | undefined): SalesCheck {
  const items = check.items.map((d) => {
    const v = spd(d.id);
    return { ...d, umbral: v !== undefined && v > 0 ? v : null };
  });
  let sumU = 0;
  let sumOurs = 0;
  for (const d of items) {
    if (d.umbral !== null && d.oursPerDay > 0) {
      sumU += d.umbral;
      sumOurs += d.oursPerDay;
    }
  }
  const factor = sumOurs > 0 && sumU > 0 ? sumU / sumOurs : null;
  const scored = factor === null ? [] : items.filter((d) => d.oursPerDay > 0);
  const consistent = scored.filter((d) => d.oursPerDay * (factor ?? 0) >= d.ownerPerDay).length;
  return { ...check, items, factor, factorConsistent: scored.length ? consistent / scored.length : null };
}

export type CheckNote = 'early' | 'under' | 'above-umbral' | 'strict-under' | 'strict-ok';

/** Short verdicts for one dish, in order of importance. */
export function checkNotes(d: DishCheck, hours: number): CheckNote[] {
  const notes: CheckNote[] = [];
  if (hours < CHECK_MIN_HOURS) notes.push('early');
  if (d.ownerPerDay > d.oursPerDay) notes.push('under');
  if (d.umbral !== null && d.oursPerDay > d.umbral) notes.push('above-umbral');
  if (d.strict) notes.push(d.strict.ownerPerDay > d.strict.perDay ? 'strict-under' : 'strict-ok');
  return notes;
}
