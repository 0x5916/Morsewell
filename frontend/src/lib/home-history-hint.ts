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

/**
 * Guest onboarding marker set as soon as a visitor starts training from Welcome
 * or enters a guided session, even if they leave at 0/12 before submitting an
 * answer. Cleared when guest progress is cleared.
 */
export const TRAINING_STARTED_KEY = 'morsewell.training-started';

type TrainingStartedListener = () => void;
const trainingStartedListeners = new Set<TrainingStartedListener>();

export function subscribeTrainingStarted(listener: TrainingStartedListener): () => void {
  trainingStartedListeners.add(listener);
  return () => trainingStartedListeners.delete(listener);
}

function notifyTrainingStarted(): void {
  for (const listener of trainingStartedListeners) listener();
}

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

export function readTrainingStarted(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem(TRAINING_STARTED_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export function writeTrainingStarted(started: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (started) {
      localStorage.setItem(TRAINING_STARTED_KEY, '1');
      localStorage.setItem(HOME_HISTORY_HINT_KEY, '1');
    } else {
      localStorage.removeItem(TRAINING_STARTED_KEY);
    }
  } catch {
    // Storage unavailable: fail open without breaking navigation.
  }
  notifyTrainingStarted();
}
