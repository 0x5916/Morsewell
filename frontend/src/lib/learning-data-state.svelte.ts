/** One owner-scoped projection per document. Refreshes keep usable history visible. */
import { getTrainingOwner, subscribeTrainingEpoch } from './training-owner';
import { initAuth, isAuthStorageBlocked, user } from './auth';
import {
  currentLearningSyncState,
  learningSyncFreshness,
  learningSyncState,
  subscribeLearningSync,
  syncLearningNow,
  type LearningSyncSnapshot
} from './learning-sync.svelte';
import { subscribeTrainingDataChanges } from './data/training-data-events';
import { subscribeTrainingSync, trainingSyncState } from './training-sync.svelte';
import { createLearningEvidenceRepository, openLearningEvidenceDb } from './data/learning-evidence';
import { openTrainingDb, withTransaction } from './data/training-db';
import { createAttemptRepository } from './data/attempt-repository';
import { OWNED_STORES } from './data/training-schema';
import { readTrainingContentRevision } from './data/owned-training';
import { readClientCwSettings } from './cwSync';
import { nextLearningBoundary } from './learning-time-boundaries';
import { listenForWake } from './sync-policy';
import { loadOwnerLearningSnapshot } from './learning-view.svelte';
import { isAuthoritativeLearningSnapshot, type LearningSnapshot } from './data/learning-snapshot';
import {
  resolveHistoryStatus,
  type HistoryStatus,
  type SyncFreshness
} from './learning-history-status';

export type LearningDataPhase = 'idle' | 'initializing' | 'ready' | 'failed';

/** Render-visible initialization state shared by every route. */
class LearningData {
  /** `initializing` covers both the first read and a genuine owner change. */
  phase = $state<LearningDataPhase>('idle');
  ownerKey = $state('unclaimed');
  /** Last projected snapshot for `ownerKey`; kept while a refresh runs. */
  snapshot = $state.raw<LearningSnapshot | null>(null);
  /**
   * The snapshot only when its history readiness is resolved. Consumers that
   * act on recommendations/eligibility must use this instead of `snapshot`.
   */
  authoritativeSnapshot = $derived(
    isAuthoritativeLearningSnapshot(this.snapshot) ? this.snapshot : null
  );
  /** Resolved render-visible history readiness for `snapshot`. */
  historyStatus = $derived<HistoryStatus>(this.snapshot?.historyStatus ?? 'initializing');
  /** Synchronization freshness; status only, never a content decision. */
  freshness = $state<SyncFreshness>('unknown');
  /** Last refresh failure; content stays visible when a snapshot exists. */
  error = $state<string | null>(null);
  revision = $state(0);
}

export const learningData = new LearningData();

const diagnostics = {
  initializations: 0,
  projections: 0,
  failedProjections: 0,
  syncRequests: 0,
  revisionChecks: 0,
  skippedUnchanged: 0,
  timeInvalidations: 0
};

export function learningDataDiagnostics() {
  return { ...diagnostics };
}

let started = false;
let mounted = false;
let loadToken = 0;
let inFlight: Promise<void> | null = null;
let queued = false;
let rerun = false;
let learningDataVersion = learningSyncState.dataVersion;
let trainingDataVersion = trainingSyncState.dataVersion;
/** Avoid starting duplicate sync rounds while a ledger's completeness is unresolved. */
let unresolvedSyncRequestedFor: string | null = null;
/** Persisted inputs behind the installed snapshot (wake/authoritative verification). */
let lastInputs: Awaited<ReturnType<typeof readInputRevisions>> = null;
let verifyInFlight: Promise<boolean> | null = null;
let timeTimer: ReturnType<typeof setTimeout> | undefined;
let scheduledBoundary: number | null = null;
function failUnresolvedAuth() {
  learningData.phase = 'failed';
  learningData.error = 'AUTH_STORAGE_UNAVAILABLE';
  learningData.snapshot = null;
  learningData.revision++;
}

function resetForOwner(owner: string) {
  loadToken++;
  unresolvedSyncRequestedFor = null;
  lastInputs = null;
  clearTimeout(timeTimer);
  timeTimer = undefined;
  scheduledBoundary = null;
  inFlight = null;
  queued = false;
  rerun = false;
  learningData.ownerKey = owner;
  // Never keep another account's projection visible while its ledger loads.
  learningData.snapshot = null;
  learningData.phase = 'initializing';
  learningData.error = null;
  learningData.revision++;
}

