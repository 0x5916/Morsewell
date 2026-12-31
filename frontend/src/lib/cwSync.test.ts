import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_STORAGE_KEYS, CW_STORAGE_KEYS } from '#lib/storageKeys.ts';

vi.mock('#lib/api.ts', () => ({
  getSettings: vi.fn(),
  saveCWSettings: vi.fn(),
  savePageSettings: vi.fn()
}));

import { getSettings, saveCWSettings, savePageSettings } from '#lib/api.ts';
import {
  readPracticeSetup,
  savePracticeSetup,
  clearPracticeLesson,
  saveDeviceVolume,
  readDeviceVolume,
  readClientCwSettings,
  readClientPageSettings,
  reconcileSettingsWithServer,
  restoreSettingsFromServer,
  savePageLanguagePreference,
  saveClientCwSettings
} from '#lib/cwSync.ts';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function tokenFor(subject: string): string {
  const payload = btoa(JSON.stringify({ sub: subject, exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `fixture.${payload}.fixture`;
}

function setAccount(username: string): void {
  const subject = username === 'alice' ? ALICE_ID : BOB_ID;
  localStorage.setItem(AUTH_STORAGE_KEYS.username, username);
  localStorage.setItem(AUTH_STORAGE_KEYS.accessToken, tokenFor(subject));
}

const lessonKey = (subject?: string) =>
  `${CW_STORAGE_KEYS.lesson}${subject ? `.account:${subject}` : '.unclaimed'}`;
const pageUpdatedKey = (subject?: string) =>
  `${CW_STORAGE_KEYS.pageSettingsUpdatedAt}${subject ? `.account:${subject}` : '.unclaimed'}`;

const settings = {
  cw_settings: {
    char_wpm: 25,
    eff_wpm: 15,
    freq: 650,
    start_delay: 1,
    updated_at: '2025-01-01T00:00:00Z'
  },
  page_settings: { language: 'ja', cur_lesson: 3, updated_at: '2025-01-01T00:00:00Z' }
};

beforeEach(() => {
  vi.clearAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal('window', {});
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key)
  });
  setAccount('alice');
  vi.mocked(getSettings).mockResolvedValue(settings);
  vi.mocked(saveCWSettings).mockResolvedValue(undefined);
  vi.mocked(savePageSettings).mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllGlobals());

describe('settings synchronization session boundaries', () => {
  it('does not apply settings returned for an earlier account', async () => {
    const pending = deferred<typeof settings>();
    vi.mocked(getSettings).mockReturnValueOnce(pending.promise);
    const onLocale = vi.fn();
    const reconcile = reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'en',
      onLocale
    });
    const rejected = expect(reconcile).rejects.toMatchObject({ name: 'AbortError' });
    setAccount('bob');
    pending.resolve(settings);
    await rejected;
    expect(localStorage.getItem(CW_STORAGE_KEYS.cwSettings)).toBeNull();
    expect(localStorage.getItem(lessonKey(ALICE_ID))).toBeNull();
    expect(localStorage.getItem(lessonKey(BOB_ID))).toBeNull();
    expect(onLocale).not.toHaveBeenCalled();
    expect(saveCWSettings).not.toHaveBeenCalled();
    expect(savePageSettings).not.toHaveBeenCalled();
  });

  it('does not continue reconciliation after an account changes during CW upload', async () => {
    saveClientCwSettings({ char_wpm: 22, eff_wpm: 12, freq: 620, start_delay: 0.5 });
    const pending = deferred<void>();
    vi.mocked(saveCWSettings).mockReturnValueOnce(pending.promise);
    const onLocale = vi.fn();
    const reconcile = reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'en',
      onLocale
    });
    const rejected = expect(reconcile).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(saveCWSettings).toHaveBeenCalledTimes(1));
    setAccount('bob');
    pending.resolve(undefined);
    await rejected;
    expect(savePageSettings).not.toHaveBeenCalled();
    expect(onLocale).not.toHaveBeenCalled();
    expect(localStorage.getItem(lessonKey(ALICE_ID))).toBeNull();
  });

  it('uses page edits made while a CW upload is pending', async () => {
    saveClientCwSettings({ char_wpm: 22, eff_wpm: 12, freq: 620, start_delay: 0.5 });
    const pending = deferred<void>();
    vi.mocked(saveCWSettings).mockReturnValueOnce(pending.promise);
    const onLocale = vi.fn();
    const reconcile = reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'en',
      onLocale
    });
    await vi.waitFor(() => expect(saveCWSettings).toHaveBeenCalledTimes(1));
    localStorage.setItem(lessonKey(ALICE_ID), '7');
    localStorage.setItem(pageUpdatedKey(ALICE_ID), '2026-02-01T00:00:00Z');
    pending.resolve(undefined);
    await reconcile;
    expect(savePageSettings).toHaveBeenCalledWith({ language: 'auto', cur_lesson: 7 });
    expect(onLocale).not.toHaveBeenCalled();
  });

  it('applies newer server settings for the current account', async () => {
    const onLocale = vi.fn();
    await reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'en',
      onLocale
    });
    expect(readClientCwSettings()).toMatchObject({
      char_wpm: 25,
      freq: 650
    });
    expect(localStorage.getItem(lessonKey(ALICE_ID))).toBe('3');
    expect(onLocale).toHaveBeenCalledWith('ja', { navigate: true });
  });

  it('keeps sound settings partitioned by immutable account ID', () => {
    setAccount('alice');
    saveClientCwSettings({ char_wpm: 22, eff_wpm: 10, freq: 620, start_delay: 0.5 });
    expect(readClientCwSettings()).toMatchObject({ char_wpm: 22, freq: 620 });

    setAccount('bob');
    expect(readClientCwSettings()).toMatchObject({ char_wpm: 20, freq: 600 });

    setAccount('alice');
    expect(readClientCwSettings()).toMatchObject({ char_wpm: 22, freq: 620 });
  });

  it('does not upload the previous account settings to a new account', async () => {
    setAccount('alice');
    saveClientCwSettings({ char_wpm: 22, eff_wpm: 10, freq: 620, start_delay: 0.5 });
    setAccount('bob');
    vi.mocked(getSettings).mockResolvedValueOnce({
      cw_settings: {
        char_wpm: 20,
        eff_wpm: 12,
        freq: 600,
        start_delay: 0.5,
        updated_at: '0001-01-01T00:00:00Z'
      },
      page_settings: {
        language: 'en',
        cur_lesson: 1,
        updated_at: '0001-01-01T00:00:00Z'
      }
    });

    await reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'en',
      onLocale: vi.fn()
    });

    expect(saveCWSettings).not.toHaveBeenCalled();
    expect(readClientCwSettings()).toMatchObject({ char_wpm: 20, freq: 600 });
  });

  it('keeps guest sound settings separate from signed-in accounts', () => {
    setAccount('alice');
    saveClientCwSettings({ char_wpm: 22, eff_wpm: 10, freq: 620, start_delay: 0.5 });

    localStorage.removeItem(AUTH_STORAGE_KEYS.username);
    localStorage.removeItem(AUTH_STORAGE_KEYS.accessToken);
    expect(readClientCwSettings()).toMatchObject({ char_wpm: 20, freq: 600 });
    saveClientCwSettings({ char_wpm: 18, eff_wpm: 9, freq: 700, start_delay: 0 });
    expect(readClientCwSettings()).toMatchObject({ char_wpm: 18, freq: 700 });

    setAccount('alice');
    expect(readClientCwSettings()).toMatchObject({ char_wpm: 22, freq: 620 });
  });

  it('does not upload a guest lesson preference to a fresh account or another account', async () => {
    localStorage.removeItem(AUTH_STORAGE_KEYS.username);
    localStorage.removeItem(AUTH_STORAGE_KEYS.accessToken);
    localStorage.setItem(lessonKey(), '20');
    localStorage.setItem(pageUpdatedKey(), '2026-02-01T00:00:00Z');

    for (const subject of [ALICE_ID, BOB_ID]) {
      setAccount(subject === ALICE_ID ? 'alice' : 'bob');
      vi.mocked(getSettings).mockResolvedValueOnce({
        cw_settings: {
          char_wpm: 20,
          eff_wpm: 12,
          freq: 600,
          start_delay: 0.5,
          updated_at: '0001-01-01T00:00:00Z'
        },
        page_settings: { language: 'en', cur_lesson: 1, updated_at: '0001-01-01T00:00:00Z' }
      });
      await reconcileSettingsWithServer({
        maxLesson: 40,
        fallbackLanguagePreference: 'en',
        onLocale: vi.fn()
      });
      expect(savePageSettings).not.toHaveBeenCalled();
      expect(localStorage.getItem(lessonKey(subject))).toBe('1');
    }
    expect(localStorage.getItem(lessonKey())).toBe('20');
  });

  it('keeps language preferences isolated between guests and accounts', async () => {
    localStorage.removeItem(AUTH_STORAGE_KEYS.username);
    localStorage.removeItem(AUTH_STORAGE_KEYS.accessToken);
    localStorage.setItem('PARAGLIDE_LOCALE_PREF', 'de');
    localStorage.setItem(lessonKey(), '20');
    localStorage.setItem(pageUpdatedKey(), '2026-02-01T00:00:00Z');
    const languageKey = (subject: string) => `PARAGLIDE_LOCALE_PREF.account:${subject}`;

    // Guest Deutsch and lesson 20 never become a fresh account's defaults.
    const onLocale = vi.fn();
    vi.mocked(getSettings).mockResolvedValueOnce({
      cw_settings: {
        char_wpm: 20,
        eff_wpm: 12,
        freq: 600,
        start_delay: 0.5,
        updated_at: '0001-01-01T00:00:00Z'
      },
      page_settings: { language: 'auto', cur_lesson: 1, updated_at: '0001-01-01T00:00:00Z' }
    });
    setAccount('alice');
    await reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'de',
      onLocale
    });
    expect(savePageSettings).not.toHaveBeenCalled();
    expect(onLocale).toHaveBeenCalledWith('auto', { navigate: true });
    expect(localStorage.getItem(languageKey(ALICE_ID))).toBe('auto');
    expect(localStorage.getItem('PARAGLIDE_LOCALE_PREF')).toBe('de');
    expect(localStorage.getItem(lessonKey(ALICE_ID))).toBe('1');

    // Alice explicitly chooses Deutsch; a different account starts from its own
    // server settings, not Alice's stored language.
    localStorage.setItem(languageKey(ALICE_ID), 'de');
    onLocale.mockClear();
    vi.mocked(getSettings).mockResolvedValueOnce({
      cw_settings: {
        char_wpm: 20,
        eff_wpm: 12,
        freq: 600,
        start_delay: 0.5,
        updated_at: '0001-01-01T00:00:00Z'
      },
      page_settings: { language: 'auto', cur_lesson: 1, updated_at: '0001-01-01T00:00:00Z' }
    });
    setAccount('bob');
    await reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'de',
      onLocale
    });
    expect(savePageSettings).not.toHaveBeenCalled();
    expect(onLocale).toHaveBeenCalledWith('auto', { navigate: true });
    expect(localStorage.getItem(languageKey(BOB_ID))).toBe('auto');
    expect(localStorage.getItem(languageKey(ALICE_ID))).toBe('de');
    expect(readClientPageSettings(1, 40, 'de').language).toBe('auto');
  });

  it('preserves the server lesson on language changes and skips guests', async () => {
    localStorage.setItem(lessonKey(ALICE_ID), '7');
    setAccount('alice');
    await savePageLanguagePreference('de', 40);
    expect(savePageSettings).toHaveBeenCalledWith({ language: 'de', cur_lesson: 3 });
    vi.mocked(savePageSettings).mockClear();
    localStorage.removeItem(AUTH_STORAGE_KEYS.username);
    localStorage.removeItem(AUTH_STORAGE_KEYS.accessToken);
    await savePageLanguagePreference('de', 40);
    expect(savePageSettings).not.toHaveBeenCalled();
  });

  it('does not send a language choice across an account switch', async () => {
    const pending = deferred<typeof settings>();
    vi.mocked(getSettings).mockReturnValueOnce(pending.promise);
    const save = savePageLanguagePreference('ja', 40);
    await vi.waitFor(() => expect(getSettings).toHaveBeenCalled());
    setAccount('bob');
    pending.resolve(settings);
    await expect(save).rejects.toMatchObject({ name: 'AbortError' });
    expect(savePageSettings).not.toHaveBeenCalled();
  });

  it('retries an offline language edit without uploading a stale lesson', async () => {
    vi.mocked(getSettings).mockRejectedValueOnce(new Error('offline'));
    await expect(savePageLanguagePreference('de', 40)).rejects.toThrow('offline');
    await reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'en',
      onLocale: vi.fn()
    });
    expect(savePageSettings).toHaveBeenCalledWith({ language: 'de', cur_lesson: 3 });
  });

  it('does not restore a stale language after an explicit save', async () => {
    const stale = deferred<typeof settings>();
    vi.mocked(getSettings).mockReturnValueOnce(stale.promise);
    const onLocale = vi.fn();
    const reconcile = reconcileSettingsWithServer({
      maxLesson: 40,
      fallbackLanguagePreference: 'en',
      onLocale
    });
    await savePageLanguagePreference('de', 40);
    stale.resolve(settings);
    await reconcile;
    expect(onLocale).not.toHaveBeenCalled();
  });

  it('fences restore results after switching accounts', async () => {
    const pending = deferred<typeof settings>();
    vi.mocked(getSettings).mockReturnValueOnce(pending.promise);
    const restore = restoreSettingsFromServer();
    const rejected = expect(restore).rejects.toMatchObject({ name: 'AbortError' });
    setAccount('bob');
    pending.resolve(settings);
    await rejected;
  });
});

