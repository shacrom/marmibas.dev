import { describe, expect, it } from 'vitest';
import { salesByHour } from '../src/core/sales-by-hour.js';

describe('salesByHour', () => {
  it('counts units by local hour and weekday and finds the strongest three-hour window', () => {
    const now = Date.UTC(2026, 5, 1);
    const sales = [19, 20, 21].map((h, i) => ({ id: 7, cant: i + 1, bruto: 1, comision: 0, t: Date.UTC(2026, 4, 30, h) / 1000, pj: 'A' }));
    const result = salesByHour(sales, 'UTC', now)[0]!;
    expect(result.hours[19]).toBe(1);
    expect(result.weekdays[6]).toBe(6);
    expect([result.bestStart, result.bestEnd]).toEqual([19, 22]);
  });

  it('starts the best window at a single-hour sales peak', () => {
    const now = Date.UTC(2026, 5, 1);
    const sales = [{ id: 7, cant: 5, bruto: 1, comision: 0, t: Date.UTC(2026, 4, 30, 19) / 1000, pj: 'A' }];
    const result = salesByHour(sales, 'UTC', now)[0]!;
    expect([result.bestStart, result.bestEnd]).toEqual([19, 22]);
  });
});
