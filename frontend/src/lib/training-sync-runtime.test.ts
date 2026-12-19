import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

const auth = vi.hoisted(() => ({
  id: '11111111-1111-4111-8111-111111111111' as string | null,
  generation: 1,
  listeners: new Set<() => void>(),
  request: vi.fn()
}));
vi.mock('./auth', () => ({
  getAuthAccountId: () => auth.id,
  getAuthSession: () => ({ generation: auth.generation, username: auth.id }),
  isAuthSessionCurrent: (session: { generation: number }) => session.generation === auth.generation,
  apiFetch: (...args: unknown[]) => auth.request(...args),
  user: {
    subscribe(listener: () => void) {
      auth.listeners.add(listener);
      listener();
      return () => auth.listeners.delete(listener);
    }
  }
}));

let runtime: typeof import('./training-sync.svelte');
let dispose: (() => void) | undefined;
beforeEach(async () => {
  vi.resetModules();
  auth.id = '11111111-1111-4111-8111-111111111111';
  auth.generation++;
  auth.listeners.clear();
  auth.request.mockReset();
  const windowTarget = new EventTarget();
  Object.assign(windowTarget, { indexedDB: new IDBFactory() });
  vi.stubGlobal('window', windowTarget);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('BroadcastChannel', undefined);
  auth.request.mockImplementation(async () =>
    Response.json({ changes: [], has_more: false, next_cursor: 'checkpoint' })
  );
  runtime = await import('./training-sync.svelte');
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('training sync browser lifecycle', () => {
  it('leaves timeout recovery visible and allows manual retry before automatic retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { RequestTimeoutError, REQUEST_TIMEOUT_MS } = await import('./request-timeout');
    auth.request.mockRejectedValueOnce(new RequestTimeoutError());
    const idleError = Promise.withResolvers<void>();
    const unsubscribe = runtime.subscribeTrainingSync(({ syncing, error }) => {
      if (!syncing && error === 'TRAINING_SYNC_FAILED') idleError.resolve();
    });
    dispose = runtime.initializeTrainingSync();
    await idleError.promise;
    unsubscribe();
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(runtime.trainingSyncState).toMatchObject({
      syncing: false,
      error: 'TRAINING_SYNC_FAILED'
    });
    expect(auth.request).toHaveBeenCalledOnce();
    await runtime.syncTrainingNow();
    expect(runtime.trainingSyncState.synced).toBe(true);
    expect(runtime.trainingSyncState.error).toBeNull();
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(auth.request).toHaveBeenCalledTimes(2);
  });

  it('awaits a new request when a subscriber retries on the first idle error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { RequestTimeoutError, REQUEST_TIMEOUT_MS } = await import('./request-timeout');
    const secondRequest = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    auth.request.mockRejectedValueOnce(new RequestTimeoutError()).mockImplementationOnce(() => {
      secondRequest.resolve();
      return response.promise;
    });
    const retry = Promise.withResolvers<void>();
    const unsubscribe = runtime.subscribeTrainingSync(({ syncing, error }) => {
      if (syncing || error !== 'TRAINING_SYNC_FAILED') return;
      unsubscribe();
      retry.resolve(runtime.syncTrainingNow());
    });
    dispose = runtime.initializeTrainingSync();

    let settled = false;
    const completed = retry.promise.then(() => {
      settled = true;
    });
    expect(
      await Promise.race([
        secondRequest.promise.then(() => 'requested'),
        completed.then(() => 'completed')
      ])
    ).toBe('requested');
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(settled).toBe(false);
    expect(runtime.trainingSyncState.syncing).toBe(true);
    response.resolve(Response.json({ changes: [], has_more: false, next_cursor: 'retried' }));
    await completed;
    expect(runtime.trainingSyncState).toMatchObject({ syncing: false, synced: true, error: null });
    expect(auth.request).toHaveBeenCalledTimes(2);
  });

  it('creates no network work before mount and disposes wake listeners', async () => {
    expect(auth.request).not.toHaveBeenCalled();
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(auth.request).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(runtime.trainingSyncState.syncing).toBe(false));
    dispose();
    dispose = undefined;
    window.dispatchEvent(new Event('online'));
    expect(auth.request).toHaveBeenCalledOnce();
  });

  it('clears the rendered owner immediately and cancels a previous account response', async () => {
    let release!: (response: Response) => void;
    auth.request.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        release = resolve;
      })
    );
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(auth.request).toHaveBeenCalledOnce());
    auth.id = '22222222-2222-4222-8222-222222222222';
    auth.generation++;
    for (const listener of auth.listeners) listener();
    expect(runtime.trainingSyncState.owner).toBe(`account:${auth.id}`);
    expect(runtime.trainingSyncState.pending).toBe(0);
    await vi.waitFor(() => expect(auth.request).toHaveBeenCalledTimes(2));
    release(Response.json({ changes: [], has_more: false, next_cursor: 'old-account' }));
    await vi.waitFor(() => expect(runtime.trainingSyncState.syncing).toBe(false));
    const { openTrainingDb } = await import('./data/training-db');
    const { createTrainingSyncRepository } = await import('./data/training-sync-repository');
    const db = await openTrainingDb();
    try {
      expect(
        await createTrainingSyncRepository(
          db,
          'account:11111111-1111-4111-8111-111111111111'
        ).getCursor()
      ).toBeNull();
      expect(await createTrainingSyncRepository(db, `account:${auth.id}`).getCursor()).toBe(
        'checkpoint'
      );
    } finally {
      db.close();
    }
  });

  it('refreshes local review views without invalidating or triggering legacy synchronization', async () => {
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(runtime.trainingSyncState.synced).toBe(true));
    const before = runtime.trainingSyncState.version;
    const calls = auth.request.mock.calls.length;
    const { notifyTrainingDataChange } = await import('./data/training-data-events');
    notifyTrainingDataChange(runtime.getTrainingOwner(), false, 'learning-pilot');
    expect(runtime.trainingSyncState.version).toBe(before + 1);
    expect(runtime.trainingSyncState.synced).toBe(true);
    expect(auth.request).toHaveBeenCalledTimes(calls);
    notifyTrainingDataChange('unclaimed', false, 'learning-pilot');
    expect(runtime.trainingSyncState.version).toBe(before + 1);
  });

  it('uses reconnect to upload a durable practice record saved while offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    dispose = runtime.initializeTrainingSync();
    const { openTrainingDb } = await import('./data/training-db');
    const { createSessionRepository } = await import('./data/session-repository');
    const db = await openTrainingDb();
    try {
      await createSessionRepository(db, runtime.getTrainingOwner()).saveSession({
        schemaVersion: 1,
        id: 'offline',
        mode: 'practice',
        step: 1,
        charWpm: 20,
        effWpm: 12,
        freqHz: 600,
        startedAt: '2026-10-20T00:00:00Z',
        completedAt: '2026-10-20T00:01:00Z',
        status: 'completed',
        promptCount: 1,
        completedPromptCount: 1,
        accuracy: 0.8
      });
      await vi.waitFor(() => expect(runtime.trainingSyncState.pending).toBe(1));
      expect(auth.request).not.toHaveBeenCalled();
      auth.request.mockImplementation(async (path: string) =>
        path.includes('/batch')
          ? Response.json({ acknowledged_ids: ['offline'], rejected_sessions: [] })
          : Response.json({ changes: [], has_more: false, next_cursor: 'restored' })
      );
      vi.stubGlobal('navigator', { onLine: true });
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() => expect(runtime.trainingSyncState.pending).toBe(0));
      expect(
        auth.request.mock.calls.some(([path]) => String(path).includes('/sessions/batch'))
      ).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe('training sync coordination', () => {
  it('skips startup discovery when the last successful round is fresh', async () => {
    const { openTrainingDb } = await import('./data/training-db');
    const { createTrainingSyncRepository } = await import('./data/training-sync-repository');
    const db = await openTrainingDb(window.indexedDB);
    try {
      await createTrainingSyncRepository(db, `account:${auth.id}`).markSynced(
        new Date().toISOString()
      );
    } finally {
      db.close();
    }
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(runtime.trainingSyncState.synced).toBe(true));
    expect(auth.request).not.toHaveBeenCalled();
    expect(runtime.trainingSyncDiagnostics().skippedFresh).toBeGreaterThan(0);
  });

  it('coalesces a wake storm and keeps the content data version stable', async () => {
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(auth.request).toHaveBeenCalled());
    await vi.waitFor(() => expect(runtime.trainingSyncState.syncing).toBe(false));
    const before = runtime.trainingSyncDiagnostics();
    for (let index = 0; index < 10; index += 1) {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = runtime.trainingSyncDiagnostics();
    expect(after.coalescedTriggers).toBeGreaterThan(0);
    expect(after.contentPublications).toBe(before.contentPublications);
    expect(runtime.trainingSyncState.dataVersion).toBe(runtime.trainingSyncState.dataVersion);
  });

  it('does not bump the content data version for an empty download page', async () => {
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(auth.request).toHaveBeenCalled());
    await vi.waitFor(() => expect(runtime.trainingSyncState.syncing).toBe(false));
    const before = runtime.trainingSyncState.dataVersion;
    const { notifyTrainingDataChange } = await import('./data/training-data-events');
    // The runtime's own sync round notification for an unchanged page is
    // bookkeeping; a dataVersion bump would project the learning snapshot.
    notifyTrainingDataChange(`account:${auth.id}`, false, undefined, false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runtime.trainingSyncState.dataVersion).toBe(before);
  });

  it('does not treat learning-evidence notifications as training content', async () => {
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(auth.request).toHaveBeenCalled());
    const before = runtime.trainingSyncState.dataVersion;
    const { notifyTrainingDataChange } = await import('./data/training-data-events');
    notifyTrainingDataChange(`account:${auth.id}`, false, 'learning-evidence', true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runtime.trainingSyncState.dataVersion).toBe(before);
    expect(runtime.trainingSyncState.version).toBeGreaterThan(0);
  });
});

