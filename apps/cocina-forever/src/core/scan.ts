/**
 * Auctionator scan prices from `WTF/Account/<account>/SavedVariables/Auctionator.lua`.
 *
 * Format assumed from Auctionator's source (fiote/AuctionatorForever @ f230af8, a WoW Forever
 * fork of Auctionator; Source/Variables/Main.lua, Source/Database/Mixin.lua,
 * Source_LegacyAH/Variables/Main.lua):
 *
 *   AUCTIONATOR_PRICE_DATABASE = {
 *     ["__dbversion"] = 8,
 *     ["<Realm> <Alliance|Horde>"] = {             -- legacy AH: GetRealmName() .. " " .. faction
 *       ["2680"] = {                               -- plain item id; gear "g:"/"gr:", pets "p:"
 *         m = 150,                                 -- latest minimum buyout, copper
 *         s = 1796760000,                          -- fork only: unix time of that price
 *         h = { ["2533"] = 180 },                  -- highest low price per day
 *         l = { ["2533"] = 150 },                  -- lowest low price per day
 *         a = { ["2533"] = 35 },                   -- most units seen per day
 *       },
 *       version = 2,
 *     },
 *     ["<Other realm>"] = "<CBOR bytes>",          -- realms not in use are serialized
 *   }
 *
 * Official Auctionator (verified with version 359 on WoW Forever, Source/Variables/Main.lua)
 * serializes the current realm too on logout, in parts of up to 10000 items written by
 * C_EncodingUtil.SerializeCBOR: `["PvP Alliance"] = { "<CBOR>", "<CBOR>", serialized = true }`.
 * Each part is a map of item key -> { m, a, h, l }, with days as text keys and no `s`.
 *
 * Days are floor((time() - SCAN_DAY_0) / 86400), SCAN_DAY_0 = local 2020-01-01 00:00. On clients
 * with C_EncodingUtil even the current realm is written as CBOR on logout, so CBOR strings are
 * decoded too. Read the file as a binary string (one char per byte) so CBOR survives.
 */
import { tableEntries, parseLua, type LuaValue } from './lua.js';
import type { Faction, ItemPrice } from './types.js';

export class AuctionatorError extends Error {}

export interface ScanItem {
  /** Latest minimum buyout seen by Auctionator, copper per unit. */
  price: number;
  /** Best estimate of when that price was seen (unix seconds). */
  time: number;
  /** Most units seen on the latest day, when Auctionator recorded it. */
  qty?: number;
}

export interface ScanRealm {
  /** Auctionator's realm key, e.g. "Soulseeker Alliance". */
  key: string;
  /** Latest Auctionator day number in this realm's history, if any. */
  latestDay: number | null;
  items: Record<string, ScanItem>;
}

export interface AuctionatorScan {
  /** File last-modified time (unix seconds): the /reload that wrote it. */
  fileTime: number;
  dbVersion: number | null;
  realms: ScanRealm[];
  /** Realm keys whose data could not be decoded. */
  unreadable: string[];
}

export interface ParseOptions {
  fileTime: number;
  /** Auctionator's SCAN_DAY_0 in unix seconds; defaults to local 2020-01-01 00:00. */
  day0?: number;
  /** Item ids to keep (default: all). */
  keep?: (id: number) => boolean;
}

const DAY = 86400;

export function localScanDay0(): number {
  return new Date(2020, 0, 1, 0, 0, 0).getTime() / 1000;
}

/** One char per byte, so binary data inside Lua strings survives. */
export function binaryString(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return out;
}

function stringBytes(s: string): Uint8Array {
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff;
  return bytes;
}

/** A text read as a binary string back to UTF-8; unchanged when it is not valid UTF-8. */
function fixUtf8(s: string): string {
  if (!/[\x80-\xff]/.test(s) || /[^\x00-\xff]/.test(s)) return s;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(stringBytes(s));
  } catch {
    return s;
  }
}

// ---------------------------------------------------------------- CBOR

