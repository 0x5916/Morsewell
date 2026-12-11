import { getTrainingOwner as owner, subscribeTrainingEpoch } from './training-owner';
import { requestTrainingData } from './account-data';
import { stopEvidenceAudio } from './audio/evidence-engine';
import { SvelteSet } from 'svelte/reactivity';
import { getAuthSession, isAuthSessionCurrent, user } from './auth';
import { createLearningEvidenceRepository, openLearningEvidenceDb } from './data/learning-evidence';
import { subscribeTrainingDataChanges } from './data/training-data-events';
import { retainCaptureLease, recoverInterruptedEvidence } from './learning-evidence/recovery';
import { EvidenceSyncError, synchronizeLearningEvidence } from './learning-evidence/sync';
import {
  syncFreshness,
  type HistorySyncState,
  type SyncFreshness
} from './learning-history-status';
export interface LearningSyncSnapshot {
  owner: string;
  pending: number;
  /** Permanently rejected records retained locally for diagnosis. */
  rejected: number;
  /** Pending records whose permanently rejected dependency makes upload impossible. */
  blocked: number;
  syncing: boolean;
  synced: boolean;
  unavailable: boolean;
  error: string | null;
  /** Persisted completion time of the last full sync round (freshness only). */
  lastSyncedAt: string | null;
  version: number;
  /** Bumped only when projected learning data may have changed. */
  dataVersion: number;
  /** True once the runtime has restored its owner for this document. */
  initialized: boolean;
}
class State implements LearningSyncSnapshot {
  owner = $state('unclaimed');
  pending = $state(0);
  rejected = $state(0);
  blocked = $state(0);
  syncing = $state(false);
  synced = $state(false);
  unavailable = $state(false);
  error = $state<string | null>(null);
  lastSyncedAt = $state<string | null>(null);
  version = $state(0);
  dataVersion = $state(0);
  initialized = $state(false);
}
export const learningSyncState = new State();
const listeners = new SvelteSet<(state: LearningSyncSnapshot) => void>();
const snapshot = (): LearningSyncSnapshot => ({
  owner: learningSyncState.owner,
  pending: learningSyncState.pending,
  rejected: learningSyncState.rejected,
  blocked: learningSyncState.blocked,
  syncing: learningSyncState.syncing,
  synced: learningSyncState.synced,
  unavailable: learningSyncState.unavailable,
  error: learningSyncState.error,
  lastSyncedAt: learningSyncState.lastSyncedAt,
  version: learningSyncState.version,
  dataVersion: learningSyncState.dataVersion,
  initialized: learningSyncState.initialized
});
function publish(patch: Partial<LearningSyncSnapshot>) {
  Object.assign(learningSyncState, patch);
  for (const fn of listeners) fn(snapshot());
}
export function subscribeLearningSync(fn: (s: LearningSyncSnapshot) => void) {
  listeners.add(fn);
  fn(snapshot());
  return () => {
    listeners.delete(fn);
  };
}
let mounted = false,
  running: Promise<void> | null = null,
  rerun = false,
  abort = new AbortController();
