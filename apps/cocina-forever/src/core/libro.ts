/**
 * «Libro de Subasta» addon file (LibroDeSubasta.lua): parsing and the merged history.
 *
 * The file is account-wide and cumulative; every import brings the old entries plus the new
 * ones, and `/libro borrar confirmar` empties it. The history kept in the browser is the union
 * of every import, so an emptied file never removes anything. Money is always copper and `t`
 * is unix seconds. Any key may be missing (Lua does not store nil).
 */
import { parseLua, tableEntries, tableValues, type LuaValue } from './lua.js';

export interface Compra {
  id?: number;
  cant: number;
  total: number;
  tipo?: string;
  t: number;
  pj: string;
  /** Unique id the addon gives each entry (newer versions only). */
  uid?: string;
}

export interface Publicada {
  id?: number;
  cant: number;
  unidad?: number;
  puja?: number;
  deposito: number;
  duracion?: number;
  t: number;
  pj: string;
  /** Unique id the addon gives each entry (newer versions only). */
  uid?: string;
}

export interface Venta {
  id?: number;
  nombre?: string;
  cant: number;
  bruto: number;
  comision: number;
  deposito?: number;
  neto?: number;
  comprador?: string;
  /** Sale time when the addon recorded it (the mail arrives later, at `t`). */
  tventa?: number;
  t: number;
  pj: string;
  /** Unique id the addon gives each entry (newer versions only). */
  uid?: string;
}

/** Caducada or cancelada: an auction that came back unsold. */
export interface Devuelta {
  id?: number;
  nombre?: string;
  cant: number;
  t: number;
  pj: string;
  /** Unique id the addon gives each entry (newer versions only). */
  uid?: string;
}

export interface Fabricada {
  spell?: number;
  id?: number;
  min?: number;
  max?: number;
  /** 0 = the "Creas: X" message could not be read. */
  cant: number;
  reactivos: [number, number][];
  t: number;
  pj: string;
  /** Unique id the addon gives each entry (newer versions only). */
  uid?: string;
}

export interface Personaje {
  faccion?: string;
  reino?: string;
  visto?: number;
}

export interface LibroLists {
  compras: Compra[];
  publicadas: Publicada[];
  ventas: Venta[];
  caducadas: Devuelta[];
  canceladas: Devuelta[];
  fabricadas: Fabricada[];
}

export type ListName = keyof LibroLists;

export const LIST_NAMES: ListName[] = ['compras', 'publicadas', 'ventas', 'caducadas', 'canceladas', 'fabricadas'];

export interface Libro extends LibroLists {
  nombres: Record<string, number>;
  personajes: Record<string, Personaje>;
}

export class LibroError extends Error {}

export function emptyLibro(): Libro {
  return {
    compras: [],
    publicadas: [],
    ventas: [],
    caducadas: [],
    canceladas: [],
    fabricadas: [],
    nombres: {},
    personajes: {},
  };
}

type Row = Record<string, LuaValue>;

function asRow(v: LuaValue): Row | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

function num(v: LuaValue | undefined): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

