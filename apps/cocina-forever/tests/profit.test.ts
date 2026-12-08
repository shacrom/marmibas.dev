import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyLibro, parseLibro, type Libro } from '../src/core/libro.js';
import { dishProfits, materialCosts, saleFee, type ProfitOptions, type RecipeInfo } from '../src/core/profit.js';

const REAL = readFileSync(new URL('./fixtures/LibroDeSubasta.lua', import.meta.url), 'utf8');
const STEW = 274971;
const FISH = 1001;
const SALT = 1002;
const PJ = 'Ana-X';

const STEW_RECIPE: RecipeInfo = { reagents: [[FISH, 2], [SALT, 1]], dishesPerCraft: 2 };

function options(over: Partial<ProfitOptions> = {}): ProfitOptions {
  return {
    pj: null,
    from: 0,
    defaultFee: 0.05,
    marketPrice: () => undefined,
    recipeOf: (id) => (id === STEW ? STEW_RECIPE : undefined),
    appNames: new Map(),
    nameOf: (id) => `#${id}`,
    isDish: (id) => id === STEW || id === 555,
    ...over,
  };
}

function libro(over: Partial<Libro>): Libro {
  return { ...emptyLibro(), ...over };
}

describe('saleFee', () => {
  it('uses the recorded commission', () => {
    expect(saleFee({ bruto: 1000, comision: 150 }, 0.05)).toEqual({ fee: 150, estimated: false });
  });
  it('derives the fee from neto when the commission is missing', () => {
    expect(saleFee({ bruto: 1000, comision: 0, deposito: 20, neto: 970 }, 0.05)).toEqual({ fee: 50, estimated: false });
  });
  it('estimates with the configured cut (5 % faction, 15 % neutral) when nothing is recorded', () => {
    expect(saleFee({ bruto: 1000, comision: 0 }, 0.05)).toEqual({ fee: 50, estimated: true });
    expect(saleFee({ bruto: 1000, comision: 0 }, 0.15)).toEqual({ fee: 150, estimated: true });
  });
});

describe('materialCosts', () => {
  it('prices reagents at what was paid; never-bought ones at market price, estimated', () => {
    const cost = materialCosts(
      {
        compras: [{ id: FISH, cant: 10, total: 1000, t: 1, pj: PJ }],
        fabricadas: [{ id: STEW, cant: 4, reactivos: [[FISH, 4], [SALT, 2]], t: 2, pj: PJ }],
      },
      { marketPrice: (id) => (id === SALT ? 50 : undefined), recipeOf: () => STEW_RECIPE }
    );
    // (4 × 100 + 2 × 50) / 4 dishes
    expect(cost(STEW)).toEqual({ perDish: 125, estimated: true });
  });

  it('is real (not estimated) when every reagent was bought', () => {
    const cost = materialCosts(
      {
        compras: [
          { id: FISH, cant: 10, total: 1000, t: 1, pj: PJ },
          { id: SALT, cant: 1, total: 30, t: 1, pj: PJ },
        ],
        fabricadas: [{ id: STEW, cant: 4, reactivos: [[FISH, 4], [SALT, 2]], t: 2, pj: PJ }],
      },
      { marketPrice: () => 9999, recipeOf: () => STEW_RECIPE }
    );
    expect(cost(STEW)).toEqual({ perDish: 115, estimated: false });
  });

  it('falls back to the recipe when the dish was never crafted', () => {
    const cost = materialCosts({ compras: [], fabricadas: [] }, { marketPrice: () => 100, recipeOf: () => STEW_RECIPE });
    // (2 × 100 + 1 × 100) / 2 dishes per craft
    expect(cost(STEW)).toEqual({ perDish: 150, estimated: true });
  });
});

