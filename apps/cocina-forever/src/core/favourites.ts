import type { Recipe } from './types.js';
import { bulkUnitPrice, type PriceContext } from './calc.js';

export interface FavouriteReagent {
  id: number;
  /** Favourite recipe product ids that use this reagent. */
  products: number[];
  /** Total reagent units for recipes with a positive planned craft quantity. */
  units: number;
}

export interface FavouriteShoppingItem {
  id: number;
  /** Favourite recipe product ids that use this reagent. */
  products: number[];
  /** Null when none of the favourite recipes using this reagent has a planned quantity. */
  units: number | null;
  where: 'ah' | 'vendor' | null;
  unitPrice: number | null;
  cost: number | null;
}

/** Aggregate reagents used by favourite recipes and the planned units to make. */
export function favouriteReagents(
  recipes: Recipe[],
  favourites: Iterable<number>,
  quantities: Record<string, number>
): FavouriteReagent[] {
  const wanted = new Set(favourites);
  const aggregated = new Map<number, FavouriteReagent>();
  for (const recipe of recipes) {
    if (!wanted.has(recipe.product)) continue;
    const crafts = Math.max(0, Math.floor(quantities[String(recipe.product)] ?? 0));
    for (const [id, perCraft] of recipe.reagents) {
      let row = aggregated.get(id);
      if (!row) {
        row = { id, products: [], units: 0 };
        aggregated.set(id, row);
      }
      row.products.push(recipe.product);
      row.units += crafts * perCraft;
    }
  }
  return [...aggregated.values()].sort((a, b) => a.id - b.id);
}

/** Aggregate favourite recipe needs and price each planned batch using the normal bulk choice. */
export function favouriteShopping(
  recipes: Recipe[],
  favourites: Iterable<number>,
  quantities: Record<string, number>,
  ctx: PriceContext,
): FavouriteShoppingItem[] {
  const wanted = new Set(favourites);
  const aggregated = new Map<number, { products: number[]; units: number; hasQuantity: boolean }>();
  for (const recipe of recipes) {
    if (!wanted.has(recipe.product)) continue;
    const crafts = Math.max(0, Math.floor(quantities[String(recipe.product)] ?? 0));
    for (const [id, perCraft] of recipe.reagents) {
      let row = aggregated.get(id);
      if (!row) {
        row = { products: [], units: 0, hasQuantity: false };
        aggregated.set(id, row);
      }
      row.products.push(recipe.product);
      row.units += crafts * perCraft;
      row.hasQuantity ||= crafts > 0;
    }
  }
  return [...aggregated].map(([id, row]) => {
    if (!row.hasQuantity || row.units <= 0) {
      const unit = bulkUnitPrice(id, 1, ctx);
      return { id, products: row.products, units: null, where: unit?.where === 'ah' || unit?.where === 'vendor' ? unit.where : null, unitPrice: unit?.where === 'ah' || unit?.where === 'vendor' ? unit.price : null, cost: null };
    }
    const unit = bulkUnitPrice(id, row.units, ctx);
    const where = unit?.where === 'ah' || unit?.where === 'vendor' ? unit.where : null;
    const unitPrice = where ? unit!.price : null;
    return { id, products: row.products, units: row.units, where, unitPrice, cost: unitPrice === null ? null : unitPrice * row.units };
  }).sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || a.id - b.id);
}
