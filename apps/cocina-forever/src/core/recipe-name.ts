/** Spanish label for an item that teaches a dish. */
export function recipeItemName(dishNameEs: string): string {
  return `Receta: ${dishNameEs.length ? dishNameEs[0]!.toLowerCase() + dishNameEs.slice(1) : dishNameEs}`;
}
