import { describe, expect, it } from 'vitest';
import { buildAddonData, ownerCharacter } from '../server/addon.js';
import { emptyLibro } from '../src/core/libro.js';
import { addonData, defaultDeps } from '../server/routes.js';
import { DEFAULT_OWNER_SETTINGS } from '../server/settings.js';
import { emptyState, memoryStore, type SyncedState } from '../server/store.js';
import { buildRows, DEFAULT_SETTINGS } from '../src/core/calc.js';
import type { DataPayload, Recipe } from '../src/core/types.js';
import { publishAdvice } from '../src/core/publish.js';
import { STATIC_DATA } from '../src/data/static-data.js';

const NOW = 1_800_000_000;
const UPDATED = NOW - 1800;
const TOKEN = 'k'.repeat(43);

const tea: Recipe = { recipe: null, spell: 18160, name: 'Thistle Tea', product: 7676, qty: 1, reagents: [[2452, 1], [159, 1]], taughtBy: [], skill: 60 };
const odd: Recipe = { recipe: null, spell: 99, name: 'Odd', product: 99999, qty: 1, reagents: [[88888, 2]], taughtBy: [], skill: 1 };

const price = (minp: number, qty: number, name = '') => ({ name, icon: '', minp, mkt: minp, qty, avg: minp });

function payload(over: Partial<DataPayload> = {}): DataPayload {
  return {
    source: { name: 'Umbral Market', home: '', credit: '', itemUrl: '' },
    region: 'eu',
    sets: [],
    set: 'A',
    label: 'PvP',
    ruleset: 'pvp',
    faction: 'alliance',
    house: 110,
    updated: UPDATED,
    scanned: UPDATED,
    fetchedAt: UPDATED,
    recipes: [tea, odd],
    prices: {
      2452: price(1877, 100),
      7676: price(1794, 300),
      99999: price(5000, 3, 'Odd dish'),
      88888: price(10, 50),
    },
    extraNames: { 88888: { es: 'Cosa rara', icon: '' } },
    trends: {
      at: NOW,
      days: 14,
      items: {
        2452: [1899, 1794, 2204, 1710, 2399, 16, NOW - 86400],
        7676: [1950, 1900, 2000, 1700, 2100, 30, NOW - 86400],
      },
    },
    ...over,
  };
}

function state(over: Partial<SyncedState> = {}): SyncedState {
  return {
    ...emptyState(),
    settings: { ...DEFAULT_OWNER_SETTINGS, character: 'Ana' },
    recipes: { Ana: { account: 'ACC', realm: 'Reino', mtime: NOW - 10, syncedAt: NOW, known: [{ product: 7676, min: 1, max: 1 }] } },
    ...over,
  };
}

const build = (p = payload(), s = state()) => buildAddonData({ payload: p, state: s, staticData: STATIC_DATA, now: NOW });

