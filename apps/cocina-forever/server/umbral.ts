/**
 * Umbral Market client and the "only download when Blizzard publishes" refresh logic.
 *
 * Rules kept (https://umbralmarket.com/forever/developers.txt):
 *  - User-Agent names the tool.
 *  - /houses (small) is polled at most every 15 minutes per region.
 *  - /items (whole house, ~0.5 MB gzipped) is downloaded only when that house's `updated`
 *    (Blizzard's publish time) changes, so at most once per house per publish (~hourly).
 *  - The page shows computed results with the credit link; we only keep the cooking items.
 */
import { cacheGet, cacheSet } from './cache.js';
import { TIMEOUTS, withTimeout } from './timeout.js';
import type { DataPayload, Faction, HouseSet, ItemPrice, Recipe } from '../src/core/types.js';

export const UMBRAL_API = 'https://umbralmarket.com/api/forever/v1';
export const USER_AGENT = 'CocinaForever (marmibas.dev)';
export const HOUSES_TTL_SECONDS = 15 * 60;
export const RECIPES_TTL_SECONDS = 24 * 60 * 60;
/** House snapshots stay valid until a newer `updated` replaces them; keep them a day at most. */
export const HOUSE_TTL_SECONDS = 24 * 60 * 60;
export const OVEN_ITEM_ID = 279982;

export type Fetcher = typeof fetch;

export interface HousesInfo {
  region: string;
  defaultSet: string;
  credit: string;
  home: string;
  sets: HouseSet[];
  fetchedAt: number;
}

export interface HouseSnapshot {
  set: string;
  label: string;
  faction: Faction;
  house: number;
  updated: number;
  scanned: number;
  fetchedAt: number;
  itemUrl: string;
  prices: Record<string, ItemPrice>;
}

const now = () => Math.floor(Date.now() / 1000);

