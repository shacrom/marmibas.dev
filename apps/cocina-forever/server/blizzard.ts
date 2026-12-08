/**
 * Blizzard Game Data API client for WoW Forever's auction houses (EU).
 *
 * - OAuth client credentials (BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET). Without them every
 *   caller gets null and does nothing. Credentials and tokens are never logged.
 * - Namespace dynamic-forever-eu; houses live under rulesets, not connected realms:
 *   /data/wow/ruleset/{ruleset}/auctions/{house} (item auctions) and …/commodities (stackables).
 * - Requests are conditional (If-Modified-Since), so an unchanged snapshot costs a 304.
 */
import type { Listing, TimeLeft } from '../src/core/sales.js';
import { TIMEOUTS, withTimeout } from './timeout.js';

export const BLIZZARD_API = 'https://eu.api.blizzard.com';
export const BLIZZARD_TOKEN_URL = 'https://oauth.battle.net/token';
export const FOREVER_NAMESPACE = 'dynamic-forever-eu';
/** Ruleset ids of the EU Forever rulesets, by the slug Umbral uses. */
export const RULESET_IDS: Record<string, number> = { pvp: 1, normal: 2, rp: 3, rppvp: 15 };

export type Fetcher = typeof fetch;

export interface BlizzardEnv {
  clientId: string;
  clientSecret: string;
}

export function blizzardEnv(env: NodeJS.ProcessEnv = process.env): BlizzardEnv | null {
  const clientId = env.BLIZZARD_CLIENT_ID?.trim();
  const clientSecret = env.BLIZZARD_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

let token: { value: string; expires: number; key: string } | null = null;

/** Test helper. */
export function clearToken(): void {
  token = null;
}

export async function accessToken(env: BlizzardEnv, fetcher: Fetcher = fetch): Promise<string> {
  const key = env.clientId;
  if (token && token.key === key && token.expires > Date.now() + 60_000) return token.value;
  const basic = Buffer.from(`${env.clientId}:${env.clientSecret}`).toString('base64');
  const body = await withTimeout('Blizzard token', TIMEOUTS.blizzardToken, async (signal) => {
    const res = await fetcher(BLIZZARD_TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      signal,
    });
    if (!res.ok) throw new Error(`Blizzard token -> HTTP ${res.status}`);
    return (await res.json()) as { access_token?: string; expires_in?: number };
  });
  if (!body.access_token) throw new Error('Blizzard token -> no access_token');
  token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000, key };
  return token.value;
}

const LEFT: TimeLeft[] = ['SHORT', 'MEDIUM', 'LONG', 'VERY_LONG'];

/** Keeps the relevant items of an auctions or commodities answer. */
export function parseAuctions(raw: unknown, ids: Set<number>): Listing[] {
  const list = (raw && typeof raw === 'object' ? (raw as { auctions?: unknown }).auctions : null) ?? [];
  if (!Array.isArray(list)) return [];
  const out: Listing[] = [];
  for (const a of list as Record<string, unknown>[]) {
    const item = Number((a.item as { id?: unknown } | undefined)?.id);
    const id = Number(a.id);
    const qty = Number(a.quantity ?? 1);
    const left = String(a.time_left) as TimeLeft;
    if (!ids.has(item) || !Number.isFinite(id) || !(qty > 0) || !LEFT.includes(left)) continue;
    // Commodities carry unit_price; item auctions a per-item buyout (bid as a last resort).
    const unit = Number(a.unit_price ?? a.buyout ?? (a.bid !== undefined ? Number(a.bid) / qty : 0)) || 0;
    out.push({ id, item, qty, unit: Math.round(unit), left });
  }
  return out;
}

export interface PartResult {
  status: 200 | 304;
  modified: string | null;
  listings: Listing[];
  /** Total auctions in the answer (before the item filter) and its size in bytes. */
  total: number;
  bytes: number;
}

async function getPart(
  url: string,
  bearer: string,
  since: string | null,
  ids: Set<number>,
  fetcher: Fetcher
): Promise<PartResult> {
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}`, Accept: 'application/json' };
  if (since) headers['If-Modified-Since'] = since;
  const got = await withTimeout('Blizzard auctions', TIMEOUTS.blizzardAuctions, async (signal) => {
    const res = await fetcher(url, { headers, signal });
    return { res, text: res.ok ? await res.text() : '' };
  });
  const { res, text } = got;
  if (res.status === 304) return { status: 304, modified: since, listings: [], total: 0, bytes: 0 };
  // A house without stackables may answer 404 for commodities: an empty part.
  if (res.status === 404) return { status: 200, modified: res.headers.get('last-modified'), listings: [], total: 0, bytes: 0 };
  if (!res.ok) throw new Error(`Blizzard auctions -> HTTP ${res.status}`);
  const raw = JSON.parse(text) as { auctions?: unknown[] };
  return {
    status: 200,
    modified: res.headers.get('last-modified'),
    listings: parseAuctions(raw, ids),
    total: Array.isArray(raw.auctions) ? raw.auctions.length : 0,
    bytes: text.length,
  };
}

export interface Modified {
  auctions: string | null;
  commodities: string | null;
}

export interface HouseAuctions {
  /** Snapshot time: the newest Last-Modified of both parts, unix seconds. */
  snapshot: number;
  modified: Modified;
  listings: Listing[];
  total: number;
  bytes: number;
}

export function auctionsUrl(ruleset: number, house: number, part: 'auctions' | 'commodities'): string {
  const path = `/data/wow/ruleset/${ruleset}/auctions/${house}${part === 'commodities' ? '/commodities' : ''}`;
  return `${BLIZZARD_API}${path}?namespace=${FOREVER_NAMESPACE}&locale=en_GB`;
}

/**
 * Both parts of a house, or null when neither changed since `since`. When only one part
 * changed, the other is read again without the condition so the snapshot is complete.
 */
export async function fetchHouseAuctions(
  env: BlizzardEnv,
  ruleset: number,
  house: number,
  ids: Set<number>,
  since: Modified,
  fetcher: Fetcher = fetch
): Promise<HouseAuctions | null> {
  const bearer = await accessToken(env, fetcher);
  const get = (part: 'auctions' | 'commodities', cond: string | null) => getPart(auctionsUrl(ruleset, house, part), bearer, cond, ids, fetcher);
  let [a, c] = await Promise.all([get('auctions', since.auctions), get('commodities', since.commodities)]);
  if (a.status === 304 && c.status === 304) return null;
  if (a.status === 304) a = await get('auctions', null);
  if (c.status === 304) c = await get('commodities', null);
  const times = [a.modified, c.modified].map((m) => (m ? Date.parse(m) / 1000 : 0)).filter((t) => t > 0);
  return {
    snapshot: times.length ? Math.max(...times) : Math.floor(Date.now() / 1000),
    modified: { auctions: a.modified, commodities: c.modified },
    listings: [...a.listings, ...c.listings],
    total: a.total + c.total,
    bytes: a.bytes + c.bytes,
  };
}
