/** Production dependencies of the private API routes. */
import { STATIC_DATA } from '../src/data/static-data.js';
import type { DataPayload } from '../src/core/types.js';
import { authEnv } from './auth.js';
import { blizzardEnv } from './blizzard.js';
import { recordHistory } from './history.js';
import { resolveMissingNames } from './names.js';
import { emptyLimits } from './ratelimit.js';
import { defaultDeps, type Deps } from './routes.js';
import { blobSalesStores, ownSalesFor, SALES_ESTIMATE_PUBLIC, snapshotPricesFor } from './sales.js';
import { blobDoc, stateStore } from './store.js';
import { trendsFor } from './trends.js';
import { foreverEconomyFor } from './forevereconomy.js';
import { buildPayload, getRecipes, relevantIds, type DataQuery } from './umbral.js';

/** Adds auction prices from our snapshot to the Umbral item metadata. */
export function withOurPrices(
  payload: DataPayload,
  snapshot: { at: number; items: Record<string, { minp: number; qty: number }> } | null
): DataPayload {
  const umbral = payload.prices;
  const prices: DataPayload['prices'] = {};
  for (const [id, p] of Object.entries(umbral)) prices[id] = { name: p.name, icon: p.icon, minp: 0, qty: 0 };
  if (snapshot) {
    payload.updated = snapshot.at;
    for (const [id, price] of Object.entries(snapshot.items)) {
      const base = prices[id];
      prices[id] = { name: base?.name ?? '', icon: base?.icon ?? '', ...price };
    }
  } else payload.updated = 0;
  payload.prices = prices;
  return payload;
}

let deps: Deps | null = null;
const limits = blobDoc(process.env.COCINA_LIMITS_BLOB_PATH || 'ratelimit/login.json', emptyLimits);

/** One house's prices plus names, depth, usual prices (and our sales estimate once public), as /api/data. */
export async function housePayload(query: DataQuery): Promise<DataPayload> {
  const payload = await buildPayload(query);
  payload.extraNames = await resolveMissingNames(relevantIds(payload.recipes), STATIC_DATA.items);
  const tracked = new Set(payload.recipes.flatMap((r) => [r.product, ...r.reagents.map(([id]) => id), ...r.taughtBy]));
  const reagentIds = new Set(payload.recipes.flatMap((r) => r.reagents.map(([id]) => id)));
  const [own, trends, snapshot, foreverEconomy] = await Promise.all([
    ownSalesFor(payload.house),
    trendsFor(payload.house, tracked),
    snapshotPricesFor(payload.house, undefined, reagentIds),
    foreverEconomyFor(query.faction, Math.floor(Date.now() / 1000)),
  ]);
  withOurPrices(payload, snapshot);
  if (own && SALES_ESTIMATE_PUBLIC) payload.ownSales = own;
  if (foreverEconomy) payload.foreverEconomy = foreverEconomy;
  if (snapshot) payload.depth = snapshot.depth;
  if (trends) payload.trends = trends;
  return payload;
}

export function apiDeps(): Deps {
  deps ??= defaultDeps({
    env: () => authEnv(),
    store: stateStore,
    limits: () => limits,
    recipes: () => getRecipes(),
    history: (r) => recordHistory(r),
    payload: housePayload,
    sales: () => (blizzardEnv() ? blobSalesStores : null),
  });
  return deps;
}
