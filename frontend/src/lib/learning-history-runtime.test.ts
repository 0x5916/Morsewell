import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { EvidenceRecord } from './data/learning-evidence';

const auth = vi.hoisted(() => ({
  id: 'a' as string | null,
  generation: 1,
  listeners: new Set<() => void>(),
  request: vi.fn()
}));
const recovery = vi.hoisted(() => {
  let gate: Promise<void> | null = null;
  let release: (() => void) | null = null;
  let calls = 0;
  return {
    defer() {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    release() {
      release?.();
      release = null;
      gate = null;
    },
    reset() {
      release?.();
      release = null;
      gate = null;
      calls = 0;
    },
    run() {
      calls += 1;
      return gate ?? Promise.resolve();
    },
    get calls() {
      return calls;
    }
  };
});
vi.mock('./learning-evidence/recovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./learning-evidence/recovery')>();
  return { ...actual, recoverInterruptedEvidence: () => recovery.run() };
});
vi.mock('./auth', () => ({
  getAuthAccountId: () => auth.id,
  getAuthSession: () => ({ generation: auth.generation }),
  isAuthSessionCurrent: (s: { generation: number }) => s.generation === auth.generation,
  apiFetch: (...args: unknown[]) => auth.request(...args),
  user: {
    subscribe(fn: () => void) {
      auth.listeners.add(fn);
      fn();
      return () => auth.listeners.delete(fn);
    }
  }
}));

type SyncModule = typeof import('./learning-sync.svelte');
type ViewModule = typeof import('./learning-view.svelte');
let sync: SyncModule;
let view: ViewModule;
let dispose: (() => void) | undefined;

const success = () => Response.json({ changes: [], has_more: false, next_cursor: 'cp' });
const batchOk = () => Response.json({ acknowledged_ids: [], rejected_records: [] });

function acknowledgeBatch(init?: RequestInit): Response {
  try {
    const body = JSON.parse(String(init?.body ?? '{}')) as { records?: { id: string }[] };
    return Response.json({
      acknowledged_ids: (body.records ?? []).map((record) => record.id),
      rejected_records: []
    });
  } catch {
    return batchOk();
  }
}

function slowChanges(delay = 60) {
  auth.request.mockImplementation((path: string, init?: RequestInit) =>
    path.endsWith('/batch')
      ? acknowledgeBatch(init)
      : new Promise<Response>((resolve) => setTimeout(() => resolve(success()), delay))
  );
}

async function mount() {
  dispose = sync.initializeLearningSync();
}

async function completedLedger() {
  await mount();
  await vi.waitFor(() => expect(sync.learningSyncState.synced).toBe(true));
  await vi.waitFor(async () => {
    const state = await readHistoryState('account:a');
    expect(state.initialSyncCompletedAt).not.toBeNull();
  });
}

async function readHistoryState(owner: string) {
  const { openLearningEvidenceDb, createLearningEvidenceRepository } =
    await import('./data/learning-evidence');
  const db = await openLearningEvidenceDb(window.indexedDB);
  try {
    return await createLearningEvidenceRepository(db, owner).getHistoryState();
  } finally {
    db.close();
  }
}

async function appendLocalPlan(owner = 'account:a') {
  const { openLearningEvidenceDb, createLearningEvidenceRepository } =
    await import('./data/learning-evidence');
  const db = await openLearningEvidenceDb(window.indexedDB);
  try {
    const repository = createLearningEvidenceRepository(db, owner);
    await repository.append([
      {
        id: 'plan-local',
        kind: 'plan',
        policy_version: 'learning-policy-1.0',
        recorded_at: new Date().toISOString(),
        session_id: 's-local'
      }
    ]);
  } finally {
    db.close();
  }
}

const milestone = (id: string, character: string): EvidenceRecord => ({
  id,
  kind: 'milestone',
  policy_version: 'learning-policy-1.0',
  recorded_at: '2026-10-01T00:00:00.000Z',
  awarded_at: '2026-10-01T00:00:00.000Z',
  character,
  milestone_kind: 'proficiency',
  check_ids: [`${id}-a`, `${id}-b`],
  profile: {
    id: 'single-character-clean-open-20',
    task: 'single-character',
    char_wpm: 20,
    audio_condition: 'clean',
    response_support: 'open'
  }
});

