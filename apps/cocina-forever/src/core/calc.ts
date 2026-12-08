/**
 * Profit, oven, stock and shopping-list math. Pure functions, all prices in copper per unit.
 */
import type { ItemPrice, Recipe } from './types.js';

export const OVEN_ITEM_ID = 279982;

export interface Settings {
  /** Master Chef legacy talent, percent (0–50). */
  talent: number;
  /** Auction house cut as a fraction (0.05 faction house, 0.15 Blackwater). */
  fee: number;
  /** Share of the daily sales we aim to cover, fraction (0.10 = 10 %). */
  share: number;
  /** Maximum crafts suggested per dish. */
  maxPerDish: number;
  /** How long a placed Iron Oven lasts, minutes. */
  ovenMinutes: number;
  /** Seconds per craft at the oven. */
  secondsPerCraft: number;
}

export const DEFAULT_SETTINGS: Settings = {
  talent: 40,
  fee: 0.05,
  share: 0.1,
  maxPerDish: 200,
  ovenMinutes: 5,
  secondsPerCraft: 3,
};

/** Auction house cut for a faction: Blackwater (neutral) charges 15 %, faction houses 5 %. */
export function feeFor(faction: string): number {
  return faction === 'neutral' ? 0.15 : 0.05;
}

/** Dishes per craft: average of min and max plus the talent's chance of one extra. */
export function dishesPerCraft(min: number, max: number, talentPercent: number): number {
  return (min + max) / 2 + talentPercent / 100;
}

/** Crafts one oven allows while it stands. */
export function craftsPerOven(ovenMinutes: number, secondsPerCraft: number): number {
  if (secondsPerCraft <= 0) return 0;
  return Math.floor((ovenMinutes * 60) / secondsPerCraft);
}

/** Oven share of each craft: oven price spread over the crafts it allows. */
export function ovenCostPerCraft(ovenPrice: number, ovenMinutes: number, secondsPerCraft: number): number {
  const crafts = craftsPerOven(ovenMinutes, secondsPerCraft);
  return crafts > 0 ? ovenPrice / crafts : 0;
}

/** Days the current listings last at the regional sale rate. Infinity when nothing sells. */
export function stockDays(qtyListed: number, soldPerDay: number): number {
  if (qtyListed <= 0) return 0;
  return soldPerDay > 0 ? qtyListed / soldPerDay : Infinity;
}

export type StockLevel = 'green' | 'yellow' | 'red';

export function stockLevel(days: number): StockLevel {
  if (days < 1) return 'green';
  if (days <= 3) return 'yellow';
  return 'red';
}

/** Outlier thresholds: few units listed, barely selling, priced well above the usual sale. */
export const OUTLIER = { maxQty: 50, maxSoldPerDay: 5, spikeRatio: 1.25 };

/**
 * A lowest buyout is suspicious when very few units are listed, it barely sells and it sits
 * well above TSM's average sale price (e.g. Spinefin Halibut at 88s with 28 listed).
 */
export function isOutlier(p: Pick<ItemPrice, 'minp' | 'qty' | 'spd' | 'avg'>): boolean {
  return (
    p.qty > 0 &&
    p.qty <= OUTLIER.maxQty &&
    p.spd < OUTLIER.maxSoldPerDay &&
    p.avg > 0 &&
    p.minp > OUTLIER.spikeRatio * p.avg
  );
}

export interface AhPrice {
  price: number;
  outlier: boolean;
}

/** The auction price we trust: minp, or TSM's average sale when minp is an outlier. */
export function ahPrice(p: ItemPrice | undefined): AhPrice | null {
  if (!p || p.minp <= 0 || p.qty <= 0) return null;
  if (isOutlier(p)) return { price: p.avg, outlier: true };
  return { price: p.minp, outlier: false };
}

export type Where = 'ah' | 'vendor' | 'craft';

export interface UnitPrice {
  price: number;
  where: Where;
  outlier: boolean;
}

export interface PriceContext {
  prices: Record<string, ItemPrice>;
  /** Vendor buy price per item id (estimates or the user's own). */
  vendor: Record<string, number>;
  /** Cost of one dish of a craftable reagent, when it has no other price. */
  craftCost?: Record<string, number>;
}

