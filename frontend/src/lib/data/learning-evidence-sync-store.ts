/** IndexedDB synchronization, outbox, and completeness metadata operations for learning evidence. */
import { reqToPromise, withTransaction } from './training-db';
import { notifyTrainingDataChange } from './training-data-events';
import type { HistoryStateMeta } from '../learning-history-status';
import {
  computeCompletionWatermark,
  evaluateHistoryState,
  evidenceKey,
  findBlockedDependentRejections,
  isValidEvidenceChange,
  needsFullResyncFromMeta,
  parsePersistedTimestamp,
  safeIntegerValue,
  summarizeSyncStatus,
  type EvidenceChange,
  type EvidenceInputFingerprint,
  type EvidenceMetaRow,
  type EvidenceRecord,
  type EvidenceRow,
  type EvidenceSyncStatus,
  type PendingEvidenceRow
} from './learning-evidence-model';

/** First history-state read for an owner (pre-marker ledger migration). */
const HISTORY_SEEN_KEY = 'sync:seen';

export function evidenceTransaction<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  operation: (stores: Record<string, IDBObjectStore>) => Promise<T>
): Promise<T> {
  return withTransaction(db, ['records', 'outbox', 'meta'], mode, operation);
}

export function ownerEvidenceRows<T>(store: IDBObjectStore, owner: string): Promise<T[]> {
  return reqToPromise<T[]>(store.index('owner').getAll(owner));
}

/** Persisted monotonic revision of projected evidence content (records + completeness). */
export async function bumpEvidenceContentRevision(
  stores: Record<string, IDBObjectStore>,
  owner: string
): Promise<void> {
  const existing = await reqToPromise<EvidenceMetaRow | undefined>(
    stores.meta.get([owner, 'content:revision'])
  );
  const next = (safeIntegerValue(existing?.value) ?? 0) + 1;
  await reqToPromise(stores.meta.put({ owner, key: 'content:revision', value: next }));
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
  const records = await ownerEvidenceRows<EvidenceRow>(stores.records, owner);
  const outbox = (await reqToPromise<PendingEvidenceRow[]>(stores.outbox.getAll())).filter(
    (row) => row.owner === owner
  );
  for (const blocked of findBlockedDependentRejections(records, outbox))
    await reqToPromise(stores.outbox.put(blocked));
}

