import './style.css';
import { auctionatorList } from './core/auctionator.js';
import {
  buildRows,
  feeFor,
  OVEN_ITEM_ID,
  shoppingList,
  stockLevel,
  suggest,
  type PriceContext,
  type RecipeRow,
  type Settings,
  type ShoppingList,
  unitPrice,
} from './core/calc.js';
import {
  appNameIndex,
  emptyLibro,
  exportLibro,
  importLibroBackup,
  LIST_NAMES,
  libroSize,
  mergeLibro,
  parseLibro,
  type Libro,
  type ListName,
} from './core/libro.js';
import { limitText, salesPaces } from './core/limit.js';
import { buildPriceContext, cookingIds as sharedCookingIds, cookingProducts } from './core/plan.js';
import { characters as libroCharacters, computeStats, dailyProfit, type Stats, type StatsOptions } from './core/stats.js';
import { moneyHtml } from './core/money.js';
import { parseCraftProfit } from './core/savedvars.js';
import { binaryString, parseAuctionator, pickRealm, type PriceSource } from './core/scan.js';
import type { DataPayload, Faction, ItemName } from './core/types.js';
import {
  allCharacters,
  discoverWtf,
  pickAccount,
  pickCharacter,
  WtfError,
  type FileEntry,
  type WtfLayout,
} from './core/wtf.js';
import { STATIC_DATA } from './data/static-data.js';
import {
  DEFAULT_CHARACTER,
  clearFilters,
  filtersActive,
  knownFor,
  loadCachedData,
  loadScan,
  loadState,
  saveCachedData,
  saveScan,
  saveState,
  type StoredScan,
  type SortKey,
  type UiState,
} from './ui/store.js';
import { safeLocalStorage, setupTutorial } from './ui/tutorial.js';
import {
  applySettings,
  fetchMe,
  fetchSynced,
  latestCharacter,
  login,
  logout,
  pcDataTime,
  POLL_MS,
  saveSettings,
  settingsFromState,
  staleWarning,
  type SyncedData,
} from './ui/account.js';
import { ensureRead, folderAccessSupported, loadFolder, pickFolder, saveFolder, type FolderHandle } from './ui/folder.js';
import { barChart, dailyChart, emptyChart, scatterChart } from './ui/charts.js';
import { clearHistory, downloadText, loadHistory, saveHistory } from './ui/history.js';

const REFRESH_MS = 5 * 60 * 1000;
const ICON_URL = 'https://wow.zamimg.com/images/wow/icons/large/';
const UMBRAL_HOME = 'https://umbralmarket.com/forever';

const state: UiState = loadState();
let data: DataPayload | null = loadCachedData<DataPayload>();
let loadError = '';
let flash = '';

// WoW folder access (File System Access API).
const folderSupported = folderAccessSupported();
let folder: FolderHandle | null = null;
let folderGranted = false;
let folderBusy = false;
/** Characters with a CraftProfit.lua in the folder, for the character selector. */
let folderCharacters: string[] = [];
let scan: StoredScan | null = loadScan();
/** Item id -> where its auction price came from, refreshed by priceContext(). */
let priceSources: Record<string, PriceSource> = {};
/** Merged «Libro de Subasta» history (IndexedDB). */
let libro: Libro = emptyLibro();
let libroLoaded = false;
let confirmClear = false;
type Tab = 'recetas' | 'estadisticas' | 'graficos';
let tab: Tab = 'recetas';
/** File name -> last-modified time of the last read. */
const readTimes = new Map<string, number>();

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

// ---------------------------------------------------------------- helpers

