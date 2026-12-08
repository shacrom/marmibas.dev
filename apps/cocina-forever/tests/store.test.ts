import { afterEach, describe, expect, it } from 'vitest';
import { loadState } from '../src/ui/store.js';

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
    expect(JSON.parse(storage.data.get('cocina-forever:v1') ?? '{}')).toEqual({ character: 'Thrall' });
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
  });
});
