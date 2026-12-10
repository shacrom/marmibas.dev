import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  appNameIndex,
  emptyLibro,
  entryKey,
  exportLibro,
  LibroError,
  mergeLibro,
  parseLibro,
  resolveId,
  stockTotals,
  type Libro,
} from '../src/core/libro.js';

const REAL = readFileSync(new URL('./fixtures/LibroDeSubasta.lua', import.meta.url), 'utf8');

const EMPTY_FILE = `
LibroDeSubastaDB = {
  ["version"] = 1,
  ["compras"] = {}, ["publicadas"] = {}, ["ventas"] = {},
  ["caducadas"] = {}, ["canceladas"] = {}, ["fabricadas"] = {},
  ["nombres"] = {}, ["personajes"] = {},
}`;

describe('parseLibro', () => {
  it('reads the real example (leading blank line, escapes, empty lists)', () => {
    expect(REAL).toMatch(/^\r?\n/);
    const libro = parseLibro(REAL);
    expect(libro.ventas).toHaveLength(2);
    expect(libro.ventas[0]).toEqual({
      pj: 'Shacrom-Tocaeggs',
      id: 274971,
      nombre: 'Estofado de marisco salobre',
      cant: 280,
      bruto: 268520,
      comision: 13426,
      deposito: 670,
      neto: 255764,
      t: 1796752897,
    });
    expect(libro.publicadas).toEqual([
      { pj: 'Shacrom-Tocaeggs', id: 3858, cant: 3, unidad: 959, deposito: 150, duracion: 2, t: 1796755162 },
    ]);
    expect(libro.compras).toEqual([]);
    expect(libro.fabricadas).toEqual([]);
    expect(libro.caducadas).toEqual([]);
    expect(libro.canceladas).toEqual([]);
    expect(libro.nombres['Cosa "rara" \\ con barra']).toBe(123);
    expect(libro.personajes['Shacrom-Tocaeggs']).toEqual({ faccion: 'Alliance', reino: 'Tocaeggs', visto: 1796755200 });
  });

  it('tolerates missing keys, any field order and missing lists', () => {
    const libro = parseLibro(`LibroDeSubastaDB = {
      ["ventas"] = { { ["t"]=5, ["cant"]=2, ["nombre"]="Pan", ["comision"]=1, ["bruto"]=20, ["pj"]="A-R" } },
      ["fabricadas"] = { { ["reactivos"] = { { 2672, 1 }, { 2678, 2 } }, ["cant"]=2, ["t"]=9, ["pj"]="A-R", ["id"]=2680, ["min"]=1, ["max"]=1 } },
    }`);
    expect(libro.ventas[0]).toEqual({ t: 5, cant: 2, nombre: 'Pan', comision: 1, bruto: 20, pj: 'A-R' });
    expect(libro.ventas[0]?.id).toBeUndefined();
    expect(libro.fabricadas[0]?.reactivos).toEqual([
      [2672, 1],
      [2678, 2],
    ]);
    expect(libro.compras).toEqual([]);
    expect(libro.nombres).toEqual({});
  });

  it('rejects other files', () => {
    expect(() => parseLibro('BrotherBags = {}')).toThrow(LibroError);
  });

  it('parses realistic game scan levels and stock places in both accepted ladder forms', () => {
    const libro = parseLibro(`LibroDeSubastaDB = { ["escaneo"] = { ["t"] = 200, ["pj"] = "Ana-R", ["items"] = {
      ["100"] = { ["t"] = 190, ["min"] = 15, ["q"] = 8, ["mias"] = 2, ["e"] = { { 15, 3 }, { ["price"] = 18, ["qty"] = 5 } } },
    } }, ["stock"] = { ["Ana-R"] = { ["t"] = 180, ["bolsas"] = { ["100"] = 2 }, ["banco"] = { ["100"] = 3 }, ["correo"] = {}, ["subasta"] = { ["100"] = 4 } } } }`);
    expect(libro.escaneo?.items['100']?.e).toEqual([{ precio: 15, cant: 3 }, { precio: 18, cant: 5 }]);
    expect(stockTotals(libro.stock).get(100)).toEqual({ total: 9, bolsas: 2, banco: 3, correo: 0, subasta: 4, pjs: ['Ana-R'] });
  });

  it('parses vendor readings and ignores invalid entries', () => {
    const libro = parseLibro(`LibroDeSubastaDB = { ["mercader"] = {
      ["159"] = { ["p"] = 92, ["q"] = 20, ["t"] = 200, ["npc"] = "Emrul", ["pj"] = "Ana-R" },
      ["2688"] = { ["p"] = 0, ["q"] = 1, ["t"] = 200, ["pj"] = "Ana-R" },
      ["bad"] = { ["p"] = 10, ["q"] = 1, ["t"] = 200, ["pj"] = "Ana-R" },
      ["2689"] = "invalid",
    } }`);
    expect(libro.mercader).toEqual({ 159: { p: 92, q: 20, t: 200, npc: 'Emrul', pj: 'Ana-R' } });
  });
});

