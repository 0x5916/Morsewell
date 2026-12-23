/** Pure domain types, wire codecs, and ledger rules for prospective learning evidence. */
import type { HistoryStateMeta } from '../learning-history-status';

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

export interface EvidenceRow {
  owner: string;
  id: string;
  record: EvidenceRecord;
  order: number;
  processId?: string;
}

export interface PendingEvidenceRow extends EvidenceRow {
  error?: string;
  permanent?: boolean;
  /** Terminal record whose permanent rejection made this dependent impossible to submit. */
  blockedBy?: string;
}

export interface EvidenceMetaRow {
  owner: string;
  key: string;
  value: unknown;
}

export interface EvidenceInputFingerprint {
  revision: number;
  recordCount: number;
  completedRecordCount: number | null;
  initialSyncCompletedAt: string | null;
}

export interface EvidenceSyncStatus {
  pending: number;
  rejected: number;
  blocked: number;
  error: string | null;
  lastSyncedAt: string | null;
}

export const EVIDENCE_KINDS: readonly EvidenceKind[] = [
  'plan',
  'observation',
  'exposure-open',
  'exposure-close',
  'terminal',
  'milestone',
  'milestone-correction'
];

export const isServerOnlyEvidenceKind = (kind: EvidenceKind): boolean =>
  kind === 'milestone' || kind === 'milestone-correction';

/** Persisted timestamps are validated before they can establish completeness. */
export const parsePersistedTimestamp = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

export function isEvidenceRecord(value: unknown): value is EvidenceRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.trim().length > 0 &&
    r.id.length <= 128 &&
    typeof r.kind === 'string' &&
    EVIDENCE_KINDS.includes(r.kind as EvidenceKind) &&
    r.policy_version === 'learning-policy-1.0' &&
    typeof r.recorded_at === 'string' &&
    Number.isFinite(Date.parse(r.recorded_at)) &&
    !('owner_key' in r) &&
    !('user_id' in r)
  );
}

/** Canonical wire normalization: sets and equivalent UTC timestamps keep retry identity. */
export function normalizeEvidenceValue(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) {
    const array = value.map((entry) => normalizeEvidenceValue(entry));
    return ['targets', 'characters', 'introduced_characters', 'observation_ids'].includes(key)
      ? array.sort()
      : array;
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, normalizeEvidenceValue(v, k)])
    );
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