function applySnapshot(next: LearningSnapshot) {
  // Completeness is persisted, so a change in readiness is a genuine ledger
  // change (for example a completion marker appearing after the first sync, or
  // local data being replaced). Synchronization activity alone cannot alter it.
  const historyStatus = resolveHistoryStatus({
    ownerKey: next.ownerKey,
    completeness: next.historyCompleteness,
    sync: currentLearningSyncState()
  });
  learningData.snapshot = historyStatus === next.historyStatus ? next : { ...next, historyStatus };
  learningData.freshness = learningSyncFreshness(next.ownerKey).freshness;
  learningData.error = null;
  learningData.phase = 'ready';
  learningData.revision++;
  lastInputs = {
    evidenceRevision: next.evidenceRevision ?? 0,
    trainingRevision: next.trainingRevision ?? 0,
    trainingAttemptCount: next.trainingAttemptCount ?? 0,
    profile: next.profile.charWpm,
    recordCount: next.evidenceRecordCount ?? 0,
    completedRecordCount: next.evidenceCompletedRecordCount ?? null,
    completedAt: next.evidenceCompletedAt ?? null
  };
  scheduleTimeBoundary(next);
  requestSyncForUnresolvedLedger(next);
}

/** Schedule one projection at the next time-dependent policy boundary. */
function scheduleTimeBoundary(snapshot: LearningSnapshot) {
  const boundary = nextLearningBoundary(snapshot);
  if (!boundary) {
    clearTimeout(timeTimer);
    timeTimer = undefined;
    scheduledBoundary = null;
    return;
  }
  if (scheduledBoundary === boundary.at) return;
  clearTimeout(timeTimer);
  scheduledBoundary = boundary.at;
  // setTimeout overflows above ~24.8 days; re-check then.
  const delay = Math.min(Math.max(boundary.at - Date.now(), 0), 2_147_483_647);
  timeTimer = setTimeout(() => {
    timeTimer = undefined;
    scheduledBoundary = null;
    diagnostics.timeInvalidations++;
    scheduleProjection();
  }, delay);
}

/**
 * A ledger whose completeness is still unresolved after local restoration needs
 * a sync round to become ready (first device use, or local storage replaced
 * while the page stayed open). Request it once per unresolved episode; the sync
 * runtime owns retries and backoff.
 */
function requestSyncForUnresolvedLedger(snapshot: LearningSnapshot) {
  if (snapshot.historyCompleteness !== 'unknown' && snapshot.historyCompleteness !== 'partial') {
    unresolvedSyncRequestedFor = null;
    return;
  }
  if (!snapshot.ownerKey.startsWith('account:')) return;
  if (unresolvedSyncRequestedFor === snapshot.ownerKey) return;
  const sync = currentLearningSyncState();
  if (!sync.initialized || !sync.online || sync.syncing) return;
  unresolvedSyncRequestedFor = snapshot.ownerKey;
  diagnostics.syncRequests++;
  // Automatic repair/discovery request: non-forced so a previously attempted
  // (and failed) repair stays bounded; the user-facing retry remains forced.
  void syncLearningNow({ reason: 'coordinator' });
}

function reResolveStatus() {
  const snapshot = learningData.snapshot;
  if (!snapshot) return;
  const historyStatus = resolveHistoryStatus({
    ownerKey: snapshot.ownerKey,
    completeness: snapshot.historyCompleteness,
    sync: currentLearningSyncState()
  });
  if (historyStatus === learningData.historyStatus) return;
  learningData.snapshot = { ...snapshot, historyStatus };
  learningData.revision++;
}

/** Project the current owner's snapshot. Concurrent callers share one read. */
async function project(): Promise<void> {
  if (!started) return;
  if (inFlight) {
    rerun = true;
    return inFlight;
  }
  let owner: string;
  try {
    owner = getTrainingOwner();
  } catch {
    learningData.phase = 'failed';
    learningData.error = 'LEARNING_DATA_UNAVAILABLE';
    learningData.revision++;
    return;
  }
  if (owner !== learningData.ownerKey) {
    // The auth/epoch subscription owns owner changes; do not project stale data.
    onIdentityChanged();
    return;
  }
  const token = ++loadToken;
  diagnostics.projections++;
  if (learningData.snapshot?.ownerKey !== owner) learningData.phase = 'initializing';
  inFlight = (async () => {
    try {
      const snapshot = await loadOwnerLearningSnapshot(owner);
      if (token !== loadToken || !started) return;
      if (getTrainingOwner() !== owner) return;
      applySnapshot(snapshot);
    } catch {
      if (token !== loadToken) return;
      diagnostics.failedProjections++;
      if (learningData.snapshot?.ownerKey === owner) {
        // Keep usable content; the failure is reported as a refresh error.
        learningData.error = 'LEARNING_DATA_REFRESH_FAILED';
      } else {
        learningData.phase = 'failed';
        learningData.error = 'LEARNING_DATA_UNAVAILABLE';
        learningData.revision++;
      }
    }
  })();
  try {
    await inFlight;
  } finally {
    if (token === loadToken) {
      inFlight = null;
      if (rerun) {
        rerun = false;
        void project();
      }
    }
  }
}

