/**
 * Real profit from the «Libro de Subasta» history. Pure functions, money in copper.
 *
 * - Income per dish: Σ (bruto − comision) of its sales. The returned deposit is not profit.
 * - Material unit cost: weighted average of every purchase (Σ total / Σ cant). Materials never
 *   bought count as 0 or at the current market price, as the owner chooses.
 * - Cost per dish: Σ reagent cost of its crafts / Σ dishes produced (talent already included).
 *   Crafts whose quantity could not be read (cant 0) are skipped.
 * - Lost deposits: each expired/cancelled auction is matched to the latest earlier listing of the
 *   same item and character: deposito × returned / listed.
 * - Profit = income − cost of the dishes sold − lost deposits.
 * - Only cooking dishes count (`isDish`); other sales, returns and crafts are left out.
 */
import { resolveId, type Devuelta, type Libro, type Publicada } from './libro.js';

export type MaterialMode = 'zero' | 'market';

export interface StatsOptions {
  /** Character "Nombre-Reino", or null for all. */
  pj: string | null;
  /** Unix seconds; entries before it are left out (0 = all). */
  from: number;
  materials: MaterialMode;
  /** Current market price of a material (copper per unit). */
  marketPrice: (id: number) => number | undefined;
  /** Spanish name -> id from the app's own data, after the addon's `nombres`. */
  appNames: Map<string, number>;
  /** App's estimated profit per dish, by item id. */
  estimated: Map<number, number>;
  nameOf: (id: number) => string;
  /** True for products of the cooking recipes the app knows. */
  isDish: (id: number) => boolean;
}

export interface DishStats {
  key: string;
  id: number | null;
  name: string;
  units: number;
  income: number;
  /** Null when the dish was never crafted with a readable quantity. */
  costPerDish: number | null;
  /** Some material was never bought (counted at 0 or market price). */
  unboughtMaterials: boolean;
  cost: number;
  lostDeposits: number;
  profit: number;
  profitPerDish: number | null;
  estimatedPerDish: number | null;
}

export interface Totals {
  units: number;
  income: number;
  cost: number;
  lostDeposits: number;
  profit: number;
}

export interface TalentMeasure {
  /** Average extra dishes per craft (0.4 = 40 %), or null without samples. */
  average: number | null;
  samples: number;
}

export interface Stats {
  dishes: DishStats[];
  totals: Totals;
  talent: TalentMeasure;
  /** Returned auctions with no earlier listing to take the deposit from. */
  unmatchedReturns: number;
  /** Sales left out: items that are not cooking dishes or could not be identified. */
  nonDishSales: number;
  counts: { ventas: number; publicadas: number; compras: number; fabricadas: number; devueltas: number };
}

/** Weighted average cost per unit of every material bought. */
export function weightedCosts(compras: Libro['compras']): Map<number, number> {
  const sums = new Map<number, { total: number; cant: number }>();
  for (const c of compras) {
    if (!c.id || c.cant <= 0) continue;
    const s = sums.get(c.id) ?? { total: 0, cant: 0 };
    s.total += c.total;
    s.cant += c.cant;
    sums.set(c.id, s);
  }
  return new Map([...sums].map(([id, s]) => [id, s.total / s.cant]));
}

/** Cost per dish of each crafted item, from its crafts' reagents. */
export function dishCosts(
  libro: Pick<Libro, 'compras' | 'fabricadas'>,
  materials: MaterialMode,
  marketPrice: (id: number) => number | undefined
): Map<number, { perDish: number; unbought: boolean; unpriced: boolean }> {
  const unit = weightedCosts(libro.compras);
  const sums = new Map<number, { cost: number; dishes: number; unbought: boolean; unpriced: boolean }>();
  for (const f of libro.fabricadas) {
    if (!f.id || f.cant <= 0) continue;
    const s = sums.get(f.id) ?? { cost: 0, dishes: 0, unbought: false, unpriced: false };
    for (const [reagent, qty] of f.reactivos) {
      const bought = unit.get(reagent);
      if (bought !== undefined) {
        s.cost += qty * bought;
      } else {
        s.unbought = true;
        const price = marketPrice(reagent);
        if (price === undefined) s.unpriced = true;
        else if (materials === 'market') s.cost += qty * price;
      }
    }
    s.dishes += f.cant;
    sums.set(f.id, s);
  }
  return new Map([...sums].map(([id, s]) => [id, { perDish: s.cost / s.dishes, unbought: s.unbought, unpriced: s.unpriced }]));
}

