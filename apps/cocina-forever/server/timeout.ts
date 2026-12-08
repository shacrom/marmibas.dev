/**
 * Timeouts for outbound requests of the cron path. A hung request must fail fast (and be
 * logged) instead of holding the function until Vercel kills it; the next cron retries.
 */

/** Milliseconds per request kind; mutable only so tests can shorten them. */
export const TIMEOUTS = {
  umbralHouses: 20_000,
  umbralRecipes: 20_000,
  umbralItems: 60_000,
  blizzardToken: 20_000,
  blizzardAuctions: 60_000,
};

export class RequestTimeout extends Error {
  constructor(label: string, ms: number) {
    super(`${label} -> timeout after ${ms} ms`);
    this.name = 'RequestTimeout';
  }
}

/**
 * Runs `run` (fetch and body read) with an abort signal that fires after `ms`. It rejects with
 * RequestTimeout at the deadline even if the request ignores the signal.
 */
export async function withTimeout<T>(label: string, ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new RequestTimeout(label, ms);
      controller.abort(err);
      reject(err);
    }, ms);
  });
  const work = run(controller.signal);
  work.catch(() => {}); // its late rejection after the deadline is expected
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
