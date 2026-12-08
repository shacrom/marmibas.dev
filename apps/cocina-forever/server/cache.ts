/**
 * Two-level server cache: the warm instance's memory first, then Vercel Runtime Cache, which
 * every function in the region shares (the cron writes, the page's endpoint reads). Runtime
 * Cache is best effort: any failure falls back to memory only.
 */
import { getCache } from '@vercel/functions';

interface Entry<T> {
  value: T;
  expires: number;
}

const memory = new Map<string, Entry<unknown>>();

function runtime() {
  try {
    return getCache({ namespace: 'cocina-forever' });
  } catch {
    return null;
  }
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const hit = memory.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  try {
    const value = (await runtime()?.get(key)) as T | null | undefined;
    if (value !== null && value !== undefined) {
      memory.set(key, { value, expires: Date.now() + 60_000 });
      return value;
    }
  } catch {
    // Runtime Cache unavailable: memory only.
  }
  return null;
}

/** Stores a value; `ttlSeconds` bounds both levels. */
export async function cacheSet<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
  memory.set(key, { value, expires: Date.now() + ttlSeconds * 1000 });
  try {
    await runtime()?.set(key, value, { ttl: ttlSeconds, tags: ['cocina-forever'] });
  } catch {
    // Runtime Cache unavailable: memory only.
  }
}

/** Test helper. */
export function clearMemoryCache(): void {
  memory.clear();
}
