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
  talent: number;
  sharePercent: number;
  maxPerDish: number | null;
  budgetGold: number | null;
  ovenMinutes: number;
  secondsPerCraft: number;
  /** Auctionator realm key chosen when several match. */
  scanRealm: string | null;
  vendorOverrides: Record<string, number>;
}

export interface SyncedState {
  version: 1;
  updatedAt: number;
  /** Last upload from the PC client. */
  lastUpload: { at: number; host: string } | null;
  recipes: Record<string, CharacterRecipes>;
  scan: SyncedScan | null;
  libro: SyncedLibro | null;
  settings: OwnerSettings | null;
  settingsAt: number;
}

export function emptyState(): SyncedState {
  return { version: 1, updatedAt: 0, lastUpload: null, recipes: {}, scan: null, libro: null, settings: null, settingsAt: 0 };
}

export class StoreConflict extends Error {}

export interface StateStore {
  read(): Promise<{ state: SyncedState; etag: string | null }>;
  /** Writes when the stored ETag is still `etag` (null = must not exist); else StoreConflict. */
  write(state: SyncedState, etag: string | null): Promise<string>;
}

/** Read-modify-write with retries on concurrent writes. */
export async function updateState<T>(
  store: StateStore,
  change: (state: SyncedState) => T,
  attempts = 4
): Promise<{ state: SyncedState; result: T }> {
  for (let i = 0; ; i++) {
    const { state, etag } = await store.read();
    const result = change(state);
    try {
      await store.write(state, etag);
      return { state, result };
    } catch (err) {
      if (!(err instanceof StoreConflict) || i + 1 >= attempts) throw err;
    }
  }
}

export function memoryStore(initial: SyncedState | null = null): StateStore & { writes: number } {
  let doc: string | null = initial ? JSON.stringify(initial) : null;
  let version = initial ? 1 : 0;
  const store = {
    writes: 0,
    async read() {
      return { state: doc ? (JSON.parse(doc) as SyncedState) : emptyState(), etag: doc ? `v${version}` : null };
    },
    async write(state: SyncedState, etag: string | null) {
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

const PATHNAME = 'sync/state.json';

/** Blob reads may return a weak ETag (`W/"…"`, compressed transfer); writes need the strong one. */
export function strongEtag(etag: string): string {
  return etag.replace(/^W\//, '');
}

export function blobStore(pathname = PATHNAME): StateStore {
  return {
    async read() {
      const { get } = await import('@vercel/blob');
      const res = await get(pathname, { access: 'private', useCache: false });
      if (!res || res.statusCode !== 200) return { state: emptyState(), etag: null };
      const text = await new Response(res.stream).text();
      const parsed = JSON.parse(text) as SyncedState;
      return { state: { ...emptyState(), ...parsed }, etag: strongEtag(res.blob.etag) };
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

let defaultStore: StateStore | null = null;

export function stateStore(): StateStore {
  defaultStore ??= blobStore(process.env.COCINA_SYNC_BLOB_PATH || PATHNAME);
  return defaultStore;
}
