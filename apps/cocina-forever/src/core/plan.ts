/**
 * Building blocks shared by the page and the server (sync and «qué cocinar»): the price context
 * with Blizzard prices, and the item ids worth keeping from the player's files.
 */
import { dishesPerCraft, OVEN_ITEM_ID, recipeCost, type PriceContext } from './calc.js';
import { mergeScanPrices, type PriceSource, type ScanItem } from './scan.js';
import type { ItemPrice, Recipe, StaticData, TrendPoint } from './types.js';
import { resolveVendorPrices } from './vendor.js';
import type { LibroMercaderPrices } from './libro.js';

export interface PriceContextInput {
  prices: Record<string, ItemPrice>;
  /** Blizzard snapshot time in use (unix seconds). */
  updated: number;
  /** Legacy scan accepted by the in-game add-on while old state documents expire. */
  scanItems?: Record<string, ScanItem> | null;
  recipes: Recipe[];
  trends?: Record<string, TrendPoint>;
  staticItems: StaticData['items'];
  mercader?: LibroMercaderPrices;
  /** Legacy settings field; accepted for compatibility but never applied. */
  vendorOverrides?: Record<string, number>;
  /** Use observed in-game buy prices instead of legacy estimates. */
  includeKnownVendorPrices?: boolean;
}

export function buildPriceContext(input: PriceContextInput): { ctx: PriceContext; sources: Record<string, PriceSource> } {
  const resolvedVendor = resolveVendorPrices(input.staticItems, input.mercader, input.includeKnownVendorPrices ?? false);
  const merged = mergeScanPrices(input.prices, input.scanItems ?? null, input.updated);
  const ctx: PriceContext = { prices: merged.prices, vendor: resolvedVendor.prices, vendorSources: resolvedVendor.sources, trends: input.trends };
  // A reagent that is itself a dish can be made: its cost per dish is the last-resort price.
  const craftCost: Record<string, number> = {};
  for (const r of input.recipes) {
    const c = recipeCost(r.reagents, ctx);
    if (c.complete) craftCost[r.product] = c.cost / dishesPerCraft(r.qty, r.qty);
  }
  ctx.craftCost = craftCost;
  return { ctx, sources: merged.sources };
}

/** Item ids worth keeping from player files: every cooking product, reagent and the oven. */
export function cookingIds(recipes: Recipe[], staticData: Pick<StaticData, 'items'>): Set<number> {
  const ids = new Set<number>(Object.keys(staticData.items).map(Number));
  ids.add(OVEN_ITEM_ID);
  for (const r of recipes) {
    ids.add(r.product);
    for (const [id] of r.reagents) ids.add(id);
    for (const id of r.taughtBy) ids.add(id);
  }
  return ids;
}

/** Product ids of cooking recipes, to keep only cooking from CraftProfit.lua. */
export function cookingProducts(recipes: Recipe[], staticData: Pick<StaticData, 'sources'>): Set<number> {
  return new Set([...recipes.map((r) => r.product), ...Object.keys(staticData.sources).map(Number)]);
}
