import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as lib from '../sync/lib.mjs';

// The client is plain JavaScript (no build step on the gaming PCs).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { buildBodies, changedFiles, checkServer, debounce, discoverFiles, isSyncedPath, loadConfig, syncOnce } = lib as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { addonDue, addonsDir, datosLua, luaString, tocText, toLua, updateAddonData } = lib as any;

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

describe('JSON → Lua', () => {
  it('escapes strings for Lua 5.1 and keeps UTF-8 text', () => {
    expect(luaString('Té de cardo')).toBe('"Té de cardo"');
    expect(luaString('a"b\\c\nd\re\tf')).toBe('"a\\"b\\\\c\\nd\\re\\tf"');
    // Control bytes as three-digit escapes, so a following digit is not swallowed.
    expect(luaString('\u0001' + '2\u007f')).toBe('"\\0012\\127"');
    expect(luaString(']]')).toBe('"]]"');
  });

  it('writes integer keys as [n], identifiers bare, other keys quoted, and drops nil fields', () => {
    expect(toLua({ 7676: 1, n: 'x', 'end': true, 'a b': 2, '01': 3, '-5': 4, skip: null, nan: NaN, inf: Infinity })).toBe(
      '{ [-5] = 4, [7676] = 1, n = "x", ["end"] = true, ["a b"] = 2, ["01"] = 3 }'
    );
    expect(toLua([[2452, 1], [159, 1]])).toBe('{ { 2452, 1 }, { 159, 1 } }');
    expect(toLua({})).toBe('{}');
    expect(toLua(1.5)).toBe('1.5');
    expect(toLua(-0.05)).toBe('-0.05');
    expect(() => toLua([1, null])).toThrow(/huecos/);
  });

  it('is deterministic: integer keys in numeric order whatever the insertion order', () => {
    const a = toLua({ items: { 10: { n: 'b' }, 9: { n: 'a' } }, version: 1 });
    const b = toLua(JSON.parse('{"items":{"9":{"n":"a"},"10":{"n":"b"}},"version":1}'));
    expect(a).toBe(b);
    expect(a.indexOf('[9]')).toBeLessThan(a.indexOf('[10]'));
  });

  it('breaks big tables into one field per line', () => {
    const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1, { n: `plato ${i}`, ahora: i * 100 }]));
    const lua = datosLua({ version: 1, items: big });
    expect(lua.startsWith('-- ')).toBe(true);
    expect(lua).toContain('LibroDeSubastaWeb = {\n  version = 1,\n  items = {\n    [1] = { n = "plato 0", ahora = 0 },');
    expect(lua.endsWith('}\n')).toBe(true);
  });

  it('the .toc has the interface, title and Datos.lua, and no SavedVariables', () => {
    const toc = tocText('16001');
    expect(toc).toMatch(/^## Interface: 16001\n/);
    expect(toc).toContain('## Title: Libro de Subasta (datos de la web)\n');
    expect(toc).toContain('## Notes: ');
    expect(toc).toContain('## Author: Shacrom\n## IconTexture: Interface\\Icons\\INV_Misc_Book_09\n## Version: 1.0.1\n');
    expect(toc).not.toContain('SavedVariables');
    expect(toc.trim().split('\n').at(-1)).toBe('Datos.lua');
  });
});

