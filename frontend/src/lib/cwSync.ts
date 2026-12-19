import { getTrainingOwner } from './training-owner';
import { notifyTrainingDataChange } from './data/training-data-events';
import { assertAuthSessionCurrent, getAuthAccountId, getAuthSession } from '#lib/auth.ts';
import {
  getSettings,
  saveCWSettings,
  savePageSettings,
  type CWSettings,
  type PageSettings
} from '#lib/api.ts';
import { isLocale } from '#lib/paraglide/runtime.js';
import {
  localePreferenceStorageKey,
  normalizeLocalePreference,
  type LocalePreference
} from '#lib/locale.ts';
import { isPracticeContext, type PracticeContext } from './training/contextual-practice';
import { CW_STORAGE_KEYS, UI_STORAGE_KEYS } from '#lib/storageKeys.ts';

export type { CWSettings, PageSettings };

const CW_SETTINGS_STORAGE_KEY = CW_STORAGE_KEYS.cwSettings;
const CW_SETTINGS_UPDATED_AT_STORAGE_KEY = CW_STORAGE_KEYS.cwSettingsUpdatedAt;
const PAGE_SETTINGS_UPDATED_AT_STORAGE_KEY = CW_STORAGE_KEYS.pageSettingsUpdatedAt;

/**
 * Sound settings are account data, not device data. Guest settings keep the
 * legacy unscoped keys; signed-in settings are partitioned by immutable JWT
 * subject so a new login cannot inherit or upload the previous account's
 * preferences.
 */
function accountScopedStorageKey(base: string): string {
  const accountId = getAuthAccountId();
  return accountId ? `${base}.account.${accountId}` : base;
}

const DEFAULT_CW_SETTINGS: CWSettings = {
  char_wpm: 20,
  eff_wpm: 12,
  freq: 600,
  start_delay: 0.5
};

export function normalizeLesson(lesson: number, maxLesson: number): number {
  if (!Number.isFinite(lesson)) return 1;
  return Math.min(Math.max(1, Math.trunc(lesson)), Math.max(1, maxLesson));
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseUpdatedAt(value: string | null | undefined): number {
  if (!value || value.trim() === '') return 0;

  const normalized = value.trim();
  if (normalized === '0001-01-01T00:00:00Z') return 0;

  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function storageGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Device-local preferences stay in memory for this document.
  }
}

function readLocalUpdatedAt(storageKey: string): number {
  return parseUpdatedAt(storageGet(storageKey));
}

function writeLocalUpdatedAt(storageKey: string, isoTimestamp: string): void {
  storageSet(storageKey, isoTimestamp);
}

export function touchLocalPageSettingsUpdatedAt(isoTimestamp: string = nowIso()): void {
  writeLocalUpdatedAt(pageStorageKey(PAGE_SETTINGS_UPDATED_AT_STORAGE_KEY), isoTimestamp);
}

// A language edit does not make a cached lesson more recent. Keep its
// retry marker separate from the timestamp for a full page-settings save.
function pendingLanguageKey() {
  return pageStorageKey(PAGE_SETTINGS_UPDATED_AT_STORAGE_KEY) + '.language';
}

export function applyPageLanguagePreference(
  preference: LocalePreference,
  onLocale: (preference: LocalePreference, options?: { navigate?: boolean }) => void
): void {
  onLocale(preference);
  if (getTrainingOwner() === 'unclaimed') touchLocalPageSettingsUpdatedAt();
}

let languageWrite = Promise.resolve();

export async function savePageLanguagePreference(
  preference: LocalePreference,
  maxLesson: number
): Promise<void> {
  const owner = getTrainingOwner();
  if (!owner.startsWith('account:')) return;
  const session = getAuthSession();
  const key = pendingLanguageKey();
  const language = normalizeLocalePreference(preference);
  storageSet(key, language);
  // Serialize rapid choices so an earlier POST cannot finish last.
  const write = languageWrite.then(async () => {
    assertAuthSessionCurrent(session);
    if (owner !== getTrainingOwner()) return;
    const { page_settings } = await getSettings();
    assertAuthSessionCurrent(session);
    if (owner !== getTrainingOwner()) return;
    const lesson = normalizeLesson(page_settings.cur_lesson, maxLesson);
    await savePageSettings({ language, cur_lesson: lesson });
    assertAuthSessionCurrent(session);
    if (owner !== getTrainingOwner() || storageGet(key) !== language) return;
    storageSet(pageStorageKey(CW_STORAGE_KEYS.lesson), String(lesson));
    storageSet(key, '');
  });
  languageWrite = write.catch(() => {});
  return write;
}

