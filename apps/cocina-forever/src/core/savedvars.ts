/** Parsers for the addon SavedVariables files the user drops in the browser. */
import { parseLua, tableEntries, tableValues, type LuaValue } from './lua.js';

export interface KnownRecipe {
  spell: number;
  /** Item id the recipe creates. */
  product: number;
  min: number;
  max: number;
  reagents: [number, number][];
}

export class SavedVarsError extends Error {}

/** Decodes one CraftProfit entry: `spell:item:min:max:qty.id|qty.id`, every number in base 36. */
export function decodeCraftProfitEntry(entry: string): KnownRecipe | null {
  const [spell, item, min, max, reagents = ''] = entry.trim().split(':');
  if (!spell || !item) return null;
  const product = parseInt(item, 36);
  const spellId = parseInt(spell, 36);
  if (!Number.isFinite(product) || !Number.isFinite(spellId) || product <= 0) return null;
  const minQty = min ? parseInt(min, 36) : 1;
  const maxQty = max ? parseInt(max, 36) : minQty;
  const parsedReagents: [number, number][] = [];
  for (const part of reagents.split('|')) {
    const [qty, id] = part.split('.');
    if (!qty || !id) continue;
    const reagentId = parseInt(id, 36);
    const count = parseInt(qty, 36);
    if (Number.isFinite(reagentId) && Number.isFinite(count)) parsedReagents.push([reagentId, count]);
  }
  return {
    spell: spellId,
    product,
    min: Number.isFinite(minQty) && minQty > 0 ? minQty : 1,
    max: Number.isFinite(maxQty) && maxQty > 0 ? maxQty : Math.max(1, minQty || 1),
    reagents: parsedReagents,
  };
}

/** Reads CraftProfit.lua (CraftProfitCharDB.recipeCache) and returns every cached recipe. */
export function parseCraftProfit(text: string): KnownRecipe[] {
  const globals = parseLua(text);
  const db = globals.CraftProfitCharDB;
  if (!db || typeof db !== 'object') {
    throw new SavedVarsError('El archivo no contiene CraftProfitCharDB. ¿Es CraftProfit.lua?');
  }
  const cache = (db as Record<string, LuaValue>).recipeCache;
  const chunks = tableValues(cache).filter((v): v is string => typeof v === 'string');
  if (chunks.length === 0) {
    throw new SavedVarsError(
      'CraftProfit no tiene recetas guardadas. Abre la ventana de cocina en el juego y haz /reload.'
    );
  }
  const seen = new Map<number, KnownRecipe>();
  for (const entry of chunks.join(';').split(';')) {
    if (!entry.trim()) continue;
    const decoded = decodeCraftProfitEntry(entry);
    if (decoded && !seen.has(decoded.product)) seen.set(decoded.product, decoded);
  }
  return [...seen.values()];
}

export interface BagOwner {
  realm: string;
  owner: string;
  isGuild: boolean;
  /** Item id -> count (bags, bank and any other container except equipped gear). */
  items: Record<number, number>;
}

/** Parses one BagBrother item string: `id;count` or an item link `id:...` (count 1). */
export function parseBagItem(value: LuaValue): [number, number] | null {
  if (typeof value !== 'string') return null;
  const [link = '', countText] = value.split(';');
  const id = parseInt(link.split(':')[0] ?? '', 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  const count = countText ? parseInt(countText, 10) : 1;
  return [id, Number.isFinite(count) && count > 0 ? count : 1];
}

function collectItems(value: LuaValue, into: Record<number, number>): void {
  for (const [key, v] of tableEntries(value)) {
    if (key === 'size' || key === 'link' || key === 'owned') continue;
    if (v && typeof v === 'object') {
      collectItems(v, into);
      continue;
    }
    const parsed = parseBagItem(v);
    if (parsed) into[parsed[0]] = (into[parsed[0]] ?? 0) + parsed[1];
  }
}

/** Reads Bagnon's BagBrother.lua: BrotherBags[realm][owner]; owners ending in `*` are guilds. */
export function parseBagBrother(text: string): BagOwner[] {
  const globals = parseLua(text);
  const root = globals.BrotherBags;
  if (!root || typeof root !== 'object') {
    throw new SavedVarsError('El archivo no contiene BrotherBags. ¿Es BagBrother.lua?');
  }
  const owners: BagOwner[] = [];
  for (const [realm, realmTable] of tableEntries(root)) {
    if (!realmTable || typeof realmTable !== 'object') continue;
    for (const [owner, ownerTable] of tableEntries(realmTable)) {
      if (!ownerTable || typeof ownerTable !== 'object') continue;
      const items: Record<number, number> = {};
      for (const [section, content] of tableEntries(ownerTable)) {
        if (section === 'equip') continue;
        if (content && typeof content === 'object') collectItems(content, items);
      }
      owners.push({ realm, owner: owner.replace(/\*$/, ''), isGuild: owner.endsWith('*'), items });
    }
  }
  return owners;
}