/** Coalesce bursts of data-change notifications into one projection. */
function scheduleProjection() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    void project();
  });
}

function onIdentityChanged() {
  if (isAuthStorageBlocked()) {
    failUnresolvedAuth();
    return;
  }
  let owner: string;
  try {
    owner = getTrainingOwner();
  } catch {
    resetForOwner('unclaimed');
    learningData.phase = 'failed';
    learningData.error = 'LEARNING_DATA_UNAVAILABLE';
    return;
  }
  if (owner === learningData.ownerKey) return;
  resetForOwner(owner);
  void project();
}

function onLearningSync(state: LearningSyncSnapshot) {
  if (state.owner !== learningData.ownerKey) return;
  learningData.freshness = learningSyncFreshness(learningData.ownerKey).freshness;
  reResolveStatus();
  if (state.dataVersion !== learningDataVersion) {
    learningDataVersion = state.dataVersion;
    scheduleProjection();
    return;
  }
}

function onTrainingSync(state: { owner: string; dataVersion: number }) {
  if (state.owner !== learningData.ownerKey) {
    trainingDataVersion = state.dataVersion;
    return;
  }
  if (state.dataVersion === trainingDataVersion) return;
  trainingDataVersion = state.dataVersion;
  scheduleProjection();
}

/**
 * Start the document lifecycle as early as possible (root layout script).
 * Safe during prerender; idempotent; concurrent callers share one projection.
 */
export function primeLearningData(): void {
  if (typeof window === 'undefined') return;
  if (started) return;
  started = true;
  diagnostics.initializations++;
  if (isAuthStorageBlocked()) {
    failUnresolvedAuth();
    return;
  }
  let owner: string;
  try {
    owner = getTrainingOwner();
  } catch {
    learningData.ownerKey = 'unclaimed';
    learningData.phase = 'failed';
    learningData.error = 'LEARNING_DATA_UNAVAILABLE';
    return;
  }
  if (learningData.snapshot && learningData.snapshot.ownerKey !== owner)
    learningData.snapshot = null;
  learningData.ownerKey = owner;
  learningData.phase = 'initializing';
  learningData.revision++;
  void project();
}

/**
 * Cheap persisted-input verification: reads only revision counters, never a
 * full snapshot. Used on wake and before authoritative use so external storage
 * deletion/changes are still detected when projections are no longer driven by
 * every wake event.
 */
async function readInputRevisions(ownerKey: string): Promise<{
  evidenceRevision: number;
  trainingRevision: number;
  trainingAttemptCount: number;
  profile: number;
  recordCount: number;
  completedRecordCount: number | null;
  completedAt: string | null;
} | null> {
  diagnostics.revisionChecks++;
  try {
    let evidence;
    const evidenceDb = await openLearningEvidenceDb();
    try {
      evidence = await createLearningEvidenceRepository(evidenceDb, ownerKey).getInputFingerprint();
    } finally {
      evidenceDb.close();
    }
    let training, trainingAttemptCount;
    const trainingDb = await openTrainingDb();
    try {
      training = await withTransaction(trainingDb, OWNED_STORES.meta, 'readonly', (stores) =>
        readTrainingContentRevision(stores, ownerKey)
      );
      trainingAttemptCount = await createAttemptRepository(trainingDb, ownerKey).countAttempts();
    } finally {
      trainingDb.close();
    }
    return {
      evidenceRevision: evidence.revision,
      trainingRevision: training,
      trainingAttemptCount,
      profile: readClientCwSettings().char_wpm,
      recordCount: evidence.recordCount,
      completedRecordCount: evidence.completedRecordCount,
      completedAt: evidence.initialSyncCompletedAt
    };
  } catch {
    // Unreadable storage is a real change; the projection surfaces the failure.
    return null;
  }
}

