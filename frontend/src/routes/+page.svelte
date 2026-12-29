<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from '$app/env';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { CircleAlert, CircleCheck } from '@lucide/svelte';
  import { user } from '#lib/auth.ts';
  import HomeLanding from '#lib/components/home/HomeLanding.svelte';
  import WhatsNew from '#lib/components/WhatsNew.svelte';
  import {
    hasLocalTrainingProgress,
    hasSnapshotTrainingProgress,
    shouldRedirectHomeToLearn
  } from '#lib/home-redirect.ts';
  import { subscribeTrainingDataChanges } from '#lib/data/training-data-events.ts';
  import {
    readHomeHistoryHint,
    readTrainingStarted,
    writeHomeHistoryHint
  } from '#lib/home-history-hint.ts';
  import { hasPendingLocaleCanonicalization, localizedHref as href } from '#lib/i18n.svelte.ts';
  import { learningData } from '#lib/learning-data-state.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { getTrainingOwner, tryGetTrainingOwner } from '#lib/training-owner.ts';
  import { subscribeTrainingSync } from '#lib/training-sync.svelte.ts';
  import { consumeTrainingVisit, hasLegacyLearningActivity } from '#lib/whats-new.ts';

  const snapshot = $derived(learningData.snapshot);
  const learningSettled = $derived(
    learningData.snapshot !== null || learningData.phase === 'failed'
  );
  const preserveLandingNotice = $derived(
    Boolean((page.state.signedOut || page.state.accountDeleted) && !$user)
  );
  const hasSnapshotActivity = $derived(hasSnapshotTrainingProgress(snapshot));

  let mounted = $state(false);
  let checkingProgress = $state(true);
  let hasLocalDbActivity = $state(false);
  let hasLegacyActivity = $state(false);
  let hasEnteredTraining = $state(false);
  let afterTraining = $state(false);
  let whatsNewReady = $state(false);
  let redirected = $state(false);
  let checkVersion = 0;

  const shouldRedirect = $derived(
    shouldRedirectHomeToLearn({
      authenticated: Boolean($user),
      hasSnapshotActivity,
      hasLocalDbActivity,
      hasLegacyActivity,
      hasEnteredTraining: learningData.ownerKey === 'unclaimed' && hasEnteredTraining,
      preserveLandingNotice
    })
  );

  const hideWelcome = $derived(
    browser &&
      !preserveLandingNotice &&
      (redirected || shouldRedirect || (checkingProgress && readHomeHistoryHint()))
  );

  function clearHomeHintAttribute() {
    if (typeof document !== 'undefined') delete document.documentElement.dataset.homeHint;
    if (typeof window !== 'undefined') clearTimeout(window.__morsewellHomeHintTimer);
  }

  function clearAuthHintAttribute() {
    if (typeof document !== 'undefined') delete document.documentElement.dataset.authHint;
    if (typeof window !== 'undefined') clearTimeout(window.__morsewellAuthHintTimer);
  }

  async function checkLocalProgress() {
    const resolved = tryGetTrainingOwner();
    if (!resolved.ok) {
      hasLocalDbActivity = false;
      checkingProgress = false;
      return;
    }
    const owner = resolved.owner;
    const version = ++checkVersion;
    const current = () => mounted && version === checkVersion && owner === getTrainingOwner();
    const found = await hasLocalTrainingProgress(owner);
    if (!current()) return;
    hasLocalDbActivity = found;
    checkingProgress = false;
  }

  $effect(() => {
    if (!browser) return;
    if (preserveLandingNotice) {
      clearHomeHintAttribute();
      clearAuthHintAttribute();
      return;
    }
    if (hasPendingLocaleCanonicalization()) return;
    if (shouldRedirect && !redirected) {
      redirected = true;
      if (learningData.ownerKey === 'unclaimed' && !$user) {
        writeHomeHistoryHint(true);
      }
      void goto(href('/morse/learn'), { replace: true });
      return;
    }
    if (!checkingProgress && learningSettled && !shouldRedirect) {
      clearHomeHintAttribute();
      if (learningData.ownerKey === 'unclaimed' && !$user) {
        writeHomeHistoryHint(false);
      }
      if (!whatsNewReady) {
        afterTraining = consumeTrainingVisit();
        whatsNewReady = true;
      }
    }
  });

  onMount(() => {
    mounted = true;
    hasLegacyActivity = hasLegacyLearningActivity();
    hasEnteredTraining = readTrainingStarted();

    if (preserveLandingNotice) {
      checkingProgress = false;
      clearHomeHintAttribute();
      clearAuthHintAttribute();
      return () => {
        mounted = false;
        checkVersion++;
      };
    }

    if (
      $user ||
      hasLegacyActivity ||
      hasSnapshotActivity ||
      (learningData.ownerKey === 'unclaimed' && hasEnteredTraining)
    ) {
      checkingProgress = false;
    }

    let revision = '';
    const unsubscribe = subscribeTrainingSync(({ owner, version }) => {
      const next = `${owner}:${version}`;
      if (revision === next) return;
      revision = next;
      hasLegacyActivity = hasLegacyLearningActivity();
      void checkLocalProgress();
    });
    const unsubscribeData = subscribeTrainingDataChanges(({ ownerKey, scope }) => {
      if (scope !== 'checkpoint' && scope !== 'learning-evidence') return;
      const resolved = tryGetTrainingOwner();
      if (!resolved.ok || resolved.owner !== ownerKey) return;
      void checkLocalProgress();
    });
    return () => {
      unsubscribe();
      unsubscribeData();
      mounted = false;
      checkVersion++;
    };
  });
</script>

<WhatsNew
  automatic
  ready={mounted && whatsNewReady && !shouldRedirect && !redirected}
  hasActivity={false}
  activeTraining={false}
  {afterTraining}
/>

{#if page.state.signedOut && !$user}
  <div class="page-narrow py-3" role="status">
    {#if page.state.signedOut === 'blocked'}
      <CircleAlert size={18} aria-hidden="true" />{m.auth_storage_error()}
    {:else}
      <p class="flex items-center gap-2">
        <CircleCheck class="shrink-0" size={18} aria-hidden="true" />{m.guest_signed_out()}
      </p>
      {#if page.state.signedOut === 'waiting'}<p class="mt-2">{m.guest_sync_waiting()}</p>{/if}
      <a
        class="link inline-flex items-center min-h-(--answer-target-min)"
        href={href('/settings#sync-storage')}>{m.guest_clear()}</a
      >
    {/if}
  </div>
{:else if page.state.accountDeleted && !$user}
  <p class="page-narrow deletion-notice" role="status">
    {#if page.state.accountDeleted === 'cleanup-failed'}
      <CircleAlert size={18} aria-hidden="true" />{m.settings_account_data_cleanup_error()}
    {:else}
      <CircleCheck size={18} aria-hidden="true" />{m.settings_account_data_deleted()}
    {/if}
  </p>
{/if}

{#if hideWelcome}
  <p class="sr-only" role="status">{m.common_loading()}</p>
{:else}
  <HomeLanding />
{/if}

<style>
  .deletion-notice {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding-block: var(--space-3);
  }
  .deletion-notice :global(svg) {
    flex: none;
  }
</style>
