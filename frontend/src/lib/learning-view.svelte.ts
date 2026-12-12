import { loadLearningSnapshot, type LearningSnapshot } from './data/learning-snapshot';
import { currentLearningSyncState } from './learning-sync.svelte';
import { resolveHistoryStatus } from './learning-history-status';

/**
 * Project one owner's learning snapshot and resolve its render-visible history
 * status. Content completeness comes from the ledger; synchronization state is
 * consulted only to distinguish `initializing` from `unavailable` for genuinely
 * unknown history. Shared lifecycle state is owned by learning-data-state.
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
