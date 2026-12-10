import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMemoryCache } from '../server/cache.js';
import { findSet, getHouseSnapshot, getHouses, parseHouses, trimItems } from '../server/umbral.js';
import { withOurPrices } from '../server/deps.js';

const housesBody = (updated: number) => ({
  default_set: 'B',
  credit: 'Data by Umbral Market',
  home: 'https://umbralmarket.com/forever',
  sets: [
    { set: 'A', ruleset: 'pvp', label: 'PvP', empty: false, houses: { alliance: 110, horde: 113, neutral: 116 }, updated },
    { set: 'B', ruleset: 'normal', label: 'PvE', empty: false, houses: { alliance: 111, horde: 114, neutral: 117 }, updated },
    { set: 'C', ruleset: null, label: 'Reserved', empty: true, houses: { alliance: 112, horde: 115, neutral: 118 }, updated },
  ],
});

const itemsBody = (ts: number) => ({
  ts,
  house: 110,
  label: 'PvP',
  scanned: ts + 1000,
  item_url: 'https://umbralmarket.com/forever/item/{id}',
  fields: ['id', 'bkey', 'name', 'icon', 'minp', 'mkt', 'qty', 'sold_per_day', 'avg_sale'],
  rows: [
    [12184, '', 'Raptor Flesh', 'inv_misc_food_69', 397, 420, 3885, 556.063, 317],
    [12184, '123', 'Raptor Flesh', 'x', 1, 1, 1, 1, 1],
    [99999, '', 'Unrelated', 'x', 1, 1, 1, 1, 1],
  ],
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => clearMemoryCache());

describe('Umbral houses', () => {
  it('finds the set by ruleset, never by a fixed letter', () => {
    const h = parseHouses(housesBody(1), 'eu');
    expect(findSet(h, 'pvp')?.houses.alliance).toBe(110);
    const swapped = parseHouses({ ...housesBody(1), sets: housesBody(1).sets.map((s) => ({ ...s, set: s.set === 'A' ? 'B' : 'A' })) }, 'eu');
    expect(findSet(swapped, 'pvp')?.set).toBe('B');
    expect(findSet(h, 'rp')).toBeUndefined();
  });

  it('caches /houses for 15 minutes', async () => {
    const fetcher = vi.fn(async () => json(housesBody(1)));
    await getHouses('eu', fetcher as unknown as typeof fetch);
    await getHouses('eu', fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('house snapshot', () => {
  it('keeps only the plain variant of cooking items', () => {
    const prices = trimItems(itemsBody(1), new Set([12184]));
    expect(Object.keys(prices)).toEqual(['12184']);
    expect(prices['12184']).toEqual({ name: 'Raptor Flesh', icon: 'inv_misc_food_69', minp: 0, qty: 0 });
  });

  it('downloads /items only when "updated" changes', async () => {
    const fetcher = vi.fn(async (url: string) => json(itemsBody(url.includes('items') ? 1000 : 0)));
    const f = fetcher as unknown as typeof fetch;
    const recipes = [{ recipe: 1, spell: 1, name: '', product: 12184, qty: 1, reagents: [], taughtBy: [], skill: null }];
    const set = parseHouses(housesBody(1000), 'eu').sets[0]!;
    const first = await getHouseSnapshot('eu', set, 'alliance', recipes, f);
    const second = await getHouseSnapshot('eu', set, 'alliance', recipes, f);
    expect(first.downloaded).toBe(true);
    expect(second.downloaded).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const newer = { ...set, updated: 4600 };
    fetcher.mockImplementation(async () => json(itemsBody(4600)));
    const third = await getHouseSnapshot('eu', newer, 'alliance', recipes, f);
    expect(third.downloaded).toBe(true);
    expect(third.snapshot.updated).toBe(4600);
    expect(fetcher.mock.calls[0]?.[0]).toContain('/items?region=eu&set=A&faction=alliance');
  });
});

describe('public price payload', () => {
  it('takes min and quantity from Blizzard and omits Umbral sales/day', () => {
    const payload = {
      source: { name: '', home: '', credit: '', itemUrl: '' }, region: 'eu', sets: [], set: 'A', label: '', ruleset: 'pvp',
      faction: 'alliance' as const, house: 110, updated: 500, scanned: 510, fetchedAt: 520, recipes: [], extraNames: {},
      prices: { '12184': { name: 'Raptor Flesh', icon: 'x', minp: 0, qty: 0 } },
    };
    withOurPrices(payload, { at: 600, items: { '12184': { minp: 397, qty: 3885 } } });
    expect(payload.updated).toBe(600);
    expect(payload.prices['12184']).toEqual({ name: 'Raptor Flesh', icon: 'x', minp: 397, qty: 3885 });
    expect(payload.prices['12184']).not.toHaveProperty('spd');
    expect(Object.keys(payload.prices['12184']!)).not.toContain('avg');
    expect(Object.keys(payload.prices['12184']!)).not.toContain('mkt');
  });

  it('leaves items unpriced without Blizzard or scan auction data', () => {
    const payload = {
      source: { name: '', home: '', credit: '', itemUrl: '' }, region: 'eu', sets: [], set: 'A', label: '', ruleset: 'pvp',
      faction: 'alliance' as const, house: 110, updated: 500, scanned: 510, fetchedAt: 520, recipes: [], extraNames: {},
      prices: { '12184': { name: 'Raptor Flesh', icon: 'x', minp: 0, qty: 0 } },
    };
    withOurPrices(payload, null);
    expect(payload.updated).toBe(0);
    expect(payload.prices['12184']).toEqual({ name: 'Raptor Flesh', icon: 'x', minp: 0, qty: 0 });
  });
});
