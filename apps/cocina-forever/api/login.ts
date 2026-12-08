/** POST /api/login: see server/routes.ts. */
import { login } from '../server/routes.js';
import { apiDeps } from '../server/deps.js';

export async function POST(request: Request): Promise<Response> {
  return login(request, apiDeps());
}
