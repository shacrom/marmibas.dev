/**
 * GET /api/data?region=eu&ruleset=pvp&faction=alliance
 *
 * Cooking recipes plus the prices of their items in one auction house, served from the
 * server cache. Umbral is only contacted when the cache is stale (see server/umbral.ts).
 */
import { buildPayload, parseQuery, relevantIds } from '../server/umbral.js';
import { resolveMissingNames } from '../server/names.js';
import { ownSalesFor } from '../server/sales.js';
import { STATIC_DATA } from '../src/data/static-data.js';

export async function GET(request: Request): Promise<Response> {
  const query = parseQuery(new URL(request.url).searchParams);
  try {
    const payload = await buildPayload(query);
    payload.extraNames = await resolveMissingNames(relevantIds(payload.recipes), STATIC_DATA.items);
    // Our own sold-per-day estimate (derived numbers only); absent without Blizzard credentials.
    const own = await ownSalesFor(payload.house);
    if (own) payload.ownSales = own;
    return Response.json(payload, {
      headers: {
        'Cache-Control': 'public, max-age=60, s-maxage=120, stale-while-revalidate=600',
        'X-Robots-Tag': 'noindex',
      },
    });
  } catch (err) {
    console.error('data', query, err instanceof Error ? err.message : err);
    return Response.json(
      { error: 'No se pudieron leer los precios de Umbral Market. Prueba en unos minutos.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