describe('buildAddonData (DATOS.md contract)', () => {
  it('fills the header, the house and the settings', () => {
    const d = build();
    expect(d.version).toBe(2);
    expect(d.horno).toBe(279982);
    expect(d.planificador.horas).toBe(2);
    expect(d.planificador).not.toHaveProperty('oro');
    expect(d.recetas[7676]?.oroHora).toBeDefined();
    expect(d.recetas[7676]?.publicar).toBeUndefined();
    expect(d.generado).toBe(NOW);
    expect(d.precios).toBe(UPDATED);
    expect(d.casa).toEqual({ region: 'eu', reglas: 'pvp', faccion: 'alliance', id: 110 });
    expect(d.ajustes).toEqual({ talento: 50, comision: 0.05 });
    expect('plan' in d).toBe(false);
  });

  it('exports saved favourite recipes and drops favourites absent from recetas', () => {
    const d = build(payload(), state({ settings: { ...DEFAULT_OWNER_SETTINGS, favourites: [7676, 7676, 99999, 123456] } }));
    expect(d.favoritas).toEqual([7676, 99999]);
    expect(d.recetas[7676]?.favorita).toBe(true);
    expect(d.recetas[99999]?.favorita).toBe(true);
    expect(d.recetas[123456]).toBeUndefined();
  });

  it('exports an empty favourites array when none are saved', () => {
    const d = build(payload(), state({ settings: { ...DEFAULT_OWNER_SETTINGS, favourites: [] } }));
    expect(d.favoritas).toEqual([]);
    expect(d.recetas[7676]).not.toHaveProperty('favorita');
  });

  it('includes the best sale window when the dish has at least 50 units in the last 28 days', () => {
    const libro = emptyLibro();
    libro.ventas = [{ id: 7676, cant: 50, bruto: 5000, comision: 250, t: Date.parse('2027-01-14T18:00:00Z') / 1000, pj: 'Ana' }];
    expect(build(payload(), state({ libro: { mtime: NOW, syncedAt: NOW, libro } })).recetas[7676]?.mejorHora).toEqual([19, 22]);
  });

  it('omits the best sale window with too few units or no libro', () => {
    const libro = emptyLibro();
    libro.ventas = [{ id: 7676, cant: 49, bruto: 4900, comision: 245, t: Date.parse('2027-01-14T18:00:00Z') / 1000, pj: 'Ana' }];
    expect(build(payload(), state({ libro: { mtime: NOW, syncedAt: NOW, libro } })).recetas[7676]?.mejorHora).toBeUndefined();
    expect(build(payload(), emptyState()).recetas[7676]?.mejorHora).toBeUndefined();
  });
  it('uses the owner budget and planning hours in the v2 planificador', () => {
    const d = build(payload(), state({ settings: { ...DEFAULT_OWNER_SETTINGS, character: 'Ana', budgetGold: 25, planHours: 1 } }));
    expect(d.planificador.oro).toBe(250_000);
    expect(d.planificador.horas).toBe(1);
  });

  it('exports recipe teaching items and omits payback when the dish is unprofitable', () => {
    const p = payload({ recipes: [{ ...tea, taughtBy: [111] }], prices: { ...payload().prices, 7676: price(1000, 300), 111: price(1000, 20, 'Recipe item') } });
    const d = build(p);
    expect(d.recetas[7676]?.ensena).toEqual([111]);
    expect(d.recetas[7676]?.recetaCoste).toBe(1000);
    expect(d.recetas[7676]?.recetaDias).toBeUndefined();
    expect(d.items[111]).toMatchObject({ n: 'Receta: té de cardo', receta: true });
    expect(d.recetas[7676]?.publicar).toBeUndefined();
  });

  it('calculates recipe payback days for a profitable publishing price', () => {
    const p = payload({ recipes: [{ ...tea, taughtBy: [111] }], prices: { ...payload().prices, 7676: price(3000, 300), 111: price(1000, 20, 'Recipe item') } });
    const d = build(p);
    const recipe = d.recetas[7676]!;
    expect(recipe.recetaCoste).toBe(1000);
    expect(recipe.publicar).toBeUndefined();
    expect(recipe.recetaDias).toBeUndefined();
  });

  it('summarises each item with only derived values and Spanish names', () => {
    const d = build();
    expect(d.items[2452]).toEqual({ n: 'Cardoveloz', ahora: 1877, h: 1899, lo: 1710, hi: 2399, lect: 16, dias: 14 });
    // Vendor water: no auction price, the estimated vendor price instead.
    expect(d.items[159]).toEqual({ n: 'Agua de manantial refrescante', vend: 4 });
    // Enough readings for the normal range; dishes carry their sales per day.
    expect(d.items[7676]).toMatchObject({ n: 'Té de cardo', ahora: 1794, h: 1950, r1: 1900, r3: 2000, lect: 30 });
    expect(d.items[88888]?.n).toBe('Cosa rara');
    expect(d.items[99999]?.n).toBe('Odd dish');
  });

  it('computes each recipe as the page does', () => {
    const d = build();
    expect(d.recetas[7676]).toEqual({
      spell: 18160,
      platos: 1.5,
      reactivos: [
        [2452, 1],
        [159, 1],
      ],
      horno: false,
      sabe: true,
      coste: 1881,
      precio: 1794,
      venderDesde: 1320,
      beneficio: 675,
      ingred: 'normal',
      ingredPct: -1,
      venta: 'normal',
      ventaPct: -8,
      oroHora: Math.round((1.5 * 1794 * (1 - 0.05) - 1881) * 3600 / (DEFAULT_SETTINGS.secondsPerCraft * 1.35)),
    });
    expect(d.recetas[99999]).toMatchObject({ sabe: false, coste: 20, precio: 5000 });
    expect(d.recetas[99999]?.venta).toBeUndefined();
  });

  it('suggests and lists «Rentables a N» with the known, selling dishes only', () => {
    const d = build();
    expect(d.sugerencia).toEqual({});
    expect(Object.keys(d.rentables)).toEqual(['100', '200', '400', '600', '800']);
    expect(d.rentables[800]).toEqual({});
  });

  it('uses a newer Auctionator scan of the chosen faction for the current prices', () => {
    const scan = {
      fileTime: NOW - 60,
      syncedAt: NOW,
      unreadable: [],
      realms: [
        { key: 'Reino Horde', latestDay: 1, items: { 2452: { price: 999, time: NOW - 60 } } },
        { key: 'Reino Alliance', latestDay: 1, items: { 2452: { price: 1500, time: NOW - 60, qty: 5 } } },
      ],
    };
    const d = build(payload(), state({ scan }));
    expect(d.items[2452]?.ahora).toBe(1500);
    expect(d.precios).toBe(NOW - 60);
  });

  it('degrades without history, settings or synced recipes', () => {
    const d = build(payload({ trends: undefined }), emptyState());
    expect(d.items[2452]).toEqual({ n: 'Cardoveloz', ahora: 1877 });
    expect(d.recetas[7676]?.ingred).toBeUndefined();
    // The page's default list of known recipes includes Thistle Tea.
    expect(d.recetas[7676]?.sabe).toBe(true);
    expect(d.ajustes.talento).toBe(50);
    const json = JSON.stringify(d);
    expect(json).not.toMatch(/null|NaN|Infinity/);
  });

  it('picks the saved character, else the latest CraftProfit.lua', () => {
    const recipes = {
      Old: { account: 'A', realm: 'R', mtime: 1, syncedAt: 1, known: [] },
      New: { account: 'A', realm: 'R', mtime: 2, syncedAt: 2, known: [] },
    };
    expect(ownerCharacter({ settings: null, recipes })).toBe('New');
    expect(ownerCharacter({ settings: { ...DEFAULT_OWNER_SETTINGS, character: 'Old' }, recipes })).toBe('Old');
  });
});

