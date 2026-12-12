import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { EvidenceRecord } from './data/learning-evidence';
import type { AttemptEvent } from './training/v2/types';

const auth = vi.hoisted(() => ({
  id: 'a' as string | null,
  generation: 1,
  blocked: false,
  listeners: new Set<() => void>()
}));
vi.mock('./auth', () => ({
  getAuthAccountId: () => auth.id,
  getAuthSession: () => ({ generation: auth.generation, username: auth.id }),
  isAuthSessionCurrent: (session: { generation: number }) => session.generation === auth.generation,
  isAuthStorageBlocked: () => auth.blocked,
  initAuth: vi.fn(),
  apiFetch: vi.fn(),
  user: {
    subscribe(fn: () => void) {
      auth.listeners.add(fn);
      fn();
      return () => auth.listeners.delete(fn);
    }
  }
}));

type StateModule = typeof import('./learning-data-state.svelte');
type EvidenceModule = typeof import('./data/learning-evidence');
type SyncModule = typeof import('./learning-sync.svelte');
type EventsModule = typeof import('./data/training-data-events');

let state: StateModule;
let evidence: EvidenceModule;
let sync: SyncModule;
let events: EventsModule;
let dispose: (() => void) | undefined;

const OWNER_A = 'account:a';
const OWNER_B = 'account:b';

