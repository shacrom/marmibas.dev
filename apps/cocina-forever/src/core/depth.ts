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
}

/** Units kept per item: enough for big batches, small enough for the page. */
export const DEPTH_MAX_UNITS = 5000;
/** Price steps kept per item. */
export const DEPTH_MAX_STEPS = 40;
/** «Muro»: units listed up to this much above the cheapest price compete directly with you. */
export const WALL_MARGIN = 0.05;

/** Ladders per item from a snapshot's listings, cheapest first, cut at the unit and step limits. */
export function buildDepth(
  listings: Pick<Listing, 'item' | 'qty' | 'unit'>[],
  maxUnits = DEPTH_MAX_UNITS,
  maxSteps = DEPTH_MAX_STEPS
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
    const ladder: Ladder = [];
    let units = 0;
    for (const [price, qty] of [...steps].sort((a, b) => a[0] - b[0])) {
      if (ladder.length >= maxSteps || units >= maxUnits) break;
      ladder.push([price, qty]);
      units += qty;
    }
    out[String(item)] = ladder;
  }
  return out;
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
