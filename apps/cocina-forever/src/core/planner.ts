import { dearIngredients, MARKET_SHARE, profitPerCraft, prudentSellPrice, recipeCost, type RecipeRow, type SuggestRules } from './calc.js';

export const MAX_DAYS_OF_SALES = 2;
export const PLANNER_OVERHEAD = 1.35;
export interface PlannerOptions { budget: number | null; hours: number; rules: SuggestRules; owned?: Map<number, number> }
export interface PlannerResult {
  crafts: Map<number, number>; investment: number; profit: number; goldPerHour: number;
  hoursUsed: number; totalCrafts: number; limitedBy: 'oro'|'tiempo'|'mercado';
}

/** Allocates batches by marginal return, repricing ingredients at each planned quantity. */
export function planner(rows: RecipeRow[], { budget, hours, rules, owned }: PlannerOptions): PlannerResult {
  const step = 20;
  const seconds = rules.settings?.secondsPerCraft ?? 3.1;
  const timePerCraft = Math.max(0, seconds * PLANNER_OVERHEAD / 3600);
  const timeLimit = Math.max(0, hours);
  const candidates = rows.filter(r => r.known && r.complete && r.profit !== null && r.sell && !r.sell.outlier && r.soldPerDay !== null && r.soldPerDay >= (rules.minSoldPerDay ?? 0) && !dearIngredients(r, rules.ctx, rules.trends));
  const maxes = new Map<number, number>();
  for (const r of candidates) {
    let max = Math.floor(Math.max(0, MAX_DAYS_OF_SALES * r.soldPerDay! * MARKET_SHARE - (owned?.get(r.product) ?? 0)) / Math.max(0.01, r.dishes));
    if (rules.settings?.maxPerDish != null) max = Math.min(max, rules.settings.maxPerDish);
    maxes.set(r.product, Math.max(0, max));
  }
  const investmentAt = (r: RecipeRow, n: number) => {
    const c = rules.ctx ? recipeCost(r.recipe.reagents, rules.ctx, n) : { cost: r.cost, complete: r.complete };
    return c.complete ? c.cost * n + r.ovenCost * n : Infinity;
  };
  const profitAt = (r: RecipeRow, n: number) => {
    const c = rules.ctx ? recipeCost(r.recipe.reagents, rules.ctx, n) : { cost: r.cost, complete: r.complete };
    const price = prudentSellPrice(r, rules.trends) ?? r.sell!.price;
    return c.complete ? profitPerCraft(r.dishes, price, rules.fee ?? 0, c.cost, r.ovenCost) * n : -Infinity;
  };
  const allocate = (excluded: Set<number>) => {
    const crafts = new Map<number, number>(); let spent = 0, earned = 0, usedTime = 0;
    while (true) {
      let best: { r: RecipeRow; n: number; inv: number; gain: number; ratio: number } | null = null;
      for (const r of candidates) {
        if (excluded.has(r.product)) continue;
        const old = crafts.get(r.product) ?? 0;
        const n = Math.min(step, (maxes.get(r.product) ?? 0) - old);
        if (n <= 0 || usedTime + n * timePerCraft > timeLimit + 1e-10) continue;
        const inv = investmentAt(r, old + n) - investmentAt(r, old);
        const gain = profitAt(r, old + n) - (old ? profitAt(r, old) : 0);
        if (!(gain > 0) || (budget !== null && spent + inv > budget)) continue;
        const moneyScarce = budget !== null && (timeLimit <= 0 || spent / Math.max(1, budget) >= usedTime / Math.max(timeLimit, 1e-9));
        const ratio = gain / (moneyScarce ? Math.max(1, inv) : Math.max(1e-9, n * timePerCraft));
        if (!best || ratio > best.ratio) best = { r, n, inv, gain, ratio };
      }
      if (!best) break;
      crafts.set(best.r.product, (crafts.get(best.r.product) ?? 0) + best.n);
      spent += best.inv; earned += best.gain; usedTime += best.n * timePerCraft;
    }
    return { crafts, spent, earned, usedTime };
  };
  const minimum = Math.max(0, Math.floor(rules.minCrafts ?? 100));
  let result = allocate(new Set());
  for (let pass = 0; pass <= candidates.length; pass++) {
    const small = new Set([...result.crafts].filter(([,n]) => n < minimum).map(([id]) => id));
    if (!small.size) break;
    result = allocate(small);
  }
  const totalCrafts = [...result.crafts.values()].reduce((a,b)=>a+b,0);
  const marketLimited = [...result.crafts].some(([id,n]) => n >= (maxes.get(id) ?? 0));
  const limitedBy = budget !== null && result.spent >= budget - 1e-8 ? 'oro' : result.usedTime >= timeLimit - 1e-8 ? 'tiempo' : 'mercado';
  return { crafts: result.crafts, investment: Math.max(0,result.spent), profit: Math.max(0,result.earned), goldPerHour: result.usedTime > 0 ? Math.max(0,result.earned)/result.usedTime : 0, hoursUsed: result.usedTime, totalCrafts, limitedBy };
}
