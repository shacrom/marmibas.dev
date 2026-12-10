import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { hashPassword, type AuthEnv } from '../server/auth.js';
import { defaultDeps, login, logout, me, meData, meSettings, syncUpload, type Deps } from '../server/routes.js';
import { DEFAULT_OWNER_SETTINGS } from '../server/settings.js';
import { memoryStore, StoreConflict, strongEtag, updateState, type StateStore } from '../server/store.js';

const NOW = 1_800_000_000;
const TOKEN = 'k'.repeat(43);
const DAY0 = Date.UTC(2020, 0, 1) / 1000;
const env: AuthEnv = {
  user: 'owner',
  passwordHash: hashPassword('una-clave-larga', Buffer.alloc(16, 1), { N: 2 ** 14, r: 8, p: 1 }),
  sessionSecret: 'z'.repeat(40),
  syncToken: TOKEN,
};

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64');

function deps(store: StateStore = memoryStore(), extra: Partial<Deps> = {}): Deps {
  return defaultDeps({
    env: () => env,
    store: () => store,
    now: () => NOW,
    ...extra,
  });
}

function upload(body: unknown, opts: { token?: string; gzip?: boolean; type?: string } = {}): Request {
  const json = JSON.stringify(body);
  const gzip = opts.gzip ?? true;
  return new Request('https://wow.test/api/sync', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${opts.token ?? TOKEN}`,
      'content-type': opts.type ?? (gzip ? 'application/gzip' : 'application/json'),
    },
    body: gzip ? gzipSync(json) : json,
  });
}

const libroFile = (sales: string) =>
  `LibroDeSubastaDB = { ["ventas"] = { ${sales} }, ["personajes"] = { ["Ana-X"] = { ["faccion"] = "Alliance" } } }`;
const sale = (uid: string, t: number) =>
  `{ ["pj"] = "Ana-X", ["t"] = ${t}, ["id"] = 2680, ["cant"] = 2, ["bruto"] = 100, ["comision"] = 5, ["neto"] = 95, ["uid"] = "${uid}" },`;

function files(...list: Record<string, unknown>[]) {
  return { v: 1, host: 'mac', day0: DAY0, files: list };
}
const libro = (text: string, mtime = NOW - 100) => ({ kind: 'libro', account: 'ACC', mtime, data: b64(text) });

describe('POST /api/sync auth and validation', () => {
  it('rejects a bad, missing or unconfigured token', async () => {
    const body = files(libro(libroFile(sale('a', 1))));
    expect((await syncUpload(upload(body, { token: 'x'.repeat(43) }), deps())).status).toBe(401);
    const noAuth = new Request('https://wow.test/api/sync', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect((await syncUpload(noAuth, deps())).status).toBe(401);
    const unconfigured = deps(memoryStore(), { env: () => ({ ...env, syncToken: undefined }) });
    expect((await syncUpload(upload(body), unconfigured)).status).toBe(503);
  });

  it('rejects unknown fields, bad content type and oversize bodies', async () => {
    const d = deps();
    expect((await syncUpload(upload({ ...files(libro('x')), extra: 1 }), d)).status).toBe(400);
    expect((await syncUpload(upload(files({ ...libro('x'), path: '/etc' })), d)).status).toBe(400);
    expect((await syncUpload(upload(files({ ...libro('x'), kind: 'bagbrother' })), d)).status).toBe(400);
    const proto = { kind: 'craftprofit', account: 'ACC', realm: 'R', character: '__proto__', mtime: NOW - 5, data: b64('x') };
    expect((await syncUpload(upload(files(proto)), d)).status).toBe(400);
    expect((await syncUpload(upload(files(libro('x')), { type: 'text/plain' }), d)).status).toBe(415);
    const big = new Request('https://wow.test/api/sync', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/gzip', 'content-length': String(5 * 1024 * 1024) },
      body: 'x',
    });
    expect((await syncUpload(big, d)).status).toBe(413);
  });
});

describe('POST /api/sync stores what the page needs', () => {
  it('stores recipes per character and the merged libro; ignores legacy Auctionator uploads', async () => {
    const store = memoryStore();
    const body = files(
      { kind: 'craftprofit', account: 'ACC', realm: 'Reino', character: 'Ana', mtime: NOW - 50, data: b64(fixture('CraftProfit.lua')) },
      { kind: 'auctionator', account: 'ACC', mtime: NOW - 40, data: b64('ignored legacy payload') },
      libro(libroFile(sale('u1', NOW - 500) + sale('u2', NOW - 400)))
    );
    const res = await syncUpload(upload(body), deps(store));
    const out = (await res.json()) as { ok: boolean; files: { status: string }[] };
    expect(res.status).toBe(200);
    expect(out.ok).toBe(true);
    const { state } = await store.read();
    expect(state.recipes.Ana?.known.length).toBeGreaterThan(0);
    expect(state.recipes.Ana?.realm).toBe('Reino');
    expect(state.scan).toBeNull();
    expect(state.libro?.libro.ventas).toHaveLength(2);
    expect(state.lastUpload).toEqual({ at: NOW, host: 'mac' });
    expect(JSON.stringify(state)).not.toContain('AUCTIONATOR_PRICE_DATABASE');
    expect(JSON.stringify(state)).not.toContain('recipeCache');
  });

  it('the same libro file twice adds nothing; an emptied file deletes nothing', async () => {
    const store = memoryStore();
    const d = deps(store);
    const text = libroFile(sale('u1', NOW - 500) + sale('u2', NOW - 400));
    await syncUpload(upload(files(libro(text))), d);
    await syncUpload(upload(files(libro(text))), d);
    expect((await store.read()).state.libro?.libro.ventas).toHaveLength(2);
    await syncUpload(upload(files(libro('LibroDeSubastaDB = { ["ventas"] = {} }'))), d);
    expect((await store.read()).state.libro?.libro.ventas).toHaveLength(2);
    await syncUpload(upload(files(libro(libroFile(sale('u3', NOW - 10))))), d);
    expect((await store.read()).state.libro?.libro.ventas).toHaveLength(3);
  });

  it('accepts a legacy Auctionator file but ignores it without parsing or storing it', async () => {
    const store = memoryStore();
    const history = vi.fn(async () => null);
    const d = deps(store, { history });
    const scan = { kind: 'auctionator', account: 'ACC', mtime: NOW - 10, data: b64('not valid Lua and must not be parsed') };
    const res = await syncUpload(upload(files(scan)), d);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { files: { status: string; detail: string }[] }).files[0]).toMatchObject({ status: 'updated', detail: 'archivo ignorado (cliente antiguo)' });
    expect((await store.read()).state.scan).toBeNull();
    expect(history).not.toHaveBeenCalled();
  });

  it('reports a broken file without losing the others', async () => {
    const store = memoryStore();
    const res = await syncUpload(upload(files(libro('nope = 1'), libro(libroFile(sale('u1', NOW - 5))))), deps(store));
    const out = (await res.json()) as { ok: boolean; files: { status: string }[] };
    expect(out.ok).toBe(false);
    expect(out.files.map((f) => f.status)).toEqual(['error', 'updated']);
    expect((await store.read()).state.libro?.libro.ventas).toHaveLength(1);
  });

  it('accepts plain JSON too', async () => {
    const res = await syncUpload(upload(files(libro(libroFile(sale('u1', NOW - 5)))), { gzip: false }), deps());
    expect(res.status).toBe(200);
  });
});

describe('storage adapter', () => {
  it('retries a write that lost a race, then gives up', async () => {
    const inner = memoryStore();
    let conflicts = 1;
    const flaky: StateStore = {
      read: () => inner.read(),
      write: async (s, e) => {
        if (conflicts-- > 0) throw new StoreConflict('race');
        return inner.write(s, e);
      },
    };
    await updateState(flaky, (s) => void (s.updatedAt = 5));
    expect((await inner.read()).state.updatedAt).toBe(5);
    const always: StateStore = { read: () => inner.read(), write: async () => Promise.reject(new StoreConflict('race')) };
    await expect(updateState(always, () => undefined)).rejects.toThrow(StoreConflict);
  });

  it('turns the weak ETag of a Blob read into the strong one writes compare', () => {
    expect(strongEtag('W/"abc"')).toBe('"abc"');
    expect(strongEtag('"abc"')).toBe('"abc"');
  });

  it('memory store refuses a stale etag', async () => {
    const store = memoryStore();
    const first = await store.read();
    await store.write(first.state, first.etag);
    await expect(store.write(first.state, first.etag)).rejects.toThrow(StoreConflict);
  });
});

describe('owner session routes', () => {
  const loginReq = (body: unknown, ip = '9.9.9.9') =>
    new Request('https://wow.test/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    });

  async function cookieFor(d: Deps): Promise<string> {
    const res = await login(loginReq({ user: 'owner', password: 'una-clave-larga' }), d);
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }

  it('bad password → 401, unknown field → 400, 6th attempt → 429 even with the right password', async () => {
    const d = deps();
    expect((await login(loginReq({ user: 'owner', password: 'mala' }), d)).status).toBe(401);
    expect((await login(loginReq({ user: 'owner', password: 'x', admin: true }), d)).status).toBe(400);
    for (let i = 0; i < 4; i++) await login(loginReq({ user: 'owner', password: 'mala' }), d);
    expect((await login(loginReq({ user: 'owner', password: 'una-clave-larga' }), d)).status).toBe(429);
  });

  it('a session reads synced data and saves settings; without it everything is 401', async () => {
    const store = memoryStore();
    const d = deps(store);
    await syncUpload(upload(files(libro(libroFile(sale('u1', NOW - 5))))), d);
    const anon = new Request('https://wow.test/api/me/data');
    expect((await meData(anon, d)).status).toBe(401);
    expect(me(anon, d).status).toBe(401);

    const cookie = await cookieFor(d);
    const withCookie = (url: string, init: RequestInit = {}) =>
      new Request(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
    expect(me(withCookie('https://wow.test/api/me'), d).status).toBe(200);
    const res = await meData(withCookie('https://wow.test/api/me/data'), d);
    const data = (await res.json()) as { libro: { libro: { ventas: unknown[] } }; lastUpload: { host: string } };
    expect(data.libro.libro.ventas).toHaveLength(1);
    expect(data.lastUpload.host).toBe('mac');
    const etag = res.headers.get('etag') ?? '';
    expect((await meData(withCookie('https://wow.test/api/me/data', { headers: { 'if-none-match': etag } }), d)).status).toBe(304);

    const put = (body: unknown) =>
      meSettings(
        withCookie('https://wow.test/api/me/settings', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
        d
      );
    expect((await put({ ...DEFAULT_OWNER_SETTINGS, talent: 25, budgetGold: 50 })).status).toBe(200);
    expect((await store.read()).state.settings).not.toHaveProperty('talent');
    expect((await put({ ...DEFAULT_OWNER_SETTINGS, hack: 1 })).status).toBe(400);
    expect((await put({ ...DEFAULT_OWNER_SETTINGS, talent: -1 })).status).toBe(200);
    const anonPut = new Request('https://wow.test/api/me/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(DEFAULT_OWNER_SETTINGS),
    });
    expect((await meSettings(anonPut, d)).status).toBe(401);
    expect(logout().headers.get('set-cookie')).toContain('Max-Age=0');
  });
});