const localPlan = (id: string, session = `s-${id}`): EvidenceRecord => ({
  id,
  kind: 'plan',
  policy_version: 'learning-policy-1.0',
  recorded_at: '2026-11-01T00:00:00.000Z',
  session_id: session
});
const milestone = (id: string, character = 'K'): EvidenceRecord => ({
  id,
  kind: 'milestone',
  policy_version: 'learning-policy-1.0',
  recorded_at: '2026-11-01T00:00:00.000Z',
  awarded_at: '2026-11-01T00:00:00.000Z',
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

async function withRepository<T>(
  owner: string,
  fn: (repository: ReturnType<EvidenceModule['createLearningEvidenceRepository']>) => Promise<T>
): Promise<T> {
  const db = await evidence.openLearningEvidenceDb(window.indexedDB);
  try {
    return await fn(evidence.createLearningEvidenceRepository(db, owner));
  } finally {
    db.close();
  }
}

/** Seed a ledger that has completed a full sync round. */
async function seedSyncedLedger(
  owner = OWNER_A,
  records: EvidenceRecord[] = [milestone('claim-a')]
) {
  await withRepository(owner, async (repository) => {
    await repository.getHistoryState(); // consume the one-time migration read
    const local = records.filter((record) => record.kind !== 'milestone');
    if (local.length) await repository.append(local);
    const remote = records.filter((record) => record.kind === 'milestone');
    if (remote.length)
      await repository.applyPage(
        remote.map((record, index) => ({ revision: String(index + 1), kind: record.kind, record })),
        'cursor-1',
        null
      );
    await repository.markSyncCompleted();
  });
}

async function readHistoryState(owner = OWNER_A) {
  return withRepository(owner, (repository) => repository.getHistoryState());
}

async function deleteEvidenceDatabase() {
  await new Promise<void>((resolve, reject) => {
    const request = window.indexedDB.deleteDatabase(evidence.LEARNING_EVIDENCE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}

async function clearEvidenceRecords() {
  const db = await evidence.openLearningEvidenceDb(window.indexedDB);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      tx.objectStore('records').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function setSyncState(patch: Partial<import('./learning-sync.svelte').LearningSyncSnapshot>) {
  Object.assign(sync.learningSyncState, patch);
}

function switchAccount(id: string | null) {
  auth.id = id;
  auth.generation++;
  for (const listener of auth.listeners) listener();
}

beforeEach(async () => {
  vi.resetModules();
  auth.id = 'a';
  auth.generation++;
  auth.blocked = false;
  auth.listeners.clear();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { indexedDB: new IDBFactory() }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('BroadcastChannel', undefined);
  state = await import('./learning-data-state.svelte');
  evidence = await import('./data/learning-evidence');
  sync = await import('./learning-sync.svelte');
  events = await import('./data/training-data-events');
  // Simulate a mounted sync runtime that has restored its owner for this document.
  sync.learningSyncState.initialized = true;
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.unstubAllGlobals();
});

async function mount(): Promise<void> {
  dispose = state.initializeLearningData();
}

describe('cold and warm initialization', () => {
  it('first visit with empty storage initializes without claiming incomplete history', async () => {
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.phase).toBe('ready');
    expect(state.learningData.snapshot?.historyCompleteness).toBe('unknown');
    expect(state.learningData.historyStatus).toBe('initializing');
    expect(state.learningData.historyStatus).not.toBe('incomplete');
    expect(state.learningData.snapshot?.recommendation.primary.reason).toBe('calibrate');
    // Unresolved local completeness requests exactly one sync round.
    expect(state.learningDataDiagnostics().syncRequests).toBe(1);
    await state.refreshLearningData();
    expect(state.learningData.phase).toBe('ready');
    expect(state.learningDataDiagnostics().syncRequests).toBe(1);
  });

  it('never exposes unresolved history as an authoritative snapshot', async () => {
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.snapshot).not.toBeNull();
    expect(state.learningData.authoritativeSnapshot).toBeNull();
  });

  it('exposes an authoritative snapshot only once history is resolved', async () => {
    await seedSyncedLedger();
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.authoritativeSnapshot).not.toBeNull();
    expect(state.learningData.authoritativeSnapshot?.recommendation.primary.reason).toBe(
      'return-screening'
    );
  });

  it('returning authenticated learner renders local content before any network round trip', async () => {
    await seedSyncedLedger();
    setSyncState({ owner: OWNER_A, syncing: true, synced: false });
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.phase).toBe('ready');
    expect(state.learningData.historyStatus).toBe('ready');
    expect(state.learningData.snapshot?.historyCompleteness).toBe('complete');
    expect(state.learningData.snapshot?.recommendation.primary.reason).not.toBe('load-history');
    expect(state.learningDataDiagnostics().projections).toBe(1);
  });

  it('warm reload trusts the persisted completion marker and does not reinitialize on navigation', async () => {
    await seedSyncedLedger();
    state.primeLearningData();
    await state.ensureLearningData();
    const first = state.learningData.snapshot;
    const projections = state.learningDataDiagnostics().projections;

    // Internal navigation only subscribes; it must not start another lifecycle.
    const unsubscribe = state.subscribeLearningData(() => {});
    await state.ensureLearningData();
    unsubscribe();
    expect(state.learningData.snapshot).toBe(first);
    expect(state.learningDataDiagnostics().projections).toBe(projections);
    expect(state.learningDataDiagnostics().initializations).toBe(1);
  });

  it('shares one projection between concurrent callers', async () => {
    await seedSyncedLedger();
    state.primeLearningData();
    await Promise.all([
      state.ensureLearningData(),
      state.ensureLearningData(),
      state.ensureLearningData()
    ]);
    expect(state.learningDataDiagnostics().initializations).toBe(1);
    expect(state.learningDataDiagnostics().projections).toBe(1);
    expect(state.learningDataDiagnostics().failedProjections).toBe(0);
  });

  it('reports an accurate retryable failure when storage cannot be read', async () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { indexedDB: undefined }));
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.phase).toBe('failed');
    expect(state.learningData.error).toBe('LEARNING_DATA_UNAVAILABLE');
    expect(state.learningData.snapshot).toBeNull();

    vi.stubGlobal('window', Object.assign(new EventTarget(), { indexedDB: new IDBFactory() }));
    state.retryLearningData();
    await vi.waitFor(() => expect(state.learningData.phase).toBe('ready'));
  });
});

