/**
 * One account-scoped initialization lifecycle for learning data.
 *
 * Why: history readiness used to be re-derived independently by every mounted
 * route (each creating its own learning view, opening IndexedDB and projecting
 * the snapshot after mount). That repeated initialization on every internal
 * navigation, let pages invent their own readiness semantics, and made a stale
 * projection impossible to invalidate when the underlying ledger was replaced.
 *
 * This module owns the lifecycle once per document:
 *
 *   prime → owner resolved → ledger read → snapshot ready
 *                                    ↘ failed (retryable)
 *
 * Content is projected from persisted local facts only. Network synchronization
 * updates freshness and can trigger a refresh, but it never re-enters cold
 * initialization and never replaces ready content with a recovery state. A
 * projection is replaced only when persisted completeness facts change (a
 * genuine ledger invalidation) or when the owner changes.
 */
import { SvelteSet } from 'svelte/reactivity';
import { getTrainingOwner, subscribeTrainingEpoch } from './training-owner';
import { getAuthSession, initAuth, isAuthStorageBlocked, user } from './auth';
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
import { WAKE_TRIGGER_COALESCE_MS } from './sync-policy';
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
  sessionGeneration = $state(0);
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
  historyStatus = $state<HistoryStatus>('initializing');
  /** Synchronization freshness; status only, never a content decision. */
  freshness = $state<SyncFreshness>('unknown');
  lastSyncedAt = $state<string | null>(null);
  /** Last refresh failure; content stays visible when a snapshot exists. */
  error = $state<string | null>(null);
  refreshing = $state(false);
  revision = $state(0);
  readyAt = $state<number | null>(null);
}

export const learningData = new LearningData();

export interface LearningDataSnapshot {
  phase: LearningDataPhase;
  ownerKey: string;
  snapshot: LearningSnapshot | null;
  historyStatus: HistoryStatus;
  freshness: SyncFreshness;
  error: string | null;
  refreshing: boolean;
  revision: number;
}

const listeners = new SvelteSet<(state: LearningDataSnapshot) => void>();
const view = (): LearningDataSnapshot => ({
  phase: learningData.phase,
  ownerKey: learningData.ownerKey,
  snapshot: learningData.snapshot,
  historyStatus: learningData.historyStatus,
  freshness: learningData.freshness,
  error: learningData.error,
  refreshing: learningData.refreshing,
  revision: learningData.revision
});
function publish() {
  const state = view();
  for (const listener of listeners) listener(state);
}

export function subscribeLearningData(listener: (state: LearningDataSnapshot) => void): () => void {
  listeners.add(listener);
  listener(view());
  return () => {
    listeners.delete(listener);
  };
}

interface Diagnostics {
  /** Cold lifecycle starts (prime or first ensure) per document. */
  initializations: number;
  /** Redundant lifecycle starts for the same owner (should stay 0). */
  initializationReentries: number;
  /** Snapshot projections, including data-change refreshes. */
  projections: number;
  /** Projections caused by an owner/epoch change. */
  ownerReloads: number;
  /** Refresh requests (data, wake, retry, sync-settled). */
  refreshRequests: number;
  /** Refresh requests merged into an in-flight or queued projection. */
  coalescedRefreshes: number;
  failedProjections: number;
  /** Sync rounds requested because local completeness was unresolved. */
  syncRequests: number;
  /** Status-only updates that did not re-project the ledger. */
  statusOnlyUpdates: number;
  /** Lightweight revision checks (wake verification, authoritative-use checks). */
  revisionChecks: number;
  /** Revision checks that found unchanged inputs and skipped a projection. */
  skippedUnchanged: number;
  /** Projections caused by a time-dependent learning boundary. */
  timeInvalidations: number;
  /** Projections grouped by originating reason. */
  projectionsByReason: Record<string, number>;
  lastProjectionMs: number;
  lastReason: string;
}
const diagnostics: Diagnostics = {
  initializations: 0,
  initializationReentries: 0,
  projections: 0,
  ownerReloads: 0,
  refreshRequests: 0,
  coalescedRefreshes: 0,
  failedProjections: 0,
  syncRequests: 0,
  statusOnlyUpdates: 0,
  revisionChecks: 0,
  skippedUnchanged: 0,
  timeInvalidations: 0,
  projectionsByReason: {},
  lastProjectionMs: 0,
  lastReason: 'none'
};

