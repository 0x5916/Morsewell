import { getTrainingOwner, subscribeTrainingEpoch } from './training-owner';
import { requestTrainingData } from './account-data';
export { getTrainingOwner } from './training-owner';
import { getAuthSession, isAuthSessionCurrent, user } from './auth';
import { createSyncState } from './sync-state.svelte';
import { openTrainingDb } from './data/training-db';
import {
  createTrainingSyncRepository,
  getTrainingInstallationId,
  subscribeTrainingDataChanges
} from './data/training-sync-repository';
import { synchronizeTraining, TrainingSyncError } from './training-sync-engine';
import { REQUEST_TIMEOUT_MS, RequestTimeoutError } from './request-timeout';
import { listenForWake, isSyncFresh } from './sync-policy';

const {
  state: trainingSyncState,
  publish,
  subscribe: subscribeTrainingSync,
  diagnostics,
  snapshotDiagnostics: trainingSyncDiagnostics,
  countTrigger
} = createSyncState({ rejected: 0 });
export { trainingSyncState, subscribeTrainingSync, trainingSyncDiagnostics };
export type TrainingSyncSnapshot = typeof trainingSyncState;
let mounts = 0;
let disposeRuntime: (() => void) | null = null;
let controller = new AbortController();
let inFlight: {
  owner: string;
  generation: number;
  promise: Promise<void>;
  rerun: boolean;
  rerunForce: boolean;
} | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let mounted = false;
async function readStatus(owner: string) {
  const db = await openTrainingDb();
  try {
    const repo = createTrainingSyncRepository(db, owner);
    const [pending, failures, lastSyncedAt] = await Promise.all([
      repo.countPending(),
      repo.getFailures(),
      repo.getLastSyncedAt()
    ]);
    return { pending, rejected: failures.length, error: null, lastSyncedAt };
  } finally {
    db.close();
  }
}
async function refreshStatus(owner: string, generation: number) {
  const { pending, rejected, error, lastSyncedAt } = await readStatus(owner);
  if (mounted && getAuthSession().generation === generation && getTrainingOwner() === owner) {
    const effectiveError = error ?? trainingSyncState.error;
    publish({
      pending,
      rejected,
      error: effectiveError,
      lastSyncedAt,
      ...(pending > 0 || rejected > 0 || effectiveError !== null ? { synced: false } : {})
    });
  }
}

function currentOwner(): string | null {
  try {
    return getTrainingOwner();
  } catch {
    return null;
  }
}

function scheduleRetry(error: unknown) {
  clearTimeout(timer);
  const retryOwner = currentOwner();
  if (!mounted || !retryOwner?.startsWith('account:')) return;
  const delay = Math.max(
    error instanceof RequestTimeoutError ? REQUEST_TIMEOUT_MS : 0,
    error instanceof TrainingSyncError ? error.retryAfterMs : 0,
    Math.min(60_000, 1000 * 2 ** Math.min(failures++, 6))
  );
  timer = setTimeout(() => {
    void syncTrainingNow({ force: true, reason: 'retry' });
  }, delay);
}

export interface TrainingSyncOptions {
  /** Manual refresh, retry and recovery bypass the freshness window. */
  force?: boolean;
  reason?: string;
}

