import './style.css';
import {
  buildRows,
  dishPriceVisible,
  dishesPerCraft,
  feeFor,
  OVEN_ITEM_ID,
  QUANTITY_BATCHES,
  shoppingList,
  tickedPlan,
  tickedProfit,
  totalProfit,
  fillPlan,
  costPerDish,
  breakEvenPrice,
  usualPrice,
  trendPrice,
  nowPriceVerdict,
  nowPriceRatioVerdict,
  ahPrice,
  type PriceContext,
  type RecipeRow,
  type Settings,
  type ShoppingList,
  unitPrice,
  bulkUnitPrice,
  maxIngredientPrice,
  sellTiming as dishSellTiming,
} from './core/calc.js';
import { quantityFor } from './core/quantity.js';
import { favouriteReagents, recipeShopping } from './core/favourites.js';
import { PLANNER_OVERHEAD } from './core/planner.js';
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
import { CHEAP_RATIO, DEAR_RATIO, paidPrices, priceVerdict, recipeIngredientsVerdict, SOLID_SAMPLES, verdictOrder, type PriceVerdict } from './core/trends.js';
import { publishAdvice, recipePaybackDays } from './core/publish.js';
import { alerts } from './core/alerts.js';
import { recipeItemName } from './core/recipe-name.js';
import { limitText } from './core/limit.js';
import { buildPriceContext, cookingProducts } from './core/plan.js';
import { dishProfits, type ProfitOptions, type ProfitReport } from './core/profit.js';
import { characters as libroCharacters, computeStats, dailyProfit, dishCosts, type Stats, type StatsOptions } from './core/stats.js';
import { ownedDishes } from './core/owned.js';
import { moneyHtml, moneyLabel } from './core/money.js';
import { CHECK_MIN_HOURS, checkNotes, type CheckNote, type SalesCheck } from './core/salescheck.js';
import type { PriceSource } from './core/scan.js';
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
  loadState,
  saveCachedData,
  saveState,
  setTicked,
  tickedFor,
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

/** Item id -> where its auction price came from, refreshed by priceContext(). */
let priceSources: Record<string, PriceSource> = {};
/** Merged «Libro de Subasta» history (IndexedDB). */
let libro: Libro = emptyLibro();
let libroLoaded = false;
let confirmClear = false;
type Tab = 'recetas' | 'estadisticas' | 'graficos' | 'materias' | 'tengo';
/** «Materias primas»: ingredients of every recipe instead of only the known ones. */
let materialsAll = false;
let favouritesOnly = false;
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

function ownedDetail(id: number): string {
  const places = ['bolsas', 'banco', 'correo', 'subasta'] as const;
  return Object.entries(libro.stock).map(([pj, s]) => `${pj}: ${places.map(p => `${p} ${s[p][String(id)] ?? 0}`).join(', ')}`).join('\n');
}

function ownedLabel(id: number): string {
  const total = stockTotalsForLibro().get(id);
  if (!total) return '';
  return `<small class="owned" title="${esc(ownedDetail(id))}">tienes ${num(total.total)}</small>`;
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
    staticItems: STATIC_DATA.items,
    mercader: ownerUser ? libro.mercader : undefined,
    includeKnownVendorPrices: true,
  });
  priceSources = sources;
  if (data?.depth) ctx.depth = { ...data.depth, items: { ...data.depth.items } };
  const gameScan = ownerUser ? libro.escaneo : null;
  const now = Date.now() / 1000;
  const applied = applyLibroScan(ctx, gameScan, data?.updated ?? 0, now);
  if (gameScan && applied.count) for (const [id, item] of Object.entries(gameScan.items)) {
    if (item.t >= (data?.updated ?? 0) && item.t <= now && now - item.t < 6 * 3600 && item.min > 0) priceSources[id] = 'scan';
  }
  return applied.ctx;
}

function vendorPriceTitle(ctx: PriceContext, id: number): string {
  const source = ctx.vendorSources?.[String(id)];
  if (source?.kind === 'read') {
    return `precio del mercader leído en el juego (${source.npc || 'mercader desconocido'}, ${dateLocal(source.t)})`;
  }
  if (source?.kind === 'known') return 'precio real del mercader';
  return 'estimado';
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
  const gameItem = ownerUser ? libro.escaneo?.items[String(id)] : undefined;
  const time = src === 'scan' ? gameItem?.t ?? 0 : data?.updated ?? 0;
  return `<span class="src" title="Precio del ${src === 'scan' ? 'escaneo del juego' : 'snapshot de Blizzard'}: ${time ? timeLocal(time) : 'hora desconocida'}">${src === 'scan' ? 'Escaneo' : 'Blizzard'}</span>`;
}

