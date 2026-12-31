import { readStorage, removeStorage, writeStorage } from './browser-storage';

/**
 * Non-authoritative device hint that this browser has local learning history.
 *
 * Why: without it, a returning guest's first client frame is the prerendered
 * marketing landing until the client redirects to `/morse/learn`. The hint only
 * lets pre-paint CSS hide the landing before hydration settles; it never
 * identifies an account, never grants access, and never feeds learning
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

type PrePaintHintWindow = Window & {
  __morsewellHomeHintTimer?: ReturnType<typeof setTimeout>;
  __morsewellAuthHintTimer?: ReturnType<typeof setTimeout>;
};

export function clearPrePaintHint(kind: 'home' | 'auth'): void {
  if (typeof document !== 'undefined') {
    delete document.documentElement.dataset[kind === 'home' ? 'homeHint' : 'authHint'];
  }
  if (typeof window !== 'undefined') {
    const win = window as PrePaintHintWindow;
    clearTimeout(kind === 'home' ? win.__morsewellHomeHintTimer : win.__morsewellAuthHintTimer);
  }
}

export function readHomeHistoryHint(): boolean {
  return readStorage('local', HOME_HISTORY_HINT_KEY) === '1';
}

export function writeHomeHistoryHint(present: boolean): void {
  if (present) writeStorage('local', HOME_HISTORY_HINT_KEY, '1');
  else removeStorage('local', HOME_HISTORY_HINT_KEY);
}

export function readTrainingStarted(): boolean {
  return readStorage('local', TRAINING_STARTED_KEY) === '1';
}

export function writeTrainingStarted(started: boolean): void {
  if (started) {
    writeStorage('local', TRAINING_STARTED_KEY, '1');
    writeStorage('local', HOME_HISTORY_HINT_KEY, '1');
  } else {
    removeStorage('local', TRAINING_STARTED_KEY);
  }
  notifyTrainingStarted();
}
