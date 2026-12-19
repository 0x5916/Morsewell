import { apiFetch, getAuthSession, assertAuthSessionCurrent } from './auth';
import { trainingClockOffset } from './data/owned-training';
import { clearLearningPartition, type ResetWindow } from './data/clear-account';
import { CW_STORAGE_KEYS } from './storageKeys';
import { LOCALE_PREFERENCE_STORAGE_KEY } from './locale';
import {
  getTrainingOwner,
  publishTrainingEpoch,
  trainingEpoch,
  trainingEpochKey
} from './training-owner';

const header = 'X-Training-Epoch';

async function adoptEpoch(owner: string, next: number, boundary: ResetWindow | undefined) {
  if (getTrainingOwner() !== owner) throw new DOMException('Training owner changed', 'AbortError');
  if (next <= trainingEpoch(owner) || !Number.isSafeInteger(next))
    throw new Error('Invalid training generation');
  // Publish only after all three databases have been cleared. A storage failure
  // leaves the previous generation fenced at the server and can safely retry.
  // Only offline work recorded after the server reset is carried forward.
  const accountId = owner.split(':')[1];
  const nextOwner = next === 1 ? `account:${accountId}` : `account:${accountId}:${next}`;
  await clearLearningPartition(owner, false, nextOwner, boundary);
  if (getTrainingOwner() === owner) {
    publishTrainingEpoch(accountId, next);
  }
}

// The server samples its clock between dispatch and receipt. A delayed
// response gives an interval, never a precise reset instant. Older servers
// and migrated generations may supply no usable timestamp at all.
function resetWindow(response: Response, sent: number): ResetWindow | undefined {
  const received = performance.timeOrigin + performance.now();
  const timestamp = (header: string) => {
    const value = response.headers.get(header) ?? '';
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
      ? Date.parse(value)
      : NaN;
  };
  const reset = timestamp('X-Training-Reset-At');
  const server = timestamp('X-Training-Server-Time');
  if (!(reset > 0 && server >= reset)) return;
  const age = server - reset;
  return {
    // Only a successful local DELETE rules out a legacy settings backfill.
    // Leave room for millisecond rounding in both timestamps.
    earliest: response.status === 204 ? sent - age - 2 : -Infinity,
    latest: received - age + 2,
    clockOffsetMs: trainingClockOffset()
  };
}

export async function requestTrainingData(owner: string, path: string, init: RequestInit = {}) {
  if (getTrainingOwner() !== owner) throw new DOMException('Training owner changed', 'AbortError');
  const headers = new Headers(init.headers);
  if (init.method && init.method !== 'GET' && trainingEpoch(owner) > 1)
    headers.set(header, String(trainingEpoch(owner)));
  const sent = performance.timeOrigin + performance.now();
  const res = await apiFetch(path, { ...init, headers });
  const next = Number(res.headers.get(header));
  if ((res.ok || res.status === 409 || res.status === 410) && next > trainingEpoch(owner)) {
    await adoptEpoch(owner, next, resetWindow(res, sent));
    throw new DOMException('Training history changed', 'AbortError');
  }
  return res;
}

export async function resetAccountProgress(signal: AbortSignal) {
  const owner = getTrainingOwner();
  if (!owner.startsWith('account:')) throw new Error('Sign in required');
  const session = getAuthSession();
  const sent = performance.timeOrigin + performance.now();
  const res = await apiFetch('/user/progress', {
    method: 'DELETE',
    headers: { [header]: String(trainingEpoch(owner)) },
    signal
  });
  // A lost response may have committed the previous reset. Adopt the server's
  // generation without issuing a second deletion against newly recorded work.
  if (res.status !== 204 && res.status !== 409) throw new Error('Progress reset failed');
  const next = Number(res.headers.get(header));
  await adoptEpoch(owner, next, resetWindow(res, sent));
  assertAuthSessionCurrent(session);
  if (res.status === 409) throw new Error('Progress changed, confirm the reset again');
}

export async function clearDeletedAccountData(owner: string) {
  try {
    await clearLearningPartition(owner, true);
  } finally {
    const id = owner.split(':')[1];
    for (const key of [CW_STORAGE_KEYS.cwSettings, CW_STORAGE_KEYS.cwSettingsUpdatedAt])
      localStorage.removeItem(`${key}.account.${id}`);
    // Training position is generation-scoped after a reset.
    const account = `account:${id}`;
    const legacyAccount = `account.${id}`;
    for (const key of Object.keys(localStorage))
      if (
        [CW_STORAGE_KEYS.lesson, CW_STORAGE_KEYS.pageSettingsUpdatedAt].some(
          (name) =>
            key.startsWith(`${name}.${account}`) || key.startsWith(`${name}.${legacyAccount}`)
        ) ||
        key.startsWith(`${LOCALE_PREFERENCE_STORAGE_KEY}.${account}`) ||
        key === `${LOCALE_PREFERENCE_STORAGE_KEY}.${legacyAccount}`
      )
        localStorage.removeItem(key);
    localStorage.removeItem(trainingEpochKey(id));
  }
}
