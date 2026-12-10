import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  parseSoldPerDay,
  publicForeverEconomy,
  refreshForeverEconomy,
  type ForeverEconomyDoc,
} from '../server/forevereconomy.js';
import { memoryDoc } from '../server/store.js';

const fixture = readFileSync(new URL('./fixtures/forever-economy-7676.html', import.meta.url), 'utf8');
const recipes = Array.from({ length: 10 }, (_, n) => ({
  recipe: n + 1, spell: n + 1, name: '', product: 1000 + n, qty: 1, reagents: [], taughtBy: [], skill: null,
}));
const staticData = { sources: {} } as never;
const stores = () => ({
  alliance: memoryDoc<ForeverEconomyDoc>(() => ({ items: {} })),
  horde: memoryDoc<ForeverEconomyDoc>(() => ({ items: {} })),
});

describe('Forever Economy sales/day', () => {
  it('parses the item summary and weekly sanity value from the supplied page', () => {
    expect(parseSoldPerDay(fixture)).toEqual({ perDay: 7044, week: 49402 });
    expect(parseSoldPerDay('<div id="sales-summary"><span>no sales yet</span></div>')).toBeNull();
    expect(parseSoldPerDay('<div id="sales-summary"><span>~1 234 a day</span></div>')).toEqual({ perDay: 1234, week: null });
  });

  it('limits each run to eight sequential page reads and skips fresh records', async () => {
    const docs = stores();
    const fetchItem = vi.fn(async () => ({ perDay: 20, week: 140 }));
    const pause = vi.fn(async () => {});
    const result = await refreshForeverEconomy({ recipes, staticData, stores: docs, now: () => 1_000_000, fetchItem, pause });
    expect(result).toEqual({ tried: 8, updated: 8, failed: 0 });
    expect(fetchItem).toHaveBeenCalledTimes(8);
    expect(pause).toHaveBeenCalledTimes(7);
    expect((await docs.alliance.read()).state.items['1000']?.perDay).toBe(20);
    const next = await refreshForeverEconomy({ recipes, staticData, stores: docs, now: () => 1_000_001, fetchItem, pause });
    expect(next.tried).toBe(2);
    expect(fetchItem).toHaveBeenCalledTimes(10);
    expect(pause).toHaveBeenCalledTimes(8);
  });

  it('honors the six hour failure backoff while retaining any old value', async () => {
    const docs = stores();
    const initial: ForeverEconomyDoc = { items: { '1000': { perDay: 12, week: 84, at: 1 } } };
    const limited = {
      alliance: memoryDoc<ForeverEconomyDoc>(() => ({ items: {} }), initial),
      horde: memoryDoc<ForeverEconomyDoc>(() => ({ items: {} })),
    };
    const fetchItem = vi.fn(async (_fetcher: typeof fetch, faction: 'alliance' | 'horde' | 'neutral', id: number) =>
      faction === 'alliance' && id === 1000 ? null : ({ perDay: 20, week: 140 }));
    await refreshForeverEconomy({ recipes: recipes.slice(0, 1), staticData, stores: limited, now: () => 100_000, fetchItem, pause: async () => {} });
    const afterFailure = (await limited.alliance.read()).state.items['1000'];
    expect(afterFailure).toMatchObject({ perDay: 12, week: 84, at: 1, failedAt: 100_000 });
    const calls = fetchItem.mock.calls.length;
    await refreshForeverEconomy({ recipes: recipes.slice(0, 1), staticData, stores: limited, now: () => 100_000 + 5 * 3600, fetchItem, pause: async () => {} });
    expect(fetchItem).toHaveBeenCalledTimes(calls);
    expect(docs.alliance.writes).toBe(0);
  });

  it('serves only values at most seven days old and retains the source and item read time', () => {
    expect(publicForeverEconomy({ items: {
      '1': { perDay: 10, week: 70, at: 1_000 },
      '2': { perDay: 20, week: 140, at: 1_000 - 7 * 86400 - 1 },
    } }, 1_000)).toEqual({ source: 'forever-economy', items: { '1': { perDay: 10, at: 1_000 } } });
  });
});