function esc(text: string | number): string {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function nameOf(id: number): { es: string; en: string; icon: string } {
  const st: ItemName | undefined = STATIC_DATA.items[id] ?? data?.extraNames[id];
  const p = data?.prices[id];
  const en = p?.name ?? '';
  return { es: st?.es ?? en ?? `#${id}`, en, icon: st?.icon || p?.icon || 'inv_misc_questionmark' };
}

function itemUrl(id: number): string {
  return (data?.source.itemUrl ?? `${UMBRAL_HOME}/item/{id}`).replace('{id}', String(id));
}

function itemLink(id: number, cls = ''): string {
  const n = nameOf(id);
  return `<a class="item ${cls}" href="${esc(itemUrl(id))}" target="_blank" rel="noopener">${esc(n.es || `#${id}`)}</a>`;
}

function icon(id: number, size: 'sm' | 'lg' = 'sm'): string {
  return `<img class="icon icon-${size}" src="${ICON_URL}${esc(nameOf(id).icon)}.jpg" alt="" loading="lazy" width="${size === 'lg' ? 44 : 28}" height="${size === 'lg' ? 44 : 28}">`;
}

function settings(): Settings {
  return {
    talent: state.talent,
    fee: feeFor(state.faction),
    share: state.sharePercent / 100,
    maxPerDish: state.maxPerDish,
    ovenMinutes: state.ovenMinutes,
    secondsPerCraft: state.secondsPerCraft,
  };
}

function priceContext(): PriceContext {
  const { ctx, sources } = buildPriceContext({
    prices: data?.prices ?? {},
    updated: data?.updated ?? 0,
    recipes: data?.recipes ?? [],
    scanItems: activeScan().items,
    staticItems: STATIC_DATA.items,
    vendorOverrides: state.vendorOverrides,
  });
  priceSources = sources;
  return ctx;
}

/** The scan realm matching the chosen house, its candidates and its prices. */
function activeScan(): { key: string | null; candidates: string[]; items: StoredScan['realms'][number]['items'] | null } {
  if (!scan) return { key: null, candidates: [], items: null };
  const { key, candidates } = pickRealm(scan.realms.map((r) => r.key), state.faction, scan.chosen);
  return { key, candidates, items: scan.realms.find((r) => r.key === key)?.items ?? null };
}

/** Small "escaneo"/"Umbral" marker for an auction price, only while a scan is loaded. */
function sourceTag(id: number, outlier = false): string {
  if (!scan) return '';
  const src = outlier ? 'umbral' : (priceSources[id] ?? 'umbral');
  return src === 'scan'
    ? '<span class="src src-scan" title="Precio de tu escaneo de Auctionator">escaneo</span>'
    : '<span class="src src-umbral" title="Precio de Umbral Market">Umbral</span>';
}

function cookingIds(): Set<number> {
  return sharedCookingIds(data?.recipes ?? [], STATIC_DATA);
}

function plan(): Map<number, number> {
  return new Map(
    Object.entries(state.plan)
      .map(([k, v]) => [Number(k), Math.max(0, Math.floor(v))] as [number, number])
      .filter(([, v]) => v > 0)
  );
}

function persist(): void {
  saveState(state);
  scheduleSettingsPush();
}

function timeUtc(unix: number): string {
  if (!unix) return '—';
  const d = new Date(unix * 1000);
  return d.toLocaleString('es-ES', { timeZone: 'UTC', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' UTC';
}

function timeLocal(unix: number): string {
  if (!unix) return '—';
  return new Date(unix * 1000).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function days(d: number): string {
  if (!Number.isFinite(d)) return '∞';
  return d < 10 ? d.toFixed(1).replace('.', ',') : Math.round(d).toString();
}

function num(n: number, digits = 0): string {
  return n.toLocaleString('es-ES', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

const SIDE: Record<string, string> = { a: 'Alianza', h: 'Horda' };

function learnText(product: number, taughtBy: number[]): string {
  const src = STATIC_DATA.sources[product];
  if (src === null || (src === undefined && taughtBy.length === 0)) return 'Instructor de cocina';
  if (!src) return taughtBy.length ? `Receta: ${taughtBy.map((id) => nameOf(id).es).join(', ')}` : '—';
  const parts: string[] = [];
  const vendors = src.vendors.filter((v) => !v.side || v.side === (state.faction === 'horde' ? 'h' : 'a'));
  const shownVendors = (vendors.length ? vendors : src.vendors).slice(0, 3);
  if (shownVendors.length) {
    parts.push(
      'Vendedor: ' +
        shownVendors.map((v) => `${v.npc} (${v.zone}${v.side && SIDE[v.side] ? `, ${SIDE[v.side]}` : ''})`).join(' · ') +
        (src.vendors.length > shownVendors.length ? ' …' : '')
    );
  }
  if (src.drops.length) {
    parts.push(
      'Botín: ' +
        src.drops
          .slice(0, 3)
          .map((d) => `${d.npc} (${d.zone}${d.chance ? `, ${num(d.chance, 1)} %` : ''})`)
          .join(' · ')
    );
  }
  if (src.quests.length) parts.push('Misión: ' + src.quests.slice(0, 2).join(' · '));
  if (src.places.length) parts.push('Lugar: ' + src.places.slice(0, 2).join(' · '));
  return parts.join(' — ') || 'Instructor de cocina';
}

// ---------------------------------------------------------------- data

async function fetchData(): Promise<void> {
  const qs = new URLSearchParams({ region: state.region, ruleset: state.ruleset, faction: state.faction });
  try {
    const res = await fetch(`/api/data?${qs}`);
    const body = (await res.json()) as DataPayload & { error?: string };
    if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
    data = body;
    loadError = '';
    saveCachedData(body);
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err);
  }
  autoPlan();
  renderAll();
}

// ---------------------------------------------------------------- render: header

const SETTINGS_OPEN_KEY = 'cocina-forever:settings-open';
const FILES_NOTE = 'Se leen en tu navegador; no se suben a ningún sitio.';
let settingsOpen = readFlag(SETTINGS_OPEN_KEY);

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // Blocked storage: the section just starts closed next time.
  }
}

const FACTION_LABEL: Record<Faction, string> = {
  alliance: 'Alianza 5 %',
  horde: 'Horda 5 %',
  neutral: 'Blackwater 15 %',
};

/** One selector for region + realm set + faction: value "region|ruleset|faction". */
function houseSelect(): string {
  const sets = (data?.sets ?? []).filter((s) => !s.empty && s.ruleset).map((s) => [s.ruleset as string, s.label] as const);
  if (!sets.some(([r]) => r === state.ruleset)) sets.unshift([state.ruleset, data?.ruleset === state.ruleset ? data.label : state.ruleset]);
  const groups = ['eu', 'us'].map((region) => {
    const options = sets.flatMap(([ruleset, label]) =>
      (Object.keys(FACTION_LABEL) as Faction[]).map((f) => {
        const selected = region === state.region && ruleset === state.ruleset && f === state.faction;
        const text = `${region.toUpperCase()} · ${label} · ${FACTION_LABEL[f]}`;
        return `<option value="${esc(`${region}|${ruleset}|${f}`)}" ${selected ? 'selected' : ''}>${esc(text)}</option>`;
      })
    );
    return `<optgroup label="${region.toUpperCase()}">${options.join('')}</optgroup>`;
  });
  return `<select id="house" title="Región · reinos · subasta (comisión)">${groups.join('')}</select>`;
}

function renderHeader(): void {
  const characters = [...new Set([state.character, ...folderCharacters, ...Object.keys(state.known)])].filter(Boolean);
  const numField = (id: string, label: string, title: string, value: number | null, attrs: string) =>
    `<label${title ? ` title="${esc(title)}"` : ''}>${label}<input id="${id}" type="number" ${attrs} value="${value ?? ''}"></label>`;

  $('#controls').innerHTML = `
    <div class="ctl-row">
      <label class="recipe-only">Personaje
        <input id="character" list="characters" value="${esc(state.character)}" autocomplete="off">
        <datalist id="characters">${characters.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      </label>
      <label class="recipe-only">Subasta${houseSelect()}</label>
      <label class="check recipe-only"><input id="onlyKnown" type="checkbox" ${state.onlyKnown ? 'checked' : ''}> Solo recetas que sé</label>
      <label class="check recipe-only"><input id="hideLosing" type="checkbox" ${state.hideLosing ? 'checked' : ''}> Ocultar las que pierden</label>
      ${filtersActive(state) ? '<button id="showAll" class="btn btn-sm recipe-only" type="button" title="Quita los filtros y muestra todas las recetas">Ver todo</button>' : ''}
      <span class="ctl-buttons recipe-only">
        <button id="suggest" class="btn btn-gold" type="button">✨ Sugerir</button>
        <button id="clear" class="btn" type="button">Vaciar</button>
      </span>
      ${renderFiles()}
    </div>
    <details id="settings" class="settings recipe-only" ${settingsOpen ? 'open' : ''}>
      <summary>⚙️ Ajustes</summary>
      <div class="ctl-row">
        ${numField('talent', 'Talento %', 'Legado Maestro cocinero: 10 % por rango de sacar un plato extra', state.talent, 'min="0" max="50" step="10"')}
        ${numField('share', 'Cuota %', 'Parte de lo que se vende al día que quieres cubrir', state.sharePercent, 'min="1" max="100"')}
        ${numField('maxPerDish', 'Máx. recetas/plato', 'Vacío = límite automático: ventas del mercado × Cuota, o tu ritmo de ventas (Libro de Subasta)', state.maxPerDish, 'min="1" max="10000" placeholder="auto"')}
        ${numField('budgetGold', 'Oro máx.', 'Presupuesto de ✨ Sugerir en oro. Vacío = sin límite', state.budgetGold, 'min="0.01" max="1000000" step="0.01" placeholder="sin límite"')}
        ${numField('ovenMinutes', 'Horno min', 'Minutos que dura el Horno de hierro puesto', state.ovenMinutes, 'min="1" max="60"')}
        ${numField('secondsPerCraft', 's/receta', "Segundos por receta (Cookie's Stirring Rod: −25 %)", state.secondsPerCraft, 'min="0.5" max="10" step="0.25"')}
        ${folder ? `<button id="folderChange" class="btn" type="button" title="Carpeta actual: ${esc(folder.name)}">📁 Cambiar carpeta</button>` : ''}
      </div>
    </details>
    ${renderFileStatus()}`;
}

function fileTime(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })} ${time}`;
}

/** "🔄 Actualizar" (WoW folder, or the file picker where folders are not supported) + a file-picker icon. */
function renderFiles(): string {
  const input = '<input id="files" type="file" accept=".lua,.json,text/plain,application/json" multiple hidden>';
  const pickTitle = `Elegir CraftProfit.lua, Auctionator.lua o LibroDeSubasta.lua (también puedes soltarlos en la página). ${FILES_NOTE}`;
  if (!folderSupported) {
    return `<span class="ctl-buttons files">${input}
      <button id="filesPick" class="btn btn-gold" type="button" title="${esc(pickTitle)}">🔄 Actualizar</button></span>`;
  }
  const status = !folder
    ? 'Elige una vez tu carpeta WTF de WoW; luego basta con pulsar Actualizar tras un /reload.'
    : folderGranted
      ? `Relee la carpeta ${folder.name}.`
      : `Carpeta ${folder.name}: pulsa para volver a dar permiso.`;
  return `<span class="ctl-buttons files">${input}
    <button id="folderRefresh" class="btn btn-gold" type="button" title="${esc(`${status} ${FILES_NOTE}`)}" ${folderBusy ? 'disabled' : ''}>🔄 Actualizar</button>
    <button id="filesPick" class="btn btn-icon" type="button" title="${esc(pickTitle)}" aria-label="Elegir archivos">📂</button></span>`;
}

/** One small muted line: recipes known, last read, history size and the last message. */
function renderFileStatus(): string {
  const knownCount = knownFor(state).size;
  const fromFile = (state.known[state.character]?.length ?? 0) > 0;
  const lastRead = Math.max(0, ...readTimes.values());
  const parts = [
    `<span class="recipe-only">${knownCount} recetas${fromFile ? '' : ' (lista inicial)'}</span>`,
    lastRead ? `<span>leído ${esc(fileTime(lastRead))}</span>` : '',
    libroSize(libro) ? `<span>Libro ${libroSize(libro)} apuntes</span>` : '',
    flash ? `<span class="flash">${esc(flash)}</span>` : '',
  ].filter(Boolean);
  const details = [
    fromFile ? `Recetas de CraftProfit.lua (${state.character})` : 'Lista inicial de recetas: carga CraftProfit.lua para actualizarla',
    ...[...readTimes].map(([n, t]) => `${n} ${fileTime(t)}`),
    scan ? `Escaneo de Auctionator del ${fileTime(scan.fileTime * 1000)}` : '',
    folder ? `Carpeta: ${folder.name}` : '',
  ].filter(Boolean);
  return `<p class="file-status" title="${esc(details.join('\n'))}">${parts.join('')}</p>`;
}

function shortUtc(unix: number): string {
  if (!unix) return '—';
  const d = new Date(unix * 1000);
  const time = d.toLocaleTimeString('es-ES', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
  return d.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10) ? `${time} UTC` : timeUtc(unix);
}

function renderSource(): void {
  const el = $('#source');
  const credit = `<a class="credit" href="${UMBRAL_HOME}" target="_blank" rel="noopener">Data by Umbral Market</a>`;
  if (!data) {
    el.removeAttribute('title');
    el.innerHTML = `${loadError ? `<span class="err">⚠ ${esc(loadError)}</span>` : 'Cargando precios…'} · ${credit}`;
    return;
  }
  const faction = { alliance: 'Alianza', horde: 'Horda', neutral: 'Blackwater' }[data.faction];
  el.title = `Volcado de Blizzard: ${timeUtc(data.updated)} · Umbral Market: leído ${timeLocal(data.scanned)}, en caché ${timeLocal(data.fetchedAt)} · casa ${data.house}`;
  el.innerHTML = `
    <span>🕒 <b>${shortUtc(data.updated)}</b></span><span class="sep"> · </span><span>${esc(data.region.toUpperCase())} ${esc(data.label)} ${faction}</span>
    ${renderScanSource()}
    ${loadError ? `<span class="sep"> · </span><span class="err" title="${esc(loadError)}">⚠ datos antiguos</span>` : ''}
    <span class="sep"> · </span>${credit}`;
}

function renderScanSource(): string {
  if (!scan || !data) return '';
  const { key, candidates } = activeScan();
  const picker =
    candidates.length > 1
      ? `<select id="scanRealm" aria-label="Reino del escaneo">${key ? '' : '<option value="">Elige reino…</option>'}${candidates
          .map((c) => `<option value="${esc(c)}" ${c === key ? 'selected' : ''}>${esc(c)}</option>`)
          .join('')}</select>`
      : '';
  const none = candidates.length === 0 ? ' <span class="err">sin precios legibles</span>' : '';
  return `<span class="sep"> · </span><span class="scan-line">Tu escaneo <b>${esc(fileTime(scan.fileTime * 1000))}</b>${none} ${picker}<button id="scanClear" class="link" type="button" title="Quitar escaneo" aria-label="Quitar escaneo">✕</button></span>`;
}

// ---------------------------------------------------------------- render: table

let rowsCache: RecipeRow[] = [];

function computeRows(): RecipeRow[] {
  if (!data) return [];
  rowsCache = buildRows({
    recipes: data.recipes,
    known: knownFor(state),
    ovenRecipes: new Set(STATIC_DATA.ovenRecipes),
    ctx: priceContext(),
    settings: settings(),
    paces: salesPaces(libro, {
      character: state.character === DEFAULT_CHARACTER ? null : state.character,
      now: Math.floor(Date.now() / 1000),
      appNames: appNameIndex(STATIC_DATA.items),
    }),
  });
  return rowsCache;
}

function sortValue(r: RecipeRow, key: SortKey): number | string {
  switch (key) {
    case 'name':
      return nameOf(r.product).es.toLowerCase();
    case 'known':
      return r.known ? 1 : 0;
    case 'oven':
      return r.oven ? 1 : 0;
    case 'profit':
      return r.profit ?? -Infinity;
    case 'price':
      return r.sell?.price ?? -Infinity;
    case 'spd':
      return r.soldPerDay;
    case 'days':
      return Number.isFinite(r.stockDays) ? r.stockDays : 1e9;
    case 'make':
      return state.plan[r.product] ?? 0;
  }
}

const COLUMNS: [SortKey, string, string][] = [
  ['make', 'Hacer', 'num'],
  ['name', 'Plato', ''],
  ['known', 'Sé', 'center'],
  ['oven', 'Dónde', 'center'],
  ['profit', 'Beneficio/receta', 'num'],
  ['price', 'Precio', 'num'],
  ['spd', 'Ventas/día', 'num'],
  ['days', 'Existencias', 'num'],
];

function renderTable(): void {
  const rows = computeRows()
    .filter((r) => !state.onlyKnown || r.known)
    .filter((r) => !state.hideLosing || (r.profit ?? 0) > 0)
    .sort((a, b) => {
      const va = sortValue(a, state.sort.key);
      const vb = sortValue(b, state.sort.key);
      const c = typeof va === 'string' ? va.localeCompare(String(vb), 'es') : va - (vb as number);
      return c * state.sort.dir;
    });

  const head = COLUMNS.map(([key, label, cls]) => {
    const active = state.sort.key === key;
    return `<th class="${cls} sortable ${active ? 'active' : ''}" data-sort="${key}" ${key === 'name' ? 'colspan="2"' : ''} aria-sort="${active ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none'}">${label}${active ? (state.sort.dir === 1 ? ' ▲' : ' ▼') : ''}</th>`;
  }).join('');

  const body = rows
    .map((r) => {
      const n = nameOf(r.product);
      const make = state.plan[r.product] ?? '';
      const level = r.listed > 0 ? stockLevel(r.stockDays) : 'green';
      const profitCls = r.profit === null ? '' : r.profit > 0 ? 'pos' : 'neg';
      const flags = [
        !r.complete ? '<span class="tag warn" title="Falta el precio de algún ingrediente">coste incompleto</span>' : '',
        r.sell?.outlier ? '<span class="tag warn" title="Precio disparado con pocas unidades y casi sin ventas: se usa la venta media de TSM">precio raro</span>' : '',
      ].join('');
      const learn = r.known ? '' : `<div class="learn">Se aprende: ${esc(learnText(r.product, r.recipe.taughtBy))}</div>`;
      return `<tr class="${r.known ? '' : 'unknown'} ${make ? 'planned' : ''}">
        <td class="num" title="${esc(limitText(r.limit, r.cap))}"><input class="make" type="number" min="0" step="1" inputmode="numeric" data-product="${r.product}" value="${make}" placeholder="${r.suggested || ''}" aria-label="Recetas de ${esc(n.es)}"></td>
        <td class="ico">${icon(r.product)}</td>
        <td class="name">${itemLink(r.product)}<small>${esc(n.en)}${r.dishes !== 1 ? ` · ≈${num(r.dishes, 2)} platos/receta` : ''}</small>${flags}${learn}</td>
        <td class="center">${r.known ? '<span class="yes">✔</span>' : '<span class="no">✖</span>'}</td>
        <td class="center where">${r.oven ? '🔥 Horno' : 'Fuego'}</td>
        <td class="num ${profitCls}">${r.profit === null ? '—' : moneyHtml(r.profit)}</td>
        <td class="num">${moneyHtml(r.sell?.price)}${r.sell ? sourceTag(r.product, r.sell.outlier) : ''}</td>
        <td class="num">${num(r.soldPerDay, r.soldPerDay < 10 ? 1 : 0)}</td>
        <td class="num"><span class="stock ${level}">${r.listed > 0 ? days(r.stockDays) + ' d' : 'nada'}</span></td>
      </tr>`;
    })
    .join('');

  $('#recipes').innerHTML = data
    ? `<table><thead><tr>${head}</tr></thead><tbody>${body || '<tr><td colspan="9" class="empty">Ninguna receta con estos filtros.</td></tr>'}</tbody></table>`
    : `<p class="empty">${loadError ? `⚠ ${esc(loadError)}` : 'Cargando recetas y precios…'}</p>`;
}

// ---------------------------------------------------------------- render: shopping list

let lastList: ShoppingList | null = null;

function whereLabel(where: string | undefined): string {
  return where === 'vendor' ? 'Vendedor' : where === 'craft' ? 'Fabricar' : where === 'ah' ? 'Subasta' : '¿?';
}

function renderShopping(): void {
  const el = $('#shopping');
  const p = plan();
  if (!data || p.size === 0) {
    lastList = null;
    el.innerHTML = `<h2>Lista de la compra</h2><p class="empty">Escribe cuántas recetas quieres hacer en la columna «Hacer» o pulsa <b>✨ Sugerir</b>.</p>`;
    return;
  }
  const s = settings();
  const ctx = priceContext();
  const list = shoppingList(rowsCache, p, ctx, s);
  lastList = list;

  const dishCards = list.dishes
    .map(
      (d) => `<div class="card dish">${icon(d.product)}<div><b>${num(d.crafts)}×</b> ${itemLink(d.product)} <span class="muted">→ ≈${num(d.dishes, 0)} platos</span>${d.oven ? ' <span class="tag">🔥</span>' : ''}</div></div>`
    )
    .join('');
  const ovenCard = list.ovens.needed
    ? `<div class="card dish oven">⏱ <div><b>${list.ovens.hours} h</b> de horno <span class="muted">(un horno por hora; ${list.ovens.needed} horno${list.ovens.needed > 1 ? 's' : ''})</span></div></div>`
    : '';

  const ingredients = [...list.ingredients].sort((a, b) => b.cost - a.cost);
  const ingCards = ingredients
    .map((i) => {
      const vendorEditable = i.unit?.where === 'vendor' || state.vendorOverrides[i.id] !== undefined;
      return `<div class="card ing">
        ${icon(i.id, 'lg')}
        <div class="ing-body">
          <div class="ing-name">${itemLink(i.id)}</div>
          <div class="ing-buy">Comprar <b>${num(i.buy)}</b> <span class="where-tag w-${i.unit?.where ?? 'none'}">${whereLabel(i.unit?.where)}</span>${i.unit?.where === 'ah' ? sourceTag(i.id, i.unit.outlier) : ''}${i.unit?.outlier ? ' <span class="tag warn">precio raro</span>' : ''}</div>
          <div class="muted">${moneyHtml(i.unit?.price)}/u ${vendorEditable ? '' : ''}<button class="link vendor-edit" data-id="${i.id}" type="button" title="Marcar precio de vendedor">${vendorEditable ? '✎ vendedor' : '¿vendedor?'}</button></div>
        </div>
        <div class="ing-cost">${moneyHtml(i.cost)}</div>
      </div>`;
    })
    .join('');
  const ovenIng = list.ovens.needed
    ? `<div class="card ing">${icon(OVEN_ITEM_ID, 'lg')}<div class="ing-body"><div class="ing-name">${itemLink(OVEN_ITEM_ID)}</div><div class="ing-buy">Comprar <b>${list.ovens.buy}</b> <span class="where-tag w-ah">Subasta</span>${list.ovens.unit !== null ? sourceTag(OVEN_ITEM_ID) : ''}</div><div class="muted">${moneyHtml(list.ovens.unit)}/u</div></div><div class="ing-cost">${moneyHtml((list.ovens.unit ?? 0) * list.ovens.buy)}</div></div>`
    : '';

  const t = list.totals;
  el.innerHTML = `
    <h2>Lista de la compra</h2>
    <div class="cards">${dishCards}${ovenCard}</div>
    <div class="totals">
      <div><span>Gasto</span><b>${moneyHtml(t.spend)}</b></div>
      <div><span>Platos</span><b>${num(t.dishes)}</b></div>
      <div><span>Ingresos tras comisión</span><b>${moneyHtml(t.revenue)}</b></div>
      <div><span>Beneficio</span><b class="${t.profit >= 0 ? 'pos' : 'neg'}">${moneyHtml(t.profit)}</b></div>
    </div>
    <div class="actions">
      <button id="copyAuctionator" class="btn btn-gold" type="button">📋 Copiar para Auctionator</button>
      <span id="copyStatus" class="muted" role="status"></span>
    </div>
    <div class="cards ings">${ovenIng}${ingCards}</div>
    <p class="credit-line">Precios de <a class="credit" href="${UMBRAL_HOME}" target="_blank" rel="noopener">Data by Umbral Market</a> · volcado ${timeUtc(data.updated)}</p>`;
}

function auctionatorText(): string {
  if (!lastList) return '';
  const items = lastList.ingredients
    .filter((i) => i.buy > 0 && i.unit?.where === 'ah')
    .map((i) => ({ name: nameOf(i.id).es, quantity: i.buy }));
  if (lastList.ovens.buy > 0) items.push({ name: nameOf(OVEN_ITEM_ID).es, quantity: lastList.ovens.buy });
  return auctionatorList(items);
}

// ---------------------------------------------------------------- render all

function renderAll(): void {
  renderAccount();
  renderHeader();
  renderSource();
  renderTable();
  renderShopping();
  renderTabs();
}

// ---------------------------------------------------------------- render: stats and charts

function tabFromHash(): Tab {
  const h = location.hash.replace('#', '');
  return h === 'estadisticas' || h === 'graficos' ? h : 'recetas';
}

function renderTabs(): void {
  document.body.dataset.tab = tab;
  for (const a of document.querySelectorAll<HTMLAnchorElement>('#tabs a')) {
    a.classList.toggle('active', a.dataset.tab === tab);
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  $('#tab-recetas').hidden = tab !== 'recetas';
  $('#tab-estadisticas').hidden = tab !== 'estadisticas';
  $('#tab-graficos').hidden = tab !== 'graficos';
  if (tab === 'estadisticas') renderStats();
  if (tab === 'graficos') renderCharts();
}

function statsOptions(): StatsOptions {
  const ctx = priceContext();
  const estimated = new Map<number, number>();
  for (const r of rowsCache) if (r.profit !== null && r.dishes > 0) estimated.set(r.product, r.profit / r.dishes);
  const days = state.statsRange === 'all' ? 0 : Number(state.statsRange);
  return {
    pj: state.statsPj || null,
    from: days ? Math.floor(Date.now() / 1000) - days * 86400 : 0,
    materials: state.statsMaterials,
    marketPrice: (id) => unitPrice(id, ctx)?.price,
    appNames: appNameIndex(STATIC_DATA.items),
    estimated,
    nameOf: (id) => nameOf(id).es,
  };
}

function statsToolbar(): string {
  const pjs = libroCharacters(libro);
  const opt = (v: string, text: string, current: string) =>
    `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(text)}</option>`;
  const clear = confirmClear
    ? `<span class="confirm">¿Borrar todo el historial? <button id="libroClearYes" class="btn btn-danger" type="button">Sí, borrar</button><button id="libroClearNo" class="btn" type="button">Cancelar</button></span>`
    : '<button id="libroClear" class="btn" type="button">🗑 Borrar historial</button>';
  return `<div class="stats-bar">
    <label>Personaje<select id="statsPj">${opt('', 'Todos', state.statsPj)}${pjs.map((p) => opt(p, p, state.statsPj)).join('')}</select></label>
    <label>Periodo<select id="statsRange">${opt('7', '7 días', state.statsRange)}${opt('30', '30 días', state.statsRange)}${opt('all', 'Todo', state.statsRange)}</select></label>
    <label title="Materiales que nunca has comprado en la subasta">Sin comprar<select id="statsMaterials">${opt('zero', 'coste 0', state.statsMaterials)}${opt('market', 'precio de mercado', state.statsMaterials)}</select></label>
    <span class="stats-actions">
      <button id="libroExport" class="btn" type="button" ${libroSize(libro) ? '' : 'disabled'}>⬇ Copia JSON</button>
      ${libroSize(libro) ? clear : ''}
    </span>
  </div>`;
}

function libroEmpty(): string {
  return `<p class="chart-empty">${
    libroLoaded ? 'Aún no hay datos del Libro de Subasta. Pulsa 🔄 Actualizar o suelta <b>LibroDeSubasta.lua</b> en la página.' : 'Cargando historial…'
  }</p>`;
}

function money(c: number | null): string {
  return moneyHtml(c);
}

function signed(c: number | null): string {
  if (c === null) return '—';
  return `<span class="${c < 0 ? 'neg' : c > 0 ? 'pos' : ''}">${moneyHtml(c)}</span>`;
}

function renderStats(): void {
  const el = $('#tab-estadisticas');
  if (!libroSize(libro)) {
    el.innerHTML = `<h2>📊 Estadísticas</h2>${statsToolbar()}${libroEmpty()}`;
    return;
  }
  const s: Stats = computeStats(libro, statsOptions());
  const t = s.totals;
  const c = s.counts;
  const talent =
    s.talent.average === null
      ? '<p class="muted">Talento medido: sin recetas fabricadas todavía.</p>'
      : `<p>Talento medido: <b>${num(s.talent.average * 100, 0)} %</b> <small class="muted">(${s.talent.samples} recetas)</small>
         <button id="useTalent" class="btn" type="button" data-talent="${Math.round(Math.min(50, Math.max(0, s.talent.average * 100)))}">Usar este talento</button></p>`;
  const rows = s.dishes
    .map(
      (d) => `<tr>
      <td class="name">${d.id ? `${icon(d.id)} <a class="item" href="${esc(itemUrl(d.id))}" target="_blank" rel="noopener">${esc(d.name)}</a>` : esc(d.name)}</td>
      <td class="num">${num(d.units)}</td>
      <td class="num">${money(d.income)}</td>
      <td class="num" title="${d.costPerDish === null ? 'Sin recetas fabricadas con cantidad leída' : d.unboughtMaterials ? 'Incluye materiales que no has comprado' : ''}">${money(d.costPerDish)}${d.unboughtMaterials ? '*' : ''}</td>
      <td class="num">${d.lostDeposits ? money(d.lostDeposits) : '—'}</td>
      <td class="num">${signed(d.profit)}</td>
      <td class="num"><b>${signed(d.profitPerDish)}</b></td>
      <td class="num muted">${money(d.estimatedPerDish)}</td>
    </tr>`
    )
    .join('');
  el.innerHTML = `<h2>📊 Estadísticas</h2>${statsToolbar()}
    <div class="totals">
      <div><span>Ingresos</span><b>${money(t.income)}</b></div>
      <div><span>Coste</span><b>${money(t.cost)}</b></div>
      <div><span>Depósitos perdidos</span><b>${money(t.lostDeposits)}</b></div>
      <div class="total-profit"><span>Beneficio</span><b>${signed(t.profit)}</b></div>
    </div>
    ${talent}
    ${
      s.dishes.length
        ? `<div class="table-wrap"><table class="grid stats-table">
      <thead><tr><th>Plato</th><th class="num">Vendidos</th><th class="num">Ingresos</th><th class="num">Coste/plato</th><th class="num">Dep. perdidos</th><th class="num">Beneficio</th><th class="num">Real/plato</th><th class="num">Estimado/plato</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
        : '<p class="chart-empty">Sin ventas en este periodo.</p>'
    }
    <p class="muted small">Apuntes: ${c.ventas} ventas · ${c.publicadas} publicadas · ${c.compras} compras · ${c.fabricadas} fabricadas · ${c.devueltas} devueltas${
      s.unmatchedReturns ? ` · ${s.unmatchedReturns} devueltas sin publicación previa` : ''
    }. Ingresos = bruto − comisión.${c.fabricadas ? '' : ' Sin fabricadas: coste por plato desconocido (—).'}</p>`;
}

