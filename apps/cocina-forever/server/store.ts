/**
 * Durable storage of the synced player data: one private JSON document in Vercel Blob
 * (`sync/state.json`). Writes use the blob ETag (optimistic concurrency) and are retried.
 */
import type { Libro } from '../src/core/libro.js';
import type { ScanRealm } from '../src/core/scan.js';
import type { Faction } from '../src/core/types.js';

export interface KnownEntry {
  product: number;
  min: number;
  max: number;
}

export interface CharacterRecipes {
  account: string;
  realm: string;
  /** File modification time (unix seconds). */
  mtime: number;
  syncedAt: number;
  known: KnownEntry[];
}

export interface SyncedScan {
  fileTime: number;
  syncedAt: number;
  realms: ScanRealm[];
  unreadable: string[];
}

export interface SyncedLibro {
  mtime: number;
  syncedAt: number;
  libro: Libro;
}

/** The owner's planner settings, shared by the page and «qué cocinar». */
export interface OwnerSettings {
  region: 'eu' | 'us';
  ruleset: string;
  faction: Faction;
  character: string;
  sharePercent: number;
  maxPerDish: number | null;
  budgetGold: number | null;
  planHours?: number;
  ovenMinutes: number;
  secondsPerCraft: number;
  /** Legacy scan realm preference retained for existing settings documents. */
  scanRealm: string | null;
  vendorOverrides: Record<string, number>;
  /** Recipe product ids marked as favourites in the planner. */
  favourites: number[];
}

export interface SyncedState {
  version: 1;
  updatedAt: number;
  /** Last upload from the PC client. */
  lastUpload: { at: number; host: string } | null;
  recipes: Record<string, CharacterRecipes>;
  /** Legacy Auctionator scan; new sync uploads never populate it. */
  scan?: SyncedScan | null;
  libro: SyncedLibro | null;
  settings: OwnerSettings | null;
  settingsAt: number;
}

export function emptyState(): SyncedState {
  return { version: 1, updatedAt: 0, lastUpload: null, recipes: {}, scan: null, libro: null, settings: null, settingsAt: 0 };
}

export class StoreConflict extends Error {}

/** One JSON document with compare-and-swap writes (ETag). */
export interface DocStore<T> {
  read(): Promise<{ state: T; etag: string | null }>;
  /** Writes when the stored ETag is still `etag` (null = must not exist); else StoreConflict. */
  write(state: T, etag: string | null): Promise<string>;
}

export type StateStore = DocStore<SyncedState>;

/** Read-modify-write with retries on concurrent writes (atomic per document). */
export async function updateDoc<T, R>(
  store: DocStore<T>,
  change: (state: T) => R,
  attempts = 4,
  backoffMs = 0
): Promise<{ state: T; result: R }> {
  for (let i = 0; ; i++) {
    const { state, etag } = await store.read();
    const result = change(state);
    try {
      await store.write(state, etag);
      return { state, result };
    } catch (err) {
      if (!(err instanceof StoreConflict) || i + 1 >= attempts) throw err;
      if (backoffMs) await new Promise((r) => setTimeout(r, backoffMs * (1 + Math.random()) * (i + 1)));
    }
  }
}

export function updateState<R>(store: StateStore, change: (state: SyncedState) => R, attempts = 4) {
  return updateDoc(store, change, attempts);
}

export function memoryDoc<T>(empty: () => T, initial: T | null = null): DocStore<T> & { writes: number } {
  let doc: string | null = initial ? JSON.stringify(initial) : null;
  let version = initial ? 1 : 0;
  const store = {
    writes: 0,
    async read() {
      return { state: doc ? (JSON.parse(doc) as T) : empty(), etag: doc ? `v${version}` : null };
    },
    async write(state: T, etag: string | null) {
      const current = doc ? `v${version}` : null;
      if (current !== etag) throw new StoreConflict('etag mismatch');
      doc = JSON.stringify(state);
      version++;
      store.writes++;
      return `v${version}`;
    },
  };
  return store;
}

export function memoryStore(initial: SyncedState | null = null) {
  return memoryDoc(emptyState, initial);
}

const PATHNAME = 'sync/state.json';

/** Blob reads may return a weak ETag (`W/"…"`, compressed transfer); writes need the strong one. */
export function strongEtag(etag: string): string {
  return etag.replace(/^W\//, '');
}

/** A private JSON document in Vercel Blob; `ifMatch` makes every write a compare-and-swap. */
export function blobDoc<T extends object>(pathname: string, empty: () => T): DocStore<T> {
  return {
    async read() {
      const { get } = await import('@vercel/blob');
      const res = await get(pathname, { access: 'private', useCache: false });
      if (!res || res.statusCode !== 200) return { state: empty(), etag: null };
      const parsed = JSON.parse(await new Response(res.stream).text()) as T;
      return { state: { ...empty(), ...parsed }, etag: strongEtag(res.blob.etag) };
    },
    async write(state, etag) {
      const { put, BlobPreconditionFailedError, BlobError } = await import('@vercel/blob');
      try {
        const res = await put(pathname, JSON.stringify(state), {
          access: 'private',
          contentType: 'application/json',
          addRandomSuffix: false,
          cacheControlMaxAge: 60,
          ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
        });
        return res.etag;
      } catch (err) {
        if (err instanceof BlobPreconditionFailedError) throw new StoreConflict('etag mismatch');
        if (!etag && err instanceof BlobError && /already exists/i.test(err.message)) throw new StoreConflict('exists');
        throw err;
      }
    },
  };
}

export function blobStore(pathname = PATHNAME): StateStore {
  return blobDoc(pathname, emptyState);
}

let defaultStore: StateStore | null = null;

export function stateStore(): StateStore {
  defaultStore ??= blobStore(process.env.COCINA_SYNC_BLOB_PATH || PATHNAME);
  return defaultStore;
}
