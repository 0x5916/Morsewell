/** IndexedDB loader and runtime profile wiring for owner-scoped learning snapshots. */
import { createLearningEvidenceRepository, openLearningEvidenceDb } from './learning-evidence';
import type { EvidenceRecord } from './learning-evidence-model';
import { createAttemptRepository } from './attempt-repository';
import { openTrainingDb, withTransaction } from './training-db';
import { OWNED_STORES } from './training-schema';
import { readTrainingContentRevision } from './owned-training';
import { readClientCwSettings } from '../cwSync';
import { recordedCharacters } from '../training/targeted-review';
import {
  coverageForCompleteness,
  deriveHistoryCompleteness,
  type HistoryStateMeta
} from '../learning-history-status';
import type { GoalProfile } from '../training/learning-policy/types';
import {
  checkPlanFromWire,
  createLearningProfile,
  isAuthoritativeLearningSnapshot,
  learningRecommendationHref,
  observationFromWire,
  observationsForCheck,
  profileFromWire,
  returnScreeningTargets,
  type AuthoritativeLearningSnapshot,
  type LearningCharacter,
  type LearningSnapshot,
  type LearningSnapshotOptions
} from './learning-snapshot-codec';
import {
  inferHistoryCompleteness,
  inferHistoryStatus,
  projectLearningSnapshot as projectLearningSnapshotPure
} from './learning-snapshot-projection';

export type {
  AuthoritativeLearningSnapshot,
  LearningCharacter,
  LearningSnapshot,
  LearningSnapshotOptions
};

export {
  checkPlanFromWire,
  isAuthoritativeLearningSnapshot,
  learningRecommendationHref,
  observationFromWire,
  observationsForCheck,
  profileFromWire,
  returnScreeningTargets
};

export function activeLearningProfile(charWpm = readClientCwSettings().char_wpm): GoalProfile {
  return createLearningProfile(charWpm);
}

export function projectLearningSnapshot(
  sourceRecords: readonly EvidenceRecord[],
  options: LearningSnapshotOptions
): LearningSnapshot {
  return projectLearningSnapshotPure(sourceRecords, {
    ...options,
    profile: options.profile ?? activeLearningProfile()
  });
}

export async function loadLearningSnapshot(
  options: LearningSnapshotOptions
): Promise<LearningSnapshot> {
  let records = options.records;
  let excludedRecordIds = options.excludedRecordIds;
  let historyMeta: HistoryStateMeta | null = null;
  let evidenceRevision = options.evidenceRevision ?? 0;
  let trainingRevision = options.trainingRevision ?? 0;
  let trainingAttemptCount = options.trainingAttemptCount ?? 0;
  let evidenceRecordCount = options.evidenceRecordCount ?? 0;
  let evidenceCompletedRecordCount = options.evidenceCompletedRecordCount ?? null;
  let evidenceCompletedAt = options.evidenceCompletedAt ?? null;
  if (!records) {
    const db = await openLearningEvidenceDb();
    try {
      const repository = createLearningEvidenceRepository(db, options.ownerKey);
      // Read rejections after records so a rejection committed during the read
      // cannot be missed; the next snapshot catches any later rejection.
      records = await repository.all();
      excludedRecordIds = await repository.rejectedIds();
      // One-time adoption of a pre-marker ledger is decided atomically with the
      // first-read claim: local history that predates completion markers is
      // usable truth, not incompleteness. The next successful sync establishes
      // the completion marker.
      historyMeta = await repository.getHistoryState({ claimLegacyAdoption: true });
      evidenceRevision = await repository.getContentRevision();
      evidenceRecordCount = historyMeta.recordCount;
      evidenceCompletedRecordCount = historyMeta.completedRecordCount;
      evidenceCompletedAt = historyMeta.initialSyncCompletedAt;
    } finally {
      db.close();
    }
  }
  const historyCompleteness =
    options.historyCompleteness ??
    (historyMeta
      ? deriveHistoryCompleteness({
          ownerKey: options.ownerKey,
          records,
          meta: historyMeta
        })
      : inferHistoryCompleteness(options.ownerKey, options));
  let known = options.knownCharacters;
  if (!known) {
    let db: IDBDatabase | null = null;
    try {
      db = await openTrainingDb();
      const attemptRepository = createAttemptRepository(db, options.ownerKey);
      const attempts = await attemptRepository.getAttemptsByTimeRange(
        '0001-01-01T00:00:00.000Z',
        options.nowIso ?? new Date().toISOString()
      );
      known = recordedCharacters(attempts);
      // Same definition as the wake-time verifier: every stored attempt row,
      // not only the time-window projection.
      trainingAttemptCount = await attemptRepository.countAttempts();
      trainingRevision = await withTransaction(db, OWNED_STORES.meta, 'readonly', (stores) =>
        readTrainingContentRevision(stores, options.ownerKey)
      );
    } catch {
      known = [];
    } finally {
      db?.close();
    }
  }
  return projectLearningSnapshot(records, {
    ...options,
    knownCharacters: known,
    excludedRecordIds,
    historyCompleteness,
    evidenceRevision,
    trainingRevision,
    trainingAttemptCount,
    evidenceRecordCount,
    evidenceCompletedRecordCount,
    evidenceCompletedAt,
    coverage: options.coverage ?? coverageForCompleteness(options.ownerKey, historyCompleteness),
    historyStatus: inferHistoryStatus(options.ownerKey, historyCompleteness, options)
  });
}
