/**
 * POST /api/sync payload: validation and how each player file updates the stored state.
 * Files are parsed with the same readers the page uses; only what the page needs is kept.
 */
import { gunzipSync } from 'node:zlib';
import { emptyLibro, libroSize, LIST_NAMES, mergeLibro, parseLibro, type ListName } from '../src/core/libro.js';
import { cookingIds, cookingProducts } from '../src/core/plan.js';
import { parseCraftProfit } from '../src/core/savedvars.js';
import { binaryString, parseAuctionator } from '../src/core/scan.js';
import type { Recipe, StaticData } from '../src/core/types.js';
import type { SyncedState } from './store.js';

export const MAX_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_JSON_BYTES = 40 * 1024 * 1024;
export const MAX_FILE_BYTES = 24 * 1024 * 1024;
export const MAX_FILES = 24;

export type FileKind = 'auctionator' | 'libro' | 'craftprofit';

export interface UploadFile {
  kind: FileKind;
  account: string;
  realm?: string;
  character?: string;
  /** File modification time, unix seconds. */
  mtime: number;
  /** File bytes, base64. */
  data: string;
}

export interface UploadBody {
  v: 1;
  /** Name of the uploading PC, for the status line. */
  host: string;
  /** Auctionator's SCAN_DAY_0 in the PC's time zone (local 2020-01-01 00:00), unix seconds. */
  day0: number;
  files: UploadFile[];
}

export class UploadError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

const KINDS: FileKind[] = ['auctionator', 'libro', 'craftprofit'];
const NAME = /^[^\u0000-\u001f\u007f/\\]{1,64}$/;

function object(v: unknown, what: string, allowed: string[]): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new UploadError(`${what}: expected an object`);
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new UploadError(`${what}: unknown field ${extra[0]}`);
  return v as Record<string, unknown>;
}

const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

function name(v: unknown, what: string): string {
  if (typeof v !== 'string' || !NAME.test(v) || RESERVED.has(v)) throw new UploadError(`${what}: invalid`);
  return v;
}

function time(v: unknown, what: string, now: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1_500_000_000 || v > now + 2 * 86400) {
    throw new UploadError(`${what}: invalid time`);
  }
  return v;
}

/** Decodes the request body (gzip or plain JSON) and validates it strictly. */
export function parseUpload(bytes: Uint8Array, gzip: boolean, now: number): UploadBody {
  let text: string;
  try {
    text = (gzip ? gunzipSync(bytes, { maxOutputLength: MAX_JSON_BYTES }) : Buffer.from(bytes)).toString('utf8');
  } catch {
    throw new UploadError('body is not valid gzip or too large', 413);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new UploadError('body is not JSON');
  }
  const body = object(raw, 'body', ['v', 'host', 'day0', 'files']);
  if (body.v !== 1) throw new UploadError('v: unsupported version');
  const host = name(body.host, 'host');
  const day0 = body.day0;
  if (typeof day0 !== 'number' || !Number.isFinite(day0) || Math.abs(day0 - 1_577_836_800) > 15 * 3600) {
    throw new UploadError('day0: invalid');
  }
  if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > MAX_FILES) {
    throw new UploadError('files: expected 1 to 24 files');
  }
  const files = body.files.map((f, i): UploadFile => {
    const o = object(f, `files[${i}]`, ['kind', 'account', 'realm', 'character', 'mtime', 'data']);
    if (!KINDS.includes(o.kind as FileKind)) throw new UploadError(`files[${i}].kind: invalid`);
    const kind = o.kind as FileKind;
    if (typeof o.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(o.data)) throw new UploadError(`files[${i}].data: not base64`);
    if ((o.data.length * 3) / 4 > MAX_FILE_BYTES) throw new UploadError(`files[${i}]: file too large`, 413);
    const file: UploadFile = { kind, account: name(o.account, `files[${i}].account`), mtime: time(o.mtime, `files[${i}].mtime`, now), data: o.data };
    if (kind === 'craftprofit') {
      file.realm = name(o.realm, `files[${i}].realm`);
      file.character = name(o.character, `files[${i}].character`);
    } else if (o.realm !== undefined || o.character !== undefined) {
      throw new UploadError(`files[${i}]: realm/character only for craftprofit`);
    }
    return file;
  });
  return { v: 1, host, day0, files };
}

