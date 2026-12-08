/**
 * Login rate limit, shared by every function instance: one private Blob document whose writes are
 * compare-and-swap (ETag), so each attempt is reserved atomically before the password is checked.
 *
 * Per IP only (no global cap, which would let anyone lock the owner out): the first 5 attempts
 * are free, then every attempt locks that IP for 1, 2, 4… minutes, at most 1 hour. A successful
 * login clears the IP; an IP with no attempt for a day is forgotten.
 */
import { updateDoc, type DocStore } from './store.js';

export const FREE_ATTEMPTS = 5;
export const BASE_LOCK_SECONDS = 60;
export const MAX_LOCK_SECONDS = 3600;
export const FORGET_SECONDS = 24 * 3600;
export const MAX_TRACKED_IPS = 2000;

interface IpEntry {
  /** Attempts not followed by a successful login. */
  attempts: number;
  /** Locked until (unix seconds). */
  until: number;
  last: number;
}

export interface LoginLimits {
  version: 1;
  ips: Record<string, IpEntry>;
}

export type LimitStore = DocStore<LoginLimits>;

export function emptyLimits(): LoginLimits {
  return { version: 1, ips: {} };
}

/** Lock after the n-th attempt: none for the first 5, then 1, 2, 4… minutes, at most 1 hour. */
export function lockSeconds(attempts: number): number {
  if (attempts < FREE_ATTEMPTS) return 0;
  return Math.min(MAX_LOCK_SECONDS, BASE_LOCK_SECONDS * 2 ** Math.min(attempts - FREE_ATTEMPTS, 16));
}

function prune(limits: LoginLimits, now: number): void {
  const ips = Object.create(null) as Record<string, IpEntry>;
  const kept = Object.entries(limits.ips ?? {})
    .filter(([, e]) => e.until > now || now - e.last < FORGET_SECONDS)
    .sort((a, b) => b[1].last - a[1].last)
    .slice(0, MAX_TRACKED_IPS);
  for (const [ip, e] of kept) ips[ip] = e;
  limits.ips = ips;
}

/**
 * Reserves one login attempt for `ip`. Returns 0 when the attempt may go ahead, else the seconds
 * to wait. Concurrent requests serialize on the document, so a burst gets no extra attempts.
 */
export async function reserveAttempt(store: LimitStore, ip: string, now: number): Promise<number> {
  const { result } = await updateDoc(
    store,
    (limits) => {
      prune(limits, now);
      const entry = limits.ips[ip] ?? { attempts: 0, until: 0, last: 0 };
      if (entry.until > now) return entry.until - now;
      entry.attempts++;
      entry.last = now;
      entry.until = now + lockSeconds(entry.attempts);
      limits.ips[ip] = entry;
      return 0;
    },
    10,
    20
  );
  return result;
}

/** A successful login: the IP starts again from zero. */
export async function clearAttempts(store: LimitStore, ip: string, now: number): Promise<void> {
  await updateDoc(
    store,
    (limits) => {
      prune(limits, now);
      delete limits.ips[ip];
    },
    10,
    20
  );
}
