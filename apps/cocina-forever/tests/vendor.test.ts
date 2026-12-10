import { describe, expect, it } from 'vitest';
import { recipeCost, unitPrice, type PriceContext } from '../src/core/calc.js';
import { buildPriceContext } from '../src/core/plan.js';
import { estimateVendorPrices, KNOWN_VENDOR_PRICES, resolveVendorPrices } from '../src/core/vendor.js';

describe('vendor prices', () => {
  it('uses in-game prices before the four-times estimate and estimates other vendor goods', () => {
    expect(estimateVendorPrices({
      159: { sell: 1 },
      2678: { sell: 1 },
      2692: { sell: 10 },
      3713: { sell: 40 },
      4470: { sell: 10 },
      1179: { sell: 3 },
    })).toEqual({
      ...KNOWN_VENDOR_PRICES,
      1179: 12,
    });
  });

  it('ignores legacy overrides and carries known-price fractions through costs', () => {
    const { ctx } = buildPriceContext({
      prices: {},
      updated: 0,
      recipes: [],
      staticItems: { '159': { es: 'Agua', icon: '' } },
      vendorOverrides: { '159': 7 },
      includeKnownVendorPrices: true,
    });
    expect(ctx.vendor['159']).toBe(KNOWN_VENDOR_PRICES[159]);

    const prices: PriceContext = { prices: {}, vendor: { 159: KNOWN_VENDOR_PRICES[159] as number } };
    expect(recipeCost([[159, 2]], prices)).toEqual({ cost: 9.2, complete: true, missing: [] });
  });

  it('resolves add-on readings before known prices and estimates', () => {
    const resolved = resolveVendorPrices({
      159: { sell: 10 },
      1179: { sell: 3 },
      1205: { sell: 2 },
    }, {
      159: { p: 100, q: 10, t: 1, npc: 'Emrul', pj: 'Ana-R' },
      99001: { p: 75, q: 3, t: 2, pj: 'Ana-R' },
    });
    expect(resolved.prices['159']).toBe(10);
    expect(resolved.sources['159']).toMatchObject({ kind: 'read', npc: 'Emrul' });
    expect(resolved.prices['2678']).toBe(KNOWN_VENDOR_PRICES[2678]);
    expect(resolved.sources['2678']).toEqual({ kind: 'known' });
    expect(resolved.prices['1179']).toBe(12);
    expect(resolved.sources['1179']).toEqual({ kind: 'estimated' });
    expect(resolved.prices['99001']).toBe(25);
  });

  it('prices an unknown item seen at a vendor and marks it vendor-sold', () => {
    const { ctx } = buildPriceContext({
      prices: { 99001: { name: 'Unknown', icon: '', minp: 500, qty: 2 } },
      updated: 1,
      recipes: [],
      staticItems: {},
      mercader: { 99001: { p: 120, q: 3, t: 9999999999, npc: 'Tendero', pj: 'Ana-R' } },
    });
    expect(ctx.vendor['99001']).toBe(40);
    expect(ctx.vendorSources?.['99001']).toMatchObject({ kind: 'read', npc: 'Tendero' });
    expect(unitPrice(99001, ctx)).toEqual({ price: 40, where: 'vendor', outlier: false });
  });
});
