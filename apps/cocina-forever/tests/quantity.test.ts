import { describe, expect, it } from 'vitest';
import { QUANTITY_BATCHES, usualPrice, type PriceContext, type RecipeRow } from '../src/core/calc.js';
import { quantityFor } from '../src/core/quantity.js';
import type { TrendPoint } from '../src/core/types.js';

function row(reagents: [number, number][], over: Partial<RecipeRow> = {}): RecipeRow {
  return {
    recipe: { recipe: 1, spell: 1, name: 'dish', product: 10, qty: 1, reagents, taughtBy: [], skill: 1 },
    product: 10, known: true, oven: false, dishes: 1.5, cost: 0, complete: true, ovenCost: 0,
    sell: { price: 500, outlier: false }, mediaPrice: null, nowProfit: 0, profit: 0, soldPerDay: null, ownSoldPerDay: null, listed: 10,
    stockDays: null, suggested: null, limit: null, cap: null, ...over,
  };
}

function ctx(over: Partial<PriceContext> = {}): PriceContext {
  return {
    prices: { '1': { name: 'reagent', icon: '', minp: 100, qty: 4 } },
    vendor: {}, depth: { at: 1, items: { '1': [[100, 2], [200, 2]] } }, ...over,
  };
}

describe('quantityFor', () => {
  it('walks auction depth, includes talent dishes, and calculates profit and cheaper-than-usual ratio', () => {
    const trend: TrendPoint = [200, 200, 200, 200, 200, 6, 1];
    const q = quantityFor(row([[1, 2]]), 2, ctx({ trends: { '1': trend } }), 0.1);
    expect(QUANTITY_BATCHES).toEqual([100, 300, 600, 800, 1000, 1200]);
    expect(q.dishes).toBe(3);
    expect(q.cost).toBe(600);
    expect(q.costPerCraft).toBe(300);
    expect(q.costPerDish).toBe(200);
    expect(q.ratio).toBeCloseTo(-0.25);
    expect(q.ingredientDetails).toEqual([{ id: 1, units: 4, cost: 600, usual: 800 }]);
    expect(q.revenue).toBe(1350);
    expect(q.profitPerDish).toBe(250);
  });

  it('uses the cheaper vendor price for vendor reagents', () => {
    const q = quantityFor(row([[1, 2]]), 2, ctx({ vendor: { 1: 5 } }), 0);
    expect(q.cost).toBe(20);
    expect(q.usualCost).toBe(20);
    expect(q.ratio).toBe(0);
  });

  it('only shows a trend comparison when every auction ingredient has a usual price', () => {
    const q = quantityFor(row([[1, 1], [2, 1]]), 2, ctx({
      prices: { '1': { name: 'one', icon: '', minp: 100, qty: 4 }, '2': { name: 'two', icon: '', minp: 100, qty: 4 } },
      depth: { at: 1, items: { '1': [[100, 4]], '2': [[100, 4]] } },
      trends: { '1': [100, 100, 100, 100, 100, 6, 1] },
    }), 0);
    expect(q.ingredientCost).toBe(400);
    expect(q.ratio).toBeNull();
  });

  it('shows the Hacer trend comparison from the first reading while outlier pricing still waits for six', () => {
    const trend: TrendPoint = [200, 200, 200, 200, 200, 1, 1];
    const q = quantityFor(row([[1, 1]]), 2, ctx({ trends: { '1': trend } }), 0);
    expect(q.usualCost).toBe(400);
    expect(q.ratio).toBeCloseTo(-0.5);
    expect(usualPrice(1, { '1': trend })).toBeNull();
  });

  it('marks a real shortage, but estimates a truncated ladder at its last step', () => {
    const recipe = row([[1, 3]]);
    const short = quantityFor(recipe, 2, ctx({ depth: { at: 1, items: { '1': [[100, 4]] } } }), 0);
    expect(short.short).toEqual([1]);
    expect(short.estimated).toEqual([]);
    const estimated = quantityFor(recipe, 2, ctx({ depth: { at: 1, items: { '1': [[100, 4]] }, truncated: { '1': true } } }), 0);
    expect(estimated.short).toEqual([]);
    expect(estimated.estimated).toEqual([1]);
    expect(estimated.cost).toBe(600);
  });

  it('returns incomplete when an ingredient has no price', () => {
    const q = quantityFor(row([[999, 1]]), 100, ctx(), 0);
    expect(q.complete).toBe(false);
    expect(q.cost).toBeNull();
    expect(q.missing).toEqual([999]);
  });
});
