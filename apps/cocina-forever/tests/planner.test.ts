import { describe, expect, it } from 'vitest';
import { planner, PLANNER_OVERHEAD } from '../src/core/planner.js';
import { MARKET_SHARE } from '../src/core/calc.js';
import type { PriceContext, RecipeRow, SuggestRules } from '../src/core/calc.js';

function row(product: number, over: Partial<RecipeRow> = {}): RecipeRow {
  return {
    recipe: { recipe: null, spell: product, name: String(product), product, qty: 1, reagents: [], taughtBy: [], skill: 1 },
    product, known: true, oven: false, dishes: 1, cost: 10, complete: true, ovenCost: 0,
    sell: { price: 30, outlier: false }, mediaPrice: null, nowProfit: 20, profit: 20, soldPerDay: 1000, ownSoldPerDay: null,
    listed: 1000, stockDays: 1, suggested: 1000, limit: { dishes: 1000, source: 'market' } as RecipeRow['limit'], cap: null,
    ...over,
  };
}
const rules: SuggestRules = { minCrafts: 20, fee: 0, settings: { maxPerDish: null, ovenMinutes: 5, secondsPerCraft: 3 } };

describe('planner', () => {
  it('stops at the gold budget', () => {
    const p = planner([row(1)], { budget: 200, hours: 2, rules });
    expect(p.investment).toBeLessThanOrEqual(200);
    expect(p.limitedBy).toBe('oro');
  });
  it('does not plan batches when market sales are unknown', () => {
    const p = planner([row(1, { soldPerDay: null, suggested: null, stockDays: null, limit: null })], { budget: null, hours: 2, rules });
    expect(p.totalCrafts).toBe(0);
    expect(p.crafts.size).toBe(0);
  });
  it('stops at the time budget', () => {
    const p = planner([row(1)], { budget: null, hours: 20 * 3 * PLANNER_OVERHEAD / 3600, rules });
    expect(p.totalCrafts).toBe(20);
    expect(p.limitedBy).toBe('tiempo');
  });
  it('stops at two days of sales', () => {
    const p = planner([row(1, { soldPerDay: 100 })], { budget: null, hours: 2, rules });
    expect(p.crafts.get(1)).toBe(Math.floor(2 * 100 * MARKET_SHARE));
    expect(p.limitedBy).toBe('mercado');
  });
  it('subtracts dishes already owned from the two day market cap', () => {
    const p = planner([row(1, { soldPerDay: 100 })], { budget: null, hours: 2, rules, owned: new Map([[1, 25]]) });
    expect(p.crafts.get(1)).toBe(Math.floor(2 * 100 * MARKET_SHARE - 25));
  });
  it('recomputes ingredient investment from market depth at planned quantity', () => {
    const r = row(1, { sell: { price: 100, outlier: false }, profit: 90, recipe: { recipe: null, spell: 1, name: 'bulk', product: 1, qty: 1, reagents: [[2, 1]], taughtBy: [], skill: 1 } });
    const ctx: PriceContext = { prices: { 2: { name: '', icon: '', minp: 10, qty: 100} }, vendor: {}, depth: { at: 1, items: { '2': [[10, 20], [30, 200]] } } };
    const p = planner([r], { budget: null, hours: 2, rules: { ...rules, ctx } });
    expect(p.totalCrafts).toBeGreaterThan(20);
    expect(p.investment).toBeGreaterThan(10 * p.totalCrafts);
    expect(p.investment / p.totalCrafts).toBeGreaterThan(10);
  });
  it('plans oven crafts beyond one oven and includes oven cost per craft', () => {
    const ovenCost = 7;
    const p = planner([row(1, { oven: true, ovenCost })], { budget: null, hours: 2, rules });
    expect(p.totalCrafts).toBeGreaterThan(100);
    expect(p.investment).toBe((10 + ovenCost) * p.totalCrafts);
  });
  it('excludes recipes flagged with dear ingredients', () => {
    const expensive = row(1, { recipe: { recipe: null, spell: 1, name: 'dear', product: 1, qty: 1, reagents: [[2, 1]], taughtBy: [], skill: 1 } });
    const ctx: PriceContext = { prices: { 2: { name: '', icon: '', minp: 100, qty: 10} }, vendor: {} };
    const p = planner([expensive], { budget: null, hours: 2, rules: { ...rules, ctx, trends: { '2': [10, 10, 10, 10, 10, 6, 0] } } });
    expect(p.totalCrafts).toBe(0);
  });
});
