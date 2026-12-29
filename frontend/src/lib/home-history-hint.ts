/**
 * Non-authoritative device hint that this browser has local learning history.
 *
 * Why: without it, a returning guest's first client frame is the prerendered
 * marketing landing until the shared projection resolves. The hint only lets
 * the pre-paint CSS hide the landing and show the neutral dashboard placeholder;
 * it never identifies an account, never grants access and never feeds learning
 * decisions. The shared snapshot remains the only content authority.
 */
export const HOME_HISTORY_HINT_KEY = 'morsewell.home-history-hint';

export function readHomeHistoryHint(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem(HOME_HISTORY_HINT_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export function writeHomeHistoryHint(present: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (present) localStorage.setItem(HOME_HISTORY_HINT_KEY, '1');
    else localStorage.removeItem(HOME_HISTORY_HINT_KEY);
  } catch {
    // Storage unavailable: the snapshot still decides the shell after hydration.
  }
}