describe('mergeLibro', () => {
  const real = () => parseLibro(REAL);

  it('importing the same file twice adds nothing', () => {
    const first = mergeLibro(emptyLibro(), real());
    expect(first.added.ventas).toBe(2);
    const second = mergeLibro(first.libro, real());
    expect(second.libro.ventas).toHaveLength(2);
    expect(second.libro.publicadas).toHaveLength(1);
    expect(Object.values(second.added).every((n) => n === 0)).toBe(true);
  });

  it('a newer file adds only the new entries, including sales that share t', () => {
    const stored = mergeLibro(emptyLibro(), real()).libro;
    const newer = real();
    newer.ventas.push(
      { pj: 'Shacrom-Tocaeggs', id: 2680, cant: 10, bruto: 1000, comision: 50, neto: 950, t: 1796800000 },
      { pj: 'Shacrom-Tocaeggs', id: 2681, cant: 10, bruto: 1000, comision: 50, neto: 950, t: 1796800000 }
    );
    const merged = mergeLibro(stored, newer);
    expect(merged.added.ventas).toBe(2);
    expect(merged.libro.ventas).toHaveLength(4);
  });

  it('keeps identical entries inside one file, once', () => {
    const file = real();
    const twin = { ...file.ventas[1]! };
    file.ventas.push(twin);
    const once = mergeLibro(emptyLibro(), file).libro;
    expect(once.ventas).toHaveLength(3);
    expect(mergeLibro(once, file).libro.ventas).toHaveLength(3);
  });

  it('an emptied file (/libro borrar confirmar) never removes stored history', () => {
    const stored = mergeLibro(emptyLibro(), real()).libro;
    const merged = mergeLibro(stored, parseLibro(EMPTY_FILE));
    expect(merged.libro.ventas).toHaveLength(2);
    expect(merged.libro.publicadas).toHaveLength(1);
    expect(merged.libro.nombres['Mineral de cobre']).toBe(2770);
  });

  it('builds the key from list, pj, t, id, cant and money', () => {
    const v = real().ventas[0]!;
    expect(entryKey('ventas', v)).toBe('ventas|Shacrom-Tocaeggs|1796752897|274971|280|255764');
    const p = real().publicadas[0]!;
    expect(entryKey('publicadas', p)).toBe('publicadas|Shacrom-Tocaeggs|1796755162|3858|3|959');
  });

  it('merges mercader readings by item and keeps the newest timestamp', () => {
    const stored = emptyLibro();
    stored.mercader['159'] = { p: 50, q: 10, t: 100, npc: 'Viejo', pj: 'A-R' };
    stored.mercader['1179'] = { p: 40, q: 10, t: 150, pj: 'A-R' };
    const incoming = emptyLibro();
    incoming.mercader['159'] = { p: 200, q: 10, t: 200, npc: 'Nuevo', pj: 'B-R' };
    incoming.mercader['1179'] = { p: 10, q: 10, t: 120, pj: 'B-R' };
    incoming.mercader['2688'] = { p: 75, q: 3, t: 180, npc: 'Nuevo', pj: 'B-R' };
    expect(mergeLibro(stored, incoming).libro.mercader).toEqual({
      '159': { p: 200, q: 10, t: 200, npc: 'Nuevo', pj: 'B-R' },
      '1179': { p: 40, q: 10, t: 150, pj: 'A-R' },
      '2688': { p: 75, q: 3, t: 180, npc: 'Nuevo', pj: 'B-R' },
    });
  });
});

