/** Keep the page and its failed write queue alive until navigation is saved or explicitly discarded. */
export interface SessionNavigationPersistence {
  abandon(): void;
  flushPersistence(): Promise<boolean>;
}

export interface PendingSessionNavigation {
  /** A cancelled Back/Forward traversal must be restored before replaying its original delta. */
  restored: Promise<void>;
  resume(): void | Promise<void>;
}

/** True when a session URL was reached by reload or Back/Forward history traversal. */
export function isHistoryReturnNavigation(
  navigationType: string,
  documentNavigationType?: string
): boolean {
  if (navigationType === 'popstate') return true;
  if (navigationType !== 'enter') return false;
  const type =
    documentNavigationType ??
    (typeof performance !== 'undefined'
      ? (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)
          ?.type
      : undefined);
  return type === 'reload' || type === 'back_forward';
}

export async function saveBeforeSessionNavigation(
  controller: SessionNavigationPersistence,
  navigation: PendingSessionNavigation,
  { discard = false, isActive = () => true }: { discard?: boolean; isActive?: () => boolean } = {}
): Promise<boolean> {
  controller.abandon();
  if (!discard && !(await controller.flushPersistence())) return false;
  await navigation.restored;
  if (!isActive()) return false;
  await navigation.resume();
  return true;
}