function renderCharts(): void {
  const el = $('#tab-graficos');
  if (!libroSize(libro)) {
    el.innerHTML = `<h2>📈 Gráficos</h2>${statsToolbar()}${libroEmpty()}`;
    return;
  }
  const o = statsOptions();
  const s = computeStats(libro, o);
  const t = s.totals;
  const card = (title: string, body: string) => `<section class="chart-card"><h3>${esc(title)}</h3>${body}</section>`;
  const byProfit = s.dishes.map((d) => ({ label: d.name, value: d.profit }));
  const perDish = s.dishes
    .filter((d) => d.profitPerDish !== null)
    .map((d) => ({ label: d.name, value: d.profitPerDish as number, compare: d.estimatedPerDish }))
    .sort((a, b) => b.value - a.value);
  const scatter = s.dishes
    .filter((d) => d.units > 0 && d.profitPerDish !== null)
    .map((d) => ({ label: d.name, x: d.units, y: d.profitPerDish as number, size: d.profit }));
  const totals = t.income || t.cost || t.lostDeposits
    ? barChart(
        [
          { label: 'Ingresos', value: t.income },
          { label: 'Coste', value: -t.cost },
          { label: 'Depósitos perdidos', value: -t.lostDeposits },
          { label: 'Beneficio', value: t.profit },
        ]
      )
    : emptyChart('Sin datos en este periodo.');
  el.innerHTML = `<h2>📈 Gráficos</h2>${statsToolbar()}
    <div class="charts">
      ${card('Beneficio real por plato', barChart(byProfit))}
      ${card('Beneficio por día', dailyChart(dailyProfit(libro, o)))}
      ${card('Beneficio por plato vs. vendidos', scatterChart(scatter))}
      ${card('Ingresos, coste y pérdidas', totals)}
      ${card('Real vs. estimado (por plato)', barChart(perDish, { valueLabel: 'Real', compareLabel: 'Estimado' }))}
    </div>`;
}

