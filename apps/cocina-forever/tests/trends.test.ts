import { describe, expect, it } from 'vitest';
import type { Reading, UmbralReading } from '../server/history.js';
import { memoryDoc } from '../server/store.js';
import { emptyDay, type HistoryDay } from '../server/history.js';
import { buildTrends, quantile, trendDays, trendsFor } from '../server/trends.js';
import { paidPrices, priceVerdict, recipeIngredientsVerdict, verdictOrder, MIN_SAMPLES } from '../src/core/trends.js';
import type { TrendPoint } from '../src/core/types.js';

const NOW = 1_796_820_000;
const H = 3600;

function umbral(house: number, updated: number, items: Record<string, [number, number]>): UmbralReading {
  const out: UmbralReading['items'] = {};
  for (const [id, [minp, qty]] of Object.entries(items)) out[id] = [minp, qty, 0, 0];
  return { source: 'umbral', region: 'eu', set: 'A', faction: 'alliance', house, updated, at: updated, items: out };
}

describe('quantile', () => {
  it('interpolates between neighbours', () => {
    expect(quantile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(quantile([10, 20, 30, 40], 0)).toBe(10);
    expect(quantile([10, 20, 30, 40], 1)).toBe(40);
    expect(quantile([], 0.5)).toBe(0);
  });
});

describe('buildTrends', () => {
  it('summarises the house minimum per reading over the window, ignoring other houses, empty listings and old readings', () => {
    const readings: Reading[] = [
      umbral(110, NOW - 20 * 86400, { 1: [9999, 5] }), // too old
      umbral(110, NOW - 3 * H, { 1: [100, 5], 2: [50, 0] }),
      umbral(110, NOW - 2 * H, { 1: [200, 5], 2: [0, 3] }),
      umbral(110, NOW - 1 * H, { 1: [300, 5] }),
      umbral(999, NOW - 1 * H, { 1: [1, 5] }), // other house
      { source: 'scan', realm: 'X Alliance', updated: NOW - H, at: NOW, items: { 1: [5, 1] } },
    ];
    const t = buildTrends(readings, 110, [1, 2, 3], NOW);
    expect(t.items['1']).toEqual([200, 150, 250, 100, 300, 3, NOW - 3 * H]);
    expect(t.items['2']).toBeUndefined();
    expect(t.items['3']).toBeUndefined();
    expect(t.days).toBe(14);
  });

  it('lists the UTC days the window touches', () => {
    const days = trendDays(NOW, 2);
    expect(days.length).toBe(3);
    expect(days[2]).toBe(new Date(NOW * 1000).toISOString().slice(0, 10));
  });
});

describe('trendsFor', () => {
  it('reads the day documents and skips unreadable days', async () => {
    const today = new Date(NOW * 1000).toISOString().slice(0, 10);
    const docs = new Map<string, ReturnType<typeof memoryDoc<HistoryDay>>>();
    const store = (day: string) => {
      if (day !== today) return { read: () => Promise.reject(new Error('missing')), write: () => Promise.reject(new Error('no')) };
      const doc = docs.get(day) ?? memoryDoc<HistoryDay>(() => emptyDay(day), { version: 1, day, readings: [umbral(110, NOW - H, { 7: [40, 2] })] });
      docs.set(day, doc);
      return doc;
    };
    const t = await trendsFor(110, [7], { store, now: () => NOW, cache: false });
    expect(t?.items['7']).toEqual([40, 40, 40, 40, 40, 1, NOW - H]);
    expect(await trendsFor(110, [8], { store, now: () => NOW, cache: false })).toBeNull();
    const broken = () => ({ read: () => Promise.reject(new Error('down')), write: () => Promise.reject(new Error('down')) });
    expect(await trendsFor(110, [7], { store: broken, now: () => NOW, cache: false })).toBeNull();
  });
});

describe('priceVerdict', () => {
  const trend = (med: number, n = MIN_SAMPLES): TrendPoint => [med, med - 10, med + 10, med - 20, med + 20, n, NOW];

  it('marks cheap, normal and dear against the usual price', () => {
    expect(priceVerdict(90, trend(100))).toMatchObject({ status: 'barato', ref: 100, samples: MIN_SAMPLES });
    expect(priceVerdict(105, trend(100)).status).toBe('normal');
    expect(priceVerdict(110, trend(100)).status).toBe('caro');
  });

  it("does not judge without enough history, never against Umbral's region-wide average", () => {
    expect(priceVerdict(2000, trend(1894, MIN_SAMPLES - 1))).toMatchObject({ status: 'sin-datos', ref: null });
    expect(priceVerdict(2000, trend(1894, 16))).toMatchObject({ status: 'normal', ref: 1894, samples: 16 });
    expect(priceVerdict(130, undefined)).toMatchObject({ status: 'sin-datos', ref: null, samples: 0 });
    expect(priceVerdict(null, trend(100))).toMatchObject({ status: 'sin-datos', ref: 100 });
  });

  it('orders cheap first, cheapest ratio first', () => {
    const a = priceVerdict(80, trend(100));
    const b = priceVerdict(85, trend(100));
    const c = priceVerdict(150, trend(100));
    const list = [c, b, a].sort((x, y) => verdictOrder(x)[0] - verdictOrder(y)[0] || verdictOrder(x)[1] - verdictOrder(y)[1]);
    expect(list).toEqual([a, b, c]);
  });
});

describe('paidPrices', () => {
  it('averages what was paid per unit and keeps the latest purchase', () => {
    const paid = paidPrices([
      { id: 2452, cant: 500, total: 969852, t: 100, pj: 'A' },
      { id: 2452, cant: 400, total: 887940, t: 200, pj: 'A' },
      { id: 730, cant: 200, total: 26625, t: 150, pj: 'B' },
      { cant: 5, total: 50, t: 1, pj: 'A' }, // no id
    ]);
    expect(paid.get(2452)).toEqual({ units: 900, avg: 2064, last: 2220, lastAt: 200 });
    expect(paid.get(730)?.avg).toBe(133);
    expect(paidPrices([{ id: 730, cant: 200, total: 26625, t: 150, pj: 'B' }], 'A').size).toBe(0);
  });
});

describe('recipeIngredientsVerdict', () => {
  const t = (med: number, n = MIN_SAMPLES): TrendPoint => [med, med, med, med, med, n, NOW];
  const prices: Record<number, { price: number; where: string }> = {
    2452: { price: 1500, where: 'ah' }, // Swiftthistle, usual 2000
    159: { price: 5, where: 'vendor' }, // water
    730: { price: 200, where: 'ah' }, // no history
  };
  const trends: Record<number, TrendPoint> = { 2452: t(2000), 159: t(1), 730: t(100, MIN_SAMPLES - 1) };

  it('compares the craft cost now with the cost at usual prices, vendor items unchanged', () => {
    const v = recipeIngredientsVerdict([[2452, 1], [159, 1]], (id) => prices[id] ?? null, (id) => trends[id]);
    expect(v?.status).toBe('barato');
    expect(v?.ratio).toBeCloseTo(1505 / 2005, 5);
    expect(v?.parts[1]).toEqual({ id: 159, qty: 1, now: 5, usual: 5, judged: false });
  });

  it('is null when nothing can be judged or a price is missing', () => {
    expect(recipeIngredientsVerdict([[730, 2], [159, 1]], (id) => prices[id] ?? null, (id) => trends[id])).toBeNull();
    expect(recipeIngredientsVerdict([[2452, 1], [999, 1]], (id) => prices[id] ?? null, (id) => trends[id])).toBeNull();
  });
});
