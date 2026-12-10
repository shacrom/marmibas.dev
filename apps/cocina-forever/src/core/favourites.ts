import type { Recipe } from './types.js';

export interface FavouriteReagent {
  id: number;
  /** Favourite recipe product ids that use this reagent. */
  products: number[];
  /** Total reagent units for recipes with a positive planned craft quantity. */
  units: number;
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
