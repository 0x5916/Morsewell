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

/** Focus, visibility and reconnect often arrive together after a suspended tab wakes. */
export function listenForWake(
  onWake: (reason: 'online' | 'wake') => void,
  onCoalesced?: () => void
) {
  let lastWakeAt = 0;
  const wake = (event: Event) => {
    const online = event.type === 'online';
    // Reconnecting is a distinct transition that may run while hidden, and an
    // offline wake was a no-op: neither may consume the coalescing window.
    if (!online && document.visibilityState === 'hidden') return;
    const now = Date.now();
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!online && !offline && now - lastWakeAt < WAKE_TRIGGER_COALESCE_MS) return onCoalesced?.();
    if (online || !offline) lastWakeAt = now;
    onWake(online ? 'online' : 'wake');
  };
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', wake);
  return () => {
    window.removeEventListener('online', wake);
    window.removeEventListener('focus', wake);
    document.removeEventListener('visibilitychange', wake);
  };
}
