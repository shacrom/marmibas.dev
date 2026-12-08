/**
 * The merged «Libro de Subasta» history, kept in IndexedDB because it keeps growing.
 * It never leaves the browser; the only copy out is the JSON backup the owner downloads.
 */
import { emptyLibro, type Libro } from '../core/libro.js';

const DB_NAME = 'cocina-forever';
const STORE = 'handles';
const KEY = 'libro-de-subasta';
/** Retired: the WoW folder handle once kept for the removed «🔄 Actualizar» button. */
const LEGACY_FOLDER_KEY = 'wtf';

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

function idbGet<T>(key: string): Promise<T | undefined> {
  return tx<T | undefined>('readonly', (s) => s.get(key));
}

async function idbPut(key: string, value: unknown): Promise<void> {
  await tx('readwrite', (s) => s.put(value, key));
}

async function idbDelete(key: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(key));
}

/** Drops the WoW folder handle stored by older versions of the page. */
export async function forgetLegacyFolder(): Promise<void> {
  try {
    await idbDelete(LEGACY_FOLDER_KEY);
  } catch {
    // Ignore.
  }
}

export async function loadHistory(): Promise<Libro> {
  try {
    const stored = await idbGet<Libro>(KEY);
    return stored ? { ...emptyLibro(), ...stored } : emptyLibro();
  } catch {
    return emptyLibro();
  }
}

/** False when IndexedDB is blocked: the history then only lives until the page closes. */
export async function saveHistory(libro: Libro): Promise<boolean> {
  try {
    await idbPut(KEY, libro);
    return true;
  } catch {
    return false;
  }
}

export async function clearHistory(): Promise<void> {
  try {
    await idbDelete(KEY);
  } catch {
    // Ignore.
  }
}

/** Starts a download of a text file built in the browser. */
export function downloadText(name: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
