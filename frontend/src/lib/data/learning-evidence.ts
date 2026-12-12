/** Prospective evidence only: no migration or promotion of historical attempts. */
import { payloadKey } from './owned-training';
import { reqToPromise } from './training-db';
import { notifyTrainingDataChange } from './training-data-events';
import type { HistoryStateMeta } from '../learning-history-status';

export const LEARNING_EVIDENCE_DB_NAME = 'opencw_learning_evidence_v1';
export type EvidenceKind =
  | 'plan'
  | 'observation'
  | 'exposure-open'
  | 'exposure-close'
  | 'terminal'
  | 'milestone'
  | 'milestone-correction';
export interface EvidenceRecord extends Record<string, unknown> {
  id: string;
  kind: EvidenceKind;
  policy_version: string;
  recorded_at: string;
}
export interface EvidenceChange {
  revision: string;
  kind: EvidenceKind;
  record: EvidenceRecord;
}
interface Row {
  owner: string;
  id: string;
  record: EvidenceRecord;
  order: number;
  processId?: string;
}
interface Pending extends Row {
  error?: string;
  permanent?: boolean;
  /** Terminal record whose permanent rejection made this dependent impossible to submit. */
  blockedBy?: string;
}
interface Meta {
  owner: string;
  key: string;
  value: unknown;
}
const kinds: EvidenceKind[] = [
  'plan',
  'observation',
  'exposure-open',
  'exposure-close',
  'terminal',
  'milestone',
  'milestone-correction'
];

/** First history-state read for an owner (pre-marker ledger migration). */
const HISTORY_SEEN_KEY = 'sync:seen';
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
const serverOnly = (kind: EvidenceKind) => kind === 'milestone' || kind === 'milestone-correction';
/** Persisted timestamps are validated before they can establish completeness. */
const timestampValue = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

export function isEvidenceRecord(value: unknown): value is EvidenceRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.trim().length > 0 &&
    r.id.length <= 128 &&
    typeof r.kind === 'string' &&
    kinds.includes(r.kind as EvidenceKind) &&
    r.policy_version === 'learning-policy-1.0' &&
    typeof r.recorded_at === 'string' &&
    Number.isFinite(Date.parse(r.recorded_at)) &&
    !('owner_key' in r) &&
    !('user_id' in r)
  );
}

/** Canonical wire normalization: sets and equivalent UTC timestamps keep retry identity. */
function normalized(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) {
    const array = value.map((entry) => normalized(entry));
    return ['targets', 'characters', 'introduced_characters', 'observation_ids'].includes(key)
      ? array.sort()
      : array;
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalized(v, k)]));
  if (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ) {
    const time = new Date(value);
    if (!Number.isNaN(time.getTime())) {
      const fraction = (value.match(/\.(\d+)/)?.[1] ?? '').replace(/0+$/, '');
      return time.toISOString().slice(0, 19) + (fraction ? `.${fraction}` : '') + 'Z';
    }
  }
  return value;
}
export const evidenceKey = (record: EvidenceRecord) => payloadKey(normalized(record));

