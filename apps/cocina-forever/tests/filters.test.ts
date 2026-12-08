import { describe, expect, it } from 'vitest';
import { DEFAULT_STATE, clearFilters, filtersActive } from '../src/ui/store.js';

describe('recipe filters', () => {
  it('are both on by default and active when either checkbox is on', () => {
    expect(DEFAULT_STATE.onlyKnown).toBe(true);
    expect(DEFAULT_STATE.hideLosing).toBe(true);
    expect(filtersActive(DEFAULT_STATE)).toBe(true);
    expect(filtersActive({ onlyKnown: false, hideLosing: false })).toBe(false);
    expect(filtersActive({ onlyKnown: true, hideLosing: false })).toBe(true);
    expect(filtersActive({ onlyKnown: false, hideLosing: true })).toBe(true);
  });

  it('«Ver todo» turns both filters off and keeps the sort', () => {
    const state = structuredClone({ ...DEFAULT_STATE, onlyKnown: true, hideLosing: true, sort: { key: 'name' as const, dir: 1 as const } });
    clearFilters(state);
    expect(state.onlyKnown).toBe(false);
    expect(state.hideLosing).toBe(false);
    expect(state.sort).toEqual({ key: 'name', dir: 1 });
    expect(filtersActive(state)).toBe(false);
  });
});
