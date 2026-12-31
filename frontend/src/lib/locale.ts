import { baseLocale, isLocale, locales, localizeHref } from '#lib/paraglide/runtime.js';

export type Locale = (typeof locales)[number];
export type LocalePreference = Locale | 'auto';
export const LOCALE_PREFERENCE_STORAGE_KEY = 'PARAGLIDE_LOCALE_PREF';

const DISPLAY: Record<Locale, string> = {
  en: 'English',
  de: 'Deutsch',
  ja: '日本語',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文'
};

export const localePreferenceStorageKey = (owner: string) =>
  owner === 'unclaimed'
    ? LOCALE_PREFERENCE_STORAGE_KEY
    : `${LOCALE_PREFERENCE_STORAGE_KEY}.${owner}`;

export function localizeAppHref(path: string, locale: Locale): string {
  const href = localizeHref(path, { locale }),
    home = `/${locale}/`;
  return href === home || href.startsWith(`${home}?`) || href.startsWith(`${home}#`)
    ? `/${locale}${href.slice(home.length)}`
    : href;
}

export const normalizeLocalePreference = (v: string | null | undefined): LocalePreference =>
  !v || v === 'auto' ? 'auto' : (matchLocaleCandidate(v) ?? 'auto');

export function matchLocaleCandidate(input: string | null | undefined): Locale | null {
  const cleaned = input?.trim();
  if (!cleaned) return null;
  if (isLocale(cleaned)) return cleaned as Locale;
  const lower = cleaned.toLowerCase();
  const find = (fn: (l: string) => boolean) =>
    locales.find((l) => fn(l.toLowerCase())) as Locale | undefined;
  const exact = find((l) => l === lower);
  if (exact) return exact;
  const base = lower.split('-')[0];
  if (base === 'zh') {
    try {
      const script = new Intl.Locale(cleaned).maximize().script?.toLowerCase();
      const zh = find((l) => l === `zh-${script}`);
      if (zh) return zh;
    } catch {
      return null;
    }
  }
  return find((l) => l.split('-')[0] === base) ?? null;
}

export function detectLocaleFromAcceptedLanguages(candidates: readonly string[]): Locale {
  for (const c of candidates) {
    const matched = matchLocaleCandidate(c);
    if (matched) return matched;
  }
  return baseLocale as Locale;
}
export const getLocaleLongLabel = (locale: Locale) => DISPLAY[locale] ?? locale;
