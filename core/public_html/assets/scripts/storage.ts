// # Native gap: Browser storage can be blocked or full even when its API exists.

// Releases before the consent controls used these keys for contact drafts.
export const draftKeys = {
  subject: 'undefined-store-subject',
  message: 'undefined-store-message',
} as const;

export type DraftFieldName = keyof typeof draftKeys;

export function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function write(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function remove(...keys: readonly string[]): void {
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Storage may have been disabled since the last visit.
  }
}

export function clearDrafts(): void {
  remove(...Object.values(draftKeys));
}
