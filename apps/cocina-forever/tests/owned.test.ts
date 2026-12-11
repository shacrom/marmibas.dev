import { describe, expect, it } from 'vitest';
import { ownedDishes } from '../src/core/owned.js';
import type { RecipeRow } from '../src/core/calc.js';
import type { Recipe } from '../src/core/types.js';

const recipe = (product: number): Recipe => ({ recipe: null, spell: product, name: '', product, qty: 1, reagents: [], taughtBy: [], skill: null });
const row = (product: number, price: number | null, media: number | null): RecipeRow => ({
  recipe: recipe(product), product, known: true, oven: false, dishes: 1, cost: 0, complete: true, ovenCost: 0,
  sell: price === null ? null : { price, outlier: false }, mediaPrice: media, nowProfit: null, profit: null,
  soldPerDay: null, ownSoldPerDay: null, listed: 0, stockDays: null, suggested: null, limit: null, cap: null,
});

describe('ownedDishes', () => {
  it('orders good, neutral and wait timing groups by net proceeds descending', () => {
    const result = ownedDishes(
      [1, 2, 3, 4, 5].map(recipe),
      [row(1, 110, 100), row(2, 120, 100), row(3, 95, 100), row(4, 80, 100), row(5, 90, 100)],
      new Map([1, 2, 3, 4, 5].map((id) => [id, 1])), new Map(), 0.1
    );
    expect(result.rows.map((item) => item.product)).toEqual([2, 1, 3, 5, 4]);
  });

  it('applies the fee, calculates cost and totals, and leaves unknown costs null', () => {
    const result = ownedDishes(
      [recipe(1), recipe(2)], [row(1, 100, 80), row(2, 50, 60)],
      new Map([[1, 2], [2, 3]]), new Map([[1, { perDish: 20 }]]), 0.1
    );
    expect(result.rows.find((item) => item.product === 1)).toMatchObject({ nowValue: 200, mediaValue: 160, proceeds: 180, cost: 40, profit: 140 });
    expect(result.rows.find((item) => item.product === 2)).toMatchObject({ proceeds: 135, cost: null, profit: null });
    expect(result.totals).toEqual({ nowValue: 350, mediaValue: 340, proceeds: 315, cost: 40, profit: 140, unknownCost: 1 });
  });

  it('includes only owned products that have a recipe and excludes zero stock', () => {
    const result = ownedDishes(
      [recipe(1), recipe(2)], [row(1, 100, 100), row(2, 100, 100), row(99, 100, 100)],
      new Map([[1, 0], [2, 2], [99, 10]]), new Map(), 0
    );
    expect(result.rows.map((item) => [item.product, item.units])).toEqual([[2, 2]]);
  });
});
