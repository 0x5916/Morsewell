import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { restoreDeviceHistory, type DeviceDatabaseSnapshot } from './domain-recovery';
import { openTrainingDb, reqToPromise } from './training-db';
import { TRAINING_DB_NAME } from './training-schema';
import { LEARNING_EVIDENCE_DB_NAME, openLearningEvidenceDb } from './learning-evidence';

function preferences() {
  const entries = new Map<string, string>();
  return {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => entries.set(k, v)
  };
}
describe('same-browser domain recovery', () => {
  it('preserves ownership, guest checkpoints and unacknowledged uploads, without replay on retry', async () => {
    const factory = new IDBFactory();
    const storage = preferences();
    storage.setItem('theme', 'dark');
    const snapshots: DeviceDatabaseSnapshot[] = [
      {
        name: TRAINING_DB_NAME,
        version: 2,
        stores: {
          meta: [],
          owned_outbox: [{ ownerKey: 'account:ao', kind: 'session', id: 'local' }]
        }
      },
      {
        name: LEARNING_EVIDENCE_DB_NAME,
        version: 1,
        stores: {
          meta: [{ owner: 'unclaimed', key: 'checkpoint:copy', value: { draft: 'S' } }],
          records: [],
          outbox: []
        }
      }
    ];
    const data = {
      snapshots,
      preferences: [
        ['theme', 'light'],
        ['learn.lesson', '4']
      ] as [string, string][]
    };
    expect(await restoreDeviceHistory(data, storage, factory)).toBe(3);
    const training = await openTrainingDb(factory);
    const queue = training.transaction('owned_outbox', 'readwrite').objectStore('owned_outbox');
    const key = ['account:ao', 'session', 'local'];
    expect(await reqToPromise(queue.get(key))).toMatchObject({ ownerKey: 'account:ao' });
    await reqToPromise(queue.delete(key));
    expect(await restoreDeviceHistory(data, storage, factory)).toBe(0);
    expect(
      await reqToPromise(training.transaction('owned_outbox').objectStore('owned_outbox').count())
    ).toBe(0);
    training.close();
    const evidence = await openLearningEvidenceDb(factory);
    expect(
      await reqToPromise(
        evidence.transaction('meta').objectStore('meta').get(['unclaimed', 'checkpoint:copy'])
      )
    ).toMatchObject({ value: { draft: 'S' } });
    evidence.close();
    expect(storage.getItem('theme')).toBe('dark');
    expect(storage.getItem('learn.lesson')).toBe('4');
  });

  it('imports original v1 sessions as unclaimed and refuses conflicting existing records atomically', async () => {
    const factory = new IDBFactory();
    const storage = preferences();
    const db = await openTrainingDb(factory);
    const original = { ownerKey: 'unclaimed', id: 'session', value: 'original' };
    await reqToPromise(
      db.transaction('owned_sessions', 'readwrite').objectStore('owned_sessions').add(original)
    );
    const legacy = (value: string) => ({
      snapshots: [
        {
          name: TRAINING_DB_NAME,
          version: 1,
          stores: { attempts: [], sessions: [{ id: 'other' }, { id: 'session', value }], meta: [] }
        }
      ],
      preferences: []
    });
    await expect(restoreDeviceHistory(legacy('different'), storage, factory)).rejects.toThrow(
      'conflict'
    );
    const sessions = () =>
      reqToPromise(db.transaction('owned_sessions').objectStore('owned_sessions').getAll());
    expect(await sessions()).toEqual([original]);
    await restoreDeviceHistory(legacy('original'), storage, factory);
    expect(await sessions()).toEqual([{ id: 'other', ownerKey: 'unclaimed' }, original]);
    db.close();
  });

  it('handles omitted v1 stores and rejects non-array v1 stores as invalid', async () => {
    const factory = new IDBFactory();
    const storage = preferences();
    expect(
      await restoreDeviceHistory(
        {
          snapshots: [
            {
              name: TRAINING_DB_NAME,
              version: 1,
              stores: { sessions: [{ id: 'only-session' }], meta: [] }
            }
          ],
          preferences: []
        },
        storage,
        factory
      )
    ).toBe(2);
    await expect(
      restoreDeviceHistory(
        {
          snapshots: [
            {
              name: TRAINING_DB_NAME,
              version: 1,
              stores: { sessions: 'corrupt' as unknown as Record<string, unknown>[], meta: [] }
            }
          ],
          preferences: []
        },
        storage,
        factory
      )
    ).rejects.toThrow('invalid');
  });

  it('rejects unrecognized databases and credential keys', async () => {
    const storage = preferences();
    await expect(
      restoreDeviceHistory(
        { snapshots: [], preferences: [['refresh_token', 'fixture']] },
        storage,
        new IDBFactory()
      )
    ).rejects.toThrow('invalid');
    await expect(
      restoreDeviceHistory(
        { snapshots: [{ name: 'unknown', version: 1, stores: {} }], preferences: [] },
        storage,
        new IDBFactory()
      )
    ).rejects.toThrow('invalid');
    expect(storage.getItem('refresh_token')).toBeNull();
  });

  it('restores an absent passage type and rejects a conflicting type for the same result', async () => {
    const factory = new IDBFactory();
    const db = await openTrainingDb(factory);
    const value = {
      ownerKey: 'unclaimed',
      id: 'passage',
      schemaVersion: 1,
      mode: 'practice',
      status: 'completed',
      step: 1,
      accuracy: 0.9,
      charWpm: 20,
      effWpm: 12,
      freqHz: 600,
      promptCount: 1,
      completedPromptCount: 1,
      startedAt: '2026-10-20T00:00:00Z',
      completedAt: '2026-10-20T00:01:00Z'
    };
    const sessions = () =>
      db.transaction('owned_sessions', 'readwrite').objectStore('owned_sessions');
    await reqToPromise(sessions().put(value));
    const restore = (practiceContext: string) =>
      restoreDeviceHistory(
        {
          snapshots: [
            {
              name: TRAINING_DB_NAME,
              version: 2,
              stores: {
                owned_sessions: [{ ...value, practiceContext }],
                meta: []
              }
            }
          ],
          preferences: []
        },
        preferences(),
        factory
      );
    expect(await restore('words')).toBe(1);
    expect(await reqToPromise(sessions().get(['unclaimed', 'passage']))).toMatchObject({
      practiceContext: 'words'
    });
    await expect(restore('callsigns')).rejects.toThrow('conflict');
    db.close();
  });
});

