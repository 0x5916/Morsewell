import { openTrainingDb, reqToPromise, withTransaction } from './training-db';
import { OWNED_STORES } from './training-schema';
import { openLearningEvidenceDb } from './learning-evidence';
import { openLearningPilotDb } from './learning-pilot';
import {
  bumpTrainingContentRevision,
  payloadKey as stablePayloadKey,
  type FrozenOutboxRecord
} from './owned-training';

// The training, pilot and evidence databases all use compound owner-first keys.
// Guest and other account ranges must never be included in an account erasure.
export async function clearLearningPartition(owner: string, deleting = false, nextOwner?: string) {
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
        // A generation adoption fences pre-reset history, but local work that
        // was never uploaded is still the learner's data. Carry pending records
        // (and the attempts their manifest needs) into the new generation.
        const carried = new Map<string, { store: string; value: Record<string, unknown> }>();
        if (journal === 'history' && nextOwner) {
          const journalRows = await reqToPromise<
            { installationId: string; kind: string; id: string; ownerKey: string }[]
          >(s[OWNED_STORES.imports].getAll());
          const imported = new Set(
            journalRows.filter((row) => belongs(row.ownerKey)).map((row) => `${row.kind}:${row.id}`)
          );
          const queued = await reqToPromise<FrozenOutboxRecord[]>(
            s[OWNED_STORES.outbox].index('ownerKey').getAll(owner)
          );
          const queuedById = new Map(
            queued.map((record) => [`${record.kind}:${record.id}`, record])
          );
          const keep = (kind: string, id: string) => !imported.has(`${kind}:${id}`);
          const carry = async (kind: string, id: string) => {
            if (carried.has(`${kind}:${id}`) || !keep(kind, id)) return;
            const store = kind === 'session' ? OWNED_STORES.sessions : OWNED_STORES.attempts;
            const row = await reqToPromise<Record<string, unknown> | undefined>(
              s[store].get([owner, id])
            );
            const fallback = queuedById.get(`${kind}:${id}`)?.payload as
              Record<string, unknown> | undefined;
            const value = row ?? fallback;
            if (value) carried.set(`${kind}:${id}`, { store, value });
          };
          for (const record of queued) {
            if (record.permanentError) continue;
            await carry(record.kind, record.id);
          }
          for (const record of queued) {
            if (record.permanentError || record.kind !== 'session' || !record.payload) continue;
            const eventIds = 'eventIds' in record.payload ? record.payload.eventIds : undefined;
            for (const id of eventIds ?? []) await carry('attempt', id);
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
            const kind =
              store === OWNED_STORES.sessions ? ('session' as const) : ('attempt' as const);
            const id = String(record.id);
            await reqToPromise(
              s[OWNED_STORES.outbox].put({
                ownerKey: nextOwner,
                kind,
                id,
                payload: record,
                payloadKey: stablePayloadKey(record),
                createdAt: new Date().toISOString(),
                retryCount: 0
              })
            );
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
