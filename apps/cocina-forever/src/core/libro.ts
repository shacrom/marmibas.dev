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

export interface LibroScanLevel { precio: number; cant: number }
export interface LibroScanItem { t: number; min: number; q: number; e: LibroScanLevel[]; mias: number }
export interface LibroScan { t: number; pj: string; items: Record<string, LibroScanItem> }
export interface StockCharacter { t: number; bolsas: Record<string, number>; banco: Record<string, number>; correo: Record<string, number>; subasta: Record<string, number> }
export type LibroStock = Record<string, StockCharacter>;

/** A vendor purchase price recorded by the add-on, in copper for `q` units. */
export interface LibroMercader { p: number; q: number; t: number; npc?: string; pj: string }
export type LibroMercaderPrices = Record<string, LibroMercader>;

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
  escaneo: LibroScan | null;
  stock: LibroStock;
  mercader: LibroMercaderPrices;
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
    escaneo: null,
    stock: {},
    mercader: {},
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
  const scan = db.escaneo === undefined ? null : asRow(db.escaneo);
  if (scan) {
    const items: Record<string, LibroScanItem> = {};
    for (const [itemId, value] of tableEntries(scan.items)) {
      const r = asRow(value);
      if (!r) continue;
      const e: LibroScanLevel[] = [];
      for (const level of tableValues(r.e)) {
        const values = tableValues(level);
        const row = asRow(level);
        const precio = num(row?.precio ?? row?.price ?? values[0]);
        const cant = num(row?.cant ?? row?.qty ?? values[1]);
        if (precio !== undefined && precio > 0 && cant !== undefined && cant > 0) e.push({ precio, cant });
      }
      const min = num(r.min), t = num(r.t) ?? num(scan.t) ?? 0, q = num(r.q) ?? 0;
      if (min !== undefined && min > 0 && t >= 0 && q >= 0) {
        items[itemId] = { t, min, q, e, mias: Math.max(0, num(r.mias) ?? 0) };
      }
    }
    libro.escaneo = { t: num(scan.t) ?? 0, pj: str(scan.pj) ?? '', items };
  }
  for (const [pj, value] of tableEntries(db.stock)) {
    const r = asRow(value);
    if (!r) continue;
    const places = (v: LuaValue | undefined): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const [itemId, qtyValue] of tableEntries(v)) { const qty = num(qtyValue); if (qty !== undefined && qty > 0) out[itemId] = qty; }
      return out;
    };
    libro.stock[pj] = { t: num(r.t) ?? 0, bolsas: places(r.bolsas), banco: places(r.banco), correo: places(r.correo), subasta: places(r.subasta) };
  }
  for (const [rawId, value] of tableEntries(db.mercader)) {
    const itemId = num(rawId);
    const r = asRow(value);
    if (!itemId || !Number.isInteger(itemId) || itemId <= 0 || !r) continue;
    const p = num(r.p), q = num(r.q), t = num(r.t), pj = str(r.pj);
    if (!(p !== undefined && p > 0 && q !== undefined && q > 0 && t !== undefined && t >= 0 && pj)) continue;
    libro.mercader[String(itemId)] = clean({ p, q, t, npc: str(r.npc), pj });
  }
  return libro;
}

export interface StockTotal { total: number; bolsas: number; banco: number; correo: number; subasta: number; pjs: string[] }
export function stockTotals(stock: LibroStock): Map<number, StockTotal> {
  const out = new Map<number, StockTotal>();
  for (const [pj, places] of Object.entries(stock)) for (const place of ['bolsas', 'banco', 'correo', 'subasta'] as const) {
    for (const [rawId, qty] of Object.entries(places[place])) {
      const id = Number(rawId); if (!(id > 0) || !(qty > 0)) continue;
      const entry = out.get(id) ?? { total: 0, bolsas: 0, banco: 0, correo: 0, subasta: 0, pjs: [] };
      entry.total += qty; entry[place] += qty; if (!entry.pjs.includes(pj)) entry.pjs.push(pj); out.set(id, entry);
    }
  }
  return out;
}

/** Total history entries, including the latest vendor price per item. */
export function libroSize(libro: Libro): number {
  return LIST_NAMES.reduce((n, list) => n + libro[list].length, 0) + Object.keys(libro.mercader).length;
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
  libro.escaneo = incoming.escaneo && incoming.escaneo.t >= (stored.escaneo?.t ?? 0) ? incoming.escaneo : stored.escaneo;
  libro.stock = { ...stored.stock };
  for (const [pj, stock] of Object.entries(incoming.stock ?? {})) {
    if (!libro.stock[pj] || stock.t >= libro.stock[pj]!.t) libro.stock[pj] = stock;
  }
  for (const [pj, p] of Object.entries(incoming.personajes)) {
    const old = libro.personajes[pj];
    libro.personajes[pj] = !old || (p.visto ?? 0) >= (old.visto ?? 0) ? { ...old, ...p } : old;
  }
  libro.mercader = { ...(stored.mercader ?? {}) };
  for (const [itemId, reading] of Object.entries(incoming.mercader ?? {})) {
    if (!libro.mercader[itemId] || reading.t >= libro.mercader[itemId]!.t) libro.mercader[itemId] = reading;
  }
  return { libro, added };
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
