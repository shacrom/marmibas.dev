import { describe, expect, it } from 'vitest';
import { dishLimit, limitText, marketLimit, REAL_MIN_SALES, salesPaces } from '../src/core/limit.js';
import { emptyLibro, type Libro } from '../src/core/libro.js';

const DAY = 86400;
const NOW = 1_800_000_000;

function libroWith(parts: Partial<Libro>): Libro {
  return { ...emptyLibro(), ...parts };
}

const venta = (id: number, cant: number, daysAgo: number, pj = 'Shacrom-Tocaeggs', extra = {}) => ({
  id,
  cant,
  bruto: 0,
  comision: 0,
  t: NOW - daysAgo * DAY,
  pj,
  ...extra,
});

describe('market limit', () => {
  it('dishes per batch = sold per day × Cuota × 1 listing day', () => {
    expect(marketLimit(300, 0.1)).toEqual({ source: 'market', dishes: 30, perDay: 300, share: 0.1 });
    expect(dishLimit(300, 0.1, undefined).dishes).toBe(30);
  });
});

describe('real limit from Libro de Subasta', () => {
  it('uses your sales per day over the last 14 days × 1.2 when there are at least 3 sales', () => {
    const libro = libroWith({
      // 3 sales in the window, 40 units, the oldest 10 days ago: 4/day. One sale is too old.
      ventas: [venta(7, 10, 10), venta(7, 20, 5), venta(7, 10, 1), venta(7, 99, 20)],
    });
    const pace = salesPaces(libro, { character: 'Shacrom', now: NOW }).get(7);
    expect(pace).toMatchObject({ sales: 3, units: 40, returned: 0, sellThrough: 1 });
    expect(pace?.perDay).toBeCloseTo(4);
    const limit = dishLimit(300, 0.1, pace);
    expect(limit.source).toBe('real');
    expect(limit.dishes).toBeCloseTo(4 * 1.2);
  });

  it('scales by the sell-through rate when auctions came back (caducadas/canceladas)', () => {
    const libro = libroWith({
      ventas: [venta(7, 10, 10), venta(7, 20, 5), venta(7, 10, 1)],
      caducadas: [{ id: 7, cant: 6, t: NOW - 3 * DAY, pj: 'Shacrom-Tocaeggs' }],
      canceladas: [{ id: 7, cant: 4, t: NOW - 2 * DAY, pj: 'Shacrom-Tocaeggs' }],
    });
    const pace = salesPaces(libro, { character: 'Shacrom', now: NOW }).get(7);
    expect(pace?.returned).toBe(10);
    expect(pace?.sellThrough).toBeCloseTo(40 / 50);
    expect(dishLimit(300, 0.1, pace).dishes).toBeCloseTo(4 * 1.2 * 0.8);
  });

  it('uses the sale time (tventa) when present, else t', () => {
    const libro = libroWith({
      ventas: [venta(7, 10, 1, undefined, { tventa: NOW - 30 * DAY }), venta(7, 10, 1), venta(7, 10, 1), venta(7, 10, 1)],
    });
    expect(salesPaces(libro, { character: 'Shacrom', now: NOW }).get(7)?.sales).toBe(3);
  });

  it(`falls back to the market limit under ${REAL_MIN_SALES} sales, and only counts the chosen character`, () => {
    const libro = libroWith({
      ventas: [venta(7, 10, 2), venta(7, 10, 1), venta(7, 10, 1, 'Otro-Tocaeggs'), venta(7, 10, 1, 'Otro-Tocaeggs')],
    });
    const pace = salesPaces(libro, { character: 'Shacrom', now: NOW }).get(7);
    expect(pace?.sales).toBe(2);
    expect(dishLimit(300, 0.1, pace)).toMatchObject({ source: 'market', dishes: 30 });
    expect(salesPaces(libro, { character: null, now: NOW }).get(7)?.sales).toBe(4);
  });

  it('resolves sales without id by name', () => {
    const libro = libroWith({
      ventas: [1, 2, 3].map((d) => ({ nombre: 'Estofado', cant: 5, bruto: 0, comision: 0, t: NOW - d * DAY, pj: 'Shacrom' })),
      nombres: { Estofado: 9 },
    });
    expect(salesPaces(libro, { character: 'Shacrom', now: NOW }).get(9)?.units).toBe(15);
  });
});

describe('limit tooltip', () => {
  it('is one short line', () => {
    expect(limitText(marketLimit(300, 0.1))).toBe('Mercado: 300/día × 10 %');
    expect(limitText({ source: 'real', dishes: 18, perDay: 22, sellThrough: 0.85 })).toBe('Tu ritmo: 22/día · 85 % vendido');
    expect(limitText(marketLimit(300, 0.1), 'oven')).toBe('Mercado: 300/día × 10 % · tope: 1 horno');
    expect(limitText(marketLimit(300, 0.1), 'manual')).toBe('Mercado: 300/día × 10 % · tope: Máx. recetas/plato');
  });
});
