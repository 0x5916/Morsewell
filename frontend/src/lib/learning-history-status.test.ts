import { describe, expect, it } from 'vitest';
import {
  coverageForCompleteness,
  defaultHistoryStatus,
  deriveHistoryCompleteness,
  isHistoryReady,
  resolveHistoryStatus,
  syncFreshness,
  type HistoryStateMeta,
  type HistorySyncState
} from './learning-history-status';
import type { EvidenceRecord } from './data/learning-evidence';

const ownerKey = 'account:learner';
const guest = 'unclaimed';
const localRecord: EvidenceRecord = {
  id: 'plan-1',
  kind: 'plan',
  policy_version: 'learning-policy-1.0',
  recorded_at: '2026-10-01T00:00:00.000Z'
};
const serverRecord: EvidenceRecord = {
  id: 'claim-1',
  kind: 'milestone',
  policy_version: 'learning-policy-1.0',
  recorded_at: '2026-10-01T00:00:00.000Z',
  character: 'K',
  milestone_kind: 'proficiency',
  awarded_at: '2026-10-01T00:00:00.000Z',
  check_ids: ['a', 'b']
};
const meta = (patch: Partial<HistoryStateMeta> = {}): HistoryStateMeta => ({
  initialSyncCompletedAt: null,
  lastSyncedAt: null,
  hasCursor: false,
  adoptedLegacy: false,
  completedRecordCount: null,
  recordCount: 0,
  repairAttempted: false,
  completedMarkerInvalid: false,
  firstRead: false,
  ...patch
});
const sync = (patch: Partial<HistorySyncState> = {}): HistorySyncState => ({
  owner: ownerKey,
  initialized: true,
  online: true,
  syncing: false,
  synced: true,
  pending: 0,
  error: null,
  unavailable: false,
  ...patch
});

describe('deriveHistoryCompleteness', () => {
  it('treats a completed sync marker as complete regardless of local records', () => {
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [],
        meta: meta({ initialSyncCompletedAt: '2026-10-02T00:00:00.000Z' })
      })
    ).toBe('complete');
  });

  it('treats device-authored evidence before the first sync as usable local truth', () => {
    expect(deriveHistoryCompleteness({ ownerKey, records: [localRecord], meta: meta() })).toBe(
      'local'
    );
  });

  it('treats a download cursor without a completion marker as genuinely incomplete', () => {
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [serverRecord],
        meta: meta({ hasCursor: true })
      })
    ).toBe('partial');
  });

  it('reports unknown, not incomplete, when nothing is known yet', () => {
    expect(deriveHistoryCompleteness({ ownerKey, records: [], meta: meta() })).toBe('unknown');
  });

  it('adopts a pre-marker ledger on its first read instead of flagging it incomplete', () => {
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [localRecord],
        meta: meta({ firstRead: true })
      })
    ).toBe('local');
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [localRecord],
        meta: meta({ adoptedLegacy: true, hasCursor: true })
      })
    ).toBe('local');
    // A later read of an interrupted download is genuinely incomplete.
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [localRecord],
        meta: meta({ hasCursor: true })
      })
    ).toBe('partial');
  });

  it('invalidates a completion marker whose ledger lost records after syncing', () => {
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [serverRecord],
        meta: meta({ initialSyncCompletedAt: '2026-10-02T00:00:00.000Z', completedRecordCount: 3 })
      })
    ).toBe('partial');
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [serverRecord, localRecord, { ...localRecord, id: 'plan-2' }],
        meta: meta({ initialSyncCompletedAt: '2026-10-02T00:00:00.000Z', completedRecordCount: 3 })
      })
    ).toBe('complete');
  });

  it('never trusts a corrupt completion marker', () => {
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [localRecord],
        meta: meta({ completedMarkerInvalid: true })
      })
    ).toBe('unknown');
    expect(
      deriveHistoryCompleteness({
        ownerKey,
        records: [serverRecord],
        meta: meta({ completedMarkerInvalid: true, hasCursor: true })
      })
    ).toBe('partial');
  });

  it('never derives account completeness from sync activity alone', () => {
    expect(deriveHistoryCompleteness({ ownerKey, records: [], meta: meta() })).toBe('unknown');
    expect(deriveHistoryCompleteness({ ownerKey: guest, records: [], meta: meta() })).toBe('local');
  });
});

describe('coverageForCompleteness', () => {
  it('only marks known-missing evidence as partial', () => {
    expect(coverageForCompleteness(ownerKey, 'complete')).toBe('complete');
    expect(coverageForCompleteness(ownerKey, 'local')).toBe('complete');
    expect(coverageForCompleteness(ownerKey, 'partial')).toBe('partial');
    expect(coverageForCompleteness(ownerKey, 'unknown')).toBe('complete');
    expect(coverageForCompleteness(guest, 'partial')).toBe('local-only');
  });
});

