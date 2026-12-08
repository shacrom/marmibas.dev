/**
 * Login rate limit: at most 5 failed attempts per IP and 30 overall per 15 minutes. Counters
 * live in the shared Runtime Cache (memory when it is unavailable), see server/cache.ts.
 */
import { cacheGet, cacheSet } from './cache.js';

export const WINDOW_SECONDS = 15 * 60;
export const MAX_PER_IP = 5;
export const MAX_GLOBAL = 30;

interface Counter {
  count: number;
  reset: number;
}

export interface CounterStore {
  get(key: string): Promise<Counter | null>;
  set(key: string, value: Counter, ttlSeconds: number): Promise<void>;
}

export const cacheCounters: CounterStore = {
  get: (key) => cacheGet<Counter>(key),
  set: (key, value, ttl) => cacheSet(key, value, ttl),
};

const keys = (ip: string) => [`login:ip:${ip}`, 'login:all'];

async function current(store: CounterStore, key: string, now: number): Promise<Counter> {
  const c = await store.get(key);
  return c && c.reset > now ? c : { count: 0, reset: now + WINDOW_SECONDS };
}

/** Seconds to wait before trying again, or 0 when a login attempt is allowed. */
export async function loginBlocked(store: CounterStore, ip: string, now: number): Promise<number> {
  const [ipKey, allKey] = keys(ip) as [string, string];
  const [byIp, all] = await Promise.all([current(store, ipKey, now), current(store, allKey, now)]);
  if (byIp.count >= MAX_PER_IP) return byIp.reset - now;
  if (all.count >= MAX_GLOBAL) return all.reset - now;
  return 0;
}

export async function recordFailure(store: CounterStore, ip: string, now: number): Promise<void> {
  for (const key of keys(ip)) {
    const c = await current(store, key, now);
    await store.set(key, { count: c.count + 1, reset: c.reset }, Math.max(1, c.reset - now));
  }
}

export async function recordSuccess(store: CounterStore, ip: string, now: number): Promise<void> {
  const [ipKey] = keys(ip) as [string];
  await store.set(ipKey, { count: 0, reset: now }, 1);
}
