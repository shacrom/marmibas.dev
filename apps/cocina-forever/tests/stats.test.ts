import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyLibro, parseLibro, type Libro } from '../src/core/libro.js';
import {
  characters,
  computeStats,
  dailyProfit,
  dayKey,
  dishCosts,
  lostDeposit,
  measureTalent,
  weightedCosts,
  type StatsOptions,
} from '../src/core/stats.js';

const REAL = readFileSync(new URL('./fixtures/LibroDeSubasta.lua', import.meta.url), 'utf8');
const PJ = 'Shacrom-Tocaeggs';

function options(over: Partial<StatsOptions> = {}): StatsOptions {
  return {
    pj: null,
    from: 0,
    materials: 'zero',
    marketPrice: () => undefined,
    appNames: new Map(),
    estimated: new Map(),
    nameOf: (id) => `#${id}`,
    // Mineral de cobre (2770) in the real example is not a cooking dish.
    isDish: (id) => id !== 2770,
    ...over,
  };
}

describe('computeStats on the real example', () => {
  it('280 estofados: 255094 c profit, ≈ 9,1 p per dish', () => {
    const stats = computeStats(parseLibro(REAL), options({ estimated: new Map([[274971, 850]]) }));
    const stew = stats.dishes.find((d) => d.id === 274971)!;
    expect(stew.units).toBe(280);
    expect(stew.income).toBe(255094);
    expect(stew.costPerDish).toBeNull();
    expect(stew.profit).toBe(255094);
    expect(stew.profitPerDish).toBeCloseTo(911.05, 2);
    expect(stew.estimatedPerDish).toBe(850);
    // Mineral de cobre is not a cooking dish: left out of every total.
    expect(stats.totals).toEqual({ units: 280, income: 255094, cost: 0, lostDeposits: 0, profit: 255094 });
    expect(stats.dishes.map((d) => d.id)).toEqual([274971]);
    expect(stats.nonDishSales).toBe(1);
    expect(stats.talent).toEqual({ average: null, samples: 0 });
    expect(stats.unmatchedReturns).toBe(0);
    expect(stats.counts).toEqual({ ventas: 2, publicadas: 1, compras: 0, fabricadas: 0, devueltas: 0 });
  });

  it('filters by character and date', () => {
    const libro = parseLibro(REAL);
    expect(computeStats(libro, options({ pj: 'Otro-Reino' })).dishes).toEqual([]);
    expect(computeStats(libro, options({ from: 1796752897 })).dishes.map((d) => d.id)).toEqual([274971]);
    expect(characters(libro)).toEqual([PJ]);
  });

  it('handles a fully empty history', () => {
    const stats = computeStats(emptyLibro(), options());
    expect(stats.dishes).toEqual([]);
    expect(stats.totals.profit).toBe(0);
    expect(dailyProfit(emptyLibro(), options())).toEqual({ days: [], series: [] });
  });
});

function crafted(): Libro {
  const libro = emptyLibro();
  libro.compras = [
    { id: 100, cant: 10, total: 1000, t: 1, pj: PJ },
    { id: 100, cant: 30, total: 1800, t: 2, pj: PJ },
  ];
  libro.fabricadas = [
    { id: 500, min: 1, max: 1, cant: 2, reactivos: [[100, 2], [200, 1]], t: 3, pj: PJ },
    { id: 500, min: 1, max: 1, cant: 1, reactivos: [[100, 2], [200, 1]], t: 4, pj: PJ },
    { id: 500, min: 1, max: 1, cant: 0, reactivos: [[100, 2], [200, 1]], t: 5, pj: PJ },
  ];
  libro.ventas = [{ id: 500, cant: 3, bruto: 600, comision: 30, t: 10, pj: PJ }];
  return libro;
}

describe('costs', () => {
  it('weighted average cost per unit of bought materials', () => {
    expect(weightedCosts(crafted().compras).get(100)).toBe(70);
  });

  it('cost per dish from crafts; never-bought materials at 0 or market price', () => {
    // Two readable crafts: 4 × 70 = 280 bought + 2 × unbought, over 3 dishes.
    expect(dishCosts(crafted(), 'zero', () => 50).get(500)).toEqual({ perDish: 280 / 3, unbought: true, unpriced: false });
    expect(dishCosts(crafted(), 'market', () => 50).get(500)).toEqual({ perDish: 380 / 3, unbought: true, unpriced: false });
    expect(dishCosts(crafted(), 'market', () => undefined).get(500)).toMatchObject({ unbought: true, unpriced: true });
    const stats = computeStats(crafted(), options({ materials: 'market', marketPrice: () => 50 }));
    expect(stats.dishes[0]?.cost).toBeCloseTo(380);
    expect(stats.dishes[0]?.profit).toBeCloseTo(570 - 380);
  });
});

