import type {
  AttemptEvent,
  HistorySessionRecord,
  TrainingSessionRecord
} from '../training/v2/types';
import { attemptToWire } from '../training-wire';
import { hasPendingTrainingPersistence } from '../pending-training-persistence';
import { reqToPromise, withTransaction } from './training-db';
import { OWNED_STORES, TRAINING_STORES } from './training-schema';
import {
  bumpTrainingContentRevision,
  canonicalSessionRecord,
  enqueueFrozen,
  isNativeSession,
  ownedRecords,
  payloadKey,
  persistSession,
  practiceContextsConflict,
  samePracticeResult,
  stripOwner,
  type FrozenOutboxRecord,
  type Owned,
  type RecordKind
} from './owned-training';
import { notifyTrainingDataChange } from './training-data-events';
export { subscribeTrainingDataChanges } from './training-data-events';
export type { FrozenOutboxRecord, RecordKind } from './owned-training';

export interface DownloadPage {
  attempts: AttemptEvent[];
  sessions: HistorySessionRecord[];
  nextCursor: string;
  expectedCursor: string | null;
}
interface ImportAssignment {
  installationId: string;
  kind: RecordKind;
  id: string;
  ownerKey: string;
}
const allStores = Object.values(OWNED_STORES);

export function canonicalImportRecord(
  kind: RecordKind,
  value: AttemptEvent | TrainingSessionRecord
): string {
  if (kind === 'attempt') {
    const wire = attemptToWire(value as AttemptEvent);
    return payloadKey({
      ...wire,
      created_at: new Date(wire.created_at).toISOString(),
      target_character: wire.target_character.trim(),
      entered_text: wire.entered_text.trim()
    });
  }
  return canonicalSessionRecord(value as TrainingSessionRecord);
}

export async function getTrainingInstallationId(db: IDBDatabase): Promise<string> {
  const candidate = globalThis.crypto.randomUUID();
  return withTransaction(db, TRAINING_STORES.meta, 'readwrite', async (stores) => {
    const store = stores[TRAINING_STORES.meta];
    const existing = await reqToPromise<{ value: string } | undefined>(store.get('installationId'));
    if (existing) return existing.value;
    await reqToPromise(store.add({ key: 'installationId', value: candidate }));
    return candidate;
  });
}

