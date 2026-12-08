/**
 * Cooking reagents sold by vendors. Umbral has no vendor prices, so the buy price is
 * estimated as 4 × the vendor sell price Wowhead shows (the usual Classic ratio). The user
 * can override any ingredient's vendor price in the shopping list.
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

export function estimateVendorPrices(
  sellPrices: Record<string, { sell?: number } | undefined>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of VENDOR_REAGENTS) {
    const sell = sellPrices[id]?.sell ?? 0;
    if (sell > 0) out[id] = sell * VENDOR_BUY_RATIO;
  }
  return out;
}
