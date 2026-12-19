/** Read-only history from the original device-local coaching and screening pilot. */
import { getIndexedDbFactory, openDatabase, withTransaction } from './training-db';
import { ownedRecords } from './owned-training';
import { summarizeReview, type ReviewPlan, type ReviewPurpose } from '../training/targeted-review';
import type { AttemptEvent, TrainingSessionRecord } from '../training/v2/types';

export const LEARNING_PILOT_DB_NAME = 'opencw_learning_pilot_v1';
type PilotSession = Pick<TrainingSessionRecord, 'id' | 'startedAt' | 'completedAt' | 'status'> & {
  plan: ReviewPlan;
};

export interface LearningPilotHistory {
  id: string;
  purpose: ReviewPurpose;
  targets: string[];
  startedAt: string;
  completedAt?: string;
  status: TrainingSessionRecord['status'];
  promptCount: number;
  completedPromptCount: number;
  attempts: AttemptEvent[];
  counts: ReturnType<typeof summarizeReview>;
  localOnly: true;
}

export async function openLearningPilotDb(
  customFactory?: IDBFactory,
  dbName = LEARNING_PILOT_DB_NAME
): Promise<IDBDatabase> {
  return openDatabase(getIndexedDbFactory(customFactory).open(dbName, 1), (db) => {
    const sessions = db.createObjectStore('sessions', { keyPath: ['ownerKey', 'id'] });
    sessions.createIndex('ownerKey', 'ownerKey');
    const attempts = db.createObjectStore('attempts', { keyPath: ['ownerKey', 'id'] });
    attempts.createIndex('ownerKey', 'ownerKey');
    attempts.createIndex('sessionId', ['ownerKey', 'sessionId']);
    attempts.createIndex('prompt', ['ownerKey', 'sessionId', 'promptId'], { unique: true });
  });
}

/** Open the pilot ledger, read one owner's history, and close it again. */
export async function loadLearningPilotHistory(ownerKey: string): Promise<LearningPilotHistory[]> {
  const db = await openLearningPilotDb();
  try {
    return await getLearningPilotHistory(db, ownerKey);
  } finally {
    db.close();
  }
}

export async function getLearningPilotHistory(
  db: IDBDatabase,
  ownerKey: string
): Promise<LearningPilotHistory[]> {
  const [sessions, attempts] = await withTransaction(
    db,
    ['sessions', 'attempts'],
    'readonly',
    (s) =>
      Promise.all([
        ownedRecords<PilotSession>(s.sessions, ownerKey),
        ownedRecords<AttemptEvent>(s.attempts, ownerKey)
      ])
  );
  return sessions
    .map((s) => {
      const responses = attempts.filter((a) => a.sessionId === s.id);
      return {
        id: s.id,
        purpose: s.plan.purpose,
        targets: [...s.plan.targets],
        startedAt: s.startedAt,
        completedAt: s.completedAt,
        status: s.status,
        promptCount: s.plan.prompts.length,
        completedPromptCount: responses.length,
        attempts: responses,
        counts: summarizeReview(responses),
        localOnly: true as const
      };
    })
    .sort((a, b) => (b.completedAt ?? b.startedAt).localeCompare(a.completedAt ?? a.startedAt));
}
