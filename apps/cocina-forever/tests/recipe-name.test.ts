import { describe, expect, it } from 'vitest';
import { recipeItemName } from '../src/core/recipe-name.js';

describe('recipeItemName', () => {
  it('lowercases the first letter of the Spanish dish name', () => {
    expect(recipeItemName('Pastel de hígado de Dentosangre')).toBe('Receta: pastel de hígado de Dentosangre');
  });
});
