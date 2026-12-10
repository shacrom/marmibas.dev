import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ahPrice } from '../src/core/calc.js';
import {
  AuctionatorError,
  binaryString,
  decodeCbor,
  mergeScanPrices,
  parseAuctionator,
  pickRealm,
  type ScanItem,
} from '../src/core/scan.js';
import type { ItemPrice } from '../src/core/types.js';

const fixture = readFileSync(new URL('./fixtures/Auctionator.lua', import.meta.url), 'utf8');
/** Auctionator's SCAN_DAY_0 (2020-01-01 00:00) taken in UTC so tests do not depend on the machine's time zone. */
const DAY0 = Date.UTC(2020, 0, 1) / 1000;
/** 2026-12-08 20:33 UTC, Auctionator day 2533. */
const FILE_TIME = 1796762000;

describe('parseAuctionator', () => {
  const scan = parseAuctionator(fixture, { fileTime: FILE_TIME, day0: DAY0 });

  it('reads the db version and every readable realm/faction table', () => {
    expect(scan.dbVersion).toBe(8);
    expect(scan.realms.map((r) => r.key)).toEqual(['Soulseeker Alliance', 'Thunderstrike Alliance']);
    expect(scan.unreadable).toEqual(['Soulseeker Horde']);
    expect(scan.fileTime).toBe(FILE_TIME);
  });

  it('keeps plain item ids with m (copper) and skips gear, pet and bookkeeping keys', () => {
    const realm = scan.realms[0]!;
    expect(Object.keys(realm.items).sort()).toEqual(['2672', '2680', '769']);
    expect(realm.items['2680']!.price).toBe(150);
    expect(realm.latestDay).toBe(2533);
  });

  it('dates each price: s when present, the file time for today, the end of an older day otherwise', () => {
    const items = scan.realms[0]!.items;
    expect(items['2680']!.time).toBe(1796760000);
    expect(items['769']!.time).toBe(FILE_TIME);
    expect(items['2672']!.time).toBe(DAY0 + 2511 * 86400 - 1);
  });

  it('takes the quantity seen on the latest day from a', () => {
    const items = scan.realms[0]!.items;
    expect(items['2680']!.qty).toBe(35);
    expect(items['769']!.qty).toBe(120);
    expect(items['2672']!.qty).toBe(12);
  });

  it('keeps only the ids the filter accepts', () => {
    const small = parseAuctionator(fixture, { fileTime: FILE_TIME, day0: DAY0, keep: (id) => id === 2680 });
    expect(Object.keys(small.realms[0]!.items)).toEqual(['2680']);
    expect(Object.keys(small.realms[1]!.items)).toEqual(['2680']);
  });

  it('rejects a file without AUCTIONATOR_PRICE_DATABASE', () => {
    expect(() => parseAuctionator('AUCTIONATOR_CONFIG = {}', { fileTime: FILE_TIME })).toThrow(AuctionatorError);
  });

  it('decodes a realm saved as CBOR bytes and fixes UTF-8 realm names read as binary', () => {
    // {"2680": {"m": 160, "h": {"2533": 160}}, "version": 2}
    const cbor = [
      0xa2, 0x64, ...Buffer.from('2680'), 0xa2, 0x61, 0x6d, 0x18, 0xa0, 0x61, 0x68, 0xa1, 0x64, ...Buffer.from('2533'),
      0x18, 0xa0, 0x67, ...Buffer.from('version'), 0x02,
    ];
    const escaped = cbor.map((b) => `\\${b}`).join('');
    const realmName = binaryString(new TextEncoder().encode('Sueño Alliance'));
    const text = `AUCTIONATOR_PRICE_DATABASE = {\n\t["__dbversion"] = 8,\n\t["${realmName}"] = "${escaped}",\n}\n`;
    const parsed = parseAuctionator(text, { fileTime: FILE_TIME, day0: DAY0 });
    expect(parsed.realms).toHaveLength(1);
    expect(parsed.realms[0]!.key).toBe('Sueño Alliance');
    expect(parsed.realms[0]!.items['2680']).toEqual({ price: 160, time: FILE_TIME });
  });
});

describe('parseAuctionator with official Auctionator (C_EncodingUtil parts)', () => {
  // Trimmed from a real WoW Forever Auctionator.lua (official Auctionator 359): the realm is
  // { "<CBOR part>", "<CBOR part>", serialized = true } with escaped bytes (\\r, \\n, \\000, \\\\).
  const official = binaryString(readFileSync(new URL('./fixtures/AuctionatorOfficial.lua', import.meta.url)));
  const scan = parseAuctionator(official, { fileTime: FILE_TIME, day0: DAY0 });

  it('merges every CBOR part of the realm and keys items by plain item id', () => {
    expect(scan.dbVersion).toBe(8);
    expect(scan.unreadable).toEqual([]);
    expect(scan.realms.map((r) => r.key)).toEqual(['PvP Alliance']);
    const realm = scan.realms[0]!;
    expect(Object.keys(realm.items).sort()).toEqual(['12184', '13446', '13928', '2680', '274971']);
    expect(realm.latestDay).toBe(2533);
  });

  it('reads m as the minimum price in copper and a as the units seen that day', () => {
    const items = scan.realms[0]!.items;
    expect(items['12184']).toEqual({ price: 348, time: FILE_TIME, qty: 4819 });
    expect(items['274971']!.price).toBe(950);
    expect(items['13928']!.price).toBe(399);
    expect(items['2680']!.price).toBe(115);
    expect(items['13446']!.price).toBe(3646);
  });
});

