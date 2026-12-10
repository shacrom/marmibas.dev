import { craftsPerOven, MARKET_SHARE, OVEN_ITEM_ID, unitPrice, type PriceContext, type RecipeRow, type Settings } from './calc.js';
import type { Libro } from './libro.js';
import { publishAdvice, recipeDailyProfit, recipePaybackDays } from './publish.js';
import { priceVerdict, SOLID_SAMPLES } from './trends.js';
import type { Recipe, TrendPoint } from './types.js';
import { formatMoney } from './money.js';
import { recipeItemName } from './recipe-name.js';

export type AlertPart = string | { money: number };

export interface Alert {
  kind: 'barato' | 'caro' | 'receta' | 'superada';
  id: number;
  strength: number;
  icon: string;
  parts: AlertPart[];
}

export function alertText(alert: Alert): string {
  return alert.parts.map((part) => typeof part === 'string' ? part : formatMoney(part.money)).join('');
}

export interface AlertsInput {
  recipes: Recipe[];
  rows: RecipeRow[];
  known: Set<number>;
  ctx: PriceContext;
  trends?: Record<string, TrendPoint>;
  settings: Pick<Settings, 'fee' | 'ovenMinutes' | 'secondsPerCraft'>;
  minSoldPerDay: number;
  libro?: Pick<Libro, 'publicadas' | 'escaneo'> | null;
  now?: number;
  nameOf?: (id: number) => string;
}

function itemPrice(id: number, ctx: PriceContext): { price: number; where: string } | null {
  const value = unitPrice(id, ctx);
  return value ? { price: value.price, where: value.where } : null;
}

function percent(ratio: number): string {
  const n = Math.round(Math.abs(ratio - 1) * 100);
  return `${ratio < 1 ? '−' : '+'}${n} %`;
}

