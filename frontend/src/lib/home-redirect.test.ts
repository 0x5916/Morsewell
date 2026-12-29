import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createAttemptRepository } from './data/attempt-repository';
import { clearGuestProgress } from './data/clear-guest';
import {
  LEARNING_EVIDENCE_DB_NAME,
  createLearningEvidenceRepository,
  openLearningEvidenceDb
} from './data/learning-evidence';
import { LEARNING_PILOT_DB_NAME } from './data/learning-pilot';
import { projectLearningSnapshot } from './data/learning-snapshot-projection';
import { saveCheckpoint, type CopyCheckpoint } from './data/session-checkpoints';
import { createSessionRepository } from './data/session-repository';
import {
  closeTrainingDb,
  deleteTrainingDb,
  openTrainingDb,
  reqToPromise,
  withTransaction
} from './data/training-db';
import { OWNED_STORES, TRAINING_STORES } from './data/training-schema';
import {
  readHomeHistoryHint,
  readTrainingStarted,
  writeTrainingStarted
} from './home-history-hint';
import {
  hasLocalTrainingProgress,
  hasSnapshotTrainingProgress,
  hasTrainingSessionProgress,
  isTrainingEvidenceRecord,
  shouldRedirectHomeToLearn
} from './home-redirect';
import { CW_STORAGE_KEYS } from './storageKeys';
import type { AttemptEvent, TrainingSessionRecord } from './training/v2/types';

let storage: Map<string, string>;

function deleteEvidenceDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(LEARNING_EVIDENCE_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

function deletePilotDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(LEARNING_PILOT_DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

function makeAttempt(overrides: Partial<AttemptEvent> = {}): AttemptEvent {
  return {
    schemaVersion: 1,
    id: 'att_1',
    sessionId: 'sess_1',
    promptId: 'prm_1',
    promptKind: 'recall',
    targetCharacter: 'K',
    enteredText: 'K',
    isCorrect: true,
    classification: 'automatic',
    latencyMs: 900,
    replayCount: 0,
    inputMode: 'keyboard',
    charWpm: 20,
    effWpm: 12,
    freqHz: 600,
    createdAt: '2026-12-28T10:00:00.000Z',
    ...overrides
  };
}

function makeSession(overrides: Partial<TrainingSessionRecord> = {}): TrainingSessionRecord {
  return {
    schemaVersion: 1,
    id: 'sess_1',
    mode: 'guided',
    step: 1,
    charWpm: 20,
    effWpm: 12,
    freqHz: 600,
    startedAt: '2026-12-28T10:00:00.000Z',
    status: 'completed',
    promptCount: 15,
    completedPromptCount: 15,
    ...overrides
  };
}

beforeEach(async () => {
  storage = new Map();
  const localStorageStub = {
    get length() {
      return storage.size;
    },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  };
  vi.stubGlobal('localStorage', localStorageStub);
  vi.stubGlobal('window', { indexedDB, localStorage: localStorageStub });
  await deleteTrainingDb(indexedDB);
  await deleteEvidenceDb();
  await deletePilotDb();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shouldRedirectHomeToLearn', () => {
  it('keeps first-time guests on the Welcome page', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: false,
        hasLocalDbActivity: false,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(false);
  });

  it('redirects signed-in learners to Learn', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: true,
        hasSnapshotActivity: false,
        hasLocalDbActivity: false,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(true);
  });

  it('redirects guests with local snapshot, IndexedDB, or legacy progress to Learn', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: true,
        hasLocalDbActivity: false,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(true);
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: false,
        hasLocalDbActivity: true,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(true);
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: false,
        hasLocalDbActivity: false,
        hasLegacyActivity: true,
        preserveLandingNotice: false
      })
    ).toBe(true);
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: false,
        hasLocalDbActivity: false,
        hasLegacyActivity: false,
        hasEnteredTraining: true,
        preserveLandingNotice: false
      })
    ).toBe(true);
  });

  it('preserves the landing route when displaying a sign-out or account-deletion notice', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: true,
        hasLocalDbActivity: true,
        hasLegacyActivity: true,
        hasEnteredTraining: true,
        preserveLandingNotice: true
      })
    ).toBe(false);
  });
});