let retry: ReturnType<typeof setTimeout> | undefined;
async function refresh(expected: string) {
  let db: IDBDatabase | null = null;
  try {
    db = await openLearningEvidenceDb();
    const status = await createLearningEvidenceRepository(db, expected).getSyncStatus();
    if (mounted && owner() === expected) publish(status);
  } finally {
    db?.close();
  }
}
export async function syncLearningNow(): Promise<void> {
  if (!mounted) return;
  if (running) {
    rerun = true;
    return running;
  }
  clearTimeout(retry);
  const expected = owner();
  const session = getAuthSession();
  const signal = abort.signal;
  const active = () =>
    mounted && !signal.aborted && owner() === expected && isAuthSessionCurrent(session);
  if (!expected.startsWith('account:') || !navigator.onLine) {
    await refresh(expected).catch(() => {});
    return;
  }
  publish({ syncing: true, error: null, unavailable: false });
  running = (async () => {
    let db: IDBDatabase | null = null;
    try {
      db = await openLearningEvidenceDb();
      if (!active()) return;
      const repository = createLearningEvidenceRepository(db, expected);
      const synchronize = () =>
        synchronizeLearningEvidence({
          repository,
          isCurrent: active,
          request: (path, init) => requestTrainingData(expected, path, { ...init, signal })
        });
      // One checkpoint writer per account across tabs; the protocol remains idempotent
      // on browsers without Web Locks.
      if (navigator.locks)
        await navigator.locks.request(`opencw-learning-sync:${expected}`, { signal }, async () => {
          if (active()) await synchronize();
        });
      else await synchronize();
      if (active()) {
        // Completeness is committed atomically with the drained download page
        // (see learning-evidence applyPage), so later upload failures or a
        // browser termination cannot leave a false incomplete state.
        const status = await repository.getSyncStatus();
        // Re-check after the await: the owner/session may change while the
        // status read is in flight.
        if (active())
          publish({
            ...status,
            synced: status.pending === 0,
            version: learningSyncState.version + 1,
            dataVersion: learningSyncState.dataVersion + 1
          });
      }
    } catch (error) {
      if (active()) {
        const unavailable = error instanceof EvidenceSyncError && error.unavailable;
        publish({
          synced: false,
          unavailable,
          error: error instanceof Error ? error.message : 'LEARNING_SYNC_FAILED'
        });
        if (!unavailable)
          retry = setTimeout(
            () => void syncLearningNow(),
            Math.max(15000, error instanceof EvidenceSyncError ? error.retryAfterMs : 0)
          );
      }
    } finally {
      db?.close();
      if (active()) publish({ syncing: false });
    }
  })();
  try {
    await running;
  } finally {
    running = null;
    const again = rerun;
    rerun = false;
    if (again && mounted && !learningSyncState.unavailable) void syncLearningNow();
  }
}
/** Explicit, captured-account import; signing in never calls this action. */
export async function importGuestLearningEvidence(): Promise<number> {
  const expected = owner(),
    session = getAuthSession();
  if (!expected.startsWith('account:')) throw new Error('Evidence import requires an account');
  const db = await openLearningEvidenceDb();
  try {
    return await createLearningEvidenceRepository(db, expected).importUnclaimed(
      () => owner() === expected && isAuthSessionCurrent(session)
    );
  } finally {
    db.close();
  }
}
export async function getGuestEvidenceImportStatus() {
  const db = await openLearningEvidenceDb();
  try {
    return await createLearningEvidenceRepository(db, owner()).getImportStatus();
  } finally {
    db.close();
  }
}
export function initializeLearningSync(): () => void {
  if (typeof window === 'undefined' || mounted) return () => {};
  mounted = true;
  // Publish runtime availability before the owner subscription so readiness
  // resolution can distinguish "not restored yet" from a real recovery state.
  learningSyncState.initialized = true;
  const releaseCapture = retainCaptureLease();
  let generation = -1;
  // Recovery can append interrupted evidence, so automatic startup syncs wait
  // until it settles. One sync after recovery then covers the recovered ledger.
  let startupRecoveryPending = true;
  const requestSync = () => {
    if (!startupRecoveryPending) void syncLearningNow();
  };
  const authChanged = () => {
    const expected = owner();
    const currentGeneration = getAuthSession().generation;
    if (expected === learningSyncState.owner && generation === currentGeneration) return;
    generation = currentGeneration;
    if (expected !== learningSyncState.owner) void stopEvidenceAudio();
    abort.abort();
    abort = new AbortController();
    clearTimeout(retry);
    publish({
      owner: expected,
      pending: 0,
      rejected: 0,
      blocked: 0,
      syncing: false,
      synced: false,
      error: null,
      unavailable: false,
      lastSyncedAt: null,
      version: learningSyncState.version + 1
    });
    requestSync();
  };
  const auth = user.subscribe(authChanged);
  const unsubscribeEpoch = subscribeTrainingEpoch(authChanged);
  const channel =
    typeof BroadcastChannel === 'undefined'
      ? null
      : new BroadcastChannel('opencw:learning-evidence');
  const changed = (expected: string, local = false) => {
    if (expected !== owner()) return;
    publish({
      version: learningSyncState.version + 1,
      dataVersion: learningSyncState.dataVersion + 1,
      ...(local ? { synced: false } : {})
    });
    void refresh(expected).catch(() => {});
    if (local && !learningSyncState.unavailable) {
      if (running) rerun = true;
      else requestSync();
    }
  };
  const data = subscribeTrainingDataChanges(({ ownerKey, scope, local }) => {
    if (scope !== 'learning-evidence') return;
    changed(ownerKey, local);
    channel?.postMessage({ owner: ownerKey, local });
  });
  if (channel)
    channel.onmessage = (event) => changed(String(event.data?.owner), event.data?.local === true);
  const wake = () => {
    if (document.visibilityState !== 'hidden') requestSync();
  };
  const offline = () => publish({ synced: false });
  window.addEventListener('offline', offline);
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', wake);
  const recoveryOwner = owner();
  void recoverInterruptedEvidence(recoveryOwner, () => mounted && owner() === recoveryOwner)
    .catch(() => {})
    .finally(() => {
      startupRecoveryPending = false;
      void syncLearningNow();
    });
  return () => {
    mounted = false;
    learningSyncState.initialized = false;
    releaseCapture();
    abort.abort();
    clearTimeout(retry);
    auth();
    unsubscribeEpoch();
    data();
    channel?.close();
    window.removeEventListener('offline', offline);
    window.removeEventListener('online', wake);
    window.removeEventListener('focus', wake);
    document.removeEventListener('visibilitychange', wake);
  };
}

/**
 * Current synchronization facts. These are exposed separately from history
 * completeness and must never be used to decide whether local evidence is
 * incomplete (see learning-history-status.ts).
 */
export function currentLearningSyncState(): HistorySyncState {
  return {
    owner: learningSyncState.owner,
    initialized: learningSyncState.initialized,
    online: typeof navigator === 'undefined' || navigator.onLine,
    syncing: learningSyncState.syncing,
    synced: learningSyncState.synced,
    pending: learningSyncState.pending,
    error: learningSyncState.error,
    unavailable: learningSyncState.unavailable
  };
}

/** Freshness/activity classification for status display and diagnostics. */
export function learningSyncFreshness(expectedOwner: string): {
  freshness: SyncFreshness;
  ownerMatched: boolean;
  pending: number;
  lastSyncedAt: string | null;
  error: string | null;
} {
  const state = currentLearningSyncState();
  const ownerMatched = state.owner === expectedOwner;
  return {
    freshness: ownerMatched ? syncFreshness(state) : 'unknown',
    ownerMatched,
    pending: state.pending,
    lastSyncedAt: learningSyncState.lastSyncedAt,
    error: state.error
  };
}
