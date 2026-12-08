import { describe, expect, it } from 'vitest';
import { LuaParseError, MAX_TABLE_DEPTH, parseLua } from '../src/core/lua.js';

describe('parseLua', () => {
  it('reads strings, numbers, booleans, nil and nested tables', () => {
    const g = parseLua(`
      -- comment
      Foo = { ["a"] = "x\\"y\\n", b = 12, [3] = -4.5e1, ok = true, no = false, gone = nil, hex = 0x1F }
      Bar = "plain" ; Baz = 'single'
      --[[ long
      comment ]]
      Long = [==[a]]b]==]
    `);
    expect(g.Foo).toEqual({ a: 'x"y\n', b: 12, '3': -45, ok: true, no: false, hex: 31 });
    expect(g.Bar).toBe('plain');
    expect(g.Baz).toBe('single');
    expect(g.Long).toBe('a]]b');
  });

  it('turns unkeyed entries into arrays and keeps mixed tables as objects', () => {
    const g = parseLua('T = { "a", "b", -- [2]\n "c", } M = { "a", x = 1 }');
    expect(g.T).toEqual(['a', 'b', 'c']);
    expect(g.M).toEqual({ '1': 'a', x: 1 });
  });

  it('decodes decimal escapes and keeps UTF-8 text', () => {
    expect(parseLua('S = "\\65\\066 ñ"').S).toBe('AB ñ');
  });

  it('rejects code it does not understand', () => {
    expect(() => parseLua('X = os.exit()')).toThrow(LuaParseError);
    expect(() => parseLua('X = { 1, 2')).toThrow(LuaParseError);
  });
});

describe('nesting limit', () => {
  it('accepts deep-enough tables and refuses absurd nesting with a clear error', () => {
    const nested = (n: number) => `X = ${'{'.repeat(n)}${'}'.repeat(n)}`;
    expect(() => parseLua(nested(MAX_TABLE_DEPTH))).not.toThrow();
    expect(() => parseLua(nested(MAX_TABLE_DEPTH + 1))).toThrow(LuaParseError);
    expect(() => parseLua(nested(200_000))).toThrow(/anidadas demasiado profundas/);
  });
});
