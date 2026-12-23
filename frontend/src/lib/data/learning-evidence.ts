/** Prospective evidence only: no migration or promotion of historical attempts. */
import { getIndexedDbFactory, openDatabase, reqToPromise } from './training-db';
import { notifyTrainingDataChange } from './training-data-events';
import {
  evidenceKey,
  isEvidenceRecord,
  isServerOnlyEvidenceKind,
  selectOrphanCandidates,
  type EvidenceChange,
  type EvidenceKind,
  type EvidenceMetaRow,
  type EvidenceRecord,
  type EvidenceRow
} from './learning-evidence-model';
import {
  bumpEvidenceContentRevision,
  createLearningEvidenceSyncStore,
  evidenceTransaction,
  ownerEvidenceRows
} from './learning-evidence-sync-store';

export type { EvidenceChange, EvidenceKind, EvidenceRecord };
export { evidenceKey, isEvidenceRecord };

export const LEARNING_EVIDENCE_DB_NAME = 'opencw_learning_evidence_v1';

let processId: string | null = null;
let previousProcessId: string | null | undefined;
const PROCESS_KEY = 'opencw:learning-evidence-process';
const SHUTDOWN_KEY = 'opencw:learning-evidence-shutdown';

const sessionStorageSafe = () => {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
};

/**
 * Session storage survives a reload in the same tab, but browsers also clone
 * it when duplicating a tab or opening a window. The stored id is therefore an
 * ownership hint, not proof that the previous document is dead. A clean
 * non-BFCache unload writes a separate marker so a normal reload can be
 * distinguished from a live cloned sibling.
 */
export const previousCaptureProcessId = () => {
  if (previousProcessId === undefined)
    previousProcessId = sessionStorageSafe()?.getItem(PROCESS_KEY) ?? null;
  return previousProcessId;
};

/**
 * Records that a document completed a normal unload. The marker is scoped to
 * the process id so a later clone (which inherits stale session storage) can
 * never mistake itself for the document that wrote it.
 */
export const markCaptureCleanShutdown = (process = captureProcessId()) => {
  try {
    sessionStorageSafe()?.setItem(SHUTDOWN_KEY, process);
  } catch {
    /* Private browsing or an unavailable session store. */
  }
};

export const previousCaptureWasClean = (process: string) => {
  try {
    return sessionStorageSafe()?.getItem(SHUTDOWN_KEY) === process;
  } catch {
    return false;
  }
};

export const captureProcessId = () => {
  if (processId) return processId;
  previousProcessId = sessionStorageSafe()?.getItem(PROCESS_KEY) ?? null;
  processId = crypto.randomUUID();
  try {
    sessionStorageSafe()?.setItem(PROCESS_KEY, processId);
  } catch {
    /* Private browsing or an unavailable session store. */
  }
  return processId;
};

export async function openLearningEvidenceDb(
  factory?: IDBFactory,
  name = LEARNING_EVIDENCE_DB_NAME
): Promise<IDBDatabase> {
  return openDatabase(getIndexedDbFactory(factory).open(name, 1), (db) => {
    for (const store of ['records', 'outbox'])
      db.createObjectStore(store, { keyPath: ['owner', 'id'] }).createIndex('owner', 'owner');
    db.createObjectStore('meta', { keyPath: ['owner', 'key'] });
  });
}

