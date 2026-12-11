/**
 * GET /api/addon: what the web computes, for the in-game add-on «LibroDeSubastaDatos»
 * (contract: DATOS.md in the Libro de Subasta repository). The PC client downloads it and writes
 * it as a Lua file. Same calculation as the page (src/main.ts) with the owner's saved settings and
 * synced recipes; only derived values (current minimum, median, quartiles), never raw history.
 */
import {
  breakEvenPrice,
  buildRows,
  feeFor,
  suggest,
  SUGGEST_DISHES,
  unitPrice,
  usualPrice,
  worthAt,
  WORTH_BATCHES,
  OVEN_ITEM_ID,
  TALENT_PERCENT,
  type RecipeRow,
  type Settings,
} from '../src/core/calc.js';
import { planner, PLANNER_OVERHEAD } from '../src/core/planner.js';
import { salesByHour } from '../src/core/sales-by-hour.js';
import { buildPriceContext } from '../src/core/plan.js';
import { pickRealm } from '../src/core/scan.js';
import { MIN_SAMPLES, recipeIngredientsVerdict, SOLID_SAMPLES } from '../src/core/trends.js';
import type { DataPayload, StaticData } from '../src/core/types.js';
import { publishAdvice, recipePaybackDays } from '../src/core/publish.js';
import { recipeItemName } from '../src/core/recipe-name.js';
import { DEFAULT_KNOWN_PRODUCTS, DEFAULT_STATE } from '../src/ui/store.js';
import { DEFAULT_OWNER_SETTINGS } from './settings.js';
import type { OwnerSettings, SyncedState } from './store.js';

export const ADDON_DATA_VERSION = 2;

export interface AddonItem {
  n: string;
  receta?: boolean;
  ahora?: number;
  vend?: number;
  h?: number;
  r1?: number;
  r3?: number;
  lo?: number;
  hi?: number;
  lect?: number;
  dias?: number;
  vpd?: number;
}

export type Verdict = 'barato' | 'normal' | 'caro';

export interface AddonRecipe {
  spell: number;
  platos: number;
  reactivos: [number, number][];
  horno: boolean;
  sabe: boolean;
  coste?: number;
  precio?: number;
  venderDesde?: number;
  beneficio?: number;
  vpd?: number;
  ingred?: Verdict;
  ingredPct?: number;
  venta?: Verdict;
  ventaPct?: number;
  ensena?: number[];
  oroHora?: number;
  publicar?: { precio: number; dia: number; esperar?: true };
  recetaCoste?: number;
  recetaDias?: number;
  mejorHora?: [number, number];
  favorita?: true;
}

/** JSON shape of `LibroDeSubastaWeb` (absent fields are nil in Lua). Keys of maps are item ids. */
export interface AddonData {
  version: number;
  horno: number;
  generado: number;
  precios: number;
  casa: { region: string; reglas: string; faccion: string; id: number };
  ajustes: { talento: number; comision: number };
  items: Record<string, AddonItem>;
  recetas: Record<string, AddonRecipe>;
  favoritas: number[];
  sugerencia: Record<string, number>;
  rentables: Record<string, Record<string, number>>;
  planificador: { oro?: number; horas: number; recetas: Record<string, number>; inversion: number; beneficio: number; oroHora: number; recetasTotal: number; horasUsadas: number };
}

export interface AddonInput {
  payload: DataPayload;
  state: SyncedState;
  staticData: StaticData;
  now: number;
}

/** The house the owner chose on the page (saved settings, else the page's defaults). */
export function ownerSettings(state: Pick<SyncedState, 'settings'>): OwnerSettings {
  return state.settings ?? DEFAULT_OWNER_SETTINGS;
}

/** The character the page uses: the one chosen in the settings, else the latest CraftProfit.lua. */
export function ownerCharacter(state: Pick<SyncedState, 'settings' | 'recipes'>): string | null {
  const chosen = state.settings?.character;
  if (chosen) return chosen;
  const latest = Object.entries(state.recipes).sort((a, b) => b[1].mtime - a[1].mtime)[0];
  return latest ? latest[0] : null;
}