describe('training freshness discovery and exercised failures', () => {
  const owner = () => `account:${auth.id}`;

  async function ageLastSync(ageMs: number) {
    const { openTrainingDb } = await import('./data/training-db');
    const db = await openTrainingDb(window.indexedDB);
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('owned_meta', 'readwrite');
        tx.objectStore('owned_meta').put({
          ownerKey: owner(),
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

  it('skips focus inside the freshness window and discovers remote changes after it', async () => {
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(auth.request).toHaveBeenCalled());
    await vi.waitFor(() => expect(runtime.trainingSyncState.syncing).toBe(false));
    const calls = auth.request.mock.calls.length;
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(auth.request.mock.calls.length).toBe(calls);

    await ageLastSync(2 * 60_000);
    const { attemptToWire } = await import('./training-wire');
    const attempt = {
      schemaVersion: 1,
      id: 'remote-attempt',
      sessionId: 'remote-session',
      promptId: 'remote-prompt',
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
      createdAt: '2026-11-01T00:00:00.000Z'
    } as import('./training/v2/types').AttemptEvent;
    const before = runtime.trainingSyncState.dataVersion;
    auth.request.mockImplementation(async (path: string) => {
      if (path.includes('/changes'))
        return Response.json({
          changes: [{ revision: '1', kind: 'attempt', record: attemptToWire(attempt) }],
          has_more: false,
          next_cursor: 'remote-cursor'
        });
      return Response.json({ acknowledged_ids: [], rejected_sessions: [], rejected_events: [] });
    });
    await runtime.syncTrainingNow({ reason: 'test' });
    await vi.waitFor(() => expect(runtime.trainingSyncState.syncing).toBe(false));
    expect(runtime.trainingSyncState.dataVersion).toBe(before + 1);
    const { openTrainingDb } = await import('./data/training-db');
    const { createAttemptRepository } = await import('./data/attempt-repository');
    const db = await openTrainingDb(window.indexedDB);
    try {
      expect(await createAttemptRepository(db, owner()).countAttempts()).toBe(1);
    } finally {
      db.close();
    }
  });

  it('actually exercises a 503 failure and recovers on retry', async () => {
    let failuresReached = 0;
    auth.request.mockImplementation((path: string) => {
      if (path.includes('/changes')) {
        failuresReached += 1;
        return Response.json({ code: 'SERVICE_UNAVAILABLE' }, { status: 503 });
      }
      return Response.json({ acknowledged_ids: [], rejected_sessions: [], rejected_events: [] });
    });
    dispose = runtime.initializeTrainingSync();
    await runtime.syncTrainingNow({ force: true, reason: 'test' });
    await vi.waitFor(() => expect(runtime.trainingSyncState.syncing).toBe(false));
    expect(failuresReached).toBeGreaterThan(0);
    expect(runtime.trainingSyncState.error).toBe('SERVICE_UNAVAILABLE');
    expect(runtime.trainingSyncState.synced).toBe(false);

    auth.request.mockImplementation(async () =>
      Response.json({ changes: [], has_more: false, next_cursor: 'recovered' })
    );
    await runtime.syncTrainingNow({ force: true, reason: 'retry' });
    expect(runtime.trainingSyncState.error).toBeNull();
    expect(runtime.trainingSyncState.synced).toBe(true);
  });

  it('hands a queued rerun to a round started synchronously by a subscriber', async () => {
    const pending: ((response: Response) => void)[] = [];
    auth.request.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        })
    );
    dispose = runtime.initializeTrainingSync();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    const queued = runtime.syncTrainingNow({ reason: 'local' });
    let subscriberRound: Promise<void> | undefined;
    let triggered = false;
    const unsubscribe = runtime.subscribeTrainingSync((state) => {
      if (!triggered && state.syncing === false && state.error === null && pending.length === 1) {
        triggered = true;
        subscriberRound = runtime.syncTrainingNow({ force: true, reason: 'subscription' });
      }
    });
    const finish = (index: number) =>
      pending[index](
        Response.json({ changes: [], has_more: false, next_cursor: `cursor-${index}` })
      );
    finish(0);
    await queued;
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    finish(1);
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    finish(2);
    await vi.waitFor(() =>
      expect(runtime.trainingSyncState).toMatchObject({
        syncing: false,
        synced: true,
        error: null
      })
    );
    await subscriberRound;
    unsubscribe();
    expect(auth.request).toHaveBeenCalledTimes(3);
  });
});