beforeEach(async () => {
  vi.resetModules();
  auth.id = 'a';
  auth.generation++;
  auth.listeners.clear();
  auth.request.mockReset();
  auth.request.mockImplementation(async (path: string) =>
    path.endsWith('/batch') ? batchOk() : success()
  );
  recovery.reset();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { indexedDB: new IDBFactory() }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('BroadcastChannel', undefined);
  sync = await import('./learning-sync.svelte');
  view = await import('./learning-view.svelte');
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.unstubAllGlobals();
});

describe('history completeness is independent of synchronization activity', () => {
  it('keeps a completed ledger ready and the recommendation stable while a sync is in flight', async () => {
    await completedLedger();
    const before = await view.loadOwnerLearningSnapshot('account:a');
    expect(before.historyStatus).toBe('ready');
    expect(before.coverage).toBe('complete');
    expect(before.recommendation.primary.reason).toBe('calibrate');

    slowChanges(200);
    void sync.syncLearningNow({ force: true, reason: 'test' });
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(true));

    const during = await view.loadOwnerLearningSnapshot('account:a');
    expect(during.historyStatus).toBe('ready');
    expect(during.coverage).toBe('complete');
    expect(during.recommendation.primary.reason).toBe('calibrate');
    expect(during.recommendation).toEqual(before.recommendation);

    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
    const after = await view.loadOwnerLearningSnapshot('account:a');
    expect(after.historyStatus).toBe('ready');
    expect(after.recommendation.primary.reason).toBe('calibrate');
  });

  it('keeps a completed ledger ready when a background sync fails', async () => {
    await completedLedger();
    auth.request.mockImplementation(async (path: string) =>
      path.endsWith('/batch')
        ? batchOk()
        : Response.json({ code: 'LEARNING_SYNC_FAILED' }, { status: 500 })
    );
    void sync.syncLearningNow({ force: true, reason: 'test' });
    await vi.waitFor(() => expect(sync.learningSyncState.error).toBeTruthy());
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyStatus).toBe('ready');
    expect(snapshot.recommendation.primary.reason).toBe('calibrate');
    expect(sync.learningSyncFreshness('account:a').freshness).toBe('error');
  });

  it('does not treat a local evidence write as incomplete history', async () => {
    await completedLedger();
    slowChanges(200);
    await appendLocalPlan();
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(true));
    const during = await view.loadOwnerLearningSnapshot('account:a');
    expect(during.historyStatus).toBe('ready');
    expect(during.coverage).toBe('complete');
    expect(during.recommendation.primary.reason).not.toBe('load-history');
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
  });

  it('stays ready across focus, visibility and online events', async () => {
    await completedLedger();
    slowChanges(80);
    for (const event of ['focus', 'visibilitychange', 'online']) {
      window.dispatchEvent(new Event(event));
      const snapshot = await view.loadOwnerLearningSnapshot('account:a');
      expect(snapshot.historyStatus).toBe('ready');
      expect(snapshot.recommendation.primary.reason).toBe('calibrate');
    }
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
  });

  it('stays ready offline while reporting offline freshness', async () => {
    await completedLedger();
    vi.stubGlobal('navigator', { onLine: false });
    window.dispatchEvent(new Event('offline'));
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyStatus).toBe('ready');
    expect(sync.learningSyncFreshness('account:a').freshness).toBe('offline');
  });
});

