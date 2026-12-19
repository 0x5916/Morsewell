import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { apiFetch } from './auth';
import { clearDeletedAccountData, requestTrainingData, resetAccountProgress } from './account-data';
import { trainingEpochKey, getTrainingOwner } from './training-owner';
import { CW_STORAGE_KEYS } from './storageKeys';
import { LOCALE_PREFERENCE_STORAGE_KEY } from './locale';
import { clearGuestProgress } from './data/clear-guest';
import { clearLearningPartition } from './data/clear-account';
import { openTrainingDb, reqToPromise, withTransaction } from './data/training-db';
import { OWNED_STORES } from './data/training-schema';
import { openLearningPilotDb } from './data/learning-pilot';
import { openLearningEvidenceDb } from './data/learning-evidence';
import { payloadKey, trainingClockOffset } from './data/owned-training';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  foreignId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const owner = `account:${id}`,
  later = `${owner}:2`,
  other = `account:${foreignId}`;
vi.mock('./auth', () => ({
  getAuthAccountId: () => id,
  getAuthSession: () => ({ generation: 1 }),
  assertAuthSessionCurrent: vi.fn(),
  apiFetch: vi.fn()
}));
const preference = `${CW_STORAGE_KEYS.cwSettings}.account.${id}`;
const peerPreference = `${CW_STORAGE_KEYS.cwSettings}.account.${foreignId}`;
const openDb = [openTrainingDb, openLearningPilotDb, openLearningEvidenceDb];
const owned = [
  [
    OWNED_STORES.attempts,
    OWNED_STORES.sessions,
    OWNED_STORES.outbox,
    OWNED_STORES.mastery,
    OWNED_STORES.meta
  ],
  ['sessions', 'attempts'],
  ['records', 'outbox', 'meta']
];
let dbs: IDBDatabase[];
async function rows(db: IDBDatabase, name: string) {
  return withTransaction(db, name, 'readonly', (s) => reqToPromise(s[name].getAll()));
}
async function expectOwners(remaining: string[]) {
  for (const [i, db] of dbs.entries()) {
    for (const name of owned[i]) {
      const records = await rows(db, name);
      expect(
        [...new Set(records.map((r) => r.owner ?? r.ownerKey))].sort(),
        `${db.name} / ${name}`
      ).toEqual([...remaining].sort());
    }
  }
}
async function put(db: IDBDatabase, store: string, record: object) {
  await withTransaction(db, store, 'readwrite', (s) => reqToPromise(s[store].put(record)));
}
beforeEach(async () => {
  vi.mocked(apiFetch).mockReset();
  const values: Record<string, string> = {};
  const storage = Object.assign(values, {
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => {
      values[key] = value;
    },
    removeItem: (key: string) => {
      delete values[key];
    }
  });
  storage.setItem(preference, 'mine');
  storage.setItem(peerPreference, 'theirs');
  storage.setItem('theme', 'dark');
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { indexedDB: new IDBFactory(), localStorage: storage })
  );
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  dbs = await Promise.all(openDb.map((open) => open()));
  for (const [i, db] of dbs.entries()) {
    for (const key of [owner, later, other, 'unclaimed']) {
      for (const name of owned[i]) {
        await put(db, name, {
          owner: key,
          ownerKey: key,
          key: 'checkpoint:copy',
          kind: 'session',
          character: 'K',
          id: 'row'
        });
      }
    }
  }
  for (const [key, tag] of [
    [owner, 'a'],
    [other, 'b']
  ]) {
    await put(dbs[0], OWNED_STORES.imports, {
      installationId: 'install',
      kind: 'attempt',
      id: tag,
      ownerKey: key
    });
    await put(dbs[2], 'meta', { owner: 'unclaimed', key: `import:${tag}`, value: key });
  }
  await put(dbs[2], 'meta', { owner: 'unclaimed', key: 'import-owner', value: owner });
});
afterEach(() => {
  dbs.forEach((db) => db.close());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('clears guest history and checkpoints without touching account data, assignments or queues', async () => {
  const snapshot = async () =>
    Promise.all(
      dbs.flatMap((db, i) =>
        owned[i].map(async (name) =>
          (await rows(db, name)).filter(
            (row) =>
              (row.owner ?? row.ownerKey) !== 'unclaimed' ||
              name.includes('outbox') ||
              row.key?.startsWith('import')
          )
        )
      )
    );
  const original = await snapshot();
  const journal = await rows(dbs[0], OWNED_STORES.imports);
  await expect(clearGuestProgress(() => false)).rejects.toThrow();
  vi.stubGlobal('navigator', {
    locks: { query: async () => ({ held: [{ name: 'opencw-session:unclaimed:copy' }] }) }
  });
  await expect(clearGuestProgress(() => true)).rejects.toThrow('active');
  vi.stubGlobal('navigator', {});
  await expectOwners([owner, later, other, 'unclaimed']);
  await clearGuestProgress(() => true);
  expect(await snapshot()).toEqual(original);
  expect(await rows(dbs[0], OWNED_STORES.imports)).toEqual(journal);
  for (const [i, db] of dbs.entries())
    for (const name of owned[i].filter((n) => !n.includes('outbox') && !n.includes('meta')))
      expect((await rows(db, name)).some((row) => row.owner === 'unclaimed')).toBe(false);
  expect(await rows(dbs[2], 'meta')).not.toContainEqual(
    expect.objectContaining({ owner: 'unclaimed', key: 'checkpoint:copy' })
  );
});

const response = (
  status: number,
  epoch?: number,
  metadata: { resetAt?: string; serverTime?: string } = {}
) =>
  new Response(null, {
    status,
    headers: epoch
      ? {
          'X-Training-Epoch': String(epoch),
          ...(epoch > 1
            ? {
                'X-Training-Reset-At': metadata.resetAt ?? '2026-12-18T08:00:00.000Z',
                'X-Training-Server-Time': metadata.serverTime ?? new Date().toISOString()
              }
            : {})
        }
      : undefined
  });

it('clears the confirmed generation, carries pending work, and releases its import assignments', async () => {
  vi.mocked(apiFetch).mockResolvedValue(response(204, 2));
  await resetAccountProgress(new AbortController().signal);
  expect(getTrainingOwner()).toBe(later);
  await expectOwners([later, other, 'unclaimed']);
  expect(localStorage.getItem(preference)).toBe('mine');
  expect((await rows(dbs[0], OWNED_STORES.imports)).map((r) => r.id)).toEqual(['b']);
  expect(
    (await rows(dbs[2], 'meta')).map((r) => r.key).filter((key) => key.startsWith('import'))
  ).toEqual(['import:b']);
});
it.each([403, 500, 204, 409])(
  'retains local data when the reset returns %s without a new epoch',
  async (status) => {
    vi.mocked(apiFetch).mockResolvedValue(response(status));
    await expect(resetAccountProgress(new AbortController().signal)).rejects.toThrow();
    await expectOwners([owner, later, other, 'unclaimed']);
    expect(getTrainingOwner()).toBe(owner);
  }
);
it('adopts a reset performed elsewhere, rejects a stale write, and requires a new confirmation', async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(response(409, 2));
  await expect(resetAccountProgress(new AbortController().signal)).rejects.toThrow();
  expect(getTrainingOwner()).toBe(later);
  await expect(
    requestTrainingData(owner, '/training/events/batch', { method: 'POST' })
  ).rejects.toThrow();
  expect(apiFetch).toHaveBeenCalledTimes(1);
  vi.mocked(apiFetch).mockResolvedValueOnce(response(200, 2));
  await requestTrainingData(later, '/training/events/batch', { method: 'POST' });
  expect(new Headers(vi.mocked(apiFetch).mock.calls[1][1]?.headers).get('X-Training-Epoch')).toBe(
    '2'
  );
  await expectOwners([later, other, 'unclaimed']);
});
it('reconciles a changed generation discovered on an ordinary sync request', async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(response(200, 2));
  await expect(requestTrainingData(owner, '/training/changes')).rejects.toThrow();
  expect(getTrainingOwner()).toBe(later);
  await expectOwners([later, other, 'unclaimed']);
});
it('recovers from a local storage failure after server commit without repeating the reset', async () => {
  vi.spyOn(window.indexedDB, 'open').mockImplementationOnce(() => {
    throw new DOMException('Storage blocked', 'SecurityError');
  });
  vi.mocked(apiFetch).mockResolvedValueOnce(response(204, 2));
  await expect(resetAccountProgress(new AbortController().signal)).rejects.toThrow();
  expect(getTrainingOwner()).toBe(owner);
  vi.mocked(apiFetch).mockResolvedValueOnce(response(200, 2));
  await expect(requestTrainingData(owner, '/training/changes')).rejects.toThrow();
  expect(getTrainingOwner()).toBe(later);
  expect(
    vi.mocked(apiFetch).mock.calls.filter(([, init]) => init?.method === 'DELETE')
  ).toHaveLength(1);
  await expectOwners([later, other, 'unclaimed']);
});
it('carries post-reset pending work and its event manifest into the adopted generation', async () => {
  const after = new Date().toISOString();
  const attempt = {
    schemaVersion: 1,
    id: 'pending-attempt',
    sessionId: 'pending-session',
    promptId: 'p1',
    promptKind: 'recall',
    targetCharacter: 'K',
    enteredText: 'K',
    isCorrect: true,
    classification: 'automatic',
    latencyMs: 800,
    replayCount: 0,
    inputMode: 'keyboard',
    charWpm: 20,
    effWpm: 12,
    freqHz: 600,
    createdAt: after
  };
  const session = {
    schemaVersion: 1,
    id: 'pending-session',
    mode: 'guided',
    sourceKind: 'native',
    step: 1,
    status: 'completed',
    startedAt: after,
    completedAt: after,
    occurredAt: after,
    occurredAtSource: 'client_end',
    charWpm: 20,
    effWpm: 12,
    freqHz: 600,
    promptCount: 1,
    completedPromptCount: 1,
    accuracy: 1,
    eventIds: ['pending-attempt']
  };
  await put(dbs[0], OWNED_STORES.attempts, { ...attempt, ownerKey: owner });
  await put(dbs[0], OWNED_STORES.sessions, { ...session, ownerKey: owner });
  // The attempt was acknowledged by the retired generation; adopting the
  // reset must resubmit it together with the session that needs it.
  await put(dbs[0], OWNED_STORES.outbox, {
    ownerKey: owner,
    kind: 'session',
    id: session.id,
    payload: session,
    payloadKey: payloadKey(session),
    createdAt: after,
    clockOffsetMs: trainingClockOffset(),
    retryCount: 0
  });
  vi.mocked(apiFetch).mockResolvedValue(
    response(409, 2, { resetAt: new Date(Date.now() - 10000).toISOString() })
  );
  await expect(requestTrainingData(owner, '/training/changes')).rejects.toMatchObject({
    name: 'AbortError'
  });
  expect(getTrainingOwner()).toBe(later);
  const outbox = (await rows(dbs[0], OWNED_STORES.outbox)).filter((r) => r.ownerKey !== other);
  expect(outbox.map((r) => [r.kind, r.id, r.ownerKey])).toEqual(
    expect.arrayContaining([
      ['attempt', 'pending-attempt', later],
      ['session', 'pending-session', later]
    ])
  );
  expect(
    (await rows(dbs[0], OWNED_STORES.attempts)).filter((r) => r.id === 'pending-attempt')
  ).toMatchObject([{ ownerKey: later }]);
  expect(
    (await rows(dbs[0], OWNED_STORES.sessions)).filter((r) => r.id === 'pending-session')
  ).toMatchObject([{ ownerKey: later }]);
});