// ---------------------------------------------------------------- owner account (synced from the PC)

let ownerUser: string | null = null;
let synced: SyncedData | null = null;
let syncedEtag: string | null = null;
let syncError = '';
let syncBusy = false;
/** settingsAt of the server settings already applied or saved by this page. */
let settingsAt = 0;
let pushedSettings = '';
let pushTimer: ReturnType<typeof setTimeout> | null = null;
const PLAN_KEY = 'cocina-forever:auto-plan';

interface AutoPlan {
  /** synced.updatedAt the plan was made for. */
  sig: number;
  at: number;
  pc: number;
}

function readAutoPlan(): AutoPlan | null {
  try {
    return JSON.parse(localStorage.getItem(PLAN_KEY) ?? 'null') as AutoPlan | null;
  } catch {
    return null;
  }
}

function currentSettings(): string {
  return JSON.stringify(settingsFromState(state, scan?.chosen ?? null));
}

/** Saves the planner settings on the server (debounced) so every device uses the same ones. */
function scheduleSettingsPush(): void {
  if (!ownerUser || !synced) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    const body = currentSettings();
    if (body === pushedSettings) return;
    pushedSettings = body;
    saveSettings(JSON.parse(body))
      .then((at) => {
        settingsAt = at;
      })
      .catch((err: unknown) => {
        pushedSettings = '';
        syncError = `No se pudieron guardar los ajustes: ${err instanceof Error ? err.message : err}`;
        renderAccount();
      });
  }, 800);
}