export function createLearningEvidenceRepository(db: IDBDatabase, owner: string) {
  if (!owner.trim()) throw new Error('Evidence requires an owner');
  const rows = <T>(store: IDBObjectStore) => ownerEvidenceRows<T>(store, owner);
  const notify = (local = false, content = true) =>
    notifyTrainingDataChange(owner, local, 'learning-evidence', content);
  const syncStore = createLearningEvidenceSyncStore(db, owner);

  return {
    async append(records: readonly EvidenceRecord[]) {
      await evidenceTransaction(db, 'readwrite', async (s) => {
        const meta = await reqToPromise<EvidenceMetaRow | undefined>(s.meta.get([owner, 'order']));
        let order = Number(meta?.value ?? 0);
        let changed = false;
        for (const source of records) {
          if (!isEvidenceRecord(source) || isServerOnlyEvidenceKind(source.kind))
            throw new Error('Invalid client evidence');
          const record = structuredClone(source);
          const existing = await reqToPromise<EvidenceRow | undefined>(
            s.records.get([owner, record.id])
          );
          if (existing) {
            if (evidenceKey(existing.record) !== evidenceKey(record))
              throw new Error('Immutable evidence conflict');
            continue;
          }
          const row: EvidenceRow = {
            owner,
            id: record.id,
            record,
            order: ++order,
            processId: captureProcessId()
          };
          await reqToPromise(s.records.add(row));
          if (owner.startsWith('account:')) await reqToPromise(s.outbox.add(row));
          changed = true;
        }
        await reqToPromise(s.meta.put({ owner, key: 'order', value: order }));
        if (changed) await bumpEvidenceContentRevision(s, owner);
      });
      notify(true, true);
    },
    async checkpoints(): Promise<unknown[]> {
      return evidenceTransaction(db, 'readonly', async (s) =>
        (await reqToPromise<EvidenceMetaRow[]>(s.meta.getAll()))
          .filter((r) => r.owner === owner && r.key.startsWith('checkpoint:'))
          .map((r) => r.value)
      );
    },
    async getCheckpoint(id: string): Promise<unknown> {
      return evidenceTransaction(
        db,
        'readonly',
        async (s) =>
          (await reqToPromise<EvidenceMetaRow | undefined>(s.meta.get([owner, `checkpoint:${id}`])))
            ?.value ?? null
      );
    },
    async setCheckpoint(id: string, value: unknown) {
      await evidenceTransaction(db, 'readwrite', async (s) => {
        if (value === null) await reqToPromise(s.meta.delete([owner, `checkpoint:${id}`]));
        else await reqToPromise(s.meta.put({ owner, key: `checkpoint:${id}`, value }));
      });
    },
    async getImportStatus() {
      return evidenceTransaction(db, 'readonly', async (s) => {
        const assignment = await reqToPromise<EvidenceMetaRow | undefined>(
          s.meta.get(['unclaimed', 'import-owner'])
        );
        if (assignment && assignment.value !== owner.split(':', 2).join(':'))
          return { count: 0, blocked: true };
        let count = 0;
        const guest = await reqToPromise<EvidenceRow[]>(
          s.records.index('owner').getAll('unclaimed')
        );
        for (const row of guest)
          if (
            !isServerOnlyEvidenceKind(row.record.kind) &&
            !(await reqToPromise(s.meta.get(['unclaimed', `import:${row.id}`])))
          )
            count++;
        return { count, blocked: false };
      });
    },
    /** One destination for the source ledger keeps its complete exposure chronology together. */
    async importUnclaimed(isCurrent: () => boolean): Promise<number> {
      if (!owner.startsWith('account:')) throw new Error('Evidence import requires an account');
      const current = () => {
        if (!isCurrent()) throw new DOMException('Evidence owner changed', 'AbortError');
      };
      const count = await evidenceTransaction(db, 'readwrite', async (s) => {
        current();
        const assignment = await reqToPromise<EvidenceMetaRow | undefined>(
          s.meta.get(['unclaimed', 'import-owner'])
        );
        if (assignment && assignment.value !== owner.split(':', 2).join(':'))
          throw new Error('Guest evidence already assigned');
        const guest = (
          await reqToPromise<EvidenceRow[]>(s.records.index('owner').getAll('unclaimed'))
        ).sort((a, b) => a.order - b.order);
        let order = Number(
            (await reqToPromise<EvidenceMetaRow | undefined>(s.meta.get([owner, 'order'])))
              ?.value ?? 0
          ),
          imported = 0;
        for (const source of guest) {
          current();
          if (
            isServerOnlyEvidenceKind(source.record.kind) ||
            (await reqToPromise(s.meta.get(['unclaimed', `import:${source.id}`])))
          )
            continue;
          if (!isEvidenceRecord(source.record)) throw new Error('Invalid guest evidence');
          const existing = await reqToPromise<EvidenceRow | undefined>(
            s.records.get([owner, source.id])
          );
          if (existing && evidenceKey(existing.record) !== evidenceKey(source.record))
            throw new Error('Guest evidence ID conflict');
          if (!existing) {
            const row = { ...source, owner, order: ++order };
            await reqToPromise(s.records.add(row));
            await reqToPromise(s.outbox.add(row));
          }
          await reqToPromise(
            s.meta.add({
              owner: 'unclaimed',
              key: `import:${source.id}`,
              value: owner.split(':', 2).join(':')
            })
          );
          imported++;
        }
        if (imported)
          await reqToPromise(
            s.meta.put({
              owner: 'unclaimed',
              key: 'import-owner',
              value: owner.split(':', 2).join(':')
            })
          );
        await reqToPromise(s.meta.put({ owner, key: 'order', value: order }));
        if (imported) await bumpEvidenceContentRevision(s, owner);
        current();
        return imported;
      });
      notify(true, true);
      return count;
    },
    async orphanCandidates() {
      return evidenceTransaction(db, 'readonly', async (s) =>
        selectOrphanCandidates(await rows<EvidenceRow>(s.records), captureProcessId())
      );
    },
    async all(): Promise<EvidenceRecord[]> {
      return evidenceTransaction(db, 'readonly', async (s) =>
        (await rows<EvidenceRow>(s.records)).sort((a, b) => a.order - b.order).map((r) => r.record)
      );
    },
    ...syncStore
  };
}

export type LearningEvidenceRepository = ReturnType<typeof createLearningEvidenceRepository>;