async function transaction<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  operation: (stores: Record<string, IDBObjectStore>) => Promise<T>
): Promise<T> {
  const tx = db.transaction(['records', 'outbox', 'meta'], mode);
  const done = new Promise<DOMException | null>((resolve) => {
    tx.oncomplete = () => resolve(null);
    tx.onabort = () =>
      resolve(tx.error ?? new DOMException('Evidence transaction aborted', 'AbortError'));
  });
  try {
    const result = await operation(
      Object.fromEntries(['records', 'outbox', 'meta'].map((name) => [name, tx.objectStore(name)]))
    );
    const error = await done;
    if (error) throw error;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* Already settled. */
    }
    await done;
    throw error;
  }
}
export function openLearningEvidenceDb(
  factory?: IDBFactory,
  name = LEARNING_EVIDENCE_DB_NAME
): Promise<IDBDatabase> {
  const idb = factory ?? (typeof window === 'undefined' ? undefined : window.indexedDB);
  if (!idb) return Promise.reject(new Error('Evidence storage unavailable'));
  return new Promise((resolve, reject) => {
    const request = idb.open(name, 1);
    let cancelled = false;
    const fail = (error: Error) => {
      cancelled = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => {
      fail(new Error('Evidence storage timed out'));
      try {
        request.transaction?.abort();
      } catch {
        /* Settled. */
      }
    }, 10000);
    request.onupgradeneeded = () => {
      if (cancelled) {
        request.transaction?.abort();
        return;
      }
      for (const store of ['records', 'outbox'])
        request.result
          .createObjectStore(store, { keyPath: ['owner', 'id'] })
          .createIndex('owner', 'owner');
      request.result.createObjectStore('meta', { keyPath: ['owner', 'key'] });
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      if (cancelled) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => fail(request.error ?? new Error('Cannot open evidence storage'));
    request.onblocked = () => fail(new Error('Evidence storage is blocked by another tab'));
  });
}
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Direct upload dependencies defined by the additive evidence contract. */
function dependencyIds(
  record: EvidenceRecord,
  recordsById: ReadonlyMap<string, Row>,
  plansBySession: ReadonlyMap<string, string[]>
): string[] {
  const session = typeof record.session_id === 'string' ? record.session_id : '';
  switch (record.kind) {
    case 'exposure-open':
      // A session-scoped guard is capture evidence for a specific plan. The
      // server enforces the same dependency, so a permanently rejected plan
      // must terminalize its guards instead of retrying them forever.
      return session ? [...(plansBySession.get(session) ?? [])] : [];
    case 'observation': {
      const dependencies = session ? [...(plansBySession.get(session) ?? [])] : [];
      const presentation = typeof record.presentation_id === 'string' ? record.presentation_id : '';
      if (presentation)
        for (const row of recordsById.values())
          if (row.record.kind === 'exposure-open' && row.record.presentation_id === presentation)
            dependencies.push(row.id);
      return dependencies;
    }
    case 'exposure-close':
      return typeof record.open_id === 'string' ? [record.open_id] : [];
    case 'terminal':
      return [
        ...(session ? (plansBySession.get(session) ?? []) : []),
        ...stringList(record.observation_ids)
      ];
    default:
      return [];
  }
}

/**
 * Marks pending dependents of permanently rejected records as terminal.
 * They remain in the outbox with their original evidence for diagnosis, but
 * are no longer retryable and no longer count as pending upload work.
 */
async function blockDependentRejections(
  stores: Record<string, IDBObjectStore>,
  owner: string
): Promise<void> {
  const records = await reqToPromise<Row[]>(stores.records.index('owner').getAll(owner));
  const outbox = (await reqToPromise<Pending[]>(stores.outbox.getAll())).filter(
    (row) => row.owner === owner
  );
  const permanent = new Set(outbox.filter((row) => row.permanent).map((row) => row.id));
  if (!permanent.size) return;
  const recordsById = new Map(records.map((row) => [row.id, row]));
  const plansBySession = new Map<string, string[]>();
  for (const row of records)
    if (row.record.kind === 'plan' && typeof row.record.session_id === 'string') {
      const plans = plansBySession.get(row.record.session_id);
      if (plans) plans.push(row.id);
      else plansBySession.set(row.record.session_id, [row.id]);
    }
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of outbox) {
      if (row.permanent) continue;
      const blockedBy = dependencyIds(row.record, recordsById, plansBySession).find((id) =>
        permanent.has(id)
      );
      if (!blockedBy) continue;
      const blocked: Pending = {
        ...row,
        error: 'EVIDENCE_DEPENDENCY_REJECTED',
        permanent: true,
        blockedBy
      };
      await reqToPromise(stores.outbox.put(blocked));
      Object.assign(row, blocked);
      permanent.add(row.id);
      changed = true;
    }
  }
}