describe('lost deposits', () => {
  it('matches the latest earlier listing of the same item and character', () => {
    const libro = emptyLibro();
    libro.publicadas = [
      { id: 7, cant: 10, deposito: 100, t: 10, pj: PJ },
      { id: 7, cant: 4, deposito: 80, t: 20, pj: PJ },
      { id: 7, cant: 4, deposito: 999, t: 20, pj: 'Otro-Reino' },
      { id: 7, cant: 4, deposito: 999, t: 40, pj: PJ },
    ];
    expect(lostDeposit({ id: 7, cant: 2, t: 30, pj: PJ }, 7, libro.publicadas)).toBe(40);
    expect(lostDeposit({ id: 7, cant: 1, t: 5, pj: PJ }, 7, libro.publicadas)).toBeNull();

    libro.caducadas = [{ id: 7, cant: 2, t: 30, pj: PJ }];
    libro.canceladas = [{ nombre: 'Cosa', cant: 1, t: 31, pj: PJ }, { id: 8, cant: 1, t: 32, pj: PJ }];
    libro.nombres = { Cosa: 7 };
    const stats = computeStats(libro, options());
    // 40 (caducada) + 80 × 1/4 (cancelada resolved through nombres); id 8 has no listing.
    expect(stats.totals.lostDeposits).toBe(60);
    expect(stats.totals.profit).toBe(-60);
    expect(stats.unmatchedReturns).toBe(1);
  });
});

describe('talent', () => {
  it('averages cant − (min+max)/2 over crafts with cant > 0', () => {
    const t = measureTalent([
      { id: 1, min: 1, max: 1, cant: 2, reactivos: [], t: 1, pj: PJ },
      { id: 1, min: 1, max: 1, cant: 1, reactivos: [], t: 2, pj: PJ },
      { id: 1, min: 1, max: 3, cant: 2, reactivos: [], t: 3, pj: PJ },
      { id: 1, min: 1, max: 1, cant: 0, reactivos: [], t: 4, pj: PJ },
    ]);
    expect(t.samples).toBe(3);
    expect(t.average).toBeCloseTo(1 / 3);
  });
});

describe('dailyProfit', () => {
  it('splits profit per day into the top dishes plus Otros', () => {
    const libro = emptyLibro();
    const day = 86400;
    libro.ventas = [
      { id: 1, cant: 1, bruto: 1000, comision: 0, t: 1_800_000_000, pj: PJ },
      { id: 2, cant: 1, bruto: 500, comision: 0, t: 1_800_000_000 + day, pj: PJ },
      { id: 3, cant: 1, bruto: 100, comision: 0, t: 1_800_000_000 + day, pj: PJ },
    ];
    const daily = dailyProfit(libro, options(), 2);
    expect(daily.days).toEqual([dayKey(1_800_000_000), dayKey(1_800_000_000 + day)]);
    expect(daily.series.map((s) => [s.key, s.values])).toEqual([
      ['1', [1000, 0]],
      ['2', [0, 500]],
      ['otros', [0, 100]],
    ]);
  });
});

describe('only cooking dishes count', () => {
  const NON_DISH = 9000;
  const DISH = 500;
  function mixed(): Libro {
    const libro = emptyLibro();
    libro.ventas = [
      { id: DISH, cant: 1, bruto: 1000, comision: 50, t: 1_800_000_000, pj: PJ },
      { id: NON_DISH, nombre: 'Mochila de oficial', cant: 1, bruto: 90000, comision: 4500, t: 1_800_000_000, pj: PJ },
      { nombre: 'Nadie sabe', cant: 1, bruto: 10, comision: 1, t: 1_800_000_000, pj: PJ },
    ];
    libro.publicadas = [{ id: NON_DISH, cant: 1, deposito: 300, t: 1, pj: PJ }];
    libro.caducadas = [{ id: NON_DISH, cant: 1, t: 2, pj: PJ }];
    libro.fabricadas = [
      { id: NON_DISH, min: 1, max: 1, cant: 3, reactivos: [], t: 3, pj: PJ },
      { id: DISH, min: 1, max: 1, cant: 1, reactivos: [], t: 4, pj: PJ },
    ];
    return libro;
  }
  const o = () => options({ isDish: (id) => id === DISH });

  it('leaves non-dish sales, returns and crafts out of dishes, totals and talent', () => {
    const stats = computeStats(mixed(), o());
    expect(stats.dishes.map((d) => d.id)).toEqual([DISH]);
    expect(stats.totals).toEqual({ units: 1, income: 950, cost: 0, lostDeposits: 0, profit: 950 });
    expect(stats.nonDishSales).toBe(2);
    expect(stats.unmatchedReturns).toBe(0);
    expect(stats.talent).toEqual({ average: 0, samples: 1 });
  });

  it('leaves them out of the profit per day', () => {
    const daily = dailyProfit(mixed(), o());
    expect(daily.series.map((s) => s.key)).toEqual([String(DISH)]);
    expect(daily.series[0]?.values).toEqual([950]);
  });
});
