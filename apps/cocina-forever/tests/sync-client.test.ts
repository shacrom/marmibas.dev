import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as lib from '../sync/lib.mjs';

// The client is plain JavaScript (no build step on the gaming PCs).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { buildBodies, changedFiles, checkServer, debounce, discoverFiles, isSyncedPath, loadConfig, syncOnce } = lib as any;

let root: string;

function write(rel: string, text: string, mtime = 1_800_000_000) {
  const file = join(root, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  utimesSync(file, mtime, mtime);
  return file;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cocina-sync-'));
  write('WTF/Account/ACC/SavedVariables/Auctionator.lua', 'AUCTIONATOR_PRICE_DATABASE = {}');
  write('WTF/Account/ACC/SavedVariables/LibroDeSubasta.lua', 'LibroDeSubastaDB = {}');
  write('WTF/Account/ACC/SavedVariables/Other.lua', 'x = 1');
  write('WTF/Account/ACC/Reino/Ana/SavedVariables/CraftProfit.lua', 'CraftProfitCharDB = {}');
  write('WTF/Account/ACC/Reino/Bea/SavedVariables/craftprofit.lua', 'CraftProfitCharDB = {}');
  write('WTF/Account/ACC/Reino/Ana/SavedVariables/Auctionator.lua', 'not synced');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('file discovery', () => {
  it('finds the account files and every character CraftProfit.lua, from the install, WTF or Account folder', async () => {
    for (const start of [root, join(root, 'WTF'), join(root, 'WTF/Account')]) {
      const files = await discoverFiles(start);
      expect(files.map((f: { kind: string; character?: string }) => `${f.kind}:${f.character ?? ''}`).sort()).toEqual([
        'auctionator:',
        'craftprofit:Ana',
        'craftprofit:Bea',
        'libro:',
      ]);
    }
    const ana = (await discoverFiles(root)).find((f: { character?: string }) => f.character === 'Ana');
    expect(ana).toMatchObject({ account: 'ACC', realm: 'Reino' });
  });

  it('returns nothing for a folder without WoW files', async () => {
    expect(await discoverFiles(join(root, 'nope'))).toEqual([]);
  });

  it('only files whose mtime changed since the last upload are pending', async () => {
    const files = await discoverFiles(root);
    const libro = files.find((f: { kind: string }) => f.kind === 'libro');
    const state = { files: Object.fromEntries(files.map((f: { path: string }) => [f.path, { mtime: 1_800_000_000 }])) };
    expect(await changedFiles(files, state)).toHaveLength(0);
    utimesSync(libro.path, 1_800_000_100, 1_800_000_100);
    expect((await changedFiles(files, state)).map((f: { kind: string }) => f.kind)).toEqual(['libro']);
    expect(await changedFiles(files, state, true)).toHaveLength(4);
  });

  it('matches only the synced paths for the watcher', () => {
    expect(isSyncedPath('ACC/SavedVariables/Auctionator.lua')).toBe(true);
    expect(isSyncedPath('ACC\\SavedVariables\\LibroDeSubasta.lua')).toBe(true);
    expect(isSyncedPath('ACC/Reino/Ana/SavedVariables/CraftProfit.lua')).toBe(true);
    expect(isSyncedPath('ACC/Reino/Ana/SavedVariables/Auctionator.lua')).toBe(false);
    expect(isSyncedPath('ACC/SavedVariables/Other.lua')).toBe(false);
    expect(isSyncedPath('ACC/SavedVariables/Auctionator.lua.bak')).toBe(false);
  });
});

describe('upload bodies', () => {
  it('gzips a strict body with base64 file data and character fields only for CraftProfit', async () => {
    const files = await changedFiles(await discoverFiles(root), { files: {} });
    const bodies = await buildBodies(files, { host: 'mac', day0: 1577833200 });
    expect(bodies).toHaveLength(1);
    const body = JSON.parse(gunzipSync(bodies[0].body).toString());
    expect(Object.keys(body).sort()).toEqual(['day0', 'files', 'host', 'v']);
    const cp = body.files.find((f: { kind: string }) => f.kind === 'craftprofit');
    expect(Object.keys(cp).sort()).toEqual(['account', 'character', 'data', 'kind', 'mtime', 'realm']);
    const libro = body.files.find((f: { kind: string }) => f.kind === 'libro');
    expect(Object.keys(libro).sort()).toEqual(['account', 'data', 'kind', 'mtime']);
    expect(Buffer.from(libro.data, 'base64').toString()).toBe('LibroDeSubastaDB = {}');
  });

  it('splits into several requests when one would be too large', async () => {
    const files = await changedFiles(await discoverFiles(root), { files: {} });
    const bodies = await buildBodies(files, { host: 'mac', day0: 0, max: 50 });
    expect(bodies).toHaveLength(4);
  });
});

describe('syncOnce', () => {
  it('uploads changed files, records them and skips them next time', async () => {
    const dir = join(root, 'cfg');
    const calls: { url: string; auth: string; type: string }[] = [];
    const fetchImpl = async (url: string, init: { headers: Record<string, string>; body: Buffer }) => {
      calls.push({ url, auth: init.headers.authorization ?? '', type: init.headers['content-type'] ?? '' });
      const n = JSON.parse(gunzipSync(init.body).toString()).files.length;
      return new Response(JSON.stringify({ ok: true, files: Array.from({ length: n }, () => ({ status: 'updated', detail: 'ok' })) }));
    };
    const config = { wtf: root, server: 'https://wow.test', token: 'tok' };
    const first = await syncOnce({ config, dir, fetchImpl });
    expect(first.uploaded).toBe(4);
    expect(calls[0]).toEqual({ url: 'https://wow.test/api/sync', auth: 'Bearer tok', type: 'application/gzip' });
    const second = await syncOnce({ config, dir, fetchImpl });
    expect(second.uploaded).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('keeps files pending when the server refuses them', async () => {
    const dir = join(root, 'cfg');
    const fetchImpl = async () => new Response(JSON.stringify({ error: 'Token no válido' }), { status: 401 });
    const config = { wtf: root, server: 'https://wow.test', token: 'bad' };
    const r = await syncOnce({ config, dir, fetchImpl });
    expect(r.errors[0]).toContain('401');
    const ok = async (_u: string, init: { body: Buffer }) => {
      const n = JSON.parse(gunzipSync(init.body).toString()).files.length;
      return new Response(JSON.stringify({ files: Array.from({ length: n }, () => ({ status: 'updated', detail: 'ok' })) }));
    };
    expect((await syncOnce({ config, dir, fetchImpl: ok })).uploaded).toBe(4);
  });
});

describe('debounce', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs once after the last trigger', async () => {
    const fn = vi.fn(async () => undefined);
    const trigger = debounce(fn, 1000);
    trigger();
    await vi.advanceTimersByTimeAsync(600);
    trigger();
    await vi.advanceTimersByTimeAsync(600);
    expect(fn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a trigger during a run schedules one more run, never two at once', async () => {
    let active = 0;
    let max = 0;
    let release: () => void = () => undefined;
    const fn = vi.fn(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise<void>((r) => (release = r));
      active--;
    });
    const trigger = debounce(fn, 100);
    trigger();
    await vi.advanceTimersByTimeAsync(100);
    trigger();
    await vi.advanceTimersByTimeAsync(100);
    release();
    await vi.advanceTimersByTimeAsync(200);
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(max).toBe(1);
  });
});

describe('server URL', () => {
  it('accepts https and http only for localhost', () => {
    expect(checkServer('https://wow.marmibas.dev/')).toBe('https://wow.marmibas.dev');
    expect(checkServer('http://localhost:5181')).toBe('http://localhost:5181');
    expect(checkServer('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    expect(() => checkServer('http://wow.marmibas.dev')).toThrow(/https/);
    expect(() => checkServer('ftp://x')).toThrow(/https/);
    expect(() => checkServer('nope')).toThrow(/no válido/);
  });

  it('a config with a plain-http server is refused before any upload', async () => {
    const dir = join(root, 'cfg');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ wtf: root, server: 'http://wow.marmibas.dev', token: 't' }));
    await expect(loadConfig(dir)).rejects.toThrow(/https/);
  });
});

