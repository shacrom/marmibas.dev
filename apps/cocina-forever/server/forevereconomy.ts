import type { Faction } from '../src/core/types.js';
import { cookingProducts } from '../src/core/plan.js';
import { withTimeout } from './timeout.js';
import { blobDoc, updateDoc, type DocStore } from './store.js';

export const FOREVER_ECONOMY_HOME = 'https://forever-economy.com';
export const FOREVER_ECONOMY_CREDIT = 'Ventas/día provisionales: Forever Economy (forever-economy.com), leídas una vez al día. Se sustituirán por nuestra estimación cuando esté calibrada.';
export const FE_MAX_AGE = 7 * 86400;
export const FE_REFRESH_AGE = 24 * 3600;
export const FE_FAILURE_BACKOFF = 6 * 3600;
export const FE_BATCH_SIZE = 8;
/** Only the owner's faction is read, so each dish page is fetched at most once a day. */
export const FE_FACTIONS = ['alliance'] as const;

export interface SoldPerDay {
  perDay: number;
  week: number | null;
}
export interface ForeverEconomyItem extends SoldPerDay {
  at: number;
  failedAt?: number;
  attemptAt?: number;
}
export interface ForeverEconomyDoc {
  items: Record<string, ForeverEconomyItem>;
}
export interface ForeverEconomyPublic {
  source: 'forever-economy';
  items: Record<string, { perDay: number; at: number }>;
}

export function parseSoldPerDay(html: string): SoldPerDay | null {
  const summary = html.match(/<div\b[^>]*\bid=["']sales-summary["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
  if (!summary) return null;
  const text = summary.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ');
  const number = (raw: string) => {
    const digits = raw.replace(/[^\d]/g, '');
    const value = Number(digits);
    return digits && Number.isSafeInteger(value) ? value : null;
  };
  const perDayText = text.match(/~\s*([\d.,\s\u00a0]+?)\s+a\s+day\b/i)?.[1];
  const weekText = text.match(/([\d.,\s\u00a0]+?)\s+sold\s+in\s+7\s+days\b/i)?.[1];
  const perDay = perDayText ? number(perDayText) : null;
  if (perDay === null) return null;
  return { perDay, week: weekText ? number(weekText) : null };
}

export type Fetcher = typeof fetch;
export async function fetchSoldPerDay(fetcher: Fetcher, faction: Faction, itemId: number): Promise<SoldPerDay | null> {
  if ((faction !== 'alliance' && faction !== 'horde') || !Number.isInteger(itemId) || itemId <= 0) return null;
  try {
    return await withTimeout('Forever Economy item', 10_000, async (signal) => {
      const response = await fetcher(`${FOREVER_ECONOMY_HOME}/eu-pvp-${faction}/item/${itemId}`, {
        headers: { 'User-Agent': 'cocina-forever (personal tool)' }, signal,
      });
      if (!response.ok) return null;
      return parseSoldPerDay(await response.text());
    });
  } catch {
    return null;
  }
}

export function foreverEconomyStore(faction: 'alliance' | 'horde'): DocStore<ForeverEconomyDoc> {
  return blobDoc(`sales/fe/v1/${faction}.json`, () => ({ items: {} }));
}

export interface RefreshForeverEconomyOptions {
  recipes: Parameters<typeof cookingProducts>[0];
  staticData: Parameters<typeof cookingProducts>[1];
  stores: Record<(typeof FE_FACTIONS)[number], DocStore<ForeverEconomyDoc>>;
  fetcher?: Fetcher;
  now: () => number;
  fetchItem?: typeof fetchSoldPerDay;
  pause?: (ms: number) => Promise<void>;
}

/** Refreshes no more than eight pages per cron call; requests are serial and spaced by one second. */
export async function refreshForeverEconomy(options: RefreshForeverEconomyOptions): Promise<{ tried: number; updated: number; failed: number }> {
  const ids = [...cookingProducts(options.recipes, options.staticData)].sort((a, b) => a - b);
  const docs = {} as Record<(typeof FE_FACTIONS)[number], ForeverEconomyDoc>;
  for (const faction of FE_FACTIONS) {
    const read = await options.stores[faction].read();
    docs[faction] = read.state;
  }
  const now = options.now();
  const pending: { faction: (typeof FE_FACTIONS)[number]; id: number }[] = [];
  for (const id of ids) {
    for (const faction of FE_FACTIONS) {
      const old = docs[faction].items[String(id)];
      if (old && now - old.at < FE_REFRESH_AGE) continue;
      if (old?.failedAt && now - old.failedAt < FE_FAILURE_BACKOFF) continue;
      if (old?.attemptAt && now - old.attemptAt < FE_FAILURE_BACKOFF) continue;
      pending.push({ faction, id });
    }
  }
  let updated = 0;
  let failed = 0;
  const fetchItem = options.fetchItem ?? fetchSoldPerDay;
  let tried = 0;
  for (const target of pending) {
    if (tried >= FE_BATCH_SIZE) break;
    const old = docs[target.faction].items[String(target.id)];
    let reserved = false;
    try {
      const reservation = await updateDoc(options.stores[target.faction], (doc) => {
        const current = doc.items[String(target.id)];
        if ((current && now - current.at < FE_REFRESH_AGE) ||
            (current?.failedAt && now - current.failedAt < FE_FAILURE_BACKOFF) ||
            (current?.attemptAt && now - current.attemptAt < FE_FAILURE_BACKOFF)) return false;
        doc.items[String(target.id)] = { ...(current ?? { perDay: 0, week: null, at: 0 }), attemptAt: now };
        return true;
      }, 5, 0);
      reserved = reservation.result;
    } catch {
      // Another overlapping cron run may have won the reservation.
    }
    if (!reserved) continue;
    if (tried > 0) await (options.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(1000);
    tried++;
    let value: SoldPerDay | null = null;
    try { value = await fetchItem(options.fetcher ?? fetch, target.faction, target.id); } catch { /* Treat throws as a failed page read. */ }
    await updateDoc(options.stores[target.faction], (doc) => {
      const current = doc.items[String(target.id)] ?? old ?? { perDay: 0, week: null, at: 0 };
      if (value) {
        doc.items[String(target.id)] = { ...value, at: now };
        updated++;
      } else {
        doc.items[String(target.id)] = { ...current, failedAt: now, attemptAt: now };
        failed++;
      }
    }, 5, 0);
  }
  return { tried, updated, failed };
}

export async function foreverEconomyFor(faction: Faction, now: number): Promise<ForeverEconomyPublic | null> {
  if (faction !== 'alliance' && faction !== 'horde') return null;
  try {
    const { state } = await foreverEconomyStore(faction).read();
    return publicForeverEconomy(state, now);
  } catch {
    return null;
  }
}

export function publicForeverEconomy(doc: ForeverEconomyDoc, now: number): ForeverEconomyPublic {
  const items: ForeverEconomyPublic['items'] = {};
  for (const [id, item] of Object.entries(doc.items)) {
    const age = now - item.at;
    if (item.perDay >= 0 && age >= 0 && age <= FE_MAX_AGE) items[id] = { perDay: item.perDay, at: item.at };
  }
  return { source: 'forever-economy', items };
}
