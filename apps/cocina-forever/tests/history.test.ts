import { describe, expect, it, vi } from 'vitest';
import {
  appendReadings,
  dayOf,
  emptyDay,
  historyPath,
  recordHistory,
  recordReadings,
  blizzardReading,
  type DayStore,
  type HistoryDay,
  type Reading,
} from '../server/history.js';
import { memoryDoc, StoreConflict, type DocStore } from '../server/store.js';

const T = Date.UTC(2026, 11, 8, 10) / 1000;

function blizzard(house: number, updated: number) {
  return blizzardReading(house, [{ id: 1, item: 2680, qty: 40, unit: 120, left: 'LONG' }], updated, updated + 60);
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

  it('a Blizzard reading keeps our minimum and quantity by item', () => {
    expect(blizzard(513, T)).toEqual({
      source: 'blizzard',
      house: 513,
      updated: T,
      at: T + 60,
      items: { '2680': [120, 40, 120] },
    });
  });

  it('uses the unit-weighted average of the cheapest 15%, including part of the last stack', () => {
    const reading = blizzardReading(513, [
      { id: 1, item: 12, qty: 10, unit: 100, left: 'LONG' },
      { id: 2, item: 12, qty: 90, unit: 200, left: 'LONG' },
    ], T, T + 60);
    expect(reading.items['12']).toEqual([100, 100, 133]);
  });

});

describe('appendReadings', () => {
  it('skips the same house + updated and the same realm + scan time, keeps the rest in time order', () => {
    const doc = emptyDay('2026-12-08');
    const scan: Reading = { source: 'scan', realm: 'R', updated: T, at: T, items: {} };
    expect(appendReadings(doc, [blizzard(1, T + 3600), blizzard(2, T + 3600), scan])).toBe(3);
    expect(appendReadings(doc, [blizzard(1, T + 3600), { ...scan, at: T + 99 }, blizzard(1, T + 7200), blizzard(1, T + 7200)])).toBe(1);
    expect(doc.readings.map((r) => `${r.source}:${r.updated}`)).toEqual([
      `scan:${T}`,
      `blizzard:${T + 3600}`,
      `blizzard:${T + 3600}`,
      `blizzard:${T + 7200}`,
    ]);
  });
});

describe('recordReadings', () => {
  it('appends to the file of each reading day and skips duplicates on a second run', async () => {
    const { store, docs } = memoryDays();
    const late = Date.UTC(2026, 11, 8, 23, 30) / 1000;
    const next = Date.UTC(2026, 11, 9, 0, 30) / 1000;
    expect(await recordReadings([blizzard(1, late), blizzard(1, next)], store)).toBe(2);
    expect(await recordReadings([blizzard(1, late), blizzard(1, next)], store)).toBe(0);
    expect((await docs.get('2026-12-08')!.read()).state.readings).toHaveLength(1);
    expect((await docs.get('2026-12-09')!.read()).state.readings).toHaveLength(1);
  });

  it('concurrent writers never lose a reading (compare-and-swap with retries)', async () => {
    const { store, docs } = memoryDays();
    const added = await Promise.all([1, 2, 3, 4].map((h) => recordReadings([blizzard(h, T)], store, 0)));
    expect(added).toEqual([1, 1, 1, 1]);
    const readings = (await docs.get(dayOf(T))!.read()).state.readings as Extract<Reading, { source: 'blizzard' }>[];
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
    await expect(recordHistory([blizzard(1, T)], broken, 0)).resolves.toBeNull();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
