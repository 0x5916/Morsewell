import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { buildReviewPlan, type ReviewPlan } from '../training/targeted-review';
import type { AttemptEvent } from '../training/v2/types';
import { getLearningPilotHistory, openLearningPilotDb } from './learning-pilot';
import { openTrainingDb, reqToPromise, withTransaction } from './training-db';
import { createTrainingSyncRepository } from './training-sync-repository';
import { createSessionRepository } from './session-repository';

const owner = 'account:owner-a';
const start = '2026-10-27T01:00:00.000Z';
const end = '2026-10-27T01:05:00.000Z';
const settings = { charWpm: 20, effWpm: 12, freqHz: 600 };
function answer(plan: ReviewPlan, index = 0): AttemptEvent {
  const prompt = plan.prompts[index];
  return {
    schemaVersion: 1,
    id: `answer-${index}`,
    sessionId: 'review',
    promptId: prompt.id,
    promptKind: prompt.spec.kind,
    targetCharacter: prompt.spec.expectedText,
    enteredText: prompt.spec.expectedText,
    isCorrect: true,
    classification: 'unmeasured',
    latencyMs: 4000,
    replayCount: 0,
    inputMode: 'keyboard',
    ...settings,
    createdAt: '2026-10-27T01:01:00.000Z'
  };
}

describe('local learning pilot storage', () => {
  let db: IDBDatabase;
  let factory: IDBFactory;
  let plan: ReviewPlan;
  beforeEach(async () => {
    factory = new IDBFactory();
    db = await openLearningPilotDb(factory);
    let id = 0;
    plan = buildReviewPlan(
      { purpose: 'coaching', targets: ['K', 'M'] },
      ['K', 'M', 'R', 'S'],
      settings,
      () => 0.25,
      () => `prompt-${id++}`
    );
  });
  afterEach(() => {
    db.close();
    vi.unstubAllGlobals();
  });

  // Seed the on-disk format directly. New reviews are written to the evidence ledger.
  async function seed(ownerKey = owner, overrides = {}, answers = [answer(plan)]) {
    await withTransaction(db, ['sessions', 'attempts'], 'readwrite', async (stores) => {
      await reqToPromise(
        stores.sessions.add({
          ownerKey,
          id: 'review',
          plan,
          startedAt: start,
          status: 'in-progress',
          ...overrides
        })
      );
      for (const attempt of answers)
        await reqToPromise(stores.attempts.add({ ...attempt, ownerKey }));
    });
  }

  it('keeps local history isolated from other owners and the old upload database', async () => {
    await seed();
    const [history] = await getLearningPilotHistory(db, owner);
    expect(history).toMatchObject({
      purpose: 'coaching',
      targets: ['K', 'M'],
      localOnly: true,
      completedPromptCount: 1,
      counts: { firstListen: 1, answered: 1 }
    });

    expect(history.attempts).toEqual([answer(plan)]);
    expect(await getLearningPilotHistory(db, 'account:owner-b')).toEqual([]);
    expect(await getLearningPilotHistory(db, 'unclaimed')).toEqual([]);
    const old = await openTrainingDb(factory);
    try {
      expect(await createSessionRepository(old, owner).getSessions()).toEqual([]);
      expect(await createTrainingSyncRepository(old, owner).countPending()).toBe(0);
    } finally {
      old.close();
    }
  });

  it('keeps identical session and attempt IDs separate across owners', async () => {
    await seed();
    await seed('unclaimed', {}, [{ ...answer(plan), replayCount: 2 }]);
    const [guest] = await getLearningPilotHistory(db, 'unclaimed');
    expect(guest.counts.afterReplay).toBe(1);
    expect((await getLearningPilotHistory(db, owner))[0].counts.afterReplay).toBe(0);
  });

  it('rejects conflicting first responses and rolls back the transaction', async () => {
    await expect(
      seed(owner, {}, [answer(plan), { ...answer(plan), id: 'different-id' }])
    ).rejects.toMatchObject({ name: 'ConstraintError' });
    expect(await getLearningPilotHistory(db, owner)).toEqual([]);
  });

  it('reads the stored plan after reopening, with the original targets and partial count', async () => {
    await seed(owner, { status: 'abandoned', completedPromptCount: 999 });
    plan.targets.reverse();
    db.close();
    db = await openLearningPilotDb(factory);
    expect((await getLearningPilotHistory(db, owner))[0]).toMatchObject({
      status: 'abandoned',
      targets: ['K', 'M'],
      completedPromptCount: 1,
      completedAt: undefined
    });
  });

  it('orders by completion or start and associates attempts only with their session', async () => {
    await seed(owner, { status: 'completed', completedAt: end });
    await seed(owner, { id: 'unfinished', startedAt: '2026-10-27T01:02:00.000Z' }, []);
    const history = await getLearningPilotHistory(db, owner);
    expect(history.map((s) => s.id)).toEqual(['review', 'unfinished']);
    expect(history[1].attempts).toEqual([]);
  });

  it('preserves return screening and replay counts', async () => {
    plan = buildReviewPlan(
      { purpose: 'return-screening', targets: ['K', 'M'] },
      ['K', 'M'],
      settings
    );
    await seed(owner, {}, [{ ...answer(plan), replayCount: 2 }]);
    expect((await getLearningPilotHistory(db, owner))[0]).toMatchObject({
      purpose: 'return-screening',
      counts: { answered: 1, firstListen: 0, afterReplay: 1, notCorrect: 0 }
    });
  });

  it('rejects browserless opening', async () => {
    vi.stubGlobal('window', undefined);
    await expect(openLearningPilotDb()).rejects.toThrow('unavailable');
  });
});
