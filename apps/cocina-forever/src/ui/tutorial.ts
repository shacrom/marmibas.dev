/** "❓ Cómo se usa" dialog: opens by itself on the first visit, then only from its button. */

const SEEN_KEY = 'cocina-forever:tutorial-seen';

type FlagStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function tutorialSeen(storage: FlagStorage | null): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(SEEN_KEY) === '1';
  } catch {
    // Blocked storage: never nag on every visit.
    return true;
  }
}

export function markTutorialSeen(storage: FlagStorage | null): void {
  try {
    storage?.setItem(SEEN_KEY, '1');
  } catch {
    // Ignore.
  }
}

export function setupTutorial(dialog: HTMLDialogElement, openButton: HTMLElement, storage: FlagStorage | null): void {
  openButton.addEventListener('click', () => dialog.showModal());
  dialog.addEventListener('close', () => markTutorialSeen(storage));
  // Click on the backdrop (outside the card) closes it.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  if (!tutorialSeen(storage)) dialog.showModal();
}

/** `localStorage`, or null where reading the property itself throws (blocked site data). */
export function safeLocalStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
