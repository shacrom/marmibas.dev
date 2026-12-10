import { describe, expect, it, vi } from 'vitest';
import {
  addInterval,
  diffListings,
  diffVerdict,
  emptySalesDay,
  emptyStats,
  estimateHouse,
  floorPrices,
  MAX_GAP_SECONDS,
  ownSoldPerDay,
  publicEstimate,
  type Listing,
  type SalesDay,
} from '../src/core/sales.js';
import { auctionsUrl, clearToken, fetchHouseAuctions, parseAuctions } from '../server/blizzard.js';
import {
  emptyHouseState,
  emptySummary,
  ownSalesFor,
  recordSales,
  salesDeps,
  type HouseState,
  type SalesStores,
  type SalesSummary,
} from '../server/sales.js';
import { memoryDoc, type DocStore } from '../server/store.js';

const L = (id: number, item: number, qty: number, unit: number, left: Listing['left'] = 'LONG'): Listing => ({ id, item, qty, unit, left });

describe('diffListings', () => {
  it('counts a vanished MEDIUM, LONG or VERY_LONG auction as sold, a vanished SHORT one as expired', () => {
    const prev = [L(1, 100, 5, 10, 'MEDIUM'), L(2, 100, 3, 11, 'LONG'), L(3, 100, 2, 12, 'VERY_LONG'), L(4, 100, 7, 10, 'SHORT')];
    const stats = emptyStats();
    const out = diffListings(prev, [], stats);
    expect(out.get(100)).toEqual([10, 5 * 10 + 3 * 11 + 2 * 12, 3, 7]);
    expect(stats).toMatchObject({ soldVanished: 10, vanishedMedium: 5, vanishedLong: 3, vanishedVeryLong: 2, short: 7, dear: 0 });
  });

  it('counts a vanished listing above 1.25 × the floor price as cancelled, not sold', () => {
    // Floor = price reached by the cheapest 10 % of units: 100 units at 10 → floor 10, cap 12.5.
    const prev = [L(1, 7, 100, 10), L(2, 7, 1, 12), L(3, 7, 4, 13), L(4, 7, 20, 50)];
    const stats = emptyStats();
    const out = diffListings(prev, [L(1, 7, 100, 10), L(9, 7, 4, 11)], stats);
    expect(out.get(7)).toEqual([1, 12, 1, 24]);
    expect(stats).toEqual({ soldVanished: 1, vanishedMedium: 0, vanishedLong: 1, vanishedVeryLong: 0, soldShrunk: 0, short: 0, dear: 24, appeared: 4, prevUnits: 125, persisted: 1, relisted: 0 });
    expect(floorPrices(prev).get(7)).toBe(10);
  });

  it('counts the shrink of a stack as sold at its unit price', () => {
    const out = diffListings([L(1, 200, 20, 15)], [L(1, 200, 12, 15)]);
    expect(out.get(200)).toEqual([8, 120, 1, 0]);
  });

  it('lets a cheaper unchanged listing block a dearer vanished listing in cheaper-first', () => {
    const cheaper = new Map<number, number>();
    const cheaperStrict = new Map<number, number>();
    const shrinkOnly = new Map<number, number>();
    const prev = [L(1, 7, 100, 10), L(2, 7, 1, 12)];
    const next = [L(1, 7, 100, 10)];
    const out = diffListings(prev, next, emptyStats(), undefined, { cheaperFirst: cheaper, cheaperFirstStrict: cheaperStrict, shrinkOnly });
    expect(out.get(7)?.[0]).toBe(1); // base stays unchanged
    expect(cheaper.get(7) ?? 0).toBe(0);
    expect(cheaperStrict.get(7) ?? 0).toBe(0);
    expect(shrinkOnly.get(7) ?? 0).toBe(0);
  });

  it('C + estricta also treats a new same-size listing as a relist', () => {
    const cheaper = new Map<number, number>();
    const cheaperStrict = new Map<number, number>();
    diffListings([L(1, 8, 20, 50)], [L(10, 8, 20, 45)], emptyStats(), undefined, {
      cheaperFirst: cheaper,
      cheaperFirstStrict: cheaperStrict,
    });
    expect(cheaper.get(8)).toBe(20);
    expect(cheaperStrict.get(8) ?? 0).toBe(0);
  });

  it('counts shrinking stacks in all three variants while shrink-only ignores vanished listings', () => {
    const cheaper = new Map<number, number>();
    const cheaperStrict = new Map<number, number>();
    const shrinkOnly = new Map<number, number>();
    diffListings([L(1, 200, 20, 15), L(2, 200, 1, 15)], [L(1, 200, 12, 15)], emptyStats(), undefined, {
      cheaperFirst: cheaper,
      cheaperFirstStrict: cheaperStrict,
      shrinkOnly,
    });
    expect(cheaper.get(200)).toBe(9);
    expect(cheaperStrict.get(200)).toBe(9);
    expect(shrinkOnly.get(200)).toBe(8);
  });

  it('treats a vanished listing with an identical new twin as relisted, once per twin', () => {
    const stats = emptyStats();
    const out = diffListings([L(1, 8, 20, 50), L(2, 8, 20, 50)], [L(10, 8, 20, 50)], stats);
    expect(out.get(8)).toEqual([20, 1000, 1, 0]);
    expect(stats).toMatchObject({ relisted: 20, soldVanished: 20, appeared: 20, persisted: 0, prevUnits: 40 });
  });

  it('ignores new auctions and unchanged ones', () => {
    const out = diffListings([L(1, 300, 4, 10)], [L(1, 300, 4, 10, 'MEDIUM'), L(2, 300, 50, 9), L(3, 301, 1, 1)]);
    expect(out.size).toBe(0);
  });

  it('keeps items apart', () => {
    const out = diffListings([L(1, 1, 2, 5), L(2, 2, 3, 7)], [L(2, 2, 1, 7)]);
    expect(out.get(1)).toEqual([2, 10, 1, 0]);
    expect(out.get(2)).toEqual([2, 14, 1, 0]);
  });
});