describe('decodeCbor', () => {
  it('reads ints, negative ints, text, arrays, maps, floats and simple values', () => {
    expect(decodeCbor(new Uint8Array([0x19, 0x01, 0xf4]))).toBe(500);
    expect(decodeCbor(new Uint8Array([0x20]))).toBe(-1);
    expect(decodeCbor(new Uint8Array([0x82, 0x01, 0x63, 0x61, 0x62, 0x63]))).toEqual([1, 'abc']);
    expect(decodeCbor(new Uint8Array([0xa1, 0x01, 0xf5]))).toEqual({ '1': true });
    expect(decodeCbor(new Uint8Array([0xfb, 0x3f, 0xf8, 0, 0, 0, 0, 0, 0]))).toBe(1.5);
    expect(decodeCbor(new Uint8Array([0xf6]))).toBe(null);
  });

  it('throws on truncated input', () => {
    expect(() => decodeCbor(new Uint8Array([0xa4, 0x61]))).toThrow();
  });
});

function market(minp: number, qty = 100): ItemPrice {
  return { name: 'x', icon: 'i', minp, qty };
}

describe('mergeScanPrices', () => {
  const UMBRAL_TIME = 1796750000;
  const prices = { '2680': market(200), '769': market(80), '2672': market(400) };

  it('uses the scan price and quantity when the scan is newer', () => {
    const scan: Record<string, ScanItem> = { '2680': { price: 150, time: UMBRAL_TIME + 60, qty: 35 } };
    const merged = mergeScanPrices(prices, scan, UMBRAL_TIME);
    expect(merged.prices['2680']).toEqual({ ...prices['2680'], minp: 150, qty: 35 });
    expect(merged.sources['2680']).toBe('scan');
  });

  it('keeps the snapshot when it is newer than the scan', () => {
    const scan: Record<string, ScanItem> = { '769': { price: 95, time: UMBRAL_TIME - 60 } };
    const merged = mergeScanPrices(prices, scan, UMBRAL_TIME);
    expect(merged.prices['769']).toBe(prices['769']);
    expect(merged.sources['769']).toBe('blizzard');
  });

  it('uses Blizzard for items missing in the scan', () => {
    const merged = mergeScanPrices(prices, { '2680': { price: 150, time: UMBRAL_TIME + 60 } }, UMBRAL_TIME);
    expect(merged.prices['2672']).toBe(prices['2672']);
    expect(merged.sources['2672']).toBe('blizzard');
  });

  it('adds scan-only items with the quantity Auctionator saw', () => {
    const merged = mergeScanPrices(prices, { '4457': { price: 900, time: UMBRAL_TIME + 60, qty: 3 } }, UMBRAL_TIME);
    expect(merged.prices['4457']).toMatchObject({ minp: 900, qty: 3 });
    expect(merged.sources['4457']).toBe('scan');
  });

  it('returns snapshot prices without a scan', () => {
    const merged = mergeScanPrices(prices, null, UMBRAL_TIME);
    expect(merged.prices).toEqual(prices);
    expect(merged.sources).toEqual({ '2680': 'blizzard', '769': 'blizzard', '2672': 'blizzard' });
  });

  it('prefers the scan on an equal timestamp', () => {
    const merged = mergeScanPrices(prices, { '2680': { price: 150, time: UMBRAL_TIME, qty: 12 } }, UMBRAL_TIME);
    expect(merged.prices['2680']).toMatchObject({ minp: 150, qty: 12 });
    expect(merged.sources['2680']).toBe('scan');
  });

  it('leaves items without either source unpriced', () => {
    const merged = mergeScanPrices({}, null, UMBRAL_TIME);
    expect(merged.prices).toEqual({});
    expect(merged.sources).toEqual({});
  });

  it('keeps metadata for items without a usable price and does not assign a source', () => {
    const merged = mergeScanPrices({ '999': { name: 'Unknown', icon: 'icon', minp: 0, qty: 0 } }, null, UMBRAL_TIME);
    expect(merged.prices['999']).toEqual({ name: 'Unknown', icon: 'icon', minp: 0, qty: 0 });
    expect(merged.sources).toEqual({});
    expect(ahPrice(merged.prices['999'])).toBeNull();
  });
});

describe('pickRealm', () => {
  const keys = ['Soulseeker Alliance', 'Soulseeker Horde'];

  it('picks the only realm of the chosen faction', () => {
    expect(pickRealm(keys, 'alliance')).toEqual({ key: 'Soulseeker Alliance', candidates: ['Soulseeker Alliance'] });
    expect(pickRealm(keys, 'horde').key).toBe('Soulseeker Horde');
  });

  it('asks when several realms match, and uses a remembered choice', () => {
    const two = ['Soulseeker Alliance', 'Thunderstrike Alliance', 'Soulseeker Horde'];
    expect(pickRealm(two, 'alliance')).toEqual({ key: null, candidates: ['Soulseeker Alliance', 'Thunderstrike Alliance'] });
    expect(pickRealm(two, 'alliance', 'Thunderstrike Alliance').key).toBe('Thunderstrike Alliance');
    expect(pickRealm(two, 'alliance', 'Gone Alliance').key).toBe(null);
  });

  it('offers every realm for the neutral house or when no faction matches', () => {
    expect(pickRealm(keys, 'neutral')).toEqual({ key: null, candidates: keys });
    expect(pickRealm(['Soulseeker Horde'], 'alliance')).toEqual({ key: 'Soulseeker Horde', candidates: ['Soulseeker Horde'] });
    expect(pickRealm([], 'alliance')).toEqual({ key: null, candidates: [] });
  });
});
