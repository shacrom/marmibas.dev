/** Browser state persisted in localStorage. Nothing here ever leaves the browser. */
import { DEFAULT_MIN_BATCH } from '../core/calc.js';
import type { ScanRealm } from '../core/scan.js';
import type { Faction } from '../core/types.js';

export interface KnownEntry {
  product: number;
  min: number;
  max: number;
}

export type StatsRange = '7' | '30' | 'all';

const SORT_KEYS = ['name', 'known', 'oven', 'profit', 'goldPerHour', 'total', 'cost', 'breakeven', 'price', 'publish', 'ownSales', 'make'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export interface UiState {
  region: string;
  ruleset: string;
  faction: Faction;
  sharePercent: number;
  /** Optional manual cap on crafts per dish; null = automatic limit only. */
  maxPerDish: number | null;
  /** «Tanda mínima»: fewest crafts of a dish ✨ Sugerir proposes (big batches, few dishes). */
  minBatch: number;
  /** Optional gold budget for ✨ Sugerir (gold); null = no budget. */
  budgetGold: number | null;
  planHours: number;
  /** ✨ Sugerir: fewest crafts of each suggested dish (raised from the market limit). */
  minCrafts: number;
  /** ✨ Sugerir: skip dishes selling fewer than this per day. */
  minSoldPerDay: number;
  ovenMinutes: number;
  secondsPerCraft: number;
  onlyKnown: boolean;
  hideLosing: boolean;
  /** Marks state saved after both recipe filters became on by default (one-time migration). */
  filtersDefaultOn: true;
  character: string;
  /** Known recipes per character, from CraftProfit.lua. */
  known: Record<string, KnownEntry[]>;
  /** Product id -> crafts to make. */
  plan: Record<string, number>;
  /** Per character: product ids ticked to count for the shopping list and Auctionator. */
  ticks: Record<string, number[]>;
  /** User-set vendor buy prices (copper). */
  vendorOverrides: Record<string, number>;
  sort: { key: SortKey; dir: 1 | -1 };
  /** «📊 Estadísticas» filters: character ('' = all), period and unbought materials. */
  statsPj: string;
  statsRange: StatsRange;
  statsMaterials: 'zero' | 'market';
  alertsOpen: boolean;
}

/**
 * Recipes the owner knows (item ids), used until a CraftProfit.lua is loaded.
 * Loading CraftProfit.lua for a character replaces this list for that character.
 */
export const DEFAULT_KNOWN_PRODUCTS = [
  4457, 5525, 5527, 13928, 2681, 2679, 2680, 3662, 2687, 279981, 274971, 2684, 3728, 5476, 6888, 1017,
  3666, 2683, 724, 250079, 3664, 21072, 17222, 13932, 3663, 3729, 7676, 249867, 250080, 8364, 13927,
];

export const DEFAULT_CHARACTER = 'Mi personaje';

export const DEFAULT_STATE: UiState = {
  region: 'eu',
  ruleset: 'pvp',
  faction: 'alliance',
  sharePercent: 10,
  maxPerDish: null,
  minBatch: DEFAULT_MIN_BATCH,
  budgetGold: null,
  planHours: 2,
  minCrafts: 100,
  minSoldPerDay: 200,
  ovenMinutes: 5,
  secondsPerCraft: 3,
  onlyKnown: true,
  hideLosing: true,
  filtersDefaultOn: true,
  character: DEFAULT_CHARACTER,
  known: {},
  plan: {},
  ticks: {},
  vendorOverrides: {},
  sort: { key: 'profit', dir: -1 },
  statsPj: '',
  statsRange: 'all',
  statsMaterials: 'zero',
  alertsOpen: true,
};

const KEY = 'cocina-forever:v1';

export function loadState(): UiState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const stored = JSON.parse(raw) as Partial<UiState> & Record<string, unknown>;
    let migrated = false;
    if ('talent' in stored) {
      // The fixed talent replaced the old configurable value; discard it from saved state.
      delete stored.talent;
      migrated = true;
    }
    if ('bags' in stored) {
      // Bag contents from the retired BagBrother.lua support: drop them from storage.
      delete stored.bags;
      migrated = true;
    }
    if ('quantityView' in stored) {
      // The former optional quantity columns were removed; ignore their saved toggle.
      delete stored.quantityView;
      migrated = true;
    }
    if (stored.sort && String(stored.sort.key) === 'spd') {
      stored.sort.key = 'ownSales';
      migrated = true;
    }
    if (!stored.filtersDefaultOn) {
      // Both recipe filters used to start off: turn them on once for everyone, then respect the owner's choice.
      stored.onlyKnown = true;
      stored.hideLosing = true;
      stored.filtersDefaultOn = true;
      migrated = true;
    }
    if (migrated) localStorage.setItem(KEY, JSON.stringify(stored));
    const state = { ...structuredClone(DEFAULT_STATE), ...stored };
    // Auction selection is fixed for this page; discard choices saved by older versions.
    state.region = 'eu';
    state.ruleset = 'pvp';
    state.faction = 'alliance';
    // Before the automatic limit (no budgetGold yet) 200 was the fixed default: no manual cap now.
    if (!('budgetGold' in stored) && stored.maxPerDish === 200) state.maxPerDish = null;
    // A column that no longer exists (the removed Existencias, key 'days') falls back to the default sort.
    if (!SORT_KEYS.includes(state.sort?.key)) state.sort = structuredClone(DEFAULT_STATE.sort);
    state.ticks = cleanTicks(stored.ticks);
    return state;
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state: UiState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: settings simply do not persist.
  }
}

