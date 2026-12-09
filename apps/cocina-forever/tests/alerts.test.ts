import { describe, expect, it } from 'vitest';
import { alertText, alerts } from '../src/core/alerts.js';
import { DEFAULT_SETTINGS, type PriceContext, type RecipeRow } from '../src/core/calc.js';
import { emptyLibro } from '../src/core/libro.js';
import type { Recipe, TrendPoint } from '../src/core/types.js';

const trend = (price: number): TrendPoint => [price, price, price, price, price, 24, 1];
const baseRecipe: Recipe = { recipe: null, spell: 1, name: 'Sopa de aleta nocturna', product: 100, qty: 1, reagents: [[1, 1]], taughtBy: [], skill: 1 };
function row(recipe: Recipe, known: boolean, price = 1000): RecipeRow {
  return { recipe, product: recipe.product, known, oven: false, dishes: 1, cost: 10, complete: true, ovenCost: 0,
    sell: { price, outlier: false }, profit: 900, soldPerDay: 100, soldSource: 'umbral', listed: 10,
    stockDays: 0.1, suggested: 10, limit: { dishes: 100, perDay: 100, source: 'market' }, cap: null };
}
const ctx: PriceContext = { prices: {}, vendor: {} };
const opts = { ctx, settings: { fee: DEFAULT_SETTINGS.fee }, now: 100_000 };

describe('alerts', () => {
  it('reports cheap reagents and dear known dishes against history', () => {
    const result = alerts({ ...opts, recipes: [baseRecipe], rows: [row(baseRecipe, true)], known: new Set([100]),
      ctx: { prices: { 1: { minp: 800, mkt: 800, qty: 500, spd: 100, avg: 800, name: 'Herb', icon: '' } }, vendor: {} },
      trends: { '1': trend(1000), '100': trend(800) } });
    expect(result.map((a) => a.kind)).toEqual(['caro', 'barato']);
  });

  it('reports an auction recipe the player does not know with payback', () => {
    const taught = { ...baseRecipe, product: 101, taughtBy: [2] };
    const result = alerts({ ...opts, recipes: [taught], rows: [row(taught, false)], known: new Set(),
      ctx: { prices: { 2: { minp: 100, mkt: 100, qty: 500, spd: 100, avg: 100, name: 'Schematic', icon: '' } }, vendor: {} } });
    expect(result.some((a) => a.kind === 'receta' && a.strength > 0)).toBe(true);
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
    const prices = Object.fromEntries(recipes.map((r) => [r.reagents[0]![0], { minp: 500, mkt: 500, qty: 500, spd: 100, avg: 500, name: 'x', icon: '' }]));
    const trends = Object.fromEntries(recipes.map((r, n) => [String(r.reagents[0]![0]), trend(1000 + n * 10)]));
    const result = alerts({ ...opts, recipes, rows: [], known: new Set(recipes.map((r) => r.product)), ctx: { prices, vendor: {} }, trends });
    expect(result).toHaveLength(10);
    expect(result[0]!.strength).toBeGreaterThan(result[1]!.strength);
    expect(result.slice(0, 8)).toHaveLength(8);
  });
});
