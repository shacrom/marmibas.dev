import { describe, expect, it } from 'vitest';
import type { PriceContext, RecipeRow } from '../src/core/calc.js';
import { DEFAULT_SETTINGS } from '../src/core/calc.js';
import { MARKET_SHARE } from '../src/core/calc.js';
import { publishAdvice, recipePaybackDays } from '../src/core/publish.js';
import type { TrendPoint } from '../src/core/types.js';

function row(over: Partial<RecipeRow> = {}): RecipeRow {
  const product = 7676;
  return {
    recipe: { recipe: null, spell: product, name: 'Tea', product, qty: 1, reagents: [], taughtBy: [], skill: 1 },
    product, known: true, oven: false, dishes: 1, cost: 10, complete: true, ovenCost: 0,
    sell: { price: 1000, outlier: false }, mediaPrice: null, nowProfit: 940, profit: 940, soldPerDay: 100, ownSoldPerDay: null,
    listed: 100, stockDays: 1, suggested: 10, limit: { dishes: 100, perDay: 100, source: 'market' }, cap: null,
    ...over,
  };
}

const ctx: PriceContext = { prices: {}, vendor: {} };
const settings = { ...DEFAULT_SETTINGS, fee: 0.05 };
const usual = (price: number): TrendPoint => [price, price, price, price, price, 24, 0];

describe('publishAdvice', () => {
  it('undercuts by one copper when the listing is above the floor', () => {
    expect(publishAdvice(row(), ctx, undefined, settings)).toEqual({ precio: 999, dia: Math.round(100 * MARKET_SHARE), esperar: false });
  });

  it('uses the break-even price as the floor', () => {
    const advice = publishAdvice(row({ sell: { price: 100, outlier: false }, cost: 100 }), ctx, undefined, settings);
    expect(advice).toEqual({ precio: 106, dia: Math.round(100 * MARKET_SHARE), esperar: true });
  });

  it('uses 90 percent of the judged usual price as the floor', () => {
    const advice = publishAdvice(row({ sell: { price: 1500, outlier: false } }), ctx, { '7676': usual(2000) }, settings);
    expect(advice).toEqual({ precio: 1800, dia: Math.round(100 * MARKET_SHARE), esperar: true });
  });

  it('sets esperar when the floor is above the current price', () => {
    const advice = publishAdvice(row({ sell: { price: 1000, outlier: false }, cost: 1200 }), ctx, undefined, settings);
    expect(advice?.esperar).toBe(true);
    expect(advice?.precio).toBe(1264);
  });

  it('reduces daily sales by units listed below the recommended price', () => {
    const depth: PriceContext = { ...ctx, depth: { at: 1, items: { '7676': [[500, 20], [999, 5], [1000, 40]] } } };
    const advice = publishAdvice(row(), depth, undefined, settings);
    expect(advice).toEqual({ precio: 999, dia: Math.round(75 * MARKET_SHARE), esperar: false });
  });

  it('never returns negative daily sales', () => {
    const depth: PriceContext = { ...ctx, depth: { at: 1, items: { '7676': [[500, 20], [999, 200]] } } };
    const advice = publishAdvice(row({ soldPerDay: 10 }), depth, undefined, settings);
    expect(advice?.dia).toBe(0);
  });

  it('keeps the suggested price but has no quantity without market sales data', () => {
    expect(publishAdvice(row({ soldPerDay: null }), ctx, undefined, settings)).toEqual({ precio: 999, dia: null, esperar: false });
  });

  it('returns null for outlier sell prices', () => {
    expect(publishAdvice(row({ sell: { price: 1000, outlier: true } }), ctx, undefined, settings)).toBeNull();
  });
});

describe('recipePaybackDays', () => {
  it('caps the suggested listing at the current sell price and floors days at 0.01', () => {
    const result = recipePaybackDays(
      row(),
      { precio: 1200, dia: 10, esperar: true },
      94_000,
      0.05,
    );
    expect(result).toBe(10);
    expect(recipePaybackDays(row(), { precio: 999, dia: 100, esperar: false }, 1, 0.05)).toBe(0.01);
  });

  it('returns undefined when the row has no current sell price', () => {
    expect(recipePaybackDays(row({ sell: undefined }), { precio: 999, dia: 100, esperar: false }, 1000, 0.05)).toBeUndefined();
  });
});
