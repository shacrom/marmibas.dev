import { describe, expect, it } from 'vitest';
import { alertText, alerts } from '../src/core/alerts.js';
import { DEFAULT_SETTINGS, MARKET_SHARE, OVEN_ITEM_ID, type PriceContext, type RecipeRow } from '../src/core/calc.js';
import { emptyLibro } from '../src/core/libro.js';
import type { Recipe, TrendPoint } from '../src/core/types.js';

const trend = (price: number): TrendPoint => [price, price, price, price, price, 24, 1];
const baseRecipe: Recipe = { recipe: null, spell: 1, name: 'Sopa de aleta nocturna', product: 100, qty: 1, reagents: [[1, 1]], taughtBy: [], skill: 1 };
function row(recipe: Recipe, known: boolean, price = 1000): RecipeRow {
  return { recipe, product: recipe.product, known, oven: false, dishes: 1, cost: 10, complete: true, ovenCost: 0,
    sell: { price, outlier: false }, mediaPrice: null, nowProfit: 900, profit: 900, soldPerDay: 100, ownSoldPerDay: null, listed: 10,
    stockDays: 0.1, suggested: 10, limit: { dishes: 100, perDay: 100, source: 'market' }, cap: null };
}
const ctx: PriceContext = { prices: {}, vendor: {} };
const opts = { ctx, settings: { fee: DEFAULT_SETTINGS.fee, ovenMinutes: DEFAULT_SETTINGS.ovenMinutes, secondsPerCraft: DEFAULT_SETTINGS.secondsPerCraft }, minSoldPerDay: 0, now: 100_000 };

