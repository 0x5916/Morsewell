import { CW_STORAGE_KEYS, UI_STORAGE_KEYS } from './storageKeys';

export const TRAINING_VISIT_STORAGE_KEY = 'morsewell.whats-new.training-visit';

export interface WhatsNewVersionState {
  available: boolean;
  version: string | null;
}

export function readWhatsNewVersion(): WhatsNewVersionState {
  try {
    return { available: true, version: localStorage.getItem(UI_STORAGE_KEYS.whatsNew) };
  } catch {
    return { available: false, version: null };
  }
}

export function rememberWhatsNewSeen(release: string): void {
  try {
    localStorage.setItem(UI_STORAGE_KEYS.whatsNew, release);
  } catch {
    // Manual access remains available if storage cannot remember the tour.
  }
}

export function hasLegacyLearningActivity(): boolean {
  try {
    const markerPrefixes = [
      CW_STORAGE_KEYS.cwSettings,
      CW_STORAGE_KEYS.cwSettingsUpdatedAt,
      CW_STORAGE_KEYS.pageSettingsUpdatedAt
    ];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key) continue;
      const lessonKey = `${CW_STORAGE_KEYS.lesson}.`;
      if (key === CW_STORAGE_KEYS.lesson || key.startsWith(lessonKey)) {
        const lesson = Number.parseInt(localStorage.getItem(key) ?? '', 10);
        // First sign-in caches the default lesson even with no saved settings.
        // Explicit saves have their own timestamp marker below.
        if (lesson === 1 && key.startsWith(`${lessonKey}account:`)) continue;
        if (Number.isInteger(lesson) && lesson >= 1) return true;
      }
      const queueKey = `${CW_STORAGE_KEYS.progressQueue}.`;
      if (key === CW_STORAGE_KEYS.progressQueue || key.startsWith(queueKey)) {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed) ? parsed.length > 0 : Boolean(parsed)) return true;
        }
      }
      if (
        markerPrefixes.some((prefix) => key === prefix || key.startsWith(`${prefix}.`)) &&
        localStorage.getItem(key)
      )
        return true;
    }
  } catch {
    // Unreadable legacy storage is not activity evidence.
  }
  return false;
}

export function isTrainingRoute(routeId: string | null | undefined): boolean {
  return routeId === '/morse/learn/session' || routeId === '/morse/practice';
}

export function noteTrainingRoute(routeId: string | null | undefined): void {
  if (!isTrainingRoute(routeId)) return;
  try {
    sessionStorage.setItem(TRAINING_VISIT_STORAGE_KEY, '1');
  } catch {
    // Without session storage the modal still only mounts on Home.
  }
}

export function consumeTrainingVisit(): boolean {
  try {
    const visited = sessionStorage.getItem(TRAINING_VISIT_STORAGE_KEY) === '1';
    sessionStorage.removeItem(TRAINING_VISIT_STORAGE_KEY);
    return visited;
  } catch {
    return false;
  }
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
