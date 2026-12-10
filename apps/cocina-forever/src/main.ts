import './style.css';
import { auctionatorList } from './core/auctionator.js';
import {
  buildRows,
  dishesPerCraft,
  feeFor,
  OVEN_ITEM_ID,
  shoppingList,
  suggest,
  SUGGEST_DISHES,
  tickedPlan,
  tickedProfit,
  totalProfit,
  fillPlan,
  costPerDish,
  breakEvenPrice,
  usualPrice,
  ahPrice,
  type PriceContext,
  type RecipeRow,
  type Settings,
  type ShoppingList,
  unitPrice,
} from './core/calc.js';
import { planner, PLANNER_OVERHEAD } from './core/planner.js';
import {
  appNameIndex,
  emptyLibro,
  exportLibro,
  libroSize,
  mergeLibro,
  stockTotals,
  type Libro,
} from './core/libro.js';
import { ladderCost, wallUnits } from './core/depth.js';
import { MIN_SAMPLES, paidPrices, priceVerdict, recipeIngredientsVerdict, SOLID_SAMPLES, verdictOrder, type PriceVerdict } from './core/trends.js';
import { publishAdvice, recipePaybackDays } from './core/publish.js';
import { alerts } from './core/alerts.js';
import { recipeItemName } from './core/recipe-name.js';
import { limitText } from './core/limit.js';
import { buildPriceContext, cookingProducts } from './core/plan.js';
import { dishProfits, type ProfitOptions, type ProfitReport } from './core/profit.js';
import { characters as libroCharacters, computeStats, dailyProfit, type Stats, type StatsOptions } from './core/stats.js';
import { moneyHtml, moneyLabel } from './core/money.js';
import { CHECK_MIN_HOURS, checkNotes, type CheckNote, type SalesCheck } from './core/salescheck.js';
import { pickRealm, type PriceSource } from './core/scan.js';
import { applyScan as applyLibroScan } from './core/game-scan.js';
import { salesByHour } from './core/sales-by-hour.js';
import type { DataPayload, Faction, ItemName } from './core/types.js';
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
  setTicked,
  tickedFor,
  type StoredScan,
  type SortKey,
  type UiState,
} from './ui/store.js';
import { safeLocalStorage, setupTutorial } from './ui/tutorial.js';
import {
  applySettings,
  fetchMe,
  fetchSalesCheck,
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
import { barChart, dailyChart, emptyChart, scatterChart } from './ui/charts.js';
import { clearHistory, downloadText, forgetLegacyFolder, loadHistory, saveHistory } from './ui/history.js';

const REFRESH_MS = 5 * 60 * 1000;
const ICON_URL = 'https://wow.zamimg.com/images/wow/icons/large/';
const UMBRAL_HOME = 'https://umbralmarket.com/forever';

const state: UiState = loadState();
let data: DataPayload | null = loadCachedData<DataPayload>();
let loadError = '';
let flash = '';

let scan: StoredScan | null = loadScan();
/** Item id -> where its auction price came from, refreshed by priceContext(). */
let priceSources: Record<string, PriceSource> = {};
/** Merged «Libro de Subasta» history (IndexedDB). */
let libro: Libro = emptyLibro();
let libroLoaded = false;
let confirmClear = false;
type Tab = 'recetas' | 'estadisticas' | 'graficos' | 'materias';
/** «Materias primas»: ingredients of every recipe instead of only the known ones. */
let materialsAll = false;
let alertsExpanded = false;
let tab: Tab = 'recetas';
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
  return `<a class="item ${cls}" href="${esc(itemUrl(id))}" target="_blank" rel="noopener">${esc(itemDisplayName(id) || n.es || `#${id}`)}</a>`;
}

function itemDisplayName(id: number): string {
  const dish = data?.recipes.find((recipe) => recipe.taughtBy.includes(id));
  if (STATIC_DATA.items[id]?.es || data?.extraNames[id]?.es) return nameOf(id).es;
  return dish ? recipeItemName(nameOf(dish.product).es) : nameOf(id).es;
}

function ownedLabel(id: number): string {
  const total = stockTotalsForLibro().get(id);
  if (!total) return '';
  const places = ['bolsas', 'banco', 'correo', 'subasta'] as const;
  const detail = Object.entries(libro.stock).map(([pj, s]) => `${pj}: ${places.map(p => `${p} ${s[p][String(id)] ?? 0}`).join(', ')}`).join('\n');
  return `<small class="owned" title="${esc(detail)}">tienes ${num(total.total)}</small>`;
}

function ownedStock(): Map<number, number> {
  return new Map([...stockTotalsForLibro()].map(([id, total]) => [id, total.total] as [number, number]));
}

const hourSalesCache = new WeakMap<object, ReturnType<typeof salesByHour>>();
const stockTotalsCache = new WeakMap<object, ReturnType<typeof stockTotals>>();

function hourSalesForLibro(): ReturnType<typeof salesByHour> {
  let result = hourSalesCache.get(libro);
  if (!result) { result = salesByHour(libro.ventas); hourSalesCache.set(libro, result); }
  return result;
}

function stockTotalsForLibro(): ReturnType<typeof stockTotals> {
  let result = stockTotalsCache.get(libro);
  if (!result) { result = stockTotals(libro.stock); stockTotalsCache.set(libro, result); }
  return result;
}

function sellTiming(id: number): string {
  const s = hourSalesForLibro().find(x => x.id === id && x.units >= 50);
  return s ? `Se vende más: ${s.bestStart}–${s.bestEnd} h` : '';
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
    trends: data?.trends?.items,
    scanItems: ownerUser ? activeScan().items : null,
    staticItems: STATIC_DATA.items,
    vendorOverrides: state.vendorOverrides,
  });
  priceSources = sources;
  if (data?.depth) ctx.depth = data.depth;
  if (ctx.depth) for (const [id, source] of Object.entries(sources)) if (source === 'scan') delete ctx.depth.items[id];
  const gameScan = ownerUser ? libro.escaneo : null;
  const scanTimes = Object.fromEntries(Object.entries(activeScan().items ?? {}).map(([id, item]) => [id, item.time]));
  const applied = applyLibroScan(ctx, gameScan, data?.updated ?? 0, Date.now() / 1000, scanTimes);
  if (gameScan && applied.count) for (const [id, item] of Object.entries(gameScan.items)) {
    if (item.t >= Math.max(data?.updated ?? 0, scanTimes[id] ?? 0) && item.t <= Date.now() / 1000 && Date.now() / 1000 - item.t < 6 * 3600 && item.min > 0) priceSources[id] = 'scan';
  }
  return applied.ctx;
}

/** The scan realm matching the chosen house, its candidates and its prices. */
function activeScan(): { key: string | null; candidates: string[]; items: StoredScan['realms'][number]['items'] | null } {
  if (!scan) return { key: null, candidates: [], items: null };
  const { key, candidates } = pickRealm(scan.realms.map((r) => r.key), state.faction, scan.chosen);
  return { key, candidates, items: scan.realms.find((r) => r.key === key)?.items ?? null };
}

/**
 * Shows the source time for the auction price used for this item.
 */
function sourceTag(id: number, outlier = false): string {
  if (!priceSources[id]) return '';
  if (outlier) {
    const trend = data?.trends?.items[String(id)];
    return trend ? `<span class="src" title="Precio habitual: mediana de ${trend[5]} lecturas desde ${timeLocal(trend[6])}">Habitual</span>` : '';
  }
  const src = priceSources[id];
  const scanItem = activeScan().items?.[String(id)];
  const gameItem = ownerUser ? libro.escaneo?.items[String(id)] : undefined;
  const time = src === 'scan' ? Math.max(gameItem?.t ?? 0, scanItem?.time ?? 0) : data?.updated ?? 0;
  return `<span class="src" title="Precio del ${src === 'scan' ? 'escaneo del juego' : 'snapshot de Blizzard'}: ${time ? timeLocal(time) : 'hora desconocida'}">${src === 'scan' ? 'Escaneo' : 'Blizzard'}</span>`;
}

