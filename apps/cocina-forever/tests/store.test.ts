import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_STATE, loadState, saveState, setTicked, tickedFor } from '../src/ui/store.js';

function memoryStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    data,
  };
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe('loadState', () => {
  it('drops stored bag contents from the retired BagBrother support and keeps the rest', () => {
    const storage = memoryStorage({
      'cocina-forever:v1': JSON.stringify({ character: 'Thrall', bags: [{ owner: 'Thrall', items: { 1: 5 } }] }),
    });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    const state = loadState();
    expect(state.character).toBe('Thrall');
    expect(state).not.toHaveProperty('bags');
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}')).toEqual({ character: 'Thrall', onlyKnown: true, hideLosing: true, filtersDefaultOn: true });
  });

  it('defaults Tanda mínima to 20 and keeps a stored one', () => {
    expect(DEFAULT_STATE.minBatch).toBe(20);
    const storage = memoryStorage({ 'cocina-forever:v1': JSON.stringify({ talent: 30 }) });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    const legacy = loadState();
    expect(legacy.minBatch).toBe(20);
    expect(legacy).not.toHaveProperty('talent');
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}')).not.toHaveProperty('talent');
    (globalThis as { localStorage?: unknown }).localStorage = memoryStorage({ 'cocina-forever:v1': JSON.stringify({ minBatch: 50 }) });
    expect(loadState().minBatch).toBe(50);
  });

  it('migrates the old fixed Máx. recetas/plato of 200 to no manual cap, once', () => {
    const storage = memoryStorage({ 'cocina-forever:v1': JSON.stringify({ maxPerDish: 200 }) });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    expect(loadState()).toMatchObject({ maxPerDish: null, budgetGold: null });
    // A cap of 200 chosen after the migration (budgetGold present) is kept.
    storage.data.set('cocina-forever:v1', JSON.stringify({ maxPerDish: 200, budgetGold: null }));
    expect(loadState().maxPerDish).toBe(200);
    storage.data.set('cocina-forever:v1', JSON.stringify({ maxPerDish: 50 }));
    expect(loadState().maxPerDish).toBe(50);
  });

  it('falls back to the default sort when the stored key was the removed Existencias column', () => {
    const storage = memoryStorage({ 'cocina-forever:v1': JSON.stringify({ sort: { key: 'days', dir: 1 } }) });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    expect(loadState().sort).toEqual({ key: 'profit', dir: -1 });
    storage.data.set('cocina-forever:v1', JSON.stringify({ sort: { key: 'name', dir: 1 } }));
    expect(loadState().sort).toEqual({ key: 'name', dir: 1 });
    storage.data.set('cocina-forever:v1', JSON.stringify({ sort: { key: 'total', dir: -1 } }));
    expect(loadState().sort).toEqual({ key: 'total', dir: -1 });
  });

  it('ignores and removes the retired quantityView preference while keeping the saved plan', () => {
    const storage = memoryStorage({ 'cocina-forever:v1': JSON.stringify({ quantityView: true, plan: { '10': 300 } }) });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    const state = loadState();
    expect(state.plan).toEqual({ '10': 300 });
    expect(state).not.toHaveProperty('quantityView');
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}')).not.toHaveProperty('quantityView');
  });

  it('ignores legacy vendor prices without validating them and never saves them again', () => {
    const storage = memoryStorage({
      'cocina-forever:v1': JSON.stringify({ vendorOverrides: 'old invalid value', plan: { '10': 300 } }),
    });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    const state = loadState();
    expect(state.plan).toEqual({ '10': 300 });
    expect(state.vendorOverrides).toEqual({});
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}')).not.toHaveProperty('vendorOverrides');

    saveState({ ...state, vendorOverrides: { '10': 999 } });
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}')).not.toHaveProperty('vendorOverrides');
  });

  it('migrates the former Ventas/día sort key to own sales', () => {
    const storage = memoryStorage({ 'cocina-forever:v1': JSON.stringify({ sort: { key: 'spd', dir: 1 } }) });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    expect(loadState().sort).toEqual({ key: 'ownSales', dir: 1 });
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}').sort).toEqual({ key: 'ownSales', dir: 1 });
  });

  it('forces the auction market to EU PvP Alliance when loading old saved choices', () => {
    (globalThis as { localStorage?: unknown }).localStorage = memoryStorage({
      'cocina-forever:v1': JSON.stringify({ region: 'us', ruleset: 'blackwater', faction: 'horde' }),
    });
    expect(loadState()).toMatchObject({ region: 'eu', ruleset: 'pvp', faction: 'alliance' });
  });

  it('starts both recipe filters on for a new visitor', () => {
    (globalThis as { localStorage?: unknown }).localStorage = memoryStorage({});
    expect(loadState()).toMatchObject({ onlyKnown: true, hideLosing: true });
  });

  it('turns both recipe filters on once for a visitor saved with the old off default, then keeps their choice', () => {
    const storage = memoryStorage({ 'cocina-forever:v1': JSON.stringify({ character: 'Thrall', onlyKnown: false, hideLosing: false }) });
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    const migrated = loadState();
    expect(migrated).toMatchObject({ character: 'Thrall', onlyKnown: true, hideLosing: true });
    // The migration is persisted right away, so a reload before any change keeps it.
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}')).toMatchObject({ onlyKnown: true, hideLosing: true, filtersDefaultOn: true });
    // After the migration the owner's own choice (e.g. «Ver todo») is respected.
    saveState({ ...migrated, onlyKnown: false, hideLosing: false });
    expect(loadState()).toMatchObject({ onlyKnown: false, hideLosing: false });
  });
});

describe('shopping ticks', () => {
  it('start unticked and are kept per character', () => {
    const state = structuredClone(DEFAULT_STATE);
    expect(tickedFor(state).size).toBe(0);
    setTicked(state, [100, 200], true);
    expect([...tickedFor(state)]).toEqual([100, 200]);
    setTicked(state, [100], false);
    expect([...tickedFor(state)]).toEqual([200]);
    state.character = 'Otro';
    expect(tickedFor(state).size).toBe(0);
    setTicked(state, [300], true);
    expect(state.ticks).toEqual({ [DEFAULT_STATE.character]: [200], Otro: [300] });
  });

  it('loads stored ticks and ignores malformed ones', () => {
    (globalThis as { localStorage?: unknown }).localStorage = memoryStorage({
      'cocina-forever:v1': JSON.stringify({ character: 'Pj', ticks: { Pj: [5, 'x', 6] } }),
    });
    expect([...tickedFor(loadState())]).toEqual([5, 6]);
    (globalThis as { localStorage?: unknown }).localStorage = memoryStorage({
      'cocina-forever:v1': JSON.stringify({ ticks: 'oops' }),
    });
    expect(loadState().ticks).toEqual({});
  });
});
