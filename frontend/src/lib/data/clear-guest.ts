import { writeHomeHistoryHint, writeTrainingStarted } from '../home-history-hint';
import { hasPendingTrainingPersistence } from '../pending-training-persistence';
import { openLearningEvidenceDb } from './learning-evidence';
import { openLearningPilotDb } from './learning-pilot';
import { bumpTrainingContentRevision } from './owned-training';
import { notifyTrainingDataChange } from './training-data-events';
import { openTrainingDb, reqToPromise, withTransaction } from './training-db';
import { OWNED_STORES } from './training-schema';

/** Only guest progress and resumable drafts. Preserve assignments and every upload queue. */
export async function clearGuestProgress(current: () => boolean) {
  const guest = 'unclaimed';
  const range = IDBKeyRange.bound([guest], [guest, []]);
  const dbs: IDBDatabase[] = [];
  async function open(factory: () => Promise<IDBDatabase>) {
    const db = await factory();
    dbs.push(db);
    return db;
  }
  try {
    const training = await open(openTrainingDb);
    const pilot = await open(openLearningPilotDb);
    const evidence = await open(openLearningEvidenceDb);
    const locks = await navigator.locks?.query();
    if (
      !current() ||
      hasPendingTrainingPersistence() ||
      locks?.held?.some((lock) => lock.name?.startsWith('opencw-session:unclaimed:'))
    )
      throw new Error('Guest session unavailable or active');

    const names = [OWNED_STORES.attempts, OWNED_STORES.sessions, OWNED_STORES.mastery];
    const writes = await Promise.allSettled([
      withTransaction(training, [...names, OWNED_STORES.meta], 'readwrite', async (stores) => {
        for (const name of names) await reqToPromise(stores[name].delete(range));
        await bumpTrainingContentRevision(stores, guest);
      }),
      withTransaction(pilot, ['sessions', 'attempts'], 'readwrite', async (stores) => {
        await reqToPromise(stores.sessions.delete(range));
        await reqToPromise(stores.attempts.delete(range));
      }),
      withTransaction(evidence, ['records', 'meta'], 'readwrite', async (stores) => {
        await reqToPromise(stores.records.delete(range));
        await reqToPromise(
          stores.meta.delete(
            IDBKeyRange.bound([guest, 'checkpoint:'], [guest, 'checkpoint;'], false, true)
          )
        );
      })
    ]);
    for (const write of writes) if (write.status === 'rejected') throw write.reason;
    writeHomeHistoryHint(false);
    writeTrainingStarted(false);
  } finally {
    for (const db of dbs) db.close();
    notifyTrainingDataChange(guest, false);
    notifyTrainingDataChange(guest, false, 'learning-evidence');
  }
}
