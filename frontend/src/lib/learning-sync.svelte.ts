import {
  getTrainingOwner as owner,
  subscribeTrainingEpoch,
  tryGetTrainingOwner
} from './training-owner';
import { requestTrainingData } from './account-data';
import { stopEvidenceAudio } from './audio/evidence-engine';
import { createSyncState } from './sync-state.svelte';
import { getAuthSession, isAuthSessionCurrent, user } from './auth';
import { createLearningEvidenceRepository, openLearningEvidenceDb } from './data/learning-evidence';
import { subscribeTrainingDataChanges } from './data/training-data-events';
import { retainCaptureLease, recoverInterruptedEvidence } from './learning-evidence/recovery';
import { EvidenceSyncError, synchronizeLearningEvidence } from './learning-evidence/sync';
import { listenForWake, isSyncFresh } from './sync-policy';
import {
  syncFreshness,
  type HistorySyncState,
  type SyncFreshness
} from './learning-history-status';

const {
  state: learningSyncState,
  publish,
  subscribe: subscribeLearningSync,
  diagnostics,
  snapshotDiagnostics: learningSyncDiagnostics,
  countTrigger
} = createSyncState({
  rejected: 0,
  blocked: 0,
  unavailable: false,
  initialized: false
});
export { learningSyncState, subscribeLearningSync, learningSyncDiagnostics };
export type LearningSyncSnapshot = typeof learningSyncState;
let mounted = false,
  running: Promise<void> | null = null,
  rerun = false,
  rerunForce = false,
  abort = new AbortController();
let retry: ReturnType<typeof setTimeout> | undefined;
async function refresh(expected: string) {
  let db: IDBDatabase | null = null;
  try {
    db = await openLearningEvidenceDb();
    const status = await createLearningEvidenceRepository(db, expected).getSyncStatus();
    if (mounted && owner() === expected)
      publish({ ...status, ...(status.pending > 0 ? { synced: false } : {}) });
  } finally {
    db?.close();
  }
}
export interface LearningSyncOptions {
  /** Manual refresh, retry, recovery and repair bypass the freshness window. */
  force?: boolean;
  /** Diagnostics label for the originating trigger. */
  reason?: string;
}

