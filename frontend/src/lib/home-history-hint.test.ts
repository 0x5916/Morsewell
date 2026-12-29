import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readHomeHistoryHint,
  writeHomeHistoryHint,
  HOME_HISTORY_HINT_KEY
} from './home-history-hint';

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('home history hint', () => {
  it('is absent by default and round-trips a presence-only flag', () => {
    expect(readHomeHistoryHint()).toBe(false);
    writeHomeHistoryHint(true);
    expect(storage.get(HOME_HISTORY_HINT_KEY)).toBe('1');
    expect(readHomeHistoryHint()).toBe(true);
    writeHomeHistoryHint(false);
    expect(storage.has(HOME_HISTORY_HINT_KEY)).toBe(false);
    expect(readHomeHistoryHint()).toBe(false);
  });

  it('fails open when storage is unavailable or accessing the getter throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      }
    });
    expect(readHomeHistoryHint()).toBe(false);
    expect(() => writeHomeHistoryHint(true)).not.toThrow();

    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage denied', 'SecurityError');
      }
    });
    try {
      expect(readHomeHistoryHint()).toBe(false);
      expect(() => writeHomeHistoryHint(true)).not.toThrow();
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });
});
