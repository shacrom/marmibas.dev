/** GET /api/me/sales: see server/routes.ts. */
import { meSales } from '../../server/routes.js';
import { apiDeps } from '../../server/deps.js';

export async function GET(request: Request): Promise<Response> {
  return meSales(request, apiDeps());
}