describe('persisted completeness metadata', () => {
  it('adopts a legacy pre-marker ledger as usable local history without claiming remote completeness', async () => {
    await withRepository(OWNER_A, (repository) => repository.append([localPlan('legacy-plan')]));
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.historyStatus).toBe('ready');
    expect(state.learningData.snapshot?.historyCompleteness).toBe('local');
    expect(state.learningData.snapshot?.coverage).toBe('complete');
    // Adoption never invents awards from local plans.
    expect(state.learningData.snapshot?.characters.every((item) => item.proficiency === null)).toBe(
      true
    );
    expect((await readHistoryState()).adoptedLegacy).toBe(true);
  });

  it('keeps an interrupted download in neutral initialization until the runtime restores its owner', async () => {
    sync.learningSyncState.initialized = false;
    sync.learningSyncState.owner = 'unclaimed';
    await withRepository(OWNER_A, async (repository) => {
      await repository.getHistoryState();
      await repository.applyPage(
        [{ revision: '1', kind: 'milestone', record: milestone('remote') }],
        'cursor-1',
        null
      );
    });
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.historyStatus).toBe('initializing');
    expect(state.learningData.historyStatus).not.toBe('incomplete');
  });

  it('keeps an interrupted initial download genuinely incomplete', async () => {
    await withRepository(OWNER_A, async (repository) => {
      await repository.getHistoryState(); // not a legacy first read
      await repository.applyPage(
        [{ revision: '1', kind: 'milestone', record: milestone('remote') }],
        'cursor-1',
        null
      );
    });
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.snapshot?.historyCompleteness).toBe('partial');
    expect(state.learningData.historyStatus).toBe('incomplete');
    expect(state.learningData.snapshot?.recommendation.primary.reason).toBe('load-history');
  });

  it('becomes ready when the first sync persists the completion marker', async () => {
    await mount();
    await state.ensureLearningData();
    expect(state.learningData.historyStatus).toBe('initializing');
    await withRepository(OWNER_A, (repository) => repository.markSyncCompleted());
    setSyncState({ owner: OWNER_A, syncing: false, synced: true });
    await state.refreshLearningData();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    expect(state.learningData.snapshot?.historyCompleteness).toBe('complete');
  });

  it('treats a corrupted completion marker as unknown instead of ready', async () => {
    await withRepository(OWNER_A, async (repository) => {
      await repository.append([localPlan('plan-a')]);
    });
    const db = await evidence.openLearningEvidenceDb(window.indexedDB);
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({
          owner: OWNER_A,
          key: 'sync:completed',
          value: 'not-a-timestamp'
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.snapshot?.historyCompleteness).not.toBe('complete');
    expect(state.learningData.historyStatus).not.toBe('ready');
  });
});

describe('synchronization activity never downgrades content', () => {
  it('stays ready while a background sync is in flight, pending or failed', async () => {
    await seedSyncedLedger();
    state.primeLearningData();
    await state.ensureLearningData();
    for (const patch of [
      { syncing: true, synced: false },
      { syncing: false, pending: 3, synced: false },
      { syncing: false, pending: 0, error: 'LEARNING_SYNC_FAILED' },
      { syncing: false, error: null, unavailable: true },
      { syncing: false, unavailable: false, online: false }
    ]) {
      setSyncState({ owner: OWNER_A, ...patch });
      expect(state.learningData.historyStatus).toBe('ready');
      expect(state.learningData.snapshot?.recommendation.primary.reason).not.toBe('load-history');
    }
  });

  it('stays ready on focus, visibility and online wake events', async () => {
    await seedSyncedLedger();
    await mount();
    for (const event of ['focus', 'visibilitychange', 'online']) {
      window.dispatchEvent(new Event(event));
      await vi.waitFor(() => expect(state.learningData.phase).toBe('ready'));
      expect(state.learningData.historyStatus).toBe('ready');
    }
  });

  it('shows unavailable, not incomplete, when unknown history cannot be loaded', async () => {
    setSyncState({ owner: OWNER_A, synced: false, error: 'LEARNING_SYNC_FAILED' });
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.historyStatus).toBe('unavailable');
    expect(state.learningData.historyStatus).not.toBe('incomplete');
  });

  it('stays ready offline while reporting offline freshness', async () => {
    await seedSyncedLedger();
    setSyncState({ owner: OWNER_A });
    vi.stubGlobal('navigator', { onLine: false });
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.historyStatus).toBe('ready');
    expect(state.learningData.freshness).toBe('offline');
  });
});