/** Stable semantic representation, independent of object property insertion order. */
function stablePayloadKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stablePayloadKey).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stablePayloadKey(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export const evidenceKey = (record: EvidenceRecord): string =>
  stablePayloadKey(normalizeEvidenceValue(record));

export function isValidEvidenceChange(change: EvidenceChange): boolean {
  return (
    isEvidenceRecord(change.record) &&
    change.kind === change.record.kind &&
    /^\d+$/.test(change.revision)
  );
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Direct upload dependencies defined by the additive evidence contract. */
export function dependencyIds(
  record: EvidenceRecord,
  recordsById: ReadonlyMap<string, EvidenceRow>,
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
 * Computes pending dependents of permanently rejected records that become terminal.
 * Returned rows retain their original evidence for diagnosis, but are no longer
 * retryable and no longer count as pending upload work.
 */
export function findBlockedDependentRejections(
  records: readonly EvidenceRow[],
  outbox: readonly PendingEvidenceRow[]
): PendingEvidenceRow[] {
  const permanent = new Set(outbox.filter((row) => row.permanent).map((row) => row.id));
  if (!permanent.size) return [];
  const recordsById = new Map(records.map((row) => [row.id, row]));
  const plansBySession = new Map<string, string[]>();
  for (const row of records)
    if (row.record.kind === 'plan' && typeof row.record.session_id === 'string') {
      const plans = plansBySession.get(row.record.session_id);
      if (plans) plans.push(row.id);
      else plansBySession.set(row.record.session_id, [row.id]);
    }
  const working = outbox.map((row) => ({ ...row }));
  const newlyBlocked: PendingEvidenceRow[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of working) {
      if (row.permanent) continue;
      const blockedBy = dependencyIds(row.record, recordsById, plansBySession).find((id) =>
        permanent.has(id)
      );
      if (!blockedBy) continue;
      const blocked: PendingEvidenceRow = {
        ...row,
        error: 'EVIDENCE_DEPENDENCY_REJECTED',
        permanent: true,
        blockedBy
      };
      Object.assign(row, blocked);
      newlyBlocked.push(blocked);
      permanent.add(row.id);
      changed = true;
    }
  }
  return newlyBlocked;
}

export function selectOrphanCandidates(
  all: readonly EvidenceRow[],
  currentProcessId: string
): { record: EvidenceRecord; processId: string }[] {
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
        r.processId !== currentProcessId &&
        ((r.record.kind === 'exposure-open' && !closed.has(r.id)) ||
          (r.record.kind === 'plan' && !finalized.has(r.record.session_id)))
    )
    .map((r) => ({ record: r.record, processId: r.processId! }));
}

export function safeIntegerValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

export function safeNonNegativeIntegerValue(value: unknown): number | null {
  const parsed = safeIntegerValue(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

export function computeCompletionWatermark(
  count: number,
  previousValue: unknown,
  repairValue: unknown,
  serverAuthoritativeReset: boolean
): { watermark: number; previousWatermark: number | null } {
  const previousWatermark = safeIntegerValue(previousValue);
  const repairWatermark = safeIntegerValue(repairValue);
  // A repair re-download must not lower the watermark: if the remote no
  // longer holds records the marker certified, the ledger stays genuinely
  // incomplete instead of silently accepting the loss. Only a
  // server-mandated reset makes the remote feed authoritative.
  const watermark = serverAuthoritativeReset
    ? count
    : Math.max(previousWatermark ?? repairWatermark ?? 0, count);
  return { watermark, previousWatermark };
}

export function evaluateHistoryState(input: {
  seen: EvidenceMetaRow | undefined;
  completed: EvidenceMetaRow | undefined;
  last: EvidenceMetaRow | undefined;
  adopted: EvidenceMetaRow | undefined;
  cursor: EvidenceMetaRow | undefined;
  records: EvidenceMetaRow | undefined;
  repair: EvidenceMetaRow | undefined;
  currentRecordCount: number;
  adoptedLegacyNow: boolean;
}): HistoryStateMeta {
  // Marker values are validated, not trusted: a corrupt or partial write
  // must never be read as confirmed completeness.
  const at = parsePersistedTimestamp(input.completed?.value);
  return {
    initialSyncCompletedAt: at,
    lastSyncedAt: parsePersistedTimestamp(input.last?.value),
    hasCursor: typeof input.cursor?.value === 'string' && input.cursor.value.length > 0,
    adoptedLegacy: input.adoptedLegacyNow || parsePersistedTimestamp(input.adopted?.value) !== null,
    completedRecordCount: safeNonNegativeIntegerValue(input.records?.value),
    recordCount: input.currentRecordCount,
    // Presence of the repair marker means a full re-download was already
    // attempted for the certified watermark; it is cleared on recovery,
    // server reset or a new completion.
    // Any persisted repair marker bounds automatic retries, including a
    // corrupt value; a manual refresh can still force one more attempt.
    repairAttempted: input.repair !== undefined,
    completedMarkerInvalid: input.completed !== undefined && at === null,
    firstRead: !input.seen
  };
}

export function needsFullResyncFromMeta(
  completed: EvidenceMetaRow | undefined,
  watermark: EvidenceMetaRow | undefined,
  count: number
): boolean {
  const expected = safeNonNegativeIntegerValue(watermark?.value);
  // Record loss is detected from the watermark independently of marker
  // validity: a corrupt marker combined with loss must still recover.
  if (expected !== null && count < expected) return true;
  // A corrupt marker can only be repaired by an authoritative re-download.
  return completed !== undefined && parsePersistedTimestamp(completed.value) === null;
}

export function summarizeSyncStatus(
  outbox: readonly PendingEvidenceRow[],
  lastSyncedAt: unknown
): EvidenceSyncStatus {
  const retryable = outbox.filter((r) => !r.permanent);
  const rejected = outbox.filter((r) => r.permanent && !r.blockedBy);
  const blocked = outbox.filter((r) => r.permanent && r.blockedBy);
  return {
    pending: retryable.length,
    rejected: rejected.length,
    blocked: blocked.length,
    error: retryable.find((r) => r.error)?.error ?? null,
    lastSyncedAt: typeof lastSyncedAt === 'string' ? lastSyncedAt : null
  };
}
