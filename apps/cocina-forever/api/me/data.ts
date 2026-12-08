/** GET /api/me/data: see server/routes.ts. */
import { meData } from '../../server/routes.js';
import { apiDeps } from '../../server/deps.js';

export async function GET(request: Request): Promise<Response> {
  return meData(request, apiDeps());
}