export function createLearningEvidenceSyncStore(db: IDBDatabase, owner: string) {
  const rows = <T>(store: IDBObjectStore) => ownerEvidenceRows<T>(store, owner);
  const notify = (local = false, content = true) =>
    notifyTrainingDataChange(owner, local, 'learning-evidence', content);
  const bumpContentRevision = (s: Record<string, IDBObjectStore>) =>
    bumpEvidenceContentRevision(s, owner);
  const getMeta = (s: Record<string, IDBObjectStore>, key: string) =>
    reqToPromise<EvidenceMetaRow | undefined>(s.meta.get([owner, key]));
  const putMeta = (s: Record<string, IDBObjectStore>, key: string, value: unknown) =>
    reqToPromise(s.meta.put({ owner, key, value }));
  const delMeta = (s: Record<string, IDBObjectStore>, key: string) =>
    reqToPromise(s.meta.delete([owner, key]));

  /**
   * A protocol write proves this ledger is not a pre-marker legacy ledger, so
   * the one-time legacy adoption must never run after a partially applied
   * download (which would mark genuinely missing evidence as usable history).
   */
  async function recordProtocolRead(s: Record<string, IDBObjectStore>) {
    if (!(await getMeta(s, HISTORY_SEEN_KEY)))
      await putMeta(s, HISTORY_SEEN_KEY, new Date().toISOString());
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
    const completed = await getMeta(s, 'sync:completed');
    const markerChanged = !completed || parsePersistedTimestamp(completed.value) === null;
    // A successful drained round repairs an unreadable marker instead of leaving
    // the ledger permanently stuck in a corrupt-marker recovery state.
    if (markerChanged) await putMeta(s, 'sync:completed', at);
    await putMeta(s, 'sync:last', at);
    // Append-only ledger watermark: a later read that finds fewer records knows
    // local evidence was deleted and cannot trust the marker.
    const count = await reqToPromise<number>(s.records.index('owner').count(owner));
    const previous = await getMeta(s, 'sync:records');
    const repair = await getMeta(s, 'sync:repair');
    const { watermark, previousWatermark } = computeCompletionWatermark(
      count,
      previous?.value,
      repair?.value,
      serverAuthoritativeReset
    );
    await putMeta(s, 'sync:records', watermark);
    if (count >= watermark) await delMeta(s, 'sync:repair');
    return markerChanged || watermark !== previousWatermark;
  }

  return {
    /**
     * Persisted history-state facts. Completeness is read from metadata, never
     * from live synchronization activity. The first read for an owner reports
     * `firstRead` so a pre-marker local ledger can be adopted as usable once.
     */
    async getHistoryState(
      options: { claimLegacyAdoption?: boolean } = {}
    ): Promise<HistoryStateMeta> {
      return evidenceTransaction(db, 'readwrite', async (s) => {
        const seen = await getMeta(s, HISTORY_SEEN_KEY);
        let adoptedLegacy = false;
        const completed = await getMeta(s, 'sync:completed');
        const last = await getMeta(s, 'sync:last');
        const adopted = await getMeta(s, 'sync:adopted');
        const cursor = await getMeta(s, 'cursor');
        const records = await getMeta(s, 'sync:records');
        const repair = await getMeta(s, 'sync:repair');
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
            await putMeta(s, 'sync:adopted', new Date().toISOString());
            // Adoption changes completeness and therefore projected content.
            await bumpContentRevision(s);
          }
          await putMeta(s, HISTORY_SEEN_KEY, new Date().toISOString());
        }
        return evaluateHistoryState({
          seen,
          completed,
          last,
          adopted,
          cursor,
          records,
          repair,
          currentRecordCount,
          adoptedLegacyNow: adoptedLegacy
        });
      });
    },
    /**
     * True when local records were deleted after a completion marker certified
     * them. An incremental changes feed cannot return them (the cursor already
     * passed them), so the sync protocol must request a full re-download.
     */
    async needsFullResync(): Promise<boolean> {
      return evidenceTransaction(db, 'readwrite', async (s) => {
        const completed = await getMeta(s, 'sync:completed');
        const watermark = await getMeta(s, 'sync:records');
        const count = await reqToPromise<number>(s.records.index('owner').count(owner));
        return needsFullResyncFromMeta(completed, watermark, count);
      });
    },
    /** Record that a full re-download was attempted for the current watermark. */
    async markRepairAttempted(watermark: number): Promise<void> {
      await evidenceTransaction(db, 'readwrite', async (s) => {
        await putMeta(s, 'sync:repair', watermark);
      });
    },
    /**
     * Atomically invalidate completion/cursor metadata and record the repair
     * attempt. A crash between these writes must not drop the certified
     * watermark and let a later drained page re-mark a lossy ledger complete.
     */
    async beginRepair(watermark: number): Promise<void> {
      await evidenceTransaction(db, 'readwrite', async (s) => {
        await delMeta(s, 'cursor');
        await delMeta(s, 'sync:completed');
        await delMeta(s, 'sync:last');
        // Keep the certified record watermark: it is what prevents a drained
        // repair page from re-marking an unrecovered loss as complete.
        await putMeta(s, 'sync:repair', watermark);
        await bumpContentRevision(s);
      });
      notify(false, true);
    },
    /** Record that this owner's evidence changes feed has been fully applied. */
    async markSyncCompleted(at = new Date().toISOString()): Promise<void> {
      const changed = await evidenceTransaction(db, 'readwrite', async (s) => {
        await recordProtocolRead(s);
        const updated = await recordCompletion(s, at);
        if (updated) await bumpContentRevision(s);
        return updated;
      });
      if (changed) notify(false, true);
    },
    /**
     * Lightweight persisted-input fingerprint for wake/authoritative-use checks:
     * content revision plus completeness facts and current record count.
     */
    async getInputFingerprint(): Promise<EvidenceInputFingerprint> {
      return evidenceTransaction(db, 'readonly', async (s) => {
        const revision = await getMeta(s, 'content:revision');
        const completed = await getMeta(s, 'sync:completed');
        const records = await getMeta(s, 'sync:records');
        const recordCount = await reqToPromise<number>(s.records.index('owner').count(owner));
        return {
          revision: safeIntegerValue(revision?.value) ?? 0,
          recordCount,
          completedRecordCount: safeIntegerValue(records?.value),
          initialSyncCompletedAt: parsePersistedTimestamp(completed?.value)
        };
      });
    },
    /** Persisted revision of projected evidence content (records + completeness). */
    async getContentRevision(): Promise<number> {
      return evidenceTransaction(db, 'readonly', async (s) => {
        const meta = await getMeta(s, 'content:revision');
        return safeIntegerValue(meta?.value) ?? 0;
      });
    },
    async pending(): Promise<EvidenceRecord[]> {
      return evidenceTransaction(db, 'readwrite', async (s) => {
        await blockDependentRejections(s, owner);
        return (await rows<PendingEvidenceRow>(s.outbox))
          .filter((r) => !r.permanent)
          .sort((a, b) => a.order - b.order)
          .map((r) => r.record);
      });
    },
    /** Terminal evidence IDs kept locally but never retried. */
    async rejectedIds(): Promise<string[]> {
      return evidenceTransaction(db, 'readwrite', async (s) => {
        await blockDependentRejections(s, owner);
        return (await rows<PendingEvidenceRow>(s.outbox))
          .filter((r) => r.permanent)
          .sort((a, b) => a.order - b.order)
          .map((r) => r.id);
      });
    },
    async acknowledge(ids: readonly string[]) {
      await evidenceTransaction(db, 'readwrite', async (s) => {
        for (const id of ids) await reqToPromise(s.outbox.delete([owner, id]));
      });
      // Outbox bookkeeping only: projected content cannot change.
      notify(false, false);
    },
    async reject(id: string, error: string, permanent: boolean) {
      const changed = await evidenceTransaction(db, 'readwrite', async (s) => {
        const row = await reqToPromise<PendingEvidenceRow | undefined>(s.outbox.get([owner, id]));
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
      const content = await evidenceTransaction(db, 'readwrite', async (s) => {
        const previous = await getMeta(s, 'cursor');
        if (expectedCursor !== undefined && (previous?.value ?? null) !== expectedCursor)
          throw new Error('Evidence checkpoint changed');
        await recordProtocolRead(s);
        let changed = false;
        for (const change of changes) {
          if (!isValidEvidenceChange(change)) throw new Error('Invalid evidence change');
          const existing = await reqToPromise<EvidenceRow | undefined>(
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
        await putMeta(s, 'cursor', cursor);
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
      return evidenceTransaction(
        db,
        'readonly',
        async (s) => ((await getMeta(s, 'cursor'))?.value as string) ?? null
      );
    },
    async resetCursor(expectedCursor?: string | null) {
      await evidenceTransaction(db, 'readwrite', async (s) => {
        const previous = await getMeta(s, 'cursor');
        if (expectedCursor !== undefined && (previous?.value ?? null) !== expectedCursor)
          throw new Error('Evidence checkpoint changed');
        // The server requires a full re-download, so the previous completion
        // marker no longer describes the ledger being rebuilt.
        await delMeta(s, 'cursor');
        await delMeta(s, 'sync:completed');
        await delMeta(s, 'sync:last');
        await delMeta(s, 'sync:records');
        await delMeta(s, 'sync:repair');
        await bumpContentRevision(s);
      });
      notify(false, true);
    },
    async clientId(): Promise<string> {
      return evidenceTransaction(db, 'readwrite', async (s) => {
        const previous = await getMeta(s, 'client');
        if (previous) return String(previous.value);
        const value = crypto.randomUUID();
        await putMeta(s, 'client', value);
        return value;
      });
    },
    async getSyncStatus(): Promise<EvidenceSyncStatus> {
      return evidenceTransaction(db, 'readwrite', async (s) => {
        await blockDependentRejections(s, owner);
        const outbox = await rows<PendingEvidenceRow>(s.outbox);
        const last = await getMeta(s, 'sync:last');
        return summarizeSyncStatus(outbox, last?.value);
      });
    }
  };
}
