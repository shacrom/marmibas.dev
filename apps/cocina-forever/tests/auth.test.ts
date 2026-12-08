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
import {
  clearAttempts,
  emptyLimits,
  FREE_ATTEMPTS,
  lockSeconds,
  MAX_LOCK_SECONDS,
  reserveAttempt,
  type LimitStore,
} from '../server/ratelimit.js';
import { memoryDoc, StoreConflict } from '../server/store.js';

const FAST = { N: 2 ** 14, r: 8, p: 1 };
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

  it('refuses weak scrypt parameters even when the password matches', () => {
    const weak = hashPassword('correcto-caballo-bateria', SALT, { N: 1024, r: 8, p: 1 });
    expect(verifyPassword('correcto-caballo-bateria', weak)).toBe(false);
    expect(checkLogin('Dueño', 'correcto-caballo-bateria', { ...env, passwordHash: weak })).toBe('unconfigured');
    const lowR = hashPassword('correcto-caballo-bateria', SALT, { N: 2 ** 14, r: 1, p: 1 });
    expect(verifyPassword('correcto-caballo-bateria', lowR)).toBe(false);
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
  /** Shared store whose read/write interleave like separate function instances. */
  function sharedStore(): LimitStore {
    const inner = memoryDoc(emptyLimits);
    return {
      read: async () => {
        await new Promise((r) => setTimeout(r, Math.random() * 3));
        return inner.read();
      },
      write: async (s, e) => {
        await new Promise((r) => setTimeout(r, Math.random() * 3));
        return inner.write(s, e);
      },
    };
  }

  it('first 5 attempts are free, then 1, 2, 4… minutes, never more than an hour', () => {
    expect([1, 4].map(lockSeconds)).toEqual([0, 0]);
    expect([5, 6, 7].map(lockSeconds)).toEqual([60, 120, 240]);
    expect(lockSeconds(50)).toBe(MAX_LOCK_SECONDS);
  });

  it('locks an IP after its free attempts, other IPs keep going, the lock expires', async () => {
    const store = memoryDoc(emptyLimits);
    for (let i = 0; i < FREE_ATTEMPTS; i++) expect(await reserveAttempt(store, '1.1.1.1', NOW)).toBe(0);
    expect(await reserveAttempt(store, '1.1.1.1', NOW)).toBe(60);
    expect(await reserveAttempt(store, '2.2.2.2', NOW)).toBe(0);
    expect(await reserveAttempt(store, '1.1.1.1', NOW + 61)).toBe(0);
    expect(await reserveAttempt(store, '1.1.1.1', NOW + 62)).toBe(119);
  });

  it('a burst of parallel attempts gets no more than the free ones (atomic reservation)', async () => {
    const store = sharedStore();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => reserveAttempt(store, '1.1.1.1', NOW).catch((e) => (e instanceof StoreConflict ? -1 : -2)))
    );
    expect(results.filter((r) => r === 0)).toHaveLength(FREE_ATTEMPTS);
    expect(results.includes(-2)).toBe(false);
  });

  it('there is no global cap: many locked IPs never block another IP (the owner)', async () => {
    const store = memoryDoc(emptyLimits);
    for (let ip = 0; ip < 40; ip++) for (let i = 0; i < 8; i++) await reserveAttempt(store, `10.0.0.${ip}`, NOW);
    expect(await reserveAttempt(store, '9.9.9.9', NOW)).toBe(0);
  });

  it('a success clears the IP, and an IP is forgotten after a day', async () => {
    const store = memoryDoc(emptyLimits);
    for (let i = 0; i < 4; i++) await reserveAttempt(store, '1.1.1.1', NOW);
    await clearAttempts(store, '1.1.1.1', NOW);
    for (let i = 0; i < FREE_ATTEMPTS; i++) expect(await reserveAttempt(store, '1.1.1.1', NOW)).toBe(0);
    expect(await reserveAttempt(store, '1.1.1.1', NOW + 2 * 86400)).toBe(0);
  });
});