it('drops pre-reset pending history and in-progress sessions without leaving orphan attempts', async () => {
  const atReset = Date.parse('2026-12-18T09:00:00.000Z');
  const boundary = { earliest: atReset, latest: atReset, clockOffsetMs: 0 };
  const before = '2026-12-18T08:59:58.000Z';
  const after = '2026-12-18T09:00:02.000Z';
  const putSession = async (id: string, status: string, at: string, eventIds = [id + '-a']) => {
    const session = {
      schemaVersion: 1,
      id,
      mode: 'guided',
      sourceKind: 'native',
      step: 1,
      status,
      startedAt: at,
      occurredAt: at,
      ...(status === 'in-progress' ? {} : { completedAt: at }),
      occurredAtSource: 'client_end',
      charWpm: 20,
      effWpm: 12,
      freqHz: 600,
      promptCount: 1,
      completedPromptCount: status === 'completed' ? 1 : 0,
      eventIds: status === 'in-progress' ? [] : eventIds
    };
    const attempt = {
      schemaVersion: 1,
      id: id + '-a',
      sessionId: id,
      promptId: 'p1',
      promptKind: 'recall',
      targetCharacter: 'K',
      enteredText: 'K',
      isCorrect: true,
      classification: 'automatic',
      latencyMs: 800,
      replayCount: 0,
      inputMode: 'keyboard',
      charWpm: 20,
      effWpm: 12,
      freqHz: 600,
      createdAt: at
    };
    await put(dbs[0], OWNED_STORES.sessions, { ...session, ownerKey: owner });
    await put(dbs[0], OWNED_STORES.attempts, { ...attempt, ownerKey: owner });
    if (status === 'in-progress') {
      await put(dbs[0], OWNED_STORES.outbox, {
        ownerKey: owner,
        kind: 'attempt',
        id: attempt.id,
        payload: attempt,
        payloadKey: payloadKey(attempt),
        createdAt: at,
        clockOffsetMs: 0,
        retryCount: 0
      });
    } else {
      await put(dbs[0], OWNED_STORES.outbox, {
        ownerKey: owner,
        kind: 'session',
        id: session.id,
        payload: session,
        payloadKey: payloadKey(session),
        createdAt: at,
        clockOffsetMs: 0,
        retryCount: 0
      });
    }
  };
  await putSession('pre-completed', 'completed', before);
  await putSession('post-completed', 'completed', after);
  await putSession('pre-in-progress', 'in-progress', before);
  await putSession('post-in-progress', 'in-progress', after);
  await clearLearningPartition(owner, false, later, boundary);
  const sessions = (await rows(dbs[0], OWNED_STORES.sessions)).filter(
    (r) => r.ownerKey !== other && r.id !== 'row'
  );
  expect(sessions.map((r) => [r.id, r.ownerKey]).sort()).toEqual(
    [
      ['post-completed', later],
      ['post-in-progress', later]
    ].sort()
  );
  const attempts = (await rows(dbs[0], OWNED_STORES.attempts)).filter(
    (r) => r.ownerKey !== other && r.id !== 'row'
  );
  expect(attempts.map((r) => [r.id, r.ownerKey]).sort()).toEqual(
    [
      ['post-completed-a', later],
      ['post-in-progress-a', later]
    ].sort()
  );
  const outbox = (await rows(dbs[0], OWNED_STORES.outbox)).filter(
    (r) => r.ownerKey !== other && r.id !== 'row'
  );
  expect(outbox.map((r) => [r.kind, r.id, r.ownerKey]).sort()).toEqual(
    [
      ['attempt', 'post-in-progress-a', later],
      ['session', 'post-completed', later],
      ['attempt', 'post-completed-a', later]
    ].sort()
  );
});