export async function syncLearningNow(options: LearningSyncOptions = {}): Promise<void> {
  if (!mounted) return;
  const reason = options.reason ?? 'other';
  countTrigger(reason);
  if (running) {
    rerun = true;
    // A manual/forced request must not be downgraded to a freshness-skipped
    // rerun of the active automatic round.
    rerunForce ||= options.force === true;
    return running;
  }
  clearTimeout(retry);
  let expected: string;
  try {
    expected = owner();
  } catch {
    publish({ syncing: false, synced: false, error: 'LEARNING_OWNER_UNAVAILABLE' });
    return;
  }
  const session = getAuthSession();
  const signal = abort.signal;
  const active = () =>
    mounted && !signal.aborted && owner() === expected && isAuthSessionCurrent(session);
  if (!expected.startsWith('account:') || !navigator.onLine) {
    await refresh(expected).catch(() => {});
    return;
  }
  const began = Date.now();
  diagnostics.rounds++;
  running = (async () => {
    // Settle status and syncing flag in one publication per round.
    let settle: Partial<LearningSyncSnapshot> | null = null;
    try {
      const run = async () => {
        if (!active()) return;
        const db = await openLearningEvidenceDb();
        try {
          if (!active()) return;
          const repository = createLearningEvidenceRepository(db, expected);
          if (!options.force) {
            // Automatic triggers skip the network only when there is no pending
            // work, no detected record loss and the last success is fresh.
            const status = await repository.getSyncStatus();
            const needsRepair = await repository.needsFullResync();
            if (
              status.pending === 0 &&
              !needsRepair &&
              isSyncFresh(status.lastSyncedAt) &&
              !learningSyncState.error &&
              !learningSyncState.unavailable
            ) {
              diagnostics.skippedFresh++;
              diagnostics.lastSkipReason = reason;
              if (active())
                settle = {
                  ...status,
                  synced: true,
                  version: learningSyncState.version + 1
                };
              return;
            }
          } else diagnostics.forcedRounds++;
          if (!active()) return;
          diagnostics.networkRounds++;
          publish({ syncing: true, error: null, unavailable: false });
          await synchronizeLearningEvidence({
            repository,
            isCurrent: active,
            force: options.force,
            request: (path, init) => requestTrainingData(expected, path, { ...init, signal })
          });
          if (active()) {
            // Completeness is committed atomically with the drained download page
            // (see learning-evidence applyPage), so later upload failures or a
            // browser termination cannot leave a false incomplete state.
            const status = await repository.getSyncStatus();
            // Re-check after the await: the owner/session may change while the
            // status read is in flight.
            if (active())
              settle = {
                ...status,
                synced: status.pending === 0,
                version: learningSyncState.version + 1
              };
          }
        } finally {
          db.close();
        }
      };
      // One freshness check, sync and checkpoint writer per account across tabs;
      // the protocol remains idempotent on browsers without Web Locks.
      if (navigator.locks?.request)
        await navigator.locks.request(`opencw-learning-sync:${expected}`, { signal }, run);
      else await run();
    } catch (error) {
      if (active()) {
        const unavailable = error instanceof EvidenceSyncError && error.unavailable;
        settle = {
          synced: false,
          unavailable,
          error: error instanceof Error ? error.message : 'LEARNING_SYNC_FAILED'
        };
        if (!unavailable)
          retry = setTimeout(
            () => void syncLearningNow({ force: true, reason: 'retry' }),
            Math.max(15000, error instanceof EvidenceSyncError ? error.retryAfterMs : 0)
          );
      }
    } finally {
      diagnostics.lastRoundMs = Date.now() - began;
      if (active()) publish({ syncing: false, ...(settle ?? {}) });
    }
  })();
  try {
    await running;
  } finally {
    running = null;
    const again = rerun;
    const force = rerunForce || options.force === true;
    rerun = false;
    rerunForce = false;
    if (again && mounted && !learningSyncState.unavailable)
      void syncLearningNow({ force, reason: 'rerun' });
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
  const requestSync = (reason = 'startup') => {
    if (!startupRecoveryPending) void syncLearningNow({ reason });
  };
  const authChanged = () => {
    let expected: string;
    try {
      expected = owner();
    } catch {
      publish({ syncing: false, synced: false, error: 'LEARNING_OWNER_UNAVAILABLE' });
      return;
    }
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
  const changed = (expected: string, local = false, content = true) => {
    if (expected !== owner()) return;
    if (content) diagnostics.contentPublications++;
    else diagnostics.statusPublications++;
    publish({
      version: learningSyncState.version + 1,
      ...(content ? { dataVersion: learningSyncState.dataVersion + 1 } : {}),
      ...(local ? { synced: false } : {})
    });
    void refresh(expected).catch(() => {});
    if (local && content && !learningSyncState.unavailable) {
      if (running) rerun = true;
      else void syncLearningNow({ reason: 'local' });
    }
  };
  const data = subscribeTrainingDataChanges(({ ownerKey, scope, local, content }) => {
    if (scope !== 'learning-evidence') return;
    changed(ownerKey, local, content);
    channel?.postMessage({ owner: ownerKey, local, content });
  });
  if (channel)
    channel.onmessage = (event) =>
      changed(String(event.data?.owner), false, event.data?.content !== false);
  const stopWake = listenForWake(
    (reason) => void syncLearningNow({ reason }),
    () => diagnostics.coalescedTriggers++
  );
  const offline = () => publish({ synced: false });
  window.addEventListener('offline', offline);
  const resolvedRecovery = tryGetTrainingOwner();
  if (!resolvedRecovery.ok) {
    startupRecoveryPending = false;
    publish({ syncing: false, synced: false, error: 'LEARNING_OWNER_UNAVAILABLE' });
  } else {
    const recoveryOwner = resolvedRecovery.owner;
    void recoverInterruptedEvidence(recoveryOwner, () => {
      const current = tryGetTrainingOwner();
      return mounted && current.ok && current.owner === recoveryOwner;
    })
      .catch(() => {})
      .finally(() => {
        startupRecoveryPending = false;
        void syncLearningNow({ reason: 'startup' });
      });
  }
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
    stopWake();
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
} {
  const state = currentLearningSyncState();
  const ownerMatched = state.owner === expectedOwner;
  return {
    freshness: ownerMatched ? syncFreshness(state) : 'unknown',
    ownerMatched
  };
}
