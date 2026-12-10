/**
 * Profit, oven, stock and shopping-list math. Pure functions, all prices in copper per unit.
 */
import { ladderCost, type MarketDepth } from './depth.js';
import type { DishLimit } from './limit.js';
import { ownSoldPerDay, type OwnSales } from './sales.js';
import { MIN_SAMPLES, OUTLIER_MIN_SAMPLES, recipeIngredientsVerdict } from './trends.js';
import type { ItemPrice, Recipe, TrendPoint } from './types.js';
import type { VendorPriceSource } from './vendor.js';

export const OVEN_ITEM_ID = 279982;
/** Fixed Master Chef talent chance to produce one extra dish. */
export const TALENT_PERCENT = 50;
/** Share of a dish's daily market sales one seller can realistically take. */
export const MARKET_SHARE = 0.25;
/** Quantity columns shown in the recipes table, in crafts (recetas). */
export const QUANTITY_BATCHES = [100, 300, 600, 800, 1000, 1200] as const;
/** Price differences up to this share of the usual median are treated as normal. */
export const NOW_PRICE_NORMAL_THRESHOLD = 0.05;

export type NowPriceVerdict = 'barato' | 'normal' | 'caro' | 'sin-media';

/** Classify a relative price difference using the shared normal-price threshold. */
export function nowPriceRatioVerdict(ratio: number | null): NowPriceVerdict {
  if (ratio === null || !Number.isFinite(ratio)) return 'sin-media';
  if (ratio <= -NOW_PRICE_NORMAL_THRESHOLD) return 'barato';
  if (ratio >= NOW_PRICE_NORMAL_THRESHOLD) return 'caro';
  return 'normal';
}

/** Classify a current ingredient price against its usual median (±5 % is normal). */
export function nowPriceVerdict(current: number | null, usual: number | null): NowPriceVerdict {
  if (current === null || current <= 0 || usual === null || usual <= 0) return 'sin-media';
  return nowPriceRatioVerdict(current / usual - 1);
}

export interface Settings {
  /** Auction house cut as a fraction (0.05 faction house, 0.15 Blackwater). */
  fee: number;
  /** Share of the daily sales we aim to cover, fraction (0.10 = 10 %). */
  share: number;
  /** Optional manual cap on crafts per dish; null = no cap. */
  maxPerDish: number | null;
  /** How long a placed Iron Oven lasts, minutes. */
  ovenMinutes: number;
  /** Seconds per craft at the oven. */
  secondsPerCraft: number;
}

export const DEFAULT_SETTINGS: Settings = {
  fee: 0.05,
  share: 0.1,
  maxPerDish: null,
  ovenMinutes: 5,
  secondsPerCraft: 3,
};

/** Auction house cut for a faction: Blackwater (neutral) charges 15 %, faction houses 5 %. */
export function feeFor(faction: string): number {
  return faction === 'neutral' ? 0.15 : 0.05;
}

