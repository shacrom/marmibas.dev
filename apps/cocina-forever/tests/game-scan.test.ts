import { describe, expect, it } from 'vitest';
import { applyScan } from '../src/core/game-scan.js';
import type { PriceContext } from '../src/core/calc.js';

describe('Libro scan prices', () => {
  it('overrides fresh prices and depth, ignoring stale or older entries', () => {
    const ctx: PriceContext = { prices: { '1': { name: 'x', icon: '', minp: 10, mkt: 10, qty: 2, spd: 1, avg: 10 } }, vendor: {}, depth: { at: 90, items: {} } };
    const scan = { t: 100, pj: 'A', items: { '1': { t: 99, min: 7, q: 4, mias: 0, e: [{ precio: 7, cant: 4 }] }, '2': { t: 50, min: 3, q: 1, mias: 0, e: [] } } };
    const result = applyScan(ctx, scan, 90, 100);
    expect(result.count).toBe(1);
    expect(result.ctx.prices['1']?.minp).toBe(7);
    expect(result.ctx.depth?.items['1']).toEqual([[7, 4]]);
    expect(result.ctx.prices['2']).toBeUndefined();
  });
});
