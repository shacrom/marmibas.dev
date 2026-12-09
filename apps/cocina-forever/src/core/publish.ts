/** Suggested auction listing price and daily sales pace. */
import { breakEvenPrice, usualPrice, type PriceContext, type RecipeRow, type Settings } from './calc.js';
import { unitsUpTo } from './depth.js';
import { CHEAP_RATIO } from './trends.js';
import type { TrendPoint } from './types.js';

export interface PublishAdvice {
  precio: number;
  dia: number;
  esperar: boolean;
}

/** Price just below the current cheapest listing, respecting profitability and a judged usual-price floor. */
export function publishAdvice(
  row: RecipeRow,
  ctx: PriceContext,
  trends: Record<string, TrendPoint> | undefined,
  settings: Pick<Settings, 'fee'>
): PublishAdvice | null {
  if (!row.sell || row.sell.outlier) return null;
  const floor = Math.max(breakEvenPrice(row, settings.fee) ?? 0, (usualPrice(row.product, trends) ?? 0) * CHEAP_RATIO);
  const undercut = Math.max(1, row.sell.price - 1);
  const esperar = floor > row.sell.price;
  const precio = Math.round(Math.max(floor, undercut));
  const below = unitsUpTo(ctx.depth?.items[String(row.product)], precio);
  return { precio, dia: Math.round(Math.max(0, row.soldPerDay - below)), esperar };
}

/** Days for a recipe's auction purchase to pay back from sales at the suggested listing price. */
export function recipePaybackDays(
  row: RecipeRow,
  publish: PublishAdvice | null,
  recipePrice: number | null | undefined,
  fee: number,
): number | undefined {
  if (recipePrice === null || recipePrice === undefined || recipePrice <= 0 || !publish || !row.complete || !row.sell) return undefined;
  const dailyProfit = (row.dishes * Math.min(publish.precio, row.sell.price) * (1 - fee) - row.cost - row.ovenCost)
    * publish.dia / Math.max(0.01, row.dishes);
  return dailyProfit > 0 ? Math.max(0.01, recipePrice / dailyProfit) : undefined;
}