describe('data for the game', () => {
  const sample = {
    version: 1,
    generado: 1_800_000_000,
    precios: 1_799_998_000,
    items: { 2452: { n: 'Cardoveloz', ahora: 1877 } },
    recetas: { 7676: { spell: 18160, platos: 1.5, reactivos: [[2452, 1]], horno: false, sabe: true }, 99: { spell: 1, platos: 1, reactivos: [], horno: false, sabe: false } },
  };
  const addonFolder = () => join(root, 'Interface', 'AddOns', 'LibroDeSubastaDatos');

  function server(data: unknown = sample, status = 200) {
    const calls: { url: string; auth: string }[] = [];
    const fetchImpl = async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, auth: init.headers.authorization ?? '' });
      return new Response(JSON.stringify(data), { status });
    };
    return { calls, fetchImpl };
  }

  beforeEach(() => {
    write('Interface/AddOns/LibroDeSubasta/LibroDeSubasta.toc', '## Interface: 16001\n## Title: Libro de Subasta\n');
  });

  it('finds Interface/AddOns next to WTF from any configured folder', async () => {
    const want = join(root, 'Interface', 'AddOns');
    for (const start of [root, join(root, 'WTF'), join(root, 'WTF/Account')]) expect(await addonsDir(start)).toBe(want);
    rmSync(join(root, 'Interface'), { recursive: true });
    expect(await addonsDir(root)).toBeNull();
  });

  it('downloads /api/addon with the token and writes the .toc and Datos.lua', async () => {
    const { calls, fetchImpl } = server();
    const lines: string[] = [];
    const config = { wtf: join(root, 'WTF'), server: 'https://wow.test', token: 'tok' };
    const r = await updateAddonData({ config, fetchImpl, log: (l: string) => lines.push(l) });
    expect(r).toMatchObject({ ok: true, written: true, recipes: 2, known: 1 });
    expect(calls).toEqual([{ url: 'https://wow.test/api/addon', auth: 'Bearer tok' }]);
    expect(lines).toEqual(['✓ datos para el juego: 2 recetas (1 que sabes)']);
    const toc = readFileSync(join(addonFolder(), 'LibroDeSubastaDatos.toc'), 'utf8');
    expect(toc).toMatch(/^## Interface: 16001\n/);
    const lua = readFileSync(join(addonFolder(), 'Datos.lua'), 'utf8');
    expect(lua).toContain('LibroDeSubastaWeb = {');
    expect(lua).toContain('[2452] = { n = "Cardoveloz", ahora = 1877 }');
    // No temporary files are left behind.
    expect(readdirSync(addonFolder()).sort()).toEqual(['Datos.lua', 'LibroDeSubastaDatos.toc']);
  });

  it('does not rewrite the files when only the computation time changed', async () => {
    const config = { wtf: root, server: 'https://wow.test', token: 'tok' };
    await updateAddonData({ config, fetchImpl: server().fetchImpl });
    const file = join(addonFolder(), 'Datos.lua');
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    const lines: string[] = [];
    const again = await updateAddonData({ config, fetchImpl: server({ ...sample, generado: sample.generado + 900 }).fetchImpl, log: (l: string) => lines.push(l), quiet: true });
    expect(again).toMatchObject({ ok: true, written: false });
    expect(lines).toEqual([]);
    expect(Math.floor((await import('node:fs')).statSync(file).mtimeMs / 1000)).toBe(1_700_000_000);
    const changed = await updateAddonData({ config, fetchImpl: server({ ...sample, precios: 1 }).fetchImpl, quiet: true });
    expect(changed.written).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('precios = 1,');
  });

  it('never throws: a refused token, a bad answer or no AddOns folder only log a line', async () => {
    const config = { wtf: root, server: 'https://wow.test', token: 'bad' };
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect((await updateAddonData({ config, fetchImpl: server({ error: 'Token no válido' }, 401).fetchImpl, log })).ok).toBe(false);
    expect((await updateAddonData({ config, fetchImpl: server({ nope: 1 }).fetchImpl, log })).ok).toBe(false);
    const offline = async () => {
      throw new Error('ECONNREFUSED');
    };
    expect((await updateAddonData({ config, fetchImpl: offline, log })).ok).toBe(false);
    expect(existsSync(addonFolder())).toBe(false);
    rmSync(join(root, 'Interface'), { recursive: true });
    expect((await updateAddonData({ config, fetchImpl: server().fetchImpl, log })).ok).toBe(false);
    expect(lines[0]).toBe('✗ datos para el juego: 401 Token no válido');
    expect(lines[1]).toContain('✗ datos para el juego: respuesta sin versión');
    expect(lines[2]).toContain('sin conexión');
    expect(lines[3]).toContain('Interface/AddOns');
  });

  it('in watch mode downloads after an upload or every 15 minutes', () => {
    expect(addonDue(0, 0, 1000)).toBe(true);
    expect(addonDue(1000, 0, 1000 + 60)).toBe(false);
    expect(addonDue(1000, 2, 1000 + 60)).toBe(true);
    expect(addonDue(1000, 0, 1000 + 900)).toBe(true);
  });
});
