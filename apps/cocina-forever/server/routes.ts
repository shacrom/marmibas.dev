/**
 * Private API handlers. Dependencies are injected so tests run them against memory stores:
 *   POST /api/sync           Bearer COCINA_SYNC_TOKEN, the PC client's upload
 *   GET  /api/addon          Bearer COCINA_SYNC_TOKEN, data for the in-game add-on (server/addon.ts)
 *   POST /api/login          {user, password} → session cookie
 *   POST /api/logout
 *   GET  /api/me             {user} or 401
 *   GET  /api/me/data        synced data for the page (session)
 *   PUT  /api/me/settings    the page's settings (session)
 */
import { STATIC_DATA } from '../src/data/static-data.js';
import type { DataPayload, Recipe, StaticData } from '../src/core/types.js';
import { buildAddonData, ownerSettings } from './addon.js';
import {
  checkBearer,
  checkLogin,
  clearSessionCookie,
  createSession,
  sessionCookie,
  sessionUser,
  syncTokenReady,
  type AuthEnv,
} from './auth.js';
import { BodyTooLarge, clientIp, error, json, mediaType, readBody } from './http.js';
import { clearAttempts, emptyLimits, reserveAttempt, type LimitStore } from './ratelimit.js';
import { scanReadings, type Reading } from './history.js';
import type { DataQuery } from './umbral.js';
import { parseSettings, SettingsError } from './settings.js';
import { memoryDoc, StoreConflict, updateState, type StateStore, type SyncedState } from './store.js';
import { applyUpload, MAX_BODY_BYTES, parseUpload, UploadError } from './sync.js';

export interface Deps {
  env: () => AuthEnv;
  store: () => StateStore;
  limits: () => LimitStore;
  now: () => number;
  recipes: () => Promise<Recipe[]>;
  staticData: StaticData;
  /** Appends price readings to the private history; must never throw. */
  history: (readings: Reading[]) => Promise<unknown>;
  /** Prices, recipes, depth and usual prices of one house, as GET /api/data serves them. */
  payload: (q: DataQuery) => Promise<DataPayload>;
}

export function defaultDeps(overrides: Partial<Deps> = {}): Deps {
  const limits = memoryDoc(emptyLimits);
  return {
    env: () => ({}),
    store: () => {
      throw new Error('no store');
    },
    limits: () => limits,
    now: () => Math.floor(Date.now() / 1000),
    recipes: async () => [],
    staticData: STATIC_DATA,
    history: async () => null,
    payload: async () => {
      throw new Error('no payload');
    },
    ...overrides,
  };
}

const MAX_SMALL_BODY = 16 * 1024;

async function readJson(request: Request): Promise<unknown> {
  if (mediaType(request) !== 'application/json') throw new UploadError('expected application/json', 415);
  const bytes = await readBody(request, MAX_SMALL_BODY);
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new UploadError('body is not JSON');
  }
}

function failure(err: unknown, where: string): Response {
  if (err instanceof BodyTooLarge) return error('Demasiado grande', 413);
  if (err instanceof UploadError) return error(err.message, err.status);
  if (err instanceof SettingsError) return error(err.message, 400);
  console.error(where, err instanceof Error ? err.message : err);
  return error('Error del servidor', 500);
}

function bearer(request: Request, deps: Deps): Response | null {
  const env = deps.env();
  if (!syncTokenReady(env)) return error('Sincronización no configurada', 503);
  if (!checkBearer(request.headers.get('authorization'), env)) {
    return error('Token no válido', 401, { 'WWW-Authenticate': 'Bearer' });
  }
  return null;
}

function session(request: Request, deps: Deps): Response | null {
  return sessionUser(request.headers.get('cookie'), deps.env(), deps.now()) ? null : error('Inicia sesión', 401);
}

// ---------------------------------------------------------------- PC client

export async function syncUpload(request: Request, deps: Deps): Promise<Response> {
  const denied = bearer(request, deps);
  if (denied) return denied;
  try {
    const type = mediaType(request);
    if (type !== 'application/gzip' && type !== 'application/json') throw new UploadError('expected application/gzip', 415);
    const bytes = await readBody(request, MAX_BODY_BYTES);
    const now = deps.now();
    const body = parseUpload(bytes, type === 'application/gzip', now);
    let recipes: Recipe[] = [];
    try {
      recipes = await deps.recipes();
    } catch {
      // Umbral unavailable: the static data still lists every cooking item.
    }
    const { state, result } = await updateState(deps.store(), (state) =>
      applyUpload(state, body, { recipes, staticData: deps.staticData, now })
    );
    const scan = state.scan;
    if (scan && result.some((r) => r.kind === 'auctionator' && r.status === 'updated')) {
      try {
        await deps.history(scanReadings(scan.realms, scan.fileTime, now));
      } catch (err) {
        console.error('sync history', err instanceof Error ? err.message : err);
      }
    }
    return json({ ok: result.every((r) => r.status !== 'error'), files: result, at: now });
  } catch (err) {
    return failure(err, 'sync');
  }
}

