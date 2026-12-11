import { getAuthAccountId } from './auth';

const prefix = 'morsewell.training-epoch.';
const changedEvent = 'morsewell:training-epoch';

export function trainingEpoch(owner: string): number {
  return Number(owner.split(':')[2] ?? 1);
}

export function trainingEpochKey(accountId: string) {
  return prefix + accountId;
}

// Generation one retains the existing IndexedDB partition for legacy records.
// A writer holding an older owner key can never populate the new partition.
export function getTrainingOwner(): string {
  const id = getAuthAccountId();
  if (!id || typeof window === 'undefined') return 'unclaimed';
  const epoch = Number(window.localStorage?.getItem(trainingEpochKey(id)) ?? 1);
  if (!Number.isSafeInteger(epoch) || epoch < 1)
    throw new Error('Invalid stored training generation');
  return epoch === 1 ? `account:${id}` : `account:${id}:${epoch}`;
}

/**
 * Render-safe owner resolution. Fenced mutation paths keep using the throwing
 * `getTrainingOwner()`; pages and components use this so corrupt storage shows
 * a recovery state instead of crashing the route.
 */
export type TrainingOwnerResolution = { ok: true; owner: string } | { ok: false };

export function tryGetTrainingOwner(): TrainingOwnerResolution {
  try {
    return { ok: true, owner: getTrainingOwner() };
  } catch {
    return { ok: false };
  }
}

/**
 * Remove a corrupt generation pointer for the signed-in account after explicit
 * user confirmation. No learning records are deleted; the account falls back to
 * its generation-one partition and the next load recovers normally.
 */
export function resetInvalidTrainingEpoch(): boolean {
  const id = getAuthAccountId();
  if (!id || typeof window === 'undefined') return false;
  try {
    window.localStorage?.removeItem(trainingEpochKey(id));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(changedEvent));
  return true;
}

export function publishTrainingEpoch(accountId: string, epoch: number) {
  localStorage.setItem(trainingEpochKey(accountId), String(epoch));
  window.dispatchEvent(new Event(changedEvent));
}

export function subscribeTrainingEpoch(changed: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(prefix)) changed();
  };
  window.addEventListener(changedEvent, changed);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(changedEvent, changed);
    window.removeEventListener('storage', storage);
  };
}
