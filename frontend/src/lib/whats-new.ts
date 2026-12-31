import { getBrowserStorage, readStorage, removeStorage, writeStorage } from './browser-storage';
import { CW_STORAGE_KEYS, UI_STORAGE_KEYS } from './storageKeys';

export const TRAINING_VISIT_STORAGE_KEY = 'morsewell.whats-new.training-visit';

export interface WhatsNewVersionState {
  available: boolean;
  version: string | null;
}

export function readWhatsNewVersion(): WhatsNewVersionState {
  const storage = getBrowserStorage('local');
  if (!storage) return { available: false, version: null };
  try {
    return { available: true, version: storage.getItem(UI_STORAGE_KEYS.whatsNew) };
  } catch {
    return { available: false, version: null };
  }
}

export function rememberWhatsNewSeen(release: string): void {
  writeStorage('local', UI_STORAGE_KEYS.whatsNew, release);
}

export function hasLegacyLearningActivity(): boolean {
  const storage = getBrowserStorage('local');
  if (!storage) return false;
  try {
    const markerPrefixes = [
      CW_STORAGE_KEYS.cwSettings,
      CW_STORAGE_KEYS.cwSettingsUpdatedAt,
      CW_STORAGE_KEYS.pageSettingsUpdatedAt
    ];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key) continue;
      const lessonKey = `${CW_STORAGE_KEYS.lesson}.`;
      if (key === CW_STORAGE_KEYS.lesson || key.startsWith(lessonKey)) {
        const lesson = Number.parseInt(storage.getItem(key) ?? '', 10);
        // First sign-in caches the default lesson even with no saved settings.
        // Explicit saves have their own timestamp marker below.
        if (lesson === 1 && key.startsWith(`${lessonKey}account:`)) continue;
        if (Number.isInteger(lesson) && lesson >= 1) return true;
      }
      const queueKey = `${CW_STORAGE_KEYS.progressQueue}.`;
      if (key === CW_STORAGE_KEYS.progressQueue || key.startsWith(queueKey)) {
        const raw = storage.getItem(key);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed) ? parsed.length > 0 : Boolean(parsed)) return true;
        }
      }
      if (
        markerPrefixes.some((prefix) => key === prefix || key.startsWith(`${prefix}.`)) &&
        storage.getItem(key)
      )
        return true;
    }
  } catch {
    // Unreadable legacy storage is not activity evidence.
  }
  return false;
}

export function noteTrainingRoute(routeId: string | null | undefined): void {
  if (routeId !== '/morse/learn/session' && routeId !== '/morse/practice') return;
  writeStorage('session', TRAINING_VISIT_STORAGE_KEY, '1');
}

export function consumeTrainingVisit(): boolean {
  const visited = readStorage('session', TRAINING_VISIT_STORAGE_KEY) === '1';
  removeStorage('session', TRAINING_VISIT_STORAGE_KEY);
  return visited;
}

export function shouldAutoOpenWhatsNew({
  release,
  versionState,
  hasExistingActivity,
  hasActiveTraining,
  afterTraining
}: {
  release: string;
  versionState: WhatsNewVersionState;
  hasExistingActivity: boolean;
  hasActiveTraining: boolean;
  afterTraining: boolean;
}): boolean {
  if (afterTraining || hasActiveTraining || !versionState.available) return false;
  if (versionState.version === release) return false;
  // These releases share the same announcement.
  const shared = ['v0.1.0-rc.1', 'v0.1.0', 'v0.1.1', 'v0.1.2'];
  if (versionState.version && shared.includes(release) && shared.includes(versionState.version))
    return false;
  return versionState.version !== null || hasExistingActivity;
}