it('copies later offline additions without replaying a previously consumed upload', async () => {
  const factory = new IDBFactory();
  const storage = preferences();
  const pending = {
    ownerKey: 'account:a',
    kind: 'session',
    id: 'first',
    payloadKey: 'original',
    retryCount: 0
  };
  const stores = {
    meta: [],
    owned_outbox: [pending],
    owned_sessions: [{ ownerKey: 'unclaimed', id: 'first' }]
  };
  const data = { snapshots: [{ name: TRAINING_DB_NAME, version: 2, stores }], preferences: [] };
  expect(await restoreDeviceHistory(data, storage, factory)).toBe(2);
  const db = await openTrainingDb(factory);
  await reqToPromise(
    db.transaction('owned_outbox', 'readwrite').objectStore('owned_outbox').clear()
  );
  pending.retryCount++;
  stores.owned_sessions.push({ ownerKey: 'unclaimed', id: 'later' });
  expect(await restoreDeviceHistory(data, storage, factory)).toBe(1);
  expect(
    await reqToPromise(db.transaction('owned_outbox').objectStore('owned_outbox').count())
  ).toBe(0);
  db.close();
});

it('checks ownership across databases before writing any history', async () => {
  const factory = new IDBFactory();
  const storage = preferences();
  const db = await openLearningEvidenceDb(factory);
  const current = { owner: 'unclaimed', key: 'import-owner', value: 'account:current' };
  await reqToPromise(db.transaction('meta', 'readwrite').objectStore('meta').add(current));
  const snapshots: DeviceDatabaseSnapshot[] = [
    {
      name: TRAINING_DB_NAME,
      version: 2,
      stores: { meta: [], owned_sessions: [{ ownerKey: 'unclaimed', id: 'legacy' }] }
    },
    {
      name: LEARNING_EVIDENCE_DB_NAME,
      version: 1,
      stores: { meta: [], records: [{ owner: 'unclaimed', id: 'unassigned' }], outbox: [] }
    }
  ];
  await expect(
    restoreDeviceHistory({ snapshots, preferences: [] }, storage, factory)
  ).rejects.toThrow('conflict');
  const training = await openTrainingDb(factory);
  expect(
    await reqToPromise(training.transaction('owned_sessions').objectStore('owned_sessions').count())
  ).toBe(0);
  await reqToPromise(
    db.transaction('meta', 'readwrite').objectStore('meta').delete(['unclaimed', 'import-owner'])
  );
  expect(await restoreDeviceHistory({ snapshots, preferences: [] }, storage, factory)).toBe(2);
  db.close();
  training.close();
});