const DATA_KEY = 'cocina-forever:last-data';

export function loadCachedData<T>(): T | null {
  try {
    const raw = localStorage.getItem(DATA_KEY);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function saveCachedData(data: unknown): void {
  try {
    localStorage.setItem(DATA_KEY, JSON.stringify(data));
  } catch {
    // Ignore.
  }
}

/** Known recipes of the current character, or the default list when none was loaded. */
export function knownFor(state: UiState): Map<number, { min: number; max: number }> {
  const loaded = state.known[state.character];
  if (loaded && loaded.length > 0) return new Map(loaded.map((k) => [k.product, { min: k.min, max: k.max }]));
  return new Map(DEFAULT_KNOWN_PRODUCTS.map((id) => [id, { min: 0, max: 0 }]));
}

/** The last Auctionator scan read, trimmed to cooking-relevant item ids. */
export interface StoredScan {
  fileTime: number;
  realms: ScanRealm[];
  unreadable: string[];
  /** Realm key the owner picked when several matched. */
  chosen: string | null;
}

const SCAN_KEY = 'cocina-forever:scan';

export function loadScan(): StoredScan | null {
  try {
    const raw = localStorage.getItem(SCAN_KEY);
    const scan = raw ? (JSON.parse(raw) as StoredScan) : null;
    return scan && Array.isArray(scan.realms) ? scan : null;
  } catch {
    return null;
  }
}

export function saveScan(scan: StoredScan | null): void {
  try {
    if (scan) localStorage.setItem(SCAN_KEY, JSON.stringify(scan));
    else localStorage.removeItem(SCAN_KEY);
  } catch {
    // Ignore.
  }
}

/** True when a recipe-table filter («Solo recetas que sé», «Ocultar las que pierden») hides rows. */
export function filtersActive(state: Pick<UiState, 'onlyKnown' | 'hideLosing'>): boolean {
  return state.onlyKnown || state.hideLosing;
}

/** «Ver todo»: turns every recipe-table filter off; the sort is left as it is. */
export function clearFilters(state: Pick<UiState, 'onlyKnown' | 'hideLosing'>): void {
  state.onlyKnown = false;
  state.hideLosing = false;
}

function cleanTicks(raw: unknown): Record<string, number[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number[]> = {};
  for (const [character, ids] of Object.entries(raw)) {
    if (Array.isArray(ids)) out[character] = ids.filter((id): id is number => Number.isInteger(id) && id > 0);
  }
  return out;
}

/** Product ids the current character ticked for the shopping list. */
export function tickedFor(state: Pick<UiState, 'ticks' | 'character'>): Set<number> {
  return new Set(state.ticks[state.character] ?? []);
}

/** Ticks or unticks products for the current character. */
export function setTicked(state: Pick<UiState, 'ticks' | 'character'>, products: Iterable<number>, on: boolean): void {
  const set = tickedFor(state);
  for (const p of products) {
    if (on) set.add(p);
    else set.delete(p);
  }
  if (set.size) state.ticks[state.character] = [...set];
  else delete state.ticks[state.character];
}