/** The in-game add-on's data (contract in DATOS.md of Libro de Subasta), for the PC client. */
export async function addonData(request: Request, deps: Deps): Promise<Response> {
  const denied = bearer(request, deps);
  if (denied) return denied;
  try {
    const { state } = await deps.store().read();
    const s = ownerSettings(state);
    let payload: DataPayload;
    try {
      payload = await deps.payload({ region: s.region, ruleset: s.ruleset, faction: s.faction });
    } catch (err) {
      console.error('addon payload', err instanceof Error ? err.message : err);
      return error('No se pudieron leer los precios. Prueba en unos minutos.', 502);
    }
    return json(buildAddonData({ payload, state, staticData: deps.staticData, now: deps.now() }));
  } catch (err) {
    return failure(err, 'addon');
  }
}

// ---------------------------------------------------------------- owner session

export async function login(request: Request, deps: Deps): Promise<Response> {
  const now = deps.now();
  const ip = clientIp(request);
  try {
    const raw = await readJson(request);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UploadError('expected an object');
    const body = raw as Record<string, unknown>;
    const extra = Object.keys(body).filter((k) => k !== 'user' && k !== 'password');
    if (extra.length) throw new UploadError(`unknown field ${extra[0]}`);
    const { user, password } = body;
    if (typeof user !== 'string' || typeof password !== 'string' || user.length > 64 || password.length > 256) {
      throw new UploadError('user and password required');
    }
    const env = deps.env();
    // The attempt is reserved (shared, atomic) before the password is checked.
    let wait: number;
    try {
      wait = await reserveAttempt(deps.limits(), ip, now);
    } catch (err) {
      if (!(err instanceof StoreConflict)) throw err;
      wait = 5;
    }
    if (wait > 0) return error('Demasiados intentos. Prueba más tarde.', 429, { 'Retry-After': String(wait) });
    const result = checkLogin(user, password, env);
    if (result === 'unconfigured') return error('El acceso no está configurado en el servidor.', 503);
    if (result === 'bad') return error('Usuario o contraseña incorrectos', 401);
    await clearAttempts(deps.limits(), ip, now);
    return json({ user: env.user }, 200, { 'Set-Cookie': sessionCookie(createSession(env.user ?? '', env, now)) });
  } catch (err) {
    return failure(err, 'login');
  }
}

export function logout(): Response {
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
}

export function me(request: Request, deps: Deps): Response {
  const user = sessionUser(request.headers.get('cookie'), deps.env(), deps.now());
  return user ? json({ user }) : error('Inicia sesión', 401);
}

/** What the page shows when logged in. */
export function pageData(state: SyncedState) {
  return {
    lastUpload: state.lastUpload,
    recipes: state.recipes,
    scan: state.scan,
    libro: state.libro,
    settings: state.settings,
    settingsAt: state.settingsAt,
    updatedAt: state.updatedAt,
  };
}

export async function meData(request: Request, deps: Deps): Promise<Response> {
  const denied = session(request, deps);
  if (denied) return denied;
  try {
    const { state, etag } = await deps.store().read();
    const tag = `"${etag ?? 'empty'}"`;
    if (request.headers.get('if-none-match') === tag) {
      return new Response(null, { status: 304, headers: { ETag: tag, 'Cache-Control': 'private, no-store' } });
    }
    return json(pageData(state), 200, { ETag: tag });
  } catch (err) {
    return failure(err, 'me/data');
  }
}

export async function meSettings(request: Request, deps: Deps): Promise<Response> {
  const denied = session(request, deps);
  if (denied) return denied;
  try {
    const settings = parseSettings(await readJson(request));
    const now = deps.now();
    await updateState(deps.store(), (state) => {
      state.settings = settings;
      state.settingsAt = now;
    });
    return json({ ok: true, settingsAt: now });
  } catch (err) {
    return failure(err, 'me/settings');
  }
}