/** Unit price of an ingredient: the cheaper of auction (minp) and vendor; craft as last resort. */
export function unitPrice(id: number, ctx: PriceContext): UnitPrice | null {
  const ah = ahPrice(ctx.prices[id]);
  const vendor = ctx.vendor[id];
  if (vendor !== undefined && vendor > 0 && (!ah || vendor <= ah.price)) {
    return { price: vendor, where: 'vendor', outlier: false };
  }
  if (ah) return { price: ah.price, where: 'ah', outlier: ah.outlier };
  const craft = ctx.craftCost?.[id];
  if (craft !== undefined && craft > 0) return { price: craft, where: 'craft', outlier: false };
  return null;
}

export interface RecipeCost {
  cost: number;
  complete: boolean;
  missing: number[];
}

/** Σ quantity × unit price of each reagent. `complete` is false when a reagent has no price. */
export function recipeCost(reagents: [number, number][], ctx: PriceContext): RecipeCost {
  let cost = 0;
  const missing: number[] = [];
  for (const [id, qty] of reagents) {
    const unit = unitPrice(id, ctx);
    if (unit) cost += qty * unit.price;
    else missing.push(id);
  }
  return { cost, complete: missing.length === 0, missing };
}

/** Profit per craft: dishes × price × (1 − fee) − ingredients − oven share. */
export function profitPerCraft(
  dishes: number,
  sellPrice: number,
  fee: number,
  cost: number,
  ovenCost: number
): number {
  return dishes * sellPrice * (1 - fee) - cost - ovenCost;
}

/** Crafts worth making: our share of daily sales in dishes, capped; oven dishes to one oven. */
export function suggestedCrafts(
  soldPerDay: number,
  dishes: number,
  s: Pick<Settings, 'share' | 'maxPerDish' | 'ovenMinutes' | 'secondsPerCraft'>,
  needsOven: boolean
): number {
  if (dishes <= 0) return 0;
  let n = Math.min(s.maxPerDish, Math.floor((soldPerDay * s.share) / dishes));
  if (needsOven) n = Math.min(n, craftsPerOven(s.ovenMinutes, s.secondsPerCraft));
  return Math.max(0, n);
}

export interface RecipeRow {
  recipe: Recipe;
  product: number;
  known: boolean;
  oven: boolean;
  dishes: number;
  cost: number;
  complete: boolean;
  ovenCost: number;
  sell: AhPrice | null;
  profit: number | null;
  soldPerDay: number;
  listed: number;
  stockDays: number;
  suggested: number;
}

export interface BuildRowsInput {
  recipes: Recipe[];
  known: Map<number, { min: number; max: number }>;
  ovenRecipes: Set<number>;
  ctx: PriceContext;
  settings: Settings;
}

export function buildRows({ recipes, known, ovenRecipes, ctx, settings }: BuildRowsInput): RecipeRow[] {
  const oven = ahPrice(ctx.prices[OVEN_ITEM_ID]);
  const ovenShare = oven ? ovenCostPerCraft(oven.price, settings.ovenMinutes, settings.secondsPerCraft) : 0;
  return recipes.map((recipe) => {
    const k = known.get(recipe.product);
    // Known entries without yields (min/max 0) fall back to Umbral's quantity per craft.
    const min = k && k.min > 0 ? k.min : recipe.qty;
    const max = k && k.max > 0 ? k.max : recipe.qty;
    const dishes = dishesPerCraft(min, max, settings.talent);
    const needsOven = ovenRecipes.has(recipe.product);
    const { cost, complete } = recipeCost(recipe.reagents, ctx);
    const ovenCost = needsOven ? ovenShare : 0;
    const p = ctx.prices[recipe.product];
    const sell = ahPrice(p);
    const profit = sell ? profitPerCraft(dishes, sell.price, settings.fee, cost, ovenCost) : null;
    const soldPerDay = p?.spd ?? 0;
    const listed = p?.qty ?? 0;
    return {
      recipe,
      product: recipe.product,
      known: Boolean(k),
      oven: needsOven,
      dishes,
      cost,
      complete: complete && (!needsOven || Boolean(oven)),
      ovenCost,
      sell,
      profit,
      soldPerDay,
      listed,
      stockDays: stockDays(listed, soldPerDay),
      suggested: suggestedCrafts(soldPerDay, dishes, settings, needsOven),
    };
  });
}