async function getJson(fetcher: Fetcher, path: string, timeoutMs: number): Promise<Record<string, unknown>> {
  return withTimeout(`Umbral ${path.split('?')[0]}`, timeoutMs, async (signal) => {
    const res = await fetcher(`${UMBRAL_API}${path}`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', 'Accept-Encoding': 'gzip' },
      signal,
    });
    if (!res.ok) throw new Error(`Umbral ${path} -> HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  });
}

export function parseHouses(raw: Record<string, unknown>, region: string): HousesInfo {
  const sets = (Array.isArray(raw.sets) ? raw.sets : []) as Record<string, unknown>[];
  return {
    region,
    defaultSet: String(raw.default_set ?? ''),
    credit: String(raw.credit ?? 'Data by Umbral Market'),
    home: String(raw.home ?? 'https://umbralmarket.com/forever'),
    fetchedAt: now(),
    sets: sets.map((s) => ({
      set: String(s.set),
      ruleset: s.ruleset === null || s.ruleset === undefined ? null : String(s.ruleset),
      label: String(s.label ?? s.set),
      empty: Boolean(s.empty),
      houses: s.houses as HouseSet['houses'],
      updated: Number(s.updated ?? 0),
    })),
  };
}

/** Cached /houses of a region, refreshed when older than 15 minutes. */
export async function getHouses(region: string, fetcher: Fetcher = fetch, force = false): Promise<HousesInfo> {
  const key = `houses:${region}`;
  const cached = await cacheGet<HousesInfo>(key);
  if (cached && !force && now() - cached.fetchedAt < HOUSES_TTL_SECONDS) return cached;
  try {
    const fresh = parseHouses(await getJson(fetcher, `/houses?region=${region}`, TIMEOUTS.umbralHouses), region);
    await cacheSet(key, fresh, HOUSE_TTL_SECONDS);
    return fresh;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

/** Picks the set by its ruleset slug (pvp, normal, rp, rppvp). Letters are never hardcoded. */
export function findSet(houses: HousesInfo, ruleset: string): HouseSet | undefined {
  return houses.sets.find((s) => s.ruleset === ruleset && !s.empty);
}

export function parseRecipes(raw: Record<string, unknown>): Recipe[] {
  const list = (Array.isArray(raw.recipes) ? raw.recipes : []) as Record<string, unknown>[];
  return list
    .filter((r) => typeof r.product === 'number')
    .map((r) => ({
      recipe: typeof r.recipe === 'number' ? r.recipe : null,
      spell: Number(r.spell),
      name: String(r.name ?? ''),
      product: r.product as number,
      qty: Number(r.qty ?? 1),
      reagents: (r.reagents as [number, number][]) ?? [],
      taughtBy: (r.taught_by as number[]) ?? [],
      skill: typeof r.skill === 'number' ? r.skill : null,
    }));
}

export async function getRecipes(fetcher: Fetcher = fetch): Promise<Recipe[]> {
  const key = 'recipes:cooking';
  const cached = await cacheGet<{ recipes: Recipe[]; fetchedAt: number }>(key);
  if (cached && now() - cached.fetchedAt < RECIPES_TTL_SECONDS) return cached.recipes;
  try {
    const recipes = parseRecipes(await getJson(fetcher, '/recipes?profession=cooking', TIMEOUTS.umbralRecipes));
    await cacheSet(key, { recipes, fetchedAt: now() }, 7 * RECIPES_TTL_SECONDS);
    return recipes;
  } catch (err) {
    if (cached) return cached.recipes;
    throw err;
  }
}

/** Ids we keep from a house: every cooking product and reagent, plus the Iron Oven. */
export function relevantIds(recipes: Recipe[]): Set<number> {
  const ids = new Set<number>([OVEN_ITEM_ID]);
  for (const r of recipes) {
    ids.add(r.product);
    for (const [id] of r.reagents) ids.add(id);
    for (const id of r.taughtBy) ids.add(id);
  }
  return ids;
}

/** Keeps the plain variant (bkey "") of the relevant ids from an /items answer. */
export function trimItems(raw: Record<string, unknown>, ids: Set<number>): Record<string, ItemPrice> {
  const fields = (raw.fields as string[]) ?? [];
  const col = (name: string) => fields.indexOf(name);
  const c = {
    id: col('id'),
    bkey: col('bkey'),
    name: col('name'),
    icon: col('icon'),
    minp: col('minp'),
    mkt: col('mkt'),
    qty: col('qty'),
    spd: col('sold_per_day'),
    avg: col('avg_sale'),
  };
  const out: Record<string, ItemPrice> = {};
  for (const row of (raw.rows as unknown[][]) ?? []) {
    const id = Number(row[c.id]);
    if (!ids.has(id) || (row[c.bkey] ?? '') !== '') continue;
    out[id] = {
      name: String(row[c.name] ?? ''),
      icon: String(row[c.icon] ?? ''),
      minp: Number(row[c.minp] ?? 0),
      mkt: Number(row[c.mkt] ?? 0),
      qty: Number(row[c.qty] ?? 0),
      spd: Number(row[c.spd] ?? 0),
      avg: Number(row[c.avg] ?? 0),
    };
  }
  return out;
}

/**
 * Returns the house snapshot, downloading /items only when the cached copy's `updated`
 * differs from what /houses reports.
 */
export async function getHouseSnapshot(
  region: string,
  set: HouseSet,
  faction: Faction,
  recipes: Recipe[],
  fetcher: Fetcher = fetch
): Promise<{ snapshot: HouseSnapshot; downloaded: boolean }> {
  const key = `house:${region}:${set.set}:${faction}`;
  const cached = await cacheGet<HouseSnapshot>(key);
  if (cached && cached.updated >= set.updated) return { snapshot: cached, downloaded: false };
  try {
    const raw = await getJson(fetcher, `/items?region=${region}&set=${set.set}&faction=${faction}`, TIMEOUTS.umbralItems);
    const snapshot: HouseSnapshot = {
      set: set.set,
      label: String(raw.label ?? set.label),
      faction,
      house: Number(raw.house ?? set.houses[faction]),
      updated: Number(raw.ts ?? set.updated),
      scanned: Number(raw.scanned ?? 0),
      fetchedAt: now(),
      itemUrl: String(raw.item_url ?? 'https://umbralmarket.com/forever/item/{id}'),
      prices: trimItems(raw, relevantIds(recipes)),
    };
    await cacheSet(key, snapshot, HOUSE_TTL_SECONDS);
    return { snapshot, downloaded: true };
  } catch (err) {
    if (cached) return { snapshot: cached, downloaded: false };
    throw err;
  }
}

export const REGIONS = ['eu', 'us'] as const;
export const FACTIONS: Faction[] = ['alliance', 'horde', 'neutral'];

export interface DataQuery {
  region: string;
  ruleset: string;
  faction: Faction;
}

export function parseQuery(params: URLSearchParams): DataQuery {
  const region = params.get('region') === 'us' ? 'us' : 'eu';
  const ruleset = /^[a-z]{2,10}$/.test(params.get('ruleset') ?? '') ? (params.get('ruleset') as string) : 'pvp';
  const f = params.get('faction') as Faction;
  return { region, ruleset, faction: FACTIONS.includes(f) ? f : 'alliance' };
}

/** Everything the page needs for one house. */
export async function buildPayload(q: DataQuery, fetcher: Fetcher = fetch): Promise<DataPayload> {
  const [houses, recipes] = await Promise.all([getHouses(q.region, fetcher), getRecipes(fetcher)]);
  const set = findSet(houses, q.ruleset) ?? houses.sets.find((s) => s.set === houses.defaultSet && !s.empty);
  if (!set) throw new Error(`No hay casa de subastas para ${q.region}/${q.ruleset}`);
  const { snapshot } = await getHouseSnapshot(q.region, set, q.faction, recipes, fetcher);
  return {
    source: {
      name: 'Umbral Market',
      home: houses.home,
      credit: houses.credit,
      itemUrl: snapshot.itemUrl,
    },
    region: q.region,
    sets: houses.sets,
    set: set.set,
    label: snapshot.label,
    ruleset: set.ruleset,
    faction: q.faction,
    house: snapshot.house,
    updated: snapshot.updated,
    scanned: snapshot.scanned,
    fetchedAt: snapshot.fetchedAt,
    recipes,
    prices: snapshot.prices,
    extraNames: {},
  };
}
