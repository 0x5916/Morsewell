/**
 * Native IndexedDB foundation for Morsewell local storage.
 *
 * Guarantees:
 * - Safe for SSR / prerender: never attempts browser IndexedDB access if unavailable.
 * - Versioned transactions and upgrade handling.
 * - Typed transaction runner with automatic commit/abort safety.
 * - Test seam: supports injected IDBFactory (e.g. fake-indexeddb).
 */

import {
  TRAINING_DB_NAME,
  TRAINING_DB_VERSION,
  OWNED_STORES,
  upgradeTrainingDatabase
} from './training-schema';
import { notifyTrainingDataChange } from './training-data-events';
import { hasPendingTrainingPersistence } from '../pending-training-persistence';

export const TRAINING_DB_OPEN_TIMEOUT_MS = 10_000;

export function getIndexedDbFactory(customFactory?: IDBFactory): IDBFactory {
  const factory = customFactory ?? (typeof window === 'undefined' ? undefined : window.indexedDB);
  if (!factory) throw new Error('IndexedDB is unavailable in the current environment');
  return factory;
}

export async function openTrainingDb(customFactory?: IDBFactory): Promise<IDBDatabase> {
  const factory = getIndexedDbFactory(customFactory);
  return openDatabase(
    factory.open(TRAINING_DB_NAME, TRAINING_DB_VERSION),
    upgradeTrainingDatabase,
    true
  );
}

/** A blocked training upgrade may finish after the old tab closes. Never run a timed-out migration. */
export function openDatabase(
  request: IDBOpenDBRequest,
  upgrade: typeof upgradeTrainingDatabase,
  allowBlockedUpgrade = false
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let abandoned = false;
    let timedOut = false;
    const fail = (error: Error) => {
      clearTimeout(timer);
      abandoned = true;
      reject(error);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      fail(new Error('Opening IndexedDB timed out'));
      try {
        request.transaction?.abort();
      } catch {
        // The transaction may have settled before the deadline.
      }
    }, TRAINING_DB_OPEN_TIMEOUT_MS);

    request.onupgradeneeded = (event) => {
      if (timedOut || (abandoned && !allowBlockedUpgrade)) {
        request.transaction?.abort();
        request.result.close();
        return;
      }
      upgrade(request.result, event.oldVersion, request.transaction ?? undefined);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      if (abandoned) return db.close();
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => fail(request.error ?? new Error('Failed to open IndexedDB'));
    request.onblocked = () =>
      fail(new Error('IndexedDB database upgrade blocked by active connection'));
  });
}

export function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Executes a scoped transaction across one or more stores.
 * Only await IndexedDB requests inside fn; unrelated async work can allow an
 * idle transaction to commit before the callback finishes.
 */
export async function withTransaction<T>(
  db: IDBDatabase,
  storeNames: string | string[],
  mode: IDBTransactionMode,
  fn: (stores: Record<string, IDBObjectStore>, tx: IDBTransaction) => Promise<T>
): Promise<T> {
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  const tx = db.transaction(names, mode);
  // Observe the terminal event immediately, even while the callback is pending.
  // An outcome rather than a rejected promise avoids unhandled abort rejections.
  const finished = new Promise<DOMException | null>((resolve) => {
    tx.addEventListener('complete', () => resolve(null), { once: true });
    tx.addEventListener(
      'abort',
      () => resolve(tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError')),
      { once: true }
    );
  });

  const storeMap: Record<string, IDBObjectStore> = {};
  for (const name of names) {
    storeMap[name] = tx.objectStore(name);
  }

  try {
    const result = await fn(storeMap, tx);
    const error = await finished;
    if (error) throw error;
    return result;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // Ignore if transaction already settled
    }
    await finished;
    throw err;
  }
}

/**
 * Deletes the database (used in testing and explicit user data reset).
 */
export function deleteTrainingDb(
  customFactory?: IDBFactory,
  onBlocked?: () => void
): Promise<void> {
  const factory = getIndexedDbFactory(customFactory);

  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(TRAINING_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Failed to delete database'));
    // Deletion requests cannot be cancelled. A blocked request can still succeed
    // after another tab closes, so report completion only on the terminal event.
    request.onblocked = () => onBlocked?.();
  });
}

export function closeTrainingDb(db: IDBDatabase): void {
  try {
    db.close();
  } catch {
    // Harmless if already closed
  }
}

/** Clears account caches without erasing device history, import assignments, or pending work. */
export async function clearTrainingCache(db: IDBDatabase): Promise<void> {
  if (hasPendingTrainingPersistence()) {
    throw new Error('Pending training uploads must be synchronized before clearing history');
  }
  const affectedOwners = new Set<string>();
  await withTransaction(db, Object.values(OWNED_STORES), 'readwrite', async (stores) => {
    const outbox = await reqToPromise<
      { ownerKey: string; kind: string; id: string; permanentError?: string }[]
    >(stores[OWNED_STORES.outbox].getAll());
    if (outbox.some((row) => !row.permanentError)) {
      throw new Error('Pending training uploads must be synchronized before clearing history');
    }
    // Permanently rejected uploads remain until explicitly discarded so cache
    // clearing never silently acknowledges them on the learner's behalf.
    for (const row of outbox)
      if (row.ownerKey.startsWith('account:') && !row.permanentError)
        await reqToPromise(stores[OWNED_STORES.outbox].delete([row.ownerKey, row.kind, row.id]));
    const sessions = await reqToPromise<{ ownerKey: string; status: string }[]>(
      stores[OWNED_STORES.sessions].getAll()
    );
    if (
      sessions.some(
        (session) => session.ownerKey.startsWith('account:') && session.status === 'in-progress'
      )
    ) {
      throw new Error('Pending training uploads must be synchronized before clearing history');
    }
    for (const name of [
      OWNED_STORES.attempts,
      OWNED_STORES.sessions,
      OWNED_STORES.mastery,
      OWNED_STORES.meta
    ]) {
      const keys = await reqToPromise<IDBValidKey[]>(stores[name].getAllKeys());
      for (const key of keys) {
        if (Array.isArray(key) && typeof key[0] === 'string' && key[0].startsWith('account:')) {
          affectedOwners.add(key[0]);
          await reqToPromise(stores[name].delete(key));
        }
      }
    }
  });
  // Clearing a cache is not new training work: project the empty cache without
  // triggering an upload or an immediate re-download.
  for (const owner of affectedOwners) notifyTrainingDataChange(owner, false);
}
