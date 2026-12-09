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

// ---------------------------------------------------------------- data for the game

/** Add-on written next to LibroDeSubasta: Interface/AddOns/LibroDeSubastaDatos (see DATOS.md). */
export const ADDON_NAME = 'LibroDeSubastaDatos';
export const ADDON_GLOBAL = 'LibroDeSubastaWeb';
/** WoW Forever's client interface version, used when LibroDeSubasta's own .toc is not found. */
export const DEFAULT_INTERFACE = '16001';
/** In watch mode the data is downloaded after an upload, or at least this often. */
export const ADDON_REFRESH_SECONDS = 15 * 60;
const MAX_ADDON_BYTES = 5_000_000;

const LUA_RESERVED = new Set(
  'and break do else elseif end false for function if in local nil not or repeat return then true until while'.split(' ')
);
const INT_KEY = /^-?(0|[1-9]\d{0,14})$/;

/** A Lua 5.1 string literal: quotes, backslashes and control bytes escaped; UTF-8 text kept as is. */
export function luaString(text) {
  let out = '"';
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    // Three digits, so a following digit is never read as part of the escape.
    else if (code < 32 || code === 127) out += `\\${String(code).padStart(3, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

function luaNumber(n) {
  if (!Number.isFinite(n)) return null;
  if (Number.isInteger(n)) return Number.isSafeInteger(n) ? String(n) : null;
  return String(n);
}

function luaKey(key) {
  if (INT_KEY.test(key)) return `[${key}]`;
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !LUA_RESERVED.has(key)) return key;
  return `[${luaString(key)}]`;
}

/** Object entries in a fixed order: integer keys ascending, then the rest in insertion order. */
function orderedEntries(obj) {
  const all = Object.entries(obj);
  const isInt = ([k]) => INT_KEY.test(k);
  return [...all.filter(isInt).sort((a, b) => Number(a[0]) - Number(b[0])), ...all.filter((e) => !isInt(e))];
}

/** Longest table written on one line (an item or a recipe fits). */
const ONE_LINE = 320;

/**
 * JSON value → Lua 5.1 expression. null, undefined, NaN and ±Infinity become nil: object fields
 * are left out, and a list cannot hold them (a nil would cut the sequence), so that throws.
 * Short tables are written on one line, the rest one field per line.
 */
export function toLua(value, indent = '') {
  if (value === null || value === undefined) return 'nil';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return luaNumber(value) ?? 'nil';
  if (typeof value === 'string') return luaString(value);
  if (typeof value !== 'object') throw new Error(`No se puede pasar a Lua: ${typeof value}`);
  const inner = `${indent}  `;
  const parts = [];
  if (Array.isArray(value)) {
    for (const v of value) {
      const lua = toLua(v, inner);
      if (lua === 'nil') throw new Error('Una lista no puede tener huecos (nil)');
      parts.push(lua);
    }
  } else {
    for (const [k, v] of orderedEntries(value)) {
      const lua = toLua(v, inner);
      if (lua !== 'nil') parts.push(`${luaKey(k)} = ${lua}`);
    }
  }
  if (parts.length === 0) return '{}';
  const line = `{ ${parts.join(', ')} }`;
  if (line.length <= ONE_LINE && !line.includes('\n')) return line;
  return `{\n${parts.map((p) => `${inner}${p},`).join('\n')}\n${indent}}`;
}

/** Datos.lua: only the global LibroDeSubastaWeb. */
export function datosLua(data) {
  return [
    '-- Datos de wow.marmibas.dev para Libro de Subasta. Lo escribe el sincronizador de Cocina Forever',
    '-- en cada pasada: no lo edites a mano. El juego lo lee al entrar o con /reload.',
    `${ADDON_GLOBAL} = ${toLua(data)}`,
    '',
  ].join('\n');
}

/** The add-on's .toc (no SavedVariables: it only carries data). */
export function tocText(interfaceVersion = DEFAULT_INTERFACE) {
  return [
    `## Interface: ${interfaceVersion}`,
    '## Title: Libro de Subasta (datos de la web)',
    '## Notes: Precios y recetas calculados por wow.marmibas.dev para Libro de Subasta. Lo actualiza el sincronizador de Cocina Forever.',
    '## Author: Shacrom',
    '## IconTexture: Interface\\Icons\\INV_Misc_Book_09',
    '## Version: 1.0.1',
    '',
    'Datos.lua',
    '',
  ].join('\n');
}

