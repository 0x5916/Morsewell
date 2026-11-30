/**
 * Build-time configuration for the test-environment notice.
 *
 * The notice is opt-in: only an explicit `true` enables it, so an unset or
 * misspelled deployment value leaves production untouched. Values are inlined
 * at build time by SvelteKit's `$app/env/public`, which is why the deployment
 * supplies them as build arguments rather than runtime file edits.
 */

export const TEST_ENVIRONMENT_NOTICE_STORAGE_KEY = 'test.environment.notice.dismissed.v1';

export type TestEnvironmentNoticeState = 'disabled' | 'dialog' | 'indicator';

/** Explicit opt-in only: unset, empty and `false` all keep the notice disabled. */
export function parseTestEnvironmentFlag(value: string | undefined | null): 'true' | 'false' {
  if (value === 'true') return 'true';
  if (value === undefined || value === null || value === '' || value === 'false') return 'false';
  throw new Error('PUBLIC_TEST_ENVIRONMENT must be "true" or "false" when set');
}

export function isTestEnvironmentEnabled(value: string | undefined | null): boolean {
  return parseTestEnvironmentFlag(value) === 'true';
}

/** The persistent indicator replaces the dialog once the visitor dismisses it. */
export function testEnvironmentNoticeState(
  enabled: boolean,
  dismissed: boolean
): TestEnvironmentNoticeState {
  if (!enabled) return 'disabled';
  return dismissed ? 'indicator' : 'dialog';
}

/** Domain used in the primary action label, without a leading `www.`. */
export function officialSiteHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, '');
  } catch {
    return 'morsewell.com';
  }
}

/** Validate the configurable official URL; defaults to the production site. */
export function parseOfficialSiteUrl(value: string | undefined | null): string {
  const candidate = value?.trim() ? value.trim() : 'https://morsewell.com';
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('PUBLIC_OFFICIAL_URL must be an absolute http(s) URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    throw new Error('PUBLIC_OFFICIAL_URL must be an absolute http(s) URL');
  return candidate;
}