/**
 * "✨ Sugerir": among known recipes with profit > 0, a complete cost, an untrusted-free sale
 * price and under 3 days of stock, the 5 with the highest profit × suggested crafts.
 */
export function suggest(rows: RecipeRow[], limit = 5): Map<number, number> {
  const picks = rows
    .filter(
      (r) =>
        r.known &&
        r.complete &&
        r.profit !== null &&
        r.profit > 0 &&
        r.sell !== null &&
        !r.sell.outlier &&
        r.stockDays < 3 &&
        r.suggested > 0
    )
    .sort((a, b) => (b.profit ?? 0) * b.suggested - (a.profit ?? 0) * a.suggested)
    .slice(0, limit);
  return new Map(picks.map((r) => [r.product, r.suggested]));
}

export interface ShoppingIngredient {
  id: number;
  need: number;
  have: number;
  buy: number;
  unit: UnitPrice | null;
  /** Cost of what we still have to buy. */
  cost: number;
}

export interface ShoppingList {
  dishes: { product: number; crafts: number; dishes: number; oven: boolean }[];
  ingredients: ShoppingIngredient[];
  ovens: { needed: number; have: number; buy: number; unit: number | null; hours: number };
  totals: { spend: number; dishes: number; revenue: number; profit: number };
}

/** Builds the shopping list for a plan (product id -> crafts), subtracting what the bags hold. */
export function shoppingList(
  rows: RecipeRow[],
  plan: Map<number, number>,
  have: Record<number, number>,
  ctx: PriceContext,
  settings: Settings
): ShoppingList {
  const byProduct = new Map(rows.map((r) => [r.product, r]));
  const need = new Map<number, number>();
  const dishes: ShoppingList['dishes'] = [];
  let ovenCrafts = 0;
  let totalDishes = 0;
  let revenue = 0;
  let profit = 0;

  for (const [product, crafts] of plan) {
    const row = byProduct.get(product);
    if (!row || crafts <= 0) continue;
    const made = crafts * row.dishes;
    dishes.push({ product, crafts, dishes: made, oven: row.oven });
    totalDishes += made;
    if (row.oven) ovenCrafts += crafts;
    if (row.sell) revenue += made * row.sell.price * (1 - settings.fee);
    if (row.profit !== null) profit += crafts * row.profit;
    for (const [id, qty] of row.recipe.reagents) need.set(id, (need.get(id) ?? 0) + qty * crafts);
  }

  const ingredients: ShoppingIngredient[] = [...need].map(([id, n]) => {
    const owned = have[id] ?? 0;
    const buy = Math.max(0, n - owned);
    const unit = unitPrice(id, ctx);
    return { id, need: n, have: owned, buy, unit, cost: unit ? buy * unit.price : 0 };
  });

  const perOven = craftsPerOven(settings.ovenMinutes, settings.secondsPerCraft);
  const ovensNeeded = ovenCrafts > 0 && perOven > 0 ? Math.ceil(ovenCrafts / perOven) : 0;
  const ovensHave = have[OVEN_ITEM_ID] ?? 0;
  const ovensBuy = Math.max(0, ovensNeeded - ovensHave);
  const ovenUnit = ahPrice(ctx.prices[OVEN_ITEM_ID])?.price ?? null;

  const spend = ingredients.reduce((s, i) => s + i.cost, 0) + ovensBuy * (ovenUnit ?? 0);
  return {
    dishes,
    ingredients,
    ovens: { needed: ovensNeeded, have: ovensHave, buy: ovensBuy, unit: ovenUnit, hours: ovensNeeded },
    totals: { spend, dishes: totalDishes, revenue, profit },
  };
}
