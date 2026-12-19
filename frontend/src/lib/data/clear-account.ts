import { openTrainingDb, reqToPromise, withTransaction } from './training-db';
import { OWNED_STORES } from './training-schema';
import { openLearningEvidenceDb } from './learning-evidence';
import { openLearningPilotDb } from './learning-pilot';
import {
  bumpTrainingContentRevision,
  payloadKey as stablePayloadKey,
  type FrozenOutboxRecord
} from './owned-training';

export interface ResetWindow {
  earliest: number;
  latest: number;
  clockOffsetMs: number;
}

// The training, pilot and evidence databases all use compound owner-first keys.
// Guest and other account ranges must never be included in an account erasure.
export async function clearLearningPartition(
  owner: string,
  deleting = false,
  nextOwner?: string,
  boundary?: ResetWindow
) {
  if (!/^account:[\da-f-]{36}(:[1-9]\d*)?$/i.test(owner)) throw new Error('Invalid account owner');
  const base = owner.split(':').slice(0, 2).join(':');
  const keys = deleting
    ? IDBKeyRange.bound([base], [base + ';'], false, true)
    : IDBKeyRange.bound([owner], [owner, []]);
  const belongs = (value: unknown) =>
    typeof value === 'string' && (value === base || value.startsWith(base + ':'));

  async function clearRows(
    open: () => Promise<IDBDatabase>,
    names: string[],
    journal?: 'history' | 'evidence'
  ) {
    const db = await open();
    try {
      const stores = journal === 'history' ? [...names, OWNED_STORES.imports] : names;
      await withTransaction(db, stores, 'readwrite', async (s) => {
        // Recovery metadata is never scanned as history, guest imports or
        // upload work. Account deletion still covers this owner range.
        const recovery = owner + ':recovery';
        if (journal === 'evidence' && nextOwner) {
          for (const row of await reqToPromise(s.meta.getAll(keys)))
            if (row.key.startsWith('checkpoint:') && row.value)
              await reqToPromise(s.meta.put({ ...row, owner: recovery }));
          const pending = await reqToPromise(s.outbox.index('owner').getAll(owner));
          for (const row of pending)
            if (row.record)
              await reqToPromise(s.meta.put({ owner: recovery, key: row.id, value: row }));
        }
        const carried = new Map<
          string,
          {
            kind: 'attempt' | 'session';
            store: string;
            value: Record<string, unknown>;
            original?: FrozenOutboxRecord;
            enqueue: boolean;
          }
        >();
        if (journal === 'history' && nextOwner) {
          const journalRows = await reqToPromise<
            { installationId: string; kind: string; id: string; ownerKey: string }[]
          >(s[OWNED_STORES.imports].getAll());
          const imported = new Set(
            journalRows.filter((row) => belongs(row.ownerKey)).map((row) => `${row.kind}:${row.id}`)
          );
          const keep = (kind: string, id: string) => !imported.has(`${kind}:${id}`);
          const queued = await reqToPromise<FrozenOutboxRecord[]>(
            s[OWNED_STORES.outbox].index('ownerKey').getAll(owner)
          );
          const queuedByKey = new Map(
            queued.map((record) => [`${record.kind}:${record.id}`, record])
          );
          const localSessions = await reqToPromise<
            { id: string; status?: string; [key: string]: unknown }[]
          >(s[OWNED_STORES.sessions].index('ownerKey').getAll(owner));
          const localAttempts = await reqToPromise<
            { id: string; sessionId?: string; [key: string]: unknown }[]
          >(s[OWNED_STORES.attempts].index('ownerKey').getAll(owner));
          function classify(row: FrozenOutboxRecord) {
            // Wall-clock timestamps alone cannot establish order after a
            // clock correction. Require a matching independent clock sample.
            if (
              !boundary ||
              row.clockOffsetMs === undefined ||
              Math.abs(row.clockOffsetMs - boundary.clockOffsetMs) > 5
            )
              return 'unknown';
            const payload = row.payload;
            const stamp = 'createdAt' in payload ? payload.createdAt : payload.completedAt;
            const event = Date.parse(stamp ?? '');
            if (!(event <= Date.parse(row.createdAt))) return 'unknown';
            const at = event - row.clockOffsetMs;
            if (at < boundary.earliest) return 'before';
            return at > boundary.latest ? 'after' : 'unknown';
          }
          const attemptsBySession = new Map<
            string,
            { id: string; sessionId?: string; [key: string]: unknown }[]
          >();
          const addAttempt = (attempt: {
            id: string;
            sessionId?: string;
            [key: string]: unknown;
          }) => {
            const sessionId = typeof attempt.sessionId === 'string' ? attempt.sessionId : '';
            if (!sessionId) return;
            const list = attemptsBySession.get(sessionId);
            if (list) list.push(attempt);
            else attemptsBySession.set(sessionId, [attempt]);
          };
          for (const attempt of localAttempts) addAttempt(attempt);
          for (const record of queued)
            if (record.kind === 'attempt' && record.payload)
              addAttempt(
                record.payload as unknown as {
                  id: string;
                  sessionId?: string;
                  [key: string]: unknown;
                }
              );
          const sessionCandidates = new Map<string, Record<string, unknown>>();
          for (const session of localSessions) sessionCandidates.set(session.id, session);
          for (const record of queued)
            if (record.kind === 'session' && record.payload && !sessionCandidates.has(record.id))
              sessionCandidates.set(
                record.id,
                record.payload as unknown as Record<string, unknown>
              );
          for (const row of queued) {
            if (
              row.kind === 'attempt' &&
              row.payload &&
              keep('attempt', row.id) &&
              'sessionId' in row.payload &&
              !sessionCandidates.has(row.payload.sessionId) &&
              classify(row) !== 'before'
            )
              await reqToPromise(
                s[OWNED_STORES.meta].put({
                  ownerKey: recovery,
                  key: `attempt:${row.id}`,
                  value: row
                })
              );
          }
          for (const [id, session] of sessionCandidates) {
            const sessionAttempts = attemptsBySession.get(id) ?? [];
            const inProgress = session.status === 'in-progress';
            if (!keep('session', id)) continue;
            const pendingSession = queuedByKey.get(`session:${id}`);
            const pendingAttempts = new Set(
              sessionAttempts.map((a) => queuedByKey.get(`attempt:${a.id}`))
            );
            const pending = [...pendingAttempts, pendingSession].filter(
              (row): row is FrozenOutboxRecord => !!row?.payload
            );
            // A downloaded session can have any device timestamp. Never
            // promote it based on the timestamp or on a stray attempt.
            const active = inProgress
              ? pending.some((row) => classify(row) === 'after')
              : pendingSession?.payload && classify(pendingSession) === 'after';
            if (!active) {
              if (
                pending.some((row) => classify(row) !== 'before') ||
                (inProgress && !pending.length)
              )
                await reqToPromise(
                  s[OWNED_STORES.meta].put({
                    ownerKey: recovery,
                    key: `session:${id}`,
                    value: {
                      session,
                      attempts: sessionAttempts.filter((a) => a.ownerKey === owner),
                      pending
                    }
                  })
                );
              continue;
            }
            carried.set(`session:${id}`, {
              kind: 'session',
              store: OWNED_STORES.sessions,
              value: session,
              original: queuedByKey.get(`session:${id}`),
              enqueue: !inProgress
            });
            const attemptIds = new Set<string>();
            for (const attempt of sessionAttempts) attemptIds.add(attempt.id);
            if (Array.isArray(session.eventIds))
              for (const eventId of session.eventIds)
                if (typeof eventId === 'string') attemptIds.add(eventId);
            for (const attemptId of attemptIds) {
              if (!keep('attempt', attemptId)) continue;
              const original = queuedByKey.get(`attempt:${attemptId}`);
              const value =
                localAttempts.find((attempt) => attempt.id === attemptId) ??
                (original?.payload as unknown as Record<string, unknown> | undefined);
              if (!value) continue;
              carried.set(`attempt:${attemptId}`, {
                kind: 'attempt',
                store: OWNED_STORES.attempts,
                value,
                original,
                // Every event the carried session manifest references must be
                // resubmitted under the new generation, even if the old one had
                // already acknowledged it before the reset.
                enqueue: true
              });
            }
          }
        }

        await Promise.all(names.map((name) => reqToPromise(s[name].delete(keys))));

        if (journal === 'history') {
          const imports = s[OWNED_STORES.imports];
          const rows = await reqToPromise<
            { installationId: string; kind: string; id: string; ownerKey: string }[]
          >(imports.getAll());
          for (const row of rows)
            if (belongs(row.ownerKey))
              await reqToPromise(imports.delete([row.installationId, row.kind, row.id]));
        } else if (journal === 'evidence') {
          const rows = await reqToPromise(
            s.meta.getAll(IDBKeyRange.bound(['unclaimed'], ['unclaimed', []]))
          );
          for (const row of rows)
            if ((row.key === 'import-owner' || row.key.startsWith('import:')) && belongs(row.value))
              await reqToPromise(s.meta.delete(['unclaimed', row.key]));
        }

        if (journal === 'history' && nextOwner && carried.size) {
          for (const { store, value } of carried.values()) {
            const { ownerKey: _oldOwner, owner: _legacyOwner, ...record } = value;
            void _oldOwner;
            void _legacyOwner;
            await reqToPromise(s[store].put({ ...record, ownerKey: nextOwner }));
          }
          for (const { kind, value, original, enqueue } of carried.values()) {
            if (!enqueue) continue;
            const { ownerKey: _oldOwner, owner: _legacyOwner, ...record } = value;
            void _oldOwner;
            void _legacyOwner;
            const next = {
              ownerKey: nextOwner,
              kind,
              id: String(record.id),
              payload: record,
              payloadKey: stablePayloadKey(record),
              clockOffsetMs: original?.clockOffsetMs,
              createdAt: original?.createdAt ?? new Date().toISOString(),
              retryCount: original?.permanentError ? (original.retryCount ?? 0) : 0,
              ...(original?.permanentError
                ? {
                    permanentError: original.permanentError,
                    ...(original.lastError ? { lastError: original.lastError } : {})
                  }
                : {})
            };
            await reqToPromise(s[OWNED_STORES.outbox].put(next));
          }
          await bumpTrainingContentRevision(s, nextOwner);
        }
      });
    } finally {
      db.close();
    }
  }

  await Promise.all([
    clearRows(
      openTrainingDb,
      Object.values(OWNED_STORES).filter((name) => name !== OWNED_STORES.imports),
      'history'
    ),
    clearRows(openLearningPilotDb, ['attempts', 'sessions']),
    clearRows(openLearningEvidenceDb, ['records', 'outbox', 'meta'], 'evidence')
  ]);
}