describe('account scope and invalidation', () => {
  it('never shows another account’s projection while the new owner initializes', async () => {
    await seedSyncedLedger(OWNER_A);
    await mount();
    await vi.waitFor(() => expect(state.learningData.snapshot?.ownerKey).toBe(OWNER_A));
    switchAccount('b');
    // The projection is dropped synchronously; no account A content is visible.
    expect(state.learningData.snapshot).toBeNull();
    expect(state.learningData.phase).toBe('initializing');
    await vi.waitFor(() => expect(state.learningData.phase).toBe('ready'));
    expect(state.learningData.snapshot?.ownerKey).toBe(OWNER_B);
    expect(state.learningData.snapshot?.knownCharacters).toEqual([]);
    expect(state.learningData.historyStatus).not.toBe('ready');
  });

  it('restores the previous account’s own projection when switching back', async () => {
    await seedSyncedLedger(OWNER_A);
    await mount();
    await vi.waitFor(() => expect(state.learningData.ownerKey).toBe(OWNER_A));
    switchAccount('b');
    await vi.waitFor(() => expect(state.learningData.ownerKey).toBe(OWNER_B));
    await state.ensureLearningData();
    switchAccount('a');
    await vi.waitFor(() => expect(state.learningData.ownerKey).toBe(OWNER_A));
    await state.ensureLearningData();
    expect(state.learningData.historyStatus).toBe('ready');
    expect(state.learningData.snapshot?.ownerKey).toBe(OWNER_A);
    expect(
      state.learningData.snapshot?.characters.find((item) => item.character === 'K')?.proficiency
        ?.claimId
    ).toBe('claim-a');
  });

  it('drops a stale ready projection when the ledger is deleted', async () => {
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    await deleteEvidenceDatabase();
    await state.refreshLearningData();
    await vi.waitFor(() => expect(state.learningData.historyStatus).not.toBe('ready'));
    expect(state.learningData.snapshot?.historyCompleteness).toBe('unknown');
  });

  it('does not keep claiming complete history after its records are cleared', async () => {
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    await clearEvidenceRecords();
    await state.refreshLearningData();
    await vi.waitFor(() =>
      expect(state.learningData.snapshot?.historyCompleteness).not.toBe('complete')
    );
    expect(state.learningData.historyStatus).not.toBe('ready');
  });

  it('refreshes content when local evidence changes', async () => {
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    const before = state.learningDataDiagnostics().projections;
    await withRepository(OWNER_A, (repository) => repository.append([localPlan('new-plan')]));
    await state.refreshLearningData();
    await vi.waitFor(() =>
      expect(state.learningDataDiagnostics().projections).toBeGreaterThan(before)
    );
    expect(state.learningData.snapshot?.hasProspectiveEvidence).toBe(true);
  });

  it('detects external record loss on a wake event without a data-change publication', async () => {
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    await clearEvidenceRecords();
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() =>
      expect(state.learningData.snapshot?.historyCompleteness).not.toBe('complete')
    );
    expect(state.learningDataDiagnostics().revisionChecks).toBeGreaterThan(0);
  });

  it('skips projection on a wake event when persisted inputs are unchanged', async () => {
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    const before = state.learningDataDiagnostics().projections;
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() =>
      expect(state.learningDataDiagnostics().skippedUnchanged).toBeGreaterThan(0)
    );
    expect(state.learningDataDiagnostics().projections).toBe(before);
  });

  it('never returns a stale authoritative snapshot after out-of-band record loss', async () => {
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    const first = await state.learningSnapshotForOwner(OWNER_A);
    expect(first?.historyCompleteness).toBe('complete');
    // External tampering: delete the certified records without any app event.
    const { openLearningEvidenceDb } = await import('./data/learning-evidence');
    const db = await openLearningEvidenceDb(window.indexedDB);
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        tx.objectStore('records').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
    // The verification detects the change and refuses to authorize from the
    // stale projection; the refreshed projection follows in the background.
    expect(await state.learningSnapshotForOwner(OWNER_A)).toBeNull();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('incomplete'));
  });

  it('detects externally cleared training attempts even when the revision is unchanged', async () => {
    const { openTrainingDb } = await import('./data/training-db');
    const { createAttemptRepository } = await import('./data/attempt-repository');
    const attempt: AttemptEvent = {
      schemaVersion: 1,
      id: 'attempt-k',
      sessionId: 'session-k',
      promptId: 'prompt-k',
      promptKind: 'recall',
      targetCharacter: 'K',
      enteredText: 'K',
      isCorrect: true,
      classification: 'automatic',
      latencyMs: 900,
      replayCount: 0,
      inputMode: 'keyboard',
      charWpm: 20,
      effWpm: 12,
      freqHz: 600,
      createdAt: new Date().toISOString()
    };
    const db = await openTrainingDb(window.indexedDB);
    try {
      await createAttemptRepository(db, OWNER_A).saveAttempts([attempt]);
    } finally {
      db.close();
    }
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    await state.refreshLearningData();
    await vi.waitFor(() => expect(state.learningData.snapshot?.knownCharacters).toContain('K'));
    // External tampering: clear the attempt rows but leave the revision meta.
    const clearDb = await openTrainingDb(window.indexedDB);
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = clearDb.transaction('owned_attempts', 'readwrite');
        tx.objectStore('owned_attempts').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      clearDb.close();
    }
    const before = state.learningDataDiagnostics().projections;
    await state.refreshLearningData();
    await vi.waitFor(() => expect(state.learningData.snapshot?.knownCharacters).toEqual([]));
    expect(state.learningDataDiagnostics().projections).toBeGreaterThan(before);
  });

  it('re-projects when the learning profile setting changes', async () => {
    await seedSyncedLedger();
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    const before = state.learningDataDiagnostics().projections;
    events.notifyTrainingDataChange(OWNER_A, true, 'settings', true);
    await vi.waitFor(() =>
      expect(state.learningDataDiagnostics().projections).toBeGreaterThan(before)
    );
  });

  it('re-projects at the next time-dependent learning boundary', async () => {
    const interval = 86_400_000;
    const due = new Date(Date.now() + 700).toISOString();
    const awardedAt = new Date(Date.parse(due) - interval).toISOString();
    const record = {
      ...milestone('due-claim', 'K'),
      recorded_at: awardedAt,
      awarded_at: awardedAt
    };
    await seedSyncedLedger(OWNER_A, [record]);
    await mount();
    await vi.waitFor(() => expect(state.learningData.historyStatus).toBe('ready'));
    const before = state.learningDataDiagnostics().projections;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(state.learningDataDiagnostics().timeInvalidations).toBeGreaterThan(0);
    expect(state.learningDataDiagnostics().projections).toBeGreaterThan(before);
    const review = state.learningData.snapshot?.characters.find(
      (item) => item.character === 'K'
    )?.review;
    expect(review).not.toBeNull();
    expect(Date.parse(review!.dueAt)).toBeLessThanOrEqual(Date.now());
  });

  it('reports unresolved authentication storage as a retryable failure', async () => {
    auth.blocked = true;
    state.primeLearningData();
    await state.ensureLearningData();
    expect(state.learningData.phase).toBe('failed');
    expect(state.learningData.error).toBe('AUTH_STORAGE_UNAVAILABLE');
    expect(state.learningData.snapshot).toBeNull();

    auth.blocked = false;
    state.retryLearningData();
    await vi.waitFor(() => expect(state.learningData.phase).toBe('ready'));
  });
});
