import { describe, expect, it } from 'vitest';
import { auctionatorList, cleanName, FIELDS_PER_SEARCH, searchTerm } from '../src/core/auctionator.js';

describe('Auctionator export', () => {
  it('builds the exact import format', () => {
    expect(auctionatorList([{ name: 'Carne de raptor', quantity: 20 }])).toBe(
      'Cocina Forever^"Carne de raptor";;;;;;;;;;;#;;20'
    );
  });

  it('has 14 fields per search and no commas', () => {
    const text = auctionatorList([
      { name: 'Especias calmantes', quantity: 5 },
      { name: 'Raro, con coma', quantity: 3 },
      { name: 'Horno de hierro', quantity: 1 },
    ]);
    expect(text).not.toContain(',');
    const [list, ...terms] = text.split('^');
    expect(list).toBe('Cocina Forever');
    expect(terms).toHaveLength(3);
    for (const term of terms) {
      const fields = term.split(';');
      expect(fields).toHaveLength(FIELDS_PER_SEARCH);
      expect(fields[0]).toMatch(/^".+"$/);
      expect(fields.slice(1, 11).every((f) => f === '')).toBe(true);
      expect(fields[11]).toBe('#');
      expect(fields[12]).toBe('');
      expect(fields[13]).toMatch(/^\d+$/);
    }
  });

  it('cleans characters that break the import and skips empty quantities', () => {
    expect(cleanName('A,b^c;d"e')).toBe('Abcde');
    expect(searchTerm('X', 2.6).endsWith(';3')).toBe(true);
    expect(auctionatorList([{ name: 'X', quantity: 0 }])).toBe('Cocina Forever');
  });
});