describe('diffVerdict', () => {
  it('ignores a repeated snapshot, baselines the first and refuses long gaps', () => {
    expect(diffVerdict(0, 1000)).toBe('first');
    expect(diffVerdict(1000, 1000)).toBe('same');
    expect(diffVerdict(1000, 900)).toBe('same');
    expect(diffVerdict(1000, 1000 + 3600)).toBe('ok');
    expect(diffVerdict(1000, 1000 + MAX_GAP_SECONDS + 1)).toBe('gap');
  });
});

describe('daily buckets and estimates', () => {
  const t0 = Date.parse('2026-12-01T10:17:00Z') / 1000;

  it('adds an interval once per snapshot, in the UTC hour of the newer snapshot', () => {
    const doc = emptySalesDay('2026-12-01');
    expect(addInterval(doc, 110, t0, 3600, new Map([[5, [4, 40, 2, 1]]]))).toBe(true);
    expect(addInterval(doc, 110, t0, 3600, new Map([[5, [4, 40, 2, 1]]]))).toBe(false);
    expect(doc.houses[110]?.secs['10']).toBe(3600);
    expect(doc.houses[110]?.items['5']?.['10']).toEqual([4, 40, 2, 1]);
  });

  it('stores each variant with its own item units and covered seconds', () => {
    const doc = emptySalesDay('2026-12-01');
    const t = Date.parse('2026-12-01T10:17:00Z') / 1000;
    addInterval(doc, 110, t, 1800, new Map(), undefined, {
      cheaperFirst: new Map([[5, 3]]),
      cheaperFirstStrict: new Map([[5, 2]]),
      shrinkOnly: new Map([[5, 1]]),
    });
    expect(doc.houses[110]?.variants).toEqual({
      cheaperFirst: { secs: { 10: 1800 }, items: { 5: { 10: 3 } } },
      cheaperFirstStrict: { secs: { 10: 1800 }, items: { 5: { 10: 2 } } },
      shrinkOnly: { secs: { 10: 1800 }, items: { 5: { 10: 1 } } },
    });
  });

  it('turns covered hours into per-day rates and profiles', () => {
    const doc = emptySalesDay('2026-12-01');
    // 24 hourly intervals, 2 units per hour of item 5 at 10 copper.
    for (let h = 0; h < 24; h++) {
      const snap = Date.parse('2026-12-01T00:17:00Z') / 1000 + h * 3600;
      addInterval(doc, 110, snap, 3600, new Map([[5, [2, 20, 1, 0]]]));
    }
    const now = Date.parse('2026-12-01T23:59:00Z') / 1000;
    const e = estimateHouse([doc], 110, now);
    expect(e.hours7).toBe(24);
    expect(e.items['5']?.d7).toBeCloseTo(48);
    expect(e.items['5']?.d1).toBeCloseTo(48);
    expect(e.items['5']?.gold7).toBeCloseTo(480);
    expect(e.items['5']?.byHour[3]).toBeCloseTo(2);
    expect(e.items['5']?.byDow[2]).toBeCloseTo(48); // 2026-12-01 is a Tuesday
    expect(estimateHouse([doc], 116, now).items).toEqual({});
  });

  it('uses our estimate after 24 h of coverage and leaves a missing item unknown', () => {
    const base = { house: 110, at: 0, items: { '5': [48, 50] as [number, number] } };
    expect(ownSoldPerDay({ ...base, hours: 23 }, 5)).toBeNull();
    expect(ownSoldPerDay({ ...base, hours: 24 }, 5)).toBe(48);
    expect(ownSoldPerDay({ ...base, hours: 24 }, 6)).toBeNull();
    expect(ownSoldPerDay(null, 5)).toBeNull();
    expect(publicEstimate({ house: 110, hours7: 30.6, hours1: 24, items: {} }, 9).hours).toBe(30);
  });
});

