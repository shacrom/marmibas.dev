/** GET /api/addon: see server/routes.ts and server/addon.ts. */
import { addonData } from '../server/routes.js';
import { apiDeps } from '../server/deps.js';

export async function GET(request: Request): Promise<Response> {
  return addonData(request, apiDeps());
}
