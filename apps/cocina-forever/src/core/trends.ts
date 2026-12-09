/**
 * Is an ingredient cheap or dear right now? Compares today's price with its usual price
 * (median of the last days, see server/trends.ts) and summarises what you paid for it
 * according to the «Libro de Subasta».
 */
import type { Compra } from './libro.js';
import type { TrendPoint } from './types.js';

/** At or below this share of the usual price it is cheap; at or above CHEAP's mirror, dear. */
export const CHEAP_RATIO = 0.9;
export const DEAR_RATIO = 1.1;
/** Readings needed before the median is used (hours of hourly snapshots). */
export const MIN_SAMPLES = 6;
/** Readings for a well-founded median (about a day); fewer are shown as «pocos datos». */
export const SOLID_SAMPLES = 24;

export type PriceStatus = 'barato' | 'normal' | 'caro' | 'sin-datos';

export interface PriceVerdict {
  status: PriceStatus;
  /** Current price ÷ reference, or null without one. */
  ratio: number | null;
  /** The price it was compared with (copper), or null. */
  ref: number | null;
  /** Readings behind the reference (0 = none). */
  samples: number;
}

/**
 * Verdict for a current price against the history's median, once it has MIN_SAMPLES readings.
 * Umbral's average sale is not used: it is region-wide (TSM) and can be far from this house.
 */
export function priceVerdict(current: number | null, trend: TrendPoint | undefined): PriceVerdict {
  const samples = trend?.[5] ?? 0;
  const ref = trend && samples >= MIN_SAMPLES && trend[0] > 0 ? trend[0] : null;
  if (current === null || current <= 0 || ref === null) return { status: 'sin-datos', ratio: null, ref, samples };
  const ratio = current / ref;
  const status: PriceStatus = ratio <= CHEAP_RATIO ? 'barato' : ratio >= DEAR_RATIO ? 'caro' : 'normal';
  return { status, ratio, ref, samples };
}

export interface PaidSummary {
  units: number;
  /** Average paid per unit over all purchases (copper). */
  avg: number;
  /** Per-unit price of the latest purchase, and when. */
  last: number;
  lastAt: number;
}

/** What you paid per unit for each item, from the Libro's purchases (optionally one character). */
export function paidPrices(compras: Compra[], pj?: string | null): Map<number, PaidSummary> {
  const acc = new Map<number, { units: number; total: number; last: number; lastAt: number }>();
  for (const c of compras) {
    if (pj && c.pj !== pj) continue;
    const id = c.id;
    const units = c.cant ?? 0;
    const total = c.total ?? 0;
    if (!id || units <= 0 || total <= 0) continue;
    const a = acc.get(id) ?? { units: 0, total: 0, last: 0, lastAt: 0 };
    a.units += units;
    a.total += total;
    if (c.t >= a.lastAt) {
      a.lastAt = c.t;
      a.last = Math.round(total / units);
    }
    acc.set(id, a);
  }
  const out = new Map<number, PaidSummary>();
  for (const [id, a] of acc) out.set(id, { units: a.units, avg: Math.round(a.total / a.units), last: a.last, lastAt: a.lastAt });
  return out;
}

const ORDER: Record<PriceStatus, number> = { barato: 0, normal: 1, caro: 2, 'sin-datos': 3 };

/** Sort key: cheap first, then normal, dear and unknown; inside each, the lowest ratio first. */
export function verdictOrder(v: PriceVerdict): [number, number] {
  return [ORDER[v.status], v.ratio ?? Number.POSITIVE_INFINITY];
}