/** Minimal CBOR (RFC 8949) decoder: ints, byte/text strings, arrays, maps, floats, simple values. */
export function decodeCbor(bytes: Uint8Array): unknown {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const need = (n: number) => {
    if (pos + n > bytes.length) throw new AuctionatorError('CBOR truncado');
  };
  const length = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return need(1), bytes[pos++]!;
    if (info === 25) return need(2), (pos += 2), view.getUint16(pos - 2);
    if (info === 26) return need(4), (pos += 4), view.getUint32(pos - 4);
    if (info === 27) return need(8), (pos += 8), Number(view.getBigUint64(pos - 8));
    throw new AuctionatorError('CBOR de longitud indefinida no admitido');
  };
  const item = (): unknown => {
    need(1);
    const head = bytes[pos++]!;
    const major = head >> 5;
    const info = head & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22 || info === 23) return null;
      if (info === 25) return need(2), (pos += 2), half(view.getUint16(pos - 2));
      if (info === 26) return need(4), (pos += 4), view.getFloat32(pos - 4);
      if (info === 27) return need(8), (pos += 8), view.getFloat64(pos - 8);
      throw new AuctionatorError('Valor CBOR no admitido');
    }
    const n = length(info);
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
      case 3: {
        need(n);
        const chunk = bytes.subarray(pos, pos + n);
        pos += n;
        return major === 3 ? new TextDecoder().decode(chunk) : binaryString(chunk);
      }
      case 4:
        return Array.from({ length: n }, item);
      case 5: {
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < n; i++) {
          const k = item();
          obj[String(k)] = item();
        }
        return obj;
      }
      case 6:
        return item(); // Tag: keep the tagged value.
      default:
        throw new AuctionatorError('CBOR no válido');
    }
  };
  return item();
}

function half(h: number): number {
  const exp = (h >> 10) & 0x1f;
  const mant = h & 0x3ff;
  const sign = h & 0x8000 ? -1 : 1;
  if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
  if (exp === 31) return mant ? NaN : sign * Infinity;
  return sign * 2 ** (exp - 15) * (1 + mant / 1024);
}

/** A realm or item value: a Lua table, or a CBOR string Auctionator serialized. */
function asTable(value: LuaValue | unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      value = decodeCbor(stringBytes(value));
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i + 1), v]));
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/**
 * A realm's items. Official Auctionator (C_EncodingUtil clients) writes a realm on logout as
 * `{ "<CBOR part>", "<CBOR part>", ..., serialized = true }`, each part a map of up to 10000
 * items; parts are merged like its DeserializeParts. Older files hold one CBOR string or a
 * plain table.
 */
function realmTable(value: LuaValue | unknown, depth = 0): Record<string, unknown> | null {
  const table = asTable(value);
  if (!table || depth > 4 || !table.serialized) return table;
  const result: Record<string, unknown> = {};
  let read = 0;
  for (let i = 1; table[String(i)] !== undefined; i++) {
    const part = realmTable(table[String(i)], depth + 1);
    if (!part) continue;
    Object.assign(result, part);
    read++;
  }
  return read ? result : null;
}

// ---------------------------------------------------------------- parse

function latestDay(history: unknown): number | null {
  const t = asTable(history as LuaValue);
  if (!t) return null;
  let best: number | null = null;
  for (const k of Object.keys(t)) {
    const d = Number(k);
    if (Number.isInteger(d) && (best === null || d > best)) best = d;
  }
  return best;
}

function readItem(raw: unknown, fileTime: number, day0: number): (ScanItem & { day: number | null }) | null {
  const t = asTable(raw as LuaValue);
  if (!t) return null;
  const price = Number(t.m);
  if (!Number.isFinite(price) || price <= 0) return null;
  const day = latestDay(t.h);
  const fileDay = Math.floor((fileTime - day0) / DAY);
  let time = fileTime;
  const seen = Number(t.s);
  if (Number.isFinite(seen) && seen > 0) time = seen;
  else if (day !== null && day < fileDay) time = Math.min(fileTime, day0 + (day + 1) * DAY - 1);
  const item: ScanItem & { day: number | null } = { price: Math.round(price), time, day };
  const seenQty = day === null ? undefined : Number(asTable(t.a as LuaValue)?.[String(day)]);
  if (seenQty !== undefined && Number.isFinite(seenQty) && seenQty > 0) item.qty = seenQty;
  return item;
}

