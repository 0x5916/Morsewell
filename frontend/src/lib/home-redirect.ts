import { createAttemptRepository } from './data/attempt-repository';
import { listCheckpoints } from './data/session-checkpoints';
import { createSessionRepository } from './data/session-repository';
import { closeTrainingDb, openTrainingDb } from './data/training-db';
import { hasLegacyLearningActivity } from './whats-new';

export interface HomeRedirectInput {
  authenticated: boolean;
  hasSnapshotActivity: boolean;
  hasLocalDbActivity: boolean;
  hasLegacyActivity: boolean;
  preserveLandingNotice: boolean;
}

/**
 * Returning learners (signed-in users or visitors with local training progress)
 * route straight from the public Welcome root (`/`) to `/morse/learn`, unless
 * an explicit sign-out or account-deletion notice must be read on `/`.
 */
export function shouldRedirectHomeToLearn(input: HomeRedirectInput): boolean {
  if (input.preserveLandingNotice) return false;
  return (
    input.authenticated ||
    input.hasSnapshotActivity ||
    input.hasLocalDbActivity ||
    input.hasLegacyActivity
  );
}

/**
 * Checks whether the current local owner has any recorded training progress
 * (attempts, completed/active sessions, or saved checkpoints) in IndexedDB.
 */
export async function hasLocalTrainingProgress(owner: string): Promise<boolean> {
  if (hasLegacyLearningActivity()) return true;
  let db: IDBDatabase | null = null;
  try {
    db = await openTrainingDb();
    const attemptRepo = createAttemptRepository(db, owner);
    const sessionRepo = createSessionRepository(db, owner);
    const [attemptCount, sessions, checkpoints] = await Promise.all([
      attemptRepo.countAttempts(),
      sessionRepo.getSessions(),
      listCheckpoints(owner).catch(() => [])
    ]);
    if (attemptCount > 0 || checkpoints.length > 0) return true;
    return sessions.some(
      (session) =>
        session.status === 'completed' ||
        session.status === 'in-progress' ||
        (session.completedPromptCount ?? 0) > 0
    );
  } catch {
    return false;
  } finally {
    if (db) closeTrainingDb(db);
  }
}
