import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkBearer,
  checkLogin,
  createSession,
  hashPassword,
  safeEqual,
  SESSION_TTL_SECONDS,
  sessionCookie,
  sessionUser,
  verifyPassword,
  type AuthEnv,
} from '../server/auth.js';
import { loginBlocked, MAX_PER_IP, recordFailure, recordSuccess, type CounterStore } from '../server/ratelimit.js';

const FAST = { N: 1024, r: 8, p: 1 };
const SALT = Buffer.alloc(16, 7);
const NOW = 1_800_000_000;
const env: AuthEnv = {
  user: 'Dueño',
  passwordHash: hashPassword('correcto-caballo-bateria', SALT, FAST),
  sessionSecret: 's'.repeat(40),
  syncToken: 't'.repeat(43),
};

describe('password', () => {
  it('verifies the right password and rejects others', () => {
    expect(verifyPassword('correcto-caballo-bateria', env.passwordHash!)).toBe(true);
    expect(verifyPassword('incorrecto', env.passwordHash!)).toBe(false);
    expect(verifyPassword('correcto-caballo-bateria', 'scrypt$garbage')).toBe(false);
  });

  it('checkLogin: user is case-insensitive, bad password or user fail, missing config is reported', () => {
    expect(checkLogin('dueño', 'correcto-caballo-bateria', env)).toBe('ok');
    expect(checkLogin('Dueño', 'nope', env)).toBe('bad');
    expect(checkLogin('otro', 'correcto-caballo-bateria', env)).toBe('bad');
    expect(checkLogin('Dueño', 'x', { ...env, passwordHash: undefined })).toBe('unconfigured');
    expect(checkLogin('Dueño', 'x', { ...env, sessionSecret: 'short' })).toBe('unconfigured');
  });

  it('the hash script produces a hash the server accepts', () => {
    const script = fileURLToPath(new URL('../scripts/hash-password.mjs', import.meta.url));
    const out = execFileSync(process.execPath, [script], { input: 'una-clave-larga\n' }).toString().trim();
    expect(out).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(verifyPassword('una-clave-larga', out)).toBe(true);
    expect(verifyPassword('otra', out)).toBe(false);
  });
});

describe('sync token', () => {
  it('accepts only the exact bearer token', () => {
    expect(checkBearer(`Bearer ${env.syncToken}`, env)).toBe(true);
    expect(checkBearer(`Bearer ${env.syncToken}x`, env)).toBe(false);
    expect(checkBearer(env.syncToken!, env)).toBe(false);
    expect(checkBearer(null, env)).toBe(false);
  });

  it('refuses everything when the token is missing or too short', () => {
    expect(checkBearer('Bearer short', { ...env, syncToken: 'short' })).toBe(false);
    expect(checkBearer('Bearer ', { ...env, syncToken: '' })).toBe(false);
  });

  it('safeEqual compares exactly', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});

describe('session', () => {
  const cookie = (value: string) => `other=1; cf_session=${value}`;

  it('round-trips a signed session until it expires', () => {
    const value = createSession('Dueño', env, NOW);
    expect(sessionUser(cookie(value), env, NOW + 10)).toBe('Dueño');
    expect(sessionUser(cookie(value), env, NOW + SESSION_TTL_SECONDS + 1)).toBeNull();
  });

  it('rejects tampered, foreign or post-password-change sessions', () => {
    const value = createSession('Dueño', env, NOW);
    const [payload] = value.split('.');
    const forged = Buffer.from(JSON.stringify({ u: 'Dueño', exp: NOW + 10 ** 9 })).toString('base64url');
    expect(sessionUser(cookie(`${forged}.${value.split('.')[1]}`), env, NOW)).toBeNull();
    expect(sessionUser(cookie(`${payload}.AAAA`), env, NOW)).toBeNull();
    expect(sessionUser(cookie(value), { ...env, sessionSecret: 'x'.repeat(40) }, NOW)).toBeNull();
    expect(sessionUser(cookie(value), { ...env, passwordHash: hashPassword('nueva-clave-1234', SALT, FAST) }, NOW)).toBeNull();
    expect(sessionUser(null, env, NOW)).toBeNull();
  });

  it('sets an httpOnly, Secure, SameSite=Lax cookie', () => {
    const header = sessionCookie('v');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/');
  });
});

describe('login rate limit', () => {
  function memoryCounters(): CounterStore {
    const m = new Map<string, { count: number; reset: number }>();
    return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };
  }

  it('blocks an IP after 5 failures for the window, other IPs keep going', async () => {
    const store = memoryCounters();
    for (let i = 0; i < MAX_PER_IP; i++) {
      expect(await loginBlocked(store, '1.1.1.1', NOW)).toBe(0);
      await recordFailure(store, '1.1.1.1', NOW);
    }
    expect(await loginBlocked(store, '1.1.1.1', NOW)).toBeGreaterThan(0);
    expect(await loginBlocked(store, '2.2.2.2', NOW)).toBe(0);
    expect(await loginBlocked(store, '1.1.1.1', NOW + 15 * 60 + 1)).toBe(0);
  });

  it('a success clears the IP counter', async () => {
    const store = memoryCounters();
    await recordFailure(store, '1.1.1.1', NOW);
    await recordSuccess(store, '1.1.1.1', NOW);
    for (let i = 0; i < MAX_PER_IP - 1; i++) await recordFailure(store, '1.1.1.1', NOW + 2);
    expect(await loginBlocked(store, '1.1.1.1', NOW + 2)).toBe(0);
  });
});