it('keeps a pre-reset in-progress session that has post-reset activity with all its attempts', async () => {
  const atReset = Date.parse('2026-12-18T09:00:00.000Z');
  const boundary = { earliest: atReset, latest: atReset, clockOffsetMs: 0 };
  const session = {
    schemaVersion: 1,
    id: 'active',
    mode: 'guided',
    sourceKind: 'native',
    status: 'in-progress',
    step: 1,
    startedAt: '2026-12-18T08:59:50.000Z',
    occurredAt: '2026-12-18T08:59:50.000Z',
    charWpm: 20,
    effWpm: 12,
    freqHz: 600,
    promptCount: 2,
    completedPromptCount: 1
  };
  const attempted = [
    { id: 'active-a', createdAt: '2026-12-18T08:59:55.000Z' },
    { id: 'active-b', createdAt: '2026-12-18T09:00:02.000Z' }
  ].map(({ id, createdAt }) => ({
    schemaVersion: 1,
    id,
    sessionId: 'active',
    promptId: id,
    promptKind: 'recall',
    targetCharacter: 'K',
    enteredText: 'K',
    isCorrect: true,
    classification: 'automatic',
    latencyMs: 800,
    replayCount: 0,
    inputMode: 'keyboard',
    charWpm: 20,
    effWpm: 12,
    freqHz: 600,
    createdAt
  }));
  await put(dbs[0], OWNED_STORES.sessions, { ...session, ownerKey: owner });
  for (const attempt of attempted) {
    await put(dbs[0], OWNED_STORES.attempts, { ...attempt, ownerKey: owner });
    await put(dbs[0], OWNED_STORES.outbox, {
      ownerKey: owner,
      kind: 'attempt',
      id: attempt.id,
      payload: attempt,
      payloadKey: payloadKey(attempt),
      createdAt: attempt.createdAt,
      clockOffsetMs: 0,
      retryCount: 0
    });
  }
  await clearLearningPartition(owner, false, later, boundary);
  const sessions = (await rows(dbs[0], OWNED_STORES.sessions)).filter(
    (r) => r.ownerKey === later && r.id !== 'row'
  );
  expect(sessions.map((r) => r.id)).toEqual(['active']);
  const attempts = (await rows(dbs[0], OWNED_STORES.attempts)).filter(
    (r) => r.ownerKey === later && r.id !== 'row'
  );
  expect(attempts.map((r) => r.id).sort()).toEqual(['active-a', 'active-b']);
  const outbox = (await rows(dbs[0], OWNED_STORES.outbox)).filter(
    (r) => r.ownerKey === later && r.id !== 'row'
  );
  expect(outbox.map((r) => [r.kind, r.id]).sort()).toEqual([
    ['attempt', 'active-a'],
    ['attempt', 'active-b']
  ]);
});
it.each([3_600_000, -3_600_000])(
  'projects the immutable reset boundary into a device clock skewed by %d ms',
  async (offset) => {
    const realNow = Date.parse('2026-12-18T10:00:00.000Z');
    const realReset = realNow - 5_000;
    vi.stubGlobal('performance', { timeOrigin: realNow, now: () => 0 });
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + offset);
    try {
      const localTime = (real: number) => new Date(real + offset).toISOString();
      for (const [id, realCompleted] of [
        ['pre-reset', realReset - 2_000],
        ['post-reset', realReset + 2_000]
      ] as const) {
        const at = localTime(realCompleted);
        const session = {
          schemaVersion: 1,
          id,
          mode: 'practice',
          sourceKind: 'native',
          step: 1,
          status: 'completed',
          accuracy: 0.9,
          startedAt: at,
          completedAt: at,
          occurredAt: at,
          occurredAtSource: 'client_end',
          charWpm: 20,
          effWpm: 12,
          freqHz: 600,
          promptCount: 1,
          completedPromptCount: 1,
          eventIds: []
        };
        await put(dbs[0], OWNED_STORES.sessions, { ...session, ownerKey: owner });
        await put(dbs[0], OWNED_STORES.outbox, {
          ownerKey: owner,
          kind: 'session',
          id,
          payload: session,
          payloadKey: payloadKey(session),
          createdAt: at,
          clockOffsetMs: trainingClockOffset(),
          retryCount: 0
        });
      }
      vi.mocked(apiFetch).mockResolvedValueOnce(
        response(409, 2, {
          resetAt: new Date(realReset).toISOString(),
          serverTime: new Date(realNow).toISOString()
        })
      );
      await expect(requestTrainingData(owner, '/training/changes')).rejects.toThrow();
      expect(getTrainingOwner()).toBe(later);
      // Only the epoch response was needed; mutable page settings were not consulted.
      expect(apiFetch).toHaveBeenCalledTimes(1);
      const sessions = (await rows(dbs[0], OWNED_STORES.sessions)).filter(
        (r) => r.ownerKey !== other && r.id !== 'row'
      );
      expect(sessions.map((r) => r.id)).toEqual(['post-reset']);
      const outbox = (await rows(dbs[0], OWNED_STORES.outbox)).filter(
        (r) => r.ownerKey !== other && r.id !== 'row'
      );
      expect(outbox.map((r) => r.id)).toEqual(['post-reset']);
    } finally {
      nowSpy.mockRestore();
    }
  }
);

