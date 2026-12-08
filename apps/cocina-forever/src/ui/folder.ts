/**
 * WoW folder access through the File System Access API (Chrome/Edge desktop).
 * The directory handle is kept in IndexedDB so it survives reloads; files are only
 * read in the browser.
 */
import type { DirEntry } from '../core/wtf.js';

type PermissionMode = { mode: 'read' };

export interface FolderHandle extends DirEntry {
  queryPermission(opts: PermissionMode): Promise<PermissionState>;
  requestPermission(opts: PermissionMode): Promise<PermissionState>;
}

type PickerWindow = Window & {
  showDirectoryPicker?: (opts: { id?: string; mode: 'read' }) => Promise<FolderHandle>;
};

export function folderAccessSupported(): boolean {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function' && window.isSecureContext;
}

/** Opens the folder picker. Must run inside a user gesture. */
export async function pickFolder(): Promise<FolderHandle> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error('Este navegador no permite abrir carpetas.');
  return picker({ id: 'wow-wtf', mode: 'read' });
}

/** True when read access is (or, inside a user gesture, becomes) granted. */
export async function ensureRead(handle: FolderHandle, ask: boolean): Promise<boolean> {
  if ((await handle.queryPermission({ mode: 'read' })) === 'granted') return true;
  if (!ask) return false;
  return (await handle.requestPermission({ mode: 'read' })) === 'granted';
}

const DB_NAME = 'cocina-forever';
const STORE = 'handles';
const KEY = 'wtf';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function loadFolder(): Promise<FolderHandle | null> {
  try {
    return (await tx<FolderHandle | undefined>('readonly', (s) => s.get(KEY))) ?? null;
  } catch {
    return null;
  }
}

export async function saveFolder(handle: FolderHandle): Promise<void> {
  try {
    await tx('readwrite', (s) => s.put(handle, KEY));
  } catch {
    // IndexedDB blocked: the folder has to be picked again after a reload.
  }
}

export async function forgetFolder(): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(KEY));
  } catch {
    // Ignore.
  }
}

/** Reads any value kept in the app's IndexedDB store (shared with the folder handle). */
export function idbGet<T>(key: string): Promise<T | undefined> {
  return tx<T | undefined>('readonly', (s) => s.get(key));
}

export async function idbPut(key: string, value: unknown): Promise<void> {
  await tx('readwrite', (s) => s.put(value, key));
}

export async function idbDelete(key: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(key));
}
