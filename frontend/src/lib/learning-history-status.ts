/**
 * Learning-history readiness, completeness and synchronization freshness are
 * separate facts. Synchronization activity must never be read as evidence that
 * local learning history is incomplete, and unknown state must never be
 * rendered as confirmed incompleteness.
 *
 * - `HistoryCompleteness` answers "do we know of evidence that is missing from
 *   this device's local ledger?" It is derived from persisted ledger metadata,
 *   never from the current sync status.
 * - `HistoryStatus` is the render-visible readiness of the learning-history
 *   projection. Only `incomplete` and `unavailable` are recovery states.
 * - `SyncFreshness` (see learning-sync.svelte.ts) reports synchronization
 *   activity separately and never downgrades a ready projection.
 */
import type { EvidenceRecord } from './data/learning-evidence-model';

export type HistoryCompleteness = 'complete' | 'local' | 'partial' | 'unknown';
export type HistoryStatus = 'ready' | 'initializing' | 'incomplete' | 'unavailable' | 'local-only';

/** Persisted, owner-scoped facts read from the evidence ledger. */
export interface HistoryStateMeta {
  /**
   * Set once the account's evidence changes feed has been fully applied to this
   * device. Uploads/pending local work affect freshness only, not completeness.
   */
  initialSyncCompletedAt: string | null;
  /** Last successful full sync round, for freshness display only. */
  lastSyncedAt: string | null;
  /** A download cursor exists: a changes feed has been partially applied. */
  hasCursor: boolean;
  /** Ledger size when the completion marker was last written (watermark). */
  completedRecordCount: number | null;
  /** Current number of evidence records for this owner. */
  recordCount: number;
  /** A full re-download was already attempted for the current watermark. */
  repairAttempted: boolean;
  /** A persisted completion marker exists but is unreadable/corrupt. */
  completedMarkerInvalid: boolean;
  /** This owner's pre-marker local ledger was adopted as usable history. */
  adoptedLegacy: boolean;
  /** True only for the first history-state read of this owner (migration). */
  firstRead: boolean;
}

/** Synchronization facts. None of these may change content completeness. */
export interface HistorySyncState {
  owner: string;
  /** False until the sync runtime has restored its owner for this document. */
  initialized: boolean;
  online: boolean;
  syncing: boolean;
  synced: boolean;
  pending: number;
  error: string | null;
  unavailable: boolean;
}

export type SyncFreshness =
  'unknown' | 'syncing' | 'pending' | 'current' | 'offline' | 'error' | 'unavailable';

const accountOwner = (ownerKey: string) => ownerKey.startsWith('account:');
const serverOnly = (record: EvidenceRecord) =>
  record.kind === 'milestone' || record.kind === 'milestone-correction';

/**
 * Content completeness of the local evidence ledger.
 *
 * - complete: the account's evidence changes feed has been fully applied.
 * - local: usable local evidence exists but no completed sync marker (for
 *   example evidence recorded on this device before the first sync, or a
 *   legacy ledger adopted on upgrade). The ledger is the best available truth;
 *   freshness is reported separately and provisional awards stay provisional.
 * - partial: a download cursor exists without a completion marker, so more
 *   account evidence is known to be missing (interrupted/ongoing first sync).
 * - unknown: no local evidence and no completion marker; the device cannot yet
 *   know whether the account has history. This is *not* incompleteness.
 */
export function deriveHistoryCompleteness(input: {
  ownerKey: string;
  records: readonly EvidenceRecord[];
  meta: Pick<
    HistoryStateMeta,
    | 'initialSyncCompletedAt'
    | 'hasCursor'
    | 'adoptedLegacy'
    | 'firstRead'
    | 'completedRecordCount'
    | 'completedMarkerInvalid'
  >;
}): HistoryCompleteness {
  if (!accountOwner(input.ownerKey)) return 'local';
  if (input.meta.completedMarkerInvalid)
    // A corrupt marker cannot establish completeness. A known cursor also tells
    // us evidence is missing, so keep the genuine-incomplete state in that case.
    return input.meta.hasCursor ? 'partial' : 'unknown';
  if (input.meta.initialSyncCompletedAt) {
    const expected = input.meta.completedRecordCount;
    // Records are append-only, so a ledger smaller than its completion
    // watermark means local evidence was deleted or replaced after syncing.
    if (expected !== null && input.records.length < expected) return 'partial';
    return 'complete';
  }
  if (input.meta.adoptedLegacy) return 'local';
  // A pre-marker ledger with any local history is adopted as usable on its
  // first read; a later sync establishes the completion marker. Per-owner
  // first-read tracking means an interrupted initial download after this
  // version never gets adopted and stays genuinely incomplete.
  if (input.meta.firstRead && (input.meta.hasCursor || input.records.length > 0)) return 'local';
  if (input.meta.hasCursor) return 'partial';
  if (input.records.some((record) => !serverOnly(record))) return 'local';
  return 'unknown';
}

/** Policy coverage is only `partial` for evidence known to be incomplete. */
export function coverageForCompleteness(
  ownerKey: string,
  completeness: HistoryCompleteness
): 'complete' | 'local-only' | 'partial' {
  if (!accountOwner(ownerKey)) return 'local-only';
  return completeness === 'partial' ? 'partial' : 'complete';
}

/**
 * Resolve the render-visible history status. A completed/local ledger is ready
 * regardless of sync activity, pending writes, offline operation or transient
 * failures. Unknown state becomes `initializing` or `unavailable`, never
 * `incomplete`. `partial` is the only genuinely incomplete content state.
 */
export function resolveHistoryStatus(input: {
  ownerKey: string;
  completeness: HistoryCompleteness;
  sync: HistorySyncState;
}): HistoryStatus {
  if (!accountOwner(input.ownerKey)) return 'local-only';
  switch (input.completeness) {
    case 'complete':
    case 'local':
      return 'ready';
    case 'partial':
      // Before the sync runtime restores its owner, a partial ledger must not
      // flash a recovery state; it resolves once the first round is known.
      if (!input.sync.initialized) return 'initializing';
      return input.sync.syncing && input.sync.owner === input.ownerKey
        ? 'initializing'
        : 'incomplete';
    case 'unknown': {
      if (!input.sync.initialized) return 'initializing';
      const owned = input.sync.owner === input.ownerKey;
      if (owned && input.sync.syncing) return 'initializing';
      if (owned && (input.sync.unavailable || input.sync.error || !input.sync.online))
        return 'unavailable';
      return 'initializing';
    }
  }
}

/** Default status for pure projections that have no runtime sync state. */
export function defaultHistoryStatus(
  ownerKey: string,
  completeness: HistoryCompleteness
): HistoryStatus {
  if (!accountOwner(ownerKey)) return 'local-only';
  if (completeness === 'complete' || completeness === 'local') return 'ready';
  return completeness === 'partial' ? 'incomplete' : 'initializing';
}

/** True when learning-evidence recommendations may be rendered as current. */
export function isHistoryReady(status: HistoryStatus): boolean {
  return status === 'ready' || status === 'local-only';
}

/** Freshness classification; used only for status display and diagnostics. */
export function syncFreshness(sync: HistorySyncState): SyncFreshness {
  if (!sync.online) return 'offline';
  if (sync.unavailable) return 'unavailable';
  if (sync.error) return 'error';
  if (sync.syncing) return 'syncing';
  if (sync.pending > 0) return 'pending';
  if (sync.synced) return 'current';
  return 'unknown';
}