/** New data from the PC: recipes, scan and Libro de Subasta replace the manual file loading. */
function applySynced(d: SyncedData): void {
  synced = d;
  let houseChanged = false;
  if (d.settings && d.settingsAt > settingsAt) {
    houseChanged = applySettings(state, d.settings);
    settingsAt = d.settingsAt;
    pushedSettings = JSON.stringify(d.settings);
  }
  for (const [pj, r] of Object.entries(d.recipes)) state.known[pj] = r.known;
  if (!d.settings?.character && (state.character === DEFAULT_CHARACTER || !d.recipes[state.character])) {
    state.character = latestCharacter(d) ?? state.character;
  }
  if (d.scan) {
    scan = {
      fileTime: d.scan.fileTime,
      realms: d.scan.realms,
      unreadable: d.scan.unreadable,
      chosen: d.settings?.scanRealm ?? scan?.chosen ?? null,
    };
    saveScan(scan);
  }
  if (d.libro) {
    libro = mergeLibro(libro, d.libro.libro).libro;
    void saveHistory(libro);
  }
  saveState(state);
  if (!d.settings) scheduleSettingsPush();
  if (houseChanged) void fetchData();
  autoPlan();
}

/**
 * When the PC brings new data, the plan is rebuilt with ✨ Sugerir's logic and the saved
 * settings. Manual edits of «Hacer» stay until the next upload.
 */