it.each([
  'delayed response',
  'clock moved back',
  'clock moved forward',
  'legacy queue',
  'future event',
  'missing metadata',
  'malformed metadata',
  'future reset',
  'later legacy settings stamp'
])('adopts without replaying uncertain work after %s', async (scenario) => {
  const now = Date.parse('2026-12-18T10:00:00Z');
  let elapsed = 0;
  vi.stubGlobal('performance', { timeOrigin: now, now: () => elapsed });
  const offset =
    scenario === 'clock moved back' ? 120000 : scenario === 'clock moved forward' ? -120000 : 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now + elapsed);
  const at = new Date(now - 2000 + offset).toISOString();
  const session = { id: 'offline', status: 'completed', completedAt: at, eventIds: ['a1'] };
  await put(dbs[0], OWNED_STORES.sessions, { ...session, ownerKey: owner });
  await put(dbs[0], OWNED_STORES.attempts, { ownerKey: owner, id: 'a1', sessionId: session.id });
  await put(dbs[0], OWNED_STORES.outbox, {
    ownerKey: owner,
    kind: 'session',
    id: session.id,
    payload: session,
    createdAt: scenario === 'future event' ? new Date(now - 3000).toISOString() : at,
    clockOffsetMs: scenario === 'legacy queue' ? undefined : offset
  });
  await put(dbs[2], 'outbox', { owner, id: 'observation', record: { id: 'observation' } });
  await put(dbs[2], 'meta', { owner, key: 'checkpoint:copy', value: { draft: 'K' } });
  // A downloaded row from a fast peer has no local outbox entry.
  await put(dbs[0], OWNED_STORES.sessions, {
    ownerKey: owner,
    id: 'deleted',
    status: 'completed',
    completedAt: new Date(now + 60000).toISOString()
  });
  vi.mocked(apiFetch).mockImplementationOnce(async () => {
    if (scenario === 'delayed response') elapsed = 6000;
    if (scenario === 'missing metadata')
      return new Response(null, { status: 410, headers: { 'X-Training-Epoch': '2' } });
    const age =
      scenario === 'future reset'
        ? -1000
        : ['later legacy settings stamp', 'clock moved back'].includes(scenario)
          ? 1000
          : 5000;
    return response(409, 2, {
      resetAt: scenario === 'malformed metadata' ? '0' : new Date(now - age).toISOString(),
      serverTime: new Date(now).toISOString()
    });
  });
  await expect(requestTrainingData(owner, '/training/changes')).rejects.toMatchObject({
    name: 'AbortError'
  });
  expect(getTrainingOwner()).toBe(later);
  for (const store of [OWNED_STORES.sessions, OWNED_STORES.attempts, OWNED_STORES.outbox])
    expect((await rows(dbs[0], store)).filter((r) => r.id !== 'row')).toEqual([]);
  const recovery = owner + ':recovery';
  expect(
    (await rows(dbs[0], OWNED_STORES.meta)).filter((r) => r.ownerKey === recovery)
  ).toMatchObject([
    {
      key: 'session:offline',
      value: { session, attempts: [{ id: 'a1' }], pending: [{ payload: session }] }
    }
  ]);
  expect(await rows(dbs[2], 'meta')).toContainEqual(
    expect.objectContaining({ owner: recovery, key: 'observation' })
  );
  expect(await rows(dbs[2], 'meta')).toContainEqual({
    owner: recovery,
    key: 'checkpoint:copy',
    value: { draft: 'K' }
  });
  await clearDeletedAccountData(later);
  await expectOwners([other, 'unclaimed']);
});