describe('resolveHistoryStatus', () => {
  it('keeps a completed projection ready through every synchronization activity', () => {
    for (const state of [
      sync(),
      sync({ syncing: true }),
      sync({ syncing: true, synced: false }),
      sync({ pending: 3, synced: false }),
      sync({ online: false, synced: false }),
      sync({ error: 'LEARNING_SYNC_FAILED', synced: false }),
      sync({ unavailable: true, synced: false }),
      sync({ owner: 'unclaimed', synced: false })
    ])
      expect(resolveHistoryStatus({ ownerKey, completeness: 'complete', sync: state })).toBe(
        'ready'
      );
  });

  it('keeps locally usable evidence ready through failures and pending writes', () => {
    for (const state of [
      sync({ syncing: true }),
      sync({ error: 'LEARNING_SYNC_FAILED', synced: false }),
      sync({ online: false }),
      sync({ pending: 2, synced: false })
    ])
      expect(resolveHistoryStatus({ ownerKey, completeness: 'local', sync: state })).toBe('ready');
  });

  it('shows initialization while an unknown ledger is being loaded, not incompleteness', () => {
    expect(
      resolveHistoryStatus({ ownerKey, completeness: 'unknown', sync: sync({ syncing: true }) })
    ).toBe('initializing');
    expect(resolveHistoryStatus({ ownerKey, completeness: 'unknown', sync: sync() })).toBe(
      'initializing'
    );
    expect(
      resolveHistoryStatus({ ownerKey, completeness: 'unknown', sync: sync({ synced: false }) })
    ).toBe('initializing');
  });

  it('shows recovery only when unknown history cannot be loaded', () => {
    expect(
      resolveHistoryStatus({
        ownerKey,
        completeness: 'unknown',
        sync: sync({ error: 'LEARNING_SYNC_FAILED', synced: false })
      })
    ).toBe('unavailable');
    expect(
      resolveHistoryStatus({ ownerKey, completeness: 'unknown', sync: sync({ online: false }) })
    ).toBe('unavailable');
    expect(
      resolveHistoryStatus({
        ownerKey,
        completeness: 'unknown',
        sync: sync({ unavailable: true, synced: false })
      })
    ).toBe('unavailable');
  });

  it('does not flash recovery for a partial ledger before the sync runtime restores its owner', () => {
    expect(
      resolveHistoryStatus({
        ownerKey,
        completeness: 'partial',
        sync: sync({ initialized: false, owner: 'unclaimed', synced: false })
      })
    ).toBe('initializing');
    expect(
      resolveHistoryStatus({
        ownerKey,
        completeness: 'unknown',
        sync: sync({ initialized: false, owner: 'unclaimed', online: false, synced: false })
      })
    ).toBe('initializing');
  });

  it('marks genuinely incomplete history as incomplete once loading stops', () => {
    expect(
      resolveHistoryStatus({ ownerKey, completeness: 'partial', sync: sync({ synced: false }) })
    ).toBe('incomplete');
    expect(
      resolveHistoryStatus({
        ownerKey,
        completeness: 'partial',
        sync: sync({ syncing: true, synced: false })
      })
    ).toBe('initializing');
  });

  it('ignores sync state from another owner', () => {
    expect(
      resolveHistoryStatus({
        ownerKey,
        completeness: 'unknown',
        sync: sync({ owner: 'account:other', error: 'X', synced: false })
      })
    ).toBe('initializing');
    expect(resolveHistoryStatus({ ownerKey: guest, completeness: 'unknown', sync: sync() })).toBe(
      'local-only'
    );
  });

  it('never reports incomplete for unknown state', () => {
    for (const state of [
      sync(),
      sync({ syncing: true }),
      sync({ online: false }),
      sync({ error: 'X', synced: false }),
      sync({ unavailable: true })
    ]) {
      const status = resolveHistoryStatus({ ownerKey, completeness: 'unknown', sync: state });
      expect(status).not.toBe('incomplete');
    }
  });
});

describe('defaultHistoryStatus and helpers', () => {
  it('maps completeness to a safe default without runtime sync state', () => {
    expect(defaultHistoryStatus(ownerKey, 'complete')).toBe('ready');
    expect(defaultHistoryStatus(ownerKey, 'local')).toBe('ready');
    expect(defaultHistoryStatus(ownerKey, 'partial')).toBe('incomplete');
    expect(defaultHistoryStatus(ownerKey, 'unknown')).toBe('initializing');
    expect(defaultHistoryStatus(guest, 'unknown')).toBe('local-only');
  });

  it('classifies readiness and freshness', () => {
    expect(isHistoryReady('ready')).toBe(true);
    expect(isHistoryReady('local-only')).toBe(true);
    expect(isHistoryReady('initializing')).toBe(false);
    expect(isHistoryReady('incomplete')).toBe(false);
    expect(isHistoryReady('unavailable')).toBe(false);
    expect(syncFreshness(sync())).toBe('current');
    expect(syncFreshness(sync({ syncing: true }))).toBe('syncing');
    expect(syncFreshness(sync({ pending: 1, synced: false }))).toBe('pending');
    expect(syncFreshness(sync({ online: false }))).toBe('offline');
    expect(syncFreshness(sync({ error: 'X' }))).toBe('error');
    expect(syncFreshness(sync({ unavailable: true }))).toBe('unavailable');
    expect(syncFreshness(sync({ synced: false }))).toBe('unknown');
  });
});