describe('completion metadata is committed with the data it describes', () => {
  it('never adopts a partially applied download as legacy history', async () => {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      // A protocol page applied before any projection must consume the one-time
      // legacy-adoption read, otherwise an interrupted download looks like a
      // pre-marker ledger on the next document.
      await repository.applyPage(
        [{ revision: '1', kind: 'milestone', record: milestone('remote', 'K') }],
        'cp',
        null
      );
    } finally {
      db.close();
    }
    sync.learningSyncState.initialized = true;
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyCompleteness).toBe('partial');
    expect(snapshot.historyStatus).toBe('incomplete');
    expect((await readHistoryState('account:a')).adoptedLegacy).toBe(false);
  });

  it('marks completeness when the changes feed is drained, even if a later upload retry fails', async () => {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      await repository.getHistoryState();
      await repository.applyPage([], 'cp', null, true);
    } finally {
      db.close();
    }
    const state = await readHistoryState('account:a');
    expect(state.initialSyncCompletedAt).not.toBeNull();
    sync.learningSyncState.initialized = true;
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyCompleteness).toBe('complete');
    expect(snapshot.historyStatus).toBe('ready');
  });

  it('invalidates the completion marker when the server requires a full re-download', async () => {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      await repository.getHistoryState();
      await repository.applyPage(
        [{ revision: '1', kind: 'milestone', record: milestone('remote', 'K') }],
        'cp',
        null,
        true
      );
      expect((await repository.getHistoryState()).initialSyncCompletedAt).not.toBeNull();
      await repository.resetCursor('cp');
      const reset = await repository.getHistoryState();
      expect(reset.initialSyncCompletedAt).toBeNull();
      expect(reset.lastSyncedAt).toBeNull();
    } finally {
      db.close();
    }
  });
});

describe('unknown and genuinely incomplete history', () => {
  it('renders unknown initialization as initializing, never incomplete', async () => {
    recovery.defer();
    await mount();
    await vi.waitFor(() => expect(sync.learningSyncState.owner).toBe('account:a'));
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyStatus).toBe('initializing');
    expect(snapshot.historyStatus).not.toBe('incomplete');
    expect(snapshot.historyCompleteness).toBe('unknown');
    recovery.release();
  });

  it('reports unknown history as unavailable when it cannot be loaded', async () => {
    auth.request.mockImplementation(async () =>
      Response.json({ code: 'NOT_FOUND' }, { status: 404 })
    );
    await mount();
    await vi.waitFor(() => expect(sync.learningSyncState.unavailable).toBe(true));
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyStatus).toBe('unavailable');
    expect(snapshot.historyStatus).not.toBe('incomplete');
  });

  it('keeps genuinely incomplete history in recovery', async () => {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      // Consume the ledger-global migration marker so this is a new-protocol
      // interrupted download, not a legacy adoption.
      await repository.getHistoryState();
      await repository.applyPage(
        [{ revision: '1', kind: 'milestone', record: milestone('remote', 'K') }],
        'cp',
        null
      );
    } finally {
      db.close();
    }
    sync.learningSyncState.initialized = true;
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyCompleteness).toBe('partial');
    expect(snapshot.historyStatus).toBe('incomplete');
    expect(snapshot.recommendation.primary.reason).toBe('load-history');
  });
});

describe('new device and account switching', () => {
  it('initializes a new device then becomes ready, and a reload starts ready', async () => {
    recovery.defer();
    await mount();
    await vi.waitFor(() => expect(sync.learningSyncState.owner).toBe('account:a'));
    expect((await view.loadOwnerLearningSnapshot('account:a')).historyStatus).toBe('initializing');
    recovery.release();
    await vi.waitFor(() => expect(sync.learningSyncState.synced).toBe(true));
    const settled = await view.loadOwnerLearningSnapshot('account:a');
    expect(settled.historyCompleteness).toBe('complete');
    expect(settled.historyStatus).toBe('ready');

    // Reload: a fresh module graph must trust the persisted completion marker
    // before the new network round-trip finishes.
    dispose?.();
    dispose = undefined;
    vi.resetModules();
    recovery.defer();
    sync = await import('./learning-sync.svelte');
    view = await import('./learning-view.svelte');
    await mount();
    await vi.waitFor(() => expect(sync.learningSyncState.owner).toBe('account:a'));
    const reloaded = await view.loadOwnerLearningSnapshot('account:a');
    expect(reloaded.historyStatus).toBe('ready');
    expect(reloaded.historyCompleteness).toBe('complete');
    recovery.release();
  });

  it('never reuses another account’s completeness or evidence', async () => {
    await completedLedger();
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      await repository.applyPage(
        [{ revision: '1', kind: 'milestone', record: milestone('claim-a', 'K') }],
        'cp-a',
        'cp'
      );
    } finally {
      db.close();
    }
    const accountA = await view.loadOwnerLearningSnapshot('account:a');
    expect(accountA.historyStatus).toBe('ready');
    expect(accountA.characters.find((item) => item.character === 'K')?.proficiency?.claimId).toBe(
      'claim-a'
    );

    slowChanges(120);
    auth.id = 'b';
    auth.generation++;
    for (const listener of auth.listeners) listener();
    await vi.waitFor(() => expect(sync.learningSyncState.owner).toBe('account:b'));
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(true));

    const accountB = await view.loadOwnerLearningSnapshot('account:b');
    expect(accountB.historyStatus).toBe('initializing');
    expect(accountB.knownCharacters).toEqual([]);
    expect(accountB.characters.find((item) => item.character === 'K')?.proficiency).toBeNull();
    expect((await readHistoryState('account:a')).initialSyncCompletedAt).not.toBeNull();
    expect((await readHistoryState('account:b')).initialSyncCompletedAt).toBeNull();
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
    await vi.waitFor(async () =>
      expect((await readHistoryState('account:b')).initialSyncCompletedAt).not.toBeNull()
    );
  });
});