describe('setup', () => {
  it('asks for the token without echoing it and stores it in the config', () => {
    const home = join(root, 'home');
    const cli = fileURLToPath(new URL('../sync/cocina-sync.mjs', import.meta.url));
    const env = { ...process.env, HOME: home, USERPROFILE: home, COCINA_SYNC_TOKEN: '' };
    delete (env as Record<string, string | undefined>).COCINA_SYNC_TOKEN;
    const out = spawnSync(process.execPath, [cli, 'setup', '--wtf', root], { input: 'token-secreto-123\n', env, encoding: 'utf8' });
    expect(out.status).toBe(0);
    expect(out.stdout + out.stderr).not.toContain('token-secreto-123');
    expect(out.stdout).toContain('no se muestra');
    const config = JSON.parse(readFileSync(join(home, '.cocina-forever', 'config.json'), 'utf8'));
    expect(config.token).toBe('token-secreto-123');
    expect(config.server).toBe('https://wow.marmibas.dev');
  });

  it('refuses a plain-http server', () => {
    const home = join(root, 'home2');
    const cli = fileURLToPath(new URL('../sync/cocina-sync.mjs', import.meta.url));
    const out = spawnSync(process.execPath, [cli, 'setup', '--wtf', root, '--server', 'http://wow.marmibas.dev'], {
      input: 't\n',
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
    });
    expect(out.status).toBe(1);
    expect(out.stdout + out.stderr).toMatch(/https/);
  });
});
