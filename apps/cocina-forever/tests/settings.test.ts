import { describe, expect, it } from 'vitest';
import { DEFAULT_OWNER_SETTINGS, parseSettings } from '../server/settings.js';

describe('settings compatibility', () => {
  it('accepts settings saved before favourites existed and defaults to none', () => {
    const { favourites: _favourites, ...legacy } = DEFAULT_OWNER_SETTINGS;
    expect(parseSettings(legacy)).toEqual({ ...DEFAULT_OWNER_SETTINGS, favourites: [] });
  });

  it('validates and deduplicates favourite recipe ids', () => {
    expect(parseSettings({ ...DEFAULT_OWNER_SETTINGS, favourites: [123, 123, 456] }).favourites).toEqual([123, 456]);
    expect(() => parseSettings({ ...DEFAULT_OWNER_SETTINGS, favourites: ['123'] })).toThrow(/favourites/);
  });
});
