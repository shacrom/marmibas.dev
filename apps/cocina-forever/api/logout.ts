/** POST /api/logout: see server/routes.ts. */
import { logout } from '../server/routes.js';

export function POST(): Response {
  return logout();
}
