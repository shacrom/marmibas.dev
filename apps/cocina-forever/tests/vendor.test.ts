import { describe, expect, it } from 'vitest';
import { recipeCost, type PriceContext } from '../src/core/calc.js';
import { buildPriceContext } from '../src/core/plan.js';
import { estimateVendorPrices, KNOWN_VENDOR_PRICES } from '../src/core/vendor.js';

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
});