/** Deposit lost on one returned auction, or null when no earlier listing matches. */
export function lostDeposit(ret: Devuelta, retId: number | undefined, publicadas: Publicada[]): number | null {
  let best: Publicada | undefined;
  for (const p of publicadas) {
    if (p.id === undefined || p.id !== retId || p.pj !== ret.pj || p.t > ret.t) continue;
    if (!best || p.t >= best.t) best = p;
  }
  if (!best) return null;
  if (best.cant <= 0) return best.deposito;
  return best.deposito * Math.min(1, ret.cant / best.cant);
}

/** Measured Master Chef talent: average of cant − (min+max)/2 over crafts with cant > 0. */
export function measureTalent(fabricadas: Libro['fabricadas']): TalentMeasure {
  let sum = 0;
  let samples = 0;
  for (const f of fabricadas) {
    if (f.cant <= 0 || f.min === undefined || f.max === undefined) continue;
    sum += f.cant - (f.min + f.max) / 2;
    samples++;
  }
  return { average: samples ? sum / samples : null, samples };
}

/** Every character seen in the history. */
export function characters(libro: Libro): string[] {
  const set = new Set<string>(Object.keys(libro.personajes));
  for (const list of [libro.compras, libro.publicadas, libro.ventas, libro.caducadas, libro.canceladas, libro.fabricadas]) {
    for (const e of list) if (e.pj) set.add(e.pj);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

function inFilter(e: { pj: string; t: number }, o: Pick<StatsOptions, 'pj' | 'from'>): boolean {
  return (o.pj === null || e.pj === o.pj) && e.t >= o.from;
}

interface Ledger {
  key: string;
  id: number | null;
  name: string;
}

function ledgerOf(
  e: { id?: number; nombre?: string },
  libro: Libro,
  o: Pick<StatsOptions, 'appNames' | 'nameOf'>
): Ledger {
  const id = resolveId(e, libro.nombres, o.appNames);
  if (id) return { key: String(id), id, name: e.nombre || o.nameOf(id) };
  return { key: `n:${e.nombre ?? '?'}`, id: null, name: e.nombre ?? 'Objeto desconocido' };
}

/** One event that moves money: a sale (income − cost) or a lost deposit. */
export interface MoneyEvent {
  key: string;
  name: string;
  t: number;
  profit: number;
}

function collect(
  libro: Libro,
  o: StatsOptions
): { dishes: Map<string, DishStats>; events: MoneyEvent[]; unmatched: number; nonDish: number } {
  const costs = dishCosts(libro, o.materials, o.marketPrice);
  const dishes = new Map<string, DishStats>();
  const events: MoneyEvent[] = [];
  const dish = (l: Ledger): DishStats => {
    let d = dishes.get(l.key);
    if (!d) {
      const c = l.id !== null ? costs.get(l.id) : undefined;
      d = {
        key: l.key,
        id: l.id,
        name: l.name,
        units: 0,
        income: 0,
        costPerDish: c ? c.perDish : null,
        unboughtMaterials: c?.unbought ?? false,
        cost: 0,
        lostDeposits: 0,
        profit: 0,
        profitPerDish: null,
        estimatedPerDish: l.id !== null ? (o.estimated.get(l.id) ?? null) : null,
      };
      dishes.set(l.key, d);
    }
    return d;
  };

  let nonDish = 0;
  for (const v of libro.ventas) {
    if (!inFilter(v, o)) continue;
    const l = ledgerOf(v, libro, o);
    if (l.id === null || !o.isDish(l.id)) {
      nonDish++;
      continue;
    }
    const d = dish(l);
    const income = v.bruto - v.comision;
    const cost = (d.costPerDish ?? 0) * v.cant;
    d.units += v.cant;
    d.income += income;
    d.cost += cost;
    events.push({ key: d.key, name: d.name, t: v.t, profit: income - cost });
  }

  let unmatched = 0;
  for (const r of [...libro.caducadas, ...libro.canceladas]) {
    if (!inFilter(r, o)) continue;
    const l = ledgerOf(r, libro, o);
    if (l.id === null || !o.isDish(l.id)) continue;
    const lost = lostDeposit(r, l.id ?? undefined, libro.publicadas);
    if (lost === null) {
      unmatched++;
      continue;
    }
    const d = dish(l);
    d.lostDeposits += lost;
    events.push({ key: d.key, name: d.name, t: r.t, profit: -lost });
  }

  for (const d of dishes.values()) {
    d.profit = d.income - d.cost - d.lostDeposits;
    d.profitPerDish = d.units > 0 ? d.profit / d.units : null;
  }
  return { dishes, events, unmatched, nonDish };
}

export function computeStats(libro: Libro, o: StatsOptions): Stats {
  const { dishes, unmatched, nonDish } = collect(libro, o);
  const list = [...dishes.values()].sort((a, b) => b.profit - a.profit);
  const totals: Totals = { units: 0, income: 0, cost: 0, lostDeposits: 0, profit: 0 };
  for (const d of list) {
    totals.units += d.units;
    totals.income += d.income;
    totals.cost += d.cost;
    totals.lostDeposits += d.lostDeposits;
    totals.profit += d.profit;
  }
  const count = <T extends { pj: string; t: number }>(xs: T[]) => xs.filter((x) => inFilter(x, o)).length;
  return {
    dishes: list,
    totals,
    talent: measureTalent(libro.fabricadas.filter((f) => inFilter(f, o) && f.id !== undefined && o.isDish(f.id))),
    unmatchedReturns: unmatched,
    nonDishSales: nonDish,
    counts: {
      ventas: count(libro.ventas),
      publicadas: count(libro.publicadas),
      compras: count(libro.compras),
      fabricadas: count(libro.fabricadas),
      devueltas: count(libro.caducadas) + count(libro.canceladas),
    },
  };
}

// ---------------------------------------------------------------- chart data

/** Local calendar day `YYYY-MM-DD` of a unix time. */
export function dayKey(t: number): string {
  const d = new Date(t * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface DailySeries {
  days: string[];
  /** Top dishes by profit, then "Otros" when more exist. One value per day. */
  series: { key: string; name: string; values: number[] }[];
}

/** Profit per day, split into the `top` most profitable dishes plus "Otros". */
export function dailyProfit(libro: Libro, o: StatsOptions, top = 5): DailySeries {
  const { events } = collect(libro, o);
  if (events.length === 0) return { days: [], series: [] };
  const totals = new Map<string, { name: string; profit: number }>();
  for (const e of events) {
    const s = totals.get(e.key) ?? { name: e.name, profit: 0 };
    s.profit += e.profit;
    totals.set(e.key, s);
  }
  const ranked = [...totals].sort((a, b) => b[1].profit - a[1].profit);
  const kept = new Set(ranked.slice(0, top).map(([k]) => k));
  const days = [...new Set(events.map((e) => dayKey(e.t)))].sort();
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const series = ranked.slice(0, top).map(([key, s]) => ({ key, name: s.name, values: days.map(() => 0) }));
  const others = { key: 'otros', name: 'Otros', values: days.map(() => 0) };
  for (const e of events) {
    const target = (kept.has(e.key) ? series.find((s) => s.key === e.key) : undefined) ?? others;
    const i = dayIndex.get(dayKey(e.t)) ?? 0;
    target.values[i] = (target.values[i] ?? 0) + e.profit;
  }
  if (ranked.length > top) series.push(others);
  return { days, series };
}