function plan(): Map<number, number> {
  return new Map(
    Object.entries(state.plan)
      .map(([k, v]) => [Number(k), Math.max(0, Math.floor(v))] as [number, number])
      .filter(([, v]) => v > 0)
  );
}

/** The plan limited to the recipes ticked for the shopping list. */
function shoppingPlan(): Map<number, number> {
  return tickedPlan(plan(), tickedFor(state));
}

/** Header checkbox: checked when every recipe with «Hacer» is ticked, mixed when only some are. */
function syncTickAll(): void {
  const all = document.querySelector<HTMLInputElement>('#tickAll');
  if (!all) return;
  const planned = [...plan().keys()];
  const ticked = tickedFor(state);
  const on = planned.filter((p) => ticked.has(p)).length;
  all.checked = planned.length > 0 && on === planned.length;
  all.indeterminate = on > 0 && on < planned.length;
  all.title = all.checked ? 'Quitar todas las marcas' : 'Marcar todas las recetas con «Hacer»';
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

/** Local day and time, e.g. «09/12 13:20». */
function dateLocal(unix: number): string {
  if (!unix) return '—';
  return new Date(unix * 1000).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function timeLocal(unix: number): string {
  if (!unix) return '—';
  return new Date(unix * 1000).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function num(n: number, digits = 0): string {
  return n.toLocaleString('es-ES', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

const SIDE: Record<string, string> = { a: 'Alianza', h: 'Horda' };

function learnText(product: number, taughtBy: number[]): string {
  const src = STATIC_DATA.sources[product];
  if (src === null || (src === undefined && taughtBy.length === 0)) return 'Instructor de cocina';
  if (!src) return taughtBy.length ? taughtBy.map(itemDisplayName).join(', ') : '—';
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
  const characters = [...new Set([state.character, ...Object.keys(state.known)])].filter(Boolean);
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
        <span class="worth">Planificar: <input id="planBudget" type="number" min="0" step="0.01" value="${state.budgetGold ?? ''}" placeholder="oro" aria-label="Presupuesto de oro"> o · <input id="planHours" type="number" min="0.25" max="24" step="0.25" value="${state.planHours}" aria-label="Horas para cocinar"> h <button id="plan" class="btn" type="button">Planificar</button></span>
        <button id="clear" class="btn" type="button">Vaciar</button>
      </span>
    </div>
    <details id="settings" class="settings recipe-only" ${settingsOpen ? 'open' : ''}>
      <summary>⚙️ Ajustes</summary>
      <div class="ctl-row">
        ${numField('talent', 'Talento %', 'Legado Maestro cocinero: 10 % por rango de sacar un plato extra', state.talent, 'min="0" max="50" step="10"')}
        ${numField('share', 'Cuota %', 'Parte de lo que se vende al día que quieres cubrir', state.sharePercent, 'min="1" max="100"')}
        ${numField('maxPerDish', 'Máx. recetas/plato', 'Ventas/día: sin datos fiables; no hay límite automático todavía', state.maxPerDish, 'min="1" max="10000" placeholder="auto"')}
        ${numField('minCrafts', 'Recetas mín.', '✨ Sugerir propone al menos estas recetas de cada plato (con el talento dan más platos), y solo si siguen dejando beneficio a esa cantidad', state.minCrafts, 'min="1" max="100000" step="1"')}
        ${numField('minSoldPerDay', 'Ventas mín./día', '✨ Sugerir no puede filtrar por ventas mientras no haya una cifra fiable', state.minSoldPerDay, 'min="0" max="1000000" step="1"')}
        ${numField('budgetGold', 'Oro máx.', 'Presupuesto de ✨ Sugerir en oro. Vacío = sin límite', state.budgetGold, 'min="0.01" max="1000000" step="0.01" placeholder="sin límite"')}
        ${numField('ovenMinutes', 'Horno min', 'Minutos que dura el Horno de hierro puesto', state.ovenMinutes, 'min="1" max="60"')}
        ${numField('secondsPerCraft', 's/receta', "Segundos por receta (Cookie's Stirring Rod: −25 %)", state.secondsPerCraft, 'min="0.5" max="10" step="0.25"')}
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

/** One small muted line: recipes known, history size and the last message. */
function renderFileStatus(): string {
  const knownCount = knownFor(state).size;
  const fromFile = (state.known[state.character]?.length ?? 0) > 0;
  const parts = [
    `<span class="recipe-only">${knownCount} recetas${fromFile ? '' : ' (lista inicial)'}</span>`,
    libroSize(libro) ? `<span>Libro ${libroSize(libro)} apuntes</span>` : '',
    flash ? `<span class="flash">${esc(flash)}</span>` : '',
  ].filter(Boolean);
  const details = [
    fromFile ? `Recetas de CraftProfit.lua (${state.character})` : 'Lista inicial de recetas: entra con 🔑 para usar las que sube tu PC',
    scan ? `Escaneo de Auctionator del ${fileTime(scan.fileTime * 1000)}` : '',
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
  const credit = `<a class="credit" href="${UMBRAL_HOME}" target="_blank" rel="noopener">Umbral Market</a>`;
  if (!data) {
    el.removeAttribute('title');
    el.innerHTML = `${loadError ? `<span class="err">⚠ ${esc(loadError)}</span>` : 'Cargando precios…'} · ${credit}`;
    return;
  }
  const faction = { alliance: 'Alianza', horde: 'Horda', neutral: 'Blackwater' }[data.faction];
  el.title = `Precios: foto de Blizzard ${data.updated ? timeLocal(data.updated) : 'sin datos'}; escaneo del juego en cada objeto. Umbral Market, leído ${timeLocal(data.scanned)}, caché ${timeLocal(data.fetchedAt)} · casa ${data.house}`;
  el.innerHTML = `
    <span>🕒 <b>Foto de Blizzard ${shortUtc(data.updated)}</b></span><span class="sep"> · </span><span>${esc(data.region.toUpperCase())} ${esc(data.label)} ${faction}</span>
    ${renderScanSource()}
    ${ownerUser && libro.escaneo ? (() => { const n = Object.values(libro.escaneo!.items).filter(i => i.t >= data!.updated && Date.now() / 1000 - i.t < 21600).length; const mins = Math.max(0, Math.floor((Date.now() / 1000 - libro.escaneo!.t) / 60)); return n ? `<span class="sep"> · </span><span>Escaneo del juego de hace ${mins} min (${n} objetos)</span>` : ''; })() : ''}
    ${loadError ? `<span class="sep"> · </span><span class="err" title="${esc(loadError)}">⚠ datos antiguos</span>` : ''}
    <span class="sep"> · </span>${credit}`;
}

function renderScanSource(): string {
  if (!ownerUser || !scan || !data) return '';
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

const OWN_SALES_TITLE = 'Estimación propia (fotos horarias de Blizzard)';

function computeRows(): RecipeRow[] {
  if (!data) return [];
  rowsCache = buildRows({
    recipes: data.recipes,
    known: knownFor(state),
    ovenRecipes: new Set(STATIC_DATA.ovenRecipes),
    ctx: priceContext(),
    settings: settings(),
    ownSales: data.ownSales,
    plan: plan(),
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
    case 'goldPerHour':
      return (r.profit ?? -Infinity) * 3600 / (Math.max(0.001, settings().secondsPerCraft) * PLANNER_OVERHEAD);
    case 'total':
      return totalProfit(r.profit, state.plan[r.product] ?? 0) ?? -Infinity;
    case 'cost':
      return costPerDish(r) ?? -Infinity;
    case 'breakeven':
      return breakEvenPrice(r, settings().fee) ?? -Infinity;
    case 'price':
      return r.sell?.price ?? -Infinity;
    case 'publish':
      return publishAdvice(r, priceContext(), data?.trends?.items, settings())?.precio ?? -Infinity;
    case 'ownSales':
      return r.ownSoldPerDay ?? -Infinity;
    case 'make':
      return state.plan[r.product] ?? 0;
  }
}

/** «Hacer» header box: a number there is copied to every recipe the table shows (0 clears them). */
const MAKE_ALL_INPUT = `<input id="makeAll" class="make make-all" type="number" min="0" step="1" inputmode="numeric" placeholder="Todas" title="Escribe un número y pulsa Enter: se pone en «Hacer» de todas las recetas que se ven (0 las vacía)" aria-label="Poner la misma cantidad en «Hacer» de todas las recetas que se ven">`;

const COLUMNS: [SortKey, string, string][] = [
  ['make', 'Hacer', 'num'],
  ['name', 'Plato', ''],
  ['known', 'Sé', 'center'],
  ['oven', 'Dónde', 'center'],
  ['ownSales', 'Ventas/día', 'num'],
  ['cost', 'Coste/plato', 'num'],
  ['breakeven', 'Vender desde', 'num'],
  ['price', 'Precio venta', 'num'],
  ['publish', 'Publicar a', 'num'],
  ['profit', 'Beneficio/receta', 'num'],
  ['goldPerHour', 'Oro/hora', 'num'],
  ['total', 'Ganancia total', 'num'],
];

function moneyClass(c: number | null): string {
  return c === null || c === 0 ? '' : c > 0 ? 'pos' : 'neg';
}

/** «Vender desde» in red when the current price is already below it (selling now loses money). */
function breakEvenCls(r: RecipeRow): string {
  const min = breakEvenPrice(r, settings().fee);
  return min !== null && r.sell && r.sell.price < min ? 'neg' : '';
}

function totalCell(total: number | null): string {
  return total === null ? '—' : moneyHtml(total);
}

/** «Ganancia estimada (marcadas)»: the ticked rows' «Ganancia total», summed under the table. */
function tickedTotalFoot(): string {
  const sum = tickedProfit(rowsCache, plan(), tickedFor(state));
  return `<tfoot><tr class="ticked-total"><td colspan="13" class="num">Ganancia estimada (marcadas)</td><td id="tickedTotal" class="num ${moneyClass(sum)}">${moneyHtml(sum)}</td></tr></tfoot>`;
}

const COST_TITLE =
  'Lo que te cuesta cada plato: ingredientes (y horno) entre los platos que da la receta, con el talento. Con «Hacer», cada ingrediente de subasta cuenta la media de las unidades más baratas que necesitas comprar';
const BREAKEVEN_TITLE = 'Precio mínimo por plato para no perder dinero, ya descontada la comisión de la subasta';

function profitClass(p: number | null): string {
  return p === null ? '' : p > 0 ? 'pos' : 'neg';
}

/**
 * Small line under «Coste/plato»: are this recipe's ingredients cheap or dear right now against
 * their usual price (🧺 Materias primas)? Empty without history.
 */
function ingredientsHtml(r: RecipeRow, ctx: PriceContext): string {
  const trends = data?.trends;
  if (!trends) return '';
  const v = recipeIngredientsVerdict(r.recipe.reagents, (id) => unitPrice(id, ctx), (id) => trends.items[String(id)]);
  if (!v) return '';
  const pctTxt = ratioText(v.ratio);
  const dot = v.status === 'barato' ? '🟢' : v.status === 'caro' ? '🔴' : '🟡';
  const word = v.status === 'barato' ? 'baratos' : v.status === 'caro' ? 'caros' : 'a precio normal';
  const rows = v.parts
    .map((p) => {
      const isVendor = ctx.vendor[p.id] !== undefined && p.now === ctx.vendor[p.id];
      const usual = p.judged ? moneyHtml(p.usual) : `<span class="muted">${isVendor ? 'vendedor' : 'sin historial'}</span>`;
      const diff = p.judged ? tipDiff(p.now / p.usual, false) : '';
      return `<tr><td class="tip-name">${icon(p.id)} ${esc(itemDisplayName(p.id))}${p.qty > 1 ? ` <span class="muted">×${p.qty}</span>` : ''}</td><td class="num">${moneyHtml(p.now)}</td><td class="num">${usual}</td><td class="num">${diff}</td></tr>`;
    })
    .join('');
  const nowCost = v.parts.reduce((a, p) => a + p.now * p.qty, 0);
  const usualCost = v.parts.reduce((a, p) => a + p.usual * p.qty, 0);
  const tip = `<div class="tip-head">${dot} Ingredientes ${word} <b>${pctTxt}</b></div>
    <table class="tip-table"><thead><tr><th>Ingrediente</th><th class="num">Ahora</th><th class="num">Habitual</th><th></th></tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><td>Una receta</td><td class="num">${moneyHtml(nowCost)}</td><td class="num">${moneyHtml(usualCost)}</td><td class="num">${tipDiff(v.ratio, false)}</td></tr></tfoot></table>
    <p class="tip-note">${v.status === 'barato' ? 'Buen momento para comprar.' : v.status === 'caro' ? 'Si puedes, espera para comprar: ✨ Sugerir no recomienda esta receta.' : 'Están a su precio de siempre.'} Habitual = mediana del precio mínimo en esta subasta, leído cada hora.</p>`;
  return `<small class="ingr price-${v.status}" tabindex="0" data-tip="${esc(tip)}" aria-label="Ingredientes ${word} ${pctTxt}">${dot} ${pctTxt === 'igual' ? '' : pctTxt}</small>`;
}

/** A percentage difference for tooltips, coloured for a buyer (dear = red) or a seller (dear = green). */
function tipDiff(ratio: number, seller: boolean): string {
  const p = Math.round((ratio - 1) * 100);
  if (p === 0) return '<span class="muted">=</span>';
  const good = seller ? p > 0 : p < 0;
  return `<span class="${Math.abs(p) >= 10 ? (good ? 'pos' : 'neg') : 'muted'}">${ratioText(ratio)}</span>`;
}

/**
 * Under «Precio venta»: is the dish selling dear or cheap right now against its usual price
 * (median of this house's hourly history)? 🟢 = dear, a good moment to sell; 🔴 = cheap.
 */
function sellHtml(r: RecipeRow): string {
  if (!r.sell || r.sell.outlier) return '';
  const trend = data?.trends?.items[String(r.product)];
  const usual = usualPrice(r.product, data?.trends?.items);
  if (usual === null || !trend) return '';
  const ratio = r.sell.price / usual;
  const pctTxt = ratioText(ratio);
  const [dot, cls, word] = ratio >= 1.1 ? ['🟢', 'good', 'caro'] : ratio <= 0.9 ? ['🔴', 'bad', 'barato'] : ['🟡', '', 'a su precio normal'];
  const range = trend[5] >= SOLID_SAMPLES ? `${moneyHtml(trend[1])} – ${moneyHtml(trend[2])}` : '<span class="muted">pocos datos</span>';
  const advice =
    ratio >= 1.1
      ? 'Buen momento para vender. ✨ Sugerir calcula con el precio habitual: a este precio puede que no se venda todo.'
      : ratio <= 0.9
        ? 'Mal momento para vender: si puedes, espera a que suba.'
        : 'Se vende a su precio de siempre.';
  const tip = `<div class="tip-head">${dot} ${icon(r.product)} ${esc(nameOf(r.product).es)}: se vende ${word} <b>${pctTxt}</b></div>
    <table class="tip-table"><tbody>
      <tr><td>Ahora</td><td class="num">${moneyHtml(r.sell.price)}</td><td class="num">${tipDiff(ratio, true)}</td></tr>
      <tr><td>Habitual</td><td class="num">${moneyHtml(usual)}</td><td></td></tr>
      <tr><td>Rango normal</td><td class="num">${range}</td><td></td></tr>
      <tr><td>Mín – máx</td><td class="num muted">${moneyHtml(trend[3])} – ${moneyHtml(trend[4])}</td><td></td></tr>
    </tbody></table>
    <p class="tip-note">${advice} Habitual = mediana del precio mínimo en esta subasta, leído cada hora (${num(trend[5])} lecturas).</p>`;
  return `<small class="ingr ${cls}" tabindex="0" data-tip="${esc(tip)}" aria-label="Se vende ${word} ${pctTxt}">${dot} ${pctTxt === 'igual' ? '' : pctTxt}</small>`;
}

/** «Muro» under the sale price: units listed up to 5 % above the cheapest (Blizzard's last snapshot). */
function wallHtml(r: RecipeRow): string {
  const depth = data?.depth;
  if (!depth) return '';
  const wall = wallUnits(depth.items[String(r.product)]);
  const crowded = r.soldPerDay !== null && wall > Math.max(1, r.soldPerDay);
  const title = `${num(wall)} unidades a la venta hasta un 5 % por encima del precio más barato (subasta de Blizzard de las ${timeUtc(depth.at)}). ${r.soldPerDay === null ? 'Ventas/día: sin datos fiables todavía.' : crowded ? 'Son más de las que se venden en un día: tardarás en vender o tendrás que bajar el precio.' : 'Se venden en menos de un día.'}`;
  return `<small class="wall ${crowded ? 'crowded' : ''}" title="${esc(title)}">${num(wall)} u. a ≤ +5 %</small>`;
}

/**
 * Refreshes one row's money cells and the ticked sum without re-rendering the table (keeps focus).
 * «Hacer» changes the ingredients' auction average, so cost, minimum and profit move too.
 */
function syncTotals(product?: number): void {
  if (product !== undefined) {
    computeRows();
    const row = rowsCache.find((r) => r.product === product);
    const cell = (k: string) => document.querySelector<HTMLElement>(`#recipes td[data-${k}="${product}"]`);
    if (row) {
      const total = totalProfit(row.profit, state.plan[product] ?? 0);
      const set = (k: string, cls: string, html: string) => {
        const c = cell(k);
        if (c) {
          c.className = cls;
          c.innerHTML = html;
        }
      };
      set('cost', 'num muted', moneyHtml(costPerDish(row)) + ingredientsHtml(row, priceContext()));
      set('breakeven', `num ${breakEvenCls(row)}`, moneyHtml(breakEvenPrice(row, settings().fee)));
      set('profit', `num ${profitClass(row.profit)}`, row.profit === null ? '—' : moneyHtml(row.profit));
      set('total', `num total-col ${moneyClass(total)}`, totalCell(total));
    }
  }
  const foot = document.querySelector<HTMLElement>('#recipes tfoot');
  if (foot) foot.outerHTML = tickedTotalFoot();
}

/** The rows the table shows with the current filters (unsorted). */
function visibleRows(): RecipeRow[] {
  return computeRows()
    .filter((r) => !state.onlyKnown || r.known)
    .filter((r) => !state.hideLosing || (r.profit ?? 0) > 0);
}

function renderTable(): void {
  const ctx = priceContext();
  computeRows();
  const alertRows = data ? alerts({
    recipes: data.recipes,
    rows: rowsCache,
    known: new Set(knownFor(state).keys()),
    ctx,
    trends: data.trends?.items,
    settings: settings(),
    minSoldPerDay: state.minSoldPerDay,
    libro: ownerUser ? libro : null,
    nameOf: (id) => nameOf(id).es,
  }) : [];
  const shownAlerts = alertsExpanded ? alertRows : alertRows.slice(0, 8);
  const alertHtml = alertRows.length ? `<section class="alerts" aria-label="Avisos">
    <button id="alertsToggle" class="alerts-title" type="button" aria-expanded="${state.alertsOpen}">🔔 Avisos <span class="muted">(${alertRows.length})</span> <span aria-hidden="true">${state.alertsOpen ? '▾' : '▸'}</span></button>
    <div class="alerts-list" ${state.alertsOpen ? '' : 'hidden'}>${shownAlerts.map((a) => {
      const body = a.parts.map((part) => typeof part === 'string'
        ? esc(part).replace(esc(nameOf(a.id).es), itemLink(a.id))
        : moneyHtml(part.money)).join('');
      return `<div class="alert-row">${icon(a.id)}<span>${a.icon} ${body}</span></div>`;
    }).join('')}${alertRows.length > 8 ? `<button id="alertsMore" class="link" type="button">${alertsExpanded ? 'Mostrar menos' : `y ${alertRows.length - 8} más`}</button>` : ''}</div>
  </section>` : '';
  const rows = visibleRows()
    .sort((a, b) => {
      const va = sortValue(a, state.sort.key);
      const vb = sortValue(b, state.sort.key);
      const c = typeof va === 'string' ? va.localeCompare(String(vb), 'es') : va - (vb as number);
      return c * state.sort.dir;
    });

  const head = COLUMNS.map(([key, label, cls]) => {
    const active = state.sort.key === key;
    return `<th class="${cls} sortable ${active ? 'active' : ''}" data-sort="${key}" ${key === 'name' ? 'colspan="2"' : ''} aria-sort="${active ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none'}">${label}${active ? (state.sort.dir === 1 ? ' ▲' : ' ▼') : ''}${key === 'make' ? MAKE_ALL_INPUT : ''}</th>`;
  }).join('');
  const tickHead = `<th class="center tick-col"><input id="tickAll" class="tick" type="checkbox" aria-label="Marcar todas las recetas con «Hacer» para la lista de la compra, o quitar todas las marcas"></th>`;
  const ticked = tickedFor(state);

  const body = rows
    .map((r) => {
      const n = nameOf(r.product);
      const make = state.plan[r.product] ?? '';
      const profitCls = r.profit === null ? '' : r.profit > 0 ? 'pos' : 'neg';
      const total = totalProfit(r.profit, state.plan[r.product] ?? 0);
      const totalCls = moneyClass(total);
      const flags = [
        !r.complete ? '<span class="tag warn" title="Falta el precio de algún ingrediente">coste incompleto</span>' : '',
        r.sell?.outlier ? '<span class="tag warn" title="Pocas unidades y precio muy por encima del habitual">precio raro</span>' : '',
      ].join('');
      const learn = r.known ? '' : `<div class="learn">Se aprende: ${esc(learnText(r.product, r.recipe.taughtBy))}</div>`;
      const publish = publishAdvice(r, ctx, data?.trends?.items, settings());
      const taughtPrices = r.recipe.taughtBy.map((id) => unitPrice(id, ctx)?.price).filter((price): price is number => price !== undefined && price > 0);
      const recipePrice = taughtPrices.length ? Math.min(...taughtPrices) : null;
      const paybackDays = recipePaybackDays(r, publish, recipePrice, settings().fee);
      const payback = paybackDays !== undefined ? ` · se paga en ${num(paybackDays, 1)} días` : '';
      const learnRecipe = !r.known && r.recipe.taughtBy.length
        ? `<div class="learn">Receta: ${recipePrice === null ? 'no se vende en subasta' : `${moneyHtml(recipePrice)}${payback}`}</div>`
        : '';
      return `<tr class="${r.known ? '' : 'unknown'} ${make ? 'planned' : ''}">
        <td class="center tick-col"><input class="tick" type="checkbox" data-product="${r.product}" ${ticked.has(r.product) ? 'checked' : ''} aria-label="Contar ${esc(n.es)} en la lista de la compra"></td>
        <td class="num" title="${esc(r.limit ? limitText(r.limit, r.cap) : 'Ventas/día: sin datos fiables todavía')}"><input class="make" type="number" min="0" step="1" inputmode="numeric" data-product="${r.product}" value="${make}" placeholder="${r.suggested ?? '—'}" aria-label="Recetas de ${esc(n.es)}"></td>
        <td class="ico">${icon(r.product)}</td>
        <td class="name">${itemLink(r.product)}<small>${esc(n.en)}${r.dishes !== 1 ? ` · ≈${num(r.dishes, 2)} platos/receta` : ''}</small>${ownedLabel(r.product)}${flags}${learn}${learnRecipe}</td>
        <td class="center">${r.known ? '<span class="yes">✔</span>' : '<span class="no">✖</span>'}</td>
        <td class="center where">${r.oven ? '🔥 Horno' : 'Fuego'}</td>
        <td class="num"${r.ownSoldPerDay === null ? ' title="Ventas/día: sin datos fiables todavía"' : ` title="${OWN_SALES_TITLE}"`}>${r.ownSoldPerDay === null ? '—' : `${num(r.ownSoldPerDay, r.ownSoldPerDay < 10 ? 1 : 0)}<sup class="own-mark" aria-label="Estimación propia">◆</sup>`}</td>
        <td class="num muted" data-cost="${r.product}" title="${COST_TITLE}">${moneyHtml(costPerDish(r))}${ingredientsHtml(r, ctx)}</td>
        <td class="num ${breakEvenCls(r)}" data-breakeven="${r.product}" title="${BREAKEVEN_TITLE}">${moneyHtml(breakEvenPrice(r, settings().fee))}</td>
        <td class="num">${moneyHtml(r.sell?.price)}${r.sell ? sourceTag(r.product, r.sell.outlier) : ''}${sellHtml(r)}${wallHtml(r)}</td>
        <td class="num" title="${esc(publish?.dia === null ? 'Ventas/día: sin datos fiables todavía' : sellTiming(r.product) || 'Precio bajo el mínimo actual, respetando el coste y el 90 % del precio habitual.')}">${publish ? `${moneyHtml(publish.precio)}${publish.dia === null ? '' : ` · ${num(publish.dia)} /día`}${publish.esperar ? ' <span class="tag warn">⏳ esperar</span>' : ''}` : '—'}</td>
        <td class="num ${profitCls}" data-profit="${r.product}">${r.profit === null ? '—' : moneyHtml(r.profit)}</td>
        <td class="num">${r.profit === null ? '—' : moneyHtml(r.profit * 3600 / (Math.max(0.001, settings().secondsPerCraft) * PLANNER_OVERHEAD))}</td>
        <td class="num total-col ${totalCls}" data-total="${r.product}">${totalCell(total)}</td>
      </tr>`;
    })
    .join('');

  $('#recipes').innerHTML = data
    ? `${alertHtml}<table><thead><tr>${tickHead}${head}</tr></thead><tbody>${body || '<tr><td colspan="13" class="empty">Ninguna receta con estos filtros.</td></tr>'}</tbody>${tickedTotalFoot()}</table>`
    : `<p class="empty">${loadError ? `⚠ ${esc(loadError)}` : 'Cargando recetas y precios…'}</p>`;
  syncTickAll();
}

// ---------------------------------------------------------------- render: shopping list

let lastList: ShoppingList | null = null;

function whereLabel(where: string | undefined): string {
  return where === 'vendor' ? 'Vendedor' : where === 'craft' ? 'Fabricar' : where === 'ah' ? 'Subasta' : '¿?';
}

function renderShopping(): void {
  const el = $('#shopping');
  if (!data || plan().size === 0) {
    lastList = null;
    el.innerHTML = `<h2>Lista de la compra</h2><p class="empty">Escribe cuántas recetas quieres hacer en la columna «Hacer» o pulsa <b>✨ Sugerir</b>.</p>`;
    return;
  }
  const p = shoppingPlan();
  if (p.size === 0) {
    lastList = null;
    el.innerHTML = `<h2>Lista de la compra</h2><p class="empty">Marca las recetas que quieras comprar con la casilla ☑ de la tabla.</p>`;
    return;
  }
  const s = settings();
  const ctx = priceContext();
  const list = shoppingList(rowsCache, p, ctx, s, ownedStock());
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
          <div class="muted">${moneyHtml(i.unit?.price)}/u${i.unit?.depth ? ` <span class="tag" title="${esc(`Precio medio de las ${num(i.unit.depth.units)} unidades más baratas a la venta (subasta de Blizzard de las ${timeUtc(i.unit.depth.at)}). La más barata está a ${moneyLabel(i.unit.depth.first)}.${i.unit.depth.short > 0 ? ` No hay suficientes: faltan ${num(i.unit.depth.short)}, contadas al precio más alto.` : ''}`)}">media${i.unit.depth.short > 0 ? ' ⚠' : ''}</span>` : ''} ${vendorEditable ? '' : ''}<button class="link vendor-edit" data-id="${i.id}" type="button" title="Marcar precio de vendedor">${vendorEditable ? '✎ vendedor' : '¿vendedor?'}</button></div>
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
    <p class="credit-line">Precios: escaneo del juego / foto de Blizzard (${data.updated ? timeLocal(data.updated) : 'sin datos'}) · <a class="credit" href="${UMBRAL_HOME}" target="_blank" rel="noopener">Umbral Market</a></p>`;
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
  return h === 'estadisticas' || h === 'graficos' || h === 'materias' ? h : 'recetas';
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
  $('#tab-materias').hidden = tab !== 'materias';
  if (tab === 'estadisticas') renderStats();
  if (tab === 'graficos') renderCharts();
  if (tab === 'materias') renderMaterials();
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
    isDish: dishTest(),
  };
}

/** Cooking dishes only: products of the cooking recipes the app knows. */
function dishTest(): (id: number) => boolean {
  const products = cookingProducts(data?.recipes ?? [], STATIC_DATA);
  return (id) => products.has(id);
}

function nonDishNote(n: number): string {
  return n ? ` ${n} ventas que no son de cocina no se cuentan.` : '';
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
    libroLoaded ? 'Aún no hay datos del Libro de Subasta. Entra con 🔑 y escribe <b>/reload</b> en el juego: tu PC los sube solo.' : 'Cargando historial…'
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
    }. Ingresos = bruto − comisión.${c.fabricadas ? '' : ' Sin fabricadas: coste por plato desconocido (—).'}${nonDishNote(s.nonDishSales)}</p>
    ${(() => { const series = hourSalesForLibro().slice(0, 5); return series.length ? `<section class="sell-times"><h3>Cuándo se vende</h3>${series.map(x => `<div class="sell-time"><b>${esc(nameOf(x.id).es)}</b><span class="hour-bars">${x.hours.map(v => `<i style="--bar:${Math.max(3, Math.round(v / Math.max(1, ...x.hours) * 100))}%" title="${v} unidades"></i>`).join('')}</span><small>mejor: ${x.bestStart}–${x.bestEnd} h</small></div>`).join('')}</section>` : ''; })()}
    ${salesCheckSection()}`;
}

// ---------------------------------------------------------------- stats: sales estimate check

/** «Ventas/día: contraste» (owner only), refreshed at most every few minutes. */
let salesCheck: { key: string; at: number; check: SalesCheck | null; error: string } | null = null;
let salesCheckBusy = false;
const SALES_CHECK_MS = 10 * 60 * 1000;

function loadSalesCheck(): void {
  if (!ownerUser || !data || salesCheckBusy) return;
  const key = `${data.house}|${data.faction}`;
  if (salesCheck && salesCheck.key === key && Date.now() - salesCheck.at < SALES_CHECK_MS) return;
  salesCheckBusy = true;
  fetchSalesCheck(data.house, data.faction)
    .then((check) => {
      salesCheck = { key, at: Date.now(), check, error: '' };
    })
    .catch((err: unknown) => {
      salesCheck = { key, at: Date.now(), check: null, error: err instanceof Error ? err.message : String(err) };
    })
    .finally(() => {
      salesCheckBusy = false;
      if (tab === 'estadisticas') renderStats();
    });
}

const NOTE_TEXT: Record<CheckNote, [label: string, tip: string, warn: boolean]> = {
  early: ['pocas horas', `Menos de ${CHECK_MIN_HOURS} h de instantáneas: los números aún bailan.`, false],
  under: ['se queda corta', 'Tú solo vendiste más de lo que contamos para todo el mercado: la estimación pierde ventas reales.', true],
  'strict-under': ['estricta corta', 'La cuenta estricta queda por debajo de tus propias ventas: descarta ventas reales.', true],
  'strict-ok': ['estricta cubre', 'La cuenta estricta no baja de tus ventas en estas horas.', false],
};

function perDay(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : num(n, n < 10 ? 1 : 0);
}

function salesCheckSection(): string {
  if (!ownerUser || !data) return '';
  loadSalesCheck();
  const head = '<h3>Ventas/día: contraste</h3>';
  const current = salesCheck && salesCheck.key === `${data.house}|${data.faction}` ? salesCheck : null;
  if (!current) return `<section class="sales-check">${head}<p class="chart-empty">Calculando…</p></section>`;
  if (current.error) return `<section class="sales-check">${head}<p class="chart-empty err">${esc(current.error)}</p></section>`;
  if (!current.check) return '';
  const c = current.check;
  if (!c.hours) {
    return `<section class="sales-check">${head}<p class="chart-empty">Todavía no hay instantáneas de esta subasta en los últimos 7 días.</p></section>`;
  }
  const rows = c.items
    .map((d) => {
      const notes = checkNotes(d, c.hours)
        .map((n) => {
          const [label, tip, warn] = NOTE_TEXT[n];
          return `<span class="tag${warn ? ' warn' : ''}" tabindex="0" data-tip="${esc(esc(tip))}">${esc(label)}</span>`;
        })
        .join('');
      const under = `${d.hoursUnder}/${d.hoursWithSales}`;
      const underTip = `Horas con ventas tuyas: ${d.hoursWithSales}. En ${d.hoursUnder} vendiste tú solo más de lo que contamos${
        d.unitsMissed ? ` (faltan al menos ${num(d.unitsMissed)} uds)` : ''
      }.`;
      const strictTip = d.strict
        ? `Cuenta estricta (una pila que desaparece y otra igual de tamaño aparece = recolocada): ${perDay(d.strict.perDay)}/día en ${num(
            d.strict.hours,
            0
          )} h. Tus ventas en esas horas: ${perDay(d.strict.ownerPerDay)}/día. Horas en que vendiste más que ella: ${d.strict.hoursUnder}.`
        : 'La cuenta estricta empezó después de estas horas.';
      const share = d.share === null ? 'sin ventas contadas' : `tu parte: ${num(d.share * 100, d.share < 0.1 ? 1 : 0)} %`;
      return `<tr>
      <td class="name">${icon(d.id)} <a class="item" href="${esc(itemUrl(d.id))}" target="_blank" rel="noopener">${esc(nameOf(d.id).es)}</a></td>
      <td class="num"><b>${perDay(d.ownerPerDay)}</b></td>
      <td class="num" tabindex="0" data-tip="${esc(esc(`${num(d.oursUnits)} uds en ${num(c.hours)} h · ${share}`))}">${perDay(d.oursPerDay)}</td>
      <td class="num" tabindex="0" data-tip="${esc(esc(strictTip))}">${perDay(d.strict?.perDay)}</td>
      <td class="num${d.hoursUnder ? ' neg' : ''}" tabindex="0" data-tip="${esc(esc(underTip))}">${under}</td>
      <td>${notes}</td>
    </tr>`;
    })
    .join('');
  const left = [
    c.untimed ? `${num(c.untimed)} uds sin hora de venta` : '',
    c.uncovered ? `${num(c.uncovered)} uds en horas sin instantánea` : '',
    c.otherHouse ? `${num(c.otherHouse)} uds de otra subasta o sin comisión` : '',
  ].filter(Boolean);
  const table = c.items.length
    ? `<div class="table-wrap"><table class="grid stats-table">
      <thead><tr><th>Plato</th><th class="num">Tus ventas/día</th><th class="num">Nuestra estimación</th><th class="num">Estricta</th><th class="num" title="Horas en que vendiste tú más que nuestra estimación / horas con ventas tuyas">Horas cortas</th><th>Notas</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
    : '<p class="chart-empty">No vendiste platos con hora de venta en las horas cubiertas.</p>';
  return `<section class="sales-check">${head}${table}
    <p class="muted small">Últimos 7 días, ${num(c.hours)} h con instantáneas de esta subasta (${esc(dateLocal(c.from))}–${esc(
      dateLocal(c.to)
    )}). Tus ventas cuentan solo en esas horas y son un mínimo del mercado: si vendiste tú más que nuestra estimación, se queda corta. ${
      left.length ? ` No se cuentan: ${left.join(' · ')}.` : ''
    } La estimación propia sigue oculta en la tabla de recetas hasta que cuadre.</p></section>`;
}

function profitOptions(o: StatsOptions): ProfitOptions {
  const recipes = new Map((data?.recipes ?? []).map((r) => [r.product, r]));
  return {
    pj: o.pj,
    from: o.from,
    defaultFee: feeFor(state.faction),
    marketPrice: o.marketPrice,
    recipeOf: (id) => {
      const r = recipes.get(id);
      return r ? { reagents: r.reagents, dishesPerCraft: dishesPerCraft(r.qty, r.qty, state.talent) } : undefined;
    },
    appNames: o.appNames,
    nameOf: o.nameOf,
    isDish: o.isDish,
  };
}

function pct(v: number | null): string {
  return v === null ? '—' : `<span class="${v < 0 ? 'neg' : ''}">${num(v * 100, 0)} %</span>`;
}

/** Ranking chart and table of dishes by realized profit. */
function profitRanking(report: ProfitReport): string {
  const ds = report.dishes;
  const chart = barChart(ds.map((d) => ({ label: d.name, value: d.profit })));
  const est = (flag: boolean, why: string) => (flag ? `<span class="est" title="${esc(why)}">*</span>` : '');
  const rows = ds
    .map(
      (d, i) => `<tr>
      <td class="num muted">${i + 1}</td>
      <td class="name">${icon(d.id)} <a class="item" href="${esc(itemUrl(d.id))}" target="_blank" rel="noopener">${esc(d.name)}</a></td>
      <td class="num">${num(d.units)}</td>
      <td class="num">${money(d.netIncome)}</td>
      <td class="num">${money(d.fees)}${est(d.feesEstimated, 'Comisión no registrada: calculada con el % de tu subasta')}</td>
      <td class="num">${money(d.materialCost)}${est(d.materialsEstimated, 'Incluye materiales no comprados (precio de mercado o vendedor) o cantidades de la receta')}</td>
      <td class="num">${d.lostDeposits ? money(d.lostDeposits) : '—'}</td>
      <td class="num"><b>${signed(d.profit)}</b></td>
      <td class="num">${pct(d.margin)}</td>
    </tr>`
    )
    .join('');
  const table = ds.length
    ? `<div class="table-wrap"><table class="grid stats-table">
      <thead><tr><th class="num">#</th><th>Plato</th><th class="num">Vendidos</th><th class="num">Ingreso neto</th><th class="num">Comisiones</th><th class="num">Materiales</th><th class="num">Dep. perdidos</th><th class="num">Beneficio</th><th class="num">Margen</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
    : '';
  const skipped = [
    report.unresolvedSales ? `${report.unresolvedSales} ventas sin objeto identificable` : '',
    report.otherSales ? `${report.otherSales} ventas que no son de cocina` : '',
  ].filter(Boolean);
  const note = `<p class="muted small">Ingreso neto = precio de venta − comisión de la subasta (la registrada por el addon; si falta, ${esc(
    feeLabel()
  )}). Materiales = coste por plato × vendidos, con lo que pagaste en tus compras; lo no comprado (stock propio, vendedor) va a precio de mercado o vendedor actual y se marca con *. Si una receta no se fabricó o no guardó reactivos, se usan los de la receta. Se restan los depósitos de subastas caducadas o canceladas. Margen = beneficio / precio de venta. Las ventas sin id se identifican por el nombre.${
    skipped.length ? ` No se cuentan: ${skipped.join(' · ')}.` : ''
  }</p>`;
  return `${chart}${table}${note}`;
}

function feeLabel(): string {
  return state.faction === 'neutral' ? '15 % de Blackwater' : '5 % de la subasta de facción';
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
    ${card('Platos más rentables (beneficio real)', profitRanking(dishProfits(libro, profitOptions(o))))}
    <div class="charts">
      ${card('Beneficio por día', dailyChart(dailyProfit(libro, o)))}
      ${card('Beneficio por plato vs. vendidos', scatterChart(scatter))}
      ${card('Ingresos, coste y pérdidas', `${totals}${s.nonDishSales ? `<p class="muted small">${nonDishNote(s.nonDishSales).trim()}</p>` : ''}`)}
      ${card('Real vs. estimado (por plato)', barChart(perDish, { valueLabel: 'Real', compareLabel: 'Estimado' }))}
    </div>`;
}

// ---------------------------------------------------------------- render: raw materials

/** Bulk size priced in «Comprar N u.»: a typical purchase for a 100–200 recipe batch. */
const MATERIALS_BULK = 200;

const VERDICT_LABEL: Record<PriceVerdict['status'], string> = {
  barato: '🟢 Barato',
  normal: '🟡 Normal',
  caro: '🔴 Caro',
  'sin-datos': 'Sin datos',
};

function ratioText(ratio: number | null): string {
  if (ratio === null) return '';
  const p = Math.round((ratio - 1) * 100);
  return p === 0 ? 'igual' : `${p > 0 ? '+' : '−'}${Math.abs(p)} %`;
}

function renderMaterials(): void {
  const el = $('#tab-materias');
  if (!data) {
    el.innerHTML = '<h2>🧺 Materias primas</h2><p class="chart-empty">Cargando precios…</p>';
    return;
  }
  const ctx = priceContext();
  const known = knownFor(state);
  const recipes = data.recipes.filter((r) => materialsAll || known.has(r.product));
  const usedIn = new Map<number, number[]>();
  for (const r of recipes) for (const [id] of r.reagents) usedIn.set(id, [...(usedIn.get(id) ?? []), r.product]);
  const paid = paidPrices(libro.compras, state.statsPj || null);
  const trends = data.trends;

  const rows = [...usedIn.keys()].map((id) => {
    const ah = ahPrice(ctx.prices[id], data?.trends?.items[String(id)]?.[5] ? usualPrice(id, data.trends.items) : null);
    const vendor = ctx.vendor[id];
    const isVendor = vendor !== undefined && vendor > 0 && (!ah || vendor <= ah.price);
    const current = ah && !ah.outlier ? ah.price : null;
    const trend = trends?.items[String(id)];
    const verdict = priceVerdict(current, trend);
    return { id, ah, vendor: isVendor ? vendor : null, current, trend, verdict, bulk: ladderCost(ctx.depth?.items[String(id)], MATERIALS_BULK), paid: paid.get(id) };
  });
  rows.sort((a, b) => {
    if (!!a.vendor !== !!b.vendor) return a.vendor ? 1 : -1;
    const [sa, ra] = verdictOrder(a.verdict);
    const [sb, rb] = verdictOrder(b.verdict);
    return sa - sb || ra - rb || nameOf(a.id).es.localeCompare(nameOf(b.id).es);
  });

  const dishes = (id: number) => {
    const list = (usedIn.get(id) ?? []).map((p) => nameOf(p).es);
    return `${esc(list.slice(0, 3).join(', '))}${list.length > 3 ? ` <span class="muted">+${list.length - 3}</span>` : ''}`;
  };
  const paidCell = (r: (typeof rows)[number]) => {
    if (!r.paid) return '<span class="muted">—</span>';
    const vs = r.verdict.ref ? ratioText(r.paid.avg / r.verdict.ref) : '';
    const cls = r.verdict.ref ? (r.paid.avg / r.verdict.ref >= 1.1 ? 'neg' : r.paid.avg / r.verdict.ref <= 0.9 ? 'pos' : '') : '';
    return `${money(r.paid.avg)}${vs ? ` <small class="${cls}">${vs}</small>` : ''}
      <br><small class="muted">${num(r.paid.units)} u. · última ${money(r.paid.last)} el ${esc(dateLocal(r.paid.lastAt))}</small>`;
  };
  const body = rows
    .map((r) => {
      const v = r.verdict;
      const status = r.vendor
        ? '<span class="tag">Vendedor</span>'
        : `<span class="tag price-${v.status}" title="${
            v.ref === null ? `Aún no hay ${MIN_SAMPLES} lecturas de su precio` : `Comparado con su precio habitual (${v.samples} lecturas)`
          }">${VERDICT_LABEL[v.status]}</span>${v.ratio !== null ? ` <small>${ratioText(v.ratio)}</small>` : ''}`;
      const t = r.trend;
      return `<tr>
        <td class="name">${icon(r.id)} ${itemLink(r.id)}</td>
        <td>${status}</td>
        <td class="num">${r.vendor ? money(r.vendor) : r.current !== null ? money(r.current) : '—'}</td>
        <td class="num">${r.vendor ? '—' : r.bulk ? `${money(Math.round(r.bulk.avg))}${r.bulk.short ? ' <small class="neg" title="No hay tantas a la venta">faltan</small>' : ''}` : '—'}</td>
        <td class="num">${r.vendor ? '—' : v.ref !== null ? `${money(v.ref)}${v.samples < SOLID_SAMPLES ? ` <small class="muted" title="Solo ${v.samples} lecturas: se irá afinando">pocos datos</small>` : ''}` : '—'}</td>
        <td class="num">${!r.vendor && t && t[5] >= SOLID_SAMPLES ? `${money(t[1])} – ${money(t[2])}` : '—'}</td>
        <td class="num muted">${!r.vendor && t ? `${money(t[3])} – ${money(t[4])}` : '—'}</td>
        <td class="num">${paidCell(r)}</td>
        <td class="small">${dishes(r.id)}</td>
      </tr>`;
    })
    .join('');
  const counts = rows.reduce(
    (acc, r) => {
      if (!r.vendor) acc[r.verdict.status]++;
      return acc;
    },
    { barato: 0, normal: 0, caro: 0, 'sin-datos': 0 } as Record<PriceVerdict['status'], number>
  );
  const since = trends ? Math.min(...Object.values(trends.items).map((t) => t[6]).filter((x) => x > 0)) : 0;
  const historyNote = trends
    ? `Precio habitual = mediana del precio mínimo de la subasta, leída cada hora durante los últimos ${trends.days} días (historial desde el ${esc(dateLocal(since))}). Rango normal = la mitad central de esas lecturas (desde ${SOLID_SAMPLES}). Con menos de ${MIN_SAMPLES} lecturas no se juzga.`
    : 'Aún no hay historial de precios: se irá llenando cada hora.';
  el.innerHTML = `<h2>🧺 Materias primas</h2>
    <div class="stats-bar">
      <label class="check"><input type="checkbox" id="materialsAll" ${materialsAll ? 'checked' : ''}> Ingredientes de todas las recetas (no solo las que sé)</label>
    </div>
    <div class="totals">
      <div><span>🟢 Baratos ahora</span><b>${counts.barato}</b></div>
      <div><span>🟡 Normales</span><b>${counts.normal}</b></div>
      <div><span>🔴 Caros ahora</span><b>${counts.caro}</b></div>
      <div><span>Sin datos</span><b>${counts['sin-datos']}</b></div>
    </div>
    ${
      rows.length
        ? `<div class="table-wrap"><table class="grid stats-table materials-table">
      <thead><tr><th>Materia</th><th>Ahora</th><th class="num">Precio mínimo</th><th class="num" title="Media de las ${MATERIALS_BULK} unidades más baratas">Comprar ${MATERIALS_BULK} u.</th><th class="num">Habitual</th><th class="num">Rango normal</th><th class="num">Mín – máx</th><th class="num">Tú pagaste</th><th>Se usa en</th></tr></thead>
      <tbody>${body}</tbody></table></div>`
        : '<p class="chart-empty">No sabes ninguna receta todavía: marca «Ingredientes de todas las recetas».</p>'
    }
    <p class="muted small">🟢 Barato = un 10 % o más por debajo de lo habitual; 🔴 Caro = un 10 % o más por encima. ${historyNote} «Tú pagaste» sale de tus compras en el Libro de Subasta${
      state.statsPj ? ` (${esc(state.statsPj)})` : ''
    }, comparado con lo habitual.</p>`;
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

/** New data from the PC: recipes, scan and Libro de Subasta. */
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
function suggestPlan(): Map<number, number> {
  const budget = state.budgetGold === null ? null : Math.round(state.budgetGold * 10000);
  return suggest(rowsCache, SUGGEST_DISHES, budget, 1, {
    minCrafts: state.minCrafts,
    minSoldPerDay: state.minSoldPerDay,
    ctx: priceContext(),
    fee: settings().fee,
    settings: settings(),
    trends: data?.trends?.items,
  });
}

function autoPlan(): void {
  if (!ownerUser || !synced || !data || !synced.updatedAt) return;
  if (readAutoPlan()?.sig === synced.updatedAt) return;
  computeRows();
  const picks = suggestPlan();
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
        flash = 'Has salido: entra con 🔑 para ver los datos que sube tu PC';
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

// ---------------------------------------------------------------- tooltips

/** One floating tooltip in the page's style for every element with `data-tip` (HTML). */
function setupTips(): void {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let current: HTMLElement | null = null;
  const hide = () => {
    current = null;
    tip.hidden = true;
  };
  const show = (el: HTMLElement) => {
    if (current === el) return;
    current = el;
    tip.innerHTML = el.dataset.tip ?? '';
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    const below = r.bottom + 8 + h <= window.innerHeight;
    tip.style.left = `${left + window.scrollX}px`;
    tip.style.top = `${(below ? r.bottom + 8 : r.top - h - 8) + window.scrollY}px`;
  };
  const target = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tip]') : null);
  document.addEventListener('mouseover', (e) => {
    const el = target(e);
    if (el) show(el);
    else if (current) hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = target(e);
    if (el) show(el);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
  window.addEventListener('scroll', hide, { passive: true });
}

// ---------------------------------------------------------------- events

function numberInput(id: string, value: string): void {
  if (id === 'planBudget') id = 'budgetGold';
  if (id === 'planHours') {
    const n = Number(value);
    if (Number.isFinite(n)) state.planHours = Math.max(0.25, Math.min(24, n));
    return;
  }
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
  if (id === 'minCrafts') state.minCrafts = clamp(Math.floor(v), 1, 100000);
  if (id === 'minSoldPerDay') state.minSoldPerDay = clamp(Math.floor(v), 0, 1_000_000);
  if (id === 'ovenMinutes') state.ovenMinutes = clamp(v, 1, 60);
  if (id === 'secondsPerCraft') state.secondsPerCraft = clamp(v, 0.5, 10);
}

function bind(): void {
  setupTips();
  const controls = $('#controls');
  controls.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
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
    if (t.id === 'plan') {
      const picks = planner(rowsCache, { budget: state.budgetGold === null ? null : Math.round(state.budgetGold * 10000), hours: state.planHours, owned: ownedStock(), rules: {
        minSoldPerDay: state.minSoldPerDay,
        minCrafts: state.minCrafts,
        ctx: priceContext(),
        fee: settings().fee,
        settings: settings(),
        trends: data?.trends?.items,
      } });
      state.plan = Object.fromEntries(picks.crafts);
      flash = rowsCache.length && rowsCache.every((r) => r.soldPerDay === null)
        ? 'Ventas/día: sin datos fiables todavía; el planificador no puede calcular cantidades.'
        : `Plan: ${picks.crafts.size} platos · ${num(picks.totalCrafts)} recetas · inversión ${num(picks.investment / 10000, 2)} o · beneficio ~${num(picks.profit / 10000, 2)} o · ${num(picks.goldPerHour / 10000, 2)} o/h (limita: ${picks.limitedBy})`;
      persist();
      renderAll();
    } else if (t.id === 'suggest') {
      const picks = suggestPlan();
      state.plan = Object.fromEntries(picks);
      const budget = state.budgetGold === null ? '' : ` (máx. ${num(state.budgetGold, 2)} oro)`;
      flash = picks.size
        ? `Sugeridas ${picks.size} recetas${budget}`
        : rowsCache.length && rowsCache.every((r) => r.soldPerDay === null)
          ? 'Ventas/día: sin datos fiables todavía; no se pueden sugerir cantidades.'
          : `Nada que sugerir: ningún plato que sepas deja beneficio haciendo ${num(state.minCrafts)} recetas${budget}`;
      persist();
      renderAll();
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

  $('#source').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id !== 'scanClear') return;
    scan = null;
    saveScan(null);
    flash = 'Escaneo de Auctionator quitado';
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
  $('#tab-materias').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id !== 'materialsAll') return;
    materialsAll = t.checked;
    renderMaterials();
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
    const target = e.target as HTMLElement;
    if (target.id === 'alertsToggle' || target.id === 'alertsMore') {
      if (target.id === 'alertsMore') alertsExpanded = !alertsExpanded;
      else { state.alertsOpen = !state.alertsOpen; persist(); }
      renderTable();
      return;
    }
    if (target.id === 'makeAll') return;
    const th = (e.target as HTMLElement).closest('th[data-sort]') as HTMLElement | null;
    if (!th) return;
    const key = th.dataset.sort as SortKey;
    state.sort = state.sort.key === key ? { key, dir: state.sort.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' ? 1 : -1 };
    persist();
    renderTable();
  });
  $('#recipes').addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (!t.classList.contains('make') || t.id === 'makeAll') return;
    const v = Math.max(0, Math.floor(Number(t.value) || 0));
    if (v > 0) state.plan[t.dataset.product as string] = v;
    else delete state.plan[t.dataset.product as string];
    t.closest('tr')?.classList.toggle('planned', v > 0);
    persist();
    syncTickAll();
    syncTotals(Number(t.dataset.product));
    renderShopping();
  });
  $('#recipes').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'makeAll') {
      if (t.value.trim() === '') return;
      state.plan = fillPlan(state.plan, visibleRows().map((r) => r.product), Number(t.value));
      persist();
      renderTable();
      renderShopping();
      return;
    }
    if (!t.classList.contains('tick')) return;
    if (t.id === 'tickAll') {
      // Tick every recipe with «Hacer» > 0, or clear every mark.
      if (t.checked) setTicked(state, plan().keys(), true);
      else delete state.ticks[state.character];
      for (const box of document.querySelectorAll<HTMLInputElement>('#recipes input.tick[data-product]')) {
        box.checked = tickedFor(state).has(Number(box.dataset.product));
      }
    } else {
      setTicked(state, [Number(t.dataset.product)], t.checked);
    }
    persist();
    syncTickAll();
    syncTotals();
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

// ---------------------------------------------------------------- start

tab = tabFromHash();
bind();
bindAccount();
setupTutorial($('#help') as HTMLDialogElement, $('#helpOpen'), safeLocalStorage());
renderAll();
void forgetLegacyFolder();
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
