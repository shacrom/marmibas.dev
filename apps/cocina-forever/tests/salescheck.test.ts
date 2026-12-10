import { describe, expect, it } from 'vitest';
import { hashPassword, type AuthEnv } from '../server/auth.js';
import { defaultDeps, login, meSales, type Deps } from '../server/routes.js';
import { emptyHouseState, emptySummary, type SalesStores } from '../server/sales.js';
import { memoryDoc, memoryStore, emptyState, type DocStore } from '../server/store.js';
import { emptyLibro, type Libro, type Venta } from '../src/core/libro.js';
import { addInterval, diffListings, emptySalesDay, emptyStats, type Listing, type SaleCell, type SalesDay } from '../src/core/sales.js';
import { checkNotes, checkSales } from '../src/core/salescheck.js';

const L = (id: number, item: number, qty: number, unit: number, left: Listing['left'] = 'LONG'): Listing => ({ id, item, qty, unit, left });

describe('diffListings: stricter relist count', () => {
  it('takes a vanished cheap stack with a new stack of the same size (any price) as relisted', () => {
    const strict = new Map<number, number>();
    const out = diffListings([L(1, 8, 20, 50), L(2, 8, 20, 50), L(3, 8, 5, 50)], [L(10, 8, 20, 40)], emptyStats(), strict);
    // The main count keeps every cheap vanished unit; the stricter one drops one undercut relist.
    expect(out.get(8)?.[0]).toBe(45);
    expect(strict.get(8)).toBe(25);
  });

  it('uses each new listing once, identical twins first, and keeps shrunk stacks', () => {
    const strict = new Map<number, number>();
    const prev = [L(1, 8, 20, 50), L(2, 8, 20, 50), L(3, 9, 10, 7)];
    const next = [L(10, 8, 20, 50), L(11, 8, 20, 45), L(3, 9, 6, 7)];
    const out = diffListings(prev, next, emptyStats(), strict);
    expect(out.get(8)?.[0]).toBe(20);
    expect(strict.get(8) ?? 0).toBe(0);
    expect(strict.get(9)).toBe(4);
  });

  it('stores the stricter units and their own covered seconds', () => {
    const doc = emptySalesDay('2026-12-08');
    const t = Date.parse('2026-12-08T11:40:00Z') / 1000;
    addInterval(doc, 110, t, 3600, new Map([[8, [45, 2250, 3, 0] as SaleCell]]), new Map([[8, 25]]));
    expect(doc.houses[110]).toMatchObject({ strictSecs: { 11: 3600 }, strict: { 8: { 11: 25 } } });
    // Without the stricter map (older collector) nothing about it is stored.
    const old = emptySalesDay('2026-12-08');
    addInterval(old, 110, t, 3600, new Map());
    expect(old.houses[110]?.strictSecs).toBeUndefined();
  });
});

const TEA = 7676;
const DAY = '2026-12-08';
const base = Date.parse(`${DAY}T00:00:00Z`) / 1000;
const at = (h: number, m: number) => base + h * 3600 + m * 60;
/** Snapshots at 11:40, 12:40 and 13:40 (each covering the hour before). */
const S1 = at(11, 40);
const S2 = at(12, 40);
const S3 = at(13, 40);
const NOW = at(15, 0);

function days(): SalesDay[] {
  const doc = emptySalesDay(DAY);
  addInterval(doc, 110, S1, 3600, new Map([[TEA, [50, 50 * 1688, 5, 0] as SaleCell], [999, [7, 70, 1, 0] as SaleCell]]), new Map([[TEA, 10]]));
  addInterval(doc, 110, S2, 3600, new Map([[TEA, [2, 2 * 1688, 1, 0] as SaleCell]]), new Map());
  addInterval(doc, 110, S3, 3600, new Map(), new Map());
  return [doc];
}

const sale = (cant: number, extra: Partial<Venta>): Venta => ({ id: TEA, cant, bruto: cant * 1688, comision: Math.round(cant * 1688 * 0.05), t: NOW, pj: 'Ana-X', ...extra });

function libro(): Libro {
  const l = emptyLibro();
  l.personajes = { 'Ana-X': { faccion: 'Alliance' }, 'Bob-X': { faccion: 'Horde' } };
  l.ventas = [
    sale(20, { tventa: at(11, 0) }), // 11:00 → interval ending 11:40
    sale(5, { tventa: at(12, 10) }), // 12:10 → interval ending 12:40, where we counted only 2
    sale(9, {}), // no sale time: only counted apart
    sale(4, { tventa: at(11, 5), comision: Math.round(4 * 1688 * 0.15) }), // Blackwater cut
    sale(3, { tventa: at(11, 6), pj: 'Bob-X' }), // Horde character
    sale(6, { tventa: at(14, 10) }), // after the last snapshot: not covered yet
    sale(8, { tventa: at(11, 7), comision: 0 }), // no cut recorded: house unknown
    { ...sale(2, { tventa: at(11, 8) }), id: 999 }, // not a dish
  ];
  return l;
}

const opts = { house: 110, faction: 'alliance' as const, now: NOW, isDish: (id: number) => id === TEA };

