import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminMailSession } from '#lib/admin-mail.svelte.ts';
import { user } from '#lib/auth.ts';

const blocked = () => {
  throw new DOMException('Fixture: browser storage is blocked', 'SecurityError');
};

beforeEach(() => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('localStorage', {
    getItem: blocked,
    setItem: blocked,
    removeItem: blocked
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('admin mail layout subscription under blocked storage', () => {
  it('does not throw from the root-layout store subscription', () => {
    const session = new AdminMailSession();
    let stop = () => {};
    // The subscription callback runs immediately and used to read the blocked
    // credential store unguarded, escaping the root layout's onMount effect.
    expect(() => {
      stop = session.observe();
    }).not.toThrow();
    expect(() => user.set(null)).not.toThrow();
    expect(session.owner).toBe(false);
    stop();
  });
});