function autoPlan(): void {
  if (!ownerUser || !synced || !data || !synced.updatedAt) return;
  if (readAutoPlan()?.sig === synced.updatedAt) return;
  computeRows();
  const picks = suggest(rowsCache, 5, state.budgetGold === null ? null : Math.round(state.budgetGold * 10000));
  state.plan = Object.fromEntries(picks);
  saveState(state);
  try {
    localStorage.setItem(PLAN_KEY, JSON.stringify({ sig: synced.updatedAt, at: Math.floor(Date.now() / 1000), pc: pcDataTime(synced) }));
  } catch {
    // Without storage the plan is just rebuilt on the next visit.
  }
}

async function pollSynced(force = false): Promise<void> {
  if (!ownerUser || syncBusy) return;
  syncBusy = true;
  try {
    const result = await fetchSynced(force ? null : syncedEtag);
    syncError = '';
    if (result.status === 'logged-out') {
      ownerUser = null;
      synced = null;
      syncedEtag = null;
    } else if (result.status === 'ok') {
      syncedEtag = result.etag;
      applySynced(result.data);
    }
    if (force && synced) {
      flash = synced.lastUpload ? `Datos de tu PC al día (última subida ${fileTime(synced.lastUpload.at * 1000)})` : 'Tu PC todavía no ha subido nada';
    }
  } catch (err) {
    syncError = `No se pudo sincronizar: ${err instanceof Error ? err.message : err}`;
  } finally {
    syncBusy = false;
  }
  renderAll();
}

function renderAccount(): void {
  const el = $('#account');
  const line = $('#syncLine');
  if (!ownerUser) {
    el.innerHTML = '<button id="loginOpen" class="btn" type="button" title="Entra para ver lo que sube tu PC">🔑 Entrar</button>';
    line.hidden = true;
    return;
  }
  el.innerHTML = `<button id="syncNow" class="btn btn-gold" type="button" title="Vuelve a leer lo último que subió tu PC" ${syncBusy ? 'disabled' : ''}>🔄 Sincronizar</button>
    <button id="logoutBtn" class="btn btn-icon" type="button" title="Salir (${esc(ownerUser)})" aria-label="Salir">🚪</button>`;
  const parts: string[] = [];
  if (synced) {
    const at = (label: string, t: number | undefined) => (t ? `<span>${label} <b>${esc(fileTime(t * 1000))}</b></span>` : '');
    const latestRecipes = Math.max(0, ...Object.values(synced.recipes).map((r) => r.syncedAt));
    parts.push(
      '<span>Sincronizado:</span>',
      at('recetas', latestRecipes || undefined),
      at('escaneo', synced.scan?.syncedAt),
      at('libro', synced.libro?.syncedAt)
    );
    const plan = readAutoPlan();
    if (plan && plan.sig === synced.updatedAt) {
      parts.push(`<span class="flash">Plan actualizado ${esc(fileTime(plan.at * 1000))} (datos de tu PC ${esc(fileTime(plan.pc * 1000))})</span>`);
    }
    const warn = staleWarning(synced, Math.floor(Date.now() / 1000));
    if (warn) parts.push(`<span class="err">${esc(warn)}</span>`);
  }
  if (syncError) parts.push(`<span class="err">${esc(syncError)}</span>`);
  line.innerHTML = parts.filter(Boolean).join('');
  line.hidden = parts.length === 0;
}

function bindAccount(): void {
  const dialog = $('#login') as HTMLDialogElement;
  $('#account').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'loginOpen') {
      $('#loginError').textContent = '';
      dialog.showModal();
      $<HTMLInputElement>('#loginUser').focus();
    } else if (t.id === 'syncNow') {
      void pollSynced(true);
    } else if (t.id === 'logoutBtn') {
      void logout().then(() => {
        ownerUser = null;
        synced = null;
        syncedEtag = null;
        flash = 'Has salido: la página vuelve a leer solo los archivos que cargues';
        renderAll();
      });
    }
  });
  $('#loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const user = $<HTMLInputElement>('#loginUser').value.trim();
    const password = $<HTMLInputElement>('#loginPassword');
    login(user, password.value)
      .then((name) => {
        ownerUser = name;
        password.value = '';
        dialog.close();
        void pollSynced(true);
      })
      .catch((err: unknown) => {
        $('#loginError').textContent = err instanceof Error ? err.message : String(err);
      });
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') void pollSynced();
  }, POLL_MS);
  window.addEventListener('focus', () => void pollSynced());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void pollSynced();
  });
}

