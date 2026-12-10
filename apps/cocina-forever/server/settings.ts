/** The owner's planner settings saved from the page: strict validation and defaults. */
import type { Faction } from '../src/core/types.js';
import type { OwnerSettings } from './store.js';

export class SettingsError extends Error {}

export const DEFAULT_OWNER_SETTINGS: OwnerSettings = {
  region: 'eu',
  ruleset: 'pvp',
  faction: 'alliance',
  character: '',
  sharePercent: 10,
  maxPerDish: null,
  budgetGold: null,
  planHours: 2,
  ovenMinutes: 5,
  secondsPerCraft: 3,
  scanRealm: null,
  vendorOverrides: {},
  favourites: [],
};

const KEYS = Object.keys(DEFAULT_OWNER_SETTINGS) as (keyof OwnerSettings)[];
const FACTIONS: Faction[] = ['alliance', 'horde', 'neutral'];

function numberIn(v: unknown, key: string, min: number, max: number, nullable = false): number | null {
  if (nullable && v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new SettingsError(`${key}: invalid`);
  return v;
}

function text(v: unknown, key: string, pattern: RegExp, nullable = false): string | null {
  if (nullable && v === null) return null;
  if (typeof v !== 'string' || !pattern.test(v)) throw new SettingsError(`${key}: invalid`);
  return v;
}

export function parseSettings(raw: unknown): OwnerSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SettingsError('expected an object');
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== 'talent' && !KEYS.includes(k as keyof OwnerSettings));
  if (extra.length) throw new SettingsError(`unknown field ${extra[0]}`);
  const missing = KEYS.filter((k) => k !== 'favourites' && !(k in o));
  if (missing.length) throw new SettingsError(`missing field ${missing[0]}`);
  if (o.region !== 'eu' && o.region !== 'us') throw new SettingsError('region: invalid');
  if (!FACTIONS.includes(o.faction as Faction)) throw new SettingsError('faction: invalid');
  const overrides = o.vendorOverrides;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) || Object.keys(overrides).length > 500) {
    throw new SettingsError('vendorOverrides: invalid');
  }
  const vendorOverrides: Record<string, number> = {};
  for (const [id, price] of Object.entries(overrides)) {
    if (!/^\d{1,9}$/.test(id)) throw new SettingsError('vendorOverrides: invalid id');
    vendorOverrides[id] = numberIn(price, 'vendorOverrides', 0, 1e9) as number;
  }
  const favouritesRaw = o.favourites ?? [];
  if (!Array.isArray(favouritesRaw) || favouritesRaw.length > 1000 || favouritesRaw.some((id) => !Number.isSafeInteger(id) || (id as number) < 1)) {
    throw new SettingsError('favourites: invalid');
  }
  return {
    region: o.region,
    ruleset: text(o.ruleset, 'ruleset', /^[a-z]{2,10}$/) as string,
    faction: o.faction as Faction,
    character: text(o.character, 'character', /^[^\u0000-\u001f\u007f]{0,64}$/) as string,
    sharePercent: numberIn(o.sharePercent, 'sharePercent', 0, 100) as number,
    maxPerDish: numberIn(o.maxPerDish, 'maxPerDish', 0, 100000, true),
    budgetGold: numberIn(o.budgetGold, 'budgetGold', 0, 1e7, true),
    planHours: numberIn(o.planHours, 'planHours', 0.25, 24) as number,
    ovenMinutes: numberIn(o.ovenMinutes, 'ovenMinutes', 0, 1440) as number,
    secondsPerCraft: numberIn(o.secondsPerCraft, 'secondsPerCraft', 0, 600) as number,
    scanRealm: text(o.scanRealm, 'scanRealm', /^[^\u0000-\u001f\u007f]{1,80}$/, true),
    vendorOverrides,
    favourites: [...new Set(favouritesRaw as number[])],
  };
}

