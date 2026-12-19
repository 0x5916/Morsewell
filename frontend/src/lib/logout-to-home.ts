import { goto } from '$app/navigation';
import { isAuthStorageBlocked, logout } from './auth';
import { localizedHref } from './i18n.svelte';
import { learningSyncState } from './learning-sync.svelte';
import { trainingSyncState } from './training-sync.svelte';

export function logoutToHome() {
  const waiting =
    [trainingSyncState, learningSyncState].some(
      (state) => state.pending || state.syncing || state.error || state.rejected || !state.synced
    ) ||
    learningSyncState.blocked ||
    learningSyncState.unavailable;
  // Local sign-out is synchronous. A delayed network response must not
  // navigate away from a subsequent login.
  void logout();
  void goto(localizedHref('/'), {
    state: { signedOut: isAuthStorageBlocked() ? 'blocked' : waiting ? 'waiting' : 'done' }
  });
}
