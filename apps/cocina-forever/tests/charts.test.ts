import { describe, expect, it } from 'vitest';
import { barChart, dailyChart, scatterChart } from '../src/ui/charts.js';

const fmt = (c: number) => `${c}c`;

describe('charts', () => {
  it('show a clean empty state without data', () => {
    expect(barChart([], fmt)).toContain('chart-empty');
    expect(dailyChart({ days: [], series: [] }, fmt)).toContain('Sin ventas');
    expect(scatterChart([], fmt)).toContain('Sin ventas');
  });

  it('draws one escaped bar per dish, losses in red, with the estimate when given', () => {
    const html = barChart(
      [
        { label: 'Estofado <b>', value: 900, compare: 850 },
        { label: 'Pan', value: -100, compare: null },
      ],
      fmt,
      { compareLabel: 'Estimado' }
    );
    expect(html.match(/<li>/g)).toHaveLength(2);
    expect(html).toContain('Estofado &#60;b&#62;');
    expect(html).toContain('hbar main neg');
    expect(html).toContain('sin estimación');
    expect(html).toContain('Estimado');
  });

  it('draws a column segment per dish and day', () => {
    const svg = dailyChart(
      { days: ['2026-12-07', '2026-12-08'], series: [{ key: '1', name: 'Estofado', values: [10, -5] }] },
      fmt
    );
    expect(svg.match(/<rect/g)).toHaveLength(2);
    expect(svg).toContain('7/12');
  });
});
