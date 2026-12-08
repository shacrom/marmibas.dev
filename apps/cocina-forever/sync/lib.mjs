/**
 * Cocina Forever sync client: finds the addon SavedVariables files in the WoW `WTF` folder and
 * uploads the changed ones (gzip) to the server. No dependencies; Node 18+ on macOS and Windows.
 *
 * Layout: WTF/Account/<account>/SavedVariables/{Auctionator,LibroDeSubasta}.lua
 *         WTF/Account/<account>/<realm>/<character>/SavedVariables/CraftProfit.lua
 */
import { readdir, readFile, stat, writeFile, mkdir, rename } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

export const DEFAULT_SERVER = 'https://wow.marmibas.dev';
/** Keep each request under Vercel's 4.5 MB body limit. */
export const MAX_REQUEST_BYTES = 3_500_000;

export function configDir(home = homedir()) {
  return join(home, '.cocina-forever');
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Writes JSON atomically, readable only by the user. */
export async function writeJson(file, value) {
  await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(tmp, file);
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The server URL must be https (plain http only for localhost), so the token never travels in clear. */
export function checkServer(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`Servidor no válido: ${url}`);
  }
  if (u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname))) return u.origin;
  throw new Error(`El servidor debe usar https:// (http solo para localhost): ${url}`);
}

export async function loadConfig(dir = configDir()) {
  const config = await readJson(join(dir, 'config.json'), null);
  if (!config) throw new Error(`Falta ${join(dir, 'config.json')}. Ejecuta: node cocina-sync.mjs setup`);
  for (const key of ['wtf', 'server', 'token']) {
    if (typeof config[key] !== 'string' || !config[key]) throw new Error(`config.json: falta "${key}"`);
  }
  checkServer(config.server);
  return config;
}

async function entries(dir) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

const findDir = (list, name) => list.find((e) => e.isDirectory() && e.name.toLowerCase() === name.toLowerCase());
const findFile = (list, name) => list.find((e) => e.isFile() && e.name.toLowerCase() === name.toLowerCase());

/** Accepts the install folder, `WTF` or `WTF/Account` and returns the Account folder. */
export async function accountRoot(path) {
  const list = await entries(path);
  const wtf = findDir(list, 'WTF');
  if (wtf) return join(path, wtf.name, 'Account');
  const account = findDir(list, 'Account');
  if (account) return join(path, account.name);
  return path;
}

/**
 * Every syncable file: `{ kind, account, realm?, character?, path }`.
 * kind: 'auctionator' | 'libro' | 'craftprofit'.
 */
export async function discoverFiles(wtfPath) {
  const root = await accountRoot(wtfPath);
  const found = [];
  for (const account of await entries(root)) {
    if (!account.isDirectory()) continue;
    const accountDir = join(root, account.name);
    const children = await entries(accountDir);
    const saved = findDir(children, 'SavedVariables');
    if (saved) {
      const files = await entries(join(accountDir, saved.name));
      for (const [kind, name] of [
        ['auctionator', 'Auctionator.lua'],
        ['libro', 'LibroDeSubasta.lua'],
      ]) {
        const f = findFile(files, name);
        if (f) found.push({ kind, account: account.name, path: join(accountDir, saved.name, f.name) });
      }
    }
    for (const realm of children) {
      if (!realm.isDirectory() || realm.name.toLowerCase() === 'savedvariables') continue;
      for (const character of await entries(join(accountDir, realm.name))) {
        if (!character.isDirectory()) continue;
        const charDir = join(accountDir, realm.name, character.name);
        const charSaved = findDir(await entries(charDir), 'SavedVariables');
        if (!charSaved) continue;
        const f = findFile(await entries(join(charDir, charSaved.name)), 'CraftProfit.lua');
        if (f) {
          found.push({
            kind: 'craftprofit',
            account: account.name,
            realm: realm.name,
            character: character.name,
            path: join(charDir, charSaved.name, f.name),
          });
        }
      }
    }
  }
  return found;
}

/** Auctionator's SCAN_DAY_0 on this PC: local 2020-01-01 00:00. */
export function localDay0() {
  return new Date(2020, 0, 1, 0, 0, 0).getTime() / 1000;
}

export function hostName() {
  return (
    hostname()
      .replace(/[\u0000-\u001f\u007f/\\]/g, '')
      .slice(0, 64) || 'pc'
  );
}