export function createTrainingSyncRepository(db: IDBDatabase, ownerKey: string) {
  const ownerBase = ownerKey.split(':', 2).join(':');
  const foreign = (entry: ImportAssignment) => entry.ownerKey.split(':', 2).join(':') !== ownerBase;
  // A resumed guest checkpoint can have new answers without journal rows.
  // Keep them with the account that imported the original session.
  const foreignSessions = (journal: ImportAssignment[]) =>
    new Set(
      journal.filter((entry) => entry.kind === 'session' && foreign(entry)).map((entry) => entry.id)
    );
  const readQueue = () =>
    withTransaction(db, OWNED_STORES.outbox, 'readonly', (stores) =>
      reqToPromise<FrozenOutboxRecord[]>(
        stores[OWNED_STORES.outbox].index('ownerKey').getAll(ownerKey)
      )
    );
  return {
    async getPending(kind?: RecordKind, limit = 100): Promise<FrozenOutboxRecord[]> {
      return (await readQueue())
        .filter((record) => !record.permanentError && (!kind || record.kind === kind))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .slice(0, limit);
    },
    async getFailures(): Promise<FrozenOutboxRecord[]> {
      return (await readQueue()).filter((record) => record.permanentError);
    },
    /**
     * Drop permanently rejected uploads after the learner acknowledges them.
     * The local rows that could never upload are removed with their outbox
     * acknowledgements so the local mirror matches the server instead of
     * presenting rejected work as synchronized history.
     */
    async discardRejected(): Promise<number> {
      const rejected = (await readQueue()).filter((record) => record.permanentError);
      if (!rejected.length) return 0;
      await withTransaction(
        db,
        [OWNED_STORES.outbox, OWNED_STORES.attempts, OWNED_STORES.sessions, OWNED_STORES.meta],
        'readwrite',
        async (stores) => {
          const outbox = stores[OWNED_STORES.outbox];
          const queued = await reqToPromise<FrozenOutboxRecord[]>(
            outbox.index('ownerKey').getAll(ownerKey)
          );
          const queuedAttempts = queued.filter((record) => record.kind === 'attempt');
          const dropSession = async (sessionId: string) => {
            await reqToPromise(stores[OWNED_STORES.sessions].delete([ownerKey, sessionId]));
            await reqToPromise(outbox.delete([ownerKey, 'session', sessionId]));
            // Unacknowledged attempts must not upload as orphans after their
            // session was discarded; already acknowledged attempts stay.
            for (const attempt of queuedAttempts) {
              if ('sessionId' in attempt.payload && attempt.payload.sessionId === sessionId) {
                await reqToPromise(outbox.delete([ownerKey, 'attempt', attempt.id]));
                await reqToPromise(stores[OWNED_STORES.attempts].delete([ownerKey, attempt.id]));
              }
            }
          };
          for (const record of rejected) {
            if (record.ownerKey !== ownerKey) continue;
            if (record.kind === 'session') await dropSession(record.id);
            else {
              await reqToPromise(stores[OWNED_STORES.attempts].delete([ownerKey, record.id]));
              await reqToPromise(outbox.delete([ownerKey, 'attempt', record.id]));
            }
          }
          const rejectedAttempts = new Set(
            rejected.filter((record) => record.kind === 'attempt').map((record) => record.id)
          );
          for (const record of queued) {
            if (record.kind !== 'session' || record.permanentError) continue;
            const eventIds = 'eventIds' in record.payload ? (record.payload.eventIds ?? []) : [];
            if (eventIds.some((id) => rejectedAttempts.has(id))) await dropSession(record.id);
          }
          await bumpTrainingContentRevision(stores, ownerKey);
        }
      );
      notifyTrainingDataChange(ownerKey, false, undefined, true);
      return rejected.length;
    },
    async countPending(): Promise<number> {
      return (await readQueue()).filter((record) => !record.permanentError).length;
    },
    async getSessionDependencies(
      record: FrozenOutboxRecord
    ): Promise<{ pending: boolean; permanentError?: string }> {
      if (record.ownerKey !== ownerKey || record.kind !== 'session')
        throw new Error('Session dependency ownership mismatch');
      return withTransaction(db, OWNED_STORES.outbox, 'readonly', async (stores) => {
        let pending = false;
        for (const id of ('eventIds' in record.payload ? record.payload.eventIds : undefined) ??
          []) {
          const dependency = await reqToPromise<FrozenOutboxRecord | undefined>(
            stores[OWNED_STORES.outbox].get([ownerKey, 'attempt', id])
          );
          if (dependency?.permanentError)
            return { pending: true, permanentError: dependency.permanentError };
          if (dependency) pending = true;
        }
        return { pending };
      });
    },
    async acknowledge(records: FrozenOutboxRecord[]): Promise<void> {
      await withTransaction(db, OWNED_STORES.outbox, 'readwrite', async (stores) => {
        for (const record of records) {
          if (record.ownerKey !== ownerKey) continue;
          const key = [ownerKey, record.kind, record.id];
          const existing = await reqToPromise<FrozenOutboxRecord | undefined>(
            stores[OWNED_STORES.outbox].get(key)
          );
          if (
            existing?.payloadKey === record.payloadKey &&
            payloadKey(record.payload) === record.payloadKey
          ) {
            await reqToPromise(stores[OWNED_STORES.outbox].delete(key));
          }
        }
      });
      // Outbox bookkeeping cannot change projected learning content.
      notifyTrainingDataChange(ownerKey, false, undefined, false);
    },
    async reject(record: FrozenOutboxRecord, error: string, permanent = false): Promise<void> {
      await withTransaction(db, OWNED_STORES.outbox, 'readwrite', async (stores) => {
        if (record.ownerKey !== ownerKey) return;
        const key = [ownerKey, record.kind, record.id];
        const existing = await reqToPromise<FrozenOutboxRecord | undefined>(
          stores[OWNED_STORES.outbox].get(key)
        );
        if (existing?.payloadKey !== record.payloadKey) return;
        await reqToPromise(
          stores[OWNED_STORES.outbox].put({
            ...existing,
            retryCount: existing.retryCount + 1,
            lastError: error,
            ...(permanent ? { permanentError: error } : {})
          })
        );
      });
      notifyTrainingDataChange(ownerKey, false, undefined, false);
    },
    async getLastSyncedAt(): Promise<string | null> {
      return withTransaction(db, OWNED_STORES.meta, 'readonly', async (stores) => {
        const row = await reqToPromise<{ value: string } | undefined>(
          stores[OWNED_STORES.meta].get([ownerKey, 'sync:last'])
        );
        return typeof row?.value === 'string' ? row.value : null;
      });
    },
    /** Persist the last successful round for freshness gating (not completeness). */
    async markSynced(at = new Date().toISOString()): Promise<void> {
      await withTransaction(db, OWNED_STORES.meta, 'readwrite', async (stores) => {
        await reqToPromise(
          stores[OWNED_STORES.meta].put({ ownerKey, key: 'sync:last', value: at })
        );
      });
    },
    async getCursor(): Promise<string | null> {
      return withTransaction(
        db,
        OWNED_STORES.meta,
        'readonly',
        async (stores) =>
          (
            await reqToPromise<{ value: string } | undefined>(
              stores[OWNED_STORES.meta].get([ownerKey, 'downloadCursor'])
            )
          )?.value ?? null
      );
    },
    async resetCursor(): Promise<void> {
      await withTransaction(db, OWNED_STORES.meta, 'readwrite', async (stores) => {
        await reqToPromise(stores[OWNED_STORES.meta].delete([ownerKey, 'downloadCursor']));
      });
    },
    async applyDownloadPage(page: DownloadPage): Promise<void> {
      const changed = await withTransaction(
        db,
        [OWNED_STORES.attempts, OWNED_STORES.sessions, OWNED_STORES.outbox, OWNED_STORES.meta],
        'readwrite',
        async (stores) => {
          const cursor = await reqToPromise<{ value: string } | undefined>(
            stores[OWNED_STORES.meta].get([ownerKey, 'downloadCursor'])
          );
          if ((cursor?.value ?? null) !== page.expectedCursor)
            throw new Error('Training download cursor changed');
          let changed = false;
          for (const [kind, records] of [
            ['attempt', page.attempts],
            ['session', page.sessions]
          ] as const) {
            for (const record of records) {
              const pending = await reqToPromise(
                stores[OWNED_STORES.outbox].get([ownerKey, kind, record.id])
              );
              if (pending) continue;
              const store =
                stores[kind === 'attempt' ? OWNED_STORES.attempts : OWNED_STORES.sessions];
              const existing = await reqToPromise<Owned<typeof record> | undefined>(
                store.get([ownerKey, record.id])
              );
              if (existing && payloadKey(stripOwner(existing)) === payloadKey(record)) continue;
              // The wire contract cannot carry the local prompts-advanced count:
              // it uploads attempt_count. Keep the local guided count (including
              // abandoned sessions) when the download is the same event manifest.
              const incomingSession = 'mode' in record ? (record as HistorySessionRecord) : null;
              const savedSession =
                existing && 'mode' in existing ? (existing as Owned<HistorySessionRecord>) : null;
              if (
                savedSession &&
                incomingSession &&
                incomingSession.mode === 'guided' &&
                savedSession.mode === 'guided' &&
                savedSession.status === incomingSession.status &&
                savedSession.promptCount === incomingSession.promptCount &&
                (savedSession.completedPromptCount ?? 0) >
                  (incomingSession.completedPromptCount ?? 0) &&
                [...(savedSession.eventIds ?? [])].sort().join('\n') ===
                  [...(incomingSession.eventIds ?? [])].sort().join('\n')
              ) {
                const merged = {
                  ...incomingSession,
                  completedPromptCount: savedSession.completedPromptCount
                };
                if (payloadKey(stripOwner(savedSession)) === payloadKey(merged)) continue;
                await reqToPromise(store.put({ ...merged, ownerKey }));
                changed = true;
                continue;
              }
              if ('mode' in record && record.mode === 'practice') {
                const local = await reqToPromise<Owned<HistorySessionRecord> | undefined>(
                  store.get([ownerKey, record.id])
                );
                if (local?.practiceContext && samePracticeResult(local, record)) {
                  await reqToPromise(
                    store.put({ ...record, practiceContext: local.practiceContext, ownerKey })
                  );
                  continue;
                }
              }
              await reqToPromise(store.put({ ...record, ownerKey }));
              changed = true;
            }
          }
          await reqToPromise(
            stores[OWNED_STORES.meta].put({
              ownerKey,
              key: 'downloadCursor',
              value: page.nextCursor
            })
          );
          if (changed) await bumpTrainingContentRevision(stores, ownerKey);
          return changed;
        }
      );
      // An empty or fully duplicate download page is bookkeeping only.
      notifyTrainingDataChange(ownerKey, false, undefined, changed);
    },
    async getUnclaimedCount(): Promise<number> {
      return withTransaction(
        db,
        [OWNED_STORES.attempts, OWNED_STORES.sessions, OWNED_STORES.imports],
        'readonly',
        async (stores) => {
          // A journal row from another account keeps the guest copy assigned
          // to that account, but a row left by a retired epoch of this same
          // account must not hide still-present guest history after a reset.
          const journal = await reqToPromise<ImportAssignment[]>(
            stores[OWNED_STORES.imports].getAll()
          );
          const excluded = foreignSessions(journal);
          const assigned = new Set(
            journal
              .filter((entry) => entry.ownerKey === ownerKey || foreign(entry))
              .map((entry) => `${entry.kind}:${entry.id}`)
          );
          const attempts = await ownedRecords<AttemptEvent>(
            stores[OWNED_STORES.attempts],
            'unclaimed'
          );
          const sessions = await ownedRecords<HistorySessionRecord>(
            stores[OWNED_STORES.sessions],
            'unclaimed'
          );
          const sessionsWithAttempts = new Set(attempts.map((record) => record.sessionId));
          const nativeSessions = sessions.filter(
            (record) =>
              isNativeSession(record) &&
              !excluded.has(record.id) &&
              (record.status !== 'in-progress' || sessionsWithAttempts.has(record.id))
          );
          const importableSessions = new Set(nativeSessions.map((record) => record.id));
          return (
            attempts.filter(
              (record) =>
                importableSessions.has(record.sessionId) && !assigned.has(`attempt:${record.id}`)
            ).length +
            nativeSessions.filter((record) => !assigned.has(`session:${record.id}`)).length
          );
        }
      );
    },
    async importUnclaimed(installationId: string, isCurrent = () => true): Promise<number> {
      if (!ownerKey.startsWith('account:') || !installationId)
        throw new Error('Device history import requires an account and installation identity');
      const count = await withTransaction(db, allStores, 'readwrite', async (stores) => {
        let imported = 0;
        const sessions = await ownedRecords<HistorySessionRecord>(
          stores[OWNED_STORES.sessions],
          'unclaimed'
        );
        const unclaimedAttempts = await ownedRecords<AttemptEvent>(
          stores[OWNED_STORES.attempts],
          'unclaimed'
        );
        // Only native, non-empty sessions are importable. An untouched saved
        // guest checkpoint stays resumable on the device; attempts belonging
        // to skipped legacy sessions are never uploaded as orphan events.
        const excluded = foreignSessions(await reqToPromise(stores[OWNED_STORES.imports].getAll()));
        const importableSessionIds = new Set(
          sessions
            .filter(
              (record) =>
                isNativeSession(record) &&
                !excluded.has(record.id) &&
                (record.status !== 'in-progress' ||
                  unclaimedAttempts.some((attempt) => attempt.sessionId === record.id))
            )
            .map((record) => record.id)
        );
        const attempts = unclaimedAttempts.filter((record) =>
          importableSessionIds.has(record.sessionId)
        );
        const importableSessions = sessions.filter((record) => importableSessionIds.has(record.id));
        for (const [kind, records] of [
          ['attempt', attempts],
          ['session', importableSessions]
        ] as const)
          for (const record of records) {
            const journal = stores[OWNED_STORES.imports];
            const existingJournal = await reqToPromise<ImportAssignment | undefined>(
              journal.get([installationId, kind, record.id])
            );
            if (
              existingJournal &&
              (existingJournal.ownerKey === ownerKey || foreign(existingJournal))
            )
              continue;
            const target =
              stores[kind === 'attempt' ? OWNED_STORES.attempts : OWNED_STORES.sessions];
            const existing = await reqToPromise<Owned<typeof record> | undefined>(
              target.get([ownerKey, record.id])
            );
            const nativeSession =
              kind === 'session' && isNativeSession(record as HistorySessionRecord)
                ? (record as TrainingSessionRecord)
                : null;
            if (kind === 'session' && !nativeSession) continue;
            const candidate = nativeSession
              ? {
                  ...nativeSession,
                  status:
                    nativeSession.status === 'in-progress'
                      ? ('abandoned' as const)
                      : nativeSession.status,
                  eventIds:
                    nativeSession.mode === 'practice'
                      ? []
                      : attempts
                          .filter((attempt) => attempt.sessionId === record.id)
                          .map((attempt) => attempt.id)
                          .sort()
                }
              : (record as AttemptEvent);
            if (existing) {
              try {
                if (
                  canonicalImportRecord(kind, candidate) !==
                  canonicalImportRecord(
                    kind,
                    stripOwner(existing) as AttemptEvent | TrainingSessionRecord
                  )
                ) {
                  throw new Error('different content');
                }
              } catch {
                throw new Error(`Device history ID conflict: ${record.id}`);
              }
              if (nativeSession?.mode === 'practice' && nativeSession.practiceContext) {
                const saved = existing as Owned<TrainingSessionRecord>;
                if (practiceContextsConflict(saved.practiceContext, nativeSession.practiceContext))
                  throw new Error(`Device history ID conflict: ${record.id}`);
                if (!saved.practiceContext)
                  await reqToPromise(
                    target.put({ ...saved, practiceContext: nativeSession.practiceContext })
                  );
              }
            } else if (kind === 'attempt') {
              await reqToPromise(target.add({ ...record, ownerKey }));
              await enqueueFrozen(stores, ownerKey, 'attempt', record as AttemptEvent);
            } else {
              const accountAttempts = await reqToPromise<Owned<AttemptEvent>[]>(
                stores[OWNED_STORES.attempts].index('sessionId').getAll([ownerKey, record.id])
              );
              if (
                nativeSession?.mode !== 'practice' &&
                payloadKey(accountAttempts.map((attempt) => attempt.id).sort()) !==
                  payloadKey((candidate as TrainingSessionRecord).eventIds)
              ) {
                throw new Error(`Device history ID conflict: ${record.id}`);
              }
              await persistSession(stores, ownerKey, candidate as TrainingSessionRecord);
            }
            if (existingJournal)
              await reqToPromise(
                journal.put({
                  installationId,
                  kind,
                  id: record.id,
                  ownerKey
                } satisfies ImportAssignment)
              );
            else
              await reqToPromise(
                journal.add({
                  installationId,
                  kind,
                  id: record.id,
                  ownerKey
                } satisfies ImportAssignment)
              );
            imported++;
          }
        if (imported) await bumpTrainingContentRevision(stores, ownerKey);
        if (!isCurrent()) throw new DOMException('Training owner changed', 'AbortError');
        return imported;
      });
      notifyTrainingDataChange(ownerKey, true);
      return count;
    },
    async clearDownloadedCache(): Promise<void> {
      if (hasPendingTrainingPersistence()) {
        throw new Error('Pending training uploads must be synchronized before clearing history');
      }
      await withTransaction(
        db,
        [
          OWNED_STORES.attempts,
          OWNED_STORES.sessions,
          OWNED_STORES.outbox,
          OWNED_STORES.meta,
          OWNED_STORES.mastery
        ],
        'readwrite',
        async (stores) => {
          const queued = await reqToPromise<FrozenOutboxRecord[]>(
            stores[OWNED_STORES.outbox].index('ownerKey').getAll(ownerKey)
          );
          if (queued.some((record) => !record.permanentError))
            throw new Error(
              'Pending training uploads must be synchronized before clearing history'
            );
          // Permanently rejected uploads stay until the learner explicitly
          // acknowledges them with discard; clearing a cache must not silently
          // drop that acknowledgement state.
          for (const record of queued)
            if (!record.permanentError)
              await reqToPromise(
                stores[OWNED_STORES.outbox].delete([ownerKey, record.kind, record.id])
              );
          const sessions = await reqToPromise<Owned<HistorySessionRecord>[]>(
            stores[OWNED_STORES.sessions].getAll()
          );
          if (
            sessions.some(
              (session) =>
                session.ownerKey.startsWith('account:') && session.status === 'in-progress'
            )
          ) {
            throw new Error(
              'Pending training uploads must be synchronized before clearing history'
            );
          }
          for (const name of [OWNED_STORES.attempts, OWNED_STORES.sessions]) {
            for (const record of await ownedRecords<{ id: string }>(stores[name], ownerKey))
              await reqToPromise(stores[name].delete([ownerKey, record.id]));
          }
          await reqToPromise(stores[OWNED_STORES.meta].delete([ownerKey, 'downloadCursor']));
          await bumpTrainingContentRevision(stores, ownerKey);
        }
      );
      notifyTrainingDataChange(ownerKey, false);
    }
  };
}
export type TrainingSyncRepository = ReturnType<typeof createTrainingSyncRepository>;