describe('learning-policy guarantees are preserved', () => {
  it('keeps verified milestones and provisional/verified semantics unchanged', async () => {
    const { projectLearningSnapshot, activeLearningProfile } =
      await import('./data/learning-snapshot');
    const options = {
      ownerKey: 'account:learner',
      profile: activeLearningProfile(20),
      knownCharacters: ['K', 'M']
    };
    const complete = projectLearningSnapshot([milestone('claim', 'K')], {
      ...options,
      coverage: 'complete'
    });
    const local = projectLearningSnapshot([milestone('claim', 'K')], {
      ...options,
      historyCompleteness: 'local'
    });
    const partial = projectLearningSnapshot([milestone('claim', 'K')], {
      ...options,
      coverage: 'partial'
    });
    const proficiency = (snapshot: typeof complete) =>
      snapshot.characters.find((item) => item.character === 'K')?.proficiency ?? null;
    expect(proficiency(complete)?.status).toBe('verified');
    expect(proficiency(local)?.status).toBe('verified');
    // Persisted (server-verified) milestones are historical truth and survive
    // an incomplete sync window; only locally computed candidate awards are
    // withheld while evidence is genuinely incomplete (covered by the policy
    // uncertainty tests).
    expect(proficiency(partial)?.status).toBe('verified');
    expect(local.frontierStep).toBe(complete.frontierStep);
    expect(local.knownCharacters).toEqual(complete.knownCharacters);
    expect(local.recommendation).toEqual(complete.recommendation);
  });

  it('keeps provisional (candidate) awards provisional when local history is usable', async () => {
    const { projectLearningSnapshot, activeLearningProfile } =
      await import('./data/learning-snapshot');
    // A local plan alone cannot establish proficiency; the snapshot must not
    // invent awards while local history is usable but unverified.
    const snapshot = projectLearningSnapshot(
      [
        {
          id: 'plan',
          kind: 'plan',
          policy_version: 'learning-policy-1.0',
          recorded_at: '2026-10-01T00:00:00.000Z',
          session_id: 's'
        }
      ],
      {
        ownerKey: 'account:learner',
        profile: activeLearningProfile(20),
        knownCharacters: ['K', 'M'],
        historyCompleteness: 'local'
      }
    );
    expect(snapshot.characters.every((item) => item.proficiency === null)).toBe(true);
    expect(snapshot.coverage).toBe('complete');
    expect(snapshot.historyStatus).toBe('ready');
  });
});

