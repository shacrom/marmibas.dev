/** PUT /api/me/settings: see server/routes.ts. */
import { meSettings } from '../../server/routes.js';
import { apiDeps } from '../../server/deps.js';

export async function PUT(request: Request): Promise<Response> {
  return meSettings(request, apiDeps());
}
