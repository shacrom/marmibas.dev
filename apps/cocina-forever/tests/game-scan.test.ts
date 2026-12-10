import { describe, expect, it } from 'vitest';
import { applyScan } from '../src/core/game-scan.js';
import type { PriceContext } from '../src/core/calc.js';

describe('Libro scan prices', () => {
  const ctx: PriceContext = {
    prices: { '1': { name: 'x', icon: '', minp: 10, qty: 2 }, '2': { name: 'y', icon: '', minp: 4, qty: 5 } },
    vendor: {},
    depth: { at: 90, items: { '1': [[10, 2]], '2': [[4, 5]] } },
  };

  it('uses the Libro source per item when it is fresh and at least as new as Blizzard', () => {
    const scan = { t: 100, pj: 'A', items: { '1': { t: 99, min: 7, q: 4, mias: 0, e: [{ precio: 7, cant: 4 }] }, '2': { t: 89, min: 3, q: 1, mias: 0, e: [] } } };
    const result = applyScan(ctx, scan, 90, 100);
    expect(result.count).toBe(1);
    expect(result.ctx.prices['1']).toMatchObject({ minp: 7, qty: 4 });
    expect(result.ctx.prices['2']?.minp).toBe(4);
    expect(result.ctx.depth?.items['1']).toEqual([[7, 4]]);
    expect(result.ctx.depth?.items['2']).toEqual([[4, 5]]);
  });

  it('keeps Blizzard when its snapshot is newer than the Libro item reading', () => {
    const scan = { t: 100, pj: 'A', items: { '1': { t: 89, min: 7, q: 4, mias: 0, e: [{ precio: 7, cant: 4 }] } } };
    const result = applyScan(ctx, scan, 90, 100);
    expect(result.count).toBe(0);
    expect(result.ctx.prices['1']?.minp).toBe(10);
    expect(result.ctx.depth?.items['1']).toEqual([[10, 2]]);
  });

  it('ignores Libro readings older than six hours', () => {
    const scan = { t: 1_000_000, pj: 'A', items: { '1': { t: 1_000_000, min: 7, q: 4, mias: 0, e: [{ precio: 7, cant: 4 }] } } };
    const result = applyScan(ctx, scan, 0, 1_000_000 + 6 * 3600);
    expect(result.count).toBe(0);
    expect(result.ctx.prices['1']?.minp).toBe(10);
  });

  it('uses the Libro ladder as depth, falling back to min and quantity only when empty', () => {
    const scan = { t: 100, pj: 'A', items: {
      '1': { t: 99, min: 7, q: 4, mias: 0, e: [{ precio: 7, cant: 2 }, { precio: 9, cant: 5 }] },
      '2': { t: 99, min: 3, q: 6, mias: 0, e: [] },
    } };
    const result = applyScan(ctx, scan, 90, 100);
    expect(result.ctx.depth?.items['1']).toEqual([[7, 2], [9, 5]]);
    expect(result.ctx.depth?.items['2']).toEqual([[3, 6]]);
  });
});
