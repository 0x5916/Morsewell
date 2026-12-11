/**
 * The Home shell is chosen from shared application state, never from a race
 * between page-local loaders. A learner with unresolved data is shown a neutral
 * dashboard-shaped placeholder instead of the marketing landing or first-lesson
 * onboarding.
 */
export type HomeView = 'landing' | 'placeholder' | 'dashboard';

export interface HomeViewInput {
  /** Auth store says a user is signed in (after auth resolution). */
  authenticated: boolean;
  /** A previous load decided the dashboard is the right shell for this owner. */
  dashboardChosen: boolean;
  /** Dashboard data for the current owner is available. */
  dashboardLoaded: boolean;
  /** Shared learning projection has evidence for this owner. */
  hasLearningEvidence: boolean;
}

export function resolveHomeView(input: HomeViewInput): HomeView {
  if (input.dashboardChosen) return 'dashboard';
  if (input.hasLearningEvidence) {
    // A learner with local history (guest or account) must never repaint the
    // marketing landing while the dashboard data loads.
    return input.dashboardLoaded ? 'dashboard' : 'placeholder';
  }
  if (input.authenticated) return 'placeholder';
  return 'landing';
}
