import { describe, expect, it } from 'vitest';
import { SYNC_STALE_AFTER_MS, isSyncFresh } from './sync-policy';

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