it('erases every deleted-account generation, dedicated preferences, and its guest journals', async () => {
  localStorage.setItem(trainingEpochKey(id), '2');
  localStorage.setItem(`${CW_STORAGE_KEYS.lesson}.account:${id}`, '12');
  localStorage.setItem(
    `${CW_STORAGE_KEYS.pageSettingsUpdatedAt}.account:${id}`,
    '2026-01-01T00:00:00Z'
  );
  localStorage.setItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.account:${id}`, 'de');
  localStorage.setItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.account:${id}:2`, 'de');
  localStorage.setItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.account.${id}`, 'de');
  localStorage.setItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.unclaimed`, 'ja');
  await clearDeletedAccountData(later);
  await expectOwners([other, 'unclaimed']);
  expect((await rows(dbs[0], OWNED_STORES.imports)).map((r) => r.id)).toEqual(['b']);
  expect(
    (await rows(dbs[2], 'meta')).filter((r) => r.key.startsWith('import')).map((r) => r.key)
  ).toEqual(['import:b']);
  expect(localStorage.getItem(preference)).toBeNull();
  expect(localStorage.getItem(trainingEpochKey(id))).toBeNull();
  expect(localStorage.getItem(peerPreference)).toBe('theirs');
  expect(localStorage.getItem('theme')).toBe('dark');
  expect(localStorage.getItem(`${CW_STORAGE_KEYS.lesson}.account:${id}`)).toBeNull();
  expect(localStorage.getItem(`${CW_STORAGE_KEYS.pageSettingsUpdatedAt}.account:${id}`)).toBeNull();
  expect(localStorage.getItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.account:${id}`)).toBeNull();
  expect(localStorage.getItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.account:${id}:2`)).toBeNull();
  expect(localStorage.getItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.account.${id}`)).toBeNull();
  expect(localStorage.getItem(`${LOCALE_PREFERENCE_STORAGE_KEY}.unclaimed`)).toBe('ja');
});