/** Test/measurement hook: lifecycle counters for the current document. */
export function learningDataDiagnostics(): Diagnostics & {
  phase: LearningDataPhase;
  ownerKey: string;
  revision: number;
  refreshing: boolean;
  hasSnapshot: boolean;
} {
  return {
    ...diagnostics,
    phase: learningData.phase,
    ownerKey: learningData.ownerKey,
    revision: learningData.revision,
    refreshing: learningData.refreshing,
    hasSnapshot: learningData.snapshot !== null
  };
}

let started = false;
let mounted = false;
let loadToken = 0;
let inFlight: Promise<void> | null = null;
let queued = false;
let rerun = false;
let rerunReason: string | null = null;
let learningDataVersion = learningSyncState.dataVersion;
let trainingDataVersion = trainingSyncState.dataVersion;
/** Avoid starting duplicate sync rounds while a ledger's completeness is unresolved. */
let unresolvedSyncRequestedFor: string | null = null;
/** Persisted inputs behind the installed snapshot (wake/authoritative verification). */
let lastInputs: {
  evidenceRevision: number;
  trainingRevision: number;
  trainingAttemptCount: number;
  profile: number;
  recordCount: number;
  completedRecordCount: number | null;
  completedAt: string | null;
} | null = null;
let verifyInFlight: Promise<boolean> | null = null;
let timeTimer: ReturnType<typeof setTimeout> | undefined;
let scheduledBoundary: number | null = null;
let lastWakeCheckAt = 0;

function identity(): { owner: string; generation: number } {
  const session = getAuthSession();
  return { owner: getTrainingOwner(), generation: session.generation };
}

/**
 * Unresolved authentication must not render as confirmed state: if a failed
 * credential cleanup left storage blocked, wait for an explicit retry instead
 * of presenting the guest partition as the current account.
 */
function authUnresolved(): boolean {
  return isAuthStorageBlocked();
}

function failUnresolvedAuth() {
  learningData.phase = 'failed';
  learningData.error = 'AUTH_STORAGE_UNAVAILABLE';
  learningData.snapshot = null;
  learningData.historyStatus = 'initializing';
  learningData.revision++;
  publish();
}

function resetForOwner(owner: string, generation: number) {
  loadToken++;
  unresolvedSyncRequestedFor = null;
  lastInputs = null;
  clearTimeout(timeTimer);
  timeTimer = undefined;
  scheduledBoundary = null;
  inFlight = null;
  queued = false;
  rerun = false;
  rerunReason = null;
  learningData.ownerKey = owner;
  learningData.sessionGeneration = generation;
  // Never keep another account's projection visible while its ledger loads.
  learningData.snapshot = null;
  learningData.phase = 'initializing';
  learningData.historyStatus = 'initializing';
  learningData.error = null;
  learningData.refreshing = false;
  learningData.readyAt = null;
  learningData.revision++;
  publish();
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
  learningData.historyStatus = historyStatus;
  const freshness = learningSyncFreshness(next.ownerKey);
  learningData.freshness = freshness.freshness;
  learningData.lastSyncedAt = freshness.lastSyncedAt;
  learningData.error = null;
  learningData.phase = 'ready';
  learningData.readyAt ??= Date.now();
  learningData.revision++;
  publish();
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
    scheduleProjection('time');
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
  learningData.historyStatus = historyStatus;
  learningData.snapshot = { ...snapshot, historyStatus };
  learningData.revision++;
  diagnostics.statusOnlyUpdates++;
  publish();
}