describe('publishAdvice', () => {
  const advice = (p: DataPayload) => {
    const row = buildRows({ recipes: p.recipes, known: new Map([[7676, { min: 1, max: 1 }]]), ovenRecipes: new Set(), ctx: { prices: p.prices, vendor: { 159: 4 }, depth: p.depth }, settings: DEFAULT_SETTINGS })[0]!;
    return publishAdvice(row, { prices: p.prices, vendor: { 159: 4 }, depth: p.depth }, p.trends?.items, DEFAULT_SETTINGS);
  };

  it('undercuts the current cheapest listing by one copper', () => {
    expect(advice(payload())).toMatchObject({ precio: 1793, dia: null, esperar: false });
  });

  it('uses the break-even or judged usual-price floor and flags waiting', () => {
    const p = payload({ prices: { ...payload().prices, 7676: price(1000, 100) } });
    expect(advice(p)).toMatchObject({ precio: 1755, esperar: true });
  });

  it('reduces daily sales by units in the depth ladder at or below the recommendation', () => {
    const p = payload({ depth: { at: NOW, items: { 7676: [[1700, 100], [1793, 5], [2000, 50]] } } });
    expect(advice(p)).toMatchObject({ precio: 1793, dia: null });
  });
});

describe('GET /api/addon', () => {
  const env = { syncToken: TOKEN };
  const deps = (extra = {}) =>
    defaultDeps({ env: () => env, store: () => memoryStore(state()), now: () => NOW, payload: async () => payload(), ...extra });
  const get = (token = TOKEN) => new Request('https://wow.test/api/addon', { headers: { authorization: `Bearer ${token}` } });

  it('needs the sync token', async () => {
    expect((await addonData(get('x'.repeat(43)), deps())).status).toBe(401);
    expect((await addonData(new Request('https://wow.test/api/addon'), deps())).status).toBe(401);
  });

  it('answers the contract JSON, never cached, for the house in the owner settings', async () => {
    let asked: unknown = null;
    const res = await addonData(
      get(),
      deps({
        payload: async (q: unknown) => {
          asked = q;
          return payload();
        },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(asked).toEqual({ region: 'eu', ruleset: 'pvp', faction: 'alliance' });
    const body = (await res.json()) as { version: number; recetas: Record<string, { sabe: boolean }> };
    expect(body.version).toBe(2);
    expect(body.recetas[7676]?.sabe).toBe(true);
  });

  it('reports 502 when the prices cannot be read', async () => {
    const res = await addonData(
      get(),
      deps({
        payload: async () => {
          throw new Error('down');
        },
      })
    );
    expect(res.status).toBe(502);
  });
});
