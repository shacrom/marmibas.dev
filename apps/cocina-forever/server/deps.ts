/** Production dependencies of the private API routes. */
import { STATIC_DATA } from '../src/data/static-data.js';
import type { DataPayload } from '../src/core/types.js';
import { authEnv } from './auth.js';
import { blizzardEnv } from './blizzard.js';
import { recordHistory } from './history.js';
import { resolveMissingNames } from './names.js';
import { emptyLimits } from './ratelimit.js';
import { defaultDeps, type Deps } from './routes.js';
import { blobSalesStores, depthFor, ownSalesFor, SALES_ESTIMATE_PUBLIC } from './sales.js';
import { blobDoc, stateStore } from './store.js';
import { trendsFor } from './trends.js';
import { buildPayload, getRecipes, relevantIds, type DataQuery } from './umbral.js';

let deps: Deps | null = null;
const limits = blobDoc(process.env.COCINA_LIMITS_BLOB_PATH || 'ratelimit/login.json', emptyLimits);

/** One house's prices plus names, depth, usual prices (and our sales estimate once public), as /api/data. */
export async function housePayload(query: DataQuery): Promise<DataPayload> {
  const payload = await buildPayload(query);
  payload.extraNames = await resolveMissingNames(relevantIds(payload.recipes), STATIC_DATA.items);
  const tracked = new Set(payload.recipes.flatMap((r) => [r.product, ...r.reagents.map(([id]) => id), ...r.taughtBy]));
  const [own, depth, trends] = await Promise.all([ownSalesFor(payload.house), depthFor(payload.house), trendsFor(payload.house, tracked)]);
  if (own && SALES_ESTIMATE_PUBLIC) payload.ownSales = own;
  if (depth) payload.depth = depth;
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
