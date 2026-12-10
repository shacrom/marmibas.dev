/** Suggested auction listing price and daily sales pace. */
import { breakEvenPrice, MARKET_SHARE, usualPrice, type PriceContext, type RecipeRow, type Settings } from './calc.js';
import { unitsUpTo } from './depth.js';
import { CHEAP_RATIO } from './trends.js';
import type { TrendPoint } from './types.js';

export interface PublishAdvice {
  precio: number;
  dia: number | null;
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
  const dia = row.soldPerDay === null ? null : Math.round(Math.max(0, row.soldPerDay - below) * MARKET_SHARE);
  return { precio, dia, esperar };
}

/** Days for a recipe's auction purchase to pay back from sales at the suggested listing price. */
export function recipePaybackDays(
  row: RecipeRow,
  publish: PublishAdvice | null,
  recipePrice: number | null | undefined,
  fee: number,
): number | undefined {
  if (recipePrice === null || recipePrice === undefined || recipePrice <= 0 || !publish || publish.dia === null || !row.complete || !row.sell) return undefined;
  const dailyProfit = recipeDailyProfit(row, publish, fee);
  return dailyProfit > 0 ? Math.max(0.01, recipePrice / dailyProfit) : undefined;
}

/** Expected copper profit per day from one seller's share of dish sales at the suggested price. */
export function recipeDailyProfit(row: RecipeRow, publish: PublishAdvice | null, fee: number): number {
  if (!publish || publish.dia === null || !row.complete || !row.sell) return 0;
  return (row.dishes * Math.min(publish.precio, row.sell.price) * (1 - fee) - row.cost - row.ovenCost)
    * publish.dia / Math.max(0.01, row.dishes);
}