describe('legacy ledger adoption', () => {
  async function seedLegacyLedger(owner = 'account:a') {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, owner);
      await repository.append([
        {
          id: 'legacy-plan',
          kind: 'plan',
          policy_version: 'learning-policy-1.0',
          recorded_at: '2026-10-01T00:00:00.000Z',
          session_id: 'legacy-session'
        }
      ]);
      // Pre-marker clients persisted the download cursor without any history
      // state metadata; write it directly to reproduce that ledger shape.
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({ owner, key: 'cursor', value: 'legacy-cursor' });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  it('adopts a pre-marker ledger once, regardless of history-state read order', async () => {
    await seedLegacyLedger();
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      // A generic history-state read must not consume the one-time migration.
      const plain = await createLearningEvidenceRepository(db, 'account:a').getHistoryState();
      expect(plain.firstRead).toBe(true);
      expect(plain.adoptedLegacy).toBe(false);
    } finally {
      db.close();
    }
    const first = await view.loadOwnerLearningSnapshot('account:a');
    expect(first.historyCompleteness).toBe('local');
    expect(first.historyStatus).toBe('ready');
    expect(first.coverage).toBe('complete');
    const state = await readHistoryState('account:a');
    expect(state.adoptedLegacy).toBe(true);
    expect(state.initialSyncCompletedAt).toBeNull();
    // A reload reuses the persisted adoption without re-reading as incomplete.
    const reloaded = await view.loadOwnerLearningSnapshot('account:a');
    expect(reloaded.historyCompleteness).toBe('local');
    expect(reloaded.historyStatus).toBe('ready');
  });

  it('adopts a cursor-only pre-marker ledger as ready local history', async () => {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({
          owner: 'account:a',
          key: 'cursor',
          value: 'legacy-cursor'
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      await createLearningEvidenceRepository(db, 'account:a').getHistoryState();
    } finally {
      db.close();
    }
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyCompleteness).toBe('local');
    expect(snapshot.historyStatus).toBe('ready');
    expect(snapshot.knownCharacters).toEqual([]);
  });
});

describe('completion metadata repair', () => {
  it('repairs a corrupt completion marker on the next drained sync round', async () => {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      await repository.append([
        {
          id: 'local-plan',
          kind: 'plan',
          policy_version: 'learning-policy-1.0',
          recorded_at: '2026-10-01T00:00:00.000Z',
          session_id: 's'
        }
      ]);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({
          owner: 'account:a',
          key: 'sync:completed',
          value: 'not-a-timestamp'
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      const corrupt = await repository.getHistoryState();
      expect(corrupt.completedMarkerInvalid).toBe(true);
      // A drained download page commits a valid marker atomically.
      await repository.applyPage([], 'cp', null, true);
      const repaired = await repository.getHistoryState();
      expect(repaired.completedMarkerInvalid).toBe(false);
      expect(repaired.initialSyncCompletedAt).not.toBeNull();
    } finally {
      db.close();
    }
    sync.learningSyncState.initialized = true;
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyCompleteness).toBe('complete');
    expect(snapshot.historyStatus).toBe('ready');
    expect(snapshot.historyStatus).not.toBe('incomplete');
  });
});

describe('missing-record recovery through the sync runtime', () => {
  it('re-downloads from scratch and restores a ledger whose records were deleted', async () => {
    await mount();
    await vi.waitFor(() => expect(sync.learningSyncState.synced).toBe(true));
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const remote = [milestone('remote-k', 'K'), milestone('remote-m', 'M')];
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      await repository.applyPage(
        remote.map((record, index) => ({
          revision: String(index + 1),
          kind: record.kind,
          record
        })),
        'cp-2',
        await repository.getCursor(),
        true
      );
      // Delete only the record rows; the completion metadata and cursor remain.
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        const store = tx.objectStore('records');
        const keys = store.index('owner').getAllKeys('account:a');
        keys.onsuccess = () => keys.result.forEach((key) => store.delete(key));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
    expect((await readHistoryState('account:a')).recordCount).toBe(0);

    const paths: string[] = [];
    auth.request.mockImplementation(async (path: string) => {
      paths.push(path);
      if (path.endsWith('/batch')) return batchOk();
      return Response.json({
        changes: remote.map((record, index) => ({
          revision: String(index + 1),
          kind: record.kind,
          record
        })),
        next_cursor: 'cp-9',
        has_more: false
      });
    });
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(async () => expect((await readHistoryState('account:a')).recordCount).toBe(2));
    await vi.waitFor(() => expect(sync.learningSyncState.synced).toBe(true));
    const state = await readHistoryState('account:a');
    expect(state.initialSyncCompletedAt).not.toBeNull();
    expect(state.completedRecordCount).toBe(2);
    expect(
      paths.filter((path) => path.includes('/changes')).some((path) => !path.includes('cursor='))
    ).toBe(true);
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyCompleteness).toBe('complete');
    expect(snapshot.historyStatus).toBe('ready');
  });
});

