import { createAttemptRepository } from './data/attempt-repository';
import {
  createLearningEvidenceRepository,
  isTrainingEvidenceRecord,
  openLearningEvidenceDb
} from './data/learning-evidence';
export { isTrainingEvidenceRecord };
import type { LearningSnapshot } from './data/learning-snapshot-codec';
import { validCheckpoint } from './data/session-checkpoints';
import { createSessionRepository } from './data/session-repository';
import { closeTrainingDb, openTrainingDb, reqToPromise, withTransaction } from './data/training-db';
import { OWNED_STORES, TRAINING_STORES } from './data/training-schema';
import { readTrainingStarted } from './home-history-hint';
import type { HistorySessionRecord } from './training/v2/types';
import { hasLegacyLearningActivity } from './whats-new';

export interface HomeRedirectInput {
  authenticated: boolean;
  hasSnapshotActivity: boolean;
  hasLocalDbActivity: boolean;
  hasLegacyActivity: boolean;
  hasEnteredTraining?: boolean;
  preserveLandingNotice: boolean;
}

/**
 * Returning learners (signed-in users or visitors with local training progress
 * or who have started training) route straight from the public Welcome root (`/`)
 * to `/morse/learn`, unless an explicit sign-out or account-deletion notice must
 * be read on `/`.
 */
export function shouldRedirectHomeToLearn(input: HomeRedirectInput): boolean {
  if (input.preserveLandingNotice) return false;
  return (
    input.authenticated ||
    input.hasSnapshotActivity ||
    input.hasLocalDbActivity ||
    input.hasLegacyActivity ||
    Boolean(input.hasEnteredTraining)
  );
}

/**
 * Checks whether a projected learning snapshot contains any training progress
 * (attempts, known characters, prospective checks/history, unlocked frontier > 1,
 * or per-character mastery/review stats).
 */
export function hasSnapshotTrainingProgress(
  snapshot: LearningSnapshot | null | undefined
): boolean {
  if (!snapshot) return false;
  if (
    snapshot.hasProspectiveEvidence ||
    snapshot.hasMixedCheckHistory ||
    snapshot.knownCharacters.length > 0 ||
    snapshot.history.length > 0 ||
    snapshot.checks.length > 0 ||
    (snapshot.trainingAttemptCount ?? 0) > 0 ||
    snapshot.frontierStep > 1
  ) {
    return true;
  }
  return snapshot.characters.some(
    (character) =>
      character.hasGuidedRecord ||
      character.proficiency !== null ||
      character.retention !== null ||
      character.reviewState !== null ||
      character.lastAssessedAt !== null
  );
}

/**
 * Returns true if a persisted session/history record reflects any learner
 * progress (completed, active, >= 1 completed prompt, or imported legacy history).
 */
export function hasTrainingSessionProgress(session: HistorySessionRecord): boolean {
  return (
    session.status === 'completed' ||
    session.status === 'in-progress' ||
    (session.completedPromptCount ?? 0) > 0 ||
    session.mode === 'legacy' ||
    session.sourceKind === 'legacy_v1'
  );
}

/**
 * Checks whether the current local owner has any recorded training progress:
 * attempts (even a single answer mid-lesson), completed/active/legacy sessions,
 * saved checkpoints, unlocked lesson > 1, persisted per-character mastery,
 * prospective training evidence, or legacy localStorage progress.
 */
export async function hasLocalTrainingProgress(owner: string): Promise<boolean> {
  if (owner === 'unclaimed' && readTrainingStarted()) return true;
  if (hasLegacyLearningActivity()) return true;

  let trainingDb: IDBDatabase | null = null;
  try {
    trainingDb = await openTrainingDb();
    const attemptRepo = createAttemptRepository(trainingDb, owner);
    const sessionRepo = createSessionRepository(trainingDb, owner);
    const [attemptCount, sessions, masteryCount, suggestedStep] = await Promise.all([
      attemptRepo.countAttempts(),
      sessionRepo.getSessions(),
      trainingDb.objectStoreNames.contains(OWNED_STORES.mastery)
        ? withTransaction(trainingDb, OWNED_STORES.mastery, 'readonly', (stores) =>
            reqToPromise(
              stores[OWNED_STORES.mastery].count(IDBKeyRange.bound([owner], [owner, []]))
            )
          )
        : Promise.resolve(0),
      owner === 'unclaimed' && trainingDb.objectStoreNames.contains(TRAINING_STORES.settings)
        ? withTransaction(trainingDb, TRAINING_STORES.settings, 'readonly', async (stores) => {
            const record = await reqToPromise<{ key: string; value?: unknown } | undefined>(
              stores[TRAINING_STORES.settings].get('suggestedStep')
            );
            return typeof record?.value === 'number' ? record.value : 1;
          })
        : Promise.resolve(1)
    ]);
    if (
      attemptCount > 0 ||
      masteryCount > 0 ||
      suggestedStep > 1 ||
      sessions.some(hasTrainingSessionProgress)
    ) {
      return true;
    }
  } catch {
    // Fall through to check the evidence database if the training database fails.
  } finally {
    if (trainingDb) closeTrainingDb(trainingDb);
  }

  let evidenceDb: IDBDatabase | null = null;
  try {
    evidenceDb = await openLearningEvidenceDb();
    const repo = createLearningEvidenceRepository(evidenceDb, owner);
    const [checkpoints, records] = await Promise.all([repo.checkpoints(), repo.all()]);
    if (checkpoints.some(validCheckpoint)) return true;
    return records.some(isTrainingEvidenceRecord);
  } catch {
    return false;
  } finally {
    evidenceDb?.close();
  }
}