// ---------------------------------------------------------------- files

interface ReadFile {
  name: string;
  text: string;
  lastModified: number;
  /** Character the file belongs to, when its folder says so. */
  character?: string;
}

/** Applies one player file to the state, exactly like a dropped file. Returns a status message. */
function ingest(file: ReadFile): string {
  const { name, text } = file;
  if (text.includes('AUCTIONATOR_PRICE_DATABASE')) return ingestAuctionator(file);
  if (text.includes('LibroDeSubastaDB')) return ingestLibro(parseLibro(text), 'Libro de Subasta');
  if (/\.json$/i.test(name) && text.includes('libroDeSubasta')) return ingestLibro(importLibroBackup(text), 'Copia del historial');
  if (text.includes('CraftProfitCharDB')) {
    const recipes = parseCraftProfit(text);
    const cooking = cookingProducts(data?.recipes ?? [], STATIC_DATA);
    const known = recipes.filter((r) => cooking.has(r.product));
    if (file.character) state.character = file.character;
    state.known[state.character] = known.map((r) => ({ product: r.product, min: r.min, max: r.max }));
    return `CraftProfit: ${known.length} recetas de cocina para ${state.character}`;
  }
  return `${name}: no parece CraftProfit.lua, Auctionator.lua ni LibroDeSubasta.lua`;
}

const LIST_LABEL: Record<ListName, string> = {
  compras: 'compras',
  publicadas: 'publicadas',
  ventas: 'ventas',
  caducadas: 'caducadas',
  canceladas: 'canceladas',
  fabricadas: 'fabricadas',
};

/** Merges a Libro de Subasta file (or backup) into the stored history; nothing is ever removed. */
function ingestLibro(incoming: Libro, label: string): string {
  const { libro: merged, added } = mergeLibro(libro, incoming);
  libro = merged;
  confirmClear = false;
  void saveHistory(libro).then((ok) => {
    if (!ok) {
      flash = 'No se pudo guardar el historial en este navegador: se perderá al cerrar la página.';
      renderHeader();
    }
  });
  const news = LIST_NAMES.filter((l) => added[l] > 0).map((l) => `${added[l]} ${LIST_LABEL[l]}`);
  return `${label}: ${news.length ? `nuevo ${news.join(', ')}` : 'nada nuevo'} (${libroSize(libro)} apuntes guardados)`;
}

/** Auctionator.lua: keeps the cooking prices of every readable realm/faction. */
function ingestAuctionator(file: ReadFile): string {
  const ids = cookingIds();
  const parsed = parseAuctionator(file.text, { fileTime: Math.floor(file.lastModified / 1000), keep: (id) => ids.has(id) });
  scan = { fileTime: parsed.fileTime, realms: parsed.realms, unreadable: parsed.unreadable, chosen: scan?.chosen ?? null };
  saveScan(scan);
  const { key, candidates } = activeScan();
  const realm = parsed.realms.find((r) => r.key === key);
  if (realm) return `Auctionator: ${Object.keys(realm.items).length} precios de cocina (${realm.key})`;
  if (candidates.length > 1) return 'Auctionator: elige el reino del escaneo arriba';
  return 'Auctionator: no hay precios legibles en el archivo';
}

