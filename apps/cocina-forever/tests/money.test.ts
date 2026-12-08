import { describe, expect, it } from 'vitest';
import { formatMoney, moneyHtml, moneyLabel, moneySvg } from '../src/core/money.js';

describe('formatMoney (plain text)', () => {
  it('keeps the letter format for text outputs', () => {
    expect(formatMoney(91100)).toBe('9o 11p');
    expect(formatMoney(120345)).toBe('12o 3p 45c');
    expect(formatMoney(5)).toBe('5c');
    expect(formatMoney(0)).toBe('0c');
    expect(formatMoney(-250)).toBe('−2p 50c');
    expect(formatMoney(null)).toBe('—');
  });
});

describe('moneyLabel', () => {
  it('spells the units out in Spanish', () => {
    expect(moneyLabel(91100)).toBe('9 oro 11 plata');
    expect(moneyLabel(120345)).toBe('12 oro 3 plata 45 cobre');
    expect(moneyLabel(-5)).toBe('−5 cobre');
    expect(moneyLabel(undefined)).toBe('—');
  });
});

describe('moneyHtml', () => {
  it('renders a number before each coin icon, with an accessible label', () => {
    const html = moneyHtml(91100);
    expect(html).toContain('title="9 oro 11 plata"');
    expect(html).toContain('<span class="sr-only">9 oro 11 plata</span>');
    expect(html).toMatch(/9<i class="coin coin-g"><\/i>/);
    expect(html).toMatch(/11<i class="coin coin-s"><\/i>/);
    expect(html).not.toContain('coin-c');
    expect(html).not.toMatch(/\d[opc]\b/);
  });

  it('hides leading zero units and keeps the minus sign', () => {
    const html = moneyHtml(-250);
    expect(html).not.toContain('coin-g');
    expect(html).toContain('−2<i class="coin coin-s">');
    expect(html).toContain('50<i class="coin coin-c">');
  });

  it('shows a dash for missing values', () => {
    expect(moneyHtml(null)).toBe('—');
  });
});

describe('moneySvg', () => {
  it('uses coloured coin glyphs inside SVG text', () => {
    const svg = moneySvg(91100);
    expect(svg).toContain('9<tspan class="coin-g">●</tspan>');
    expect(svg).toContain('11<tspan class="coin-s">●</tspan>');
  });
});
