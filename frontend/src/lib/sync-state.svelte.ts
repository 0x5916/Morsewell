import { SvelteSet } from 'svelte/reactivity';

/** Each ledger owns its state. Svelte reads it directly and runtime listeners get snapshots. */
export function createSyncState<T extends object>(extra: T) {
  const state = $state({
    owner: 'unclaimed',
    pending: 0,
    error: null as string | null,
    syncing: false,
    synced: false,
    // Page updates include pilot history. Only dataVersion invalidates learning projections.
    version: 0,
    dataVersion: 0,
    lastSyncedAt: null as string | null,
    ...extra
  });
  const listeners = new SvelteSet<(snapshot: typeof state) => void>();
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
  return {
    state,
    diagnostics,
    snapshotDiagnostics: () => ({ ...diagnostics, triggers: { ...diagnostics.triggers } }),
    countTrigger(reason: string) {
      diagnostics.triggers[reason] = (diagnostics.triggers[reason] ?? 0) + 1;
    },
    publish(patch: Partial<typeof state>) {
      Object.assign(state, patch);
      const snapshot = { ...state };
      for (const listener of listeners) listener(snapshot);
    },
    subscribe(listener: (snapshot: typeof state) => void) {
      listeners.add(listener);
      listener({ ...state });
      return () => {
        listeners.delete(listener);
      };
    }
  };
}
