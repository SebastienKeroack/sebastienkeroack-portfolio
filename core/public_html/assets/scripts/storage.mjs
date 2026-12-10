// # Native gap: Browser storage can be blocked or full even when its API exists.

// Releases before the consent controls used these keys for contact drafts.
export const draftKeys = {
  subject: 'undefined-store-subject',
  message: 'undefined-store-message',
};

export function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function write(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function remove(...keys) {
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Storage may have been disabled since the last visit.
  }
}

export function clearDrafts() {
  remove(...Object.values(draftKeys));
}