const int = (n: number | null | undefined): number | undefined => (n === null || n === undefined || !Number.isFinite(n) ? undefined : Math.round(n));
const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (ratio: number) => Math.round((ratio - 1) * 100);

/** Drops undefined fields so the JSON (and the Lua) carries only what is known. */
function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

export function buildAddonData({ payload, state, staticData, now }: AddonInput): AddonData {
  const s = ownerSettings(state);
  const settings: Settings = {
    fee: feeFor(s.faction),
    share: s.sharePercent / 100,
    maxPerDish: s.maxPerDish,
    ovenMinutes: s.ovenMinutes,
    secondsPerCraft: s.secondsPerCraft,
  };
  const character = ownerCharacter(state);

  // Prices: Umbral item metadata with the owner's newer Auctionator scan merged in, as on the page.
  const realms = state.scan?.realms ?? [];
  const { key } = pickRealm(realms.map((r) => r.key), payload.faction, s.scanRealm);
  const scanItems = realms.find((r) => r.key === key)?.items ?? null;
  const { ctx, sources } = buildPriceContext({
    prices: payload.prices,
    updated: payload.updated,
    recipes: payload.recipes,
    scanItems,
    staticItems: staticData.items,
    vendorOverrides: s.vendorOverrides,
  });
  if (payload.depth) ctx.depth = payload.depth;
  const fromScan = Object.values(sources).includes('scan');
  const pricesAt = fromScan && state.scan ? Math.max(payload.updated, state.scan.fileTime) : payload.updated;

  const knownList = character ? state.recipes[character]?.known : undefined;
  const known =
    knownList && knownList.length > 0
      ? new Map(knownList.map((k) => [k.product, { min: k.min, max: k.max }]))
      : new Map(DEFAULT_KNOWN_PRODUCTS.map((id) => [id, { min: 0, max: 0 }]));
  const hourSales = state.libro
    ? salesByHour(state.libro.libro.ventas, 'Europe/Madrid', now * 1000)
    : undefined;
  const rows = buildRows({
    recipes: payload.recipes,
    known,
    ovenRecipes: new Set(staticData.ovenRecipes),
    ctx,
    settings,
    ownSales: payload.ownSales,
  });

  const trends = payload.trends?.items;
  const nameOf = (id: number) =>
    staticData.items[id]?.es || payload.extraNames[id]?.es || payload.prices[id]?.name || `#${id}`;

  const items: Record<string, AddonItem> = {};
  const addItem = (id: number, row?: RecipeRow) => {
    if (items[id]) return;
    const p = ctx.prices[id];
    const t = trends?.[String(id)];
    const n = t?.[5] ?? 0;
    items[id] = compact({
      n: nameOf(id),
      ahora: p && p.qty > 0 && p.minp > 0 ? int(p.minp) : undefined,
      vend: ctx.vendor[id] ? int(ctx.vendor[id]) : undefined,
      h: t && n >= MIN_SAMPLES ? t[0] : undefined,
      r1: t && n >= SOLID_SAMPLES ? t[1] : undefined,
      r3: t && n >= SOLID_SAMPLES ? t[2] : undefined,
      lo: t ? t[3] : undefined,
      hi: t ? t[4] : undefined,
      lect: t ? n : undefined,
      dias: t ? payload.trends?.days : undefined,
      vpd: row?.soldPerDay ?? undefined,
    });
  };

  const recetas: Record<string, AddonRecipe> = {};
  const favouriteIds = new Set(s.favourites);
  for (const r of rows) {
    addItem(r.product, r);
    for (const [id] of r.recipe.reagents) addItem(id);
    for (const id of r.recipe.taughtBy) {
      addItem(id);
      items[id]!.receta = true;
      const hasSpanishName = Boolean(staticData.items[id]?.es || payload.extraNames[id]?.es);
      if (!hasSpanishName) items[id]!.n = recipeItemName(nameOf(r.product));
    }
    const ingred = trends
      ? recipeIngredientsVerdict(r.recipe.reagents, (id) => unitPrice(id, ctx), (id) => trends[String(id)])
      : null;
    const usual = r.sell && !r.sell.outlier ? usualPrice(r.product, trends) : null;
    const saleRatio = usual !== null && r.sell ? r.sell.price / usual : null;
    const recipePrice = r.recipe.taughtBy.map((id) => unitPrice(id, ctx)?.price).filter((price): price is number => price !== undefined && price > 0).sort((a, b) => a - b)[0];
    const publish = publishAdvice(r, ctx, trends, settings);
    const recipeDays = recipePaybackDays(r, publish, recipePrice, settings.fee);
    recetas[r.product] = compact({
      spell: r.recipe.spell,
      platos: round2(r.dishes),
      reactivos: r.recipe.reagents.map(([id, qty]) => [id, qty] as [number, number]),
      horno: r.oven,
      sabe: r.known,
      favorita: favouriteIds.has(r.product) ? true : undefined,
      coste: r.complete ? int(r.cost + r.ovenCost) : undefined,
      precio: int(r.sell?.price),
      venderDesde: int(breakEvenPrice(r, settings.fee)),
      beneficio: r.complete ? int(r.profit) : undefined,
      vpd: r.soldPerDay ?? undefined,
      ingred: ingred ? (ingred.status as Verdict) : undefined,
      ingredPct: ingred ? pct(ingred.ratio) : undefined,
      venta: saleRatio === null ? undefined : saleRatio >= 1.1 ? 'caro' : saleRatio <= 0.9 ? 'barato' : 'normal',
      ventaPct: saleRatio === null ? undefined : pct(saleRatio),
      ensena: r.recipe.taughtBy.length ? [...r.recipe.taughtBy] : undefined,
      oroHora: r.profit === null ? undefined : int(r.profit * 3600 / (Math.max(0.001, settings.secondsPerCraft) * PLANNER_OVERHEAD)),
      publicar: publish && publish.dia !== null ? { precio: publish.precio, dia: publish.dia, ...(publish.esperar ? { esperar: true as const } : {}) } : undefined,
      recetaCoste: int(recipePrice),
      recetaDias: recipeDays === undefined ? undefined : round2(recipeDays),
      mejorHora: (() => {
        const sale = hourSales?.find((entry) => entry.id === r.product && entry.units >= 50);
        return sale ? [sale.bestStart, sale.bestEnd] as [number, number] : undefined;
      })(),
    });
  }

  const favoritas = [...new Set(s.favourites)].filter((id) => Object.hasOwn(recetas, String(id)));

  // ✨ Sugerir and «Rentables a N» with the page's defaults for the rules kept only in the browser.
  const rules = { minSoldPerDay: DEFAULT_STATE.minSoldPerDay, ctx, fee: settings.fee, trends };
  const budget = s.budgetGold === null ? null : Math.round(s.budgetGold * 10000);
  const picks = suggest(rows, SUGGEST_DISHES, budget, 1, { ...rules, minCrafts: DEFAULT_STATE.minCrafts, settings });
  const rentables: Record<string, Record<string, number>> = {};
  for (const n of WORTH_BATCHES) rentables[n] = Object.fromEntries(worthAt(rows, n, rules));
  const plan = planner(rows, {
    budget,
    hours: s.planHours ?? 2,
    rules: { ...rules, minCrafts: DEFAULT_STATE.minCrafts, settings },
  });

  return {
    version: ADDON_DATA_VERSION,
    horno: OVEN_ITEM_ID,
    generado: now,
    precios: pricesAt,
    casa: { region: payload.region, reglas: payload.ruleset ?? s.ruleset, faccion: payload.faction, id: payload.house },
    ajustes: { talento: TALENT_PERCENT, comision: settings.fee },
    items,
    recetas,
    favoritas,
    sugerencia: Object.fromEntries(picks),
    rentables,
    planificador: {
      ...(budget != null ? { oro: budget } : {}),
      horas: s.planHours ?? 2,
      recetas: Object.fromEntries(plan.crafts),
      inversion: int(plan.investment) ?? 0,
      beneficio: int(plan.profit) ?? 0,
      oroHora: int(plan.goldPerHour) ?? 0,
      recetasTotal: plan.totalCrafts,
      horasUsadas: round2(plan.hoursUsed),
    },
  };
}
