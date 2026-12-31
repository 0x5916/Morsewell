import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getBrowserStorage,
  readStorage,
  removeStorage,
  writeStorage,
  type BrowserStorageArea
} from './browser-storage';

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    }
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('browser-storage', () => {
  it.each<BrowserStorageArea>(['local', 'session'])(
    'round-trips read, write, and remove for %s storage',
    (area) => {
      const globalKey = area === 'local' ? 'localStorage' : 'sessionStorage';
      vi.stubGlobal(globalKey, makeMemoryStorage());

      expect(getBrowserStorage(area)).not.toBeNull();
      expect(readStorage(area, 'k')).toBeNull();
      expect(writeStorage(area, 'k', 'v')).toBe(true);
      expect(readStorage(area, 'k')).toBe('v');
      expect(removeStorage(area, 'k')).toBe(true);
      expect(readStorage(area, 'k')).toBeNull();
    }
  );

  it('returns null/false without throwing when storage methods fail', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      }
    };
    vi.stubGlobal('localStorage', blocked);
    vi.stubGlobal('sessionStorage', blocked);

    expect(readStorage('local', 'k')).toBeNull();
    expect(writeStorage('local', 'k', 'v')).toBe(false);
    expect(removeStorage('local', 'k')).toBe(false);
    expect(readStorage('session', 'k')).toBeNull();
    expect(writeStorage('session', 'k', 'v')).toBe(false);
    expect(removeStorage('session', 'k')).toBe(false);
  });

  it('returns null/false without throwing when the storage getter throws SecurityError', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage denied', 'SecurityError');
      }
    });
    try {
      expect(getBrowserStorage('local')).toBeNull();
      expect(readStorage('local', 'k')).toBeNull();
      expect(writeStorage('local', 'k', 'v')).toBe(false);
      expect(removeStorage('local', 'k')).toBe(false);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it('returns null/false when storage is unavailable', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('sessionStorage', undefined);

    expect(getBrowserStorage('local')).toBeNull();
    expect(getBrowserStorage('session')).toBeNull();
    expect(readStorage('local', 'k')).toBeNull();
    expect(writeStorage('local', 'k', 'v')).toBe(false);
    expect(removeStorage('local', 'k')).toBe(false);
  });
});