describe('Phase 3 synchronization coordination', () => {
  it('skips startup discovery when the last successful round is fresh and nothing is pending', async () => {
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      const repository = createLearningEvidenceRepository(db, 'account:a');
      await repository.getHistoryState({ claimLegacyAdoption: true });
      await repository.applyPage([], 'cp', null, true);
    } finally {
      db.close();
    }
    await mount();
    await vi.waitFor(() => expect(sync.learningSyncState.synced).toBe(true));
    expect(auth.request).not.toHaveBeenCalled();
    expect(sync.learningSyncDiagnostics().skippedFresh).toBeGreaterThan(0);
  });

  it('coalesces a wake storm into at most one automatic round and no extra content publications', async () => {
    await completedLedger();
    const before = sync.learningSyncDiagnostics();
    auth.request.mockClear();
    for (let index = 0; index < 10; index += 1) {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = sync.learningSyncDiagnostics();
    expect(after.coalescedTriggers).toBeGreaterThan(0);
    expect(after.networkRounds - before.networkRounds).toBeLessThanOrEqual(1);
    expect(after.contentPublications).toBe(before.contentPublications);
  });

  it('does not bump the content data version for a no-op synchronization round', async () => {
    await completedLedger();
    const before = sync.learningSyncState.dataVersion;
    await sync.syncLearningNow({ force: true, reason: 'test' });
    expect(sync.learningSyncState.dataVersion).toBe(before);
  });

  it('does not bump the content data version for duplicate remote records', async () => {
    await completedLedger();
    const remote: EvidenceRecord = {
      id: 'remote-dup',
      kind: 'plan',
      policy_version: 'learning-policy-1.0',
      recorded_at: '2026-11-01T00:00:00.000Z',
      session_id: 's-dup'
    };
    auth.request.mockImplementation(async (path: string) => {
      if (path.endsWith('/batch')) return acknowledgeBatch();
      return Response.json({
        changes: [{ revision: '1', kind: remote.kind, record: remote }],
        next_cursor: 'cp-dup',
        has_more: false
      });
    });
    await sync.syncLearningNow({ force: true, reason: 'test' });
    await vi.waitFor(() => expect(sync.learningSyncState.synced).toBe(true));
    const afterFirst = sync.learningSyncState.dataVersion;
    await sync.syncLearningNow({ force: true, reason: 'test' });
    expect(sync.learningSyncState.dataVersion).toBe(afterFirst);
  });

  it('bumps the content data version exactly once for one local evidence write', async () => {
    await completedLedger();
    const before = sync.learningSyncState.dataVersion;
    await appendLocalPlan();
    await vi.waitFor(() => expect(sync.learningSyncState.dataVersion).toBe(before + 1));
  });

  it('treats outbox acknowledgement as bookkeeping, not content', async () => {
    await completedLedger();
    const before = sync.learningSyncState.dataVersion;
    const { openLearningEvidenceDb, createLearningEvidenceRepository } =
      await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      await createLearningEvidenceRepository(db, 'account:a').acknowledge(['unknown-id']);
    } finally {
      db.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sync.learningSyncState.dataVersion).toBe(before);
  });
});

describe('writes during an active round', () => {
  it('eventually uploads a local write that arrives while a round is running', async () => {
    await completedLedger();
    slowChanges(200);
    const uploaded: string[] = [];
    const base = auth.request.getMockImplementation()!;
    auth.request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith('/batch')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { records?: { id: string }[] };
        uploaded.push(...(body.records ?? []).map((record) => record.id));
        return acknowledgeBatch(init);
      }
      return base(path, init);
    });
    const round = sync.syncLearningNow({ force: true, reason: 'test' });
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(true));
    await appendLocalPlan('account:a');
    await round;
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
    await vi.waitFor(() => expect(sync.learningSyncState.pending).toBe(0));
    expect(uploaded).toContain('plan-local');
  });
});

