/**
 * Minimal reader for WoW SavedVariables files (a series of `Name = value` Lua assignments).
 *
 * Supports strings ("..." and '...' with escapes, [[long]] strings), numbers (decimal, hex,
 * exponent, negative), true/false/nil, tables with `[key] = value`, `name = value` and
 * unkeyed entries, `,`/`;` separators and `--` comments. It never executes anything.
 *
 * Tables become a JS array when they only hold consecutive keys 1..n, otherwise a plain
 * object (numeric keys become their string form; unkeyed entries continue 1, 2, 3...).
 */

export type LuaValue = string | number | boolean | null | LuaValue[] | { [key: string]: LuaValue };
export type LuaTable = LuaValue[] | { [key: string]: LuaValue };

export class LuaParseError extends Error {}

export function parseLua(source: string): Record<string, LuaValue> {
  const p = new Parser(source);
  const globals: Record<string, LuaValue> = {};
  p.skip();
  while (!p.done()) {
    const name = p.identifier();
    p.skip();
    p.expect('=');
    globals[name] = p.value();
    p.skip();
    if (p.peek() === ';') {
      p.pos++;
      p.skip();
    }
  }
  return globals;
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  a: '\x07',
  b: '\b',
  f: '\f',
  v: '\v',
  '\\': '\\',
  '"': '"',
  "'": "'",
  '\n': '\n',
};

/** Deepest table nesting accepted; addon files use well under 10 levels. */
export const MAX_TABLE_DEPTH = 64;

class Parser {
  pos = 0;
  depth = 0;
  constructor(private readonly src: string) {}

  done(): boolean {
    return this.pos >= this.src.length;
  }

  peek(offset = 0): string {
    return this.src[this.pos + offset] ?? '';
  }

  fail(message: string): never {
    const line = this.src.slice(0, this.pos).split('\n').length;
    throw new LuaParseError(`${message} (línea ${line})`);
  }

  expect(ch: string): void {
    if (this.peek() !== ch) this.fail(`Se esperaba "${ch}"`);
    this.pos++;
  }