describe('checkSales', () => {
  it('lines up the owner sales with the diff intervals and counts the hours we undercount', () => {
    const c = checkSales(libro(), days(), opts);
    expect(c).toMatchObject({ hours: 3, untimed: 9, otherHouse: 4 + 3 + 8, uncovered: 6, from: S1 - 3600, to: S3 });
    expect(c.items).toHaveLength(1);
    const d = c.items[0]!;
    // 25 units in 3 covered hours = 200/day; ours 52 units = 416/day.
    expect(d).toMatchObject({ id: TEA, ownerUnits: 25, oursUnits: 52, hoursWithSales: 2, hoursUnder: 1, unitsMissed: 3 });
    expect(d.ownerPerDay).toBeCloseTo(200);
    expect(d.oursPerDay).toBeCloseTo(416);
    expect(d.share).toBeCloseTo(25 / 52);
    expect(d.strict).toMatchObject({ hours: 3, hoursUnder: 2 });
    expect(d.strict?.perDay).toBeCloseTo(80);
    expect(d.strict?.ownerPerDay).toBeCloseTo(200);
  });

  it('places a sale exactly at a snapshot in the interval that snapshot closes', () => {
    const l = emptyLibro();
    l.ventas = [sale(4, { tventa: S1 }), sale(1, { tventa: S1 + 1 })];
    const d = checkSales(l, days(), opts).items[0]!;
    expect(d).toMatchObject({ ownerUnits: 5, hoursWithSales: 2, hoursUnder: 0 });
  });

  it('reads Blackwater from the 15 % cut', () => {
    const c = checkSales(libro(), days(), { ...opts, faction: 'neutral' });
    expect(c.items[0]).toMatchObject({ ownerUnits: 4 });
  });

  it('leaves out hours without the stricter count instead of reading them as zero', () => {
    const doc = emptySalesDay(DAY);
    addInterval(doc, 110, S1, 3600, new Map([[TEA, [50, 0, 5, 0] as SaleCell]]));
    const d = checkSales(libro(), [doc], opts).items[0]!;
    expect(d.strict).toBeNull();
    expect(d.variants).toEqual({ cheaperFirst: null, cheaperFirstStrict: null, shrinkOnly: null });
    expect(d.ownerUnits).toBe(20);
  });

  it('calculates each candidate against its own documented coverage', () => {
    const doc = emptySalesDay(DAY);
    addInterval(doc, 110, S1, 3600, new Map([[TEA, [50, 0, 5, 0] as SaleCell]]), undefined, {
      cheaperFirst: new Map([[TEA, 10]]),
      cheaperFirstStrict: new Map([[TEA, 5]]),
      shrinkOnly: new Map([[TEA, 2]]),
    });
    const d = checkSales(libro(), [doc], opts).items[0]!;
    expect(d.variants.cheaperFirst).toEqual({ units: 10, perDay: 240, hours: 1 });
    expect(d.variants.cheaperFirstStrict).toEqual({ units: 5, perDay: 120, hours: 1 });
    expect(d.variants.shrinkOnly).toEqual({ units: 2, perDay: 48, hours: 1 });
  });

  it("keeps the comparison against the owner's real sales without a regional sales bound", () => {
    const c = checkSales(libro(), days(), opts);
    const d = c.items[0]!;
    expect(d.ownerPerDay).toBeGreaterThan(0);
    expect(d.oursPerDay).toBeGreaterThan(0);
    expect(checkNotes(d, c.hours)).toEqual(['early', 'strict-under']);
    expect(checkNotes({ ...d, ownerPerDay: d.oursPerDay + 1, strict: null }, 48)).toEqual(['under']);
  });
});

describe('GET /api/me/sales', () => {
  const env: AuthEnv = {
    user: 'owner',
    passwordHash: hashPassword('una-clave-larga', Buffer.alloc(16, 1), { N: 2 ** 14, r: 8, p: 1 }),
    sessionSecret: 'z'.repeat(40),
    syncToken: 'k'.repeat(43),
  };
  const docs = new Map<string, DocStore<SalesDay>>();
  const stores: SalesStores = {
    state: (h) => memoryDoc(() => emptyHouseState(h)),
    day: (d) => {
      if (!docs.has(d)) docs.set(d, memoryDoc(() => emptySalesDay(d), d === DAY ? days()[0]! : null));
      return docs.get(d)!;
    },
    summary: () => memoryDoc(emptySummary),
  };
  const state = { ...emptyState(), libro: { mtime: NOW, syncedAt: NOW, libro: libro() } };
  const deps = (sales: SalesStores | null): Deps =>
    defaultDeps({ env: () => env, store: () => memoryStore(state), now: () => NOW, sales: () => sales });

  async function cookie(d: Deps): Promise<string> {
    const req = new Request('https://wow.test/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '7.7.7.7' },
      body: JSON.stringify({ user: 'owner', password: 'una-clave-larga' }),
    });
    return ((await login(req, d)).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }
  const get = (url: string, c = '') => new Request(url, { headers: c ? { cookie: c } : {} });

  it('is owner-only, validates the query and returns derived numbers only', async () => {
    const d = deps(stores);
    expect((await meSales(get('https://wow.test/api/me/sales?house=110&faction=alliance'), d)).status).toBe(401);
    const c = await cookie(d);
    expect((await meSales(get('https://wow.test/api/me/sales?house=110&faction=orcs', c), d)).status).toBe(400);
    expect((await meSales(get('https://wow.test/api/me/sales?house=x&faction=alliance', c), d)).status).toBe(400);
    expect((await meSales(get('https://wow.test/api/me/sales?house=110&faction=alliance', c), deps(null))).status).toBe(503);
    const res = await meSales(get('https://wow.test/api/me/sales?house=110&faction=alliance', c), d);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = (await res.json()) as { items: { id: number; ownerUnits: number }[]; hours: number };
    expect(body.hours).toBe(3);
    expect(body.items.map((i) => [i.id, i.ownerUnits])).toEqual([[TEA, 25]]);
    expect(JSON.stringify(body)).not.toMatch(/listings|snaps/);
  });
});