describe('dishProfits', () => {
  it('nets fees, material cost and lost deposits per dish', () => {
    const report = dishProfits(
      libro({
        compras: [
          { id: FISH, cant: 10, total: 1000, t: 1, pj: PJ },
          { id: SALT, cant: 10, total: 500, t: 1, pj: PJ },
        ],
        fabricadas: [{ id: STEW, cant: 4, reactivos: [[FISH, 4], [SALT, 2]], t: 2, pj: PJ }],
        publicadas: [{ id: STEW, cant: 4, deposito: 40, t: 3, pj: PJ }],
        ventas: [{ id: STEW, cant: 2, bruto: 2000, comision: 100, t: 5, pj: PJ }],
        caducadas: [{ id: STEW, cant: 2, t: 6, pj: PJ }],
      }),
      options()
    );
    const d = report.dishes[0]!;
    expect(d.units).toBe(2);
    expect(d.fees).toBe(100);
    expect(d.netIncome).toBe(1900);
    expect(d.costPerDish).toBe(125);
    expect(d.materialCost).toBe(250);
    expect(d.materialsEstimated).toBe(false);
    expect(d.lostDeposits).toBe(20);
    expect(d.profit).toBe(1900 - 250 - 20);
    expect(d.margin).toBeCloseTo(1630 / 2000, 6);
  });

  it('resolves sales without id (id = false) by name and leaves non-dishes out', () => {
    const text = `LibroDeSubastaDB = { ["ventas"] = {
      { ["pj"]="${PJ}", ["id"]=false, ["nombre"]="Estofado", ["cant"]=1, ["bruto"]=1000, ["comision"]=50, ["t"]=10 },
      { ["pj"]="${PJ}", ["id"]=${STEW}, ["nombre"]="Estofado", ["cant"]=1, ["bruto"]=1000, ["comision"]=50, ["t"]=11 },
      { ["pj"]="${PJ}", ["id"]=false, ["nombre"]="Misterio", ["cant"]=1, ["bruto"]=10, ["comision"]=1, ["t"]=12 },
      { ["pj"]="${PJ}", ["id"]=2770, ["cant"]=1, ["bruto"]=10, ["comision"]=1, ["t"]=13 },
    } }`;
    const report = dishProfits(parseLibro(text), options());
    expect(report.dishes.map((d) => [d.id, d.units])).toEqual([[STEW, 2]]);
    expect(report.unresolvedSales).toBe(1);
    expect(report.otherSales).toBe(1);
  });

  it('estimates the fee and materials on the real example', () => {
    const l = parseLibro(REAL);
    l.ventas[0]!.comision = 0;
    delete l.ventas[0]!.neto;
    const report = dishProfits(l, options({ defaultFee: 0.15, marketPrice: () => 10 }));
    const d = report.dishes[0]!;
    expect(d.id).toBe(STEW);
    expect(d.fees).toBe(Math.round(268520 * 0.15));
    expect(d.feesEstimated).toBe(true);
    expect(d.costPerDish).toBe(15);
    expect(d.materialsEstimated).toBe(true);
    expect(d.profit).toBe(268520 - Math.round(268520 * 0.15) - 280 * 15);
  });

  it('sorts by profit and filters by character and date', () => {
    const OTHER = 555;
    const l = libro({
      fabricadas: [{ id: OTHER, cant: 1, reactivos: [], t: 1, pj: PJ }],
      ventas: [
        { id: OTHER, cant: 1, bruto: 5000, comision: 250, t: 5, pj: 'Bea-Y' },
        { id: STEW, cant: 1, bruto: 1000, comision: 50, t: 9, pj: PJ },
      ],
    });
    expect(dishProfits(l, options()).dishes.map((d) => d.id)).toEqual([OTHER, STEW]);
    expect(dishProfits(l, options({ pj: PJ })).dishes.map((d) => d.id)).toEqual([STEW]);
    expect(dishProfits(l, options({ from: 6 })).dishes.map((d) => d.id)).toEqual([STEW]);
  });
});

describe('dishProfits with non-dish sales', () => {
  it('leaves crafted non-cooking items out even when they appear in fabricadas', () => {
    const BAG = 9000;
    const report = dishProfits(
      libro({
        fabricadas: [{ id: BAG, cant: 1, reactivos: [[FISH, 1]], t: 1, pj: PJ }],
        ventas: [
          { id: BAG, nombre: 'Mochila de oficial', cant: 1, bruto: 90000, comision: 4500, t: 2, pj: PJ },
          { id: STEW, cant: 1, bruto: 1000, comision: 50, t: 3, pj: PJ },
        ],
      }),
      options()
    );
    expect(report.dishes.map((d) => d.id)).toEqual([STEW]);
    expect(report.otherSales).toBe(1);
  });
});
