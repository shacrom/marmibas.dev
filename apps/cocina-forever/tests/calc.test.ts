import { describe, expect, it } from 'vitest';
import {
  ahPrice,
  buildRows,
  craftsPerOven,
  DEFAULT_SETTINGS,
  dishesPerCraft,
  feeFor,
  isOutlier,
  ovenCostPerCraft,
  OVEN_ITEM_ID,
  profitPerCraft,
  recipeCost,
  shoppingList,
  stockDays,
  stockLevel,
  suggest,
  suggestedCrafts,
  unitPrice,
  type PriceContext,
} from '../src/core/calc.js';
import type { ItemPrice, Recipe } from '../src/core/types.js';

const price = (minp: number, qty = 1000, spd = 100, avg = minp): ItemPrice => ({
  name: '',
  icon: '',
  minp,
  mkt: minp,
  qty,
  spd,
  avg,
});

const recipe = (product: number, reagents: [number, number][], qty = 1): Recipe => ({
  recipe: null,
  spell: product,
  name: '',
  product,
  qty,
  reagents,
  taughtBy: [],
  skill: null,
});

describe('basic formulas', () => {
  it('dishes per craft = (min+max)/2 + talent/100', () => {
    expect(dishesPerCraft(1, 1, 40)).toBeCloseTo(1.4);
    expect(dishesPerCraft(1, 2, 0)).toBe(1.5);
  });

  it('fees: 5 % faction houses, 15 % Blackwater', () => {
    expect(feeFor('alliance')).toBe(0.05);
    expect(feeFor('horde')).toBe(0.05);
    expect(feeFor('neutral')).toBe(0.15);
  });

  it('oven: crafts = floor(min×60/s) and its share per craft', () => {
    expect(craftsPerOven(5, 3)).toBe(100);
    expect(craftsPerOven(5, 2.25)).toBe(133);
    expect(ovenCostPerCraft(3000, 5, 3)).toBe(30);
  });

  it('profit = dishes × price × (1 − fee) − cost − oven', () => {
    expect(profitPerCraft(1.4, 1000, 0.05, 500, 30)).toBeCloseTo(1330 - 530);
  });

  it('stock days and colours', () => {
    expect(stockDays(50, 100)).toBe(0.5);
    expect(stockDays(10, 0)).toBe(Infinity);
    expect(stockLevel(0.5)).toBe('green');
    expect(stockLevel(2)).toBe('yellow');
    expect(stockLevel(3.5)).toBe('red');
  });

  it('suggested crafts = min(max, floor(spd × share / dishes)), oven capped to one oven', () => {
    expect(suggestedCrafts(1000, 1.4, DEFAULT_SETTINGS, false)).toBe(71);
    expect(suggestedCrafts(100000, 1, DEFAULT_SETTINGS, false)).toBe(200);
    expect(suggestedCrafts(100000, 1, DEFAULT_SETTINGS, true)).toBe(100);
  });
});

describe('outlier filter', () => {
  it('flags few units, almost no sales and a spiked price (Spinefin Halibut 88s, 28 listed)', () => {
    const halibut = price(8884, 28, 2.89, 6175);
    expect(isOutlier(halibut)).toBe(true);
    expect(ahPrice(halibut)).toEqual({ price: 6175, outlier: true });
  });

  it('keeps liquid items and normal prices', () => {
    expect(isOutlier(price(397, 3885, 556, 317))).toBe(false);
    expect(isOutlier(price(8884, 28, 50, 6175))).toBe(false);
    expect(isOutlier(price(6200, 28, 2, 6175))).toBe(false);
  });
});

describe('prices and costs', () => {
  const ctx: PriceContext = {
    prices: { 1: price(100), 2: price(50), 3: price(10) },
    vendor: { 3: 4, 4: 40 },
  };

  it('uses the cheaper of auction and vendor', () => {
    expect(unitPrice(1, ctx)).toEqual({ price: 100, where: 'ah', outlier: false });
    expect(unitPrice(3, ctx)).toEqual({ price: 4, where: 'vendor', outlier: false });
    expect(unitPrice(4, ctx)).toEqual({ price: 40, where: 'vendor', outlier: false });
    expect(unitPrice(9, ctx)).toBeNull();
  });

  it('recipe cost sums quantity × unit price and reports missing reagents', () => {
    expect(recipeCost([[1, 2], [3, 5]], ctx)).toEqual({ cost: 220, complete: true, missing: [] });
    expect(recipeCost([[1, 1], [9, 1]], ctx)).toEqual({ cost: 100, complete: false, missing: [9] });
  });
});

describe('rows, suggest and shopping list', () => {
  const recipes = [
    recipe(100, [[1, 1]]), // fire, profitable
    recipe(200, [[1, 2]]), // oven, profitable
    recipe(300, [[1, 1]]), // loses money
    recipe(400, [[1, 1]]), // too much stock
    recipe(500, [[9, 1]]), // incomplete cost
  ];
  const ctx: PriceContext = {
    prices: {
      1: price(100),
      100: price(1000, 100, 1000),
      200: price(3000, 10, 300),
      300: price(50, 10, 1000),
      400: price(5000, 10000, 100),
      500: price(5000, 10, 1000),
      [OVEN_ITEM_ID]: price(3000),
    },
    vendor: {},
  };
  const known = new Map([100, 200, 300, 400, 500].map((id) => [id, { min: 0, max: 0 }]));
  const rows = buildRows({ recipes, known, ovenRecipes: new Set([200]), ctx, settings: DEFAULT_SETTINGS });

  it('builds rows with oven cost only on oven recipes', () => {
    const r100 = rows.find((r) => r.product === 100);
    const r200 = rows.find((r) => r.product === 200);
    expect(r100?.ovenCost).toBe(0);
    expect(r200?.ovenCost).toBe(30);
    expect(r100?.profit).toBeCloseTo(1.4 * 1000 * 0.95 - 100);
    expect(r200?.profit).toBeCloseTo(1.4 * 3000 * 0.95 - 200 - 30);
  });

  it('suggests profitable, complete, low-stock recipes ranked by profit × crafts', () => {
    const picks = suggest(rows);
    expect([...picks.keys()]).toEqual([100, 200]);
    expect(picks.get(100)).toBe(71);
    expect(picks.get(200)).toBe(21);
  });

  it('subtracts what the bags hold and adds the ovens needed', () => {
    const list = shoppingList(rows, new Map([[100, 10], [200, 150]]), { 1: 50, [OVEN_ITEM_ID]: 1 }, ctx, DEFAULT_SETTINGS);
    const reagent = list.ingredients.find((i) => i.id === 1);
    expect(reagent).toMatchObject({ need: 310, have: 50, buy: 260, cost: 26000 });
    expect(list.ovens).toMatchObject({ needed: 2, have: 1, buy: 1, hours: 2 });
    expect(list.totals.spend).toBe(26000 + 3000);
    expect(list.totals.dishes).toBeCloseTo(160 * 1.4);
  });
});
