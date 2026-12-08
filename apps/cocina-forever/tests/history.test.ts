import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  appendReadings,
  dayOf,
  emptyDay,
  historyPath,
  recordHistory,
  recordReadings,
  scanReadings,
  umbralReading,
  type DayStore,
  type HistoryDay,
  type Reading,
  type UmbralReading,
} from '../server/history.js';
import { defaultDeps, syncUpload } from '../server/routes.js';
import { memoryDoc, memoryStore, StoreConflict, type DocStore } from '../server/store.js';
import type { HouseSnapshot } from '../server/umbral.js';
import { hashPassword } from '../server/auth.js';

const T = Date.UTC(2026, 11, 8, 10) / 1000;

function snap(house: number, updated: number): HouseSnapshot {
  return {
    set: 'B',
    label: 'PvP',
    faction: 'alliance',
    house,
    updated,
    scanned: updated,
    fetchedAt: updated,
    itemUrl: '',
    prices: { '2680': { name: 'Spiced Wolf Meat', icon: 'x', minp: 120, mkt: 130, qty: 40, spd: 12.5, avg: 125 } },
  };
}

function umbral(house: number, updated: number): UmbralReading {
  return umbralReading('eu', snap(house, updated), updated + 60);
}

/** Per-day memory documents, shared like the blob paths. */
function memoryDays() {
  const docs = new Map<string, DocStore<HistoryDay> & { writes: number }>();
  const store: DayStore = (day) => {
    if (!docs.has(day)) docs.set(day, memoryDoc(() => emptyDay(day)));
    return docs.get(day)!;
  };
  return { store, docs };
}

describe('history format', () => {
  it('one file per UTC day', () => {
    expect(dayOf(Date.UTC(2026, 11, 8, 23, 59, 59) / 1000)).toBe('2026-12-08');
    expect(dayOf(Date.UTC(2026, 11, 9) / 1000)).toBe('2026-12-09');
    expect(historyPath('2026-12-08')).toBe('history/2026-12-08.json');
  });

  it('an Umbral reading keeps min buyout, quantity, sold per day, average sale, house and updated', () => {
    expect(umbral(513, T)).toEqual({
      source: 'umbral',
      region: 'eu',
      set: 'B',
      faction: 'alliance',
      house: 513,
      updated: T,
      at: T + 60,
      items: { '2680': [120, 40, 12.5, 125] },
    });
  });

  it('scan readings are one per realm with items, marked source "scan"', () => {
    const readings = scanReadings(
      [
        { key: 'Soulseeker Alliance', latestDay: 1, items: { '2680': { price: 99, time: T, qty: 3 }, '2672': { price: 5, time: T } } },
        { key: 'Empty', latestDay: null, items: {} },
      ],
      T,
      T + 5
    );
    expect(readings).toEqual([
      { source: 'scan', realm: 'Soulseeker Alliance', updated: T, at: T + 5, items: { '2680': [99, 3], '2672': [5, null] } },
    ]);
  });
});

describe('appendReadings', () => {
  it('skips the same house + updated and the same realm + scan time, keeps the rest in time order', () => {
    const doc = emptyDay('2026-12-08');
    const scan: Reading = { source: 'scan', realm: 'R', updated: T, at: T, items: {} };
    expect(appendReadings(doc, [umbral(1, T + 3600), umbral(2, T + 3600), scan])).toBe(3);
    expect(appendReadings(doc, [umbral(1, T + 3600), { ...scan, at: T + 99 }, umbral(1, T + 7200), umbral(1, T + 7200)])).toBe(1);
    expect(doc.readings.map((r) => `${r.source}:${r.updated}`)).toEqual([
      `scan:${T}`,
      `umbral:${T + 3600}`,
      `umbral:${T + 3600}`,
      `umbral:${T + 7200}`,
    ]);
  });
});

describe('recordReadings', () => {
  it('appends to the file of each reading day and skips duplicates on a second run', async () => {
    const { store, docs } = memoryDays();
    const late = Date.UTC(2026, 11, 8, 23, 30) / 1000;
    const next = Date.UTC(2026, 11, 9, 0, 30) / 1000;
    expect(await recordReadings([umbral(1, late), umbral(1, next)], store)).toBe(2);
    expect(await recordReadings([umbral(1, late), umbral(1, next)], store)).toBe(0);
    expect((await docs.get('2026-12-08')!.read()).state.readings).toHaveLength(1);
    expect((await docs.get('2026-12-09')!.read()).state.readings).toHaveLength(1);
  });

  it('concurrent writers never lose a reading (compare-and-swap with retries)', async () => {
    const { store, docs } = memoryDays();
    const added = await Promise.all([1, 2, 3, 4].map((h) => recordReadings([umbral(h, T)], store, 0)));
    expect(added).toEqual([1, 1, 1, 1]);
    const readings = (await docs.get(dayOf(T))!.read()).state.readings as UmbralReading[];
    expect(readings.map((r) => r.house).sort()).toEqual([1, 2, 3, 4]);
  });

  it('recordHistory logs and returns null instead of throwing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken: DayStore = () => ({
      read: async () => ({ state: emptyDay('x'), etag: null }),
      write: async () => {
        throw new StoreConflict('always');
      },
    });
    await expect(recordHistory([umbral(1, T)], broken, 0)).resolves.toBeNull();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('POST /api/sync appends the scan to the history', () => {
  const TOKEN = 'k'.repeat(43);
  const NOW = 1_800_000_000;
  const env = {
    user: 'owner',
    passwordHash: hashPassword('una-clave-larga', Buffer.alloc(16, 1), { N: 2 ** 14, r: 8, p: 1 }),
    sessionSecret: 'z'.repeat(40),
    syncToken: TOKEN,
  };
  const scanFile = (mtime: number) => ({
    kind: 'auctionator',
    account: 'ACC',
    mtime,
    data: readFileSync(new URL('./fixtures/Auctionator.lua', import.meta.url)).toString('base64'),
  });
  const upload = (mtime: number) =>
    new Request('https://wow.test/api/sync', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/gzip' },
      body: gzipSync(JSON.stringify({ v: 1, host: 'mac', day0: Date.UTC(2020, 0, 1) / 1000, files: [scanFile(mtime)] })),
    });

  it('a newer scan is recorded once; an older one is not; a history failure does not break sync', async () => {
    const { store, docs } = memoryDays();
    const state = memoryStore();
    const d = defaultDeps({ env: () => env, store: () => state, now: () => NOW, history: (r) => recordHistory(r, store, 0) });
    expect((await syncUpload(upload(NOW - 10), d)).status).toBe(200);
    expect((await syncUpload(upload(NOW - 10), d)).status).toBe(200);
    expect((await syncUpload(upload(NOW - 1000), d)).status).toBe(200);
    const readings = [...docs.values()].length ? (await [...docs.values()][0]!.read()).state.readings : [];
    expect(readings.length).toBeGreaterThan(0);
    expect(readings.every((r) => r.source === 'scan' && r.updated === NOW - 10)).toBe(true);
    expect(new Set(readings.map((r) => (r.source === 'scan' ? r.realm : ''))).size).toBe(readings.length);

    const failing = defaultDeps({
      env: () => env,
      store: () => memoryStore(),
      now: () => NOW,
      history: async () => {
        throw new Error('blob down');
      },
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await syncUpload(upload(NOW - 10), failing);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
    error.mockRestore();
  });
});
