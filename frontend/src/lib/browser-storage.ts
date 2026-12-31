export type BrowserStorageArea = 'local' | 'session';

/**
 * Safely resolve `localStorage` or `sessionStorage`. Accessing the property
 * itself can throw `SecurityError` in privacy-hardened browsers.
 */
export function getBrowserStorage(area: BrowserStorageArea): Storage | null {
  try {
    const key = area === 'local' ? 'localStorage' : 'sessionStorage';
    const storage =
      typeof window !== 'undefined' && key in window
        ? window[key]
        : key in globalThis
          ? (globalThis as Record<string, unknown>)[key]
          : null;
    return storage && typeof (storage as Storage).getItem === 'function'
      ? (storage as Storage)
      : null;
  } catch {
    return null;
  }
}

export function readStorage(area: BrowserStorageArea, key: string): string | null {
  try {
    return getBrowserStorage(area)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStorage(area: BrowserStorageArea, key: string, value: string): boolean {
  try {
    const storage = getBrowserStorage(area);
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorage(area: BrowserStorageArea, key: string): boolean {
  try {
    const storage = getBrowserStorage(area);
    if (!storage) return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
