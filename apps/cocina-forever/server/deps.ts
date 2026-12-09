/** Production dependencies of the private API routes. */
import { authEnv } from './auth.js';
import { blizzardEnv } from './blizzard.js';
import { blobSalesStores } from './sales.js';
import { recordHistory } from './history.js';
import { emptyLimits } from './ratelimit.js';
import { defaultDeps, type Deps } from './routes.js';
import { blobDoc, stateStore } from './store.js';
import { getRecipes } from './umbral.js';

let deps: Deps | null = null;
const limits = blobDoc(process.env.COCINA_LIMITS_BLOB_PATH || 'ratelimit/login.json', emptyLimits);

export function apiDeps(): Deps {
  deps ??= defaultDeps({
    env: () => authEnv(),
    store: stateStore,
    limits: () => limits,
    recipes: () => getRecipes(),
    history: (r) => recordHistory(r),
    sales: () => (blizzardEnv() ? blobSalesStores : null),
  });
  return deps;
}
