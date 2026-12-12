import { getTrainingOwner, subscribeTrainingEpoch } from './training-owner';
import { requestTrainingData } from './account-data';
export { getTrainingOwner } from './training-owner';
import { getAuthSession, isAuthSessionCurrent, user } from './auth';
import { SvelteSet } from 'svelte/reactivity';
import { openTrainingDb } from './data/training-db';
import {
  createTrainingSyncRepository,
  getTrainingInstallationId,
  subscribeTrainingDataChanges
} from './data/training-sync-repository';
import { synchronizeTraining, TrainingSyncError } from './training-sync-engine';
import { REQUEST_TIMEOUT_MS, RequestTimeoutError } from './request-timeout';
import { WAKE_TRIGGER_COALESCE_MS, isSyncFresh } from './sync-policy';

export interface TrainingSyncSnapshot {
  owner: string;
  pending: number;
  error: string | null;
  syncing: boolean;
  synced: boolean;
  /** Page-facing version: bumps for owner changes and content updates pages read. */
  version: number;
  /** Learning-projection version: bumps only for projected training content. */
  dataVersion: number;
  lastSyncedAt: string | null;
}
class SyncState implements TrainingSyncSnapshot {
  owner = $state('unclaimed');
  pending = $state(0);
  error = $state<string | null>(null);
  syncing = $state(false);
  synced = $state(false);
  version = $state(0);
  dataVersion = $state(0);
  lastSyncedAt = $state<string | null>(null);
}
export const trainingSyncState = new SyncState();
const listeners = new SvelteSet<(state: TrainingSyncSnapshot) => void>();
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
export function trainingSyncDiagnostics() {
  return { ...diagnostics, triggers: { ...diagnostics.triggers } };
}
function countTrigger(reason: string) {
  diagnostics.triggers[reason] = (diagnostics.triggers[reason] ?? 0) + 1;
}

const snapshot = (): TrainingSyncSnapshot => ({
  owner: trainingSyncState.owner,
  pending: trainingSyncState.pending,
  error: trainingSyncState.error,
  syncing: trainingSyncState.syncing,
  synced: trainingSyncState.synced,
  version: trainingSyncState.version,
  dataVersion: trainingSyncState.dataVersion,
  lastSyncedAt: trainingSyncState.lastSyncedAt
});
function publish(patch: Partial<TrainingSyncSnapshot>) {
  Object.assign(trainingSyncState, patch);
  const next = snapshot();
  for (const listener of listeners) listener(next);
}
export function subscribeTrainingSync(listener: (state: TrainingSyncSnapshot) => void) {
  listeners.add(listener);
  listener(snapshot());
  return () => {
    listeners.delete(listener);
  };
}
async function readStatus(owner: string) {
  const db = await openTrainingDb();
  try {
    const repo = createTrainingSyncRepository(db, owner);
    const [pending, rejected, lastSyncedAt] = await Promise.all([
      repo.countPending(),
      repo.getFailures(),
      repo.getLastSyncedAt()
    ]);
    return { pending, error: rejected[0]?.permanentError ?? null, lastSyncedAt };
  } finally {
    db.close();
  }
}
async function refreshStatus(owner: string, generation: number) {
  const { pending, error, lastSyncedAt } = await readStatus(owner);
  if (mounted && getAuthSession().generation === generation && getTrainingOwner() === owner)
    publish({
      pending,
      error: error ?? trainingSyncState.error,
      lastSyncedAt,
      ...(pending > 0 ? { synced: false } : {})
    });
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

    const syncSucceeded = error === null;
    let pending = trainingSyncState.pending;
    let lastSyncedAt = trainingSyncState.lastSyncedAt;
    if (current()) {
      try {
        const status = await readStatus(owner);
        pending = status.pending;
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
      error,
      lastSyncedAt,
      synced: pending === 0 && error === null,
      syncing: false
    });
    if (entry.rerun && syncSucceeded && !inFlight && current())
      void syncTrainingNow({ force: options.force || entry.rerunForce, reason: 'rerun' });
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
    const count = await createTrainingSyncRepository(db, owner).importUnclaimed(installation);
    if (isAuthSessionCurrent(session)) void syncTrainingNow({ reason: 'local' });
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
      // Evidence and pilot data are not part of the learning snapshot, and
      // outbox bookkeeping cannot change projected training content.
      if (scope === 'learning-evidence' || scope === 'settings') {
        diagnostics.statusPublications++;
        return;
      }
      if (!content) {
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
    const wake = (reason: string) => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastWakeAt < WAKE_TRIGGER_COALESCE_MS) {
        diagnostics.coalescedTriggers++;
        return;
      }
      lastWakeAt = now;
      void syncTrainingNow({ reason });
    };
    const online = () => wake('online');
    const focus = () => wake('wake');
    const visibility = () => wake('wake');
    window.addEventListener('online', online);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visibility);
    disposeRuntime = () => {
      mounted = false;
      controller.abort();
      clearTimeout(timer);
      unsubscribeUser();
      unsubscribeEpoch();
      unsubscribeData();
      channel?.close();
      window.removeEventListener('online', online);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visibility);
    };
  }
  return () => {
    if (--mounts === 0) {
      disposeRuntime?.();
      disposeRuntime = null;
    }
  };
}
