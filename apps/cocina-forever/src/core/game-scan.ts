import type { PriceContext } from './calc.js';
import type { LibroScan } from './libro.js';

const MAX_AGE = 6 * 3600;

/** Applies fresh in-game Libro prices to a copy of the owner's price context. */
export function applyScan(ctx: PriceContext, escaneo: LibroScan | null, updatedAt: number, now: number): { ctx: PriceContext; count: number } {
  if (!escaneo) return { ctx, count: 0 };
  const prices = { ...ctx.prices };
  const depth = { at: ctx.depth?.at ?? escaneo.t, items: { ...(ctx.depth?.items ?? {}) } };
  const truncated = { ...(ctx.depth?.truncated ?? {}) };
  let count = 0;
  for (const [id, item] of Object.entries(escaneo.items)) {
    if (!(item.t >= updatedAt && item.t <= now && now - item.t < MAX_AGE) || !(item.min > 0)) continue;
    const old = prices[id];
    prices[id] = old ? { ...old, minp: item.min, qty: item.q || 1 } : { name: '', icon: '', minp: item.min, qty: item.q || 1 };
    if (item.e.length) depth.items[id] = item.e.map((e) => [e.precio, e.cant]);
    else depth.items[id] = [[item.min, item.q]];
    const listed = item.e.reduce((sum, level) => sum + level.cant, 0);
    if (item.q > 0 && listed < item.q) truncated[id] = true;
    else delete truncated[id];
    count++;
  }
  return { ctx: count ? { ...ctx, prices, depth: { ...depth, ...(Object.keys(truncated).length ? { truncated } : {}) } } : ctx, count };
}
