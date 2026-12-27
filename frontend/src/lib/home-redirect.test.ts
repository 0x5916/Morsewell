import { describe, expect, it } from 'vitest';
import { shouldRedirectHomeToLearn } from './home-redirect';

describe('shouldRedirectHomeToLearn', () => {
  it('keeps first-time guests on the Welcome page', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: false,
        hasLocalDbActivity: false,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(false);
  });

  it('redirects signed-in learners to Learn', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: true,
        hasSnapshotActivity: false,
        hasLocalDbActivity: false,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(true);
  });

  it('redirects guests with local snapshot, IndexedDB, or legacy progress to Learn', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: true,
        hasLocalDbActivity: false,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(true);
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: false,
        hasLocalDbActivity: true,
        hasLegacyActivity: false,
        preserveLandingNotice: false
      })
    ).toBe(true);
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: false,
        hasLocalDbActivity: false,
        hasLegacyActivity: true,
        preserveLandingNotice: false
      })
    ).toBe(true);
  });

  it('preserves the landing route when displaying a sign-out or account-deletion notice', () => {
    expect(
      shouldRedirectHomeToLearn({
        authenticated: false,
        hasSnapshotActivity: true,
        hasLocalDbActivity: true,
        hasLegacyActivity: true,
        preserveLandingNotice: true
      })
    ).toBe(false);
  });
});
