import { describe, expect, it, vi } from 'vitest';
import { SYNC_STALE_AFTER_MS, isSyncFresh, listenForWake } from './sync-policy';

describe('synchronization freshness policy', () => {
  const now = Date.parse('2026-12-12T00:00:00.000Z');
  it('treats missing or unparsable timestamps as stale', () => {
    expect(isSyncFresh(null, now)).toBe(false);
    expect(isSyncFresh('not-a-date', now)).toBe(false);
  });

  it('skips discovery only inside the freshness window', () => {
    expect(isSyncFresh(new Date(now - 1_000).toISOString(), now)).toBe(true);
    expect(isSyncFresh(new Date(now - SYNC_STALE_AFTER_MS + 1).toISOString(), now)).toBe(true);
    expect(isSyncFresh(new Date(now - SYNC_STALE_AFTER_MS).toISOString(), now)).toBe(false);
    expect(isSyncFresh(new Date(now - SYNC_STALE_AFTER_MS - 1).toISOString(), now)).toBe(false);
  });

  it('does not suppress synchronization forever on clock skew', () => {
    expect(isSyncFresh(new Date(now + 30_000).toISOString(), now)).toBe(true);
    expect(isSyncFresh(new Date(now + 120_000).toISOString(), now)).toBe(false);
  });
});

describe('wake coalescing', () => {
  it('does not swallow reconnect behind an offline focus', () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    try {
      const calls: string[] = [];
      const stop = listenForWake((reason) => calls.push(reason));
      win.dispatchEvent(new Event('focus'));
      win.dispatchEvent(new Event('online'));
      expect(calls).toEqual(['wake', 'online']);
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not let an offline focus consume the coalescing window and keeps hidden reconnect', () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('navigator', { onLine: false });
    try {
      const calls: string[] = [];
      const coalesced: number[] = [];
      const stop = listenForWake(
        (reason) => calls.push(reason),
        () => coalesced.push(1)
      );
      win.dispatchEvent(new Event('focus'));
      expect(calls).toEqual(['wake']);
      // Still offline: returning to the document within the window is real wake work.
      doc.dispatchEvent(new Event('visibilitychange'));
      expect(calls).toEqual(['wake', 'wake']);
      // Reconnecting while hidden must not be dropped.
      doc.visibilityState = 'hidden';
      win.dispatchEvent(new Event('online'));
      expect(calls).toEqual(['wake', 'wake', 'online']);
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
