import type { Recipe } from './types.js';
import { sellTiming, type RecipeRow, type SellTiming } from './calc.js';

export interface OwnedDishRow {
  product: number;
  units: number;
  nowPrice: number | null;
  mediaPrice: number | null;
  timing: SellTiming;
  nowValue: number | null;
  mediaValue: number | null;
  proceeds: number | null;
  cost: number | null;
  profit: number | null;
}

export interface OwnedDishTotals {
  nowValue: number | null;
  mediaValue: number | null;
  proceeds: number | null;
  cost: number | null;
  profit: number | null;
  /** Rows whose ingredient cost is unknown. */
  unknownCost: number;
}

export interface OwnedDishesResult {
  rows: OwnedDishRow[];
  totals: OwnedDishTotals;
}

/** Owned recipe products, valued at current/median prices and net of the configured auction fee. */
export function ownedDishes(
  recipes: Recipe[],
  marketRows: RecipeRow[],
  stock: Map<number, number>,
  costs: Map<number, { perDish: number }>,
  fee: number
): OwnedDishesResult {
  const products = new Set(recipes.map((recipe) => recipe.product));
  const market = new Map(marketRows.map((row) => [row.product, row]));
  const rows: OwnedDishRow[] = [];
  for (const product of products) {
    const units = stock.get(product) ?? 0;
    if (units <= 0) continue;
    const row = market.get(product);
    const nowPrice = row?.sell?.price ?? null;
    const mediaPrice = row?.mediaPrice ?? null;
    const nowValue = nowPrice === null ? null : units * nowPrice;
    const mediaValue = mediaPrice === null ? null : units * mediaPrice;
    const proceeds = nowValue === null ? null : nowValue * (1 - fee);
    const unitCost = costs.get(product)?.perDish;
    const cost = unitCost === undefined ? null : units * unitCost;
    rows.push({
      product,
      units,
      nowPrice,
      mediaPrice,
      timing: row?.sell && !row.sell.outlier ? sellTiming(row.sell.price, row.mediaPrice) : null,
      nowValue,
      mediaValue,
      proceeds,
      cost,
      profit: proceeds === null || cost === null ? null : proceeds - cost,
    });
  }
  const priority = (timing: SellTiming) => timing === 'good' ? 0 : timing === null ? 1 : 2;
  rows.sort((a, b) => priority(a.timing) - priority(b.timing) || (b.proceeds ?? -Infinity) - (a.proceeds ?? -Infinity));
  const sum = (field: 'nowValue' | 'mediaValue' | 'proceeds' | 'cost' | 'profit') =>
    rows.reduce((total, row) => total + (row[field] ?? 0), 0);
  return {
    rows,
    totals: {
      nowValue: sum('nowValue'),
      mediaValue: sum('mediaValue'),
      proceeds: sum('proceeds'),
      cost: sum('cost'),
      profit: sum('profit'),
      unknownCost: rows.filter((row) => row.cost === null).length,
    },
  };
}