describe('Blizzard parsing', () => {
  it('keeps relevant items with commodities unit_price or per-item buyout', () => {
    const raw = {
      auctions: [
        { id: 1, item: { id: 5 }, quantity: 20, unit_price: 150, time_left: 'LONG' },
        { id: 2, item: { id: 5 }, quantity: 1, buyout: 900, bid: 800, time_left: 'SHORT' },
        { id: 3, item: { id: 99 }, quantity: 1, buyout: 1, time_left: 'LONG' },
        { id: 4, item: { id: 5 }, quantity: 1, time_left: 'WHATEVER' },
      ],
    };
    expect(parseAuctions(raw, new Set([5]))).toEqual([L(1, 5, 20, 150, 'LONG'), L(2, 5, 1, 900, 'SHORT')]);
  });

  it('sends If-Modified-Since and returns null when both parts are unchanged', async () => {
    clearToken();
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('oauth')) return Response.json({ access_token: 'tok', expires_in: 86400 });
      calls.push({ url: u, headers: init?.headers as Record<string, string> });
      return new Response(null, { status: 304 });
    }) as unknown as typeof fetch;
    const since = { auctions: 'Tue, 01 Dec 2026 10:17:00 GMT', commodities: 'Tue, 01 Dec 2026 10:17:00 GMT' };
    expect(await fetchHouseAuctions({ clientId: 'a', clientSecret: 'b' }, 1, 110, new Set([5]), since, fetcher)).toBeNull();
    expect(calls.map((c) => c.url).sort()).toEqual([auctionsUrl(1, 110, 'auctions'), auctionsUrl(1, 110, 'commodities')].sort());
    expect(calls[0]?.url).toContain('namespace=dynamic-forever-eu');
    expect(calls.every((c) => c.headers['If-Modified-Since'] === since.auctions && c.headers.Authorization === 'Bearer tok')).toBe(true);
  });
});

// ---------------------------------------------------------------- server flow

function memoryStores() {
  const states = new Map<number, DocStore<HouseState>>();
  const days = new Map<string, DocStore<SalesDay>>();
  const summary = memoryDoc(emptySummary);
  const stores: SalesStores = {
    state: (h) => states.get(h) ?? (states.set(h, memoryDoc(() => emptyHouseState(h))), states.get(h)!),
    day: (d) => days.get(d) ?? (days.set(d, memoryDoc(() => emptySalesDay(d))), days.get(d)!),
    summary: () => summary,
  };
  return { stores, days, summary };
}

