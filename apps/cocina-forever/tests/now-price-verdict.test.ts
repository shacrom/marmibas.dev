import { describe, expect, it } from 'vitest';
import { nowPriceRatioVerdict, nowPriceVerdict, NOW_PRICE_NORMAL_THRESHOLD } from '../src/core/calc.js';

describe('nowPriceVerdict', () => {
  it('uses the shared five percent boundary', () => {
    expect(NOW_PRICE_NORMAL_THRESHOLD).toBe(0.05);
    expect(nowPriceVerdict(95, 100)).toBe('barato');
    expect(nowPriceVerdict(96, 100)).toBe('normal');
    expect(nowPriceVerdict(105, 100)).toBe('caro');
    expect(nowPriceVerdict(104, 100)).toBe('normal');
  });

  it('reports no median when either price is unavailable or invalid', () => {
    expect(nowPriceVerdict(null, 100)).toBe('sin-media');
    expect(nowPriceVerdict(100, null)).toBe('sin-media');
    expect(nowPriceVerdict(0, 100)).toBe('sin-media');
  });
});

describe('nowPriceRatioVerdict', () => {
  it('classifies a relative difference with the shared five percent boundary', () => {
    expect(nowPriceRatioVerdict(-0.05)).toBe('barato');
    expect(nowPriceRatioVerdict(-0.049)).toBe('normal');
    expect(nowPriceRatioVerdict(0.049)).toBe('normal');
    expect(nowPriceRatioVerdict(0.05)).toBe('caro');
  });

  it('reports no comparison for a missing or invalid ratio', () => {
    expect(nowPriceRatioVerdict(null)).toBe('sin-media');
    expect(nowPriceRatioVerdict(Number.NaN)).toBe('sin-media');
  });
});