/** Project the current owner's snapshot. Concurrent callers share one read. */
async function project(reason: string): Promise<void> {
  if (!started) return;
  if (inFlight) {
    rerun = true;
    rerunReason ??= reason;
    diagnostics.coalescedRefreshes++;
    return inFlight;
  }
  let owner: string;
  try {
    owner = identity().owner;
  } catch {
    learningData.phase = 'failed';
    learningData.error = 'LEARNING_DATA_UNAVAILABLE';
    learningData.revision++;
    publish();
    return;
  }
  if (owner !== learningData.ownerKey) {
    // The auth/epoch subscription owns owner changes; do not project stale data.
    onIdentityChanged();
    return;
  }
  const token = ++loadToken;
  const began = Date.now();
  diagnostics.projections++;
  diagnostics.projectionsByReason[reason] = (diagnostics.projectionsByReason[reason] ?? 0) + 1;
  diagnostics.lastReason = reason;
  if (learningData.snapshot?.ownerKey === owner) learningData.refreshing = true;
  else learningData.phase = 'initializing';
  publish();
  inFlight = (async () => {
    try {
      const snapshot = await loadOwnerLearningSnapshot(owner);
      if (token !== loadToken || !started) return;
      if (identity().owner !== owner) return;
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
      publish();
    } finally {
      if (token === loadToken) {
        diagnostics.lastProjectionMs = Date.now() - began;
        learningData.refreshing = false;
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
        const nextReason = rerunReason ?? 'rerun';
        rerunReason = null;
        void project(nextReason);
      }
    }
  }
}

/** Coalesce bursts of data-change notifications into one projection. */
function scheduleProjection(reason: string) {
  diagnostics.refreshRequests++;
  if (queued) {
    diagnostics.coalescedRefreshes++;
    rerunReason ??= reason;
    return;
  }
  queued = true;
  queueMicrotask(() => {
    queued = false;
    const nextReason = rerunReason ?? reason;
    rerunReason = null;
    void project(nextReason);
  });
}

function onIdentityChanged() {
  if (authUnresolved()) {
    failUnresolvedAuth();
    return;
  }
  let next: { owner: string; generation: number };
  try {
    next = identity();
  } catch {
    resetForOwner('unclaimed', 0);
    learningData.phase = 'failed';
    learningData.error = 'LEARNING_DATA_UNAVAILABLE';
    publish();
    return;
  }
  if (next.owner === learningData.ownerKey) {
    // A token refresh keeps the owner; content stays valid.
    learningData.sessionGeneration = next.generation;
    return;
  }
  resetForOwner(next.owner, next.generation);
  diagnostics.ownerReloads++;
  void project('owner');
}

function onLearningSync(state: LearningSyncSnapshot) {
  if (state.owner !== learningData.ownerKey) return;
  const freshness = learningSyncFreshness(learningData.ownerKey);
  learningData.freshness = freshness.freshness;
  learningData.lastSyncedAt = freshness.lastSyncedAt;
  reResolveStatus();
  if (state.dataVersion !== learningDataVersion) {
    learningDataVersion = state.dataVersion;
    scheduleProjection('learning-data');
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
  scheduleProjection('training-data');
}

/**
 * Start the document lifecycle as early as possible (root layout script).
 * Safe during prerender; idempotent; concurrent callers share one projection.
 */
export function primeLearningData(): void {
  if (typeof window === 'undefined') return;
  if (started) {
    diagnostics.initializationReentries++;
    return;
  }
  started = true;
  diagnostics.initializations++;
  if (authUnresolved()) {
    failUnresolvedAuth();
    return;
  }
  let next: { owner: string; generation: number };
  try {
    next = identity();
  } catch {
    learningData.ownerKey = 'unclaimed';
    learningData.phase = 'failed';
    learningData.error = 'LEARNING_DATA_UNAVAILABLE';
    publish();
    return;
  }
  if (learningData.snapshot && learningData.snapshot.ownerKey !== next.owner)
    learningData.snapshot = null;
  learningData.ownerKey = next.owner;
  learningData.sessionGeneration = next.generation;
  learningData.phase = 'initializing';
  learningData.revision++;
  publish();
  void project('initial');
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
    let evidence = {
      revision: 0,
      recordCount: 0,
      completedRecordCount: null as number | null,
      initialSyncCompletedAt: null as string | null
    };
    const evidenceDb = await openLearningEvidenceDb();
    try {
      evidence = await createLearningEvidenceRepository(evidenceDb, ownerKey).getInputFingerprint();
    } finally {
      evidenceDb.close();
    }
    let training = 0;
    let trainingAttemptCount = 0;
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
async function verifyInputs(reason: string): Promise<boolean> {
  if (!started) return false;
  if (verifyInFlight) return verifyInFlight;
  const ownerKey = learningData.ownerKey;
  verifyInFlight = (async () => {
    const next = await readInputRevisions(ownerKey);
    if (!started || learningData.ownerKey !== ownerKey) return false;
    if (!next) {
      scheduleProjection(reason);
      return true;
    }
    if (
      !lastInputs ||
      next.evidenceRevision !== lastInputs.evidenceRevision ||
      next.trainingRevision !== lastInputs.trainingRevision ||
      next.trainingAttemptCount !== lastInputs.trainingAttemptCount ||
      next.profile !== lastInputs.profile ||
      next.recordCount !== lastInputs.recordCount ||
      next.completedRecordCount !== lastInputs.completedRecordCount ||
      next.completedAt !== lastInputs.completedAt
    ) {
      scheduleProjection(reason);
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
  const unsubscribeUser = user.subscribe(() => onIdentityChanged());
  const unsubscribeEpoch = subscribeTrainingEpoch(() => onIdentityChanged());
  const unsubscribeLearning = subscribeLearningSync(onLearningSync);
  const unsubscribeTraining = subscribeTrainingSync(onTrainingSync);
  const unsubscribeData = subscribeTrainingDataChanges(({ ownerKey, scope, content }) => {
    // Profile settings change the learning policy input; all other data changes
    // arrive through the runtimes' content dataVersions.
    if (scope === 'settings' && content && ownerKey === learningData.ownerKey)
      scheduleProjection('profile');
  });
  const wake = () => {
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastWakeCheckAt < WAKE_TRIGGER_COALESCE_MS) {
      diagnostics.coalescedRefreshes++;
      return;
    }
    lastWakeCheckAt = now;
    // A boundary that passed while the tab was hidden must be applied promptly.
    if (scheduledBoundary !== null && scheduledBoundary <= now) {
      diagnostics.timeInvalidations++;
      scheduleProjection('time');
      return;
    }
    void verifyInputs('wake');
  };
  const storage = (event: StorageEvent) => {
    if (event.key === null) {
      // localStorage.clear() can remove profile settings; verify persisted inputs.
      void verifyInputs('storage');
      return;
    }
    if (event.key.startsWith('cw.settings.v1') || event.key.startsWith('cw.settings.updated_at.v1'))
      scheduleProjection('profile');
  };
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  window.addEventListener('storage', storage);
  document.addEventListener('visibilitychange', wake);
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
    window.removeEventListener('focus', wake);
    window.removeEventListener('online', wake);
    window.removeEventListener('storage', storage);
    document.removeEventListener('visibilitychange', wake);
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
  const changed = await verifyInputs('authoritative-use');
  if (changed || learningData.ownerKey !== ownerKey) return null;
  return learningData.snapshot?.ownerKey === ownerKey ? learningData.snapshot : null;
}

/**
 * Re-read the ledger after an explicit local replacement (progress reset,
 * account deletion, or a manual storage reset) so a stale ready projection
 * cannot survive the change.
 */
export function invalidateLearningData(): void {
  if (typeof window === 'undefined') return;
  if (!started) {
    primeLearningData();
    return;
  }
  learningData.error = null;
  scheduleProjection('invalidate');
}

/**
 * Explicit re-check after a local mutation that did not publish a content
 * revision through a runtime (tests, one-off tooling, or external storage
 * changes). Reads only persisted revisions; projects only when they changed.
 */
export async function refreshLearningData(reason = 'manual'): Promise<void> {
  if (typeof window === 'undefined') return;
  if (!started) {
    primeLearningData();
    return;
  }
  await verifyInputs(reason);
}

/** Retry a failed initialization or a failed background refresh. */
export function retryLearningData(): void {
  if (typeof window === 'undefined') return;
  // initAuth can recover a blocked store once cleanup is confirmed or storage is empty.
  if (authUnresolved()) initAuth();
  learningData.error = null;
  if (!started) {
    primeLearningData();
    return;
  }
  if (learningData.snapshot) scheduleProjection('retry');
  else {
    learningData.phase = 'initializing';
    publish();
    void project('retry');
  }
}