/** Price and recipe alerts for the current market snapshot. */
export function alerts(input: AlertsInput): Alert[] {
  const out: Alert[] = [];
  const name = (id: number) => input.nameOf?.(id) ?? `#${id}`;
  const candidates = input.rows.filter((row) => row.known && input.known.has(row.product) && row.complete && row.profit !== null && row.profit > 0 &&
    row.sell !== null && !row.sell.outlier && row.soldPerDay !== null && row.soldPerDay >= input.minSoldPerDay);
  const reagentQty = new Map<number, number>();
  for (const row of candidates) {
    for (const [id, qty] of row.recipe.reagents) reagentQty.set(id, (reagentQty.get(id) ?? 0) + qty);
    if (row.oven) {
      const perOven = craftsPerOven(input.settings.ovenMinutes, input.settings.secondsPerCraft);
      if (perOven > 0) reagentQty.set(OVEN_ITEM_ID, (reagentQty.get(OVEN_ITEM_ID) ?? 0) + 1 / perOven);
    }
  }
  for (const [id, qty] of reagentQty) {
    const price = itemPrice(id, input.ctx);
    const trend = input.trends?.[String(id)];
    const verdict = priceVerdict(price?.where === 'ah' ? price.price : null, trend);
    const saving = verdict.ref !== null && price ? Math.max(0, verdict.ref - price.price) * qty * 100 : 0;
    if (price?.where === 'ah' && trend && trend[5] >= SOLID_SAMPLES && verdict.status === 'barato' && verdict.ratio !== null && saving >= 5000) {
      out.push({ kind: 'barato', id, strength: saving, icon: '🟢', parts: [`${name(id)} `, { money: price.price }, ` (${percent(verdict.ratio)} del habitual): ahorras ~`, { money: saving }, ' cada 100 recetas'] });
    }
  }
  for (const row of input.rows) {
    const trend = input.trends?.[String(row.product)];
    const verdict = priceVerdict(row.sell?.price ?? null, trend);
    const extraPerDay = verdict.ref !== null && row.sell && row.soldPerDay !== null ? (row.sell.price - verdict.ref) * row.soldPerDay * MARKET_SHARE : 0;
    if (row.known && input.known.has(row.product) && row.soldPerDay !== null && row.soldPerDay >= input.minSoldPerDay && trend && trend[5] >= SOLID_SAMPLES && verdict.status === 'caro' && verdict.ratio !== null && extraPerDay >= 10_000) {
      out.push({ kind: 'caro', id: row.product, strength: extraPerDay, icon: '🟡', parts: [`${name(row.product)} `, { money: row.sell!.price }, ` (${percent(verdict.ratio)}): buen momento para vender`] });
    }
    if (!row.known && row.recipe.taughtBy.length && row.complete && row.profit !== null && row.profit > 0 && row.sell && !row.sell.outlier && row.soldPerDay !== null && row.soldPerDay >= input.minSoldPerDay) {
      const prices = row.recipe.taughtBy.flatMap((id) => {
        const price = itemPrice(id, input.ctx);
        return price?.where === 'ah' ? [price.price] : [];
      });
      const recipePrice = prices.length ? Math.min(...prices) : null;
      if (recipePrice !== null) {
        const publish = publishAdvice(row, input.ctx, input.trends, input.settings);
        const days = recipePaybackDays(row, publish, recipePrice, input.settings.fee);
        if (days !== undefined) {
          const dailyProfit = recipeDailyProfit(row, publish, input.settings.fee);
          const daysText = Math.max(0.1, days).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
          out.push({ kind: 'receta', id: row.product, strength: dailyProfit, icon: '📜', parts: [`${recipeItemName(name(row.product))} `, { money: recipePrice }, ' · ganarías ~', { money: dailyProfit }, '/día · se paga en ', `${daysText} días`] });
        }
      }
    }
  }
  const libro = input.libro;
  if (libro) {
    const dishIds = new Set(input.recipes.map((recipe) => recipe.product));
    const now = input.now ?? Date.now() / 1000;
    const latest = new Map<number, (typeof libro.publicadas)[number]>();
    for (const listing of libro.publicadas) {
      if (!listing.id || !listing.unidad || listing.unidad <= 0 || listing.t > now || now - listing.t > 48 * 3600) continue;
      const previous = latest.get(listing.id);
      if (!previous || listing.t > previous.t) latest.set(listing.id, listing);
    }
    for (const [id, listing] of latest) {
      const unidad = listing.unidad;
      if (!unidad || unidad <= 0) continue;
      const scan = libro.escaneo?.items[String(id)];
      const marketPrice = scan && scan.t <= now && now - scan.t < 6 * 3600
        ? scan.min > 0 ? scan.min : scan.e.filter((level) => level.precio > 0 && level.cant > 0).reduce((min, level) => Math.min(min, level.precio), Infinity)
        : itemPrice(id, input.ctx)?.price;
      if (!marketPrice || !Number.isFinite(marketPrice) || marketPrice >= unidad) continue;
      const row = input.rows.find((r) => r.product === id);
      if (dishIds.has(id) && !row) continue;
      const advice = row ? publishAdvice(row, input.ctx, input.trends, input.settings) : null;
      const floor = advice?.precio ?? 0;
      const suggestion: AlertPart[] = floor > 0 && marketPrice < floor * 0.9
        ? ['mejor esperar']
        : ['sugerido ', { money: advice?.precio ?? Math.max(1, marketPrice - 1) }];
      out.push({ kind: 'superada', id, strength: Math.max(0, unidad - marketPrice) * listing.cant, icon: '🔻', parts: [`${name(id)}, tú `, { money: unidad }, `, más barato `, { money: marketPrice }, ' · ', ...suggestion] });
    }
  }
  const order: Record<Alert['kind'], number> = { superada: 0, barato: 1, caro: 2, receta: 3 };
  return out.sort((a, b) => b.strength - a.strength || order[a.kind] - order[b.kind] || a.id - b.id);
}
