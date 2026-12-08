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
});