/** Run one account's uploads and downloads under an origin-wide cooperative lock. */
export async function syncTrainingNow(options: TrainingSyncOptions = {}): Promise<void> {
  const resolvedOwner = currentOwner();
  if (!mounted || !resolvedOwner?.startsWith('account:') || !navigator.onLine) {
    if (mounted && resolvedOwner === null)
      publish({ syncing: false, error: 'TRAINING_OWNER_UNAVAILABLE' });
    return;
  }
  const reason = options.reason ?? 'other';
  countTrigger(reason);
  const session = getAuthSession();
  const owner = resolvedOwner;
  if (inFlight?.generation === session.generation && inFlight.owner === owner) {
    inFlight.rerun = true;
    inFlight.rerunForce ||= options.force === true;
    return inFlight.promise;
  }
  const signal = controller.signal;
  const current = () =>
    mounted && !signal.aborted && isAuthSessionCurrent(session) && currentOwner() === owner;
  const entry = {
    owner,
    generation: session.generation,
    promise: Promise.resolve(),
    rerun: false,
    rerunForce: false
  };
  diagnostics.rounds++;
  const began = Date.now();
  entry.promise = Promise.resolve().then(async () => {
    let error: string | null = null;
    let backoff: (() => void) | undefined;
    try {
      const run = async () => {
        if (!current()) return;
        const db = await openTrainingDb();
        try {
          const repository = createTrainingSyncRepository(db, owner);
          if (!options.force) {
            // Automatic triggers skip the network only when nothing is pending
            // and the last successful round is still fresh.
            const [pending, lastSyncedAt] = await Promise.all([
              repository.countPending(),
              repository.getLastSyncedAt()
            ]);
            if (
              pending === 0 &&
              isSyncFresh(lastSyncedAt) &&
              !trainingSyncState.error &&
              current()
            ) {
              diagnostics.skippedFresh++;
              diagnostics.lastSkipReason = reason;
              if (current())
                publish({
                  pending: 0,
                  lastSyncedAt,
                  synced: true,
                  version: trainingSyncState.version + 1
                });
              return;
            }
          } else diagnostics.forcedRounds++;
          if (!current()) return;
          diagnostics.networkRounds++;
          publish({ syncing: true });
          const clientId = await getTrainingInstallationId(db);
          if (!current()) return;
          await synchronizeTraining({
            owner,
            clientId,
            repository,
            isCurrent: current,
            request: (path, init) => {
              if (!current()) throw new DOMException('Training owner changed', 'AbortError');
              return requestTrainingData(owner, path, { ...init, signal });
            }
          });
          if (current()) await repository.markSynced();
        } finally {
          db.close();
        }
      };
      if (navigator.locks?.request)
        await navigator.locks.request(`ditpath:training:${owner}`, { signal }, run);
      else await run();
      if (current()) failures = 0;
    } catch (cause) {
      error = cause instanceof TrainingSyncError ? cause.code : 'TRAINING_SYNC_FAILED';
      if (!(cause instanceof TrainingSyncError && cause.permanent))
        backoff = () => scheduleRetry(cause);
    }

    let pending = trainingSyncState.pending;
    let rejected = trainingSyncState.rejected;
    let lastSyncedAt = trainingSyncState.lastSyncedAt;
    if (current()) {
      try {
        const status = await readStatus(owner);
        pending = status.pending;
        rejected = status.rejected;
        error = status.error ?? error;
        lastSyncedAt = status.lastSyncedAt;
      } catch {
        error = 'TRAINING_STORAGE_FAILED';
      }
    }
    if (inFlight !== entry) return;
    inFlight = null;
    diagnostics.lastRoundMs = Date.now() - began;
    if (!current()) return;
    backoff?.();
    // An idle subscriber can retry immediately, including from inside publish().
    publish({
      pending,
      rejected,
      error,
      lastSyncedAt,
      synced: pending === 0 && error === null && rejected === 0,
      syncing: false
    });
    // A local save that arrived while this round was in flight is its own
    // trigger; the previous round's outcome must not drop it. A subscriber may
    // have started the next round synchronously from publish(), in which case
    // hand the queued rerun to that round instead of starting a third one.
    if (entry.rerun && current()) {
      const active = inFlight as typeof entry | null;
      if (active) {
        active.rerun = true;
        active.rerunForce ||= options.force === true || entry.rerunForce;
      } else void syncTrainingNow({ force: options.force || entry.rerunForce, reason: 'rerun' });
    }
  });
  inFlight = entry;
  clearTimeout(timer);
  if (!options.force) {
    // The freshness decision happens after the status read; do not flash a
    // syncing state for a round that may be skipped.
  }
  return entry.promise;
}

export async function getUnclaimedTrainingCount(): Promise<number> {
  const db = await openTrainingDb();
  try {
    return await createTrainingSyncRepository(db, getTrainingOwner()).getUnclaimedCount();
  } finally {
    db.close();
  }
}

