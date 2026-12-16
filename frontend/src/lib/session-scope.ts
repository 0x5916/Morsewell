import { getAuthSession, isAuthSessionCurrent } from '#lib/auth.ts';

/** Fence asynchronous component work by its lifetime, account and optional request order. */
export function createSessionScope() {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let alive = true;
  let revision = 0;

  function capture(): () => boolean {
    const session = getAuthSession();
    return () => alive && isAuthSessionCurrent(session);
  }

  function clearTimers() {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  return {
    clearTimers,
    later(callback: () => void, delay: number) {
      const current = capture();
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (current()) callback();
      }, delay);
      timers.add(timer);
    },
    capture,
    begin() {
      const request = ++revision;
      const current = capture();
      return () => request === revision && current();
    },
    dispose() {
      alive = false;
      clearTimers();
    }
  };
}
