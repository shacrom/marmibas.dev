import { describe, expect, it } from 'vitest';
import {
  allCharacters,
  discoverWtf,
  pickAccount,
  pickCharacter,
  WtfError,
  type DirEntry,
  type FileEntry,
} from '../src/core/wtf.js';

/** Fake tree: nested objects are folders, strings are file contents. */
type Tree = { [name: string]: Tree | string };

function file(name: string, content: string): FileEntry {
  return {
    kind: 'file',
    name,
    getFile: async () => ({ lastModified: 1_700_000_000_000, text: async () => content }),
  };
}

function dir(name: string, tree: Tree): DirEntry {
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const [child, value] of Object.entries(tree)) {
        yield typeof value === 'string' ? file(child, value) : dir(child, value);
      }
    },
  };
}

const ACCOUNT_1: Tree = {
  SavedVariables: {
    'BagBrother.lua': 'BrotherBags = {}',
    'Auctionator.lua': 'AUCTIONATOR_SAVEDVARS = {}',
    'LibroDeSubasta.lua': 'LibroDeSubastaDB = {}',
  },
  Blackrock: {
    Thrall: { SavedVariables: { 'CraftProfit.lua': 'CraftProfitCharDB = {}' } },
    Jaina: { SavedVariables: { 'Other.lua': 'x' } },
  },
};

const ACCOUNT_2: Tree = {
  SavedVariables: { 'BagBrother.lua': 'BrotherBags = {}' },
  Stormrage: { Anduin: { SavedVariables: { 'CraftProfit.lua': 'CraftProfitCharDB = {}' } } },
};

const WTF: Tree = { 'Config.wtf': '', Account: { ACCOUNT1: ACCOUNT_1, ACCOUNT2: ACCOUNT_2 } };

describe('discoverWtf', () => {
  it('finds every character CraftProfit.lua and account files from the WTF folder', async () => {
    const layout = await discoverWtf(dir('WTF', WTF));
    expect(layout.root).toBe('wtf');
    expect(layout.accounts.map((a) => a.account)).toEqual(['ACCOUNT1', 'ACCOUNT2']);
    expect(allCharacters(layout).map((c) => `${c.account}/${c.realm}/${c.character}`)).toEqual([
      'ACCOUNT1/Blackrock/Thrall',
      'ACCOUNT2/Stormrage/Anduin',
    ]);
    expect(layout.accounts[0]?.bagBrother?.name).toBe('BagBrother.lua');
    expect(layout.accounts[0]?.auctionator?.name).toBe('Auctionator.lua');
    expect(layout.accounts[0]?.libro?.name).toBe('LibroDeSubasta.lua');
    expect(layout.accounts[1]?.auctionator).toBeUndefined();
    expect(layout.accounts[1]?.libro).toBeUndefined();
  });

  it('accepts the WoW install folder that contains WTF', async () => {
    const layout = await discoverWtf(dir('_classic_era_', { Interface: {}, WTF }));
    expect(layout.root).toBe('install');
    expect(allCharacters(layout)).toHaveLength(2);
  });

  it('accepts the WTF/Account folder', async () => {
    const layout = await discoverWtf(dir('Account', { ACCOUNT1: ACCOUNT_1, ACCOUNT2: ACCOUNT_2 }));
    expect(layout.root).toBe('accounts');
    expect(layout.accounts).toHaveLength(2);
  });

  it('accepts one account folder', async () => {
    const layout = await discoverWtf(dir('ACCOUNT1', ACCOUNT_1));
    expect(layout.root).toBe('account');
    expect(layout.accounts).toHaveLength(1);
    expect(allCharacters(layout).map((c) => c.character)).toEqual(['Thrall']);
    expect(layout.accounts[0]?.bagBrother).toBeDefined();
  });

  it('accepts an account SavedVariables folder', async () => {
    const layout = await discoverWtf(dir('SavedVariables', ACCOUNT_1.SavedVariables as Tree));
    expect(layout.root).toBe('savedvariables');
    expect(layout.accounts[0]?.bagBrother?.name).toBe('BagBrother.lua');
    expect(layout.accounts[0]?.auctionator?.name).toBe('Auctionator.lua');
    expect(layout.accounts[0]?.libro?.name).toBe('LibroDeSubasta.lua');
    expect(layout.looseCraftProfit).toBeUndefined();
  });

  it('accepts a SavedVariables folder holding only LibroDeSubasta.lua', async () => {
    const layout = await discoverWtf(dir('Saved', { 'librodesubasta.lua': 'LibroDeSubastaDB = {}' }));
    expect(layout.root).toBe('savedvariables');
    expect(pickAccount(layout, null)?.libro).toBeDefined();
  });

  it('accepts a character SavedVariables folder', async () => {
    const layout = await discoverWtf(dir('SavedVariables', { 'CraftProfit.lua': 'CraftProfitCharDB = {}' }));
    expect(layout.root).toBe('savedvariables');
    expect(layout.accounts).toEqual([]);
    expect(layout.looseCraftProfit?.name).toBe('CraftProfit.lua');
  });

  it('matches folder and file names case-insensitively', async () => {
    const layout = await discoverWtf(
      dir('wtf', {
        account: {
          acc: {
            savedvariables: { 'bagbrother.lua': '' },
            Realm: { Hero: { savedVariables: { 'craftprofit.lua': '' } } },
          },
        },
      })
    );
    expect(allCharacters(layout).map((c) => c.character)).toEqual(['Hero']);
    expect(layout.accounts[0]?.bagBrother).toBeDefined();
  });

  it('rejects an unrelated folder with a Spanish message', async () => {
    await expect(discoverWtf(dir('Documents', { 'notes.txt': '', Photos: {} }))).rejects.toThrow(WtfError);
    await expect(discoverWtf(dir('Documents', {}))).rejects.toThrow(/WTF/);
  });
});

describe('pickCharacter / pickAccount', () => {
  it('picks the remembered character (case-insensitive) and its account', async () => {
    const layout = await discoverWtf(dir('WTF', WTF));
    const char = pickCharacter(layout, 'anduin');
    expect(char?.character).toBe('Anduin');
    expect(pickAccount(layout, char)?.account).toBe('ACCOUNT2');
  });

  it('returns null with several characters and no match, so the owner picks', async () => {
    const layout = await discoverWtf(dir('WTF', WTF));
    expect(pickCharacter(layout, 'Mi personaje')).toBeNull();
    expect(pickAccount(layout, null)).toBeNull();
  });

  it('uses the only character when there is just one', async () => {
    const layout = await discoverWtf(dir('ACCOUNT1', ACCOUNT_1));
    const char = pickCharacter(layout, 'Mi personaje');
    expect(char?.character).toBe('Thrall');
    expect(pickAccount(layout, char)?.bagBrother).toBeDefined();
  });

  it('uses the only account with files when no character is chosen', async () => {
    const layout = await discoverWtf(dir('SavedVariables', ACCOUNT_1.SavedVariables as Tree));
    expect(pickAccount(layout, pickCharacter(layout, 'x'))?.bagBrother).toBeDefined();
  });
});
