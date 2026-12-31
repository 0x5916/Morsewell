export const TEST_ENVIRONMENT_NOTICE_STORAGE_KEY = 'test.environment.notice.dismissed.v1';

export function parseTestEnvironmentFlag(v: string | undefined | null): 'true' | 'false' {
  if (v === 'true') return 'true';
  if (!v || v === 'false') return 'false';
  throw new Error('PUBLIC_TEST_ENVIRONMENT must be "true" or "false" when set');
}
export const isTestEnvironmentEnabled = (v: string | undefined | null) =>
  parseTestEnvironmentFlag(v) === 'true';
export const testEnvironmentNoticeState = (enabled: boolean, dismissed: boolean) =>
  !enabled ? ('disabled' as const) : dismissed ? ('indicator' as const) : ('dialog' as const);
export function officialSiteHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, '');
  } catch {
    return 'morsewell.com';
  }
}
export function parseOfficialSiteUrl(v: string | undefined | null): string {
  const candidate = v?.trim() || 'https://morsewell.com';
  try {
    if (/^https?:$/.test(new URL(candidate).protocol)) return candidate;
  } catch {
    /* invalid URL */
  }
  throw new Error('PUBLIC_OFFICIAL_URL must be an absolute http(s) URL');
}