describe('recordSales', () => {
  const env = { clientId: 'id', clientSecret: 'secret' };
  const ids = new Set([5]);
  const t0 = Date.parse('2026-12-01T10:17:00Z') / 1000;

  it('is a silent no-op without credentials', async () => {
    const fetchHouse = vi.fn();
    const out = await recordSales([{ house: 110, ruleset: 1 }], ids, salesDeps({ env: null, fetchHouse }));
    expect(out).toEqual({ skipped: 'no credentials' });
    expect(fetchHouse).not.toHaveBeenCalled();
    expect(await ownSalesFor(110, { env: null, stores: memoryStores().stores, now: () => t0, cache: false })).toBeNull();
  });

  it('baselines, then counts, skips a repeated snapshot and downloads at most hourly', async () => {
    const { stores, days } = memoryStores();
    let now = t0 + 600;
    let snap = { snapshot: t0, listings: [L(1, 5, 20, 100), L(2, 5, 1, 500, 'SHORT')] };
    const fetchHouse = vi.fn(async () => ({
      snapshot: snap.snapshot,
      modified: { auctions: 'x', commodities: 'y' },
      listings: snap.listings,
      total: 10,
      bytes: 1234,
    }));
    const deps = salesDeps({ env, stores, now: () => now, fetchHouse, cache: false });
    const target = [{ house: 110, ruleset: 1 }];

    const first = await recordSales(target, ids, deps);
    expect(first).toMatchObject({ houses: [{ house: 110, status: 'baseline', kept: 2, total: 10, bytes: 1234 }], summary: null });

    // Within the hour: no request at all.
    now += 1800;
    expect(await recordSales(target, ids, deps)).toMatchObject({ houses: [{ status: 'recent' }] });
    expect(fetchHouse).toHaveBeenCalledTimes(1);

    // An hour later, same snapshot again: ignored.
    now = t0 + 600 + 3600;
    expect(await recordSales(target, ids, deps)).toMatchObject({ houses: [{ status: 'same' }] });

    // Next snapshot: the stack shrank by 6, the SHORT one expired.
    snap = { snapshot: t0 + 3600, listings: [L(1, 5, 14, 100)] };
    const counted = await recordSales(target, ids, deps);
    expect(counted).toMatchObject({ houses: [{ status: 'counted', seconds: 3600, stats: { soldShrunk: 6, short: 1 } }], summary: { at: now } });
    const day = (await days.get('2026-12-01')!.read()).state;
    expect(day.houses[110]?.items['5']?.['11']).toEqual([6, 600, 1, 1]);
    expect(day.houses[110]?.secs['11']).toBe(3600);

    // One covered hour is not enough for the page.
    const own = await ownSalesFor(110, { env, stores, now: () => now, cache: false });
    expect(own).toMatchObject({ house: 110, hours: 1, items: { '5': [144, 144] } });
    expect(ownSoldPerDay(own, 5)).toBeNull();
  });

  it('logs and reports a house failure without throwing', async () => {
    const { stores } = memoryStores();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchHouse = vi.fn(async () => {
      throw new Error('Blizzard auctions -> HTTP 503');
    });
    const out = await recordSales([{ house: 110, ruleset: 1 }], ids, salesDeps({ env, stores, now: () => t0, fetchHouse, cache: false }));
    expect(out).toMatchObject({ houses: [{ house: 110, status: 'error', error: 'Blizzard auctions -> HTTP 503' }] });
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret');
    spy.mockRestore();
  });

  it('hides a stale summary', async () => {
    const { stores, summary } = memoryStores();
    const s: SalesSummary = { version: 1, at: t0, houses: { '110': { house: 110, hours7: 48, hours1: 24, items: {} } } };
    await summary.write(s, null);
    expect(await ownSalesFor(110, { env, stores, now: () => t0 + 3600, cache: false })).toMatchObject({ hours: 48 });
    expect(await ownSalesFor(110, { env, stores, now: () => t0 + 7 * 3600, cache: false })).toBeNull();
  });
});
