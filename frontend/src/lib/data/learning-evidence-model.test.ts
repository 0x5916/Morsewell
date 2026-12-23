import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  computeCompletionWatermark,
  evaluateHistoryState,
  evidenceKey,
  findBlockedDependentRejections,
  isEvidenceRecord,
  isValidEvidenceChange,
  needsFullResyncFromMeta,
  selectOrphanCandidates,
  summarizeSyncStatus,
  type EvidenceRecord,
  type EvidenceRow,
  type PendingEvidenceRow
} from './learning-evidence-model';
import {
  checkPlanFromWire,
  createLearningProfile,
  profileFromWire
} from './learning-snapshot-codec';
import { projectLearningSnapshot } from './learning-snapshot-projection';

const makeRecord = (
  id: string,
  kind: EvidenceRecord['kind'],
  payload: Record<string, unknown> = {}
): EvidenceRecord => ({
  id,
  kind,
  policy_version: 'learning-policy-1.0',
  recorded_at: '2026-10-01T00:00:00.000Z',
  ...payload
});

describe('pure learning evidence model and snapshot projection (no IndexedDB)', () => {
  it('keeps pure modules free of IndexedDB and browser storage imports', () => {
    const pureModules = [
      './learning-evidence-model.ts',
      './learning-snapshot-codec.ts',
      './learning-snapshot-projection.ts'
    ];
    const forbidden = [
      'training-db',
      'owned-training',
      'attempt-repository',
      'learning-evidence-sync-store',
      'openLearningEvidenceDb',
      'openTrainingDb',
      'cwSync',
      'IDBDatabase',
      'IDBFactory',
      'IDBObjectStore',
      'sessionStorage',
      'localStorage'
    ];
    for (const rel of pureModules) {
      const source = readFileSync(new URL(rel, import.meta.url), 'utf8');
      for (const token of forbidden) {
        expect(source, `${rel} must not reference ${token}`).not.toContain(token);
      }
      expect(source, `${rel} must not import ./learning-evidence storage`).not.toMatch(
        /from\s+['"]\.\/learning-evidence['"]/
      );
    }
  });

  it('validates records, changes, and canonicalizes retry keys across equivalent sets and timestamps', () => {
    const first = makeRecord('plan-1', 'plan', {
      recorded_at: '2026-10-01T02:00:00+02:00',
      targets: ['M', 'K'],
      introduced_characters: ['M', 'K']
    });
    const second = makeRecord('plan-1', 'plan', {
      recorded_at: '2026-10-01T00:00:00.000Z',
      introduced_characters: ['K', 'M'],
      targets: ['K', 'M']
    });
    expect(isEvidenceRecord(first)).toBe(true);
    expect(isEvidenceRecord({ ...first, owner_key: 'unclaimed' })).toBe(false);
    expect(evidenceKey(first)).toBe(evidenceKey(second));
    expect(isValidEvidenceChange({ revision: '42', kind: 'plan', record: first })).toBe(true);
    expect(isValidEvidenceChange({ revision: 'bad', kind: 'plan', record: first })).toBe(false);
  });

  it('propagates permanent rejection dependencies transitively without mutating inputs', () => {
    const plan = makeRecord('plan-1', 'plan', { session_id: 's1' });
    const guard = makeRecord('open-1', 'exposure-open', {
      session_id: 's1',
      presentation_id: 'p1'
    });
    const close = makeRecord('close-1', 'exposure-close', { open_id: 'open-1' });
    const obs = makeRecord('obs-1', 'observation', {
      session_id: 's1',
      presentation_id: 'p1'
    });
    const terminal = makeRecord('term-1', 'terminal', {
      session_id: 's1',
      observation_ids: ['obs-1']
    });
    const rows: EvidenceRow[] = [plan, guard, close, obs, terminal].map((record, index) => ({
      owner: 'account:a',
      id: record.id,
      record,
      order: index + 1
    }));
    const outbox: PendingEvidenceRow[] = rows.map((row) =>
      row.id === 'plan-1' ? { ...row, error: 'REJECTED', permanent: true } : { ...row }
    );

    const blocked = findBlockedDependentRejections(rows, outbox);
    expect(blocked.map((row) => row.id)).toEqual(['open-1', 'close-1', 'obs-1', 'term-1']);
    expect(
      blocked.every((row) => row.permanent && row.error === 'EVIDENCE_DEPENDENCY_REJECTED')
    ).toBe(true);
    expect(outbox[1].permanent).toBeUndefined();
    expect(summarizeSyncStatus([outbox[0], ...blocked], '2026-10-01T00:00:00.000Z')).toEqual({
      pending: 0,
      rejected: 1,
      blocked: 4,
      error: null,
      lastSyncedAt: '2026-10-01T00:00:00.000Z'
    });
  });

  it('evaluates orphan candidates, watermarks, and history-state metadata purely', () => {
    const rows: EvidenceRow[] = [
      {
        owner: 'unclaimed',
        id: 'open-stale',
        record: makeRecord('open-stale', 'exposure-open'),
        order: 1,
        processId: 'proc-old'
      },
      {
        owner: 'unclaimed',
        id: 'open-current',
        record: makeRecord('open-current', 'exposure-open'),
        order: 2,
        processId: 'proc-now'
      }
    ];
    expect(selectOrphanCandidates(rows, 'proc-now').map((c) => c.record.id)).toEqual([
      'open-stale'
    ]);
    expect(computeCompletionWatermark(3, 5, null, false)).toEqual({
      watermark: 5,
      previousWatermark: 5
    });
    expect(computeCompletionWatermark(3, 5, null, true)).toEqual({
      watermark: 3,
      previousWatermark: 5
    });
    expect(
      needsFullResyncFromMeta(
        { owner: 'account:a', key: 'sync:completed', value: '2026-10-01T00:00:00Z' },
        { owner: 'account:a', key: 'sync:records', value: 5 },
        3
      )
    ).toBe(true);
    expect(
      evaluateHistoryState({
        seen: undefined,
        completed: { owner: 'account:a', key: 'sync:completed', value: 'not-a-date' },
        last: undefined,
        adopted: undefined,
        cursor: { owner: 'account:a', key: 'cursor', value: 'c1' },
        records: { owner: 'account:a', key: 'sync:records', value: 4 },
        repair: undefined,
        currentRecordCount: 4,
        adoptedLegacyNow: false
      })
    ).toMatchObject({
      initialSyncCompletedAt: null,
      completedMarkerInvalid: true,
      hasCursor: true,
      completedRecordCount: 4,
      firstRead: true
    });
  });

  it('decodes wire plans and projects snapshots without IndexedDB or cwSync', () => {
    const profile = createLearningProfile(20);
    const wireProfile = {
      id: profile.id,
      task: 'single-character',
      char_wpm: 20,
      audio_condition: 'clean',
      response_support: 'open'
    };
    expect(profileFromWire(wireProfile)).toEqual(profile);
    const plan = makeRecord('plan-1', 'plan', {
      session_id: 'check-1',
      purpose: 'mixed-check',
      profile: wireProfile,
      started_at: '2026-10-01T00:00:00.000Z',
      targets: ['K', 'M'],
      introduced_characters: ['K', 'M'],
      prompts: [{ id: 'p1', character: 'K', role: 'target' }],
      fresh_order: true,
      feedback: 'after-check'
    });
    expect(checkPlanFromWire(plan, 'unclaimed')?.id).toBe('check-1');
    const snapshot = projectLearningSnapshot([plan], {
      ownerKey: 'unclaimed',
      nowIso: '2026-10-01T00:05:00.000Z',
      knownCharacters: ['K', 'M']
    });
    expect(snapshot.profile).toEqual(profile);
    expect(snapshot.hasMixedCheckHistory).toBe(true);
    expect(snapshot.checks).toHaveLength(1);
  });
});
