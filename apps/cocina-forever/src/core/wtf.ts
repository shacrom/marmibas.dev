/**
 * Finds the addon SavedVariables files inside a WoW folder picked with the File System
 * Access API. Works on a minimal handle shape so tests can pass a fake directory tree.
 *
 * Layout: WTF/Account/<account>/SavedVariables/{BagBrother,Auctionator,LibroDeSubasta}.lua
 *         WTF/Account/<account>/<realm>/<character>/SavedVariables/CraftProfit.lua
 */

export interface FileEntry {
  kind: 'file';
  name: string;
  getFile(): Promise<{ lastModified: number; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer> }>;
}

export interface DirEntry {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FileEntry | DirEntry>;
}

export interface CharacterFiles {
  account: string;
  realm: string;
  character: string;
  craftProfit: FileEntry;
}

export interface AccountFiles {
  /** Account folder name; empty when a SavedVariables folder was picked directly. */
  account: string;
  bagBrother?: FileEntry;
  auctionator?: FileEntry;
  libro?: FileEntry;
  characters: CharacterFiles[];
}

export interface WtfLayout {
  /** What the picked folder turned out to be. */
  root: 'install' | 'wtf' | 'accounts' | 'account' | 'savedvariables';
  accounts: AccountFiles[];
  /** CraftProfit.lua found in a picked character SavedVariables folder (character unknown). */
  looseCraftProfit?: FileEntry;
}

export class WtfError extends Error {}

const SAVED_VARIABLES = 'savedvariables';

async function children(dir: DirEntry): Promise<(FileEntry | DirEntry)[]> {
  const out: (FileEntry | DirEntry)[] = [];
  for await (const entry of dir.values()) out.push(entry);
  return out;
}

function findDir(entries: (FileEntry | DirEntry)[], name: string): DirEntry | undefined {
  return entries.find((e): e is DirEntry => e.kind === 'directory' && e.name.toLowerCase() === name);
}

function findFile(entries: (FileEntry | DirEntry)[], name: string): FileEntry | undefined {
  const lower = name.toLowerCase();
  return entries.find((e): e is FileEntry => e.kind === 'file' && e.name.toLowerCase() === lower);
}

function dirs(entries: (FileEntry | DirEntry)[]): DirEntry[] {
  return entries.filter((e): e is DirEntry => e.kind === 'directory');
}

/** Reads one account folder: its SavedVariables and every realm/character CraftProfit.lua. */
async function scanAccount(account: DirEntry, entries: (FileEntry | DirEntry)[]): Promise<AccountFiles> {
  const result: AccountFiles = { account: account.name, characters: [] };
  const saved = findDir(entries, SAVED_VARIABLES);
  if (saved) {
    const files = await children(saved);
    result.bagBrother = findFile(files, 'BagBrother.lua');
    result.auctionator = findFile(files, 'Auctionator.lua');
    result.libro = findFile(files, 'LibroDeSubasta.lua');
  }
  for (const realm of dirs(entries)) {
    if (realm.name.toLowerCase() === SAVED_VARIABLES) continue;
    for (const character of dirs(await children(realm))) {
      const charSaved = findDir(await children(character), SAVED_VARIABLES);
      if (!charSaved) continue;
      const craftProfit = findFile(await children(charSaved), 'CraftProfit.lua');
      if (craftProfit) {
        result.characters.push({ account: account.name, realm: realm.name, character: character.name, craftProfit });
      }
    }
  }
  result.characters.sort((a, b) => a.character.localeCompare(b.character) || a.realm.localeCompare(b.realm));
  return result;
}

/** Scans a folder holding account folders (WTF/Account). */
async function scanAccounts(dir: DirEntry): Promise<AccountFiles[]> {
  const accounts: AccountFiles[] = [];
  for (const account of dirs(await children(dir))) {
    const entries = await children(account);
    if (!findDir(entries, SAVED_VARIABLES) && dirs(entries).length === 0) continue;
    accounts.push(await scanAccount(account, entries));
  }
  return accounts.sort((a, b) => a.account.localeCompare(b.account));
}

/**
 * Accepts the WoW install folder, WTF, WTF/Account, an account folder or a SavedVariables
 * folder (account or character level) and returns the files found.
 */
export async function discoverWtf(root: DirEntry): Promise<WtfLayout> {
  const entries = await children(root);

  const wtf = findDir(entries, 'wtf');
  if (wtf) {
    const accountDir = findDir(await children(wtf), 'account');
    if (accountDir) return { root: 'install', accounts: await scanAccounts(accountDir) };
  }

  const accountDir = findDir(entries, 'account');
  if (accountDir) return { root: 'wtf', accounts: await scanAccounts(accountDir) };

  if (root.name.toLowerCase() === 'account') return { root: 'accounts', accounts: await scanAccounts(root) };

  const bagBrother = findFile(entries, 'BagBrother.lua');
  const auctionator = findFile(entries, 'Auctionator.lua');
  const libro = findFile(entries, 'LibroDeSubasta.lua');
  const craftProfit = findFile(entries, 'CraftProfit.lua');
  if (root.name.toLowerCase() === SAVED_VARIABLES || bagBrother || auctionator || libro || craftProfit) {
    return {
      root: 'savedvariables',
      accounts: bagBrother || auctionator || libro ? [{ account: '', bagBrother, auctionator, libro, characters: [] }] : [],
      looseCraftProfit: craftProfit,
    };
  }

  if (findDir(entries, SAVED_VARIABLES)) return { root: 'account', accounts: [await scanAccount(root, entries)] };

  throw new WtfError(
    'No encuentro la carpeta WTF/Account en esa carpeta. Elige la carpeta WTF de tu instalación de WoW.'
  );
}

/** Every character with a CraftProfit.lua, across accounts. */
export function allCharacters(layout: WtfLayout): CharacterFiles[] {
  return layout.accounts.flatMap((a) => a.characters);
}

/**
 * The character to read: the one named `current` (case-insensitive), or the only one found.
 * Null when there are several and none matches, so the owner has to pick.
 */
export function pickCharacter(layout: WtfLayout, current: string): CharacterFiles | null {
  const chars = allCharacters(layout);
  const wanted = current.trim().toLowerCase();
  const match = chars.find((c) => c.character.toLowerCase() === wanted);
  if (match) return match;
  return chars.length === 1 ? (chars[0] ?? null) : null;
}

/** The account whose BagBrother.lua/Auctionator.lua/LibroDeSubasta.lua go with the chosen character. */
export function pickAccount(layout: WtfLayout, character: CharacterFiles | null): AccountFiles | null {
  if (character) return layout.accounts.find((a) => a.account === character.account) ?? null;
  const withFiles = layout.accounts.filter((a) => a.bagBrother || a.auctionator || a.libro);
  return withFiles.length === 1 ? (withFiles[0] ?? null) : null;
}
