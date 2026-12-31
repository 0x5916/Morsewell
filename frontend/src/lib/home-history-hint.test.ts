import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readHomeHistoryHint,
  writeHomeHistoryHint,
  readTrainingStarted,
  writeTrainingStarted,
  subscribeTrainingStarted,
  HOME_HISTORY_HINT_KEY,
  TRAINING_STARTED_KEY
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

  it('persists training-started together with the pre-paint hint and notifies subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTrainingStarted(listener);
    try {
      expect(readTrainingStarted()).toBe(false);
      writeTrainingStarted(true);
      expect(storage.get(TRAINING_STARTED_KEY)).toBe('1');
      expect(storage.get(HOME_HISTORY_HINT_KEY)).toBe('1');
      expect(readTrainingStarted()).toBe(true);
      expect(readHomeHistoryHint()).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);

      writeTrainingStarted(false);
      expect(storage.has(TRAINING_STARTED_KEY)).toBe(false);
      expect(readTrainingStarted()).toBe(false);
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }

    writeTrainingStarted(true);
    expect(listener).toHaveBeenCalledTimes(2);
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
    expect(readTrainingStarted()).toBe(false);
    expect(() => writeHomeHistoryHint(true)).not.toThrow();
    expect(() => writeTrainingStarted(true)).not.toThrow();

    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage denied', 'SecurityError');
      }
    });
    try {
      expect(readHomeHistoryHint()).toBe(false);
      expect(readTrainingStarted()).toBe(false);
      expect(() => writeHomeHistoryHint(true)).not.toThrow();
      expect(() => writeTrainingStarted(true)).not.toThrow();
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });
});
