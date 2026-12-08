/**
 * Realized profit per dish from the «Libro de Subasta» history. Pure functions, money in copper.
 *
 * - Net income of a sale: bruto − fee. The fee is the addon's recorded `comision`; when it is
 *   missing it is derived from `neto` (bruto + deposito − neto), and only then estimated as
 *   bruto × the configured auction house cut. The returned deposit is not income.
 * - Lost deposits: each expired/cancelled auction of the dish (see `lostDeposit`).
 * - Material cost per dish: reagents of its crafts priced at what was paid (weighted average of
 *   the purchases). A reagent never bought is priced at the app's market/vendor price and marked
 *   estimated. Crafts that recorded no reagents use the recipe's reagents. A dish never crafted
 *   with a readable quantity uses one recipe craft / dishes per craft (estimated).
 * - Material cost of the dish = cost per dish × units sold (only the dishes actually sold).
 * - Profit = net income − material cost − lost deposits. Margin = profit / gross sales.
 * - Only dishes count: items that are a recipe product or appear in `fabricadas`.
 */
import { resolveId, type Libro } from './libro.js';
import { lostDeposit, weightedCosts } from './stats.js';

export interface RecipeInfo {
  reagents: [number, number][];
  /** Expected dishes per craft (talent included). */
  dishesPerCraft: number;
}

export interface ProfitOptions {
  /** Character "Nombre-Reino", or null for all. */
  pj: string | null;
  /** Unix seconds; sales and returns before it are left out (0 = all). */
  from: number;
  /** Configured auction house cut (0.05 faction house, 0.15 Blackwater). */
  defaultFee: number;
  /** Current market/vendor price of a material (copper per unit). */
  marketPrice: (id: number) => number | undefined;
  /** Recipe that creates an item, or undefined when the item is not a known dish. */
  recipeOf: (id: number) => RecipeInfo | undefined;
  /** Spanish name (lower-case) -> id from the app's own data. */
  appNames: Map<string, number>;
  nameOf: (id: number) => string;
}

export interface DishProfit {
  id: number;
  name: string;
  units: number;
  gross: number;
  fees: number;
  /** Some fee was not recorded and was estimated with the configured cut. */
  feesEstimated: boolean;
  netIncome: number;
  lostDeposits: number;
  costPerDish: number | null;
  materialCost: number;
  /** Some material was priced at market/vendor price, or quantities came from the recipe. */
  materialsEstimated: boolean;
  profit: number;
  /** profit / gross, or null without sales. */
  margin: number | null;
}

export interface ProfitReport {
  dishes: DishProfit[];
  /** Sales whose item could not be identified (no id, unknown name). */
  unresolvedSales: number;
  /** Sales of items that are not dishes (resold materials, etc.), left out. */
  otherSales: number;
}

/** Fee paid on one sale and whether it was estimated. */
export function saleFee(
  v: { bruto: number; comision: number; neto?: number; deposito?: number },
  defaultFee: number
): { fee: number; estimated: boolean } {
  if (v.comision > 0 || v.bruto <= 0) return { fee: v.comision, estimated: false };
  if (v.neto !== undefined) {
    const derived = v.bruto + (v.deposito ?? 0) - v.neto;
    if (derived > 0) return { fee: derived, estimated: false };
  }
  return { fee: Math.round(v.bruto * defaultFee), estimated: true };
}

/** Item names learned from the history itself: entries that carry both name and id. */
export function libroNameIndex(libro: Pick<Libro, 'ventas' | 'caducadas' | 'canceladas'>): Map<string, number> {
  const index = new Map<string, number>();
  for (const e of [...libro.ventas, ...libro.caducadas, ...libro.canceladas]) {
    if (e.id && e.nombre && !index.has(e.nombre.toLowerCase())) index.set(e.nombre.toLowerCase(), e.id);
  }
  return index;
}

