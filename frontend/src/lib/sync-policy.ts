/**
 * Shared synchronization freshness policy.
 *
 * Automatic triggers (focus, visibility, reconnect, startup) only need a
 * network round when local pending work exists or the last successful round is
 * older than this window. Manual refresh, retry and recovery bypass it.
 *
 * Why a window instead of a timer per event: discovery freshness is a product
 * policy, not a correctness mechanism. Correctness comes from pending work
 * always syncing, from persisted completions being trusted, and from explicit
 * retry/recovery paths.
 */
export const SYNC_STALE_AFTER_MS = 60_000;

/** Repeated wake events within this window are one trigger, not a storm. */
export const WAKE_TRIGGER_COALESCE_MS = 1_000;

/** True when a persisted last-success time is recent enough to skip discovery. */
export function isSyncFresh(
  lastSyncedAt: string | null,
  now = Date.now(),
  staleAfterMs = SYNC_STALE_AFTER_MS
): boolean {
  if (!lastSyncedAt) return false;
  const at = Date.parse(lastSyncedAt);
  if (!Number.isFinite(at)) return false;
  const age = now - at;
  // A future timestamp (clock skew) must not suppress synchronization forever.
  return age >= -60_000 && age < staleAfterMs;
}