async function agePersistedLastSync(ageMs: number, owner = 'account:a') {
  const { openLearningEvidenceDb } = await import('./data/learning-evidence');
  const db = await openLearningEvidenceDb(window.indexedDB);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({
        owner,
        key: 'sync:last',
        value: new Date(Date.now() - ageMs).toISOString()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const remotePlan = (id: string): EvidenceRecord => ({
  id,
  kind: 'plan',
  policy_version: 'learning-policy-1.0',
  recorded_at: '2026-11-01T00:00:00.000Z',
  session_id: `s-${id}`
});

describe('freshness discovery and exercised failures', () => {
  it('skips focus inside the freshness window and discovers remote changes after it', async () => {
    await completedLedger();
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
    const calls = auth.request.mock.calls.length;
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(auth.request.mock.calls.length).toBe(calls);

    await agePersistedLastSync(2 * 60_000);
    const remote = remotePlan('remote-after-window');
    auth.request.mockImplementation((path: string, init?: RequestInit) =>
      path.endsWith('/batch')
        ? acknowledgeBatch(init)
        : Promise.resolve(
            Response.json({
              changes: [{ revision: '1', kind: remote.kind, record: remote }],
              has_more: false,
              next_cursor: 'cp-remote'
            })
          )
    );
    await sync.syncLearningNow({ reason: 'test' });
    await vi.waitFor(async () => expect((await readHistoryState('account:a')).recordCount).toBe(1));
    expect(sync.learningSyncState.dataVersion).toBeGreaterThan(0);
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.hasProspectiveEvidence).toBe(true);
  });

  it('an eligible empty response performs a network round without a content projection', async () => {
    await completedLedger();
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
    const before = sync.learningSyncState.dataVersion;
    await agePersistedLastSync(2 * 60_000);
    const calls = auth.request.mock.calls.length;
    auth.request.mockImplementation((path: string, init?: RequestInit) =>
      path.endsWith('/batch') ? acknowledgeBatch(init) : Promise.resolve(success())
    );
    await sync.syncLearningNow({ reason: 'test' });
    expect(auth.request.mock.calls.length).toBeGreaterThan(calls);
    expect(sync.learningSyncState.dataVersion).toBe(before);
  });

  it('actually exercises a 503 failure, keeps content ready and recovers on retry', async () => {
    await completedLedger();
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
    let failuresReached = 0;
    auth.request.mockImplementation((path: string, init?: RequestInit) => {
      if (path.endsWith('/batch')) return acknowledgeBatch(init);
      failuresReached += 1;
      return Response.json({ code: 'SERVICE_UNAVAILABLE' }, { status: 503 });
    });
    await sync.syncLearningNow({ force: true, reason: 'test' });
    expect(failuresReached).toBeGreaterThan(0);
    expect(sync.learningSyncState.error).toBe('SERVICE_UNAVAILABLE');
    expect(sync.learningSyncState.unavailable).toBe(false);
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyStatus).toBe('ready');
    expect(snapshot.recommendation.primary.reason).not.toBe('load-history');

    auth.request.mockImplementation((path: string, init?: RequestInit) =>
      path.endsWith('/batch') ? acknowledgeBatch(init) : Promise.resolve(success())
    );
    await sync.syncLearningNow({ force: true, reason: 'retry' });
    expect(sync.learningSyncState.error).toBeNull();
    expect(sync.learningSyncState.synced).toBe(true);
  });

  it('covers a 300 ms delayed unchanged round and a changed round', async () => {
    await completedLedger();
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(false));
    const before = sync.learningSyncState.dataVersion;
    auth.request.mockImplementation((path: string, init?: RequestInit) =>
      path.endsWith('/batch')
        ? acknowledgeBatch(init)
        : new Promise<Response>((resolve) => setTimeout(() => resolve(success()), 300))
    );
    const unchanged = sync.syncLearningNow({ force: true, reason: 'test' });
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(true));
    await unchanged;
    expect(sync.learningSyncState.dataVersion).toBe(before);

    const remote = remotePlan('delayed-remote');
    auth.request.mockImplementation((path: string, init?: RequestInit) =>
      path.endsWith('/batch')
        ? acknowledgeBatch(init)
        : new Promise<Response>((resolve) =>
            setTimeout(
              () =>
                resolve(
                  Response.json({
                    changes: [{ revision: '1', kind: remote.kind, record: remote }],
                    has_more: false,
                    next_cursor: 'cp-delayed'
                  })
                ),
              300
            )
          )
    );
    const changed = sync.syncLearningNow({ force: true, reason: 'test' });
    await vi.waitFor(() => expect(sync.learningSyncState.syncing).toBe(true));
    await changed;
    await vi.waitFor(async () => expect((await readHistoryState('account:a')).recordCount).toBe(1));
    expect(sync.learningSyncState.dataVersion).toBe(before + 1);
  });
});