describe('hasSnapshotTrainingProgress', () => {
  it('returns false for null or empty fresh-guest snapshots', () => {
    expect(hasSnapshotTrainingProgress(null)).toBe(false);
    expect(hasSnapshotTrainingProgress(undefined)).toBe(false);
    const empty = projectLearningSnapshot([], {
      ownerKey: 'unclaimed',
      knownCharacters: [],
      trainingAttemptCount: 0,
      nowIso: '2026-12-28T10:00:00.000Z'
    });
    expect(hasSnapshotTrainingProgress(empty)).toBe(false);
  });

  it('returns true for a single attempt, known character, unlocked frontier, or character stats', () => {
    const empty = projectLearningSnapshot([], {
      ownerKey: 'unclaimed',
      knownCharacters: [],
      trainingAttemptCount: 0,
      nowIso: '2026-12-28T10:00:00.000Z'
    });
    expect(hasSnapshotTrainingProgress({ ...empty, trainingAttemptCount: 1 })).toBe(true);
    expect(hasSnapshotTrainingProgress({ ...empty, knownCharacters: ['K'] })).toBe(true);
    expect(hasSnapshotTrainingProgress({ ...empty, frontierStep: 2 })).toBe(true);
    expect(
      hasSnapshotTrainingProgress({
        ...empty,
        characters: empty.characters.map((c, index) =>
          index === 0 ? { ...c, lastAssessedAt: '2026-12-28T10:00:00.000Z' } : c
        )
      })
    ).toBe(true);
  });
});

describe('hasTrainingSessionProgress', () => {
  it('ignores untouched abandoned guided sessions and recognizes any progressed or legacy record', () => {
    expect(
      hasTrainingSessionProgress(makeSession({ status: 'abandoned', completedPromptCount: 0 }))
    ).toBe(false);
    expect(
      hasTrainingSessionProgress(makeSession({ status: 'abandoned', completedPromptCount: 1 }))
    ).toBe(true);
    expect(hasTrainingSessionProgress(makeSession({ status: 'completed' }))).toBe(true);
    expect(
      hasTrainingSessionProgress(
        makeSession({
          mode: 'practice',
          status: 'completed',
          promptCount: 1,
          completedPromptCount: 1
        })
      )
    ).toBe(true);
    expect(
      hasTrainingSessionProgress({
        schemaVersion: 1,
        id: 'legacy_1',
        mode: 'legacy',
        sourceKind: 'legacy_v1',
        step: 1,
        status: 'abandoned',
        completedPromptCount: 0
      })
    ).toBe(true);
  });
});

describe('isTrainingEvidenceRecord', () => {
  it('excludes reference tone auditions and includes training session evidence', () => {
    expect(
      isTrainingEvidenceRecord({
        id: 'exp_ref',
        kind: 'exposure-open',
        policy_version: 'learning-policy-1.0',
        recorded_at: '2026-12-28T10:00:00.000Z',
        source: 'reference',
        characters: ['K']
      })
    ).toBe(false);
    expect(
      isTrainingEvidenceRecord({
        id: 'exp_guided',
        kind: 'exposure-open',
        policy_version: 'learning-policy-1.0',
        recorded_at: '2026-12-28T10:00:00.000Z',
        source: 'guided',
        characters: ['K']
      })
    ).toBe(true);
    expect(
      isTrainingEvidenceRecord({
        id: 'obs_1',
        kind: 'observation',
        policy_version: 'learning-policy-1.0',
        recorded_at: '2026-12-28T10:00:00.000Z'
      })
    ).toBe(true);
  });
});

