/** Shared types for the browser app and the serverless API. Prices are copper per unit. */
import type { OwnSales } from './sales.js';
import type { MarketDepth } from './depth.js';

export interface Recipe {
  /** Blizzard recipe id (profession API) or null. */
  recipe: number | null;
  spell: number;
  /** English recipe name as given by Umbral. */
  name: string;
  /** Item id the recipe creates. */
  product: number;
  qty: number;
  reagents: [number, number][];
  /** Recipe items that teach it; empty = taught by the trainer. */
  taughtBy: number[];
  skill: number | null;
}

/** Price row of one item in one auction house. Auction data is ours. */
export interface ItemPrice {
  /** English item name, when known. */
  name: string;
  icon: string;
  minp: number;
  qty: number;
}

export interface HouseSet {
  set: string;
  ruleset: string | null;
  label: string;
  empty: boolean;
  houses: { alliance: number; horde: number; neutral: number };
  updated: number;
}

export type Faction = 'alliance' | 'horde' | 'neutral';

/** Payload of GET /api/data. */
export interface DataPayload {
  source: {
    name: string;
    home: string;
    credit: string;
    itemUrl: string;
  };
  region: string;
  sets: HouseSet[];
  set: string;
  label: string;
  ruleset: string | null;
  faction: Faction;
  house: number;
  /** Blizzard snapshot time used for current prices (unix seconds; 0 without a snapshot). */
  updated: number;
  /** When Umbral read its item data (unix seconds). */
  scanned: number;
  /** When our server fetched Umbral item data (unix seconds). */
  fetchedAt: number;
  recipes: Recipe[];
  prices: Record<string, ItemPrice>;
  /** Spanish names for ids missing from the static snapshot. */
  extraNames: Record<string, ItemName>;
  /** Our own sold-per-day estimate from Blizzard's hourly snapshots, when available. */
  ownSales?: OwnSales;
  /** Provisional market sold/day read from Forever Economy item pages. */
  foreverEconomy?: { source: 'forever-economy'; items: Record<string, { perDay: number; at: number }> };
  /** Units listed per price (Blizzard's last snapshot), when available. */
  depth?: MarketDepth;
  /** Usual price of each ingredient over the last days, when the history has it. */
  trends?: PriceTrends;
}

/**
 * Ingredient price summary over the last days, in copper:
 * [median, 25th percentile, 75th percentile, lowest, highest, samples, first sample (unix s)].
 */
export type TrendPoint = [med: number, p25: number, p75: number, low: number, high: number, n: number, since: number];

export interface PriceTrends {
  /** When it was computed (unix seconds). */
  at: number;
  /** Days summarised. */
  days: number;
  items: Record<string, TrendPoint>;
}

export interface ItemName {
  es: string;
  icon: string;
  /** Vendor sell price in copper (what a vendor pays you). */
  sell?: number;
}

export interface RecipeSource {
  vendors: { npc: string; zone: string; side: string }[];
  drops: { npc: string; zone: string; chance: number | null }[];
  quests: string[];
  places: string[];
}

export interface StaticData {
  items: Record<string, ItemName>;
  /** By product item id. null = taught by the trainer. */
  sources: Record<string, RecipeSource | null>;
  /** Product ids of the recipes that need an Iron Oven. */
  ovenRecipes: number[];
}
