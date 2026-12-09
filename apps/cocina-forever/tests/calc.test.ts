import type { TrendPoint } from '../src/core/types.js';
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
  belowMinBatch,
  worthAt,
  suggest,
  suggestedCrafts,
  tickedPlan,
  tickedProfit,
  totalProfit,
  fillPlan,
  costPerDish,
  breakEvenPrice,
  unitPrice,
  type PriceContext,
} from '../src/core/calc.js';

/** The fixtures below were written for the 40 % talent; the default is now 50 %. */
const SETTINGS = { ...DEFAULT_SETTINGS, talent: 40 };
import type { ItemPrice, Recipe } from '../src/core/types.js';
import { limitText } from '../src/core/limit.js';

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

  it('suggested crafts = floor(limit dishes / dishes per recipe), oven capped to one oven', () => {
    expect(suggestedCrafts(100, 1.4, SETTINGS, false)).toBe(71);
    expect(suggestedCrafts(10000, 1, SETTINGS, false)).toBe(10000);
    expect(suggestedCrafts(10000, 1, SETTINGS, true)).toBe(100);
  });

  it('applies the optional manual cap only when set', () => {
    expect(DEFAULT_SETTINGS.maxPerDish).toBeNull();
    expect(suggestedCrafts(10000, 1, { ...SETTINGS, maxPerDish: 200 }, false)).toBe(200);
    expect(suggestedCrafts(10000, 1, { ...SETTINGS, maxPerDish: null }, false)).toBe(10000);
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
    recipe(400, [[1, 1]]), // lots of stock (no longer filtered), sells 100/day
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
  const rows = buildRows({ recipes, known, ovenRecipes: new Set([200]), ctx, settings: SETTINGS });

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

  it('uses your real sales pace when the Libro de Subasta has one', () => {
    const paces = new Map([[100, { sales: 5, units: 70, perDay: 10, returned: 0, sellThrough: 1 }]]);
    const real = buildRows({ recipes, known, ovenRecipes: new Set([200]), ctx, settings: SETTINGS, paces });
    const r100 = real.find((r) => r.product === 100);
    expect(r100?.limit.source).toBe('real');
    expect(r100?.suggested).toBe(Math.floor((10 * 1.2) / 1.4));
    expect(real.find((r) => r.product === 200)?.limit.source).toBe('market');
  });

  it('feeds our own sold-per-day to the market limit after 24 h of coverage; your Libro pace still wins', () => {
    const own = { house: 110, hours: 30, at: 0, items: { '100': [20, 25] as [number, number] } };
    const est = buildRows({ recipes, known, ovenRecipes: new Set([200]), ctx, settings: SETTINGS, ownSales: own });
    const r100 = est.find((r) => r.product === 100);
    expect(r100).toMatchObject({ soldPerDay: 20, soldSource: 'own' });
    expect(r100?.limit).toMatchObject({ source: 'market', perDay: 20, own: true });
    expect(limitText(r100!.limit)).toContain('estimación propia');
    // Tracked but no sales seen: 0, not Umbral's number.
    expect(est.find((r) => r.product === 200)).toMatchObject({ soldPerDay: 0, soldSource: 'own' });
    const young = buildRows({ recipes, known, ovenRecipes: new Set([200]), ctx, settings: SETTINGS, ownSales: { ...own, hours: 23 } });
    expect(young.find((r) => r.product === 100)).toMatchObject({ soldPerDay: 1000, soldSource: 'umbral' });
    expect(rows.find((r) => r.product === 100)?.soldSource).toBe('umbral');
    const paces = new Map([[100, { sales: 5, units: 70, perDay: 10, returned: 0, sellThrough: 1 }]]);
    const real = buildRows({ recipes, known, ovenRecipes: new Set([200]), ctx, settings: SETTINGS, paces, ownSales: own });
    expect(real.find((r) => r.product === 100)?.limit.source).toBe('real');
  });

  it('gives each dish its full batch within the gold budget and skips dishes it cannot pay a minimum batch for', () => {
    // 100 costs 100 per craft (71 suggested), 200 costs 200 + 30 oven per craft (21 suggested).
    expect([...suggest(rows, 3, 12000)]).toEqual([[100, 71], [200, 21]]);
    // 900 left after 100's batch pays only 3 crafts of 200: skipped, not added as a small batch.
    expect([...suggest(rows, 3, 8000)]).toEqual([[100, 71]]);
    // 5000 pays 50 crafts of 100 (still at least the minimum batch); 200 gets nothing.
    expect([...suggest(rows, 3, 5000)]).toEqual([[100, 50]]);
    // 1500 pays 15 crafts of 100 (below 20): skipped; 200 then gets 6 (below 20): skipped too.
    expect([...suggest(rows, 3, 1500)]).toEqual([]);
    // With a smaller minimum batch the same 15 crafts are enough.
    expect([...suggest(rows, 3, 1500, 5)]).toEqual([[100, 15]]);
    // A skipped dish does not stop the next, cheaper one from getting its batch.
    const base = rows.find((r) => r.product === 100)!;
    const dear = { ...base, product: 2001, cost: 1000, profit: 5000, suggested: 40 };
    const cheap = { ...base, product: 2002, cost: 10, profit: 100, suggested: 30 };
    expect([...suggest([dear, cheap], 3, 10000)]).toEqual([[2002, 30]]);
    expect([...suggest(rows, 3, null)]).toEqual([[100, 71], [200, 21]]);
  });

  it('con mínimo de ventas al día y de recetas: sube la tanda hasta las recetas mínimas y descarta lo que vende poco', () => {
    const rules = { minCrafts: 100, minSoldPerDay: 200, settings: SETTINGS };
    // 100 (1000/día) y 200 (300/día, horno) suben a 100 recetas (≈140 platos); 200 gana más por receta.
    expect([...suggest(rows, 3, null, 1, rules)]).toEqual([[200, 100], [100, 100]]);
    // 200 se vende 300 al día: fuera con un mínimo de 500.
    expect([...suggest(rows, 3, null, 1, { ...rules, minSoldPerDay: 500 })]).toEqual([[100, 100]]);
    // Un horno da 100 recetas por hora: 150 recetas no caben en una hora.
    expect([...suggest(rows, 3, null, 1, { ...rules, minCrafts: 150 })]).toEqual([[100, 150]]);
    // Un máximo manual por debajo de lo necesario la deja fuera.
    expect([...suggest(rows, 3, null, 1, { ...rules, settings: { ...SETTINGS, maxPerDish: 50 } })]).toEqual([]);
    // Con dinero solo para 99 recetas no llega al mínimo: no se sugiere a medias.
    expect([...suggest(rows, 3, 9900, 1, { ...rules, minSoldPerDay: 500 })]).toEqual([]);
  });

  it('si comprar los ingredientes de 100 platos sube tanto el coste que ya no renta, no lo sugiere', () => {
    // El ingrediente 1 (100 c) solo tiene 10 unidades baratas; el resto a 2000 c.
    const deep: PriceContext = { ...ctx, depth: { at: 0, items: { '1': [[100, 10], [2000, 1000]] } } };
    const rules = { minCrafts: 100, minSoldPerDay: 200, ctx: deep, fee: 0.05, settings: SETTINGS };
    const picks = suggest(rows, 3, null, 1, rules);
    expect(picks.has(100)).toBe(false);
  });

  it('«Rentables a N»: todos los platos que siguen dejando beneficio a N recetas, sin límite de platos', () => {
    // 100, 200 y 400 rentan (los días de existencias ya no cuentan); 300 pierde; 500 no tiene coste completo.
    expect([...worthAt(rows, 200, { minSoldPerDay: 0 })].sort()).toEqual([[100, 200], [200, 200], [400, 200]]);
    // 200 se vende 300 al día: fuera con un mínimo de 500.
    expect([...worthAt(rows, 400, { minSoldPerDay: 500 })]).toEqual([[100, 400]]);
    // Con pocas unidades baratas del ingrediente, a 800 recetas el precio medio se come el beneficio.
    const deep: PriceContext = { ...ctx, depth: { at: 0, items: { '1': [[100, 300], [3000, 5000]] } } };
    const rules = { minSoldPerDay: 0, ctx: deep, fee: 0.05 };
    expect(worthAt(rows, 200, rules).has(100)).toBe(true);
    expect(worthAt(rows, 800, rules).has(100)).toBe(false);
  });

  it('con historial de precios: descarta ingredientes caros y valora el plato a su precio habitual', () => {
    const t = (med: number): TrendPoint => [med, med, med, med, med, 48, 0];
    const rules = { minSoldPerDay: 0, ctx, fee: 0.05 };
    // El ingrediente 1 está a 100 y lo habitual es 80 (+25 %): ningún plato se recomienda.
    expect(worthAt(rows, 200, { ...rules, trends: { '1': t(80) } }).size).toBe(0);
    // Ingrediente normal, pero el plato 100 suele venderse a 60 y no a 1000: a 60 pierde.
    const picks = worthAt(rows, 200, { ...rules, trends: { '1': t(100), '100': t(60) } });
    expect(picks.has(100)).toBe(false);
    expect(picks.has(200)).toBe(true);
    // Si lo habitual está por encima del precio de hoy, se usa el de hoy.
    expect(worthAt(rows, 200, { ...rules, trends: { '1': t(100), '100': t(5000) } }).has(100)).toBe(true);
  });

  it('leaves out dishes whose suggested crafts are below the minimum batch', () => {
    expect([...suggest(rows, 3, null, 21)]).toEqual([[100, 71], [200, 21]]);
    expect([...suggest(rows, 3, null, 22)]).toEqual([[100, 71]]);
    expect([...suggest(rows, 3, null, 72)]).toEqual([]);
    expect(belowMinBatch(rows, 72)).toBe(true);
    expect(belowMinBatch(rows, 20)).toBe(false);
    // Nothing worth cooking at all is not a minimum-batch problem.
    expect(belowMinBatch(rows.filter((r) => r.product === 300), 72)).toBe(false);
  });

  it('suggests 3 dishes by default, ranked by batch profit with ties going to more crafts', () => {
    const base = rows.find((r) => r.product === 100)!;
    const many = [1, 2, 3, 4, 5].map((i) => ({ ...base, product: 1000 + i, profit: 10 * i, suggested: 50 }));
    // Same batch profit (1000): 1007 makes more crafts, so it ranks first.
    const tie = [
      { ...base, product: 1006, profit: 20, suggested: 50 },
      { ...base, product: 1007, profit: 10, suggested: 100 },
    ];
    expect([...suggest(many).keys()]).toEqual([1005, 1004, 1003]);
    expect([...suggest(tie).keys()]).toEqual([1007, 1006]);
  });

  it('buys the full quantity and adds the ovens needed', () => {
    const list = shoppingList(rows, new Map([[100, 10], [200, 150]]), ctx, SETTINGS);
    const reagent = list.ingredients.find((i) => i.id === 1);
    expect(reagent).toMatchObject({ need: 310, buy: 310, cost: 31000 });
    expect(reagent).not.toHaveProperty('have');
    expect(list.ovens).toMatchObject({ needed: 2, buy: 2, hours: 2 });
    expect(list.totals.spend).toBe(31000 + 6000);
    expect(list.totals.dishes).toBeCloseTo(160 * 1.4);
  });

  it('subtracts owned reagent stock before repricing the shopping list', () => {
    const list = shoppingList(rows, new Map([[100, 10]]), ctx, SETTINGS, new Map([[1, 4]]));
    expect(list.ingredients.find((i) => i.id === 1)).toMatchObject({ need: 10, buy: 6, cost: 600 });
    expect(list.totals.spend).toBe(600);
  });

  it('builds the shopping list only from ticked recipes', () => {
    const plan = new Map([[100, 10], [200, 150]]);
    const list = shoppingList(rows, tickedPlan(plan, [100]), ctx, SETTINGS);
    expect(list.dishes.map((d) => d.product)).toEqual([100]);
    expect(list.ingredients.find((i) => i.id === 1)).toMatchObject({ need: 10, buy: 10, cost: 1000 });
    expect(list.ovens).toMatchObject({ needed: 0, buy: 0 });
    expect(list.totals.spend).toBe(1000);
    expect(list.totals.dishes).toBeCloseTo(10 * 1.4);
  });

  it('an unticked plan and a ticked recipe without crafts add nothing', () => {
    const plan = new Map([[100, 10], [200, 150]]);
    expect(tickedPlan(plan, []).size).toBe(0);
    expect([...tickedPlan(plan, [300, 100])]).toEqual([[100, 10]]);
    const empty = shoppingList(rows, tickedPlan(new Map([[100, 0]]), [100]), ctx, SETTINGS);
    expect(empty.dishes).toEqual([]);
    expect(empty.totals.spend).toBe(0);
  });
});