describe('hasLocalTrainingProgress', () => {
  it('returns false for a fresh guest with zero answers, zero sessions, and empty storage', async () => {
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(false);
    expect(readHomeHistoryHint()).toBe(false);
  });

  it('returns true and persists the hint on a single partial Lesson 1 attempt without a completed session', async () => {
    const db = await openTrainingDb(indexedDB);
    try {
      const attemptRepo = createAttemptRepository(db, 'unclaimed');
      await attemptRepo.saveAttempt(
        makeAttempt({ id: 'att_partial_1', sessionId: 'sess_partial' })
      );
    } finally {
      closeTrainingDb(db);
    }
    expect(readHomeHistoryHint()).toBe(true);
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
    // Owner isolation: another owner remains unaffected.
    expect(await hasLocalTrainingProgress('account:other')).toBe(false);
  });

  it('returns true for a completed guided or practice session', async () => {
    const db = await openTrainingDb(indexedDB);
    try {
      const sessionRepo = createSessionRepository(db, 'unclaimed');
      await sessionRepo.saveSession(
        makeSession({
          id: 'practice_1',
          mode: 'practice',
          status: 'completed',
          promptCount: 1,
          completedPromptCount: 1
        })
      );
    } finally {
      closeTrainingDb(db);
    }
    expect(readHomeHistoryHint()).toBe(true);
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
  });

  it('returns true for a saved practice copy checkpoint', async () => {
    const checkpoint: CopyCheckpoint = {
      version: 1,
      kind: 'copy',
      id: 'copy',
      href: '/morse/practice',
      savedAt: '2026-12-28T10:00:00.000Z',
      draft: 'KM',
      attempt: {
        id: 'copy_1',
        exercise: { lesson: 1, text: 'KM MK' },
        settings: { charWpm: 20, effWpm: 12, freq: 600, volume: 1, startDelay: 0.5 },
        session: { status: 'awaiting-check', attempt: 1, recordedAttempt: null },
        duration: 2,
        startedAt: '2026-12-28T10:00:00.000Z',
        review: null
      }
    };
    await saveCheckpoint('unclaimed', checkpoint);
    expect(readHomeHistoryHint()).toBe(true);
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
  });

  it('returns true for unlocked lesson > 1 via migrated suggestedStep or legacy localStorage', async () => {
    const db = await openTrainingDb(indexedDB);
    try {
      await withTransaction(db, TRAINING_STORES.settings, 'readwrite', async (stores) => {
        await reqToPromise(
          stores[TRAINING_STORES.settings].put({ key: 'suggestedStep', value: 2 })
        );
      });
    } finally {
      closeTrainingDb(db);
    }
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
    // Account owners do not inherit unclaimed legacy suggestedStep.
    expect(await hasLocalTrainingProgress('account:fresh')).toBe(false);

    await deleteTrainingDb(indexedDB);
    storage.set(CW_STORAGE_KEYS.lesson, '3');
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
  });

  it('returns true for persisted per-character mastery stats', async () => {
    const db = await openTrainingDb(indexedDB);
    try {
      await withTransaction(db, OWNED_STORES.mastery, 'readwrite', async (stores) => {
        await reqToPromise(
          stores[OWNED_STORES.mastery].put({
            ownerKey: 'unclaimed',
            character: 'K',
            status: 'learning',
            totalAttempts: 1,
            correctAttempts: 1,
            rollingAccuracy: 1,
            medianLatencyMs: 900,
            replayRate: 0,
            sessionCount: 1,
            lastPractisedAt: '2026-12-28T10:00:00.000Z',
            dueForReviewAt: null,
            updatedAt: '2026-12-28T10:00:00.000Z'
          })
        );
      });
    } finally {
      closeTrainingDb(db);
    }
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
    expect(await hasLocalTrainingProgress('account:fresh')).toBe(false);
  });

  it('ignores reference tone auditions and recognizes guided exposure evidence', async () => {
    const db = await openLearningEvidenceDb(indexedDB);
    try {
      const repo = createLearningEvidenceRepository(db, 'unclaimed');
      await repo.append([
        {
          id: 'exp_ref_1',
          kind: 'exposure-open',
          policy_version: 'learning-policy-1.0',
          recorded_at: '2026-12-28T10:00:00.000Z',
          source: 'reference',
          characters: ['K']
        }
      ]);
      expect(await hasLocalTrainingProgress('unclaimed')).toBe(false);
      expect(readHomeHistoryHint()).toBe(false);

      await repo.append([
        {
          id: 'exp_guided_1',
          kind: 'exposure-open',
          policy_version: 'learning-policy-1.0',
          recorded_at: '2026-12-28T10:01:00.000Z',
          source: 'guided',
          characters: ['K']
        }
      ]);
    } finally {
      db.close();
    }
    expect(readHomeHistoryHint()).toBe(true);
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
  });

  it('returns true when a guest entered Lesson 1 and left at 0/12, and resets back to Welcome on clearGuestProgress', async () => {
    writeTrainingStarted(true);
    const db = await openTrainingDb(indexedDB);
    try {
      const sessionRepo = createSessionRepository(db, 'unclaimed');
      await sessionRepo.saveSession(
        makeSession({
          id: 'abandoned_zero',
          status: 'abandoned',
          completedPromptCount: 0
        })
      );
    } finally {
      closeTrainingDb(db);
    }
    expect(readTrainingStarted()).toBe(true);
    expect(readHomeHistoryHint()).toBe(true);
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(true);
    // Account owners remain isolated from the guest training-started flag.
    expect(await hasLocalTrainingProgress('account:other')).toBe(false);

    vi.stubGlobal('navigator', {});
    await clearGuestProgress(() => true);
    expect(readTrainingStarted()).toBe(false);
    expect(readHomeHistoryHint()).toBe(false);
    expect(await hasLocalTrainingProgress('unclaimed')).toBe(false);
  });
});
