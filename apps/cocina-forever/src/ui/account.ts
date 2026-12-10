/**
 * Owner login and the data synced from the player's PC (see server/routes.ts). The page works
 * without it; once logged in, the synced recipes and Libro de Subasta replace the manual
 * file loading and the planner settings are saved on the server.
 */
import type { Libro } from '../core/libro.js';
import type { SalesCheck } from '../core/salescheck.js';
import type { Faction } from '../core/types.js';
import type { KnownEntry, UiState } from './store.js';

export interface SyncedData {
  lastUpload: { at: number; host: string } | null;
  recipes: Record<string, { account: string; realm: string; mtime: number; syncedAt: number; known: KnownEntry[] }>;
  libro: { mtime: number; syncedAt: number; libro: Libro } | null;
  settings: OwnerSettings | null;
  settingsAt: number;
  /** Changes only when the PC uploads files (not on settings saves). */
  updatedAt: number;
}

/** Must match server/settings.ts (unknown fields are rejected there). */
export interface OwnerSettings {
  region: 'eu' | 'us';
  ruleset: string;
  faction: Faction;
  character: string;
  sharePercent: number;
  maxPerDish: number | null;
  budgetGold: number | null;
  planHours: number;
  ovenMinutes: number;
  secondsPerCraft: number;
  scanRealm: string | null;
  /** Accepted when reading legacy settings; never written or applied. */
  vendorOverrides?: Record<string, number>;
  /** Recipe product ids marked as favourites. Optional when reading legacy settings. */
  favourites?: number[];
}

/** The PC has not uploaded for this long: show a warning. */
export const STALE_SECONDS = 24 * 3600;
export const POLL_MS = 30_000;

export function settingsFromState(state: UiState, scanRealm: string | null): OwnerSettings {
  return {
    region: 'eu',
    ruleset: 'pvp',
    faction: 'alliance',
    character: state.character.slice(0, 64),
    sharePercent: state.sharePercent,
    maxPerDish: state.maxPerDish,
    budgetGold: state.budgetGold,
    planHours: state.planHours,
    ovenMinutes: state.ovenMinutes,
    secondsPerCraft: state.secondsPerCraft,
    scanRealm,
    favourites: [...state.favourites],
  };
}

/** Copies saved settings into the page state. Returns whether the house changed (new prices needed). */
export function applySettings(state: UiState, s: OwnerSettings): boolean {
  const houseChanged = state.region !== 'eu' || state.ruleset !== 'pvp' || state.faction !== 'alliance';
  // Keep accepting legacy owner settings, but they no longer select this page's market.
  state.region = 'eu';
  state.ruleset = 'pvp';
  state.faction = 'alliance';
  if (s.character) state.character = s.character;
  state.sharePercent = s.sharePercent;
  state.maxPerDish = s.maxPerDish;
  state.budgetGold = s.budgetGold;
  state.planHours = s.planHours ?? 2;
  state.ovenMinutes = s.ovenMinutes;
  state.secondsPerCraft = s.secondsPerCraft;
  state.vendorOverrides = {};
  if (s.favourites) state.favourites = [...s.favourites];
  return houseChanged;
}

/** Character whose CraftProfit.lua the PC uploaded last. */
export function latestCharacter(data: SyncedData): string | null {
  const latest = Object.entries(data.recipes).sort((a, b) => b[1].mtime - a[1].mtime)[0];
  return latest ? latest[0] : null;
}

/** When the game last wrote any synced file (unix seconds). */
export function pcDataTime(data: SyncedData): number {
  return Math.max(0, data.libro?.mtime ?? 0, ...Object.values(data.recipes).map((r) => r.mtime));
}

export function staleWarning(data: SyncedData, now: number): string | null {
  if (!data.lastUpload) return 'Tu PC todavía no ha subido nada: instala el sincronizador (ver README).';
  if (now - data.lastUpload.at > STALE_SECONDS) {
    return 'Tu PC no ha subido nada en más de un día: ¿está encendido el sincronizador?';
  }
  return null;
}

// ---------------------------------------------------------------- requests

async function errorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function fetchMe(): Promise<string | null> {
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    if (!res.ok) return null;
    return ((await res.json()) as { user?: string }).user ?? null;
  } catch {
    return null;
  }
}

export async function login(user: string, password: string): Promise<string> {
  const res = await fetch('/api/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user, password }),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return ((await res.json()) as { user: string }).user;
}

export async function logout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
}

export type SyncedResult = { status: 'ok'; data: SyncedData; etag: string | null } | { status: 'same' } | { status: 'logged-out' };

export async function fetchSynced(etag: string | null): Promise<SyncedResult> {
  const res = await fetch('/api/me/data', {
    credentials: 'same-origin',
    headers: etag ? { 'if-none-match': etag } : {},
    cache: 'no-store',
  });
  if (res.status === 304) return { status: 'same' };
  if (res.status === 401) return { status: 'logged-out' };
  if (!res.ok) throw new Error(await errorText(res));
  return { status: 'ok', data: (await res.json()) as SyncedData, etag: res.headers.get('etag') };
}

/** «Ventas/día: contraste» for one house (owner only); null when logged out. */
export async function fetchSalesCheck(house: number, faction: Faction): Promise<SalesCheck | null> {
  const q = new URLSearchParams({ house: String(house), faction });
  const res = await fetch(`/api/me/sales?${q}`, { credentials: 'same-origin', cache: 'no-store' });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as SalesCheck;
}

export async function saveSettings(s: OwnerSettings): Promise<number> {
  const res = await fetch('/api/me/settings', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(s),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return ((await res.json()) as { settingsAt: number }).settingsAt;
}