export interface FileResult {
  kind: FileKind;
  character?: string;
  status: 'updated' | 'older' | 'error';
  detail: string;
}

export interface ApplyDeps {
  recipes: Recipe[];
  staticData: Pick<StaticData, 'items' | 'sources'>;
  now: number;
}

const LIST_LABEL: Record<ListName, string> = {
  compras: 'compras',
  publicadas: 'publicadas',
  ventas: 'ventas',
  caducadas: 'caducadas',
  canceladas: 'canceladas',
  fabricadas: 'fabricadas',
};

/** Applies every file of an upload to `state` (mutated). Older files never replace newer ones. */
export function applyUpload(state: SyncedState, body: UploadBody, deps: ApplyDeps): FileResult[] {
  const results: FileResult[] = [];
  const ids = cookingIds(deps.recipes, deps.staticData);
  const products = cookingProducts(deps.recipes, deps.staticData);
  for (const file of body.files) {
    const bytes = Buffer.from(file.data, 'base64');
    try {
      if (file.kind === 'craftprofit') {
        const character = file.character ?? '';
        const old = state.recipes[character];
        if (old && old.mtime > file.mtime) {
          results.push({ kind: file.kind, character, status: 'older', detail: 'ya hay una versión más reciente' });
          continue;
        }
        const known = parseCraftProfit(bytes.toString('utf8'))
          .filter((r) => products.has(r.product))
          .map((r) => ({ product: r.product, min: r.min, max: r.max }));
        state.recipes[character] = { account: file.account, realm: file.realm ?? '', mtime: file.mtime, syncedAt: deps.now, known };
        results.push({ kind: file.kind, character, status: 'updated', detail: `${known.length} recetas de cocina` });
      } else if (file.kind === 'auctionator') {
        if (state.scan && state.scan.fileTime > file.mtime) {
          results.push({ kind: file.kind, status: 'older', detail: 'ya hay un escaneo más reciente' });
          continue;
        }
        const parsed = parseAuctionator(binaryString(bytes), { fileTime: file.mtime, day0: body.day0, keep: (id) => ids.has(id) });
        state.scan = { fileTime: parsed.fileTime, syncedAt: deps.now, realms: parsed.realms, unreadable: parsed.unreadable };
        const counts = parsed.realms.map((r) => `${r.key}: ${Object.keys(r.items).length}`).join(', ');
        results.push({ kind: file.kind, status: 'updated', detail: `precios de cocina (${counts || 'ningún reino legible'})` });
      } else {
        const incoming = parseLibro(bytes.toString('utf8'));
        const stored = state.libro?.libro ?? emptyLibro();
        const { libro, added } = mergeLibro(stored, incoming);
        state.libro = { libro, mtime: Math.max(file.mtime, state.libro?.mtime ?? 0), syncedAt: deps.now };
        const news = LIST_NAMES.filter((l) => added[l] > 0).map((l) => `${added[l]} ${LIST_LABEL[l]}`);
        results.push({
          kind: file.kind,
          status: 'updated',
          detail: `${news.length ? `nuevo ${news.join(', ')}` : 'nada nuevo'} (${libroSize(libro)} apuntes, ${libro.ventas.length} ventas)`,
        });
      }
    } catch (err) {
      results.push({ kind: file.kind, character: file.character, status: 'error', detail: err instanceof Error ? err.message : 'error' });
    }
  }
  state.lastUpload = { at: deps.now, host: body.host };
  state.updatedAt = deps.now;
  return results;
}