function depthSource(id: number, blizzardAt: number): string {
  const isLibro = priceSources[id] === 'scan';
  const readAt = isLibro ? libro.escaneo?.items[String(id)]?.t ?? 0 : blizzardAt;
  const source = isLibro ? 'escaneo del Libro de Subasta' : 'foto de Blizzard';
  return `${source}${readAt ? ` de las ${timeUtc(readAt)}` : ''}`;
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

function renderHeader(): void {
  const characters = [...new Set([state.character, ...Object.keys(state.known)])].filter(Boolean);
  const batchVisible = visibleRows();
  const numField = (id: string, label: string, title: string, value: number | null, attrs: string) =>
    `<label${title ? ` title="${esc(title)}"` : ''}>${label}<input id="${id}" type="number" ${attrs} value="${value ?? ''}"></label>`;

  $('#controls').innerHTML = `
    <div class="ctl-row">
      <label class="recipe-only">Personaje
        <input id="character" list="characters" value="${esc(state.character)}" autocomplete="off">
        <datalist id="characters">${characters.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      </label>
      <label class="check recipe-only"><input id="onlyKnown" type="checkbox" ${state.onlyKnown ? 'checked' : ''}> Solo recetas que sé</label>
      <label class="check recipe-only"><input id="hideLosing" type="checkbox" ${state.hideLosing ? 'checked' : ''}> Ocultar las que pierden</label>
      <button id="favouritesOnly" class="btn btn-sm recipe-only ${favouritesOnly ? 'btn-gold' : ''}" type="button" aria-pressed="${favouritesOnly}">★ Favoritas</button>
      <div class="make-batches recipe-only" role="group" aria-label="Poner la misma cantidad en Hacer para todas las recetas visibles"><span>Hacer:</span>${QUANTITY_BATCHES.map((n) => {
        const active = batchVisible.length > 0 && batchVisible.every((r) => (state.plan[r.product] ?? 0) === n);
        return `<button class="btn btn-sm batch-button ${active ? 'btn-gold' : ''}" type="button" data-crafts="${n}" aria-pressed="${active}">${n}</button>`;
      }).join('')}</div>
      ${filtersActive(state) || favouritesOnly ? '<button id="showAll" class="btn btn-sm recipe-only" type="button" title="Quita los filtros y muestra todas las recetas">Ver todo</button>' : ''}
    </div>
    <details id="settings" class="settings recipe-only" ${settingsOpen ? 'open' : ''}>
      <summary>⚙️ Ajustes</summary>
      <div class="ctl-row">
        ${numField('share', 'Cuota %', 'Parte de lo que se vende al día que quieres cubrir', state.sharePercent, 'min="1" max="100"')}
        ${numField('maxPerDish', 'Máx. recetas/plato', 'Ventas/día: sin datos fiables; no hay límite automático todavía', state.maxPerDish, 'min="1" max="10000" placeholder="auto"')}
        ${numField('minSoldPerDay', 'Ventas mín./día', 'Avisos: ventas diarias mínimas para considerar activa una receta', state.minSoldPerDay, 'min="0" max="1000000" step="1"')}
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
  ].filter(Boolean);
  const details = [
    fromFile ? `Recetas de CraftProfit.lua (${state.character})` : 'Lista inicial de recetas: entra con 🔑 para usar las que sube tu PC',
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
  el.title = `Precios: escaneo del Libro de Subasta por objeto si tiene menos de 6 h y no es anterior a Blizzard; en otro caso, foto de Blizzard ${data.updated ? timeLocal(data.updated) : 'sin datos'}. Umbral Market, leído ${timeLocal(data.scanned)}, caché ${timeLocal(data.fetchedAt)} · casa ${data.house}`;
  el.innerHTML = `
    <span>🕒 <b>Foto de Blizzard ${shortUtc(data.updated)}</b></span><span class="sep"> · </span><span>${esc(data.region.toUpperCase())} ${esc(data.label)} ${faction}</span>
    ${loadError ? `<span class="sep"> · </span><span class="err" title="${esc(loadError)}">⚠ datos antiguos</span>` : ''}
    <span class="sep"> · </span>${credit}`;
}

// ---------------------------------------------------------------- render: table

let rowsCache: RecipeRow[] = [];
let hiddenDishCount = 0;
const expandedRecipes = new Set<number>();
const shoppingRevealedRecipes = new Set<number>();
let shoppingHoverProducts: number[] = [];
const FOREVER_ECONOMY_TITLE = 'Ventas/día provisionales: Forever Economy (forever-economy.com), leídas una vez al día. Se sustituirán por nuestra estimación cuando esté calibrada.';

const OWN_SALES_TITLE = 'Estimación propia (fotos horarias de Blizzard)';

function computeRows(): RecipeRow[] {
  if (!data) return [];
  const allRows = buildRows({
    recipes: data.recipes,
    known: knownFor(state),
    ovenRecipes: new Set(STATIC_DATA.ovenRecipes),
    ctx: priceContext(),
    settings: settings(),
    ownSales: data.ownSales,
    foreverEconomySales: data.foreverEconomy?.items,
    plan: plan(),
  });
  rowsCache = allRows.filter((row) => dishPriceVisible(row.sell));
  hiddenDishCount = allRows.length - rowsCache.length;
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
      return r.ownSoldPerDay ?? r.soldPerDay ?? -Infinity;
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
  ['price', 'Ahora', 'num'],
  ['publish', 'Publicar a', 'num'],
  ['profit', 'Beneficio esperado/receta', 'num'],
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
  'Lo que te cuesta cada plato: ingredientes y horno entre los platos que da la receta, con el talento al 50 %. El punto indica el precio habitual de los ingredientes: barato, normal o caro. El beneficio esperado se muestra en el tooltip.';
const BREAKEVEN_TITLE = 'Precio mínimo por plato para no perder dinero, ya descontada la comisión de la subasta';

function profitClass(p: number | null): string {
  return p === null ? '' : p > 0 ? 'pos' : 'neg';
}

/** At the planned quantity, compare the auction ingredient bill with its usual trend price. */
function plannedIngredientsHtml(r: RecipeRow, ctx: PriceContext): string {
  const crafts = state.plan[r.product] ?? 0;
  const n = Math.max(1, crafts || 1);
  const q = quantityFor(r, n, ctx, settings().fee);
  if (q.ingredientCost === null) return '';
  const names = (ids: number[]) => ids.map((id) => nameOf(id).es).join(', ');
  const profit = r.mediaPrice !== null || r.sell ? (n * r.dishes * (r.mediaPrice ?? r.sell!.price) * (1 - settings().fee) - (q.cost ?? 0)) : null;
  const status = nowPriceRatioVerdict(q.ratio);
  const dot = status === 'barato' ? '\u{1F7E2}' : status === 'normal' ? '\u{1F7E1}' : status === 'caro' ? '\u{1F534}' : '\u26AA';
  const statusLabel = status === 'barato' ? 'Ingredientes baratos' : status === 'normal' ? 'Ingredientes a precio normal' : status === 'caro' ? 'Ingredientes caros: espera' : 'Sin comparaci\u00f3n de precio habitual';
  const ratioText = q.ratio === null ? 'sin comparación' : q.ratio < 0 ? `−${Math.round(Math.abs(q.ratio) * 100)} %` : q.ratio > 0 ? `+${Math.round(q.ratio * 100)} %` : 'igual';
  const shortage = q.short.length ? ` · faltan: ${names(q.short)}` : '';
  const missing = q.short.length ? ' <span class="tag warn">faltan</span>' : '';
  const rows = q.ingredientDetails
    .map((p) => {
      const currentAvg = p.cost === null || p.units === 0 ? null : p.cost / p.units;
      const usualAvg = p.usual === null || p.units === 0 ? null : p.usual / p.units;
      const diff = currentAvg !== null && usualAvg !== null && usualAvg > 0 ? tipDiff(currentAvg / usualAvg, false) : '';
      return `<tr><td class="tip-name">${icon(p.id)} ${esc(itemDisplayName(p.id))}${p.units > 1 ? ` <span class="muted">×${p.units}</span>` : ''}</td><td class="num">${currentAvg === null ? '—' : moneyHtml(currentAvg)}</td><td class="num">${usualAvg === null ? '<span class="muted">sin historial</span>' : moneyHtml(usualAvg)}</td><td class="num">${diff}</td></tr>`;
    })
    .join('');
  const tip = `<div class="tip-head">${dot} ${statusLabel}</div><div class="tip-head">Beneficio esperado ${profit === null ? 'sin datos' : profit > 0 ? 'positivo' : 'cero o negativo'} para ${crafts || 1} receta${n === 1 ? '' : 's'}</div>
    <table class="tip-table"><thead><tr><th>Ingrediente</th><th class="num">Ahora/u</th><th class="num">Habitual/u</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <p class="tip-note">${q.ratio === null ? '' : `Coste de ingredientes ${ratioText} frente a su precio habitual. `}Ingredientes: ${moneyLabel(q.ingredientCost)} (${moneyLabel(q.ingredientCost / n)} por receta)${shortage}</p>`;
  return `<small class="planned-cost price-${status}" tabindex="0" data-tip="${esc(tip)}" aria-label="${statusLabel}; coste de ingredientes ${ratioText} frente a su precio habitual; beneficio esperado ${profit === null ? 'sin datos' : profit > 0 ? 'positivo' : 'cero o negativo'} para ${crafts || 1} receta${n === 1 ? '' : 's'}">${dot}${missing}</small>`;
}

function costAndPlannedHtml(r: RecipeRow, ctx: PriceContext): string {
  return `<span class="cost-inline">${moneyHtml(costPerDish(r))}${plannedIngredientsHtml(r, ctx)}</span>`;
}

/** A percentage difference for tooltips, coloured for a buyer (dear = red) or a seller (dear = green). */
function tipDiff(ratio: number, seller: boolean): string {
  const p = Math.round((ratio - 1) * 100);
  if (p === 0) return '<span class="muted">=</span>';
  const good = seller ? p > 0 : p < 0;
  return `<span class="${Math.abs(p) >= 10 ? (good ? 'pos' : 'neg') : 'muted'}">${ratioText(ratio)}</span>`;
}

/** Label and dot for selling now against the Media (thresholds in dishSellTiming). */
function timingSignal(timing: ReturnType<typeof dishSellTiming>): { label: string; dot: string } {
  if (timing === 'good') return { label: 'Buen momento para vender', dot: '\u{1F7E2}' };
  if (timing === 'wait') return { label: 'Mejor esperar', dot: '\u{1F534}' };
  return { label: 'Precio normal: puedes vender o esperar', dot: '\u{1F7E1}' };
}

/** Tooltip comparing Ahora with the Media, headed by the timing dot. */
function saleComparisonTip(r: RecipeRow, trend: NonNullable<ReturnType<typeof getRecipeTrend>>, timing: ReturnType<typeof dishSellTiming>): string {
  const { label: timingLabel, dot } = timingSignal(timing);
  const delta = r.sell!.price / r.mediaPrice! - 1;
  const deltaText = delta === 0 ? 'igual' : `${delta > 0 ? '+' : '\u2212'}${Math.round(Math.abs(delta) * 100)} %`;
  return `<div class="tip-head">${dot} ${timingLabel}</div><p>Ahora ${moneyLabel(r.sell!.price)} · media ${moneyLabel(r.mediaPrice)} (${deltaText}). La media es la mediana de ${num(trend[5])} lecturas.${trend[5] < SOLID_SAMPLES ? ' Hay pocos datos.' : ''}</p>`;
}

function getRecipeTrend(product: number) {
  return data?.trends?.items[String(product)];
}

/** Focusable sale signal beside Ahora; no dot is shown without a usable comparison. */
function sellTimingDotHtml(r: RecipeRow): string {
  if (!r.sell || r.sell.outlier || r.mediaPrice === null) return '';
  const trend = getRecipeTrend(r.product);
  if (!trend) return '';
  const timing = dishSellTiming(r.sell.price, r.mediaPrice);
  const { label, dot } = timingSignal(timing);
  const explanation = `${label}: compara Ahora con la Media (umbral 97 % o más / 90 % o menos).`;
  return `<span class="sell-dot" tabindex="0" title="${esc(explanation)}" aria-label="${esc(explanation)}" data-tip="${esc(saleComparisonTip(r, trend, timing))}">${dot}</span>`;
}

function sellOwnedBadge(r: RecipeRow): string {
  if (!r.sell || r.sell.outlier || r.mediaPrice === null || dishSellTiming(r.sell.price, r.mediaPrice) !== 'good') return '';
  const total = stockTotalsForLibro().get(r.product)?.total ?? 0;
  if (total <= 0) return '';
  const tip = `Tienes ${num(total)} hechos. El precio está por encima de su media: buen momento para venderlos. Lo que pagaste ya está gastado; el rojo de beneficio solo dice que no compensa cocinar más a los precios de hoy.`;
  return ` <span class="tag owned-sell" tabindex="0" data-tip="${esc(tip)}" title="${esc(tip)}">🟢 Vende lo que tienes (${num(total)})</span>`;
}

function cookingProfitTitle(value: number | null, base: string): string {
  return value !== null && value < 0 ? 'No compensa cocinar más a los precios de hoy.' : base;
}

/** Sale cell median comparison line and sample count. */
function sellHtml(r: RecipeRow): string {
  if (!r.sell || r.sell.outlier) return r.mediaPrice !== null ? `<small class="sale-media">Media ${moneyHtml(r.mediaPrice)}${trendSamples(r.product) < SOLID_SAMPLES ? ' <span class="tag warn">pocos datos</span>' : ''}</small>` : '';
  const trend = getRecipeTrend(r.product);
  if (r.mediaPrice === null || !trend) return '<small class="sale-media muted">sin media</small>';
  const delta = r.sell.price / r.mediaPrice - 1;
  const deltaText = delta === 0 ? 'igual' : `${delta > 0 ? '+' : '\u2212'}${Math.round(Math.abs(delta) * 100)} %`;
  const timing = dishSellTiming(r.sell.price, r.mediaPrice);
  const tip = saleComparisonTip(r, trend, timing);
  return `<small class="sale-media" tabindex="0" data-tip="${esc(tip)}">Media ${moneyHtml(r.mediaPrice)} (${deltaText})${trend[5] < SOLID_SAMPLES ? ' <span class="tag warn">pocos datos</span>' : ''}</small>`;
}

function trendSamples(id: number): number { return data?.trends?.items[String(id)]?.[5] ?? 0; }

/** «Muro» under the sale price: units listed up to 5 % above the cheapest (Blizzard's last snapshot). */
function wallHtml(r: RecipeRow): string {
  const depth = data?.depth;
  if (!depth) return '';
  const wall = wallUnits(depth.items[String(r.product)]);
  const crowded = r.soldPerDay !== null && wall > Math.max(1, r.soldPerDay);
  const title = `${num(wall)} unidades a la venta hasta un 5 % por encima del precio más barato (${depthSource(r.product, depth.at)}). ${r.soldPerDay === null ? 'Ventas/día: sin datos fiables todavía.' : crowded ? 'Son más de las que se venden en un día: tardarás en vender o tendrás que bajar el precio.' : 'Se venden en menos de un día.'}`;
  return `<small class="wall ${crowded ? 'crowded' : ''}" title="${esc(title)}">${num(wall)} u. a ≤ +5 %</small>`;
}

function recipeIngredientsHtml(r: RecipeRow, ctx: PriceContext): string {
  const crafts = Math.max(1, Math.floor(state.plan[r.product] ?? 0));
  let cheapCount = 0;
  const overMax: string[] = [];
  const canEvaluateProfit = r.complete && r.mediaPrice !== null;
  const details = r.recipe.reagents.map(([id, perCraft]) => {
    const units = perCraft * crafts;
    const auction = ahPrice(ctx.prices[String(id)], usualPrice(id, ctx.trends));
    const ladder = ctx.depth?.items[String(id)];
    const walked = auction && units > 1 ? ladderCost(ladder, units) : null;
    const auctionUnit = auction ? Math.max(auction.price, walked?.avg ?? auction.price) : null;
    const vendorUnit = ctx.vendor[String(id)];
    const option = bulkUnitPrice(id, units, ctx);
    const where = option?.where === 'vendor' ? 'vendor' : 'ah';
    const usual = usualPrice(id, ctx.trends) ?? trendPrice(id, ctx.trends);
    const verdict = option?.where === 'vendor' ? 'fijo' : nowPriceVerdict(option?.price ?? null, usual);
    if (verdict === 'barato') cheapCount++;
    const max = r.complete ? maxIngredientPrice(r.recipe.reagents, id, r.dishes, r.mediaPrice, settings().fee, r.ovenCost, ctx, crafts) : null;
    const affordable = max !== null && option !== null && option.price <= max;
    const maxCell = max === null ? '—' : `<span class="${affordable ? 'pos' : 'neg'}">${moneyHtml(max)}</span><small class="max-verdict ${affordable ? 'pos' : 'neg'}">${affordable ? '🟢 compra' : '🔴 no compensa'}</small>`;
    if (canEvaluateProfit && (option === null || max === null || option.price > max)) overMax.push(nameOf(id).es);
    const delta = option && usual !== null && usual > 0
      ? `${option.price < usual ? '−' : '+'}${num(Math.abs((option.price / usual - 1) * 100), 0)} %`
      : '—';
    const fewData = usual !== null && (ctx.trends?.[String(id)]?.[5] ?? 0) < SOLID_SAMPLES ? ' <small class="muted">pocos datos</small>' : '';
    const verdictLabel = verdict === 'fijo' ? 'Precio fijo' : verdict === 'sin-media' ? '\u26AA Sin media' : verdict === 'barato' ? '\u{1F7E2} Barato: compra' : verdict === 'caro' ? '\u{1F534} Caro: espera' : '\u{1F7E1} Normal';
    const verdictCell = `<span class="now-verdict ${verdict}">${verdictLabel}</span>${verdict !== 'fijo' && verdict !== 'sin-media' ? fewData : ''}`;
    const short = walked?.short && !ctx.depth?.truncated?.[String(id)] ? walked.short : 0;
    const auctionPrice = auctionUnit === null ? '—' : `${moneyHtml(auctionUnit)}/u${short ? ` <small class="neg">faltan ${num(short)}</small>` : ''}`;
    return `<tr><td class="detail-ingredient">${icon(id)}<span>${esc(nameOf(id).es)}</span></td><td class="num">${num(units)}</td><td class="num">${auctionPrice}</td><td class="num">${vendorUnit && vendorUnit > 0 ? `${moneyHtml(vendorUnit)}/u` : '—'}</td><td class="num" title="${option ? `Precio real de compra: ${moneyLabel(option.price)}/u` : 'Sin precio de compra'}">${maxCell}</td><td class="center"><span class="where-tag w-${where}">${where === 'vendor' ? 'Mercader' : 'Subasta'}</span></td><td class="num">${delta}</td><td class="center">${verdictCell}</td></tr>`;
  }).join('');
  const summary = `<p class="detail-summary">Comprar ahora: ${cheapCount} de ${r.recipe.reagents.length} ingredientes están baratos.${canEvaluateProfit ? overMax.length === 0 ? ' <span class="pos">🟢 Rentable comprar ahora</span>' : ` <span class="neg">🔴 No compensa comprar ahora: ${esc(overMax.join(', '))} por encima del máximo</span>` : ''}</p>`;
  const days = state.plan[r.product] && r.soldPerDay && r.soldPerDay > 0
    ? `<p class="detail-caption">≈ ${num(crafts * r.dishes / r.soldPerDay, 1)} días para vender ${num(crafts * r.dishes, 0)} platos al ritmo de toda la subasta (${num(r.soldPerDay)} vendidos/día)</p>`
    : '';
  return `<tr class="recipe-details" data-detail-product="${r.product}"><td colspan="13"><div class="detail-wrap"><p class="detail-caption">Ingredientes ${state.plan[r.product] ? `para ${num(crafts)} recetas` : 'para 1 receta'}</p><table class="detail-table"><thead><tr><th>Ingrediente</th><th class="num">Necesitas</th><th class="num">Subasta /u</th><th class="num">Mercader /u</th><th class="num">Máx. rentable</th><th class="center">Compra en</th><th class="num">Ahora vs normal</th><th class="center">Veredicto</th></tr></thead><tbody>${details || '<tr><td colspan="8" class="empty">Esta receta no tiene ingredientes.</td></tr>'}</tbody></table>${summary}${days}</div></td></tr>`;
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
      set('cost', 'num muted', costAndPlannedHtml(row, priceContext()));
      set('breakeven', `num ${breakEvenCls(row)}`, moneyHtml(breakEvenPrice(row, settings().fee)));
      set('profit', `num ${profitClass(row.profit)}`, `${row.profit === null ? '—' : `<b>${moneyHtml(row.profit)}</b>`}${row.nowProfit === null ? '' : `<small class="profit-now">Si vendes ahora: ${moneyHtml(row.nowProfit)}</small>`}${row.mediaPrice === null && row.sell ? '<small class="muted">sin media</small>' : ''}`);
      set('total', `num total-col ${moneyClass(total)}`, totalCell(total));
      const profitCell = cell('profit');
      const totalCellElement = cell('total');
      if (profitCell) profitCell.title = cookingProfitTitle(row.profit, 'Beneficio esperado por receta: platos por receta × Media (o Ahora si falta media) × (1 − comisión) − ingredientes actuales − horno.');
      if (totalCellElement) totalCellElement.title = cookingProfitTitle(total, 'Ganancia total estimada para las recetas planificadas.');
    }
  }
  const foot = document.querySelector<HTMLElement>('#recipes tfoot');
  if (foot) foot.outerHTML = tickedTotalFoot();
}

/** Keep batch buttons in sync with edits made directly in the visible «Hacer» inputs. */
function syncBatchButtons(): void {
  const visible = visibleRows();
  for (const button of document.querySelectorAll<HTMLButtonElement>('#controls .batch-button')) {
    const crafts = Number(button.dataset.crafts);
    const active = visible.length > 0 && visible.every((r) => (state.plan[r.product] ?? 0) === crafts);
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('btn-gold', active);
  }
}

/** The rows the table shows with the current filters (unsorted). */
function visibleRows(): RecipeRow[] {
  return computeRows()
    .filter((r) => shoppingRevealedRecipes.has(r.product) || (
      (!state.onlyKnown || r.known)
      && (!state.hideLosing || (r.profit ?? 0) > 0)
      && (!favouritesOnly || state.favourites.includes(r.product))
    ));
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
    .flatMap((r) => {
      const n = nameOf(r.product);
      const isFavourite = state.favourites.includes(r.product);
      const make = state.plan[r.product] ?? '';
      const profitCls = r.profit === null ? '' : r.profit > 0 ? 'pos' : 'neg';
      const total = totalProfit(r.profit, state.plan[r.product] ?? 0);
      const totalCls = moneyClass(total);
      const expanded = expandedRecipes.has(r.product);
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
      return [`<tr data-product="${r.product}" class="${r.known ? '' : 'unknown'} ${make ? 'planned' : ''} ${shoppingHoverProducts.includes(r.product) ? 'shopping-highlight' : ''}">
        <td class="center tick-col"><input class="tick" type="checkbox" data-product="${r.product}" ${ticked.has(r.product) ? 'checked' : ''} aria-label="Contar ${esc(n.es)} en la lista de la compra"></td>
        <td class="num" title="${esc(r.limit ? limitText(r.limit, r.cap) : 'Ventas/día: sin datos fiables todavía')}"><input class="make" type="number" min="0" step="1" inputmode="numeric" data-product="${r.product}" value="${make}" placeholder="${r.suggested ?? '—'}" aria-label="Recetas de ${esc(n.es)}"></td>
        <td class="ico">${icon(r.product)}</td>
        <td class="name"><button class="favourite-toggle" type="button" data-favourite="${r.product}" aria-label="${isFavourite ? 'Quitar de favoritas' : 'Marcar como favorita'}" aria-pressed="${isFavourite}" title="${isFavourite ? 'Quitar de favoritas' : 'Marcar como favorita'}">${isFavourite ? '★' : '☆'}</button> <button class="recipe-expand" type="button" data-expand-recipe="${r.product}" aria-expanded="${expanded}"><span class="recipe-caret" aria-hidden="true">${expanded ? '▾' : '▸'}</span>${esc(n.es)}</button> ${itemLink(r.product, 'recipe-item-link')}<small>${esc(n.en)}</small>${ownedLabel(r.product)}${sellOwnedBadge(r)}${flags}${learn}${learnRecipe}</td>
        <td class="center">${r.known ? '<span class="yes">✔</span>' : '<span class="no">✖</span>'}</td>
        <td class="center where">${r.oven ? '🔥 Horno' : 'Fuego'}</td>
        <td class="num"${r.ownSoldPerDay === null && r.soldPerDay === null ? ' title="Ventas/día: sin datos fiables todavía"' : ` title="${esc(r.ownSoldPerDay !== null ? OWN_SALES_TITLE : FOREVER_ECONOMY_TITLE)}"`}>${r.ownSoldPerDay === null && r.soldPerDay === null ? '—' : `${num(r.ownSoldPerDay ?? r.soldPerDay!, (r.ownSoldPerDay ?? r.soldPerDay!) < 10 ? 1 : 0)}<sup class="own-mark" aria-label="${r.ownSoldPerDay !== null ? 'Estimación propia' : 'Dato provisional de Forever Economy'}">${r.ownSoldPerDay !== null ? '◆' : '~'}</sup>`}</td>
        <td class="num muted" data-cost="${r.product}" title="${COST_TITLE}">${costAndPlannedHtml(r, ctx)}</td>
        <td class="num ${breakEvenCls(r)}" data-breakeven="${r.product}" title="${BREAKEVEN_TITLE}">${moneyHtml(breakEvenPrice(r, settings().fee))}</td>
        <td class="num sale-cell"><b>${moneyHtml(r.sell?.price)}</b>${sellTimingDotHtml(r)}${r.sell ? sourceTag(r.product, r.sell.outlier) : ''}${sellHtml(r)}${wallHtml(r)}</td>
        <td class="num" title="${esc(publish?.dia === null ? 'Ventas/día: sin datos fiables todavía' : sellTiming(r.product) || 'Precio bajo el mínimo actual, respetando el coste y el 90 % del precio habitual.')}">${publish ? `${moneyHtml(publish.precio)}${publish.dia === null ? '' : ` · ${num(publish.dia)} /día`}${publish.esperar ? ' <span class="tag warn">⏳ esperar</span>' : ''}` : '—'}</td>
        <td class="num ${profitCls}" data-profit="${r.product}" title="${esc(cookingProfitTitle(r.profit, 'Beneficio esperado por receta: platos por receta × Media (o Ahora si falta media) × (1 − comisión) − ingredientes actuales − horno. Debajo se muestra el beneficio si vendes al precio Ahora.'))}">${r.profit === null ? '—' : `<b>${moneyHtml(r.profit)}</b>`}${r.nowProfit === null ? '' : `<small class="profit-now">Si vendes ahora: ${moneyHtml(r.nowProfit)}</small>`}${r.mediaPrice === null && r.sell ? '<small class="muted">sin media</small>' : ''}</td>
        <td class="num">${r.profit === null ? '—' : moneyHtml(r.profit * 3600 / (Math.max(0.001, settings().secondsPerCraft) * PLANNER_OVERHEAD))}</td>
        <td class="num total-col ${totalCls}" data-total="${r.product}" title="${esc(cookingProfitTitle(total, 'Ganancia total estimada para las recetas planificadas.'))}">${totalCell(total)}</td>
      </tr>`, ...(expanded ? [recipeIngredientsHtml(r, ctx)] : [])];
    })
    .join('');

  $('#recipes').innerHTML = data
    ? `${alertHtml}<table><thead><tr>${tickHead}${head}</tr></thead><tbody>${body || '<tr><td colspan="13" class="empty">Ninguna receta con estos filtros.</td></tr>'}</tbody>${tickedTotalFoot()}</table>${hiddenDishCount > 0 ? `<p class="tip-note">Ocultos ${hiddenDishCount} platos que valen menos de 1 plata.</p>` : ''}`
    : `<p class="empty">${loadError ? `⚠ ${esc(loadError)}` : 'Cargando recetas y precios…'}</p>`;
  syncTickAll();
}

// ---------------------------------------------------------------- render: shopping list

function renderFavouriteShopping(): void {
  const el = $('#shopping');
  const tickedRecipes = data?.recipes.filter((r) => tickedFor(state).has(r.product)) ?? [];
  const count = tickedRecipes.length;
  const countLabel = `${count} ${count === 1 ? 'receta marcada' : 'recetas marcadas'}`;
  const emptyMessage = 'Marca con la casilla las recetas que vas a cocinar para ver aquí lo que tienes que comprar.';
  if (!data) {
    el.innerHTML = `<h2>Lista de la compra <span class="favourite-count">0 recetas marcadas</span></h2><p class="empty">${emptyMessage}</p>`;
    return;
  }
  if (!count) {
    el.innerHTML = `<h2>Lista de la compra <span class="favourite-count">${countLabel}</span></h2><p class="empty">${emptyMessage}</p>`;
    return;
  }
  const tickedProducts = tickedRecipes.map((r) => r.product);
  const lines = recipeShopping(data.recipes, tickedProducts, state.plan, priceContext());
  const total = lines.reduce((sum, line) => sum + (line.cost ?? 0), 0);
  const content = lines.map((line) => {
    const names = line.products.map((product) => itemDisplayName(product)).join(', ');
    const products = line.products.join(',');
    const source = line.where === 'vendor' ? 'Mercader' : 'Subasta';
    const constraints = rowsCache.filter((r) => line.products.includes(r.product)).map((r) => ({
      row: r,
      max: maxIngredientPrice(r.recipe.reagents, line.id, r.dishes, r.mediaPrice, settings().fee, r.ovenCost, priceContext(), state.plan[r.product] || 1),
    })).filter((x) => x.max !== null).sort((a, b) => a.max! - b.max!);
    const limiting = constraints[0];
    const buyUnit = bulkUnitPrice(line.id, line.units ?? 1, priceContext());
    const worth = limiting && buyUnit ? buyUnit.price <= limiting.max! : false;
    const maxLabel = limiting
      ? `<small class="max-verdict ${worth ? 'pos' : 'neg'}" title="La receta que limita es ${esc(nameOf(limiting.row.product).es)}; se usa el menor máximo rentable entre las recetas marcadas.">Máx. rentable ${moneyHtml(limiting.max)} · ${worth ? '🟢 compra' : '🔴 no compensa'}</small>`
      : '';
    const unplannedNote = line.units === null ? '<small class="shopping-note">pon una cantidad en Hacer</small>' : '';
    return `<div class="shopping-list-row"><button class="shopping-line" type="button" data-shopping-products="${products}"><span class="shopping-item">${icon(line.id)}<b>${esc(nameOf(line.id).es)}</b></span><span class="shopping-cost">${line.cost === null ? '—' : moneyHtml(line.cost)}</span><span class="shopping-meta"><span class="shopping-amount">${line.units === null ? '—' : num(line.units)} u.</span><span class="shopping-meta-separator">·</span><span class="where-tag w-${line.where === 'vendor' ? 'vendor' : 'ah'}">${source}</span><span class="shopping-meta-separator">·</span><span class="shopping-recipes">para ${esc(names)}</span></span><span class="shopping-detail">${maxLabel}${unplannedNote}</span></button></div>`;
  }).join('');
  el.innerHTML = `<h2>Lista de la compra <span class="favourite-count">${countLabel}</span></h2><div class="shopping-lines">${content || '<p class="empty">Estas recetas no tienen ingredientes.</p>'}</div><footer class="shopping-total"><span>Total</span><b>${moneyHtml(total)}</b></footer>`;
}

let lastList: ShoppingList | null = null;

function whereLabel(where: string | undefined): string {
  return where === 'vendor' ? 'Vendedor' : where === 'craft' ? 'Fabricar' : where === 'ah' ? 'Subasta' : '¿?';
}

function renderShopping(): void {
  const el = $('#shopping');
  if (!data || plan().size === 0) {
    lastList = null;
    el.innerHTML = `<h2>Lista de la compra</h2><p class="empty">Escribe cuántas recetas quieres hacer en la columna «Hacer».</p>`;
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
      const vendorTitle = i.unit?.where === 'vendor' ? vendorPriceTitle(ctx, i.id) : '';
      return `<div class="card ing">
        ${icon(i.id, 'lg')}
        <div class="ing-body">
          <div class="ing-name">${itemLink(i.id)}</div>
          <div class="ing-buy">Comprar <b>${num(i.buy)}</b> <span class="where-tag w-${i.unit?.where ?? 'none'}">${whereLabel(i.unit?.where)}</span>${i.unit?.where === 'ah' ? sourceTag(i.id, i.unit.outlier) : ''}${i.unit?.outlier ? ' <span class="tag warn">precio raro</span>' : ''}</div>
          <div class="muted"><span${vendorTitle ? ` title="${esc(vendorTitle)}"` : ''}>${moneyHtml(i.unit?.price)}/u</span>${i.unit?.depth ? ` <span class="tag" title="${esc(`Precio medio de las ${num(i.unit.depth.units)} unidades más baratas a la venta (${depthSource(i.id, i.unit.depth.at)}). La más barata está a ${moneyLabel(i.unit.depth.first)}.${i.unit.depth.short > 0 ? ` No hay suficientes: faltan ${num(i.unit.depth.short)}, contadas al precio más alto.` : ''}`)}">media${i.unit.depth.short > 0 ? ' ⚠' : ''}</span>` : ''}</div>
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
    <div class="cards ings">${ovenIng}${ingCards}</div>
    <p class="credit-line">Precios: escaneo del Libro de Subasta / foto de Blizzard (${data.updated ? timeLocal(data.updated) : 'sin datos'}) · <a class="credit" href="${UMBRAL_HOME}" target="_blank" rel="noopener">Umbral Market</a> · Ventas/día: <a class="credit" href="https://forever-economy.com" target="_blank" rel="noopener">Forever Economy</a></p>`;
}

// ---------------------------------------------------------------- render all

function renderAll(): void {
  renderAccount();
  renderHeader();
  renderSource();
  renderTable();
  renderFavouriteShopping();
  renderTabs();
}

// ---------------------------------------------------------------- render: stats and charts

function tabFromHash(): Tab {
  const h = location.hash.replace('#', '');
  return h === 'estadisticas' || h === 'graficos' || h === 'materias' || h === 'tengo' ? h : 'recetas';
}

function renderOwned(): void {
  const el = $('#tab-tengo');
  const recipeList = data?.recipes ?? [];
  const ctx = priceContext();
  const vendorPrice = (id: number) => ctx.vendor[String(id)];
  const recordedCosts = new Map([...dishCosts(libro, 'market', vendorPrice)]
    .filter(([, value]) => !value.unpriced)
    .map(([product, value]) => [product, value] as [number, { perDish: number }]));
  const rows = ownedDishes(recipeList, computeRows(), ownedStock(), recordedCosts, settings().fee);
  const body = rows.rows.map((r) => {
    const n = nameOf(r.product);
    const marketRow = rowsCache.find((candidate) => candidate.product === r.product);
    const trend = getRecipeTrend(r.product);
    const signal = timingSignal(r.timing);
    const dot = marketRow && trend && r.nowPrice !== null && r.mediaPrice !== null
      ? `<span class="sell-dot" tabindex="0" title="${esc(signal.label)}" aria-label="${esc(signal.label)}" data-tip="${esc(saleComparisonTip(marketRow, trend, r.timing))}">${signal.dot}</span>`
      : '';
    const detail = ownedDetail(r.product);
    const cost = r.cost === null
      ? `<span tabindex="0" data-tip="El Libro no tiene registrada la compra de sus ingredientes">—</span>`
      : moneyHtml(r.cost);
    return `<tr>
      <td class="name" title="${esc(detail)}">${icon(r.product)} ${itemLink(r.product)}</td>
      <td class="num">${num(r.units)}</td>
      <td class="num sale-cell">${moneyHtml(r.nowPrice)}${dot}</td>
      <td class="num">${moneyHtml(r.mediaPrice)}</td>
      <td class="num">${moneyHtml(r.proceeds)}</td>
      <td class="num">${cost}</td>
      <td class="num ${moneyClass(r.profit)}">${moneyHtml(r.profit)}</td>
    </tr>`;
  }).join('');
  const empty = 'No tienes platos hechos, o el Libro de Subasta aún no ha guardado tu inventario. Haz /reload en el juego con el sincronizador en marcha.';
  el.innerHTML = `<h2>🧺 Lo que tengo</h2><p class="owned-summary">Lo que pagaste ya está gastado: aquí solo importa si el precio está alto (🟢) o bajo (🔴) para vender.</p>${rows.rows.length ? `<div class="table-wrap"><table><thead><tr><th>Plato</th><th class="num">Tienes</th><th class="num">Ahora</th><th class="num">Media</th><th class="num">Si vendes todo ahora</th><th class="num">Te costó</th><th class="num">Ganancia real</th></tr></thead><tbody>${body}</tbody><tfoot><tr><td colspan="2">Total del inventario</td><td class="num">${moneyHtml(rows.totals.nowValue)}</td><td class="num">${moneyHtml(rows.totals.mediaValue)}</td><td class="num">${moneyHtml(rows.totals.proceeds)}</td><td class="num">${moneyHtml(rows.totals.cost)}</td><td class="num ${moneyClass(rows.totals.profit)}">${moneyHtml(rows.totals.profit)}</td></tr>${rows.totals.unknownCost > 0 ? `<tr><td colspan="7"><small>sin contar ${num(rows.totals.unknownCost)} platos sin coste registrado</small></td></tr>` : ''}</tfoot></table></div>` : `<p class="empty">${empty}</p>`}`;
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
  $('#tab-tengo').hidden = tab !== 'tengo';
  if (tab === 'estadisticas') renderStats();
  if (tab === 'graficos') renderCharts();
  if (tab === 'materias') renderMaterials();
  if (tab === 'tengo') renderOwned();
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
      : `<p>Talento medido: <b>${num(s.talent.average * 100, 0)} %</b> <small class="muted">(${s.talent.samples} recetas)</small></p>`;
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
      const variantCell = (value: typeof d.variants.cheaperFirst, explanation: string) => {
        const tip = value ? `${explanation} ${num(value.hours, 1)} h cubiertas.` : `${explanation} Sin horas cubiertas para esta variante.`;
        return `<td class="num" tabindex="0" data-tip="${esc(esc(tip))}">${perDay(value?.perDay)}</td>`;
      };
      const share = d.share === null ? 'sin ventas contadas' : `tu parte: ${num(d.share * 100, d.share < 0.1 ? 1 : 0)} %`;
      return `<tr>
      <td class="name">${icon(d.id)} <a class="item" href="${esc(itemUrl(d.id))}" target="_blank" rel="noopener">${esc(nameOf(d.id).es)}</a></td>
      <td class="num"><b>${perDay(d.ownerPerDay)}</b></td>
      <td class="num" tabindex="0" data-tip="${esc(esc(`${num(d.oursUnits)} uds en ${num(c.hours)} h · ${share}`))}">${perDay(d.oursPerDay)}</td>
      <td class="num" tabindex="0" data-tip="${esc(esc(strictTip))}">${perDay(d.strict?.perDay)}</td>
      ${variantCell(d.variants.cheaperFirst, 'Más barata primero: descarta la venta si persistió sin cambios un anuncio más barato del mismo plato.')}
      ${variantCell(d.variants.cheaperFirstStrict, 'Más barata + estricta: además descarta la venta si apareció un anuncio nuevo del mismo plato y tamaño.')}
      ${variantCell(d.variants.shrinkOnly, 'Solo pilas que bajan: cuenta únicamente las unidades que desaparecen de pilas persistentes.')}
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
      <thead><tr><th>Plato</th><th class="num">Tú</th><th class="num">Base</th><th class="num">Estricta</th><th class="num">Más barata primero</th><th class="num">C + estricta</th><th class="num">Solo pilas que bajan</th><th class="num" title="Horas en que vendiste tú más que nuestra estimación / horas con ventas tuyas">Horas cortas</th><th>Notas</th></tr></thead>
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
      return r ? { reagents: r.reagents, dishesPerCraft: dishesPerCraft(r.qty, r.qty) } : undefined;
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
  const visibleProducts = new Set(computeRows().map((row) => row.product));
  const hasFavourites = state.favourites.length > 0;
  const favouriteRows = favouriteReagents(data.recipes, state.favourites, state.plan);
  const plannedUnits = new Map(favouriteRows.map((r) => [r.id, r.units]));
  const favouriteProducts = new Set(state.favourites);
  const recipes = hasFavourites && !materialsAll
    ? data.recipes.filter((r) => favouriteProducts.has(r.product))
    : data.recipes.filter((r) => visibleProducts.has(r.product) && (materialsAll || known.has(r.product)));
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
    return { id, ah, vendor: isVendor ? vendor : null, current, trend, verdict, bulk: ladderCost(ctx.depth?.items[String(id)], MATERIALS_BULK), paid: paid.get(id), units: plannedUnits.get(id) ?? 0 };
  });
  rows.sort((a, b) => {
    if (!!a.vendor !== !!b.vendor) return a.vendor ? 1 : -1;
    const [sa, ra] = verdictOrder(a.verdict);
    const [sb, rb] = verdictOrder(b.verdict);
    return sa - sb || ra - rb || nameOf(a.id).es.localeCompare(nameOf(b.id).es);
  });

  const dishes = (id: number) => {
    const products = usedIn.get(id) ?? [];
    if (hasFavourites && !materialsAll) {
      return products.map((p) => `<span class="material-recipe">${icon(p)}${esc(nameOf(p).es)}</span>`).join(' ');
    }
    const list = products.map((p) => nameOf(p).es);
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
        ? `<span class="tag" title="${esc(vendorPriceTitle(ctx, r.id))}">Vendedor</span>`
        : `<span class="tag price-${v.status}" title="${
            v.ref === null ? 'Aún no hay lecturas de su precio' : `Comparado con su precio habitual (${v.samples} lecturas)`
          }">${VERDICT_LABEL[v.status]}</span>${v.ratio !== null ? ` <small>${ratioText(v.ratio)}</small>` : ''}`;
      const t = r.trend;
      return `<tr>
        <td class="name">${icon(r.id)} ${itemLink(r.id)}</td>
        <td>${status}</td>
        <td class="num"${r.vendor ? ` title="${esc(vendorPriceTitle(ctx, r.id))}"` : ''}>${r.vendor ? money(r.vendor) : r.current !== null ? money(r.current) : '—'}</td>
        <td class="num">${r.units ? `${num(r.units)} u.` : '<span class="muted">—</span>'}</td>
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
    ? `Precio habitual = mediana del precio de mercado (promedio del 15 % de unidades más baratas), calculada con lecturas horarias de los últimos ${trends.days} días (historial desde el ${esc(dateLocal(since))}). Rango normal = la mitad central de esas lecturas (desde ${SOLID_SAMPLES}). El veredicto se muestra desde la primera lectura y se marca «pocos datos» hasta ${SOLID_SAMPLES} lecturas.`
    : 'Aún no hay historial de precios: se irá llenando cada hora.';
  el.innerHTML = `<h2>🧺 Materias primas</h2>
    <div class="stats-bar">
      ${hasFavourites ? `<div class="make-batches" role="group" aria-label="Filtrar materias primas"><button id="materialsFavourites" class="btn btn-sm ${!materialsAll ? 'btn-gold' : ''}" type="button" aria-pressed="${!materialsAll}">Solo favoritas</button><button id="materialsAll" class="btn btn-sm ${materialsAll ? 'btn-gold' : ''}" type="button" aria-pressed="${materialsAll}">Todas</button></div>` : ''}
    </div>
    ${hasFavourites ? '' : '<p class="muted">Marca recetas como favoritas (★) para ver aquí solo lo que tienes que comprar.</p>'}
    <div class="totals">
      <div><span>🟢 Baratos ahora</span><b>${counts.barato}</b></div>
      <div><span>🟡 Normales</span><b>${counts.normal}</b></div>
      <div><span>🔴 Caros ahora</span><b>${counts.caro}</b></div>
      <div><span>Sin datos</span><b>${counts['sin-datos']}</b></div>
    </div>
    ${
      rows.length
        ? `<div class="table-wrap"><table class="grid stats-table materials-table">
      <thead><tr><th>Materia</th><th>Ahora</th><th class="num">Precio mínimo</th><th class="num">Necesitas</th><th class="num" title="Media de las ${MATERIALS_BULK} unidades más baratas">Comprar ${MATERIALS_BULK} u.</th><th class="num">Habitual</th><th class="num">Rango normal</th><th class="num">Mín – máx</th><th class="num">Tú pagaste</th><th>Se usa en</th></tr></thead>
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
function currentSettings(): string {
  return JSON.stringify(settingsFromState(state, null));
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

/** New data from the PC: recipes and Libro de Subasta. */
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
  if (d.libro) {
    libro = mergeLibro(libro, d.libro.libro).libro;
    void saveHistory(libro);
  }
  saveState(state);
  if (!d.settings) scheduleSettingsPush();
  if (houseChanged) void fetchData();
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
      at('libro', synced.libro?.syncedAt)
    );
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
  if (id === 'maxPerDish') {
    // Optional fields: empty (or not a positive number) clears them.
    const n = Number(value);
    const v = value.trim() === '' || !Number.isFinite(n) || n <= 0 ? null : n;
    state.maxPerDish = v === null ? null : Math.max(1, Math.min(10000, Math.floor(v)));
    return;
  }
  const v = Number(value);
  if (!Number.isFinite(v)) return;
  const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
  if (id === 'share') state.sharePercent = clamp(v, 1, 100);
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
    else if (t.id === 'onlyKnown') state.onlyKnown = t.checked;
    else if (t.id === 'hideLosing') state.hideLosing = t.checked;
    else numberInput(t.id, t.value);
    persist();
    renderAll();
  });
  controls.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('#favouritesOnly')) {
      favouritesOnly = !favouritesOnly;
      renderAll();
      return;
    }
    const batch = t.closest<HTMLButtonElement>('.batch-button');
    if (batch) {
      const crafts = Number(batch.dataset.crafts);
      const visible = visibleRows().map((r) => r.product);
      const active = visible.length > 0 && visible.every((p) => (state.plan[p] ?? 0) === crafts);
      state.plan = fillPlan(state.plan, visible, active ? 0 : crafts);
      persist();
      renderAll();
    } else if (t.id === 'showAll') {
      clearFilters(state);
      favouritesOnly = false;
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

  window.addEventListener('hashchange', () => {
    tab = tabFromHash();
    renderTabs();
  });
  $('#tab-materias').addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const t = target.closest<HTMLButtonElement>('#materialsAll, #materialsFavourites');
    if (!t) return;
    materialsAll = t.id === 'materialsAll';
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
        renderAll();
      }
    });
  }

  $('#recipes').addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const favourite = target.closest<HTMLButtonElement>('.favourite-toggle');
    if (favourite) {
      const product = Number(favourite.dataset.favourite);
      state.favourites = state.favourites.includes(product)
        ? state.favourites.filter((id) => id !== product)
        : [...state.favourites, product];
      if (state.favourites.length <= 1) materialsAll = false;
      if (state.favourites.length === 0) favouritesOnly = false;
      persist();
      renderAll();
      return;
    }
    const expand = target.closest<HTMLButtonElement>('.recipe-expand');
    if (expand) {
      const product = Number(expand.dataset.expandRecipe);
      if (expandedRecipes.has(product)) expandedRecipes.delete(product);
      else expandedRecipes.add(product);
      renderTable();
      return;
    }
    const recipeRow = target.closest<HTMLTableRowElement>('tr[data-product]');
    if (recipeRow) {
      const selectedText = window.getSelection()?.toString();
      if (selectedText) return;
      if (target.closest('input, button, a, select, label, textarea, [contenteditable="true"]')) return;
      const product = Number(recipeRow.dataset.product);
      if (expandedRecipes.has(product)) expandedRecipes.delete(product);
      else expandedRecipes.add(product);
      renderTable();
      return;
    }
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
    const product = Number(t.dataset.product);
    const detail = document.querySelector<HTMLElement>(`#recipes tr[data-detail-product="${product}"]`);
    const row = rowsCache.find((r) => r.product === product);
    if (detail && row) detail.outerHTML = recipeIngredientsHtml(row, priceContext());
    renderFavouriteShopping();
    syncBatchButtons();
  });
  $('#recipes').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'makeAll') {
      if (t.value.trim() === '') return;
      state.plan = fillPlan(state.plan, visibleRows().map((r) => r.product), Number(t.value));
      persist();
      renderTable();
      renderFavouriteShopping();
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
    renderFavouriteShopping();
  });

  $('#shopping').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const line = t.closest<HTMLButtonElement>('.shopping-line');
    if (line) {
      const products = (line.dataset.shoppingProducts ?? '').split(',').map(Number).filter(Boolean);
      for (const product of products) {
        expandedRecipes.add(product);
        shoppingRevealedRecipes.add(product);
      }
      renderTable();
      return;
    }
  });
  const highlightShoppingLine = (target: EventTarget | null) => {
    const wrapper = (target as HTMLElement | null)?.closest<HTMLElement>('.shopping-list-row');
    const line = wrapper?.querySelector<HTMLButtonElement>('.shopping-line');
    shoppingHoverProducts = line ? (line.dataset.shoppingProducts ?? '').split(',').map(Number).filter(Boolean) : [];
    for (const row of document.querySelectorAll<HTMLElement>('#recipes tbody tr[data-product]')) {
      row.classList.toggle('shopping-highlight', shoppingHoverProducts.includes(Number(row.dataset.product)));
    }
  };
  $('#shopping').addEventListener('pointerover', (e) => highlightShoppingLine(e.target));
  $('#shopping').addEventListener('pointerout', (e) => {
    const from = (e.target as HTMLElement).closest('.shopping-list-row');
    const to = (e.relatedTarget as HTMLElement | null)?.closest('.shopping-list-row');
    if (from && from !== to) highlightShoppingLine(null);
  });
  $('#shopping').addEventListener('focusin', (e) => highlightShoppingLine(e.target));
  $('#shopping').addEventListener('focusout', (e) => {
    const to = (e.relatedTarget as HTMLElement | null)?.closest('.shopping-list-row');
    if (!to) highlightShoppingLine(null);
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