describe('alerts', () => {
  it('suppresses sales-based advice when market sales are unknown', () => {
    const taught = { ...baseRecipe, product: 101, taughtBy: [2] };
    const dear = row(baseRecipe, true, 1000);
    const recipe = row(taught, false, 1000);
    dear.soldPerDay = null;
    recipe.soldPerDay = null;
    const result = alerts({ ...opts, recipes: [baseRecipe, taught], rows: [dear, recipe], known: new Set([100]),
      trends: { '100': trend(800) }, ctx: { prices: { 2: { minp: 100, qty: 500, name: 'Schematic', icon: '' } }, vendor: {} } });
    expect(result.some((a) => a.kind === 'caro' || a.kind === 'receta')).toBe(false);
  });

  it('reports cheap reagents and dear known dishes against history', () => {
    const dear = row(baseRecipe, true, 1000);
    dear.soldPerDay = 1000;
    const result = alerts({ ...opts, recipes: [baseRecipe], rows: [dear], known: new Set([100]),
      ctx: { prices: { 1: { minp: 800, qty: 500, name: 'Herb', icon: '' } }, vendor: {} },
      trends: { '1': trend(1000), '100': trend(800) } });
    expect(result.map((a) => a.kind)).toEqual(['caro', 'barato']);
    expect(result[0]!.strength).toBe((1000 - 800) * 1000 * MARKET_SHARE);
  });

  it('reports an auction recipe the player does not know with payback', () => {
    const taught = { ...baseRecipe, product: 101, taughtBy: [2] };
    const result = alerts({ ...opts, recipes: [taught], rows: [row(taught, false)], known: new Set(),
      ctx: { prices: { 2: { minp: 100, qty: 500, name: 'Schematic', icon: '' } }, vendor: {} } });
    expect(result.some((a) => a.kind === 'receta' && a.strength > 0 && alertText(a).includes('ganarías ~') && alertText(a).includes('/día'))).toBe(true);
  });

  it('orders recipes by daily profit, not days to pay back', () => {
    const tiny = { ...baseRecipe, product: 101, name: 'Tiny', taughtBy: [2] };
    const better = { ...baseRecipe, product: 102, name: 'Better', taughtBy: [3] };
    const rows = [row(tiny, false, 20), row(better, false, 1000)];
    rows[0]!.profit = 10;
    rows[0]!.soldPerDay = 20;
    rows[1]!.profit = 900;
    rows[1]!.soldPerDay = 100;
    const result = alerts({ ...opts, recipes: [tiny, better], rows, known: new Set(), ctx: { prices: {
      2: { minp: 1, qty: 500, name: 'Tiny recipe', icon: '' },
      3: { minp: 1000, qty: 500, name: 'Better recipe', icon: '' },
    }, vendor: {} } });
    expect(result.filter((a) => a.kind === 'receta').map((a) => a.id)).toEqual([102, 101]);
  });

  it('omits recipe advice below the minimum sales pace', () => {
    const taught = { ...baseRecipe, product: 101, taughtBy: [2] };
    const slow = row(taught, false, 1000);
    slow.soldPerDay = 5;
    const result = alerts({ ...opts, minSoldPerDay: 10, recipes: [taught], rows: [slow], known: new Set(),
      ctx: { prices: { 2: { minp: 100, qty: 500, name: 'Recipe', icon: '' } }, vendor: {} } });
    expect(result.some((a) => a.kind === 'receta')).toBe(false);
  });

  it('omits a worthless dish even when its price is 680 percent above usual', () => {
    const r = row(baseRecipe, true, 780);
    r.soldPerDay = 1;
    const result = alerts({ ...opts, recipes: [baseRecipe], rows: [r], known: new Set([100]),
      trends: { '100': trend(100) } });
    expect(result.some((a) => a.kind === 'caro')).toBe(false);
  });

  it('reports a cheap oven used by a known recipe candidate', () => {
    const ovenRecipe = { ...baseRecipe, oven: true };
    const ovenCandidate = row(ovenRecipe, true);
    ovenCandidate.oven = true;
    const result = alerts({ ...opts, recipes: [ovenRecipe], rows: [ovenCandidate], known: new Set([100]),
      ctx: { prices: { [OVEN_ITEM_ID]: { minp: 1, qty: 500, name: 'Oven', icon: '' } }, vendor: {} },
      trends: { [String(OVEN_ITEM_ID)]: trend(6000) } });
    expect(result.some((a) => a.kind === 'barato' && a.id === OVEN_ITEM_ID)).toBe(true);
  });

  it('does not report a cheap oven when no candidate recipe uses it', () => {
    const result = alerts({ ...opts, recipes: [baseRecipe], rows: [row(baseRecipe, true)], known: new Set([100]),
      ctx: { prices: { [OVEN_ITEM_ID]: { minp: 1, qty: 500, name: 'Oven', icon: '' } }, vendor: {} },
      trends: { [String(OVEN_ITEM_ID)]: trend(6000) } });
    expect(result.some((a) => a.kind === 'barato' && a.id === OVEN_ITEM_ID)).toBe(false);
  });

  it('omits cheap reagent advice below 50 silver saved per 100 crafts', () => {
    const result = alerts({ ...opts, recipes: [baseRecipe], rows: [row(baseRecipe, true)], known: new Set([100]),
      ctx: { prices: { 1: { minp: 89, qty: 500, name: 'Herb', icon: '' } }, vendor: {} },
      trends: { '1': trend(100) } });
    expect(result.some((a) => a.kind === 'barato')).toBe(false);
  });

  it('reports own listings above a competitor price', () => {
    const libro = emptyLibro();
    libro.publicadas.push({ id: 100, cant: 1, unidad: 1200, deposito: 0, t: 99_999, pj: 'Test' });
    libro.escaneo = { t: 99_999, pj: 'Test', items: { '100': { t: 99_999, min: 1100, q: 2, e: [{ precio: 1100, cant: 1 }], mias: 1 } } };
    const result = alerts({ ...opts, recipes: [baseRecipe], rows: [row(baseRecipe, true)], known: new Set([100]), libro });
    expect(alertText(result.find((a) => a.kind === 'superada')!)).toContain('más barato 11p');
  });

  it('sorts by strength and caps a busy feed only at presentation time (core keeps all)', () => {
    const recipes = Array.from({ length: 10 }, (_, n) => ({ ...baseRecipe, product: 100 + n, reagents: [[1 + n, 1] as [number, number]] }));
    const prices = Object.fromEntries(recipes.map((r) => [r.reagents[0]![0], { minp: 500, qty: 500, name: 'x', icon: '' }]));
    const trends = Object.fromEntries(recipes.map((r, n) => [String(r.reagents[0]![0]), trend(1000 + n * 10)]));
    const rows = recipes.map((recipe, n) => row(recipe, true, 1000 + n));
    const result = alerts({ ...opts, recipes, rows, known: new Set(recipes.map((r) => r.product)), ctx: { prices, vendor: {} }, trends });
    expect(result).toHaveLength(10);
    expect(result[0]!.strength).toBeGreaterThan(result[1]!.strength);
    expect(result.slice(0, 8)).toHaveLength(8);
  });
});
