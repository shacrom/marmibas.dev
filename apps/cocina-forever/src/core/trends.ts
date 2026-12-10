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
/** Readings needed before the median is used for a verdict. */
export const MIN_SAMPLES = 1;
/** Readings needed before the median can replace a suspicious auction outlier. */
export const OUTLIER_MIN_SAMPLES = 6;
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
 * Umbral prices are not used; the reference comes from this house's own history.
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

export interface IngredientCompare {
  id: number;
  qty: number;
  /** Unit price now and its usual price (copper); the same for vendor items or without history. */
  now: number;
  usual: number;
  /** True when `usual` comes from the history (auction items with MIN_SAMPLES readings). */
  judged: boolean;
}

export interface RecipeIngredientsVerdict {
  status: PriceStatus;
  /** Cost of one craft's ingredients now ÷ at their usual prices. */
  ratio: number;
  parts: IngredientCompare[];
}

/**
 * Are a recipe's ingredients cheap or dear right now? Compares one craft's ingredient cost at
 * today's prices with the same cost at their usual prices. Vendor items and auction items
 * without enough history count the same on both sides. Null when no ingredient can be judged
 * or a price is missing.
 */
export function recipeIngredientsVerdict(
  reagents: [number, number][],
  priceOf: (id: number) => { price: number; where: string } | null,
  trendOf: (id: number) => TrendPoint | undefined
): RecipeIngredientsVerdict | null {
  const parts: IngredientCompare[] = [];
  let now = 0;
  let usual = 0;
  for (const [id, qty] of reagents) {
    const p = priceOf(id);
    if (!p || p.price <= 0) return null;
    const t = p.where === 'ah' ? trendOf(id) : undefined;
    const judged = !!t && t[5] >= MIN_SAMPLES && t[0] > 0;
    const u = judged && t ? t[0] : p.price;
    parts.push({ id, qty, now: p.price, usual: u, judged });
    now += p.price * qty;
    usual += u * qty;
  }
  if (!parts.some((p) => p.judged) || usual <= 0) return null;
  const ratio = now / usual;
  return { status: ratio <= CHEAP_RATIO ? 'barato' : ratio >= DEAR_RATIO ? 'caro' : 'normal', ratio, parts };
}
