/**
 * In-process data-change notifications.
 *
 * `content` distinguishes a change to projected learning data (records,
 * attempts, sessions, completeness metadata, profile) from synchronization or
 * outbox bookkeeping that cannot alter a snapshot. Consumers that project the
 * learning policy must only re-project for content changes.
 */
export type DataChangeScope = 'learning-pilot' | 'learning-evidence' | 'settings' | 'checkpoint';
type DataChange = {
  ownerKey: string;
  local: boolean;
  content: boolean;
  scope?: DataChangeScope;
};
const listeners = new Set<(event: DataChange) => void>();
export function subscribeTrainingDataChanges(listener: (event: DataChange) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function notifyTrainingDataChange(
  ownerKey: string,
  local: boolean,
  scope?: DataChangeScope,
  content = true
): void {
  for (const listener of listeners)
    listener({ ownerKey, local, content, ...(scope ? { scope } : {}) });
}
