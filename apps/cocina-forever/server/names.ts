/**
 * Spanish item names and icons from Wowhead's Forever tooltip JSON. Names never change, so
 * they are cached for as long as the cache keeps them; the static snapshot covers every known
 * cooking id and this only resolves ids missing from it.
 */
import { cacheGet, cacheSet } from './cache.js';
import { USER_AGENT, type Fetcher } from './umbral.js';
import type { ItemName } from '../src/core/types.js';

const NAME_TTL_SECONDS = 365 * 24 * 60 * 60;
const MAX_LOOKUPS_PER_REQUEST = 20;
const MISS_TTL_SECONDS = 24 * 60 * 60;

export async function wowheadName(id: number, fetcher: Fetcher = fetch): Promise<ItemName | null> {
  const key = `name:es:${id}`;
  const cached = await cacheGet<ItemName>(key);
  if (cached) return cached.es ? cached : null;
  try {
    const res = await fetcher(`https://nether.wowhead.com/forever/es/tooltip/item/${id}`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    const data = res.ok ? ((await res.json()) as { name?: string; icon?: string }) : {};
    if (!data.name) {
      // Remember the miss for a day so unknown ids do not hit Wowhead on every request.
      if (res.status === 404 || res.ok) await cacheSet(key, { es: '', icon: '' }, MISS_TTL_SECONDS);
      return null;
    }
    const name: ItemName = { es: data.name, icon: data.icon ?? '' };
    await cacheSet(key, name, NAME_TTL_SECONDS);
    return name;
  } catch {
    return null;
  }
}

/** Resolves names for ids not in `known`, a few at a time. */
export async function resolveMissingNames(
  ids: Iterable<number>,
  known: Record<string, unknown>,
  fetcher: Fetcher = fetch
): Promise<Record<string, ItemName>> {
  const missing = [...new Set(ids)].filter((id) => !(id in known)).slice(0, MAX_LOOKUPS_PER_REQUEST);
  const out: Record<string, ItemName> = {};
  for (let i = 0; i < missing.length; i += 4) {
    const batch = missing.slice(i, i + 4);
    const names = await Promise.all(batch.map((id) => wowheadName(id, fetcher)));
    batch.forEach((id, k) => {
      const n = names[k];
      if (n) out[id] = n;
    });
  }
  return out;
}