it('does not import the source ledger’s synchronization metadata', async () => {
  const factory = new IDBFactory();
  const db = await openLearningEvidenceDb(factory);
  const snapshots: DeviceDatabaseSnapshot[] = [
    {
      name: LEARNING_EVIDENCE_DB_NAME,
      version: 1,
      stores: {
        meta: [
          { owner: 'unclaimed', key: 'sync:completed', value: '2026-10-01T00:00:00.000Z' },
          { owner: 'unclaimed', key: 'sync:adopted', value: '2026-10-01T00:00:00.000Z' },
          { owner: 'unclaimed', key: 'sync:records', value: 3 },
          { owner: 'unclaimed', key: 'cursor', value: 'c1' },
          { owner: 'unclaimed', key: 'checkpoint:copy', value: { draft: 'S' } }
        ],
        records: [],
        outbox: []
      }
    }
  ];
  await restoreDeviceHistory({ snapshots, preferences: [] }, preferences(), factory);
  const keys = (
    await reqToPromise<{ key: string }[]>(db.transaction('meta').objectStore('meta').getAll())
  )
    .map((row) => row.key)
    .sort();
  expect(keys).toContain('checkpoint:copy');
  expect(keys.filter((key) => key.startsWith('sync:'))).toEqual([]);
  expect(keys).not.toContain('cursor');
  db.close();
});

it('does not let per-device content revisions abort the whole recovery', async () => {
  const factory = new IDBFactory();
  const destination = await openLearningEvidenceDb(factory);
  await reqToPromise(
    destination
      .transaction('meta', 'readwrite')
      .objectStore('meta')
      .put({ owner: 'unclaimed', key: 'content:revision', value: 5 })
  );
  destination.close();
  const snapshots: DeviceDatabaseSnapshot[] = [
    {
      name: LEARNING_EVIDENCE_DB_NAME,
      version: 1,
      stores: {
        meta: [
          { owner: 'unclaimed', key: 'content:revision', value: 2 },
          { owner: 'unclaimed', key: 'checkpoint:copy', value: { draft: 'S' } }
        ],
        records: [],
        outbox: []
      }
    }
  ];
  // The differing source counter is projection bookkeeping, not a record
  // conflict: recovery merges the payload and keeps the destination counter.
  await expect(
    restoreDeviceHistory({ snapshots, preferences: [] }, preferences(), factory)
  ).resolves.toBe(1);
  const evidence = await openLearningEvidenceDb(factory);
  expect(
    await reqToPromise(
      evidence.transaction('meta').objectStore('meta').get(['unclaimed', 'content:revision'])
    )
  ).toMatchObject({ value: 5 });
  expect(
    await reqToPromise(
      evidence.transaction('meta').objectStore('meta').get(['unclaimed', 'checkpoint:copy'])
    )
  ).toMatchObject({ value: { draft: 'S' } });
  evidence.close();
});

it('accepts the same synchronized evidence with another local capture order', async () => {
  const factory = new IDBFactory();
  const db = await openLearningEvidenceDb(factory);
  const record = {
    id: 'observation',
    kind: 'observation',
    policy_version: 'learning-policy-1.0',
    recorded_at: '2026-10-10T12:00:00Z'
  };
  const row = { owner: 'account:a', id: record.id, record, order: 1, processId: 'source' };
  const existing = { ...row, order: 3, processId: 'destination' };
  await reqToPromise(db.transaction('records', 'readwrite').objectStore('records').add(existing));
  await restoreDeviceHistory(
    {
      snapshots: [
        {
          name: LEARNING_EVIDENCE_DB_NAME,
          version: 1,
          stores: { meta: [], records: [row], outbox: [] }
        }
      ],
      preferences: []
    },
    preferences(),
    factory
  );
  expect(await reqToPromise(db.transaction('records').objectStore('records').getAll())).toEqual([
    existing
  ]);
  db.close();
});
