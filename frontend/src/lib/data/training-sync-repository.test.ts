import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasPendingTrainingPersistence } from '../pending-training-persistence';
import { IDBFactory } from 'fake-indexeddb';
import type { AttemptEvent, TrainingSessionRecord } from '../training/v2/types';
import { createAttemptRepository } from './attempt-repository';
import { createSessionRepository } from './session-repository';
import {
  clearTrainingCache,
  closeTrainingDb,
  openTrainingDb,
  reqToPromise,
  withTransaction
} from './training-db';
import { OWNED_STORES, TRAINING_DB_NAME, TRAINING_STORES } from './training-schema';
import {
  createTrainingSyncRepository,
  getTrainingInstallationId,
  subscribeTrainingDataChanges
} from './training-sync-repository';

vi.mock('../pending-training-persistence', () => ({
  hasPendingTrainingPersistence: vi.fn(() => false)
}));
const account = 'account:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'account:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const attempt: AttemptEvent = {
  schemaVersion: 1,
  id: 'attempt',
  sessionId: 'session',
  promptId: 'prompt',
  promptKind: 'recall',
  targetCharacter: 'K',
  enteredText: 'K',
  isCorrect: true,
  classification: 'automatic',
  latencyMs: 1000,
  replayCount: 0,
  inputMode: 'keyboard',
  charWpm: 20,
  effWpm: 12,
  freqHz: 600,
  createdAt: '2026-10-20T00:01:00.000Z'
};
const session: TrainingSessionRecord = {
  schemaVersion: 1,
  id: 'session',
  mode: 'guided',
  step: 1,
  charWpm: 20,
  effWpm: 12,
  freqHz: 600,
  startedAt: '2026-10-20T00:00:00.000Z',
  status: 'in-progress',
  promptCount: 12,
  completedPromptCount: 0
};
describe('Owner-scoped training persistence', () => {
  let db: IDBDatabase;
  let factory: IDBFactory;
  const rows = () =>
    withTransaction(db, OWNED_STORES.sessions, 'readonly', (stores) =>
      reqToPromise<{ ownerKey: string }[]>(stores[OWNED_STORES.sessions].getAll())
    );
  beforeEach(async () => {
    vi.mocked(hasPendingTrainingPersistence).mockReturnValue(false);
    factory = new IDBFactory();
    db = await openTrainingDb(factory);
  });
  afterEach(() => closeTrainingDb(db));
  it('isolates every query and allows identical IDs in separate owners', async () => {
    const left = createAttemptRepository(db, account);
    const right = createAttemptRepository(db, other);
    await left.saveAttempt(attempt);
    await right.saveAttempt({ ...attempt, enteredText: 'M' });
    expect((await left.getAttempt('attempt'))?.enteredText).toBe('K');
    expect((await right.getAttempt('attempt'))?.enteredText).toBe('M');
    expect(await createAttemptRepository(db).countAttempts()).toBe(0);
    expect(await left.getAttemptsBySession('session')).toHaveLength(1);
    expect(await left.getAttemptsByCharacter('K')).toHaveLength(1);
    expect(
      await left.getAttemptsByTimeRange(session.startedAt, '2027-01-01T00:00:00Z')
    ).toHaveLength(1);
    await createSessionRepository(db, account).saveSession(session);
    expect(await createSessionRepository(db, other).getSessions()).toEqual([]);
    expect(await createSessionRepository(db).getLatestInProgressSession()).toBeNull();
  });
  it('atomically commits attempt, prompt count and frozen outbox and tolerates lost responses', async () => {
    const sessions = createSessionRepository(db, account);
    const attempts = createAttemptRepository(db, account);
    const sync = createTrainingSyncRepository(db, account);
    await sessions.saveSession(session);
    await attempts.saveAttempt(attempt);
    await attempts.saveAttempt(attempt);
    expect((await sessions.getSession('session'))?.completedPromptCount).toBe(1);
    expect(await sync.countPending()).toBe(1);
    await expect(attempts.saveAttempt({ ...attempt, latencyMs: 1 })).rejects.toThrow(
      'Immutable attempt conflict'
    );
    const sent = (await sync.getPending())[0];
    await createTrainingSyncRepository(db, other).acknowledge([sent]);
    await sync.acknowledge([{ ...sent, payloadKey: 'different' }]);
    expect(await sync.countPending()).toBe(1);
    await sync.acknowledge([sent]);
    await sync.acknowledge([sent]);
    expect(await sync.countPending()).toBe(0);
    expect(await attempts.countAttempts()).toBe(1);
  });
  it('rolls back new sibling evidence and counts when an atomic batch conflicts', async () => {
    const attempts = createAttemptRepository(db, account);
    await createSessionRepository(db, account).saveSession(session);
    await attempts.saveAttempt(attempt);
    await expect(
      attempts.saveAttempts([
        { ...attempt, id: 'new' },
        { ...attempt, latencyMs: 1 }
      ])
    ).rejects.toThrow('Immutable');
    expect(await attempts.getAttempt('new')).toBeNull();
    expect(
      (await createSessionRepository(db, account).getSession('session'))?.completedPromptCount
    ).toBe(1);
  });
  it('freezes unmeasured evidence in terminal manifests and preserves failed dependencies', async () => {
    const sessions = createSessionRepository(db, account);
    const attempts = createAttemptRepository(db, account);
    const sync = createTrainingSyncRepository(db, account);
    await sessions.saveSession(session);
    await attempts.saveAttempts([
      attempt,
      { ...attempt, id: 'match', promptKind: 'unscored-match', classification: 'unmeasured' }
    ]);
    await sessions.updateSessionProgress('session', 12, 'completed', '2026-10-20T00:03:00.000Z');
    const terminal = (await sync.getPending('session'))[0];
    expect(terminal.payload).toMatchObject({
      eventIds: ['attempt', 'match'],
      completedPromptCount: 12
    });
    expect(await sync.getSessionDependencies(terminal)).toEqual({ pending: true });
    await sync.reject((await sync.getPending('attempt'))[0], 'ID_CONFLICT', true);
    expect(await sync.getSessionDependencies(terminal)).toEqual({
      pending: true,
      permanentError: 'ID_CONFLICT'
    });
    await expect(attempts.saveAttempt({ ...attempt, id: 'late' })).rejects.toThrow(
      'finalized session'
    );
    await expect(sessions.updateSessionProgress('session', 11, 'completed')).rejects.toThrow(
      'Immutable session conflict'
    );
    await expect(sessions.saveSession(session)).rejects.toThrow('Immutable session conflict');
  });
  it('retains permanent failures without blocking siblings or allowing cache loss', async () => {
    const sync = createTrainingSyncRepository(db, account);
    await createAttemptRepository(db, account).saveAttempts([
      attempt,
      { ...attempt, id: 'sibling' }
    ]);
    await sync.reject((await sync.getPending())[0], 'ID_CONFLICT', true);
    expect(await sync.getPending()).toHaveLength(1);
    expect(await sync.getFailures()).toHaveLength(1);
    expect(await sync.countPending()).toBe(1);
    await expect(sync.clearDownloadedCache()).rejects.toThrow('Pending training uploads');
    await expect(clearTrainingCache(db)).rejects.toThrow('Pending training uploads');
  });

  it('discards an untouched guided draft without history or a sync record', async () => {
    const sessions = createSessionRepository(db, account);
    await sessions.saveSession(session);
    await sessions.updateSessionProgress(session.id, 0, 'abandoned');
    expect(await sessions.getSession(session.id)).toBeNull();
    expect(await createTrainingSyncRepository(db, account).getPending('session')).toEqual([]);
  });

  it('stores guided accuracy atomically with its frozen metadata and excludes unmeasured evidence', async () => {
    const sessions = createSessionRepository(db, account);
    const attempts = createAttemptRepository(db, account);
    const sync = createTrainingSyncRepository(db, account);
    await sessions.saveSession(session);
    await attempts.saveAttempts([
      attempt,
      { ...attempt, id: 'wrong-1', isCorrect: false, classification: 'incorrect' },
      { ...attempt, id: 'wrong-2', isCorrect: false, classification: 'incorrect' },
      { ...attempt, id: 'matching', classification: 'unmeasured' }
    ]);
    await sessions.updateSessionProgress('session', 12, 'completed', '2026-10-20T00:03:00.000Z');
    expect((await sessions.getSession('session'))?.accuracy).toBe(0.333);
    expect((await sync.getPending('session'))[0].payload).toMatchObject({ accuracy: 0.333 });
    await sessions.saveSession({
      ...session,
      status: 'completed',
      completedPromptCount: 12,
      completedAt: '2026-10-20T00:03:00.000Z'
    });
    await sessions.saveSession({ ...session, id: 'no-score', status: 'abandoned' });
    expect((await sessions.getSession('no-score'))?.accuracy).toBeUndefined();
    await sessions.saveSession({
      ...session,
      id: 'practice-score',
      mode: 'practice',
      status: 'completed',
      completedAt: '2026-10-20T00:03:00.000Z',
      promptCount: 1,
      completedPromptCount: 1,
      accuracy: 0.875
    });
    expect((await sessions.getSession('practice-score'))?.accuracy).toBe(0.875);
  });
  it('downloads atomically, preserves pending local content, and rejects stale cursor pages', async () => {
    const sync = createTrainingSyncRepository(db, account);
    const attempts = createAttemptRepository(db, account);
    await attempts.saveAttempt(attempt);
    await sync.applyDownloadPage({
      attempts: [
        { ...attempt, enteredText: 'conflict' },
        { ...attempt, id: 'remote' }
      ],
      sessions: [],
      expectedCursor: null,
      nextCursor: 'checkpoint'
    });
    expect((await attempts.getAttempt('attempt'))?.enteredText).toBe('K');
    expect(await attempts.getAttempt('remote')).not.toBeNull();
    expect(await sync.countPending()).toBe(1);
    expect(await sync.getCursor()).toBe('checkpoint');
    expect(await createTrainingSyncRepository(db, other).getCursor()).toBeNull();
    await expect(
      sync.applyDownloadPage({
        attempts: [],
        sessions: [],
        expectedCursor: null,
        nextCursor: 'stale'
      })
    ).rejects.toThrow('cursor changed');
    expect(await sync.getCursor()).toBe('checkpoint');
  });

  it('keeps passage type on its original device through sync, retry and guest import', async () => {
    const words: TrainingSessionRecord = {
      ...session,
      mode: 'practice',
      practiceContext: 'words',
      status: 'completed',
      completedAt: '2026-10-20T00:03:00.000Z',
      promptCount: 1,
      completedPromptCount: 1,
      accuracy: 1
    };
    const local = createSessionRepository(db, account);
    const sync = createTrainingSyncRepository(db, account);
    const progressing = { ...words, status: 'in-progress' as const, completedAt: undefined };
    await local.saveSession(progressing);
    await local.saveSession(progressing);
    await expect(local.saveSession({ ...session, mode: 'guided' })).rejects.toThrow(
      'Immutable session conflict'
    );
    expect(await sync.countPending()).toBe(0);
    await local.saveSession(words);
    const queue = await sync.getPending();
    expect(queue[0].payload).not.toHaveProperty('practiceContext');
    await sync.acknowledge(queue);
    await local.saveSession(words);
    const repeated = await sync.getPending();
    expect(repeated).toHaveLength(1);
    await sync.acknowledge(repeated);
    await expect(local.saveSession(progressing)).rejects.toThrow('Immutable session conflict');
    await expect(local.saveSession({ ...words, practiceContext: 'contact' })).rejects.toThrow(
      'Immutable session conflict'
    );
    const { practiceContext: _deviceOnly, ...downloaded } = words;
    void _deviceOnly;
    const page = {
      sessions: [{ ...downloaded, sourceKind: 'native' as const, eventIds: [] }],
      attempts: [],
      expectedCursor: null,
      nextCursor: 'next'
    };
    await sync.applyDownloadPage(page);
    expect((await local.getSession(words.id))?.practiceContext).toBe('words');
    await local.saveSession(words);
    expect(await sync.getPending()).toHaveLength(0);
    await expect(local.saveSession({ ...words, accuracy: 0 })).rejects.toThrow(
      'Immutable session conflict'
    );

    const remote = createTrainingSyncRepository(db, other);
    await remote.applyDownloadPage(page);
    const elsewhere = createSessionRepository(db, other);
    expect(await elsewhere.getSession(words.id)).not.toHaveProperty('practiceContext');
    await createSessionRepository(db).saveSession(words);
    await remote.importUnclaimed(await getTrainingInstallationId(db));
    expect((await elsewhere.getSession(words.id))?.practiceContext).toBe('words');
    expect(await remote.getPending()).toHaveLength(0);

    await createSessionRepository(db).saveSession({ ...words, id: 'conflict' });
    await local.saveSession({ ...words, id: 'conflict', practiceContext: 'contact' });
    await expect(sync.importUnclaimed(await getTrainingInstallationId(db))).rejects.toThrow(
      'Device history ID conflict'
    );
    expect((await local.getSession('conflict'))?.practiceContext).toBe('contact');

    await sync.applyDownloadPage({
      ...page,
      sessions: [{ ...downloaded, accuracy: 0.75, sourceKind: 'native', eventIds: [] }],
      expectedCursor: 'next',
      nextCursor: 'changed'
    });
    expect(await local.getSession(words.id)).toMatchObject({ accuracy: 0.75 });
    expect(await local.getSession(words.id)).not.toHaveProperty('practiceContext');
  });
  it('rolls back partial downloads and the cursor on interruption, then replays safely', async () => {
    const sync = createTrainingSyncRepository(db, account);
    await expect(
      sync.applyDownloadPage({
        attempts: [attempt],
        sessions: [{ ...session, id: undefined } as unknown as TrainingSessionRecord],
        expectedCursor: null,
        nextCursor: 'bad'
      })
    ).rejects.toMatchObject({ name: 'DataError' });
    expect(await createAttemptRepository(db, account).countAttempts()).toBe(0);
    expect(await sync.getCursor()).toBeNull();
    await sync.applyDownloadPage({
      attempts: [attempt],
      sessions: [],
      expectedCursor: null,
      nextCursor: 'good'
    });
    expect(await sync.getCursor()).toBe('good');
    expect(await sync.countPending()).toBe(0);
  });
  it('preserves nullable legacy measurements without exposing them as resumable lessons', async () => {
    const sync = createTrainingSyncRepository(db, account);
    await sync.applyDownloadPage({
      attempts: [],
      sessions: [
        {
          schemaVersion: 1,
          id: 'legacy:row',
          mode: 'legacy',
          step: 3,
          accuracy: null,
          status: 'completed',
          sourceKind: 'legacy_v1',
          startedAt: null,
          completedAt: null,
          charWpm: null,
          effWpm: null,
          freqHz: null,
          promptCount: null,
          completedPromptCount: null,
          occurredAt: '2026-10-20T00:00:00.000Z'
        }
      ],
      expectedCursor: null,
      nextCursor: 'legacy'
    });
    const sessions = createSessionRepository(db, account);
    expect(await sessions.getLatestInProgressSession()).toBeNull();
    expect(await sessions.getSession('legacy:row')).toBeNull();
    expect((await sessions.getSessions())[0]).toMatchObject({
      mode: 'legacy',
      startedAt: null,
      accuracy: null
    });
  });
  it('imports explicitly to one account, repeats safely, and leaves interrupted end times unknown', async () => {
    await createSessionRepository(db).saveSession(session);
    await createAttemptRepository(db).saveAttempt(attempt);
    const left = createTrainingSyncRepository(db, account);
    const right = createTrainingSyncRepository(db, other);
    expect(await left.countPending()).toBe(0);
    expect(await left.getUnclaimedCount()).toBe(2);
    const installation = await getTrainingInstallationId(db);
    expect(await getTrainingInstallationId(db)).toBe(installation);
    expect(await left.importUnclaimed(installation)).toBe(2);
    expect(await left.importUnclaimed(installation)).toBe(0);
    expect(await right.importUnclaimed(installation)).toBe(0);
    expect(await left.getUnclaimedCount()).toBe(0);
    expect(await left.countPending()).toBe(2);
    expect(await right.countPending()).toBe(0);
    const imported = await createSessionRepository(db, account).getSession('session');
    expect(imported).toMatchObject({ status: 'abandoned', eventIds: ['attempt'] });
    expect(imported?.completedAt).toBeUndefined();
    expect(await createAttemptRepository(db).countAttempts()).toBe(1);
  });
  it('cache clearing preserves unclaimed history, installation identity and import assignments', async () => {
    await createAttemptRepository(db).saveAttempt(attempt);
    const sync = createTrainingSyncRepository(db, account);
    const installation = await getTrainingInstallationId(db);
    await sync.importUnclaimed(installation);
    await sync.acknowledge(await sync.getPending());
    await clearTrainingCache(db);
    expect(await getTrainingInstallationId(db)).toBe(installation);
    expect(await createAttemptRepository(db).countAttempts()).toBe(1);
    expect(await createAttemptRepository(db, account).countAttempts()).toBe(0);
    expect(await createTrainingSyncRepository(db, other).importUnclaimed(installation)).toBe(0);
  });

  it('refuses cache clearing while another tab has an active account lesson without attempts', async () => {
    const otherTab = await openTrainingDb(factory);
    try {
      await createSessionRepository(otherTab, other).saveSession(session);
      expect(await createTrainingSyncRepository(db, other).countPending()).toBe(0);
      await expect(clearTrainingCache(db)).rejects.toThrow('Pending training uploads');
      await expect(
        createTrainingSyncRepository(db, account).clearDownloadedCache()
      ).rejects.toThrow('Pending training uploads');
      expect(await createSessionRepository(otherTab, other).getSession('session')).toMatchObject({
        status: 'in-progress'
      });
    } finally {
      closeTrainingDb(otherTab);
    }
  });

  it('refuses both cache clears while original-owner writes exist only in the app persistence manager', async () => {
    const sync = createTrainingSyncRepository(db, account);
    await sync.applyDownloadPage({
      attempts: [attempt],
      sessions: [],
      expectedCursor: null,
      nextCursor: 'before-clear'
    });
    vi.mocked(hasPendingTrainingPersistence).mockReturnValue(true);
    await expect(clearTrainingCache(db)).rejects.toThrow('Pending training uploads');
    await expect(sync.clearDownloadedCache()).rejects.toThrow('Pending training uploads');
    expect(await sync.getCursor()).toBe('before-clear');
    expect(await createAttemptRepository(db, account).countAttempts()).toBe(1);
    vi.mocked(hasPendingTrainingPersistence).mockReturnValue(false);
    await sync.clearDownloadedCache();
    expect(await sync.getCursor()).toBeNull();
  });

  it('notifies every affected account after cache clearing, including cursor-only caches', async () => {
    await createTrainingSyncRepository(db, account).applyDownloadPage({
      attempts: [attempt],
      sessions: [],
      expectedCursor: null,
      nextCursor: 'first'
    });
    await createTrainingSyncRepository(db, other).applyDownloadPage({
      attempts: [],
      sessions: [],
      expectedCursor: null,
      nextCursor: 'second'
    });
    const changes: { ownerKey: string; local: boolean }[] = [];
    const unsubscribe = subscribeTrainingDataChanges((event) => changes.push(event));
    try {
      await clearTrainingCache(db);
    } finally {
      unsubscribe();
    }
    expect(changes).toEqual(
      expect.arrayContaining([
        { ownerKey: account, local: false, content: true },
        { ownerKey: other, local: false, content: true }
      ])
    );
    expect(changes).toHaveLength(2);
  });

  it('adopts identical downloaded destination IDs without requeueing or replacing cloud provenance', async () => {
    const source = createSessionRepository(db);
    await source.saveSession({ ...session, startedAt: '2026-10-20T08:00:00+08:00' });
    await createAttemptRepository(db).saveAttempt({
      ...attempt,
      createdAt: '2026-10-20T08:01:00+08:00'
    });
    await source.updateSessionProgress('session', 12, 'completed', '2026-10-20T08:03:00+08:00');
    const sync = createTrainingSyncRepository(db, account);
    await sync.applyDownloadPage({
      attempts: [attempt],
      sessions: [
        {
          ...session,
          sourceKind: 'native',
          status: 'completed',
          completedAt: '2026-10-20T00:03:00.000Z',
          completedPromptCount: 1,
          eventIds: ['attempt'],
          accuracy: 1,
          occurredAt: '2026-10-20T00:03:00.000Z',
          occurredAtSource: 'client_end'
        }
      ],
      expectedCursor: null,
      nextCursor: 'cloud'
    });
    const installation = await getTrainingInstallationId(db);
    expect(await sync.importUnclaimed(installation)).toBe(2);
    expect(await sync.importUnclaimed(installation)).toBe(0);
    expect(await sync.countPending()).toBe(0);
    expect(await createSessionRepository(db, account).getSession('session')).toMatchObject({
      occurredAtSource: 'client_end',
      completedPromptCount: 1
    });
    expect(await createTrainingSyncRepository(db, other).importUnclaimed(installation)).toBe(0);
  });

  it('rejects changed source content and rolls back import assignments', async () => {
    await createSessionRepository(db).saveSession(session);
    await createAttemptRepository(db).saveAttempt({ ...attempt, latencyMs: 900 });
    const sync = createTrainingSyncRepository(db, account);
    await sync.applyDownloadPage({
      attempts: [attempt],
      sessions: [],
      expectedCursor: null,
      nextCursor: 'cloud'
    });
    await expect(sync.importUnclaimed(await getTrainingInstallationId(db))).rejects.toThrow(
      'Device history ID conflict'
    );
    expect(await sync.getUnclaimedCount()).toBe(2);
    expect(await sync.countPending()).toBe(0);
    expect(await createSessionRepository(db, account).getSession('session')).toBeNull();
  });

  it('compares imported session manifests with source evidence instead of unioning destination evidence', async () => {
    await createSessionRepository(db).saveSession(session);
    await createAttemptRepository(db).saveAttempt(attempt);
    await createSessionRepository(db).updateSessionProgress(
      'session',
      12,
      'completed',
      '2026-10-20T00:03:00.000Z'
    );
    const sync = createTrainingSyncRepository(db, account);
    await sync.applyDownloadPage({
      attempts: [attempt, { ...attempt, id: 'destination-extra' }],
      sessions: [
        {
          ...session,
          status: 'completed',
          completedAt: '2026-10-20T00:03:00.000Z',
          eventIds: ['attempt', 'destination-extra']
        }
      ],
      expectedCursor: null,
      nextCursor: 'cloud'
    });
    await expect(sync.importUnclaimed(await getTrainingInstallationId(db))).rejects.toThrow(
      'Device history ID conflict'
    );
    expect(await sync.getUnclaimedCount()).toBe(2);
    expect(await sync.countPending()).toBe(0);
  });
  it('keeps later answers to an imported guest session out of a second account', async () => {
    await createSessionRepository(db).saveSession(session);
    const guest = createAttemptRepository(db);
    await guest.saveAttempt(attempt);
    await createTrainingSyncRepository(db, account).importUnclaimed('device');
    await guest.saveAttempt({ ...attempt, id: 'next', promptId: 'next' });
    const second = createTrainingSyncRepository(db, other);
    expect(await second.getUnclaimedCount()).toBe(0);
    expect(await second.importUnclaimed('device')).toBe(0);
    expect(await second.countPending()).toBe(0);
  });

  it('rolls back history and assignments on an account or epoch change during import', async () => {
    await createSessionRepository(db).saveSession(session);
    await createAttemptRepository(db).saveAttempt(attempt);
    const repo = createTrainingSyncRepository(db, account);
    await expect(repo.importUnclaimed('device', () => false)).rejects.toMatchObject({
      name: 'AbortError'
    });
    expect(await repo.countPending()).toBe(0);
    expect(await createSessionRepository(db, account).getSession('session')).toBeNull();
    expect(await createTrainingSyncRepository(db, other).getUnclaimedCount()).toBe(2);
  });

  it('migrates a stale prior-epoch import journal row and allows explicit re-import', async () => {
    await createSessionRepository(db).saveSession(session);
    await createAttemptRepository(db).saveAttempt(attempt);
    const oldOwner = account;
    const currentOwner = `${account}:2`;
    await withTransaction(db, OWNED_STORES.imports, 'readwrite', async (stores) => {
      await reqToPromise(
        stores[OWNED_STORES.imports].put({
          installationId: 'device',
          kind: 'session',
          id: 'session',
          ownerKey: oldOwner
        })
      );
      await reqToPromise(
        stores[OWNED_STORES.imports].put({
          installationId: 'device',
          kind: 'attempt',
          id: 'attempt',
          ownerKey: oldOwner
        })
      );
    });
    const synced = createTrainingSyncRepository(db, currentOwner);
    expect(await synced.getUnclaimedCount()).toBe(2);
    expect(await synced.importUnclaimed('device')).toBe(2);
    expect(await synced.getUnclaimedCount()).toBe(0);
    expect(await createSessionRepository(db, currentOwner).getSession('session')).not.toBeNull();
    const journals = await withTransaction(db, OWNED_STORES.imports, 'readonly', (stores) =>
      reqToPromise<{ ownerKey: string }[]>(stores[OWNED_STORES.imports].getAll())
    );
    expect(journals.map((row) => row.ownerKey)).toEqual([currentOwner, currentOwner]);
    // Another account still respects the assignment to this account.
    const otherAccount = await createTrainingSyncRepository(db, other);
    expect(await otherAccount.getUnclaimedCount()).toBe(0);
    expect(await otherAccount.importUnclaimed('device')).toBe(0);
  });

  it('excludes non-native sessions and their attempts from unclaimed counts and imports', async () => {
    const legacySession = {
      schemaVersion: 1,
      id: 'legacy:row',
      mode: 'legacy',
      sourceKind: 'legacy_v1',
      step: 3,
      accuracy: 0.9,
      status: 'completed',
      occurredAt: '2026-10-10T10:00:00.000Z',
      occurredAtSource: 'legacy_server_receipt'
    };
    await withTransaction(
      db,
      [OWNED_STORES.sessions, OWNED_STORES.attempts, OWNED_STORES.imports],
      'readwrite',
      async (stores) => {
        await reqToPromise(
          stores[OWNED_STORES.sessions].put({ ...legacySession, ownerKey: 'unclaimed' })
        );
        await reqToPromise(
          stores[OWNED_STORES.attempts].put({
            ...attempt,
            id: 'legacy-attempt',
            sessionId: 'legacy:row',
            ownerKey: 'unclaimed'
          })
        );
        // A native guest record and its attempt remain importable.
        await reqToPromise(
          stores[OWNED_STORES.sessions].put({
            schemaVersion: 1,
            id: 'native',
            mode: 'practice',
            sourceKind: 'native',
            step: 1,
            accuracy: 0.9,
            status: 'completed',
            startedAt: '2026-10-11T10:00:00.000Z',
            completedAt: '2026-10-11T10:01:00.000Z',
            occurredAt: '2026-10-11T10:01:00.000Z',
            charWpm: 20,
            effWpm: 12,
            freqHz: 600,
            promptCount: 1,
            completedPromptCount: 1,
            eventIds: [],
            ownerKey: 'unclaimed'
          })
        );
      }
    );
    const synced = createTrainingSyncRepository(db, account);
    expect(await synced.getUnclaimedCount()).toBe(1);
    expect(await synced.importUnclaimed('device')).toBe(1);
    expect(await synced.getUnclaimedCount()).toBe(0);
    expect(await createSessionRepository(db, account).getSession('legacy:row')).toBeNull();
    expect(await createAttemptRepository(db, account).countAttempts()).toBe(0);
    // The legacy guest row is still labelled device-only, never uploaded.
    expect(await createSessionRepository(db).getSessions()).toHaveLength(2);
  });

  it('leaves untouched guest checkpoints device-only instead of offering an empty import', async () => {
    await createSessionRepository(db).saveSession({
      ...session,
      status: 'in-progress',
      completedPromptCount: 0
    });
    const synced = createTrainingSyncRepository(db, account);
    expect(await synced.getUnclaimedCount()).toBe(0);
    expect(await synced.importUnclaimed('device')).toBe(0);
    expect(await createSessionRepository(db).getSession('session')).toMatchObject({
      status: 'in-progress'
    });
    // A saved session with real answers remains importable as abandoned history.
    await createAttemptRepository(db).saveAttempt(attempt);
    expect(await synced.getUnclaimedCount()).toBe(2);
    expect(await synced.importUnclaimed('device')).toBe(2);
    expect(await createSessionRepository(db, account).getSession('session')).toMatchObject({
      status: 'abandoned',
      eventIds: ['attempt']
    });
  });

  it('discards rejected local records and dependent pending attempts truthfully', async () => {
    const sync = createTrainingSyncRepository(db, account);
    await createSessionRepository(db, account).saveSession(session);
    await createAttemptRepository(db, account).saveAttempts([
      attempt,
      { ...attempt, id: 'rejected', latencyMs: 700000 }
    ]);
    await createSessionRepository(db, account).updateSessionProgress(
      'session',
      12,
      'completed',
      '2026-10-20T00:03:00.000Z'
    );
    const pending = await sync.getPending();
    const badAttempt = pending.find((row) => row.kind === 'attempt' && row.id === 'rejected')!;
    const sessionRow = pending.find((row) => row.kind === 'session')!;
    await createTrainingSyncRepository(db, other).reject(badAttempt, 'INVALID_TIMING', true);
    expect(await sync.getPending('attempt')).toHaveLength(2);
    await sync.reject(badAttempt, 'INVALID_TIMING', true);
    await sync.reject(sessionRow, 'INVALID_TIMING', true);
    expect(await sync.getFailures()).toHaveLength(2);
    const changes: { content: boolean; local: boolean }[] = [];
    const unsubscribe = subscribeTrainingDataChanges((event) => changes.push(event));
    try {
      expect(await sync.discardRejected()).toBe(2);
    } finally {
      unsubscribe();
    }
    expect(await sync.getFailures()).toEqual([]);
    expect(await sync.getPending()).toEqual([]);
    expect(await createSessionRepository(db, account).getSession('session')).toBeNull();
    expect(await createAttemptRepository(db, account).getAttempt('rejected')).toBeNull();
    expect(changes).toEqual([{ ownerKey: account, local: false, content: true }]);
  });

  it('preserves permanently rejected rows through cache clearing until explicit discard', async () => {
    const sync = createTrainingSyncRepository(db, account);
    await createSessionRepository(db, account).saveSession(session);
    await createAttemptRepository(db, account).saveAttempt(attempt);
    await createSessionRepository(db, account).updateSessionProgress(
      'session',
      12,
      'completed',
      '2026-10-20T00:03:00.000Z'
    );
    for (const row of await sync.getPending()) await sync.reject(row, 'INVALID_TIMING', true);
    expect(await sync.getFailures()).toHaveLength(2);
    await clearTrainingCache(db);
    expect((await rows()).filter((row) => row.ownerKey === account)).toHaveLength(0);
    expect(await sync.getFailures()).toHaveLength(2);
    expect(await sync.countPending()).toBe(0);
    expect(await sync.discardRejected()).toBe(2);
    expect(await sync.getFailures()).toEqual([]);
  });

  it('preserves local prompts-advanced count on an abandoned guided own download', async () => {
    const abandoned = {
      schemaVersion: 1,
      id: 'guided-abandoned',
      mode: 'guided',
      sourceKind: 'native',
      step: 1,
      status: 'abandoned',
      startedAt: '2026-10-20T00:00:00.000Z',
      completedAt: '2026-10-20T00:03:00.000Z',
      occurredAt: '2026-10-20T00:03:00.000Z',
      occurredAtSource: 'client_end',
      charWpm: 20,
      effWpm: 12,
      freqHz: 600,
      promptCount: 15,
      completedPromptCount: 5,
      accuracy: 1,
      eventIds: ['a1', 'a2', 'a3'],
      ownerKey: account
    };
    await withTransaction(db, OWNED_STORES.sessions, 'readwrite', async (stores) => {
      await reqToPromise(stores[OWNED_STORES.sessions].put(abandoned));
    });
    const sync = createTrainingSyncRepository(db, account);
    await sync.applyDownloadPage({
      attempts: [],
      sessions: [{ ...abandoned, completedPromptCount: 3 } as never],
      expectedCursor: null,
      nextCursor: 'cloud'
    });
    const saved = await createSessionRepository(db, account).getSession('guided-abandoned');
    expect(saved?.completedPromptCount).toBe(5);
    expect(saved?.eventIds).toEqual(['a1', 'a2', 'a3']);
  });

  it('upgrades old history as unclaimed and archives ambiguous old queues without uploading them', async () => {
    closeTrainingDb(db);
    factory = new IDBFactory();
    const request = factory.open(TRAINING_DB_NAME, 1);
    request.onupgradeneeded = () => {
      for (const name of Object.values(TRAINING_STORES))
        request.result.createObjectStore(name, {
          keyPath:
            name === 'outbox'
              ? 'eventId'
              : name === 'mastery'
                ? 'character'
                : ['attempts', 'sessions'].includes(name)
                  ? 'id'
                  : 'key'
        });
    };
    const old = await reqToPromise(request);
    await withTransaction(
      old,
      [TRAINING_STORES.attempts, TRAINING_STORES.sessions, TRAINING_STORES.outbox],
      'readwrite',
      async (stores) => {
        await reqToPromise(stores.attempts.add(attempt));
        await reqToPromise(stores.sessions.add(session));
        await reqToPromise(stores.outbox.add({ eventId: 'ambiguous', payload: attempt }));
      }
    );
    old.close();
    db = await openTrainingDb(factory);
    expect(await createAttemptRepository(db).countAttempts()).toBe(1);
    expect(await createSessionRepository(db).getSession('session')).toEqual(session);
    expect(await createTrainingSyncRepository(db, account).countPending()).toBe(0);
    expect(
      await withTransaction(db, TRAINING_STORES.outbox, 'readonly', (stores) =>
        reqToPromise(stores.outbox.count())
      )
    ).toBe(1);
    expect(
      await withTransaction(db, OWNED_STORES.outbox, 'readonly', (stores) =>
        reqToPromise(stores[OWNED_STORES.outbox].count())
      )
    ).toBe(0);
  });
});
