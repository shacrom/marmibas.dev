import type { LibroMercaderPrices } from './libro.js';

/**
 * Cooking reagents sold by vendors. Known prices take precedence; remaining buy prices are
 * estimated as 4 × the vendor sell price Wowhead shows (the usual Classic ratio).
 */
export const VENDOR_REAGENTS = [
  159, // Refreshing Spring Water
  1179, // Ice Cold Milk
  1205, // Melon Juice
  1645, // Moonberry Juice
  1708, // Sweet Nectar
  2596, // Skin of Dwarven Stout
  2678, // Mild Spices
  2692, // Hot Spices
  2894, // Rhapsody Malt
  3713, // Soothing Spices
  4470, // Simple Wood
  4536, // Shiny Red Apple
  8766, // Morning Glory Dew
  17194, // Holiday Spices
  17196, // Holiday Spirits
];

export const VENDOR_BUY_RATIO = 4;

/** Read in game on 10/12/2026 (Emrul Riknussun, including the owner's reputation discount). */
export const KNOWN_VENDOR_PRICES: Record<number, number> = {
  159: 4.6, // Refreshing Spring Water
  2678: 1.8, // Mild Spices
  2692: 36, // Hot Spices
  3713: 144, // Soothing Spices
  4470: 35, // Simple Wood
};

export type VendorPriceSource =
  | { kind: 'read'; npc?: string; t: number; pj: string }
  | { kind: 'known' }
  | { kind: 'estimated' };

export interface ResolvedVendorPrices {
  prices: Record<string, number>;
  sources: Record<string, VendorPriceSource>;
}

/** Resolve prices in order: newest add-on reading, known real price, then the 4× estimate. */
export function resolveVendorPrices(
  sellPrices: Record<string, { sell?: number } | undefined>,
  mercader: LibroMercaderPrices = {},
  includeKnownPrices = true
): ResolvedVendorPrices {
  const prices: Record<string, number> = {};
  const sources: Record<string, VendorPriceSource> = {};
  for (const id of VENDOR_REAGENTS) {
    const known = KNOWN_VENDOR_PRICES[id];
    if (known !== undefined && includeKnownPrices) {
      prices[String(id)] = known;
      sources[String(id)] = { kind: 'known' };
    }
    const sell = sellPrices[String(id)]?.sell ?? 0;
    if (prices[String(id)] === undefined && sell > 0) {
      prices[String(id)] = sell * VENDOR_BUY_RATIO;
      sources[String(id)] = { kind: 'estimated' };
    }
  }
  for (const [id, reading] of Object.entries(mercader)) {
    if (!(reading.p > 0 && reading.q > 0 && reading.t >= 0)) continue;
    prices[id] = reading.p / reading.q;
    sources[id] = { kind: 'read', npc: reading.npc, t: reading.t, pj: reading.pj };
  }
  return { prices, sources };
}

export function estimateVendorPrices(
  sellPrices: Record<string, { sell?: number } | undefined>,
  includeKnownPrices = true
): Record<string, number> {
  return resolveVendorPrices(sellPrices, {}, includeKnownPrices).prices;
}

