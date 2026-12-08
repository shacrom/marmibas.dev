import { describe, expect, it } from 'vitest';
import { markTutorialSeen, tutorialSeen } from '../src/ui/tutorial.js';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('tutorial first-visit flag', () => {
  it('is unseen on a first visit and seen after dismissal', () => {
    const storage = memoryStorage();
    expect(tutorialSeen(storage)).toBe(false);
    markTutorialSeen(storage);
    expect(tutorialSeen(storage)).toBe(true);
  });

  it('counts as seen when storage is missing or throws, so it never reopens on every visit', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(tutorialSeen(null)).toBe(true);
    expect(tutorialSeen(broken)).toBe(true);
    expect(() => markTutorialSeen(broken)).not.toThrow();
    expect(() => markTutorialSeen(null)).not.toThrow();
  });
});
