import { describe, expect, it } from 'vitest';
import { resolveHomeView } from './home-view';

const base = {
  authenticated: false,
  dashboardChosen: false,
  dashboardLoaded: false,
  hasLearningEvidence: false
};

describe('home shell decision', () => {
  it('keeps the landing for a genuine first-time guest', () => {
    expect(resolveHomeView(base)).toBe('landing');
  });

  it('never repaints the landing for a guest with local activity', () => {
    expect(resolveHomeView({ ...base, hasLearningEvidence: true })).toBe('placeholder');
    expect(resolveHomeView({ ...base, dashboardLoaded: true, hasLearningEvidence: true })).toBe(
      'dashboard'
    );
  });

  it('never shows the landing or first-lesson onboarding to a signed-in learner whose data is unresolved', () => {
    expect(resolveHomeView({ ...base, authenticated: true })).toBe('placeholder');
    expect(
      resolveHomeView({
        ...base,
        authenticated: true,
        dashboardLoaded: true,
        hasLearningEvidence: false
      })
    ).toBe('placeholder');
  });

  it('shows the dashboard for a returning learner once local data is available', () => {
    expect(
      resolveHomeView({
        ...base,
        authenticated: true,
        dashboardLoaded: true,
        hasLearningEvidence: true
      })
    ).toBe('dashboard');
  });

  it('honours a chosen dashboard shell until the owner changes', () => {
    expect(resolveHomeView({ ...base, dashboardChosen: true })).toBe('dashboard');
  });
});
