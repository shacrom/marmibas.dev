/** Production dependencies of the private API routes. */
import { authEnv } from './auth.js';
import { cacheCounters } from './ratelimit.js';
import { defaultDeps, type Deps } from './routes.js';
import { stateStore } from './store.js';
import { getRecipes } from './umbral.js';

let deps: Deps | null = null;

export function apiDeps(): Deps {
  deps ??= defaultDeps({ env: () => authEnv(), store: stateStore, counters: cacheCounters, recipes: () => getRecipes() });
  return deps;
}
