#!/usr/bin/env node
/**
 * Cocina Forever sync client.
 *   node cocina-sync.mjs setup --wtf "<WoW>/_forever_/WTF" [--server https://…]   (token: asked hidden or COCINA_SYNC_TOKEN)
 *   node cocina-sync.mjs sync [--force]   upload the changed files now, then write the game data
 *   node cocina-sync.mjs watch            keep uploading after every /reload or logout
 *   node cocina-sync.mjs status           what was uploaded and when
 * After uploading, it downloads GET /api/addon and writes the add-on LibroDeSubastaDatos
 * (<WoW>/_forever_/Interface/AddOns/LibroDeSubastaDatos) that Libro de Subasta reads in game.
 * Config: ~/.cocina-forever/config.json (token included; never commit it).
 */
import { watch as fsWatch } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import {
  accountRoot,
  addonDue,
  checkServer,
  configDir,
  debounce,
  DEFAULT_SERVER,
  discoverFiles,
  isSyncedPath,
  loadConfig,
  readJson,
  syncOnce,
  updateAddonData,
  writeJson,
} from './lib.mjs';

const DEBOUNCE_MS = 8000;
const POLL_MS = 60_000;

const log = (msg) => console.log(`[${new Date().toLocaleString('es-ES')}] ${msg}`);

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else out[key] = true;
    } else out._.push(a);
  }
  return out;
}

function ask(question, hidden = false) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    // Show the question only, never what is typed (the token).
    rl._writeToOutput = (s) => {
      if (s.includes(question)) process.stdout.write(question);
    };
  }
  return new Promise((resolve) =>
    rl.question(question, (a) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(a.trim());
    })
  );
}

async function setup(opts) {
  const dir = configDir();
  const current = (await readJson(join(dir, 'config.json'), null)) ?? {};
  const wtf = opts.wtf ?? current.wtf ?? (await ask('Ruta de la carpeta WTF de WoW Forever: '));
  const server = checkServer(opts.server ?? current.server ?? DEFAULT_SERVER);
  if (opts.token) console.warn('Aviso: --token queda en el historial; mejor COCINA_SYNC_TOKEN o la pregunta oculta.');
  const token = opts.token ?? process.env.COCINA_SYNC_TOKEN ?? current.token ?? (await ask('Token de sincronización (no se muestra): ', true));
  const files = await discoverFiles(wtf);
  if (files.length === 0) throw new Error(`No encuentro Auctionator.lua, LibroDeSubasta.lua ni CraftProfit.lua en ${wtf}`);
  await writeJson(join(dir, 'config.json'), { wtf, server, token });
  log(`Configurado: ${files.length} archivos en ${wtf} → ${server}`);
}

async function sync(opts) {
  const config = await loadConfig();
  try {
    const r = await syncOnce({ config, force: Boolean(opts.force), log });
    log(`Sincronizado: ${r.uploaded} subidos, ${r.skipped} sin cambios${r.errors.length ? `, ${r.errors.length} errores` : ''}`);
    if (r.errors.length) process.exitCode = 1;
  } catch (err) {
    log(`✗ ${err.message}`);
    process.exitCode = 1;
  }
  // The game data never fails the upload: it only logs its own line.
  await updateAddonData({ config, log });
}

async function status() {
  const config = await loadConfig();
  const state = await readJson(join(configDir(), 'state.json'), { files: {} });
  console.log(`Servidor: ${config.server}\nCarpeta: ${config.wtf}`);
  if (state.lastRun) {
    console.log(`Última pasada: ${new Date(state.lastRun.at * 1000).toLocaleString('es-ES')} (${state.lastRun.uploaded} subidos)`);
    for (const e of state.lastRun.errors ?? []) console.log(`  ✗ ${e}`);
  }
  for (const f of await discoverFiles(config.wtf)) {
    const s = state.files?.[f.path];
    const info = await stat(f.path).catch(() => null);
    const pending = info && s && Math.floor(info.mtimeMs / 1000) !== s.mtime ? ' (cambiado, pendiente)' : '';
    const when = s ? new Date(s.at * 1000).toLocaleString('es-ES') : 'nunca';
    console.log(`- ${f.kind}${f.character ? ` ${f.character}` : ''}: subido ${when}${pending}${s?.detail ? ` · ${s.detail}` : ''}`);
  }
}

async function watchMode() {
  const config = await loadConfig();
  const root = await accountRoot(config.wtf);
  let addonAt = 0;
  const run = async () => {
    let uploaded = 0;
    try {
      const r = await syncOnce({ config, log });
      uploaded = r.uploaded;
      if (r.uploaded || r.errors.length) log(`Pasada: ${r.uploaded} subidos${r.errors.length ? `, ${r.errors.length} errores` : ''}`);
    } catch (err) {
      log(`✗ ${err.message}`);
    }
    // Data for the game after each upload, else every 15 minutes (the web's prices change hourly).
    const now = Math.floor(Date.now() / 1000);
    if (addonDue(addonAt, uploaded, now)) {
      addonAt = now;
      await updateAddonData({ config, log, quiet: true });
    }
  };
  const trigger = debounce(run, DEBOUNCE_MS);
  log(`Vigilando ${root}`);
  await run();
  try {
    fsWatch(root, { recursive: true }, (_event, file) => {
      if (file && isSyncedPath(relative(root, join(root, String(file))))) trigger();
    });
  } catch (err) {
    log(`Sin vigilancia de archivos (${err.message}); compruebo cada minuto`);
  }
  // Safety net: catches changes the watcher missed (sleep, network drives).
  setInterval(trigger, POLL_MS);
}

const opts = args(process.argv.slice(2));
const command = opts._[0] ?? 'help';
const commands = { setup: () => setup(opts), sync: () => sync(opts), status, watch: watchMode };
if (!commands[command]) {
  console.log('Uso: node cocina-sync.mjs setup|sync [--force]|watch|status');
  process.exitCode = command === 'help' ? 0 : 1;
} else {
  commands[command]().catch((err) => {
    log(`✗ ${err.message}`);
    process.exitCode = 1;
  });
}