/** Dishes per craft: average of min and max plus the fixed chance of one extra. */
export function dishesPerCraft(min: number, max: number): number {
  return (min + max) / 2 + TALENT_PERCENT / 100;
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

/** Days of supply are unknown without a reliable market sales rate. */
export function stockDays(qtyListed: number, soldPerDay: number | null): number | null {
  if (soldPerDay === null) return null;
  if (qtyListed <= 0) return 0;
  return soldPerDay > 0 ? qtyListed / soldPerDay : Infinity;
}

export type StockLevel = 'green' | 'yellow' | 'red';

export function stockLevel(days: number): StockLevel {
  if (days < 1) return 'green';
  if (days <= 3) return 'yellow';
  return 'red';
}

/** Outlier thresholds: few units listed and priced well above the usual sale. */
export const OUTLIER = { maxQty: 50, spikeRatio: 1.25 };

/**
 * A lowest buyout is suspicious when few units are listed and it sits well above the usual price
 * in our own history.
 */
export function isOutlier(p: Pick<ItemPrice, 'minp' | 'qty'>, usual: number | null = null): boolean {
  return (
    p.qty > 0 &&
    p.qty <= OUTLIER.maxQty &&
    usual !== null && usual > 0 &&
    p.minp > OUTLIER.spikeRatio * usual
  );
}

export interface AhPrice {
  price: number;
  outlier: boolean;
}

/** Dishes priced below one silver are omitted from the live cooking views. */
export const MIN_DISH_PRICE = 100;

/** Keep dishes with no sale price; otherwise require at least one silver. */
export function dishPriceVisible(sell: AhPrice | null | undefined): boolean {
  return sell === null || sell === undefined || sell.price >= MIN_DISH_PRICE;
}

/** The auction price we trust: minp, or our usual price when minp is an outlier. */
export function ahPrice(p: ItemPrice | undefined, usual: number | null = null): AhPrice | null {
  if (!p || p.minp <= 0 || p.qty <= 0) return null;
  if (isOutlier(p, usual)) return { price: usual!, outlier: true };
  return { price: p.minp, outlier: false };
}

export type Where = 'ah' | 'vendor' | 'craft';

export interface UnitPrice {
  price: number;
  where: Where;
  outlier: boolean;
  /** Average over the cheapest listings for the units needed (auction only, more than one unit). */
  depth?: { units: number; first: number; short: number; at: number };
}

export interface PriceContext {
  prices: Record<string, ItemPrice>;
  trends?: Record<string, TrendPoint>;
  /** Vendor buy price per item id (estimates or the user's own). */
  vendor: Record<string, number>;
  /** Origin metadata for vendor prices, used in price explanations. */
  vendorSources?: Record<string, VendorPriceSource>;
  /** Cost of one dish of a craftable reagent, when it has no other price. */
  craftCost?: Record<string, number>;
  /** Listings per price from Blizzard's last snapshot, to price big purchases. */
  depth?: MarketDepth;
}

/** Unit price of an ingredient: the cheaper of auction (minp) and vendor; craft as last resort. */
export function unitPrice(id: number, ctx: PriceContext): UnitPrice | null {
  const ah = ahPrice(ctx.prices[id], usualPrice(id, ctx.trends));
  const vendor = ctx.vendor[id];
  if (vendor !== undefined && vendor > 0 && (!ah || vendor <= ah.price)) {
    return { price: vendor, where: 'vendor', outlier: false };
  }
  if (ah) return { price: ah.price, where: 'ah', outlier: ah.outlier };
  const craft = ctx.craftCost?.[id];
  if (craft !== undefined && craft > 0) return { price: craft, where: 'craft', outlier: false };
  return null;
}

/**
 * Unit price of buying `units` of an ingredient. At the auction house it is the average of the
 * cheapest listings that cover those units (never below the current cheapest price, which may come
 * from a newer scan); a vendor wins when it is cheaper than that average.
 */
export function bulkUnitPrice(id: number, units: number, ctx: PriceContext): UnitPrice | null {
  const base = unitPrice(id, ctx);
  if (!base || base.outlier || units <= 1 || !ctx.depth) return base;
  const ah = ahPrice(ctx.prices[id], usualPrice(id, ctx.trends));
  const walked = ah ? ladderCost(ctx.depth.items[String(id)], units) : null;
  if (!ah || !walked) return base;
  const avg = Math.max(ah.price, walked.avg);
  const vendor = ctx.vendor[id];
  if (vendor !== undefined && vendor > 0 && vendor <= avg) return { price: vendor, where: 'vendor', outlier: false };
  return {
    price: avg,
    where: 'ah',
    outlier: false,
    depth: { units, first: ah.price, short: walked.short, at: ctx.depth.at },
  };
}

export interface RecipeCost {
  cost: number;
  complete: boolean;
  missing: number[];
}

/**
 * Σ quantity × unit price of each reagent, for one craft out of `crafts` (the units bought for all
 * of them set the auction average). `complete` is false when a reagent has no price.
 */
export function recipeCost(reagents: [number, number][], ctx: PriceContext, crafts = 1): RecipeCost {
  let cost = 0;
  const missing: number[] = [];
  const n = Math.max(1, Math.floor(crafts || 1));
  for (const [id, qty] of reagents) {
    const unit = bulkUnitPrice(id, qty * n, ctx);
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

/** Crafts worth making: the dish limit in recipes, the optional manual cap, one oven for oven dishes. */
export function suggestedCrafts(
  limitDishes: number,
  dishes: number,
  s: Pick<Settings, 'maxPerDish' | 'ovenMinutes' | 'secondsPerCraft'>,
  needsOven: boolean
): number {
  return craftsWithCap(limitDishes, dishes, s, needsOven).crafts;
}

function craftsWithCap(
  limitDishes: number,
  dishes: number,
  s: Pick<Settings, 'maxPerDish' | 'ovenMinutes' | 'secondsPerCraft'>,
  needsOven: boolean
): { crafts: number; cap: 'manual' | 'oven' | null } {
  if (dishes <= 0) return { crafts: 0, cap: null };
  let n = Math.floor(limitDishes / dishes);
  let cap: 'manual' | 'oven' | null = null;
  if (s.maxPerDish !== null && s.maxPerDish < n) {
    n = s.maxPerDish;
    cap = 'manual';
  }
  const perOven = craftsPerOven(s.ovenMinutes, s.secondsPerCraft);
  if (needsOven && perOven < n) {
    n = perOven;
    cap = 'oven';
  }
  return { crafts: Math.max(0, n), cap };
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
  /** Median sale price from the first available trend reading. */
  mediaPrice: number | null;
  /** Profit at the current auction price, for comparison with the expected profit. */
  nowProfit: number | null;
  profit: number | null;
  /** Market sales/day. Null until a reliable market figure is available. */
  soldPerDay: number | null;
  /** Owner-side estimate shown for context only; never used as market sales. */
  ownSoldPerDay: number | null;
  listed: number;
  stockDays: number | null;
  suggested: number | null;
  /** Where the suggestion comes from (market or your sales) and what capped it. */
  limit: DishLimit | null;
  cap: 'manual' | 'oven' | null;
}

export interface BuildRowsInput {
  recipes: Recipe[];
  known: Map<number, { min: number; max: number }>;
  ovenRecipes: Set<number>;
  ctx: PriceContext;
  settings: Settings;
  /** Our own sold-per-day estimate (Blizzard snapshots); used once it covers 24 h. */
  ownSales?: OwnSales | null;
  /** Provisional public sold/day values, keyed by product id. */
  foreverEconomySales?: Record<string, { perDay: number; at: number }>;
  /** Crafts planned per product: the units bought for them set the ingredients' auction average. */
  plan?: Map<number, number>;
}

export function buildRows({ recipes, known, ovenRecipes, ctx, settings, ownSales, foreverEconomySales, plan }: BuildRowsInput): RecipeRow[] {
  const oven = ahPrice(ctx.prices[OVEN_ITEM_ID], usualPrice(OVEN_ITEM_ID, ctx.trends));
  const ovenShare = oven ? ovenCostPerCraft(oven.price, settings.ovenMinutes, settings.secondsPerCraft) : 0;
  return recipes.map((recipe) => {
    const k = known.get(recipe.product);
    // Known entries without yields (min/max 0) fall back to the recipe's listed quantity.
    const min = k && k.min > 0 ? k.min : recipe.qty;
    const max = k && k.max > 0 ? k.max : recipe.qty;
    const dishes = dishesPerCraft(min, max);
    const needsOven = ovenRecipes.has(recipe.product);
    const { cost, complete } = recipeCost(recipe.reagents, ctx, plan?.get(recipe.product) ?? 1);
    const ovenCost = needsOven ? ovenShare : 0;
    const p = ctx.prices[recipe.product];
    const sell = ahPrice(p, usualPrice(recipe.product, ctx.trends));
    const mediaPrice = trendPrice(recipe.product, ctx.trends);
    const profit = expectedProfit(dishes, mediaPrice, sell?.price ?? null, settings.fee, cost, ovenCost);
    const nowProfit = sell ? profitPerCraft(dishes, sell.price, settings.fee, cost, ovenCost) : null;
    const own = ownSoldPerDay(ownSales, recipe.product);
    const soldPerDay = foreverEconomySales?.[String(recipe.product)]?.perDay ?? null;
    const listed = p?.qty ?? 0;
    const limit = null;
    const crafts = null;
    const cap = null;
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
      mediaPrice,
      nowProfit,
      profit,
      soldPerDay,
      ownSoldPerDay: own,
      listed,
      stockDays: stockDays(listed, soldPerDay),
      suggested: crafts,
      limit,
      cap,
    };
  });
}

/** Expected profit per craft, using the median sale price and falling back to today's price. */
export function expectedProfit(
  dishes: number,
  mediaPrice: number | null,
  nowPrice: number | null,
  fee: number,
  cost: number,
  ovenCost: number
): number | null {
  const price = mediaPrice ?? nowPrice;
  return price === null ? null : profitPerCraft(dishes, price, fee, cost, ovenCost);
}

export type SellTiming = 'good' | 'wait' | null;

/** Compare today's dish price with its median; returns no advice when no median is available. */
export function sellTiming(nowPrice: number | null, mediaPrice: number | null): SellTiming {
  if (nowPrice === null || mediaPrice === null || nowPrice <= 0 || mediaPrice <= 0) return null;
  if (nowPrice >= mediaPrice * 0.97) return 'good';
  if (nowPrice <= mediaPrice * 0.9) return 'wait';
  return null;
}

/** Maximum break-even unit price for one ingredient at the chosen batch's current costs. */
export function maxIngredientPrice(
  reagents: [number, number][],
  ingredientId: number,
  dishes: number,
  mediaPrice: number | null,
  fee: number,
  ovenCost: number,
  ctx: PriceContext,
  crafts = 1
): number | null {
  const target = reagents.find(([id]) => id === ingredientId);
  if (!target || target[1] <= 0 || mediaPrice === null || dishes <= 0 || fee >= 1) return null;
  const n = Math.max(1, Math.floor(crafts || 1));
  let others = ovenCost;
  for (const [id, qty] of reagents) {
    if (id === ingredientId) continue;
    const unit = bulkUnitPrice(id, qty * n, ctx);
    if (!unit) return null;
    others += qty * unit.price;
  }
  const revenue = dishes * mediaPrice * (1 - fee);
  return (revenue - others) / target[1];
}

/** Default number of dishes ✨ Sugerir picks: few dishes, big batches. */
export const SUGGEST_DISHES = 3;
/** Default «Tanda mínima»: fewest crafts of one dish worth suggesting. */
export const DEFAULT_MIN_BATCH = 20;
export const MIN_BATCH_HINT = 'Ningún plato llega a la tanda mínima; bájala o sube la cuota de mercado';

/** Extra rules for ✨ Sugerir (all optional; without them it behaves as before). */
export interface SuggestRules {
  /** Skip dishes that sell fewer than this per day (market or your own pace). */
  minSoldPerDay?: number;
  /** Every suggested dish gets at least this many crafts (raised from the market limit). */
  minCrafts?: number;
  /** With prices and the auction cut, profit is re-checked at the suggested crafts (market depth). */
  ctx?: PriceContext;
  fee?: number;
  /** Caps a raised batch must respect (manual max per dish, one oven per hour). */
  settings?: Pick<Settings, 'maxPerDish' | 'ovenMinutes' | 'secondsPerCraft'>;
  /**
   * Usual prices (median of this house's history, by item id). With them, a dish whose
   * ingredients are dear right now is not suggested, and a dish listed above its usual price
   * is valued at that usual price (a dear dish may simply not sell).
   */
  trends?: Record<string, TrendPoint>;
}

/** The dish's usual price when the history has enough readings, else null. */
export function usualPrice(id: number, trends: Record<string, TrendPoint> | undefined): number | null {
  const t = trends?.[String(id)];
  return t && t[5] >= OUTLIER_MIN_SAMPLES && t[0] > 0 ? t[0] : null;
}

/** Median market price for comparisons that should appear from the first reading. */
export function trendPrice(id: number, trends: Record<string, TrendPoint> | undefined): number | null {
  const t = trends?.[String(id)];
  return t && t[5] >= MIN_SAMPLES && t[0] > 0 ? t[0] : null;
}

/** Sale price used to judge a suggestion: today's, but never above the dish's usual price. */
export function prudentSellPrice(r: RecipeRow, trends: Record<string, TrendPoint> | undefined): number | null {
  if (!r.sell) return null;
  const usual = usualPrice(r.product, trends);
  return usual !== null ? Math.min(r.sell.price, usual) : r.sell.price;
}

/** True when the recipe's ingredients are dear right now (🔴, against their usual prices). */
export function dearIngredients(r: RecipeRow, ctx: PriceContext | undefined, trends: Record<string, TrendPoint> | undefined): boolean {
  if (!ctx || !trends) return false;
  const v = recipeIngredientsVerdict(r.recipe.reagents, (id) => unitPrice(id, ctx), (id) => trends[String(id)]);
  return v?.status === 'caro';
}

/** Known recipes with a complete cost and a trusted sale price (days of stock are not used: too unreliable). */
function suggestCandidates(rows: RecipeRow[], rules: SuggestRules = {}): RecipeRow[] {
  const minSold = rules.minSoldPerDay ?? 0;
  const raise = (rules.minCrafts ?? 0) > 0;
  return rows.filter(
    (r) =>
      r.known &&
      r.complete &&
      r.profit !== null &&
      (rules.ctx ? true : r.profit > 0) &&
      r.sell !== null &&
      !r.sell.outlier &&
      r.soldPerDay !== null &&
      r.soldPerDay >= minSold &&
      (raise || (r.suggested !== null && r.suggested > 0)) &&
      !dearIngredients(r, rules.ctx, rules.trends)
  );
}

/** Crafts ✨ Sugerir proposes for a row: the market limit, raised to `minCrafts` unless a cap forbids it. */
function plannedCrafts(r: RecipeRow, minCrafts: number, s?: SuggestRules['settings']): number | null {
  if (minCrafts <= 0 || r.dishes <= 0) return r.suggested;
  if (r.suggested === null) return null;
  const need = minCrafts;
  if (r.suggested >= need) return r.suggested;
  // A manual cap or the oven's hour stops the dish below the minimum: not suggested.
  if (r.cap) return null;
  if (s && s.maxPerDish !== null && need > s.maxPerDish) return null;
  if (s && r.oven && need > craftsPerOven(s.ovenMinutes, s.secondsPerCraft)) return null;
  return need;
}

/** Profit per craft when making `crafts` (ingredients priced for that many), or the row's profit. */
function profitAt(r: RecipeRow, crafts: number, rules: SuggestRules): { profit: number; perCraft: number } | null {
  if (!rules.ctx || !r.sell) return r.profit === null ? null : { profit: r.profit, perCraft: r.cost + r.ovenCost };
  const c = recipeCost(r.recipe.reagents, rules.ctx, crafts);
  if (!c.complete) return null;
  const price = prudentSellPrice(r, rules.trends) ?? r.sell.price;
  return { profit: profitPerCraft(r.dishes, price, rules.fee ?? 0, c.cost, r.ovenCost), perCraft: c.cost + r.ovenCost };
}

/**
 * "✨ Sugerir": few dishes cooked in big batches. Each candidate gets its market-limited crafts,
 * raised to `rules.minCrafts` crafts when set, and must still make a profit at that quantity
 * (with `rules.ctx`, ingredients cost the average of the listings that many crafts need).
 * The `limit` with the highest batch profit (profit × crafts, ties to more crafts) win. With a gold
 * budget (copper), each dish gets its full batch in that order; a dish the money left cannot pay
 * for at least `minBatch` and `minCrafts` crafts is skipped (the next one is tried).
 */
export function suggest(
  rows: RecipeRow[],
  limit = SUGGEST_DISHES,
  budget: number | null = null,
  minBatch = DEFAULT_MIN_BATCH,
  rules: SuggestRules = {}
): Map<number, number> {
  const min = Math.max(1, minBatch);
  const minCrafts = Math.max(0, Math.floor(rules.minCrafts ?? 0));
  const enough = (_r: RecipeRow, crafts: number) => crafts >= min && crafts >= minCrafts;
  const ranked: { r: RecipeRow; crafts: number; profit: number; perCraft: number }[] = [];
  for (const r of suggestCandidates(rows, rules)) {
    const crafts = plannedCrafts(r, minCrafts, rules.settings);
    if (crafts === null || !enough(r, crafts)) continue;
    const at = profitAt(r, crafts, rules);
    if (!at || at.profit <= 0) continue;
    ranked.push({ r, crafts, ...at });
  }
  ranked.sort((a, b) => b.profit * b.crafts - a.profit * a.crafts || b.crafts - a.crafts);
  if (budget === null) return new Map(ranked.slice(0, limit).map((x) => [x.r.product, x.crafts]));
  const out = new Map<number, number>();
  let left = budget;
  for (const x of ranked) {
    if (out.size >= limit) break;
    const crafts = x.perCraft > 0 ? Math.min(x.crafts, Math.floor(left / x.perCraft)) : x.crafts;
    if (!enough(x.r, crafts)) continue;
    const at = crafts === x.crafts ? x : profitAt(x.r, crafts, rules);
    if (!at || at.profit <= 0) continue;
    out.set(x.r.product, crafts);
    left -= crafts * at.perCraft;
  }
  return out;
}

export function belowMinBatch(rows: RecipeRow[], minBatch = DEFAULT_MIN_BATCH): boolean {
  const candidates = suggestCandidates(rows);
  return candidates.length > 0 && candidates.every((r) => r.suggested !== null && r.suggested < Math.max(1, minBatch));
}

/** Batch sizes of the «Rentables a» buttons, in crafts. */
export const WORTH_BATCHES = [100, 200, 400, 600, 800];

/**
 * «Rentables a N»: every candidate of ✨ Sugerir (known, trusted price, selling at least
 * `rules.minSoldPerDay` a day) that still makes a profit when cooking
 * `crafts` recipes, with each ingredient at the average of the listings those crafts need.
 * Each gets `crafts` in «Hacer»; there is no limit on the number of dishes.
 */
export function worthAt(rows: RecipeRow[], crafts: number, rules: SuggestRules = {}): Map<number, number> {
  const n = Math.max(1, Math.floor(crafts));
  const out = new Map<number, number>();
  for (const r of suggestCandidates(rows, { ...rules, minCrafts: n })) {
    const at = profitAt(r, n, rules);
    if (at && at.profit > 0) out.set(r.product, n);
  }
  return out;
}

export interface ShoppingIngredient {
  id: number;
  need: number;
  buy: number;
  unit: UnitPrice | null;
  /** Cost of buying the full quantity. */
  cost: number;
}

export interface ShoppingList {
  dishes: { product: number; crafts: number; dishes: number; oven: boolean }[];
  ingredients: ShoppingIngredient[];
  ovens: { needed: number; buy: number; unit: number | null; hours: number };
  totals: { spend: number; dishes: number; revenue: number; profit: number };
}

/** The part of a plan (product id -> crafts) the owner ticked to count for the shopping list. */
export function tickedPlan(plan: Map<number, number>, ticked: Iterable<number>): Map<number, number> {
  const on = new Set(ticked);
  return new Map([...plan].filter(([product]) => on.has(product)));
}

/**
 * «Coste/plato»: what one dish costs you, ingredients plus the oven share, spread over the dishes a
 * craft gives (talent included). Null when the cost is incomplete or a craft gives nothing.
 */
export function costPerDish(row: Pick<RecipeRow, 'cost' | 'ovenCost' | 'dishes' | 'complete'>): number | null {
  if (!row.complete || !(row.dishes > 0)) return null;
  return (row.cost + row.ovenCost) / row.dishes;
}

/**
 * «Vender desde»: the lowest price per dish that still covers the cost after the auction cut.
 * Selling below it loses money.
 */
export function breakEvenPrice(
  row: Pick<RecipeRow, 'cost' | 'ovenCost' | 'dishes' | 'complete'>,
  fee: number
): number | null {
  const unit = costPerDish(row);
  if (unit === null || fee >= 1) return null;
  // Rounded up to whole copper: one copper less would already lose money.
  return Math.ceil(unit / (1 - fee));
}

/**
 * «Ganancia total» of a row: the profit per craft the table shows times the crafts planned.
 * Null when nothing is planned or the profit is unknown.
 */
export function totalProfit(profit: number | null, crafts: number): number | null {
  const n = Math.max(0, Math.floor(crafts || 0));
  if (profit === null || n === 0) return null;
  return profit * n;
}

/**
 * «Hacer» for every listed recipe at once: sets `crafts` on each product, or clears them when
 * `crafts` is 0. Other recipes in the plan are left as they were.
 */
export function fillPlan(plan: Record<string, number>, products: Iterable<number>, crafts: number): Record<string, number> {
  const n = Math.max(0, Math.floor(crafts || 0));
  const next = { ...plan };
  for (const p of products) {
    if (n > 0) next[String(p)] = n;
    else delete next[String(p)];
  }
  return next;
}

/** «Ganancia estimada (marcadas)»: sum of the row totals of the ticked recipes in the plan. */
export function tickedProfit(
  rows: Pick<RecipeRow, 'product' | 'profit'>[],
  plan: Map<number, number>,
  ticked: Iterable<number>
): number {
  const on = new Set(ticked);
  let sum = 0;
  for (const r of rows) {
    if (!on.has(r.product)) continue;
    sum += totalProfit(r.profit, plan.get(r.product) ?? 0) ?? 0;
  }
  return sum;
}

/** Builds the shopping list for a plan (product id -> crafts): the full quantity to buy. */
export function shoppingList(
  rows: RecipeRow[],
  plan: Map<number, number>,
  ctx: PriceContext,
  settings: Settings,
  owned: Map<number, number> = new Map()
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
    if (row.sell) revenue += made * (row.mediaPrice ?? row.sell.price) * (1 - settings.fee);
    if (row.profit !== null) profit += crafts * row.profit;
    for (const [id, qty] of row.recipe.reagents) need.set(id, (need.get(id) ?? 0) + qty * crafts);
  }

  const ingredients: ShoppingIngredient[] = [...need].map(([id, n]) => {
    const buy = Math.max(0, n - (owned.get(id) ?? 0));
    const unit = buy ? bulkUnitPrice(id, buy, ctx) : null;
    return { id, need: n, buy, unit, cost: unit ? buy * unit.price : 0 };
  });

  const perOven = craftsPerOven(settings.ovenMinutes, settings.secondsPerCraft);
  const ovensNeeded = ovenCrafts > 0 && perOven > 0 ? Math.ceil(ovenCrafts / perOven) : 0;
  const ovensBuy = ovensNeeded;
  const ovenUnit = ahPrice(ctx.prices[OVEN_ITEM_ID], usualPrice(OVEN_ITEM_ID, ctx.trends))?.price ?? null;

  const spend = ingredients.reduce((s, i) => s + i.cost, 0) + ovensBuy * (ovenUnit ?? 0);
  return {
    dishes,
    ingredients,
    ovens: { needed: ovensNeeded, buy: ovensBuy, unit: ovenUnit, hours: ovensNeeded },
    totals: { spend, dishes: totalDishes, revenue, profit },
  };
}