/** Returns true when a projection was requested because inputs changed. */
async function verifyInputs(): Promise<boolean> {
  if (!started) return false;
  if (verifyInFlight) return verifyInFlight;
  const ownerKey = learningData.ownerKey;
  verifyInFlight = (async () => {
    const next = await readInputRevisions(ownerKey);
    if (!started || learningData.ownerKey !== ownerKey) return false;
    if (
      !next ||
      !lastInputs ||
      next.evidenceRevision !== lastInputs.evidenceRevision ||
      next.trainingRevision !== lastInputs.trainingRevision ||
      next.trainingAttemptCount !== lastInputs.trainingAttemptCount ||
      next.profile !== lastInputs.profile ||
      next.recordCount !== lastInputs.recordCount ||
      next.completedRecordCount !== lastInputs.completedRecordCount ||
      next.completedAt !== lastInputs.completedAt
    ) {
      scheduleProjection();
      return true;
    }
    diagnostics.skippedUnchanged++;
    return false;
  })().finally(() => {
    verifyInFlight = null;
  });
  return verifyInFlight;
}

/** Attach document listeners; the root layout calls this once after hydration. */
export function initializeLearningData(): () => void {
  if (typeof window === 'undefined' || mounted) return () => {};
  mounted = true;
  if (!started) primeLearningData();
  const unsubscribeUser = user.subscribe(onIdentityChanged);
  const unsubscribeEpoch = subscribeTrainingEpoch(onIdentityChanged);
  const unsubscribeLearning = subscribeLearningSync(onLearningSync);
  const unsubscribeTraining = subscribeTrainingSync(onTrainingSync);
  const unsubscribeData = subscribeTrainingDataChanges(({ ownerKey, scope, content }) => {
    // Profile settings change the learning policy input; all other data changes
    // arrive through the runtimes' content dataVersions.
    if (scope === 'settings' && content && ownerKey === learningData.ownerKey) scheduleProjection();
  });
  const stopWake = listenForWake(() => {
    // A boundary that passed while the tab was hidden must be applied promptly.
    if (scheduledBoundary !== null && scheduledBoundary <= Date.now()) {
      diagnostics.timeInvalidations++;
      scheduleProjection();
      return;
    }
    void verifyInputs();
  });
  const storage = (event: StorageEvent) => {
    if (event.key === null) {
      // localStorage.clear() can remove profile settings; verify persisted inputs.
      void verifyInputs();
      return;
    }
    if (event.key.startsWith('cw.settings.v1') || event.key.startsWith('cw.settings.updated_at.v1'))
      scheduleProjection();
  };
  window.addEventListener('storage', storage);
  return () => {
    mounted = false;
    started = false;
    loadToken++;
    inFlight = null;
    queued = false;
    unsubscribeUser();
    unsubscribeEpoch();
    unsubscribeLearning();
    unsubscribeTraining();
    unsubscribeData();
    clearTimeout(timeTimer);
    timeTimer = undefined;
    scheduledBoundary = null;
    stopWake();
    window.removeEventListener('storage', storage);
  };
}

/** Wait for the current owner's first projection; safe to call repeatedly. */
export async function ensureLearningData(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (!started) primeLearningData();
  await inFlight;
}

/**
 * Resolve one owner's snapshot for validation flows (session entry).
 * Returns null when the owner changed or the projection failed, so callers can
 * show an accurate recovery state instead of validating against stale data.
 */
export async function learningSnapshotForOwner(ownerKey: string): Promise<LearningSnapshot | null> {
  if (typeof window === 'undefined') return null;
  if (!started) primeLearningData();
  if (learningData.ownerKey !== ownerKey) return null;
  await ensureLearningData();
  if (learningData.ownerKey !== ownerKey) return null;
  // Never authorize a session from a projection whose persisted inputs changed
  // without an event (for example external storage deletion). The projection is
  // refreshed in the background; callers render recovery and revalidate when
  // readiness resolves rather than acting on the stale snapshot.
  const changed = await verifyInputs();
  if (changed || learningData.ownerKey !== ownerKey) return null;
  return learningData.snapshot?.ownerKey === ownerKey ? learningData.snapshot : null;
}

/**
 * Explicit re-check after a local mutation that did not publish a content
 * revision through a runtime (tests, one-off tooling, or external storage
 * changes). Reads only persisted revisions; projects only when they changed.
 */
export async function refreshLearningData(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (!started) {
    primeLearningData();
    return;
  }
  await verifyInputs();
}

/** Retry a failed initialization or a failed background refresh. */
export function retryLearningData(): void {
  if (typeof window === 'undefined') return;
  // initAuth can recover a blocked store once cleanup is confirmed or storage is empty.
  if (isAuthStorageBlocked()) initAuth();
  learningData.error = null;
  if (!started) {
    primeLearningData();
    return;
  }
  if (learningData.snapshot) scheduleProjection();
  else {
    learningData.phase = 'initializing';
    void project();
  }
}
