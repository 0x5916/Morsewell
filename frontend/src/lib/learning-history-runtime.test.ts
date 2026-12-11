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

function slowChanges(delay = 60) {
  auth.request.mockImplementation((path: string) =>
    path.endsWith('/batch')
      ? batchOk()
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

    slowChanges();
    window.dispatchEvent(new Event('focus'));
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
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(sync.learningSyncState.error).toBeTruthy());
    const snapshot = await view.loadOwnerLearningSnapshot('account:a');
    expect(snapshot.historyStatus).toBe('ready');
    expect(snapshot.recommendation.primary.reason).toBe('calibrate');
    expect(sync.learningSyncFreshness('account:a').freshness).toBe('error');
  });

  it('does not treat a local evidence write as incomplete history', async () => {
    await completedLedger();
    slowChanges();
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
