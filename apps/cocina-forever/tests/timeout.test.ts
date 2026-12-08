import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMemoryCache } from '../server/cache.js';
import { accessToken, clearToken, fetchHouseAuctions } from '../server/blizzard.js';
import { RequestTimeout, TIMEOUTS, withTimeout } from '../server/timeout.js';
import { getHouseSnapshot, getHouses, USER_AGENT } from '../server/umbral.js';
import type { HouseSet } from '../src/core/types.js';

const saved = { ...TIMEOUTS };
beforeEach(() => {
  clearMemoryCache();
  clearToken();
  for (const k of Object.keys(TIMEOUTS) as (keyof typeof TIMEOUTS)[]) TIMEOUTS[k] = 30;
});
afterEach(() => Object.assign(TIMEOUTS, saved));

/** A request that never answers but rejects when its signal aborts, like fetch. */
const hanging = vi.fn(
  (_url: string, init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))
);
/** A request that ignores the signal entirely. */
const deaf = () => new Promise<Response>(() => {});
const asFetch = (f: unknown) => f as typeof fetch;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const set: HouseSet = { set: 'A', ruleset: 'pvp', label: 'PvP', empty: false, houses: { alliance: 110, horde: 113, neutral: 116 }, updated: 2000 };

describe('withTimeout', () => {
  it('returns the result when in time', async () => {
    await expect(withTimeout('x', 1000, async () => 7)).resolves.toBe(7);
  });

  it('aborts the signal and rejects at the deadline, even if the work ignores the signal', async () => {
    let signal: AbortSignal | undefined;
    const p = withTimeout('Umbral /houses', 20, (s) => {
      signal = s;
      return deaf();
    });
    await expect(p).rejects.toThrow(new RequestTimeout('Umbral /houses', 20));
    expect(signal?.aborted).toBe(true);
  });
});

describe('Umbral requests time out', () => {
  it('/houses: rejects with a timeout (no cache) and still sends the same User-Agent', async () => {
    hanging.mockClear();
    await expect(getHouses('eu', asFetch(hanging), true)).rejects.toThrow('Umbral /houses -> timeout after 30 ms');
    expect(hanging).toHaveBeenCalledTimes(1);
    const init = hanging.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)['User-Agent']).toBe(USER_AGENT);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('/houses: falls back to the cached copy when the refresh hangs', async () => {
    const ok = vi.fn(async () => json({ default_set: 'A', sets: [set] }));
    await getHouses('eu', asFetch(ok));
    const houses = await getHouses('eu', asFetch(deaf), true);
    expect(houses.sets[0]?.houses.alliance).toBe(110);
  });

  it('/items: a hung download fails fast without a cache, and keeps the cached snapshot with one', async () => {
    await expect(getHouseSnapshot('eu', set, 'alliance', [], asFetch(hanging))).rejects.toBeInstanceOf(RequestTimeout);
    const items = vi.fn(async () => json({ ts: 1000, house: 110, fields: ['id', 'bkey'], rows: [] }));
    await getHouseSnapshot('eu', { ...set, updated: 1000 }, 'alliance', [], asFetch(items));
    const { snapshot, downloaded } = await getHouseSnapshot('eu', set, 'alliance', [], asFetch(deaf));
    expect(downloaded).toBe(false);
    expect(snapshot.updated).toBe(1000);
  });
});

describe('Blizzard requests time out', () => {
  const env = { clientId: 'id', clientSecret: 'secret' };

  it('token', async () => {
    await expect(accessToken(env, asFetch(hanging))).rejects.toThrow('Blizzard token -> timeout after 30 ms');
  });

  it('auctions', async () => {
    const f = vi.fn(async (url: string, init?: RequestInit) =>
      url.includes('oauth') ? json({ access_token: 't', expires_in: 3600 }) : hanging(url, init)
    );
    await expect(
      fetchHouseAuctions(env, 1, 110, new Set([1]), { auctions: null, commodities: null }, asFetch(f))
    ).rejects.toThrow('Blizzard auctions -> timeout after 30 ms');
  });
});
