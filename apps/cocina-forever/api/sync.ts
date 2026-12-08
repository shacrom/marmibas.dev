/** POST /api/sync: see server/routes.ts. */
import { syncUpload } from '../server/routes.js';
import { apiDeps } from '../server/deps.js';

export async function POST(request: Request): Promise<Response> {
  return syncUpload(request, apiDeps());
}
