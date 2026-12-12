import {
  getTrainingOwner as owner,
  subscribeTrainingEpoch,
  tryGetTrainingOwner
} from './training-owner';
import { requestTrainingData } from './account-data';
import { stopEvidenceAudio } from './audio/evidence-engine';
import { SvelteSet } from 'svelte/reactivity';
import { getAuthSession, isAuthSessionCurrent, user } from './auth';
import { createLearningEvidenceRepository, openLearningEvidenceDb } from './data/learning-evidence';
import { subscribeTrainingDataChanges } from './data/training-data-events';
import { retainCaptureLease, recoverInterruptedEvidence } from './learning-evidence/recovery';
import { EvidenceSyncError, synchronizeLearningEvidence } from './learning-evidence/sync';
import { WAKE_TRIGGER_COALESCE_MS, isSyncFresh } from './sync-policy';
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
  rerunForce = false,
  abort = new AbortController();
let retry: ReturnType<typeof setTimeout> | undefined;
let lastWakeAt = 0;
const diagnostics = {
  rounds: 0,
  networkRounds: 0,
  skippedFresh: 0,
  forcedRounds: 0,
  coalescedTriggers: 0,
  contentPublications: 0,
  statusPublications: 0,
  triggers: {} as Record<string, number>,
  lastRoundMs: 0,
  lastSkipReason: null as string | null
};
export function learningSyncDiagnostics() {
  return { ...diagnostics, triggers: { ...diagnostics.triggers } };
}
function countTrigger(reason: string) {
  diagnostics.triggers[reason] = (diagnostics.triggers[reason] ?? 0) + 1;
}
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
    let db: IDBDatabase | null = null;
    // Settle status and syncing flag in one publication per round.
    let settle: Partial<LearningSyncSnapshot> | null = null;
    try {
      db = await openLearningEvidenceDb();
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
            publish({
              ...status,
              synced: true,
              version: learningSyncState.version + 1
            });
          return;
        }
      } else diagnostics.forcedRounds++;
      if (!active()) return;
      diagnostics.networkRounds++;
      publish({ syncing: true, error: null, unavailable: false });
      const synchronize = () =>
        synchronizeLearningEvidence({
          repository,
          isCurrent: active,
          force: options.force,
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
          settle = {
            ...status,
            synced: status.pending === 0,
            version: learningSyncState.version + 1
          };
      }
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
      db?.close();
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
      changed(String(event.data?.owner), event.data?.local === true, event.data?.content !== false);
  const wake = (reason: string) => {
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastWakeAt < WAKE_TRIGGER_COALESCE_MS) {
      diagnostics.coalescedTriggers++;
      return;
    }
    lastWakeAt = now;
    void syncLearningNow({ reason });
  };
  const offline = () => publish({ synced: false });
  window.addEventListener('offline', offline);
  const online = () => wake('online');
  const focus = () => wake('wake');
  const visibility = () => wake('wake');
  window.addEventListener('online', online);
  window.addEventListener('focus', focus);
  document.addEventListener('visibilitychange', visibility);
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
    window.removeEventListener('online', online);
    window.removeEventListener('focus', focus);
    document.removeEventListener('visibilitychange', visibility);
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