function pageStorageKey(key: string) {
  // Every owner (guest and every account generation) has its own preference.
  return `${key}.${getTrainingOwner()}`;
}

function touchLocalCwSettingsUpdatedAt(isoTimestamp: string = nowIso()): void {
  writeLocalUpdatedAt(accountScopedStorageKey(CW_SETTINGS_UPDATED_AT_STORAGE_KEY), isoTimestamp);
}

/** Read the locally stored lesson number, clamped to the available lessons. */
export function readStoredLesson(maxLesson: number): number {
  let storedLessonString = storageGet(pageStorageKey(CW_STORAGE_KEYS.lesson));
  // One-time guest fallback for the pre-owner-scoped key. Never read it for an
  // account: it may belong to a guest or a previous account.
  if (storedLessonString === null && getTrainingOwner() === 'unclaimed')
    storedLessonString = storageGet(CW_STORAGE_KEYS.lesson);
  const parsedLesson = Number.parseInt(storedLessonString ?? '1', 10);
  return normalizeLesson(parsedLesson, maxLesson);
}

// Device preferences never advance the account settings timestamps.
export function readDeviceVolume() {
  const raw = storageGet(UI_STORAGE_KEYS.volume);
  const value = Number(raw);
  return raw?.trim() && value >= 0 && value <= 1 ? value : 1;
}

export function saveDeviceVolume(volume: number) {
  storageSet(UI_STORAGE_KEYS.volume, String(volume));
}

export function readPracticeSetup(maxLesson: number) {
  const mode = storageGet(pageStorageKey(UI_STORAGE_KEYS.practiceMode));
  const lesson = Number(storageGet(pageStorageKey(UI_STORAGE_KEYS.practiceLesson)));
  return {
    initialMode: isPracticeContext(mode) ? mode : ('groups' as const),
    lesson:
      Number.isInteger(lesson) && lesson >= 1 && lesson <= maxLesson
        ? lesson
        : readStoredLesson(maxLesson)
  };
}

export function savePracticeSetup(mode: PracticeContext, lesson: number) {
  storageSet(pageStorageKey(UI_STORAGE_KEYS.practiceMode), mode);
  storageSet(pageStorageKey(UI_STORAGE_KEYS.practiceLesson), String(lesson));
}

export function clearPracticeLesson() {
  storageSet(pageStorageKey(UI_STORAGE_KEYS.practiceLesson), '');
}

function normalizeClientCwSettings(raw: Partial<CWSettings> | null | undefined): CWSettings {
  return {
    char_wpm: clampNumber(raw?.char_wpm ?? DEFAULT_CW_SETTINGS.char_wpm, 5, 50),
    eff_wpm: clampNumber(raw?.eff_wpm ?? DEFAULT_CW_SETTINGS.eff_wpm, 5, 50),
    freq: clampNumber(raw?.freq ?? DEFAULT_CW_SETTINGS.freq, 300, 2000),
    start_delay: clampNumber(raw?.start_delay ?? DEFAULT_CW_SETTINGS.start_delay, 0, 10)
  };
}

export function readClientCwSettings(): CWSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_CW_SETTINGS };
  const raw = storageGet(accountScopedStorageKey(CW_SETTINGS_STORAGE_KEY));
  if (!raw) {
    return { ...DEFAULT_CW_SETTINGS };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<CWSettings>;
    return normalizeClientCwSettings(parsed);
  } catch {
    return { ...DEFAULT_CW_SETTINGS };
  }
}

export function saveClientCwSettings(settings: CWSettings): CWSettings {
  const normalized = normalizeClientCwSettings(settings);

  storageSet(accountScopedStorageKey(CW_SETTINGS_STORAGE_KEY), JSON.stringify(normalized));

  touchLocalCwSettingsUpdatedAt();
  // Sound settings are the learning-policy profile input: a change can alter
  // recommendation eligibility and evidence classification.
  notifyTrainingDataChange(getTrainingOwner(), true, 'settings', true);

  return normalized;
}

/**
 * Build the page-settings payload from this device's state.
 *
 * Page settings cover what syncs across devices (interface language and the
 * current lesson). The theme is deliberately absent: it is a device-local
 * preference owned by `#lib/theme.svelte.ts`.
 */
export function readClientPageSettings(
  currentLesson: number,
  maxLesson: number,
  fallbackLanguagePreference: LocalePreference
): PageSettings {
  const owner = getTrainingOwner();
  const localLang = storageGet(localePreferenceStorageKey(owner));
  // A device-wide fallback may describe a guest or a previous account; only a
  // guest may inherit it. Signed-in accounts without their own stored
  // preference start from the language their server settings define.
  const language = normalizeLocalePreference(
    localLang ?? (owner === 'unclaimed' ? fallbackLanguagePreference : null)
  );

  return {
    language,
    cur_lesson: normalizeLesson(currentLesson, maxLesson)
  };
}