/** Material cost per dish of each item: from its crafts, else from its recipe (estimated). */
export function materialCosts(
  libro: Pick<Libro, 'compras' | 'fabricadas'>,
  o: Pick<ProfitOptions, 'marketPrice' | 'recipeOf'>
): (id: number) => { perDish: number; estimated: boolean } | null {
  const paid = weightedCosts(libro.compras);
  const price = (reagent: number): { unit: number; estimated: boolean } => {
    const bought = paid.get(reagent);
    if (bought !== undefined) return { unit: bought, estimated: false };
    return { unit: o.marketPrice(reagent) ?? 0, estimated: true };
  };
  const sums = new Map<number, { cost: number; dishes: number; estimated: boolean }>();
  for (const f of libro.fabricadas) {
    if (!f.id || f.cant <= 0) continue;
    const s = sums.get(f.id) ?? { cost: 0, dishes: 0, estimated: false };
    let reagents = f.reactivos;
    if (reagents.length === 0) {
      const recipe = o.recipeOf(f.id);
      if (!recipe) continue;
      reagents = recipe.reagents;
      s.estimated = true;
    }
    for (const [reagent, qty] of reagents) {
      const p = price(reagent);
      s.cost += qty * p.unit;
      if (p.estimated) s.estimated = true;
    }
    s.dishes += f.cant;
    sums.set(f.id, s);
  }
  return (id) => {
    const s = sums.get(id);
    if (s && s.dishes > 0) return { perDish: s.cost / s.dishes, estimated: s.estimated };
    const recipe = o.recipeOf(id);
    if (!recipe || recipe.dishesPerCraft <= 0) return null;
    let cost = 0;
    for (const [reagent, qty] of recipe.reagents) cost += qty * price(reagent).unit;
    return { perDish: cost / recipe.dishesPerCraft, estimated: true };
  };
}

function inFilter(e: { pj: string; t: number }, o: Pick<ProfitOptions, 'pj' | 'from'>): boolean {
  return (o.pj === null || e.pj === o.pj) && e.t >= o.from;
}

/** Dishes ranked by realized profit (highest first). */
export function dishProfits(libro: Libro, o: ProfitOptions): ProfitReport {
  const names = new Map([...o.appNames, ...libroNameIndex(libro)]);
  const crafted = new Set(libro.fabricadas.map((f) => f.id).filter((id): id is number => !!id));
  const isDish = (id: number) => crafted.has(id) || o.recipeOf(id) !== undefined;
  const costOf = materialCosts(libro, o);
  const dishes = new Map<number, DishProfit>();
  const dish = (id: number, nombre: string | undefined): DishProfit => {
    let d = dishes.get(id);
    if (!d) {
      const c = costOf(id);
      d = {
        id,
        name: nombre || o.nameOf(id),
        units: 0,
        gross: 0,
        fees: 0,
        feesEstimated: false,
        netIncome: 0,
        lostDeposits: 0,
        costPerDish: c ? c.perDish : null,
        materialCost: 0,
        materialsEstimated: c?.estimated ?? false,
        profit: 0,
        margin: null,
      };
      dishes.set(id, d);
    }
    return d;
  };

  let unresolvedSales = 0;
  let otherSales = 0;
  for (const v of libro.ventas) {
    if (!inFilter(v, o)) continue;
    const id = resolveId(v, libro.nombres, names);
    if (!id) {
      unresolvedSales++;
      continue;
    }
    if (!isDish(id)) {
      otherSales++;
      continue;
    }
    const d = dish(id, v.nombre);
    const { fee, estimated } = saleFee(v, o.defaultFee);
    d.units += v.cant;
    d.gross += v.bruto;
    d.fees += fee;
    d.netIncome += v.bruto - fee;
    if (estimated) d.feesEstimated = true;
  }

  for (const r of [...libro.caducadas, ...libro.canceladas]) {
    if (!inFilter(r, o)) continue;
    const id = resolveId(r, libro.nombres, names);
    if (!id || !isDish(id)) continue;
    const lost = lostDeposit(r, id, libro.publicadas);
    if (lost) dish(id, r.nombre).lostDeposits += lost;
  }

  for (const d of dishes.values()) {
    d.materialCost = (d.costPerDish ?? 0) * d.units;
    d.profit = d.netIncome - d.materialCost - d.lostDeposits;
    d.margin = d.gross > 0 ? d.profit / d.gross : null;
  }
  const list = [...dishes.values()].sort((a, b) => b.profit - a.profit);
  return { dishes: list, unresolvedSales, otherSales };
}
