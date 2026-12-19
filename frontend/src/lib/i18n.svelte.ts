import { baseLocale, locales, overwriteGetLocale } from '#lib/paraglide/runtime.js';
import { goto } from '$app/navigation';
import { migrateLegacyPreferences } from '#lib/cookies.ts';
import {
  localePreferenceStorageKey,
  matchLocaleCandidate,
  normalizeLocalePreference,
  detectLocaleFromAcceptedLanguages,
  localizeAppHref,
  type Locale,
  type LocalePreference
} from '#lib/locale.ts';
import { tryGetTrainingOwner } from '#lib/training-owner.ts';

export const lang = $state<{ value: Locale }>({ value: baseLocale as Locale });
export const langPreference = $state<{ value: LocalePreference }>({ value: 'auto' });

export type { Locale, LocalePreference };

/**
 * Locale-aware href builder for in-app links. Reads `lang.value` so links
 * re-render when the active language changes.
 */
export function localizedHref(path: string): string {
  return localizeAppHref(path, lang.value);
}

function applyDocumentLocale(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

function applyPreference(preference: LocalePreference): void {
  langPreference.value = preference;
  lang.value =
    preference === 'auto' ? detectLocaleFromAcceptedLanguages(browserLanguages()) : preference;
  overwriteGetLocale(() => lang.value);
  applyDocumentLocale(lang.value);
}

async function navigateToLocalizedPathIfNeeded(replace = false): Promise<void> {
  if (typeof window === 'undefined') return;

  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = localizeAppHref(current, lang.value);

  const currentUrl = new URL(window.location.href);
  const nextUrl = new URL(next, window.location.origin);

  if (currentUrl.href !== nextUrl.href) {
    await goto(nextUrl, { replace });
  }
}

function currentPreferenceKey(): string {
  const resolved = tryGetTrainingOwner();
  return localePreferenceStorageKey(resolved.ok ? resolved.owner : 'unclaimed');
}

/** The preference the current visitor or account stored on this device, if any. */
function readStoredPreference(): LocalePreference {
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(currentPreferenceKey());
      if (stored) return normalizeLocalePreference(stored);
    } catch {
      // Storage unavailable: fall back to the URL/browser preference.
    }
  }

  return 'auto';
}

/**
 * A static build cannot read the stored preference while prerendering, so the
 * client resolves it from localStorage before falling back to the value
 * supplied by the server-rendered data.
 */
function resolveInitialPreference(initialPreference: string): LocalePreference {
  if (typeof window === 'undefined') return normalizeLocalePreference(initialPreference);

  const stored = readStoredPreference();
  return stored === 'auto' ? normalizeLocalePreference(initialPreference) : stored;
}

/** Whether a pathname carries an explicit locale prefix (e.g. `/de/about`). */
function hasLocalePrefix(pathname: string): boolean {
  return locales.some((locale) => pathname === `/${locale}` || pathname.startsWith(`/${locale}/`));
}

/**
 * True while this document was loaded from a bare (non-localized) URL, which
 * `initializeBrowserLanguage` replaces with a locale-prefixed document before
 * the router settles. Callers that persist long-lived state on mount must wait
 * for the canonicalized document: side effects from this document would be
 * duplicated by the replacement document.
 */
export function hasPendingLocaleCanonicalization(): boolean {
  if (typeof window === 'undefined') return false;
  if (hasLocalePrefix(window.location.pathname)) return false;
  const preference = langPreference.value;
  const target =
    preference === 'auto' ? detectLocaleFromAcceptedLanguages(browserLanguages()) : preference;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return localizeAppHref(current, target) !== current;
}

export function initLang(initialLocale: string, initialPreference: string = 'auto') {
  migrateLegacyPreferences();
  // The URL owns the displayed language. Keep the prerendered text through
  // hydration even when this device's saved preference or browser differs.
  langPreference.value = resolveInitialPreference(initialPreference);
  lang.value = matchLocaleCandidate(initialLocale) ?? (baseLocale as Locale);
  overwriteGetLocale(() => lang.value);
  applyDocumentLocale(lang.value);
}

/** Follow URL changes and canonicalize bare URLs after the router has mounted. */
export async function initializeBrowserLanguage(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (hasLocalePrefix(window.location.pathname)) {
    lang.value = matchLocaleCandidate(window.location.pathname.split('/')[1])!;
    overwriteGetLocale(() => lang.value);
    applyDocumentLocale(lang.value);
    return;
  }
  // Canonicalize a bare URL with a full document navigation. Mutating
  // `lang.value` first would destroy and recreate the whole route subtree
  // (all mounts/loaders, scroll and focus) before the router replaces the URL.
  const preference = langPreference.value;
  const target =
    preference === 'auto' ? detectLocaleFromAcceptedLanguages(browserLanguages()) : preference;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = localizeAppHref(current, target);
  if (next !== current) {
    window.location.replace(next);
    return;
  }
  applyPreference(preference);
}

export function setLangPreference(
  preference: LocalePreference,
  options: { navigate?: boolean } = {}
) {
  langPreference.value = preference;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(currentPreferenceKey(), preference);
    } catch {
      // The in-memory preference still applies for this document.
    }
  }
  // Passive account reconciliation saves the preference without replacing the
  // language explicitly selected by the current URL.
  if (options.navigate === false) return;
  applyPreference(preference);
  void navigateToLocalizedPathIfNeeded().catch(() => {
    // Keep the current page usable if optional locale navigation fails.
  });
}