export function createLearningEvidenceRepository(db: IDBDatabase, owner: string) {
  if (!owner.trim()) throw new Error('Evidence requires an owner');
  const rows = <T>(store: IDBObjectStore) => reqToPromise<T[]>(store.index('owner').getAll(owner));
  const notify = (local = false, content = true) =>
    notifyTrainingDataChange(owner, local, 'learning-evidence', content);
  /** Persisted monotonic revision of projected evidence content (records + completeness). */
  async function bumpContentRevision(s: Record<string, IDBObjectStore>): Promise<void> {
    const existing = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'content:revision']));
    const next =
      (typeof existing?.value === 'number' && Number.isSafeInteger(existing.value)
        ? existing.value
        : 0) + 1;
    await reqToPromise(s.meta.put({ owner, key: 'content:revision', value: next }));
  }
  /**
   * A protocol write proves this ledger is not a pre-marker legacy ledger, so
   * the one-time legacy adoption must never run after a partially applied
   * download (which would mark genuinely missing evidence as usable history).
   */
  async function recordProtocolRead(s: Record<string, IDBObjectStore>) {
    const seen = await reqToPromise<Meta | undefined>(s.meta.get([owner, HISTORY_SEEN_KEY]));
    if (!seen)
      await reqToPromise(
        s.meta.put({ owner, key: HISTORY_SEEN_KEY, value: new Date().toISOString() })
      );
  }
  /**
   * Persist completion metadata atomically with the data that established it.
   * `serverAuthoritativeReset` is set only when the server mandates a full
   * re-download: that feed then defines the ledger, so the watermark is replaced
   * instead of preserved. A loss-repair re-download preserves it.
   */
  async function recordCompletion(
    s: Record<string, IDBObjectStore>,
    at: string,
    serverAuthoritativeReset = false
  ): Promise<boolean> {
    const completed = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:completed']));
    const markerChanged = !completed || timestampValue(completed.value) === null;
    // A successful drained round repairs an unreadable marker instead of leaving
    // the ledger permanently stuck in a corrupt-marker recovery state.
    if (markerChanged) await reqToPromise(s.meta.put({ owner, key: 'sync:completed', value: at }));
    await reqToPromise(s.meta.put({ owner, key: 'sync:last', value: at }));
    // Append-only ledger watermark: a later read that finds fewer records knows
    // local evidence was deleted and cannot trust the marker.
    const count = await reqToPromise<number>(s.records.index('owner').count(owner));
    const previous = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:records']));
    const repair = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:repair']));
    const previousWatermark =
      typeof previous?.value === 'number' && Number.isSafeInteger(previous.value)
        ? previous.value
        : null;
    const repairWatermark =
      typeof repair?.value === 'number' && Number.isSafeInteger(repair.value) ? repair.value : null;
    // A repair re-download must not lower the watermark: if the remote no
    // longer holds records the marker certified, the ledger stays genuinely
    // incomplete instead of silently accepting the loss. Only a
    // server-mandated reset makes the remote feed authoritative.
    const watermark = serverAuthoritativeReset
      ? count
      : Math.max(previousWatermark ?? repairWatermark ?? 0, count);
    await reqToPromise(s.meta.put({ owner, key: 'sync:records', value: watermark }));
    if (count >= watermark) await reqToPromise(s.meta.delete([owner, 'sync:repair']));
    return markerChanged || watermark !== previousWatermark;
  }
  return {
    async append(records: readonly EvidenceRecord[]) {
      await transaction(db, 'readwrite', async (s) => {
        const meta = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'order']));
        let order = Number(meta?.value ?? 0);
        let changed = false;
        for (const source of records) {
          if (!isEvidenceRecord(source) || serverOnly(source.kind))
            throw new Error('Invalid client evidence');
          const record = structuredClone(source);
          const existing = await reqToPromise<Row | undefined>(s.records.get([owner, record.id]));
          if (existing) {
            if (evidenceKey(existing.record) !== evidenceKey(record))
              throw new Error('Immutable evidence conflict');
            continue;
          }
          const row: Row = {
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
        if (changed) await bumpContentRevision(s);
      });
      notify(true, true);
    },
    async checkpoints(): Promise<unknown[]> {
      return transaction(db, 'readonly', async (s) =>
        (await reqToPromise<Meta[]>(s.meta.getAll()))
          .filter((r) => r.owner === owner && r.key.startsWith('checkpoint:'))
          .map((r) => r.value)
      );
    },
    async getCheckpoint(id: string): Promise<unknown> {
      return transaction(
        db,
        'readonly',
        async (s) =>
          (await reqToPromise<Meta | undefined>(s.meta.get([owner, `checkpoint:${id}`])))?.value ??
          null
      );
    },
    async setCheckpoint(id: string, value: unknown) {
      await transaction(db, 'readwrite', async (s) => {
        if (value === null) await reqToPromise(s.meta.delete([owner, `checkpoint:${id}`]));
        else await reqToPromise(s.meta.put({ owner, key: `checkpoint:${id}`, value }));
      });
    },
    async getImportStatus() {
      return transaction(db, 'readonly', async (s) => {
        const assignment = await reqToPromise<Meta | undefined>(
          s.meta.get(['unclaimed', 'import-owner'])
        );
        if (assignment && assignment.value !== owner.split(':', 2).join(':'))
          return { count: 0, blocked: true };
        let count = 0;
        const guest = await reqToPromise<Row[]>(s.records.index('owner').getAll('unclaimed'));
        for (const row of guest)
          if (
            !serverOnly(row.record.kind) &&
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
      const count = await transaction(db, 'readwrite', async (s) => {
        current();
        const assignment = await reqToPromise<Meta | undefined>(
          s.meta.get(['unclaimed', 'import-owner'])
        );
        if (assignment && assignment.value !== owner.split(':', 2).join(':'))
          throw new Error('Guest evidence already assigned');
        const guest = (
          await reqToPromise<Row[]>(s.records.index('owner').getAll('unclaimed'))
        ).sort((a, b) => a.order - b.order);
        let order = Number(
            (await reqToPromise<Meta | undefined>(s.meta.get([owner, 'order'])))?.value ?? 0
          ),
          imported = 0;
        for (const source of guest) {
          current();
          if (
            serverOnly(source.record.kind) ||
            (await reqToPromise(s.meta.get(['unclaimed', `import:${source.id}`])))
          )
            continue;
          if (!isEvidenceRecord(source.record)) throw new Error('Invalid guest evidence');
          const existing = await reqToPromise<Row | undefined>(s.records.get([owner, source.id]));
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
        current();
        return imported;
      });
      notify(true, true);
      return count;
    },
    async orphanCandidates() {
      return transaction(db, 'readonly', async (s) => {
        const all = await rows<Row>(s.records);
        const closed = new Set(
          all.filter((r) => r.record.kind === 'exposure-close').map((r) => r.record.open_id)
        );
        const finalized = new Set(
          all.filter((r) => r.record.kind === 'terminal').map((r) => r.record.session_id)
        );
        return all
          .filter(
            (r) =>
              r.processId &&
              r.processId !== captureProcessId() &&
              ((r.record.kind === 'exposure-open' && !closed.has(r.id)) ||
                (r.record.kind === 'plan' && !finalized.has(r.record.session_id)))
          )
          .map((r) => ({ record: r.record, processId: r.processId! }));
      });
    },
    async all(): Promise<EvidenceRecord[]> {
      return transaction(db, 'readonly', async (s) =>
        (await rows<Row>(s.records)).sort((a, b) => a.order - b.order).map((r) => r.record)
      );
    },
    /**
     * Persisted history-state facts. Completeness is read from metadata, never
     * from live synchronization activity. The first read for an owner reports
     * `firstRead` so a pre-marker local ledger can be adopted as usable once.
     */
    async getHistoryState(
      options: { claimLegacyAdoption?: boolean } = {}
    ): Promise<HistoryStateMeta> {
      return transaction(db, 'readwrite', async (s) => {
        const seen = await reqToPromise<Meta | undefined>(s.meta.get([owner, HISTORY_SEEN_KEY]));
        const firstRead = !seen;
        let adoptedLegacy = false;
        const completed = await reqToPromise<Meta | undefined>(
          s.meta.get([owner, 'sync:completed'])
        );
        const last = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:last']));
        const adopted = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:adopted']));
        const cursor = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'cursor']));
        const records = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:records']));
        const repair = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:repair']));
        const currentRecordCount = await reqToPromise<number>(
          s.records.index('owner').count(owner)
        );
        // The projection loader owns the one-time migration decision. It is
        // claimed atomically here so an unrelated history-state read can never
        // consume the migration and leave a legacy ledger misclassified.
        if (options.claimLegacyAdoption && !seen) {
          const recordCount = await reqToPromise<number>(s.records.index('owner').count(owner));
          adoptedLegacy = Boolean(cursor?.value) || recordCount > 0;
          if (adoptedLegacy) {
            await reqToPromise(
              s.meta.put({ owner, key: 'sync:adopted', value: new Date().toISOString() })
            );
            // Adoption changes completeness and therefore projected content.
            await bumpContentRevision(s);
          }
          await reqToPromise(
            s.meta.put({ owner, key: HISTORY_SEEN_KEY, value: new Date().toISOString() })
          );
        }
        // Marker values are validated, not trusted: a corrupt or partial write
        // must never be read as confirmed completeness.
        const at = timestampValue(completed?.value);
        const completedRecordCount =
          typeof records?.value === 'number' &&
          Number.isSafeInteger(records.value) &&
          records.value >= 0
            ? records.value
            : null;
        return {
          initialSyncCompletedAt: at,
          lastSyncedAt: timestampValue(last?.value),
          hasCursor: typeof cursor?.value === 'string' && cursor.value.length > 0,
          adoptedLegacy: adoptedLegacy || timestampValue(adopted?.value) !== null,
          completedRecordCount,
          recordCount: currentRecordCount,
          // Presence of the repair marker means a full re-download was already
          // attempted for the certified watermark; it is cleared on recovery,
          // server reset or a new completion.
          // Any persisted repair marker bounds automatic retries, including a
          // corrupt value; a manual refresh can still force one more attempt.
          repairAttempted: repair !== undefined,
          completedMarkerInvalid: completed !== undefined && at === null,
          firstRead
        };
      });
    },
    /**
     * True when local records were deleted after a completion marker certified
     * them. An incremental changes feed cannot return them (the cursor already
     * passed them), so the sync protocol must request a full re-download.
     */
    async needsFullResync(): Promise<boolean> {
      return transaction(db, 'readwrite', async (s) => {
        const completed = await reqToPromise<Meta | undefined>(
          s.meta.get([owner, 'sync:completed'])
        );
        const watermark = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:records']));
        const count = await reqToPromise<number>(s.records.index('owner').count(owner));
        // Record loss is detected from the watermark independently of marker
        // validity: a corrupt marker combined with loss must still recover.
        if (
          typeof watermark?.value === 'number' &&
          Number.isSafeInteger(watermark.value) &&
          watermark.value >= 0 &&
          count < watermark.value
        )
          return true;
        // A corrupt marker can only be repaired by an authoritative re-download.
        return completed !== undefined && timestampValue(completed.value) === null;
      });
    },
    /** Record that a full re-download was attempted for the current watermark. */
    async markRepairAttempted(watermark: number): Promise<void> {
      await transaction(db, 'readwrite', async (s) => {
        await reqToPromise(s.meta.put({ owner, key: 'sync:repair', value: watermark }));
      });
    },
    /**
     * Atomically invalidate completion/cursor metadata and record the repair
     * attempt. A crash between these writes must not drop the certified
     * watermark and let a later drained page re-mark a lossy ledger complete.
     */
    async beginRepair(watermark: number): Promise<void> {
      await transaction(db, 'readwrite', async (s) => {
        await reqToPromise(s.meta.delete([owner, 'cursor']));
        await reqToPromise(s.meta.delete([owner, 'sync:completed']));
        await reqToPromise(s.meta.delete([owner, 'sync:last']));
        // Keep the certified record watermark: it is what prevents a drained
        // repair page from re-marking an unrecovered loss as complete.
        await reqToPromise(s.meta.put({ owner, key: 'sync:repair', value: watermark }));
        await bumpContentRevision(s);
      });
      notify(false, true);
    },
    /** Record that this owner's evidence changes feed has been fully applied. */
    async markSyncCompleted(at = new Date().toISOString()): Promise<void> {
      const changed = await transaction(db, 'readwrite', async (s) => {
        await recordProtocolRead(s);
        const changed = await recordCompletion(s, at);
        if (changed) await bumpContentRevision(s);
        return changed;
      });
      if (changed) notify(false, true);
    },
    /**
     * Lightweight persisted-input fingerprint for wake/authoritative-use checks:
     * content revision plus completeness facts and current record count.
     */
    async getInputFingerprint(): Promise<{
      revision: number;
      recordCount: number;
      completedRecordCount: number | null;
      initialSyncCompletedAt: string | null;
    }> {
      return transaction(db, 'readonly', async (s) => {
        const revision = await reqToPromise<Meta | undefined>(
          s.meta.get([owner, 'content:revision'])
        );
        const completed = await reqToPromise<Meta | undefined>(
          s.meta.get([owner, 'sync:completed'])
        );
        const records = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:records']));
        const recordCount = await reqToPromise<number>(s.records.index('owner').count(owner));
        return {
          revision:
            typeof revision?.value === 'number' && Number.isSafeInteger(revision.value)
              ? revision.value
              : 0,
          recordCount,
          completedRecordCount:
            typeof records?.value === 'number' && Number.isSafeInteger(records.value)
              ? records.value
              : null,
          initialSyncCompletedAt: timestampValue(completed?.value)
        };
      });
    },
    /** Persisted revision of projected evidence content (records + completeness). */
    async getContentRevision(): Promise<number> {
      return transaction(db, 'readonly', async (s) => {
        const meta = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'content:revision']));
        return typeof meta?.value === 'number' && Number.isSafeInteger(meta.value) ? meta.value : 0;
      });
    },
    async pending(): Promise<EvidenceRecord[]> {
      return transaction(db, 'readwrite', async (s) => {
        await blockDependentRejections(s, owner);
        return (await rows<Pending>(s.outbox))
          .filter((r) => !r.permanent)
          .sort((a, b) => a.order - b.order)
          .map((r) => r.record);
      });
    },
    /** Terminal evidence IDs kept locally but never retried. */
    async rejectedIds(): Promise<string[]> {
      return transaction(db, 'readwrite', async (s) => {
        await blockDependentRejections(s, owner);
        return (await rows<Pending>(s.outbox))
          .filter((r) => r.permanent)
          .sort((a, b) => a.order - b.order)
          .map((r) => r.id);
      });
    },
    async acknowledge(ids: readonly string[]) {
      await transaction(db, 'readwrite', async (s) => {
        for (const id of ids) await reqToPromise(s.outbox.delete([owner, id]));
      });
      // Outbox bookkeeping only: projected content cannot change.
      notify(false, false);
    },
    async reject(id: string, error: string, permanent: boolean) {
      const changed = await transaction(db, 'readwrite', async (s) => {
        const row = await reqToPromise<Pending | undefined>(s.outbox.get([owner, id]));
        // A permanent rejection is terminal. A later retryable or concurrent
        // response must never downgrade it and restart an endless upload loop.
        if (!row || row.permanent) return false;
        await reqToPromise(s.outbox.put({ ...row, error, permanent }));
        if (permanent) {
          await blockDependentRejections(s, owner);
          await bumpContentRevision(s);
          return true;
        }
        return false;
      });
      // Retryable failures are freshness only; permanent rejections remove
      // claims from the projection and therefore change content.
      if (changed) notify(false, true);
    },
    async applyPage(
      changes: readonly EvidenceChange[],
      cursor: string,
      expectedCursor?: string | null,
      /** True when this page drains the changes feed (has_more === false). */
      drained = false,
      /** True only when the server mandated the full re-download. */
      serverAuthoritativeReset = false
    ) {
      const content = await transaction(db, 'readwrite', async (s) => {
        const previous = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'cursor']));
        if (expectedCursor !== undefined && (previous?.value ?? null) !== expectedCursor)
          throw new Error('Evidence checkpoint changed');
        await recordProtocolRead(s);
        let changed = false;
        for (const change of changes) {
          if (
            !isEvidenceRecord(change.record) ||
            change.kind !== change.record.kind ||
            !/^\d+$/.test(change.revision)
          )
            throw new Error('Invalid evidence change');
          const existing = await reqToPromise<Row | undefined>(
            s.records.get([owner, change.record.id])
          );
          if (existing && evidenceKey(existing.record) !== evidenceKey(change.record))
            throw new Error('Downloaded evidence conflict');
          if (existing) continue; // duplicate remote record: no content change
          await reqToPromise(
            s.records.put({
              owner,
              id: change.record.id,
              record: change.record,
              order: Number(change.revision)
            })
          );
          changed = true;
        }
        await reqToPromise(s.meta.put({ owner, key: 'cursor', value: cursor }));
        // A drained feed means the device now has every remote evidence change.
        // Commit completeness with the same transaction so a later upload
        // failure or browser termination cannot leave a false incomplete state.
        if (drained)
          changed =
            (await recordCompletion(s, new Date().toISOString(), serverAuthoritativeReset)) ||
            changed;
        if (changed) await bumpContentRevision(s);
        return changed;
      });
      // Only a record/completeness change can alter the projection.
      notify(false, content);
      return content;
    },
    async getCursor(): Promise<string | null> {
      return transaction(
        db,
        'readonly',
        async (s) =>
          ((await reqToPromise<Meta | undefined>(s.meta.get([owner, 'cursor'])))
            ?.value as string) ?? null
      );
    },
    async resetCursor(expectedCursor?: string | null) {
      await transaction(db, 'readwrite', async (s) => {
        const previous = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'cursor']));
        if (expectedCursor !== undefined && (previous?.value ?? null) !== expectedCursor)
          throw new Error('Evidence checkpoint changed');
        // The server requires a full re-download, so the previous completion
        // marker no longer describes the ledger being rebuilt.
        await reqToPromise(s.meta.delete([owner, 'cursor']));
        await reqToPromise(s.meta.delete([owner, 'sync:completed']));
        await reqToPromise(s.meta.delete([owner, 'sync:last']));
        await reqToPromise(s.meta.delete([owner, 'sync:records']));
        await reqToPromise(s.meta.delete([owner, 'sync:repair']));
        await bumpContentRevision(s);
      });
      notify(false, true);
    },
    async clientId(): Promise<string> {
      return transaction(db, 'readwrite', async (s) => {
        const previous = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'client']));
        if (previous) return String(previous.value);
        const value = crypto.randomUUID();
        await reqToPromise(s.meta.put({ owner, key: 'client', value }));
        return value;
      });
    },
    async getSyncStatus() {
      return transaction(db, 'readwrite', async (s) => {
        await blockDependentRejections(s, owner);
        const outbox = await rows<Pending>(s.outbox);
        const retryable = outbox.filter((r) => !r.permanent);
        const rejected = outbox.filter((r) => r.permanent && !r.blockedBy);
        const blocked = outbox.filter((r) => r.permanent && r.blockedBy);
        const last = await reqToPromise<Meta | undefined>(s.meta.get([owner, 'sync:last']));
        return {
          pending: retryable.length,
          rejected: rejected.length,
          blocked: blocked.length,
          error: retryable.find((r) => r.error)?.error ?? null,
          lastSyncedAt: typeof last?.value === 'string' ? last.value : null
        };
      });
    }
  };
}
export type LearningEvidenceRepository = ReturnType<typeof createLearningEvidenceRepository>;
