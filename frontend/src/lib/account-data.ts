import { apiFetch, getAuthSession, assertAuthSessionCurrent } from './auth';
import { clearLearningPartition } from './data/clear-account';
import { CW_STORAGE_KEYS } from './storageKeys';
import { LOCALE_PREFERENCE_STORAGE_KEY } from './locale';
import {
  getTrainingOwner,
  publishTrainingEpoch,
  trainingEpoch,
  trainingEpochKey
} from './training-owner';

const header = 'X-Training-Epoch';

async function adoptEpoch(owner: string, next: number, carryAfter: number) {
  if (next <= trainingEpoch(owner) || !Number.isSafeInteger(next))
    throw new Error('Invalid training generation');
  if (!Number.isFinite(carryAfter)) throw new Error('Invalid training reset boundary');
  // Publish only after all three databases have been cleared. A storage failure
  // leaves the previous generation fenced at the server and can safely retry.
  // Only offline work recorded after the server reset is carried forward.
  const accountId = owner.split(':')[1];
  const nextOwner = next === 1 ? `account:${accountId}` : `account:${accountId}:${next}`;
  await clearLearningPartition(owner, false, nextOwner, carryAfter);
  if (getTrainingOwner() === owner) {
    publishTrainingEpoch(accountId, next);
  }
}

/**
 * The reset generation carries its immutable server reset time together with
 * the server clock at response time. Project the reset instant into this
 * device's clock domain so offline records timestamped by the same device
 * compare correctly even when the device clock differs from the server.
 */
function resetBoundary(response: Response): number {
  const resetAt = Date.parse(response.headers.get('X-Training-Reset-At') ?? '');
  const serverTime = Date.parse(response.headers.get('X-Training-Server-Time') ?? '');
  if (!Number.isFinite(resetAt) || resetAt <= 0 || !Number.isFinite(serverTime))
    throw new Error('Training reset metadata unavailable');
  return resetAt + (Date.now() - serverTime);
}

export async function requestTrainingData(owner: string, path: string, init: RequestInit = {}) {
  if (getTrainingOwner() !== owner) throw new DOMException('Training owner changed', 'AbortError');
  const headers = new Headers(init.headers);
  if (init.method && init.method !== 'GET' && trainingEpoch(owner) > 1)
    headers.set(header, String(trainingEpoch(owner)));
  const res = await apiFetch(path, { ...init, headers });
  const next = Number(res.headers.get(header));
  if ((res.ok || res.status === 409 || res.status === 410) && next > trainingEpoch(owner)) {
    await adoptEpoch(owner, next, resetBoundary(res));
    throw new DOMException('Training history changed', 'AbortError');
  }
  return res;
}

export async function resetAccountProgress(signal: AbortSignal) {
  const owner = getTrainingOwner();
  if (!owner.startsWith('account:')) throw new Error('Sign in required');
  const session = getAuthSession();
  const res = await apiFetch('/user/progress', {
    method: 'DELETE',
    headers: { [header]: String(trainingEpoch(owner)) },
    signal
  });
  // A lost response may have committed the previous reset. Adopt the server's
  // generation without issuing a second deletion against newly recorded work.
  if (res.status !== 204 && res.status !== 409) throw new Error('Progress reset failed');
  const next = Number(res.headers.get(header));
  await adoptEpoch(owner, next, resetBoundary(res));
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