/** Files whose modification time differs from the last successful upload (all with `force`). */
export async function changedFiles(files, state, force = false) {
  const out = [];
  for (const f of files) {
    let info;
    try {
      info = await stat(f.path);
    } catch {
      continue;
    }
    const mtime = Math.floor(info.mtimeMs / 1000);
    if (force || state.files?.[f.path]?.mtime !== mtime) out.push({ ...f, mtime, size: info.size });
  }
  return out;
}

function fileEntry(f, bytes) {
  const entry = { kind: f.kind, account: f.account, mtime: f.mtime, data: bytes.toString('base64') };
  if (f.kind === 'craftprofit') Object.assign(entry, { realm: f.realm, character: f.character });
  return entry;
}

/** Groups files into gzip bodies under MAX_REQUEST_BYTES (one file per body when needed). */
export async function buildBodies(files, { host = hostName(), day0 = localDay0(), read = readFile, max = MAX_REQUEST_BYTES } = {}) {
  const bodies = [];
  let group = [];
  const pack = (list) => gzipSync(JSON.stringify({ v: 1, host, day0, files: list.map((x) => x.entry) }));
  for (const f of files) {
    const entry = fileEntry(f, await read(f.path));
    const next = [...group, { f, entry }];
    if (group.length && pack(next).length > max) {
      bodies.push({ files: group.map((x) => x.f), body: pack(group) });
      group = [{ f, entry }];
    } else {
      group = next;
    }
  }
  if (group.length) bodies.push({ files: group.map((x) => x.f), body: pack(group) });
  return bodies;
}

/**
 * One sync pass: uploads the changed files and records each result in `state.json`.
 * Returns `{ uploaded, skipped, results, errors }`.
 */
export async function syncOnce({ config, dir = configDir(), force = false, fetchImpl = fetch, log = () => {} }) {
  const statePath = join(dir, 'state.json');
  const state = await readJson(statePath, { files: {} });
  state.files ??= {};
  const files = await discoverFiles(config.wtf);
  if (files.length === 0) throw new Error(`No hay archivos de addons en ${config.wtf}`);
  const changed = await changedFiles(files, state, force);
  const results = [];
  const errors = [];
  for (const { files: group, body } of await buildBodies(changed)) {
    const url = new URL('/api/sync', config.server).toString();
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/gzip' },
        body,
      });
    } catch (err) {
      errors.push(`sin conexión con ${config.server}: ${err.message}`);
      continue;
    }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      errors.push(`${res.status} ${out.error ?? res.statusText}`);
      continue;
    }
    const at = Math.floor(Date.now() / 1000);
    group.forEach((f, i) => {
      const r = out.files?.[i] ?? { status: 'error', detail: 'sin respuesta' };
      results.push({ ...r, path: f.path });
      if (r.status !== 'error') state.files[f.path] = { mtime: f.mtime, at, kind: f.kind, character: f.character, detail: r.detail };
      else errors.push(`${f.path}: ${r.detail}`);
    });
  }
  state.lastRun = { at: Math.floor(Date.now() / 1000), uploaded: results.length, errors };
  await writeJson(statePath, state);
  for (const r of results) log(`${r.status === 'error' ? '✗' : '✓'} ${r.kind}${r.character ? ` ${r.character}` : ''}: ${r.detail}`);
  for (const e of errors) log(`✗ ${e}`);
  return { uploaded: results.length, skipped: files.length - changed.length, results, errors };
}

/** Calls `fn` once, `ms` after the last `trigger()`; never runs two at once. */
export function debounce(fn, ms) {
  let timer = null;
  let running = false;
  let again = false;
  const run = async () => {
    timer = null;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await fn();
    } finally {
      running = false;
      if (again) {
        again = false;
        trigger();
      }
    }
  };
  function trigger() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, ms);
  }
  trigger.cancel = () => timer && clearTimeout(timer);
  return trigger;
}

/** Whether a changed path (relative to WTF/Account) is one of the synced files. */
export function isSyncedPath(relative) {
  const parts = relative.split(/[\\/]+/).filter(Boolean);
  const name = parts.at(-1)?.toLowerCase();
  const inSaved = parts.at(-2)?.toLowerCase() === 'savedvariables';
  if (!inSaved) return false;
  if (parts.length === 3) return name === 'auctionator.lua' || name === 'librodesubasta.lua';
  if (parts.length === 5) return name === 'craftprofit.lua';
  return false;
}
