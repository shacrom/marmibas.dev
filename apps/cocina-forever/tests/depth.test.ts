import { describe, expect, it } from 'vitest';
import { buildDepth, buildDepthSnapshot, ladderCost, unitsUpTo, wallUnits, type MarketDepth } from '../src/core/depth.js';
import { bulkUnitPrice, recipeCost, type PriceContext } from '../src/core/calc.js';
import { depthFor, emptyHouseState, pack, snapshotPricesFor, type HouseState } from '../server/sales.js';
import { memoryDoc } from '../server/store.js';
import type { ItemPrice } from '../src/core/types.js';

const price = (minp: number, qty = 500): ItemPrice => ({ name: '', icon: '', minp, qty});

describe('buildDepth', () => {
  it('agrupa por precio, ordena del más barato y corta por unidades y escalones', () => {
    const d = buildDepth([
      { item: 1, qty: 5, unit: 120 },
      { item: 1, qty: 20, unit: 100 },
      { item: 1, qty: 10, unit: 100 },
      { item: 1, qty: 3, unit: 0 },
      { item: 2, qty: 1, unit: 50 },
    ]);
    expect(d['1']).toEqual([
      [100, 30],
      [120, 5],
    ]);
    expect(d['2']).toEqual([[50, 1]]);
    const cut = buildDepth(
      [
        { item: 1, qty: 30, unit: 1 },
        { item: 1, qty: 30, unit: 2 },
        { item: 1, qty: 30, unit: 3 },
      ],
      50,
      10
    );
    expect(cut['1']).toEqual([
      [1, 30],
      [2, 20],
    ]);
  });
  it('reserves the deep limits for reagent ids and marks both kinds of truncation', () => {
    const listings = [
      ...Array.from({ length: 320 }, (_, i) => ({ item: 1, qty: 1, unit: i + 1 })),
      ...Array.from({ length: 50 }, (_, i) => ({ item: 2, qty: 1, unit: i + 1 })),
      ...Array.from({ length: 200 }, (_, i) => ({ item: 3, qty: 100, unit: i + 1 })),
    ];
    const depth = buildDepthSnapshot(listings, 1000, undefined, undefined, new Set([1, 3]));
    expect(depth.items['1']).toHaveLength(300);
    expect(depth.items['2']).toHaveLength(40);
    expect(depth.items['3']).toHaveLength(150);
    expect(depth.truncated).toEqual({ '1': true, '2': true, '3': true });
    expect((depth.items['3'] ?? []).reduce((sum, [, qty]) => sum + qty, 0)).toBe(15000);
  });
});

describe('ladderCost, unitsUpTo y muro', () => {
  const ladder: [number, number][] = [
    [100, 20],
    [130, 100],
    [200, 50],
  ];
  it('compra empezando por lo más barato', () => {
    expect(ladderCost(ladder, 20)).toEqual({ cost: 2000, avg: 100, short: 0 });
    // 20 × 100 + 100 × 130 + 20 × 200 = 19 000 → 135,71 de media
    expect(ladderCost(ladder, 140)?.avg).toBeCloseTo(135.71, 2);
  });
  it('si no hay bastantes, cuenta las que faltan al último precio', () => {
    const c = ladderCost(ladder, 200);
    expect(c?.short).toBe(30);
    expect(c?.cost).toBe(2000 + 13000 + 50 * 200 + 30 * 200);
  });
  it('sin escalones o sin unidades no hay coste', () => {
    expect(ladderCost(undefined, 5)).toBeNull();
    expect(ladderCost(ladder, 0)).toBeNull();
  });
  it('cuenta unidades hasta un precio y el muro hasta +5 %', () => {
    expect(unitsUpTo(ladder, 130)).toBe(120);
    expect(wallUnits(ladder)).toBe(20);
    expect(wallUnits([[100, 20], [104, 30], [106, 9]])).toBe(50);
    expect(wallUnits(undefined)).toBe(0);
  });
});

describe('bulkUnitPrice y recipeCost con «Hacer»', () => {
  const depth: MarketDepth = { at: 1000, items: { '8365': [[129, 20], [140, 200]] } };
  const ctx: PriceContext = { prices: { '8365': price(129), '2678': price(5) }, vendor: { '2678': 2 }, depth };
  it('una unidad cuesta el mínimo; muchas, la media de las más baratas', () => {
    expect(bulkUnitPrice(8365, 1, ctx)?.price).toBe(129);
    const big = bulkUnitPrice(8365, 140, ctx);
    // 20 × 129 + 120 × 140 = 19 380 → 138,43
    expect(big?.price).toBeCloseTo(138.43, 2);
    expect(big?.depth).toMatchObject({ units: 140, first: 129, short: 0, at: 1000 });
  });
  it('nunca por debajo del mínimo actual (un escaneo más nuevo puede ser más caro)', () => {
    const newer: PriceContext = { ...ctx, prices: { '8365': price(150) } };
    expect(bulkUnitPrice(8365, 140, newer)?.price).toBe(150);
  });
  it('el vendedor gana si es más barato que la media', () => {
    const c: PriceContext = { ...ctx, vendor: { '8365': 135 } };
    expect(bulkUnitPrice(8365, 140, c)).toMatchObject({ price: 135, where: 'vendor' });
    expect(bulkUnitPrice(8365, 10, c)).toMatchObject({ price: 129, where: 'ah' });
  });
  it('sin datos de profundidad se queda con el mínimo', () => {
    expect(bulkUnitPrice(8365, 140, { ...ctx, depth: undefined })?.price).toBe(129);
  });
  it('recipeCost usa las unidades de todas las recetas planeadas', () => {
    expect(recipeCost([[8365, 1]], ctx).cost).toBe(129);
    expect(recipeCost([[8365, 1]], ctx, 140).cost).toBeCloseTo(138.43, 2);
  });
});

describe('depthFor (servidor)', () => {
  const env = { clientId: 'x', clientSecret: 'y' };
  const t0 = 1_800_000_000;
  const state: HouseState = {
    ...emptyHouseState(110),
    snapshot: t0,
    listings: [pack({ id: 1, item: 8365, qty: 20, unit: 129, left: 'LONG' }), pack({ id: 2, item: 8365, qty: 5, unit: 140, left: 'SHORT' })],
  };
  const stores = { state: () => memoryDoc(() => emptyHouseState(110), state), day: () => { throw new Error('no'); }, summary: () => { throw new Error('no'); } };
  it('da solo escalones agregados del último snapshot', async () => {
    const d = await depthFor(110, { env, stores: stores as never, now: () => t0 + 60, cache: false });
    expect(d).toEqual({ at: t0, items: { '8365': [[129, 20], [140, 5]] } });
  });
  it('derives each minimum and total quantity from the complete snapshot listings', async () => {
    const prices = await snapshotPricesFor(110, { env, stores: stores as never, now: () => t0 + 60 });
    expect(prices).toEqual({ at: t0, items: { '8365': { minp: 129, qty: 25 } }, depth: { at: t0, items: { '8365': [[129, 20], [140, 5]] } } });
  });
  it('sin credenciales o con datos viejos no da nada', async () => {
    expect(await depthFor(110, { env: null, stores: stores as never, now: () => t0, cache: false })).toBeNull();
    expect(await depthFor(110, { env, stores: stores as never, now: () => t0 + 7 * 3600, cache: false })).toBeNull();
  });
});
