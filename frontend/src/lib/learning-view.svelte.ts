import { loadLearningSnapshot, type LearningSnapshot } from './data/learning-snapshot';
import { currentLearningSyncState, subscribeLearningSync } from './learning-sync.svelte';
import { getTrainingOwner, subscribeTrainingSync } from './training-sync.svelte';
import { isHistoryReady, resolveHistoryStatus } from './learning-history-status';

/**
 * Project one owner's learning snapshot and resolve its render-visible history
 * status. Content completeness comes from the ledger; synchronization state is
 * consulted only to distinguish `initializing` from `unavailable` for genuinely
 * unknown history. A ready projection is never downgraded by sync activity.
 */
export async function loadOwnerLearningSnapshot(ownerKey: string): Promise<LearningSnapshot> {
  const snapshot = await loadLearningSnapshot({ ownerKey });
  const historyStatus = resolveHistoryStatus({
    ownerKey,
    completeness: snapshot.historyCompleteness,
    sync: currentLearningSyncState()
  });
  return historyStatus === snapshot.historyStatus ? snapshot : { ...snapshot, historyStatus };
}

/** Mounted pages share the same projection and owner fence. No browser work during prerender. */
export function createLearningView() {
  let snapshot = $state.raw<LearningSnapshot | null>(null);
  let failed = $state(false);
  let active = false,
    generation = 0;
  async function refresh() {
    const ownerKey = getTrainingOwner(),
      request = ++generation,
      previous = snapshot;
    if (snapshot?.ownerKey !== ownerKey) snapshot = null;
    try {
      const result = await loadOwnerLearningSnapshot(ownerKey);
      if (active && request === generation && getTrainingOwner() === ownerKey) {
        // Completeness is monotonic for an owner: background synchronization,
        // pending writes or a transient failure must not turn a settled,
        // usable projection back into a recovery state.
        if (
          previous &&
          previous.ownerKey === ownerKey &&
          isHistoryReady(previous.historyStatus) &&
          !isHistoryReady(result.historyStatus)
        ) {
          failed = false;
          return;
        }
        snapshot = result;
        failed = false;
      }
    } catch {
      if (active && request === generation) failed = true;
    }
  }
  return {
    get snapshot() {
      return snapshot;
    },
    get failed() {
      return failed;
    },
    refresh,
    start() {
      active = true;
      const training = subscribeTrainingSync(() => void refresh());
      const learning = subscribeLearningSync(() => void refresh());
      const wake = () => void refresh();
      window.addEventListener('focus', wake);
      return () => {
        active = false;
        generation++;
        training();
        learning();
        window.removeEventListener('focus', wake);
      };
    }
  };
}