function str(v: LuaValue | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Copies only the defined optional fields, so stored entries stay compact. */
function clean<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

function id(r: Row): number | undefined {
  const v = num(r.id);
  return v !== undefined && v > 0 ? v : undefined;
}

function base(r: Row): { t: number; pj: string; uid?: string } {
  const uid = str(r.uid);
  return uid ? { t: num(r.t) ?? 0, pj: str(r.pj) ?? '', uid } : { t: num(r.t) ?? 0, pj: str(r.pj) ?? '' };
}

function rows(v: LuaValue | undefined): Row[] {
  return tableValues(v)
    .map(asRow)
    .filter((r): r is Row => r !== null);
}

function reactivos(v: LuaValue | undefined): [number, number][] {
  const out: [number, number][] = [];
  for (const item of tableValues(v)) {
    const values = tableValues(item);
    const reagent = num(values[0]);
    const qty = num(values[1]);
    if (reagent !== undefined && qty !== undefined && reagent > 0 && qty > 0) out.push([reagent, qty]);
  }
  return out;
}

/** Reads LibroDeSubasta.lua (the `LibroDeSubastaDB` table). Field order does not matter. */
export function parseLibro(text: string): Libro {
  const globals = parseLua(text);
  const db = asRow(globals.LibroDeSubastaDB ?? null);
  if (!db) throw new LibroError('El archivo no contiene LibroDeSubastaDB. ¿Es LibroDeSubasta.lua?');
  const libro = emptyLibro();
  libro.compras = rows(db.compras).map((r) =>
    clean({ id: id(r), cant: num(r.cant) ?? 0, total: num(r.total) ?? 0, tipo: str(r.tipo), ...base(r) })
  );
  libro.publicadas = rows(db.publicadas).map((r) =>
    clean({
      id: id(r),
      cant: num(r.cant) ?? 0,
      unidad: num(r.unidad),
      puja: num(r.puja),
      deposito: num(r.deposito) ?? 0,
      duracion: num(r.duracion),
      ...base(r),
    })
  );
  libro.ventas = rows(db.ventas).map((r) =>
    clean({
      id: id(r),
      nombre: str(r.nombre),
      cant: num(r.cant) ?? 0,
      bruto: num(r.bruto) ?? 0,
      comision: num(r.comision) ?? 0,
      deposito: num(r.deposito),
      neto: num(r.neto),
      comprador: str(r.comprador),
      tventa: num(r.tventa),
      ...base(r),
    })
  );
  const devuelta = (r: Row): Devuelta => clean({ id: id(r), nombre: str(r.nombre), cant: num(r.cant) ?? 0, ...base(r) });
  libro.caducadas = rows(db.caducadas).map(devuelta);
  libro.canceladas = rows(db.canceladas).map(devuelta);
  libro.fabricadas = rows(db.fabricadas).map((r) =>
    clean({
      spell: num(r.spell),
      id: id(r),
      min: num(r.min),
      max: num(r.max),
      cant: num(r.cant) ?? 0,
      reactivos: reactivos(r.reactivos),
      ...base(r),
    })
  );
  for (const [name, v] of tableEntries(db.nombres)) {
    const itemId = num(v);
    if (itemId !== undefined && itemId > 0) libro.nombres[name] = itemId;
  }
  for (const [pj, v] of tableEntries(db.personajes)) {
    const r = asRow(v);
    if (r) libro.personajes[pj] = clean({ faccion: str(r.faccion), reino: str(r.reino), visto: num(r.visto) });
  }
  return libro;
}

/** Total entries in the six lists. */
export function libroSize(libro: LibroLists): number {
  return LIST_NAMES.reduce((n, list) => n + libro[list].length, 0);
}

/**
 * Merge key: list + pj + t + id + cant + (total|neto|unidad). `t` alone is not enough because
 * several sales collected together share it. Without an id the name stands in for it.
 */
export function entryKey(list: ListName, e: LibroLists[ListName][number]): string {
  const r = e as unknown as Record<string, unknown>;
  const money = r.total ?? r.neto ?? r.unidad ?? '';
  const ident = r.id ?? (r.nombre !== undefined ? `n:${String(r.nombre)}` : '');
  const extra = list === 'fabricadas' ? `|${String(r.spell ?? '')}` : '';
  return `${list}|${String(r.pj)}|${String(r.t)}|${String(ident)}|${String(r.cant)}|${String(money)}${extra}`;
}

export interface MergeResult {
  libro: Libro;
  /** New entries per list. */
  added: Record<ListName, number>;
}

/**
 * Union of the stored history and a new import. An entry with a `uid` is new only when that
 * uid is unknown and no stored entry without uid has the same key (older imports). Entries
 * without uid use the key as a multiset: identical entries inside one file are kept, and
 * importing the same file again adds nothing.
 */
export function mergeLibro(stored: Libro, incoming: Libro): MergeResult {
  const libro = emptyLibro();
  const added = Object.fromEntries(LIST_NAMES.map((l) => [l, 0])) as Record<ListName, number>;
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const list of LIST_NAMES) {
    const have = new Map<string, number>();
    const haveNoUid = new Map<string, number>();
    const uids = new Set<string>();
    for (const e of stored[list]) {
      const key = entryKey(list, e);
      bump(have, key);
      if (e.uid) uids.add(e.uid);
      else bump(haveNoUid, key);
    }
    const seen = new Map<string, number>();
    const merged = [...stored[list]] as LibroLists[typeof list];
    for (const e of incoming[list]) {
      const key = entryKey(list, e);
      let fresh: boolean;
      if (e.uid) {
        const legacy = haveNoUid.get(key) ?? 0;
        if (legacy > 0) haveNoUid.set(key, legacy - 1);
        fresh = !uids.has(e.uid) && legacy === 0;
        uids.add(e.uid);
      } else {
        bump(seen, key);
        fresh = (seen.get(key) ?? 0) > (have.get(key) ?? 0);
      }
      if (fresh) {
        (merged as unknown[]).push(e);
        added[list]++;
      }
    }
    (merged as { t: number }[]).sort((a, b) => a.t - b.t);
    (libro as LibroLists)[list] = merged as never;
  }
  libro.nombres = { ...stored.nombres, ...incoming.nombres };
  libro.personajes = { ...stored.personajes };
  for (const [pj, p] of Object.entries(incoming.personajes)) {
    const old = libro.personajes[pj];
    libro.personajes[pj] = !old || (p.visto ?? 0) >= (old.visto ?? 0) ? { ...old, ...p } : old;
  }
  return { libro, added };
}

/** Restores a history from a JSON backup made with exportLibro(). */
export function importLibroBackup(text: string): Libro {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LibroError('La copia no es un JSON válido.');
  }
  const body = (parsed as { libroDeSubasta?: unknown })?.libroDeSubasta;
  if (!body || typeof body !== 'object') throw new LibroError('El JSON no es una copia del historial del Libro de Subasta.');
  const libro = emptyLibro();
  const b = body as Partial<Libro>;
  for (const list of LIST_NAMES) if (Array.isArray(b[list])) (libro as LibroLists)[list] = b[list] as never;
  if (b.nombres && typeof b.nombres === 'object') libro.nombres = b.nombres;
  if (b.personajes && typeof b.personajes === 'object') libro.personajes = b.personajes;
  return libro;
}

export function exportLibro(libro: Libro, now = Date.now()): string {
  return JSON.stringify({ libroDeSubasta: libro, exportado: new Date(now).toISOString(), version: 1 }, null, 1);
}

/**
 * Item id of an entry: its own id, else the addon's `nombres` map, else the app's name data.
 * Undefined when nothing matches.
 */
export function resolveId(
  e: { id?: number; nombre?: string },
  nombres: Record<string, number>,
  appNames: Map<string, number>
): number | undefined {
  if (e.id) return e.id;
  if (!e.nombre) return undefined;
  return nombres[e.nombre] ?? appNames.get(e.nombre.toLowerCase());
}

/** Spanish name (lower-case) -> item id, from the app's static name data. */
export function appNameIndex(items: Record<string, { es: string }>): Map<string, number> {
  const index = new Map<string, number>();
  for (const [itemId, n] of Object.entries(items)) {
    if (n.es && !index.has(n.es.toLowerCase())) index.set(n.es.toLowerCase(), Number(itemId));
  }
  return index;
}
