import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodeCraftProfitEntry,
  parseBagBrother,
  parseBagItem,
  parseCraftProfit,
  SavedVarsError,
} from '../src/core/savedvars.js';
import { DEFAULT_KNOWN_PRODUCTS } from '../src/ui/store.js';
import { STATIC_DATA } from '../src/data/static-data.js';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

describe('CraftProfit.lua', () => {
  it('decodes base-36 entries: spell, product, min, max and reagents', () => {
    expect(decodeCraftProfitEntry('rv:aqw:1:2:2.9eg|1.2v5')).toEqual({
      spell: parseInt('rv', 36),
      product: 13928,
      min: 1,
      max: 2,
      reagents: [
        [12184, 2],
        [3713, 1],
      ],
    });
  });

  it('joins the recipeCache strings with ";" and finds the known cooking recipes', () => {
    const recipes = parseCraftProfit(fixture('CraftProfit.lua'));
    const cooking = new Set(Object.keys(STATIC_DATA.sources).map(Number));
    const known = recipes.filter((r) => cooking.has(r.product)).map((r) => r.product);
    expect(recipes).toHaveLength(32);
    expect(known).toHaveLength(31);
    expect(known).toContain(13928);
    expect(known).toContain(274971);
    expect(new Set(known)).toEqual(new Set(DEFAULT_KNOWN_PRODUCTS));
  });

  it('explains files that are not CraftProfit', () => {
    expect(() => parseCraftProfit('Other = {}')).toThrow(SavedVarsError);
    expect(() => parseCraftProfit('CraftProfitCharDB = { ["recipeCache"] = {} }')).toThrow(/reload/);
  });
});

describe('BagBrother.lua', () => {
  it('parses "id;count" and item links (count 1)', () => {
    expect(parseBagItem('12184;20')).toEqual([12184, 20]);
    expect(parseBagItem('2589:0:0:0')).toEqual([2589, 1]);
    expect(parseBagItem(16)).toBeNull();
  });

  it('sums bags and bank per owner, skips equip and marks guilds', () => {
    const owners = parseBagBrother(fixture('BagBrother.lua'));
    const cook = owners.find((o) => o.owner === 'Cocinero');
    const guild = owners.find((o) => o.isGuild);
    expect(cook?.isGuild).toBe(false);
    expect(cook?.realm).toBe('Dun Modr');
    expect(cook?.items).toEqual({ 12184: 27, 3713: 5, 2589: 1, 279982: 1 });
    expect(guild?.owner).toBe('Hermandad de prueba');
    expect(guild?.items).toEqual({ 12184: 200 });
  });
});
