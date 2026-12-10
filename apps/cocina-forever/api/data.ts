/**
 * GET /api/data?region=eu&ruleset=pvp&faction=alliance
 *
 * Cooking recipes plus the prices of their items in one auction house, served from the
 * server cache. Umbral is only contacted when the cache is stale (see server/umbral.ts).
 * Our own derived numbers (units per price, usual prices) are added by housePayload
 * (server/deps.ts), shared with GET /api/addon.
 */
import { parseQuery } from '../server/umbral.js';
import { housePayload } from '../server/deps.js';

export async function GET(request: Request): Promise<Response> {
  const query = parseQuery(new URL(request.url).searchParams);
  try {
    const payload = await housePayload(query);
    return Response.json(payload, {
      headers: {
        'Cache-Control': 'public, max-age=60, s-maxage=120, stale-while-revalidate=600',
        'X-Robots-Tag': 'noindex',
      },
    });
  } catch (err) {
    console.error('data', query, err instanceof Error ? err.message : err);
    return Response.json(
      { error: 'No se pudieron leer los datos de recetas y ventas/día. Prueba en unos minutos.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