/** `<WoW>/_forever_/Interface/AddOns` from the configured WTF path (install, WTF or WTF/Account folder). */
export async function addonsDir(wtfPath) {
  const game = join(await accountRoot(wtfPath), '..', '..');
  const iface = findDir(await entries(game), 'Interface');
  if (!iface) return null;
  const addons = findDir(await entries(join(game, iface.name)), 'AddOns');
  return addons ? join(game, iface.name, addons.name) : null;
}

/** `## Interface:` of the installed LibroDeSubasta, so both add-ons always match the client. */
export async function interfaceVersion(addons) {
  try {
    const text = await readFile(join(addons, 'LibroDeSubasta', 'LibroDeSubasta.toc'), 'utf8');
    return /^##\s*Interface:\s*(\d+(?:\s*,\s*\d+)*)\s*$/m.exec(text)?.[1] ?? DEFAULT_INTERFACE;
  } catch {
    return DEFAULT_INTERFACE;
  }
}

/** Ignores when the web computed the data, so an unchanged answer does not rewrite the file. */
const withoutStamp = (text) => text.replace(/\bgenerado = \d+/, '');

/** Writes `text` atomically (temp file + rename) unless the file already says the same. */
export async function writeIfChanged(file, text, same = (a, b) => a === b) {
  const current = await readFile(file, 'utf8').catch(() => null);
  if (current !== null && same(current, text)) return false;
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, file);
  return true;
}

/** Minimal shape check of GET /api/addon before anything is written. */
export function checkAddonData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('respuesta no válida');
  if (typeof data.version !== 'number' || data.version < 1) throw new Error('respuesta sin versión');
  for (const key of ['items', 'recetas']) {
    if (!data[key] || typeof data[key] !== 'object' || Array.isArray(data[key])) throw new Error(`respuesta sin "${key}"`);
  }
  return data;
}

/**
 * Downloads GET /api/addon and writes the LibroDeSubastaDatos add-on. Never throws: returns
 * `{ ok, written, recipes, known, error }` and logs one line (with `quiet`, only when it wrote
 * something or failed).
 */
export async function updateAddonData({ config, fetchImpl = fetch, log = () => {}, quiet = false }) {
  try {
    const addons = await addonsDir(config.wtf);
    if (!addons) throw new Error(`no encuentro Interface/AddOns junto a ${config.wtf}`);
    let res;
    try {
      res = await fetchImpl(new URL('/api/addon', config.server).toString(), {
        headers: { authorization: `Bearer ${config.token}`, accept: 'application/json' },
      });
    } catch (err) {
      throw new Error(`sin conexión con ${config.server}: ${err.message}`);
    }
    const body = await res.text();
    if (!res.ok) {
      let detail = res.statusText;
      try {
        detail = JSON.parse(body).error ?? detail;
      } catch {
        // Not JSON: keep the status text.
      }
      throw new Error(`${res.status} ${detail}`);
    }
    if (body.length > MAX_ADDON_BYTES) throw new Error('respuesta demasiado grande');
    const data = checkAddonData(JSON.parse(body));
    const dir = join(addons, ADDON_NAME);
    await mkdir(dir, { recursive: true });
    const toc = await writeIfChanged(join(dir, `${ADDON_NAME}.toc`), tocText(await interfaceVersion(addons)));
    const lua = await writeIfChanged(join(dir, 'Datos.lua'), datosLua(data), (a, b) => withoutStamp(a) === withoutStamp(b));
    const recipes = Object.keys(data.recetas).length;
    const known = Object.values(data.recetas).filter((r) => r && r.sabe).length;
    const written = toc || lua;
    if (written || !quiet) log(`✓ datos para el juego: ${recipes} recetas (${known} que sabes)${written ? '' : ', sin cambios'}`);
    return { ok: true, written, recipes, known, dir };
  } catch (err) {
    log(`✗ datos para el juego: ${err.message}`);
    return { ok: false, written: false, recipes: 0, known: 0, error: err.message };
  }
}

/** Whether a watch pass should download the data: after an upload, or when the last one is old. */
export function addonDue(lastAt, uploaded, now, every = ADDON_REFRESH_SECONDS) {
  return uploaded > 0 || !lastAt || now - lastAt >= every;
}
