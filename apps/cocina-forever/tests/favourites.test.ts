import { describe, expect, it } from 'vitest';
import { favouriteReagents, recipeShopping } from '../src/core/favourites.js';
import type { Recipe } from '../src/core/types.js';

const recipe = (product: number, reagents: [number, number][]): Recipe => ({
  recipe: product, spell: product, name: `recipe ${product}`, product, qty: 1, reagents, taughtBy: [], skill: null,
});

describe('favouriteReagents', () => {
  it('aggregates reagent units across favourites and includes all recipes that use them', () => {
    expect(favouriteReagents(
      [recipe(10, [[1, 2], [2, 1]]), recipe(11, [[1, 3], [3, 5]]), recipe(12, [[4, 8]])],
      [10, 11],
      { 10: 4, 11: 2, 12: 100 },
    )).toEqual([
      { id: 1, products: [10, 11], units: 14 },
      { id: 2, products: [10], units: 4 },
      { id: 3, products: [11], units: 10 },
    ]);
  });

  it('shows favourite reagent use with zero planned units when Hacer is empty', () => {
    expect(favouriteReagents([recipe(10, [[1, 2]])], [10], {})).toEqual([
      { id: 1, products: [10], units: 0 },
    ]);
  });
});

describe('recipeShopping', () => {
  it('aggregates only selected (ticked) recipe ids and chooses the cheaper bulk source', () => {
    expect(recipeShopping(
      [recipe(10, [[1, 2], [2, 1]]), recipe(11, [[1, 1]])],
      [10],
      { 10: 1, 11: 2 },
      {
        prices: { 1: { name: 'one', icon: '', minp: 100, qty: 4 }, 2: { name: 'two', icon: '', minp: 50, qty: 4 } },
        vendor: { 1: 120 },
        depth: { at: 1, items: { 1: [[100, 2], [200, 2]] } },
      },
    )).toEqual([
      { id: 1, products: [10], units: 2, where: 'ah', unitPrice: 100, cost: 200 },
      { id: 2, products: [10], units: 1, where: 'ah', unitPrice: 50, cost: 50 },
    ]);
  });

  it('keeps unplanned selected recipe ingredients with a null unit total and cost', () => {
    expect(recipeShopping(
      [recipe(10, [[1, 2]])], [10], {},
      { prices: { 1: { name: 'one', icon: '', minp: 100, qty: 4 } }, vendor: {} },
    )).toEqual([{ id: 1, products: [10], units: null, where: 'ah', unitPrice: 100, cost: null }]);
  });
});
