import { describe, expect, it } from 'vitest';
import { bulkUnitPrice, expectedProfit, maxIngredientPrice, sellTiming, type PriceContext } from '../src/core/calc.js';

const base: PriceContext = {
  prices: {
    1: { name: 'uno', icon: '', minp: 10, qty: 100 },
    2: { name: 'dos', icon: '', minp: 20, qty: 100 },
  },
  vendor: {},
};

describe('expectedProfit', () => {
  it('uses the media price, with Ahora profit available as a separate comparison', () => {
    expect(expectedProfit(2, 1000, 500, 0.05, 100, 10)).toBe(1790);
    expect(expectedProfit(2, null, 500, 0.05, 100, 10)).toBe(840);
  });
});

describe('sellTiming', () => {
  it('applies the 97% and 90% boundaries and leaves the middle without a tag', () => {
    expect(sellTiming(970, 1000)).toBe('good');
    expect(sellTiming(900, 1000)).toBe('wait');
    expect(sellTiming(950, 1000)).toBeNull();
    expect(sellTiming(1000, null)).toBeNull();
  });
});

describe('maxIngredientPrice', () => {
  it('calculates the one-ingredient break-even price', () => {
    expect(maxIngredientPrice([[1, 2]], 1, 2, 100, 0.05, 10, base)).toBe(90);
  });

  it('subtracts the other ingredients for a two-ingredient recipe', () => {
    expect(maxIngredientPrice([[1, 1], [2, 1]], 1, 2, 100, 0.05, 10, base)).toBe(160);
  });

  it('uses the cheaper vendor price when checking what the buyer actually pays', () => {
    const ctx = { ...base, vendor: { 1: 5 } };
    expect(bulkUnitPrice(1, 10, ctx)).toMatchObject({ price: 5, where: 'vendor' });
  });

  it('uses the auction ladder average for the chosen batch quantity', () => {
    const ctx = {
      ...base,
      depth: { at: 1, items: { 1: [[10, 2], [30, 8]] as [number, number][] } },
    };
    expect(bulkUnitPrice(1, 10, ctx)?.price).toBe(26);
    expect(maxIngredientPrice([[1, 1], [2, 1]], 2, 2, 100, 0, 0, ctx, 10)).toBe(174);
  });
});