describe('ids and backups', () => {
  it('resolves a missing id from nombres, then the app names', () => {
    const app = appNameIndex({ '2680': { es: 'Salchicha especiada' } });
    expect(resolveId({ id: 7 }, {}, app)).toBe(7);
    expect(resolveId({ nombre: 'Pan' }, { Pan: 4540 }, app)).toBe(4540);
    expect(resolveId({ nombre: 'Salchicha especiada' }, {}, app)).toBe(2680);
    expect(resolveId({ nombre: 'Nada' }, {}, app)).toBeUndefined();
  });

  it('exports the whole history as a JSON backup', () => {
    const libro: Libro = mergeLibro(emptyLibro(), parseLibro(REAL)).libro;
    const backup = JSON.parse(exportLibro(libro, 0));
    expect(backup).toEqual({ libroDeSubasta: libro, exportado: new Date(0).toISOString(), version: 1 });
  });
});

describe('sale time', () => {
  it('reads tventa when the addon recorded it', () => {
    const libro = parseLibro(
      'LibroDeSubastaDB = { ["ventas"] = { { ["pj"]="A", ["id"]=7, ["cant"]=1, ["bruto"]=10, ["comision"]=1, ["tventa"]=100, ["t"]=3700 }, { ["pj"]="A", ["id"]=7, ["cant"]=1, ["bruto"]=10, ["comision"]=1, ["t"]=50 } } }'
    );
    expect(libro.ventas[0]?.tventa).toBe(100);
    expect(libro.ventas[1]).not.toHaveProperty('tventa');
  });
});

describe('uid', () => {
  const sale = (uid: string | null, t = 100) =>
    `{ ["pj"] = "Ana-X", ["t"] = ${t}, ["nombre"] = "Pan", ["cant"] = 2, ["bruto"] = 100, ["comision"] = 5, ["neto"] = 95${
      uid ? `, ["uid"] = "${uid}"` : ''
    } }`;
  const file = (...sales: string[]) => `LibroDeSubastaDB = { ["ventas"] = { ${sales.join(', ')} } }`;

  it('reads the uid of an entry', () => {
    expect(parseLibro(file(sale('Ana-X:100:1'))).ventas[0]?.uid).toBe('Ana-X:100:1');
  });

  it('keeps two sales with the same fields but different uids', () => {
    const libro = parseLibro(file(sale('Ana-X:100:1'), sale('Ana-X:100:2')));
    expect(libro.ventas).toHaveLength(2);
    const again = mergeLibro(libro, parseLibro(file(sale('Ana-X:100:2'), sale('Ana-X:100:3'))));
    expect(again.libro.ventas).toHaveLength(3);
    expect(again.added.ventas).toBe(1);
  });

  it('a known uid is never added twice, even if other fields changed', () => {
    const stored = parseLibro(file(sale('Ana-X:100:1')));
    const changed = parseLibro(file(sale('Ana-X:100:1', 105)));
    expect(mergeLibro(stored, changed).added.ventas).toBe(0);
  });

  it('an entry stored without uid matches the same entry now carrying one', () => {
    const stored = parseLibro(file(sale(null)));
    expect(mergeLibro(stored, parseLibro(file(sale('Ana-X:100:1')))).added.ventas).toBe(0);
  });
});