export function applyClientPageSettings(
  page: PageSettings,
  maxLesson: number,
  onLocale: (preference: LocalePreference, options?: { navigate?: boolean }) => void,
  options: { applyLanguage?: boolean; navigate?: boolean; stampPreferred?: boolean } = {}
): number {
  const lesson = normalizeLesson(page.cur_lesson, maxLesson);
  const language = normalizeLocalePreference(page.language);
  const applyLanguage = options.applyLanguage ?? true;

  storageSet(pageStorageKey(CW_STORAGE_KEYS.lesson), String(lesson));
  if (applyLanguage) storageSet(localePreferenceStorageKey(getTrainingOwner()), language);

  if (applyLanguage && (language === 'auto' || isLocale(language))) {
    onLocale(language, { navigate: options.navigate });
  }

  if (options.stampPreferred !== false) touchLocalPageSettingsUpdatedAt();

  return lesson;
}

export async function restoreSettingsFromServer(): Promise<{ cw: CWSettings; page: PageSettings }> {
  const session = getAuthSession();
  const settings = await getSettings();
  assertAuthSessionCurrent(session);
  return { cw: settings.cw_settings, page: settings.page_settings };
}

export async function reconcileSettingsWithServer(args: {
  maxLesson: number;
  fallbackLanguagePreference: LocalePreference;
  onLocale: (preference: LocalePreference, options?: { navigate?: boolean }) => void;
}): Promise<void> {
  if (typeof localStorage === 'undefined') return;

  const session = getAuthSession();
  const owner = getTrainingOwner();
  const languageAtStart = languageWrite;
  const settings = await getSettings();
  assertAuthSessionCurrent(session);

  const serverCw = normalizeClientCwSettings(settings.cw_settings);
  const serverPage: PageSettings = {
    language: normalizeLocalePreference(settings.page_settings.language),
    cur_lesson: normalizeLesson(settings.page_settings.cur_lesson, args.maxLesson)
  };

  const localCw = readClientCwSettings();
  const serverCwUpdatedAt = parseUpdatedAt(settings.cw_settings.updated_at);
  const localCwUpdatedAt = readLocalUpdatedAt(
    accountScopedStorageKey(CW_SETTINGS_UPDATED_AT_STORAGE_KEY)
  );

  if (localCwUpdatedAt > serverCwUpdatedAt) {
    await saveCWSettings(localCw);
    assertAuthSessionCurrent(session);
  } else if (serverCwUpdatedAt > localCwUpdatedAt) {
    saveClientCwSettings(serverCw);
    if (settings.cw_settings.updated_at && serverCwUpdatedAt > 0) {
      touchLocalCwSettingsUpdatedAt(settings.cw_settings.updated_at);
    }
  }

  // Ignore a settings snapshot overtaken by a language choice.
  if (owner !== getTrainingOwner() || languageAtStart !== languageWrite) return;
  const pendingLanguage = storageGet(pendingLanguageKey());
  if (pendingLanguage) {
    await savePageLanguagePreference(normalizeLocalePreference(pendingLanguage), args.maxLesson);
    return;
  }
  const localPage = readClientPageSettings(
    readStoredLesson(args.maxLesson),
    args.maxLesson,
    args.fallbackLanguagePreference
  );

  const serverPageUpdatedAt = parseUpdatedAt(settings.page_settings.updated_at);
  const localPageUpdatedAt = readLocalUpdatedAt(
    pageStorageKey(PAGE_SETTINGS_UPDATED_AT_STORAGE_KEY)
  );
  const hasLocalLanguage = storageGet(localePreferenceStorageKey(owner)) !== null;

  if (localPageUpdatedAt > serverPageUpdatedAt) {
    await savePageSettings(localPage);
    assertAuthSessionCurrent(session);
  } else if (serverPageUpdatedAt > localPageUpdatedAt || !hasLocalLanguage) {
    // A new account/device adopts its account language explicitly; a passive
    // refresh keeps the current URL while the stored preference is updated.
    applyClientPageSettings(serverPage, args.maxLesson, args.onLocale, {
      navigate: !hasLocalLanguage,
      stampPreferred: false
    });
    if (settings.page_settings.updated_at && serverPageUpdatedAt > 0) {
      touchLocalPageSettingsUpdatedAt(settings.page_settings.updated_at);
    }
  }
}
