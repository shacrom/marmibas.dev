/**
 * Owner login and sync-token checks. Single fixed user: COCINA_USER and COCINA_PASSWORD_HASH
 * (scrypt, see scripts/hash-password.mjs). Sessions are a signed cookie, never stored.
 * Every secret comparison is constant time.
 */
import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'cf_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 3600;
const MIN_SECRET_LENGTH = 32;

export interface AuthEnv {
  user?: string;
  passwordHash?: string;
  sessionSecret?: string;
  syncToken?: string;
}

export function authEnv(env: NodeJS.ProcessEnv = process.env): AuthEnv {
  return {
    user: env.COCINA_USER,
    passwordHash: env.COCINA_PASSWORD_HASH,
    sessionSecret: env.COCINA_SESSION_SECRET,
    syncToken: env.COCINA_SYNC_TOKEN,
  };
}

/** Constant-time string comparison (hashes first so lengths do not leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

// ---------------------------------------------------------------- password

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export const DEFAULT_SCRYPT: ScryptParams = { N: 2 ** 15, r: 8, p: 1 };
/** Weaker hashes are refused (login reports «no configurado»). */
export const MIN_SCRYPT = { N: 2 ** 14, r: 8 };

function derive(password: string, salt: Buffer, params: ScryptParams, length: number): Buffer {
  return scryptSync(password.normalize('NFKC'), salt, length, { ...params, maxmem: 256 * params.N * params.r + 1024 * 1024 });
}

/** `scrypt$N$r$p$<salt base64url>$<hash base64url>` */
export function hashPassword(password: string, salt: Buffer, params: ScryptParams = DEFAULT_SCRYPT): string {
  const hash = derive(password, salt, params, 32);
  return ['scrypt', params.N, params.r, params.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

function parseHash(stored: string): { params: ScryptParams; salt: Buffer; hash: Buffer } | null {
  const parts = stored.trim().split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  const valid = (n: number, max: number) => Number.isInteger(n) && n > 0 && n <= max;
  if (!valid(N, 2 ** 20) || (N & (N - 1)) !== 0 || !valid(r, 32) || !valid(p, 16)) return null;
  if (N < MIN_SCRYPT.N || r < MIN_SCRYPT.r) return null;
  const salt = Buffer.from(parts[4] ?? '', 'base64url');
  const hash = Buffer.from(parts[5] ?? '', 'base64url');
  if (salt.length < 16 || hash.length < 16) return null;
  return { params: { N, r, p }, salt, hash };
}

export function verifyPassword(password: string, stored: string): boolean {
  const parsed = parseHash(stored);
  if (!parsed) return false;
  const candidate = derive(password, parsed.salt, parsed.params, parsed.hash.length);
  return timingSafeEqual(candidate, parsed.hash);
}

export type LoginCheck = 'ok' | 'bad' | 'unconfigured';

/** Checks user and password; the password hash runs even for a wrong user. */
export function checkLogin(user: string, password: string, env: AuthEnv): LoginCheck {
  if (!env.user || !env.passwordHash || !parseHash(env.passwordHash) || !sessionReady(env)) return 'unconfigured';
  const userOk = safeEqual(user.trim().toLowerCase(), env.user.trim().toLowerCase());
  const passOk = verifyPassword(password, env.passwordHash);
  return userOk && passOk ? 'ok' : 'bad';
}

// ---------------------------------------------------------------- sync token

export function syncTokenReady(env: AuthEnv): boolean {
  return (env.syncToken?.length ?? 0) >= MIN_SECRET_LENGTH;
}

/** `Authorization: Bearer <COCINA_SYNC_TOKEN>` */
export function checkBearer(header: string | null, env: AuthEnv): boolean {
  if (!syncTokenReady(env) || !header) return false;
  const match = /^Bearer ([A-Za-z0-9._~+/=-]{1,256})$/.exec(header.trim());
  return Boolean(match?.[1]) && safeEqual(match?.[1] ?? '', env.syncToken ?? '');
}

// ---------------------------------------------------------------- session

export function sessionReady(env: AuthEnv): boolean {
  return (env.sessionSecret?.length ?? 0) >= MIN_SECRET_LENGTH;
}

/** The password hash is part of the key, so changing the password ends every session. */
function sign(payload: string, env: AuthEnv): string {
  return createHmac('sha256', `${env.sessionSecret ?? ''}|${env.passwordHash ?? ''}`).update(payload).digest('base64url');
}

export function createSession(user: string, env: AuthEnv, now: number): string {
  const payload = Buffer.from(JSON.stringify({ u: user, exp: now + SESSION_TTL_SECONDS })).toString('base64url');
  return `${payload}.${sign(payload, env)}`;
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** The logged-in user of a request, or null. */
export function sessionUser(cookieHeader: string | null, env: AuthEnv, now: number): string | null {
  if (!sessionReady(env) || !env.user || !env.passwordHash) return null;
  const value = readCookie(cookieHeader, SESSION_COOKIE);
  if (!value || value.length > 1024) return null;
  const [payload, mac] = value.split('.');
  if (!payload || !mac || !safeEqual(mac, sign(payload, env))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: unknown; exp?: unknown };
    if (typeof data.u !== 'string' || typeof data.exp !== 'number' || data.exp <= now) return null;
    return safeEqual(data.u.toLowerCase(), env.user.trim().toLowerCase()) ? data.u : null;
  } catch {
    return null;
  }
}

export function sessionCookie(value: string, maxAge = SESSION_TTL_SECONDS): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookie(): string {
  return sessionCookie('', 0);
}