function ingestAll(files: ReadFile[], extra: string[] = []): void {
  const messages: string[] = [];
  for (const file of files) {
    try {
      messages.push(ingest(file));
      readTimes.set(file.name, file.lastModified);
    } catch (err) {
      messages.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  flash = [...messages, ...extra].join(' · ');
  persist();
  renderAll();
}

async function handleFiles(files: FileList | File[]): Promise<void> {
  const read: ReadFile[] = [];
  for (const file of Array.from(files)) {
    let character: string | undefined;
    if (state.character === DEFAULT_CHARACTER) {
      const fromPath = /([^\\/]+)[\\/]SavedVariables/i.exec((file as File & { webkitRelativePath?: string }).webkitRelativePath ?? '');
      character = fromPath?.[1];
    }
    const text = isAuctionator(file.name) ? binaryString(new Uint8Array(await file.arrayBuffer())) : await file.text();
    read.push({ name: file.name, text, lastModified: file.lastModified, character });
  }
  ingestAll(read);
}

// ---------------------------------------------------------------- WoW folder

/** Auctionator.lua may hold CBOR bytes: it is read as a binary string, one char per byte. */
function isAuctionator(name: string): boolean {
  return /^auctionator\.lua$/i.test(name);
}

async function readEntry(entry: FileEntry, character?: string): Promise<ReadFile> {
  const f = await entry.getFile();
  const text = isAuctionator(entry.name) && f.arrayBuffer ? binaryString(new Uint8Array(await f.arrayBuffer())) : await f.text();
  return { name: entry.name, text, lastModified: f.lastModified, character };
}

/** "🔄 Actualizar": picks the folder the first time, then re-reads the player files. */
async function refreshFromFolder(change = false): Promise<void> {
  if (folderBusy) return;
  folderBusy = true;
  try {
    if (!folder || change) {
      try {
        folder = await pickFolder();
      } catch (err) {
        if ((err as DOMException)?.name !== 'AbortError') flash = `No se pudo abrir la carpeta: ${String(err)}`;
        return;
      }
      await saveFolder(folder);
    }
    folderGranted = await ensureRead(folder, true);
    if (!folderGranted) {
      flash = 'Sin permiso para leer la carpeta. Pulsa Actualizar y acepta el aviso del navegador.';
      return;
    }
    let layout: WtfLayout;
    try {
      layout = await discoverWtf(folder);
    } catch (err) {
      flash = err instanceof WtfError ? err.message : `No se pudo leer la carpeta: ${String(err)}`;
      return;
    }
    folderCharacters = allCharacters(layout).map((c) => c.character);
    const character = pickCharacter(layout, state.character);
    const account = pickAccount(layout, character);
    const auctionator = account?.auctionator ?? layout.accounts.find((a) => a.auctionator)?.auctionator;

    const entries: Promise<ReadFile>[] = [];
    if (character) entries.push(readEntry(character.craftProfit, character.character));
    else if (layout.looseCraftProfit) entries.push(readEntry(layout.looseCraftProfit));
    if (auctionator) entries.push(readEntry(auctionator));
    const libroFile = account?.libro ?? layout.accounts.find((a) => a.libro)?.libro;
    if (libroFile) entries.push(readEntry(libroFile));

    const extra: string[] = [];
    if (!character && folderCharacters.length > 1) {
      extra.push(`Hay ${folderCharacters.length} personajes con CraftProfit.lua: elige uno en Personaje y pulsa Actualizar`);
    } else if (!character && !layout.looseCraftProfit) {
      extra.push('No hay CraftProfit.lua en esa carpeta');
    }
    if (entries.length === 0) {
      flash = extra.join(' · ');
      return;
    }
    ingestAll(await Promise.all(entries), extra);
  } catch (err) {
    flash = `No se pudo leer la carpeta: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    folderBusy = false;
    persist();
    renderAll();
  }
}

async function restoreFolder(): Promise<void> {
  if (!folderSupported) return;
  folder = await loadFolder();
  if (folder) folderGranted = await ensureRead(folder, false).catch(() => false);
  renderHeader();
}

// ---------------------------------------------------------------- events

function numberInput(id: string, value: string): void {
  if (id === 'maxPerDish' || id === 'budgetGold') {
    // Optional fields: empty (or not a positive number) clears them.
    const n = Number(value);
    const v = value.trim() === '' || !Number.isFinite(n) || n <= 0 ? null : n;
    if (id === 'maxPerDish') state.maxPerDish = v === null ? null : Math.max(1, Math.min(10000, Math.floor(v)));
    else state.budgetGold = v === null ? null : Math.min(1_000_000, Math.round(v * 10000) / 10000);
    return;
  }
  const v = Number(value);
  if (!Number.isFinite(v)) return;
  const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
  if (id === 'talent') state.talent = clamp(v, 0, 50);
  if (id === 'share') state.sharePercent = clamp(v, 1, 100);
  if (id === 'ovenMinutes') state.ovenMinutes = clamp(v, 1, 60);
  if (id === 'secondsPerCraft') state.secondsPerCraft = clamp(v, 0.5, 10);
}

function bind(): void {
  const controls = $('#controls');
  controls.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'files' && t.files) {
      void handleFiles(t.files);
      return;
    }
    if (t.id === 'character') state.character = t.value.trim() || DEFAULT_CHARACTER;
    else if (t.id === 'house') {
      const [region = state.region, ruleset = state.ruleset, faction = state.faction] = t.value.split('|');
      state.region = region;
      state.ruleset = ruleset;
      state.faction = faction as Faction;
      persist();
      void fetchData();
      return;
    } else if (t.id === 'onlyKnown') state.onlyKnown = t.checked;
    else if (t.id === 'hideLosing') state.hideLosing = t.checked;
    else numberInput(t.id, t.value);
    persist();
    renderAll();
  });
  controls.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'suggest') {
      const picks = suggest(rowsCache, 5, state.budgetGold === null ? null : Math.round(state.budgetGold * 10000));
      state.plan = Object.fromEntries(picks);
      const budget = state.budgetGold === null ? '' : ` (máx. ${num(state.budgetGold, 2)} oro)`;
      flash = picks.size ? `Sugeridas ${picks.size} recetas${budget}` : `Nada que sugerir con estos precios${budget}`;
      persist();
      renderAll();
    } else if (t.id === 'filesPick') {
      $<HTMLInputElement>('#files').click();
    } else if (t.id === 'folderRefresh' || t.id === 'folderChange') {
      void refreshFromFolder(t.id === 'folderChange');
    } else if (t.id === 'showAll') {
      clearFilters(state);
      persist();
      renderAll();
    } else if (t.id === 'clear') {
      state.plan = {};
      flash = '';
      persist();
      renderAll();
    }
  });
  // <details> "toggle" does not bubble: listen in the capture phase.
  controls.addEventListener(
    'toggle',
    (e) => {
      const t = e.target as HTMLDetailsElement;
      if (t.id !== 'settings' || t.open === settingsOpen) return;
      settingsOpen = t.open;
      writeFlag(SETTINGS_OPEN_KEY, settingsOpen);
    },
    true
  );
  bindPageDrop();

  $('#source').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id !== 'scanClear') return;
    scan = null;
    saveScan(null);
    flash = 'Escaneo quitado: solo precios de Umbral';
    renderAll();
  });
  $('#source').addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.id !== 'scanRealm' || !scan) return;
    scan.chosen = t.value || null;
    saveScan(scan);
    scheduleSettingsPush();
    renderAll();
  });

  window.addEventListener('hashchange', () => {
    tab = tabFromHash();
    renderTabs();
  });
  for (const id of ['#tab-estadisticas', '#tab-graficos']) {
    $(id).addEventListener('change', (e) => {
      const t = e.target as HTMLSelectElement;
      if (t.id === 'statsPj') state.statsPj = t.value;
      else if (t.id === 'statsRange') state.statsRange = t.value as UiState['statsRange'];
      else if (t.id === 'statsMaterials') state.statsMaterials = t.value as UiState['statsMaterials'];
      else return;
      persist();
      renderTabs();
    });
    $(id).addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('button');
      if (!t) return;
      if (t.id === 'libroExport') {
        downloadText(`libro-de-subasta-${new Date().toISOString().slice(0, 10)}.json`, exportLibro(libro));
      } else if (t.id === 'libroClear' || t.id === 'libroClearNo') {
        confirmClear = t.id === 'libroClear';
        renderTabs();
      } else if (t.id === 'libroClearYes') {
        libro = emptyLibro();
        confirmClear = false;
        void clearHistory();
        flash = 'Historial del Libro de Subasta borrado';
        renderAll();
      } else if (t.id === 'useTalent') {
        state.talent = Number(t.dataset.talent);
        flash = `Talento puesto a ${state.talent} %`;
        persist();
        renderAll();
      }
    });
  }

  $('#recipes').addEventListener('click', (e) => {
    const th = (e.target as HTMLElement).closest('th[data-sort]') as HTMLElement | null;
    if (!th) return;
    const key = th.dataset.sort as SortKey;
    state.sort = state.sort.key === key ? { key, dir: state.sort.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' ? 1 : -1 };
    persist();
    renderTable();
  });
  $('#recipes').addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (!t.classList.contains('make')) return;
    const v = Math.max(0, Math.floor(Number(t.value) || 0));
    if (v > 0) state.plan[t.dataset.product as string] = v;
    else delete state.plan[t.dataset.product as string];
    t.closest('tr')?.classList.toggle('planned', v > 0);
    persist();
    renderShopping();
  });

  $('#shopping').addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'copyAuctionator') {
      const text = auctionatorText();
      const status = $('#copyStatus');
      if (!text.includes('^')) {
        status.textContent = 'No hay nada que comprar en la subasta.';
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = '¡Copiado! En Auctionator: Comprar › Importar.';
      } catch {
        window.prompt('Copia este texto para Auctionator:', text);
      }
    } else if (t.classList.contains('vendor-edit')) {
      const id = t.dataset.id as string;
      const current = state.vendorOverrides[id];
      const answer = window.prompt(
        `Precio de vendedor de ${nameOf(Number(id)).es} en cobre (vacío = quitar):`,
        current !== undefined ? String(current) : ''
      );
      if (answer === null) return;
      const v = Math.round(Number(answer));
      if (answer.trim() === '' || !Number.isFinite(v) || v <= 0) delete state.vendorOverrides[id];
      else state.vendorOverrides[id] = v;
      persist();
      renderAll();
    }
  });
}

/** The whole page accepts dropped player files; an overlay shows while dragging files over it. */
function bindPageDrop(): void {
  const overlay = $('#dropOverlay');
  let depth = 0;
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    overlay.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) overlay.hidden = true;
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    if (e.dataTransfer?.files.length) void handleFiles(e.dataTransfer.files);
  });
}

// ---------------------------------------------------------------- start

tab = tabFromHash();
bind();
bindAccount();
setupTutorial($('#help') as HTMLDialogElement, $('#helpOpen'), safeLocalStorage());
renderAll();
void restoreFolder();
void loadHistory().then((stored) => {
  // A file read before the stored history arrived is merged on top of it.
  libro = mergeLibro(stored, libro).libro;
  libroLoaded = true;
  renderAll();
});
void fetchData();
setInterval(() => void fetchData(), REFRESH_MS);
void fetchMe().then((user) => {
  ownerUser = user;
  if (user) void pollSynced();
  else renderAccount();
});
