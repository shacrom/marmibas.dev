/** GET /api/me: see server/routes.ts. */
import { me } from '../server/routes.js';
import { apiDeps } from '../server/deps.js';

export async function GET(request: Request): Promise<Response> {
  return me(request, apiDeps());
}
