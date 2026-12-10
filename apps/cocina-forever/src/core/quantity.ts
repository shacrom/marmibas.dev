/** Batch math for planned ingredient costs and profit estimates. */
import { ladderCost, type Ladder } from './depth.js';
import { trendPrice, unitPrice, type PriceContext, type RecipeRow } from './calc.js';

export interface QuantityResult {
  crafts: number;
  dishes: number;
  ingredientCost: number | null;
  cost: number | null;
  costPerCraft: number | null;
  costPerDish: number | null;
  usualCost: number | null;
  ratio: number | null;
  sell: number | null;
  revenue: number | null;
  profitPerDish: number | null;
  profitTotal: number | null;
  complete: boolean;
  missing: number[];
  short: number[];
  estimated: number[];
  ingredientDetails: { id: number; units: number; cost: number | null; usual: number | null }[];
}

/** Price one ingredient batch with unitPrice's vendor choice and the auction ladder. */
function ingredientBatch(id: number, qtyPerCraft: number, crafts: number, ctx: PriceContext): {
  cost: number | null; usual: number | null; missing: boolean; short: boolean; estimated: boolean;
} {
  const units = qtyPerCraft * crafts;
  const unit = unitPrice(id, ctx);
  if (!unit) return { cost: null, usual: null, missing: true, short: false, estimated: false };
  if (unit.where !== 'ah') {
    return { cost: unit.price * units, usual: unit.where === 'vendor' ? unit.price * units : null, missing: false, short: false, estimated: false };
  }

  const ladder: Ladder | undefined = ctx.depth?.items[String(id)];
  const walked = ladderCost(ladder, units);
  const truncated = Boolean(ctx.depth?.truncated?.[String(id)]);
  const current = ctx.prices[String(id)]?.minp;
  const listed = ctx.prices[String(id)]?.qty;
  const auctionCost = walked ? Math.max((current ?? 0) * units, walked.cost) : unit.price * units;
  const short = Boolean((walked ? walked.short : listed !== undefined && listed < units) && !truncated);
  const estimated = Boolean(walked?.short && truncated);
  const usual = trendPrice(id, ctx.trends);
  return {
    cost: auctionCost,
    usual: usual === null ? null : usual * units,
    missing: false,
    short,
    estimated,
  };
}

/** Pure batch estimate for one recipe row. Prices/costs are copper. */
export function quantityFor(row: RecipeRow, crafts: number, ctx: PriceContext, fee: number): QuantityResult {
  const n = Math.max(0, Math.floor(crafts));
  const dishes = n * row.dishes;
  let cost = row.ovenCost * n;
  let ingredientCost = 0;
  let usualCost = 0;
  let complete = row.complete;
  const missing: number[] = [];
  const short: number[] = [];
  const estimated: number[] = [];
  const ingredientDetails: QuantityResult['ingredientDetails'] = [];
  for (const [id, qty] of row.recipe.reagents) {
    const part = ingredientBatch(id, qty, n, ctx);
    ingredientDetails.push({ id, units: qty * n, cost: part.cost, usual: part.usual });
    if (part.cost === null) {
      complete = false;
      missing.push(id);
      continue;
    }
    cost += part.cost;
    ingredientCost += part.cost;
    if (part.usual === null) usualCost = NaN;
    else if (Number.isFinite(usualCost)) usualCost += part.usual;
    if (part.short) short.push(id);
    if (part.estimated) estimated.push(id);
  }
  const knownUsual = Number.isFinite(usualCost) && usualCost > 0 ? usualCost : null;
  const sell = row.sell?.price ?? null;
  const revenue = complete && sell !== null ? dishes * sell * (1 - fee) : null;
  const profitTotal = revenue === null ? null : revenue - cost;
  return {
    crafts: n,
    dishes,
    ingredientCost: complete ? ingredientCost : null,
    cost: complete ? cost : null,
    costPerCraft: complete && n ? cost / n : null,
    costPerDish: complete && dishes ? cost / dishes : null,
    usualCost: complete ? knownUsual : null,
    ratio: complete && knownUsual !== null && knownUsual > 0 ? ingredientCost / knownUsual - 1 : null,
    sell,
    revenue,
    profitPerDish: profitTotal !== null && dishes ? profitTotal / dishes : null,
    profitTotal,
    complete,
    missing,
    short,
    estimated,
    ingredientDetails,
  };
}