/** Parses Auctionator.lua (as a binary string; plain text works when it has no CBOR). */
export function parseAuctionator(text: string, opts: ParseOptions): AuctionatorScan {
  const day0 = opts.day0 ?? localScanDay0();
  const globals = parseLua(text);
  const db = globals.AUCTIONATOR_PRICE_DATABASE;
  if (!db || typeof db !== 'object') {
    throw new AuctionatorError('Auctionator.lua no tiene AUCTIONATOR_PRICE_DATABASE (¿has hecho un escaneo y /reload?)');
  }
  const scan: AuctionatorScan = { fileTime: opts.fileTime, dbVersion: null, realms: [], unreadable: [] };
  for (const [rawKey, value] of tableEntries(db)) {
    if (rawKey === '__dbversion') {
      scan.dbVersion = typeof value === 'number' ? value : null;
      continue;
    }
    const key = fixUtf8(rawKey);
    const table = realmTable(value);
    if (!table) {
      scan.unreadable.push(key);
      continue;
    }
    const realm: ScanRealm = { key, latestDay: null, items: {} };
    for (const [itemKey, raw] of Object.entries(table)) {
      if (!/^\d+$/.test(itemKey)) continue;
      const id = Number(itemKey);
      if (opts.keep && !opts.keep(id)) continue;
      const item = readItem(raw, opts.fileTime, day0);
      if (!item) continue;
      const { day, ...rest } = item;
      if (day !== null && (realm.latestDay === null || day > realm.latestDay)) realm.latestDay = day;
      realm.items[itemKey] = rest;
    }
    scan.realms.push(realm);
  }
  return scan;
}

// ---------------------------------------------------------------- realm choice

const FACTION_SUFFIX: Partial<Record<Faction, string>> = { alliance: ' alliance', horde: ' horde' };

/**
 * Auctionator's key for the house the owner chose: the only "<Realm> <Faction>" of that
 * faction, or a remembered choice. The neutral house (and no faction match) offers every realm.
 */
export function pickRealm(keys: string[], faction: Faction, remembered?: string | null): { key: string | null; candidates: string[] } {
  const suffix = FACTION_SUFFIX[faction];
  const matching = suffix ? keys.filter((k) => k.toLowerCase().endsWith(suffix)) : [];
  const candidates = matching.length ? matching : keys;
  if (remembered && candidates.includes(remembered)) return { key: remembered, candidates };
  return { key: candidates.length === 1 ? (candidates[0] ?? null) : null, candidates };
}

// ---------------------------------------------------------------- merge

export type PriceSource = 'scan' | 'umbral';

/**
 * Per item, the scan's minimum buyout replaces Umbral's when the scan is newer than the Umbral
 * dump in use. Quantity listed, sales per day and average sale stay Umbral's, so the outlier
 * filter applies unchanged. Items Umbral lacks get the quantity Auctionator saw (or 1).
 */
export function mergeScanPrices(
  prices: Record<string, ItemPrice>,
  scan: Record<string, ScanItem> | null,
  umbralTime: number
): { prices: Record<string, ItemPrice>; sources: Record<string, PriceSource> } {
  const sources: Record<string, PriceSource> = {};
  for (const id of Object.keys(prices)) sources[id] = 'umbral';
  if (!scan) return { prices, sources };
  const merged: Record<string, ItemPrice> = { ...prices };
  for (const [id, s] of Object.entries(scan)) {
    if (!(s.price > 0) || !(s.time > umbralTime)) continue;
    const base = prices[id];
    merged[id] = base
      ? { ...base, minp: s.price, qty: base.qty > 0 ? base.qty : (s.qty ?? 1) }
      : { name: '', icon: '', minp: s.price, mkt: s.price, qty: s.qty ?? 1, spd: 0, avg: 0 };
    sources[id] = 'scan';
  }
  return { prices: merged, sources };
}
