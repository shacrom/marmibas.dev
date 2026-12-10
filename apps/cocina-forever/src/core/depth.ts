/**
 * Market depth: how many units are listed at each price, from Blizzard's hourly auction snapshot.
 *
 * The cheapest price alone hides two things: buying 140 of an ingredient walks up the listings
 * (the average paid is higher than the minimum), and a dish with a wall of cheap listings sells
 * slowly. A ladder per item keeps both: `[unit price, units]` steps in ascending price.
 */
import type { Listing } from './sales.js';

/** One price step: [unit price in copper, units listed at that price]. */
export type Step = [number, number];
export type Ladder = Step[];

export interface MarketDepth {
  /** Blizzard snapshot time the ladders come from (unix seconds). */
  at: number;
  items: Record<string, Ladder>;
  /** Items whose stored ladder omitted listings due to storage limits. */
  truncated?: Record<string, true>;
}

/** Default limits for dishes, recipe items and the oven. */
export const DEPTH_MAX_UNITS = 5000;
export const DEPTH_MAX_STEPS = 40;
/** Reagent ladders need to cover the largest ingredient quantities in a 1,200-craft batch. */
export const REAGENT_DEPTH_MAX_UNITS = 15000;
export const REAGENT_DEPTH_MAX_STEPS = 300;
/** «Muro»: units listed up to this much above the cheapest price compete directly with you. */
export const WALL_MARGIN = 0.05;

/** Ladders per item from a snapshot's listings, cheapest first, cut at the unit and step limits. */
export function buildDepth(
  listings: Pick<Listing, 'item' | 'qty' | 'unit'>[],
  maxUnits = DEPTH_MAX_UNITS,
  maxSteps = DEPTH_MAX_STEPS,
  reagentIds: ReadonlySet<number> = new Set()
): Record<string, Ladder> {
  const byItem = new Map<number, Map<number, number>>();
  for (const l of listings) {
    if (!(l.unit > 0) || !(l.qty > 0)) continue;
    let steps = byItem.get(l.item);
    if (!steps) byItem.set(l.item, (steps = new Map()));
    steps.set(l.unit, (steps.get(l.unit) ?? 0) + l.qty);
  }
  const out: Record<string, Ladder> = {};
  for (const [item, steps] of byItem) {
    const unitsLimit = reagentIds.has(item) ? REAGENT_DEPTH_MAX_UNITS : maxUnits;
    const stepsLimit = reagentIds.has(item) ? REAGENT_DEPTH_MAX_STEPS : maxSteps;
    const ladder: Ladder = [];
    let units = 0;
    for (const [price, qty] of [...steps].sort((a, b) => a[0] - b[0])) {
      if (ladder.length >= stepsLimit || units >= unitsLimit) break;
      const kept = Math.min(qty, unitsLimit - units);
      ladder.push([price, kept]);
      units += kept;
    }
    out[String(item)] = ladder;
  }
  return out;
}

/** Snapshot ladders plus an explicit marker for items cut by the storage limits. */
export function buildDepthSnapshot(
  listings: Pick<Listing, 'item' | 'qty' | 'unit'>[],
  at: number,
  maxUnits = DEPTH_MAX_UNITS,
  maxSteps = DEPTH_MAX_STEPS,
  reagentIds: ReadonlySet<number> = new Set()
): MarketDepth {
  const items = buildDepth(listings, maxUnits, maxSteps, reagentIds);
  const totals = new Map<number, Map<number, number>>();
  for (const l of listings) {
    if (!(l.unit > 0) || !(l.qty > 0)) continue;
    const prices = totals.get(l.item) ?? new Map<number, number>();
    prices.set(l.unit, (prices.get(l.unit) ?? 0) + l.qty);
    totals.set(l.item, prices);
  }
  const truncated: Record<string, true> = {};
  for (const [id, prices] of totals) {
    const ladder = items[String(id)] ?? [];
    const stored = ladder.reduce((n, step) => n + step[1], 0);
    const total = [...prices.values()].reduce((n, qty) => n + qty, 0);
    if (stored < total || ladder.length < prices.size) truncated[String(id)] = true;
  }
  return { at, items, ...(Object.keys(truncated).length ? { truncated } : {}) };
}

export interface LadderCost {
  /** Copper paid for the units, cheapest first. */
  cost: number;
  /** Average copper per unit. */
  avg: number;
  /** Units the ladder could not supply (priced at its last step). */
  short: number;
}

/** Cost of buying `units` walking up the ladder; missing units are priced at the last step. */
export function ladderCost(ladder: Ladder | undefined, units: number): LadderCost | null {
  const want = Math.max(0, units);
  if (!ladder || ladder.length === 0 || want === 0) return null;
  let left = want;
  let cost = 0;
  for (const [price, qty] of ladder) {
    const take = Math.min(qty, left);
    cost += take * price;
    left -= take;
    if (left <= 0) break;
  }
  const short = Math.max(0, left);
  const last = ladder[ladder.length - 1];
  if (short > 0 && last) cost += short * last[0];
  return { cost, avg: cost / want, short };
}

/** Units listed at or below `price`. */
export function unitsUpTo(ladder: Ladder | undefined, price: number): number {
  if (!ladder) return 0;
  let n = 0;
  for (const [p, qty] of ladder) {
    if (p > price) break;
    n += qty;
  }
  return n;
}

/** «Muro» of a dish: units listed within WALL_MARGIN of the cheapest step of the ladder. */
export function wallUnits(ladder: Ladder | undefined, margin = WALL_MARGIN): number {
  const first = ladder?.[0];
  if (!first) return 0;
  return unitsUpTo(ladder, first[0] * (1 + margin));
}