describe('Ganancia total', () => {
  it('multiplies the profit per craft by the crafts planned', () => {
    expect(totalProfit(1500, 20)).toBe(30000);
    expect(totalProfit(-250, 4)).toBe(-1000);
  });

  it('is empty when nothing is planned or the profit is unknown', () => {
    expect(totalProfit(1500, 0)).toBeNull();
    expect(totalProfit(null, 10)).toBeNull();
  });

  it('sums only the ticked rows with crafts planned, losses included', () => {
    const rows = [
      { product: 1, profit: 1000 },
      { product: 2, profit: -200 },
      { product: 3, profit: 5000 },
      { product: 4, profit: null },
      { product: 5, profit: 700 },
    ];
    const plan = new Map([
      [1, 10],
      [2, 5],
      [3, 2],
      [4, 8],
    ]);
    // 3 is planned but not ticked; 5 is ticked but not planned; 4 has no profit.
    expect(tickedProfit(rows, plan, [1, 2, 4, 5])).toBe(10000 - 1000);
    expect(tickedProfit(rows, plan, [])).toBe(0);
  });
});

describe('fillPlan («Hacer» para todas)', () => {
  it('pone la misma cantidad en todas las recetas dadas y respeta las demás', () => {
    expect(fillPlan({ '1': 5, '9': 3 }, [1, 2], 100)).toEqual({ '1': 100, '2': 100, '9': 3 });
  });
  it('redondea hacia abajo y con 0 vacía solo esas recetas', () => {
    expect(fillPlan({}, [4], 7.9)).toEqual({ '4': 7 });
    expect(fillPlan({ '1': 5, '2': 6, '9': 3 }, [1, 2], 0)).toEqual({ '9': 3 });
  });
  it('no cambia el plan original', () => {
    const plan = { '1': 5 };
    fillPlan(plan, [1], 50);
    expect(plan).toEqual({ '1': 5 });
  });
});

describe('Coste/plato y Vender desde', () => {
  // Trucha de cabeza de mitril: 1 cruda (129c) -> 1,4 platos con el talento del 40 %.
  const trucha = { cost: 129, ovenCost: 0, dishes: 1.4, complete: true };
  it('reparte el coste (y el horno) entre los platos que salen', () => {
    expect(costPerDish(trucha)).toBeCloseTo(92.14, 2);
    expect(costPerDish({ cost: 100, ovenCost: 40, dishes: 2, complete: true })).toBe(70);
  });
  it('el precio mínimo cubre el coste tras la comisión y se redondea hacia arriba', () => {
    expect(breakEvenPrice(trucha, 0.05)).toBe(97);
    const min = breakEvenPrice(trucha, 0.05) as number;
    expect(profitPerCraft(1.4, min, 0.05, 129, 0)).toBeGreaterThanOrEqual(0);
    expect(profitPerCraft(1.4, min - 1, 0.05, 129, 0)).toBeLessThan(0);
  });
  it('sin coste completo o sin platos no da precio', () => {
    expect(costPerDish({ ...trucha, complete: false })).toBeNull();
    expect(breakEvenPrice({ ...trucha, dishes: 0 }, 0.05)).toBeNull();
  });
});