  /** Skips whitespace and comments. */
  skip(): void {
    for (;;) {
      const ch = this.peek();
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '﻿') {
        this.pos++;
      } else if (ch === '-' && this.peek(1) === '-') {
        this.pos += 2;
        const level = this.longBracketLevel();
        if (level >= 0) {
          this.longString(level);
        } else {
          while (!this.done() && this.peek() !== '\n') this.pos++;
        }
      } else {
        return;
      }
    }
  }

  identifier(): string {
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.src.slice(this.pos, this.pos + 256));
    if (!m) this.fail('Se esperaba un nombre');
    this.pos += m[0].length;
    return m[0];
  }

  /** Returns the level of a `[==[` opener at the cursor, or -1. Does not move. */
  longBracketLevel(): number {
    if (this.peek() !== '[') return -1;
    let i = 1;
    while (this.peek(i) === '=') i++;
    return this.peek(i) === '[' ? i - 1 : -1;
  }

  longString(level: number): string {
    this.pos += level + 2;
    const close = `]${'='.repeat(level)}]`;
    const end = this.src.indexOf(close, this.pos);
    if (end < 0) this.fail('Cadena larga sin cerrar');
    let text = this.src.slice(this.pos, end);
    if (text.startsWith('\r\n')) text = text.slice(2);
    else if (text.startsWith('\n')) text = text.slice(1);
    this.pos = end + close.length;
    return text;
  }

  string(): string {
    const quote = this.peek();
    this.pos++;
    let out = '';
    for (;;) {
      if (this.done()) this.fail('Cadena sin cerrar');
      const ch = this.src[this.pos++] as string;
      if (ch === quote) return out;
      if (ch === '\n') this.fail('Salto de línea dentro de una cadena');
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const esc = this.src[this.pos++] ?? '';
      if (esc in ESCAPES) {
        out += ESCAPES[esc];
      } else if (/[0-9]/.test(esc)) {
        let digits = esc;
        while (digits.length < 3 && /[0-9]/.test(this.peek())) digits += this.src[this.pos++];
        out += String.fromCharCode(Number(digits));
      } else if (esc === 'x') {
        const hex = this.src.slice(this.pos, this.pos + 2);
        this.pos += 2;
        out += String.fromCharCode(parseInt(hex, 16));
      } else if (esc === 'z') {
        while (/\s/.test(this.peek())) this.pos++;
      } else {
        out += esc;
      }
    }
  }

  number(): number {
    const m = /^-?(0[xX][0-9a-fA-F]+|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(
      this.src.slice(this.pos, this.pos + 64)
    );
    if (!m) this.fail('Número no válido');
    this.pos += m[0].length;
    const text = m[0];
    const negative = text.startsWith('-');
    const body = negative ? text.slice(1) : text;
    const value = /^0[xX]/.test(body) ? parseInt(body, 16) : Number(body);
    return negative ? -value : value;
  }

  value(): LuaValue {
    this.skip();
    const ch = this.peek();
    if (ch === '"' || ch === "'") return this.string();
    if (ch === '{') return this.table();
    if (ch === '[') {
      const level = this.longBracketLevel();
      if (level >= 0) return this.longString(level);
    }
    if (ch === '-' || ch === '.' || /[0-9]/.test(ch)) return this.number();
    if (/[A-Za-z_]/.test(ch)) {
      const word = this.identifier();
      if (word === 'true') return true;
      if (word === 'false') return false;
      if (word === 'nil') return null;
      this.fail(`Valor no admitido: ${word}`);
    }
    return this.fail('Se esperaba un valor');
  }

  table(): LuaTable {
    this.expect('{');
    if (++this.depth > MAX_TABLE_DEPTH) this.fail(`Tablas anidadas demasiado profundas (máx. ${MAX_TABLE_DEPTH})`);
    const entries: [string | number, LuaValue][] = [];
    let nextIndex = 1;
    for (;;) {
      this.skip();
      if (this.peek() === '}') {
        this.pos++;
        break;
      }
      let key: string | number;
      if (this.peek() === '[' && this.longBracketLevel() < 0) {
        this.pos++;
        const k = this.value();
        this.skip();
        this.expect(']');
        this.skip();
        this.expect('=');
        if (typeof k !== 'string' && typeof k !== 'number') this.fail('Clave de tabla no admitida');
        key = k;
      } else if (/[A-Za-z_]/.test(this.peek()) && this.isNamedKey()) {
        key = this.identifier();
        this.skip();
        this.expect('=');
      } else {
        key = nextIndex++;
      }
      const v = this.value();
      if (v !== null) entries.push([key, v]);
      this.skip();
      const sep = this.peek();
      if (sep === ',' || sep === ';') this.pos++;
      else if (sep !== '}') this.fail('Se esperaba "," o "}"');
    }
    this.depth--;
    return toJs(entries);
  }

  /** True when an identifier at the cursor is followed by `=` (and not `==`). */
  isNamedKey(): boolean {
    const m = /^[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/.exec(this.src.slice(this.pos, this.pos + 300));
    if (!m) return false;
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(m[0])?.[0];
    return word !== 'true' && word !== 'false' && word !== 'nil';
  }
}

function toJs(entries: [string | number, LuaValue][]): LuaTable {
  const isArray = entries.every(([k], i) => k === i + 1);
  if (isArray) return entries.map(([, v]) => v);
  const obj: { [key: string]: LuaValue } = {};
  for (const [k, v] of entries) obj[String(k)] = v;
  return obj;
}

/** Iterates the values of a Lua table regardless of its JS shape. */
export function tableValues(t: LuaValue | undefined): LuaValue[] {
  if (Array.isArray(t)) return t;
  if (t && typeof t === 'object') return Object.values(t);
  return [];
}

/** Iterates [key, value] pairs of a Lua table (array keys are 1-based strings). */
export function tableEntries(t: LuaValue | undefined): [string, LuaValue][] {
  if (Array.isArray(t)) return t.map((v, i) => [String(i + 1), v]);
  if (t && typeof t === 'object') return Object.entries(t);
  return [];
}
