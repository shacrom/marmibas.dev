/**
 * How many dishes of one recipe to make per batch.
 *
 * - Market limit (always): sales per day (our own estimate from Blizzard's hourly snapshots once
 *   it covers 24 h, else Umbral/TSM regional) × Cuota % × listing days. Auctions on
 *   Forever last at most 24 h, so one listing day; Cuota is the safety margin over regional data.
 * - Real limit: your own sales of that dish in the Libro de Subasta over the last 14 days,
 *   per day × 1.2 (room to grow) × sell-through (sold / (sold + caducadas + canceladas)).
 *   Used instead of the market limit once there are at least 3 sale entries.
 */
import { resolveId, type Libro } from './libro.js';

export const LISTING_DAYS = 1;
export const REAL_WINDOW_DAYS = 14;
export const REAL_MIN_SALES = 3;
export const REAL_GROWTH = 1.2;

const DAY = 86400;

export interface DishLimit {
  source: 'market' | 'real';
  /** Dishes per batch. */
  dishes: number;
  /** Units sold per day the limit is based on (regional for market, yours for real). */
  perDay: number;
  /** Cuota (fraction), market only. */
  share?: number;
  /** Market only: perDay is our own snapshot estimate, not Umbral's. */
  own?: boolean;
  /** Sold / (sold + returned), real only. */
  sellThrough?: number;
}

export interface SalesPace {
  /** Sale entries in the window. */
  sales: number;
  units: number;
  perDay: number;
  /** Units that came back unsold (caducadas + canceladas) in the window. */
  returned: number;
  sellThrough: number;
}

export function marketLimit(soldPerDay: number, share: number, own = false): DishLimit {
  return { source: 'market', dishes: soldPerDay * share * LISTING_DAYS, perDay: soldPerDay, share, ...(own ? { own } : {}) };
}

/** The real limit when the pace has enough sales, else the market limit. */
export function dishLimit(soldPerDay: number, share: number, pace: SalesPace | undefined, own = false): DishLimit {
  if (!pace || pace.sales < REAL_MIN_SALES) return marketLimit(soldPerDay, share, own);
  return {
    source: 'real',
    dishes: pace.perDay * REAL_GROWTH * pace.sellThrough * LISTING_DAYS,
    perDay: pace.perDay,
    sellThrough: pace.sellThrough,
  };
}

/** "Shacrom-Tocaeggs" matches the character "Shacrom" (CraftProfit folders carry no realm). */
function samePj(pj: string, character: string): boolean {
  const c = character.toLowerCase();
  const p = pj.toLowerCase();
  return p === c || p.split('-')[0] === c;
}

export interface PaceOptions {
  /** Character to count; null counts every character. */
  character: string | null;
  /** Unix seconds. */
  now: number;
  appNames?: Map<string, number>;
}

/**
 * Your sales pace per item over the last 14 days. Per day = units / days since the oldest sale in
 * the window (at least 1, at most 14). Sale time is `tventa` when the addon recorded it, else `t`.
 */
export function salesPaces(
  libro: Pick<Libro, 'ventas' | 'caducadas' | 'canceladas' | 'nombres'>,
  o: PaceOptions
): Map<number, SalesPace> {
  const from = o.now - REAL_WINDOW_DAYS * DAY;
  const appNames = o.appNames ?? new Map<string, number>();
  const mine = (pj: string) => o.character === null || samePj(pj, o.character);
  const sold = new Map<number, { sales: number; units: number; oldest: number }>();
  for (const v of libro.ventas) {
    const t = v.tventa ?? v.t;
    if (t < from || t > o.now || v.cant <= 0 || !mine(v.pj)) continue;
    const id = resolveId(v, libro.nombres, appNames);
    if (!id) continue;
    const s = sold.get(id) ?? { sales: 0, units: 0, oldest: t };
    s.sales++;
    s.units += v.cant;
    s.oldest = Math.min(s.oldest, t);
    sold.set(id, s);
  }
  const returned = new Map<number, number>();
  for (const r of [...libro.caducadas, ...libro.canceladas]) {
    if (r.t < from || r.t > o.now || r.cant <= 0 || !mine(r.pj)) continue;
    const id = resolveId(r, libro.nombres, appNames);
    if (id && sold.has(id)) returned.set(id, (returned.get(id) ?? 0) + r.cant);
  }
  const paces = new Map<number, SalesPace>();
  for (const [id, s] of sold) {
    const days = Math.min(REAL_WINDOW_DAYS, Math.max(1, (o.now - s.oldest) / DAY));
    const back = returned.get(id) ?? 0;
    paces.set(id, { sales: s.sales, units: s.units, perDay: s.units / days, returned: back, sellThrough: s.units / (s.units + back) });
  }
  return paces;
}

function count(n: number): string {
  return n.toLocaleString('es-ES', { maximumFractionDigits: n < 10 ? 1 : 0 });
}

/** One short tooltip line for the Hacer cell. */
export function limitText(l: DishLimit, cap: 'manual' | 'oven' | null = null): string {
  const base =
    l.source === 'real'
      ? `Tu ritmo: ${count(l.perDay)}/día · ${Math.round((l.sellThrough ?? 1) * 100)} % vendido`
      : `${l.own ? 'Mercado (estimación propia)' : 'Mercado'}: ${count(l.perDay)}/día × ${Math.round((l.share ?? 0) * 100)} %`;
  if (cap === 'oven') return `${base} · tope: 1 horno`;
  if (cap === 'manual') return `${base} · tope: Máx. recetas/plato`;
  return base;
}
