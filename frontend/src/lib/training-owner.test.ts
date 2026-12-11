import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ id: '11111111-1111-4111-8111-111111111111' as string | null }));
vi.mock('./auth', () => ({ getAuthAccountId: () => auth.id }));

let owner: typeof import('./training-owner');
let storage: Map<string, string>;

beforeEach(async () => {
  vi.resetModules();
  auth.id = '11111111-1111-4111-8111-111111111111';
  storage = new Map();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    },
    dispatchEvent: vi.fn()
  });
  owner = await import('./training-owner');
});
afterEach(() => vi.unstubAllGlobals());

describe('training owner resolution', () => {
  it('resolves the generation partition and keeps throwing for fenced mutation code', () => {
    expect(owner.getTrainingOwner()).toBe(`account:${auth.id}`);
    storage.set(owner.trainingEpochKey(auth.id!), '3');
    expect(owner.getTrainingOwner()).toBe(`account:${auth.id}:3`);
    expect(owner.tryGetTrainingOwner()).toEqual({ ok: true, owner: `account:${auth.id}:3` });
  });

  it.each(['', '0', '-1', '1.5', 'abc', '2x', '9007199254740993'])(
    'reports corrupt generation %j as a recovery state instead of throwing',
    (value) => {
      storage.set(owner.trainingEpochKey(auth.id!), value);
      expect(() => owner.getTrainingOwner()).toThrow();
      expect(owner.tryGetTrainingOwner()).toEqual({ ok: false });
    }
  );

  it('resets a corrupt generation pointer after explicit confirmation without deleting data', () => {
    storage.set(owner.trainingEpochKey(auth.id!), 'abc');
    expect(owner.tryGetTrainingOwner().ok).toBe(false);
    expect(owner.resetInvalidTrainingEpoch()).toBe(true);
    expect(storage.has(owner.trainingEpochKey(auth.id!))).toBe(false);
    expect(owner.tryGetTrainingOwner()).toEqual({ ok: true, owner: `account:${auth.id}` });
  });

  it('treats guests as unclaimed and blocked storage as a recovery state', () => {
    auth.id = null;
    expect(owner.tryGetTrainingOwner()).toEqual({ ok: true, owner: 'unclaimed' });
    auth.id = '11111111-1111-4111-8111-111111111111';
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('blocked');
      },
      dispatchEvent: vi.fn()
    });
    expect(owner.tryGetTrainingOwner()).toEqual({ ok: false });
  });
});
