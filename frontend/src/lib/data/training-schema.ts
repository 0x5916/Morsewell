/**
 * Versioned schema and object store definitions for the Morsewell local training database.
 */

export const TRAINING_DB_NAME = 'morsestep_training_v1' as const;
export const TRAINING_DB_VERSION = 2 as const;

export const TRAINING_STORES = {
  attempts: 'attempts',
  sessions: 'sessions',
  mastery: 'mastery',
  outbox: 'outbox',
  settings: 'settings',
  meta: 'meta'
} as const;

export const OWNED_STORES = {
  attempts: 'owned_attempts',
  sessions: 'owned_sessions',
  mastery: 'owned_mastery',
  outbox: 'owned_outbox',
  meta: 'owned_meta',
  imports: 'history_imports'
} as const;

export type TrainingStoreName =
  | (typeof TRAINING_STORES)[keyof typeof TRAINING_STORES]
  | (typeof OWNED_STORES)[keyof typeof OWNED_STORES];

/**
 * Executes schema creation and migrations transaction-safely inside onupgradeneeded.
 */
export function upgradeTrainingDatabase(
  db: IDBDatabase,
  oldVersion: number,
  transaction?: IDBTransaction
): void {
  if (oldVersion < 1) {
    function createStore(name: TrainingStoreName, keyPath: string, indexes: string[] = []) {
      if (db.objectStoreNames.contains(name)) return;
      const store = db.createObjectStore(name, { keyPath });
      for (const field of indexes) store.createIndex(field, field);
    }
    createStore(TRAINING_STORES.attempts, 'id', ['sessionId', 'targetCharacter', 'createdAt']);
    createStore(TRAINING_STORES.sessions, 'id', ['step', 'startedAt']);
    createStore(TRAINING_STORES.mastery, 'character', ['status', 'updatedAt']);
    createStore(TRAINING_STORES.outbox, 'eventId', ['createdAt']);
    createStore(TRAINING_STORES.settings, 'key');
    createStore(TRAINING_STORES.meta, 'key');
  }
  if (oldVersion < 2) {
    const attempts = db.createObjectStore(OWNED_STORES.attempts, { keyPath: ['ownerKey', 'id'] });
    for (const field of ['sessionId', 'targetCharacter', 'createdAt']) {
      attempts.createIndex(field, ['ownerKey', field]);
    }
    attempts.createIndex('ownerKey', 'ownerKey');
    const sessions = db.createObjectStore(OWNED_STORES.sessions, { keyPath: ['ownerKey', 'id'] });
    sessions.createIndex('startedAt', ['ownerKey', 'startedAt']);
    sessions.createIndex('ownerKey', 'ownerKey');
    db.createObjectStore(OWNED_STORES.mastery, { keyPath: ['ownerKey', 'character'] });
    const outbox = db.createObjectStore(OWNED_STORES.outbox, {
      keyPath: ['ownerKey', 'kind', 'id']
    });
    outbox.createIndex('ownerKey', 'ownerKey');
    db.createObjectStore(OWNED_STORES.meta, { keyPath: ['ownerKey', 'key'] });
    db.createObjectStore(OWNED_STORES.imports, { keyPath: ['installationId', 'kind', 'id'] });
    // Keep the original stores as an archive. Their ownership cannot be inferred.
    // The old queue is intentionally not copied into an account upload outbox.
    if (transaction)
      for (const name of ['attempts', 'sessions'] as const) {
        const request = transaction.objectStore(TRAINING_STORES[name]).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          transaction
            .objectStore(OWNED_STORES[name])
            .put({ ...cursor.value, ownerKey: 'unclaimed' });
          cursor.continue();
        };
      }
  }
}
