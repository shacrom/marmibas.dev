/**
 * The merged «Libro de Subasta» history, kept in IndexedDB because it keeps growing.
 * It never leaves the browser; the only copy out is the JSON backup the owner downloads.
 */
import { emptyLibro, type Libro } from '../core/libro.js';
import { idbDelete, idbGet, idbPut } from './folder.js';

const KEY = 'libro-de-subasta';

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