it('isolates practice choices by owner but shares device volume including mute', () => {
  localStorage.removeItem(AUTH_STORAGE_KEYS.accessToken);
  localStorage.setItem(lessonKey(), '4');
  expect(readPracticeSetup(39)).toEqual({ initialMode: 'groups', lesson: 4 });
  savePracticeSetup('callsigns', 39);
  saveDeviceVolume(0);
  expect(readPracticeSetup(39)).toEqual({ initialMode: 'callsigns', lesson: 39 });
  expect(localStorage.getItem(lessonKey())).toBe('4');
  setAccount('alice');
  expect(readPracticeSetup(39)).toEqual({ initialMode: 'groups', lesson: 1 });
  expect(readDeviceVolume()).toBe(0);
  savePracticeSetup('words', 10);
  clearPracticeLesson();
  expect(readPracticeSetup(39)).toEqual({ initialMode: 'words', lesson: 1 });
});

it('clamps effective speed to character speed when saving and reading CW settings', () => {
  const saved = saveClientCwSettings({ char_wpm: 12, eff_wpm: 25, freq: 600, start_delay: 0.5 });
  expect(saved).toMatchObject({ char_wpm: 12, eff_wpm: 12 });
  expect(readClientCwSettings()).toMatchObject({ char_wpm: 12, eff_wpm: 12 });
});

it('stamps server updated_at directly on CW pull without a transient current timestamp', async () => {
  const cwUpdatedKey = `${CW_STORAGE_KEYS.cwSettingsUpdatedAt}.account.${ALICE_ID}`;
  const writes: string[] = [];
  const origSet = localStorage.setItem;
  localStorage.setItem = (key: string, value: string) => {
    if (key === cwUpdatedKey) writes.push(value);
    origSet(key, value);
  };
  await reconcileSettingsWithServer({
    maxLesson: 40,
    fallbackLanguagePreference: 'en',
    onLocale: vi.fn()
  });
  expect(writes).toEqual([settings.cw_settings.updated_at]);
});