/** Called only by the explicit account import action; old queues are never resubmitted. */
export async function importUnclaimedTraining(): Promise<number> {
  const owner = getTrainingOwner(),
    session = getAuthSession();
  if (!owner.startsWith('account:'))
    throw new Error('Training import requires a signed-in account');
  const db = await openTrainingDb();
  try {
    const installation = await getTrainingInstallationId(db);
    if (!isAuthSessionCurrent(session) || getTrainingOwner() !== owner)
      throw new DOMException('Training owner changed', 'AbortError');
    // The repository's post-commit notification triggers one automatic upload.
    return await createTrainingSyncRepository(db, owner).importUnclaimed(
      installation,
      () => isAuthSessionCurrent(session) && getTrainingOwner() === owner
    );
  } finally {
    db.close();
  }
}

/** Acknowledge permanently rejected uploads and stop retrying them. */
export async function discardRejectedTraining(): Promise<number> {
  const owner = currentOwner();
  if (!owner?.startsWith('account:')) return 0;
  const session = getAuthSession();
  const db = await openTrainingDb();
  try {
    const count = await createTrainingSyncRepository(db, owner).discardRejected();
    if (mounted && isAuthSessionCurrent(session) && currentOwner() === owner) {
      await refreshStatus(owner, session.generation);
      if (count > 0 && currentOwner() === owner) void syncTrainingNow({ reason: 'local' });
    }
    return count;
  } finally {
    db.close();
  }
}

/** Browser resources are created only when the root layout mounts. */
export function initializeTrainingSync(): () => void {
  if (typeof window === 'undefined') return () => {};
  mounts++;
  if (!disposeRuntime) {
    mounted = true;
    let authGeneration = -1;
    const authChanged = () => {
      const session = getAuthSession();
      const resolved = currentOwner();
      if (resolved === null) {
        publish({ syncing: false, synced: false, error: 'TRAINING_OWNER_UNAVAILABLE' });
        return;
      }
      const owner = resolved;
      if (session.generation === authGeneration && owner === trainingSyncState.owner) return;
      authGeneration = session.generation;
      controller.abort();
      inFlight = null;
      controller = new AbortController();
      clearTimeout(timer);
      failures = 0;
      publish({
        owner,
        pending: 0,
        rejected: 0,
        error: null,
        syncing: false,
        synced: false,
        lastSyncedAt: null,
        version: trainingSyncState.version + 1
      });
      void refreshStatus(owner, session.generation).catch(() => {});
      void syncTrainingNow({ reason: 'startup' });
    };
    const unsubscribeUser = user.subscribe(authChanged);
    const unsubscribeEpoch = subscribeTrainingEpoch(authChanged);
    const channel =
      typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ditpath:training');
    const changed = (
      owner: string,
      scope: string | undefined,
      local: boolean,
      content: boolean
    ) => {
      if (owner !== getTrainingOwner()) return;
      if (scope === 'checkpoint') return;
      // Evidence and pilot data are not part of the learning snapshot, and
      // outbox bookkeeping cannot change projected training content.
      if (scope === 'learning-evidence' || scope === 'settings' || !content) {
        diagnostics.statusPublications++;
        return;
      }
      diagnostics.contentPublications++;
      publish({
        version: trainingSyncState.version + 1,
        ...(scope === 'learning-pilot' ? {} : { dataVersion: trainingSyncState.dataVersion + 1 }),
        ...(local ? { synced: false } : {})
      });
      if (scope === 'learning-pilot') return;
      void refreshStatus(owner, getAuthSession().generation).catch(() => {});
      if (local && owner === getTrainingOwner()) void syncTrainingNow({ reason: 'local' });
    };
    const unsubscribeData = subscribeTrainingDataChanges(({ ownerKey, local, scope, content }) => {
      changed(ownerKey, scope, local, content);
      channel?.postMessage({ owner: ownerKey, local, scope, content });
    });
    if (channel)
      channel.onmessage = (event) => {
        changed(
          String(event.data?.owner),
          event.data?.scope,
          event.data?.local === true,
          event.data?.content !== false
        );
      };
    const stopWake = listenForWake(
      (reason) => void syncTrainingNow({ reason }),
      () => diagnostics.coalescedTriggers++
    );
    disposeRuntime = () => {
      mounted = false;
      controller.abort();
      clearTimeout(timer);
      unsubscribeUser();
      unsubscribeEpoch();
      unsubscribeData();
      channel?.close();
      stopWake();
    };
  }
  return () => {
    if (--mounts === 0) {
      disposeRuntime?.();
      disposeRuntime = null;
    }
  };
}
