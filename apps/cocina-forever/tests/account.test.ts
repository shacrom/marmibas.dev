import { describe, expect, it } from 'vitest';
import { parseSettings } from '../server/settings.js';
import { applySettings, latestCharacter, pcDataTime, settingsFromState, staleWarning, STALE_SECONDS, type SyncedData } from '../src/ui/account.js';
import { DEFAULT_STATE } from '../src/ui/store.js';

const NOW = 1_800_000_000;

function synced(extra: Partial<SyncedData> = {}): SyncedData {
  return {
    lastUpload: { at: NOW - 60, host: 'mac' },
    recipes: {
      Ana: { account: 'A', realm: 'R', mtime: NOW - 500, syncedAt: NOW - 60, known: [{ product: 2680, min: 1, max: 1 }] },
      Bea: { account: 'A', realm: 'R', mtime: NOW - 100, syncedAt: NOW - 60, known: [] },
    },
    libro: null,
    settings: null,
    settingsAt: 0,
    updatedAt: NOW - 60,
    ...extra,
  };
}

describe('page settings ↔ server', () => {
  it('the page omits legacy vendor overrides and the server normalizes them away', () => {
    const state = { ...structuredClone(DEFAULT_STATE), budgetGold: 12.5, vendorOverrides: { '2678': 10 } };
    const s = settingsFromState(state, 'PvP Alliance');
    expect(s).not.toHaveProperty('vendorOverrides');
    expect(parseSettings({ ...JSON.parse(JSON.stringify(s)), vendorOverrides: { invalid: 'ignored' } })).toMatchObject({ vendorOverrides: {} });
  });

  it('validates planner hours from 0.25 to 24', () => {
    const s = settingsFromState(structuredClone(DEFAULT_STATE), null);
    expect(parseSettings({ ...s, planHours: 0.25 }).planHours).toBe(0.25);
    expect(parseSettings({ ...s, planHours: 24 }).planHours).toBe(24);
    expect(() => parseSettings({ ...s, planHours: 0.2 })).toThrow();
    expect(() => parseSettings({ ...s, planHours: 25 })).toThrow();
  });

  it('applies saved settings and says when the auction house changed', () => {
    const state = structuredClone(DEFAULT_STATE);
    expect(settingsFromState(state, null)).not.toHaveProperty('talent');
    const saved = { ...settingsFromState(state, null), talent: 20, faction: 'horde' as const, character: 'Ana', vendorOverrides: { '159': 200 } };
    state.region = 'us';
    state.ruleset = 'blackwater';
    expect(applySettings(state, saved)).toBe(true);
    expect(state).toMatchObject({ region: 'eu', ruleset: 'pvp', faction: 'alliance' });
    expect(state).not.toHaveProperty('talent');
    expect(state.character).toBe('Ana');
    expect(state.vendorOverrides).toEqual({});
    expect(applySettings(state, saved)).toBe(false);
  });
});

describe('synced data helpers', () => {
  it('latest character and PC data time', () => {
    expect(latestCharacter(synced())).toBe('Bea');
    expect(pcDataTime(synced())).toBe(NOW - 100);
    expect(latestCharacter(synced({ recipes: {} }))).toBeNull();
  });

  it('warns when the PC never uploaded or has been silent for a day', () => {
    expect(staleWarning(synced(), NOW)).toBeNull();
    expect(staleWarning(synced({ lastUpload: null }), NOW)).toContain('todavía no ha subido');
    expect(staleWarning(synced({ lastUpload: { at: NOW - STALE_SECONDS - 1, host: 'mac' } }), NOW)).toContain('más de un día');
  });
});
