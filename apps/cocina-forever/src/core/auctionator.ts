/**
 * Auctionator shopping-list import text.
 *
 * Format: `List name^"Exact name";;;;;;;;;;;#;;QTY^"Other";;;;;;;;;;;#;;QTY`
 * Each search has 14 `;`-separated fields: the quoted exact name, 10 empty fields, `#`,
 * one empty field and the quantity. The text must not contain commas: Auctionator would
 * read it as a TSM group list and fail with "IMPORT ERROR".
 */

export const LIST_NAME = 'Cocina Forever';
export const FIELDS_PER_SEARCH = 14;

/** Removes the characters that would break the import (`,` `^` `;` `"`). */
export function cleanName(name: string): string {
  return name.replace(/[,^;"]/g, '').replace(/\s+/g, ' ').trim();
}

export function searchTerm(name: string, quantity: number): string {
  const fields = [`"${cleanName(name)}"`, ...Array<string>(10).fill(''), '#', '', String(Math.max(1, Math.round(quantity)))];
  return fields.join(';');
}

export function auctionatorList(items: { name: string; quantity: number }[], listName = LIST_NAME): string {
  const terms = items.filter((i) => i.quantity > 0 && cleanName(i.name)).map((i) => searchTerm(i.name, i.quantity));
  return [cleanName(listName), ...terms].join('^');
}
