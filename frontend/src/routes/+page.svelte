<script lang="ts">
  import { onMount } from 'svelte';
  import WhatsNew from '#lib/components/WhatsNew.svelte';
  import {
    ArrowRight,
    ChevronRight,
    CircleAlert,
    CircleCheck,
    Dumbbell,
    Radio
  } from '@lucide/svelte';
  import { prepareCheckLink } from '#lib/check-start-intent.ts';
  import { page } from '$app/state';
  import { user } from '#lib/auth.ts';
  import { homeLessonLink } from '#lib/components/home/home-lesson-link.ts';
  import { resolveHomeView } from '#lib/components/home/home-view.ts';
  import { writeHomeHistoryHint } from '#lib/home-history-hint.ts';
  import HomeLanding from '#lib/components/home/HomeLanding.svelte';
  import LearningRefreshNotice from '#lib/components/LearningRefreshNotice.svelte';
  import PracticeActivity from '#lib/components/progress/PracticeActivity.svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import { loadLearningPilotHistory } from '#lib/data/learning-pilot.ts';
  import { loadHomeDashboard, type HomeDashboard } from '#lib/data/home-dashboard.ts';
  import { closeTrainingDb, openTrainingDb } from '#lib/data/training-db.ts';
  import { localizedHref as href } from '#lib/i18n.svelte.ts';
  import { MorseTableIcon } from '#lib/navigation-icons.ts';
  import { learningData } from '#lib/learning-data-state.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { subscribeTrainingSync, trainingSyncState } from '#lib/training-sync.svelte.ts';
  import { getTrainingOwner, tryGetTrainingOwner } from '#lib/training-owner.ts';
  import { consumeTrainingVisit, hasLegacyLearningActivity } from '#lib/whats-new.ts';

  const snapshot = $derived(learningData.snapshot);
  const learningSettled = $derived(
    learningData.snapshot !== null || learningData.phase === 'failed'
  );

  // Keep the prerendered landing page until local history chooses a layout.
  // Authenticated learners get a neutral dashboard placeholder instead of the
  // marketing landing; guests keep the landing until local activity proves a
  // dashboard is the right shell. Internal navigation reuses the shared
  // projection, so a known learner never repaints the landing.
  let dashboardChosen = $state(false);
  let loading = $state(true);
  let loadError = $state(false);
  let dashboard = $state.raw<HomeDashboard | null>(null);
  const homeView = $derived(
    resolveHomeView({
      authenticated: Boolean($user),
      dashboardChosen,
      dashboardLoaded: dashboard !== null,
      hasLearningEvidence: Boolean(
        snapshot?.hasProspectiveEvidence || snapshot?.knownCharacters.length
      )
    })
  );
  const dashboardVisible = $derived(homeView === 'dashboard');
  let mounted = false;
  let loadVersion = 0;
  let loadedOwner: string | null = null;
  let shellOwner: string | null = null;
  let activeDb: IDBDatabase | null = null;
  let recentReview = $state(false);
  let afterTraining = $state(false);
  let legacyActivity = $state(false);
  // Use loaded local history, never the pre-paint home-history-hint, to identify existing learners.
  const hasExistingActivity = $derived(
    Boolean(
      legacyActivity ||
      dashboard?.hasActivity ||
      dashboard?.unfinishedSession ||
      dashboard?.savedSession ||
      snapshot?.hasProspectiveEvidence ||
      snapshot?.knownCharacters.length
    )
  );
  const hasActiveTraining = $derived(
    Boolean(dashboard?.unfinishedSession || dashboard?.savedSession)
  );
  const lessonLink = $derived(
    homeLessonLink({
      dashboard,
      snapshot,
      recentReview,
      historyFailed: learningData.phase === 'failed'
    })
  );

  async function loadHome() {
    const resolved = tryGetTrainingOwner();
    if (!resolved.ok) {
      // Never keep the previous owner's dashboard shell on an owner-resolution
      // failure; the shared recovery surface owns the page instead.
      dashboardChosen = false;
      dashboard = null;
      shellOwner = null;
      loadError = true;
      loading = false;
      return;
    }
    const owner = resolved.owner;
    if (shellOwner !== null && shellOwner !== owner) {
      // Account change: never keep the previous learner's dashboard shell.
      dashboardChosen = false;
      dashboard = null;
      loading = true;
    }
    shellOwner = owner;
    const version = ++loadVersion;
    // Keep this owner's last result visible while sync refreshes it.
    if (owner !== loadedOwner) {
      loadedOwner = null;
      dashboard = null;
      recentReview = false;
      loading = true;
    }
    loadError = false;
    if (activeDb) closeTrainingDb(activeDb);
    activeDb = null;
    const current = () => mounted && version === loadVersion && owner === getTrainingOwner();
    let db: IDBDatabase | null = null;
    try {
      db = await openTrainingDb();
      if (!current()) return;
      activeDb = db;
      const result = await loadHomeDashboard(db, owner, new Date().toISOString());
      try {
        const reviews = await loadLearningPilotHistory(owner);
        if (current())
          recentReview = reviews.some(
            (review) =>
              review.status === 'completed' &&
              review.completedAt &&
              Date.parse(review.completedAt) <= Date.now() &&
              Date.parse(review.completedAt) >= Date.now() - 14 * 86400000
          );
      } catch {
        // Local review storage must not prevent access to existing lessons/history.
        if (current()) recentReview = false;
      }
      if (current()) {
        dashboard = result;
        loadedOwner = owner;
        if (Boolean($user || result.unfinishedSession || result.savedSession) || result.hasActivity)
          dashboardChosen = true;
      }
    } catch {
      if (current()) {
        loadError = true;
        dashboardChosen = true;
      }
    } finally {
      if (db) closeTrainingDb(db);
      if (activeDb === db) activeDb = null;
      if (current()) loading = false;
    }
  }

  $effect(() => {
    if (typeof window === 'undefined') return;
    const resolved = learningData.snapshot !== null;
    // The pre-paint hints are only for the hydration window. Once the shared
    // projection resolves (or an account owns the shell), drop the attributes
    // and timers so the resolver's placeholder classes are the only source of
    // boot-placeholder visibility.
    if (resolved || learningData.ownerKey !== 'unclaimed') {
      delete document.documentElement.dataset.homeHint;
      clearTimeout(window.__morsewellHomeHintTimer);
      // Account projections never use the guest-history hint; leaving a stale
      // device flag would show the dashboard placeholder to a guest who later
      // has no history at all.
      if (learningData.ownerKey !== 'unclaimed') writeHomeHistoryHint(false);
    }
    if (learningData.ownerKey !== 'unclaimed') return;
    if (!learningData.snapshot) {
      if (learningData.phase === 'failed') writeHomeHistoryHint(false);
      return;
    }
    writeHomeHistoryHint(
      Boolean(snapshot?.hasProspectiveEvidence || snapshot?.knownCharacters.length)
    );
  });

  onMount(() => {
    legacyActivity = hasLegacyLearningActivity();
    afterTraining = consumeTrainingVisit();
    mounted = true;
    let revision = '';
    const unsubscribe = subscribeTrainingSync(({ owner, version }) => {
      const next = `${owner}:${version}`;
      if (revision === next) return;
      revision = next;
      void loadHome();
    });
    return () => {
      unsubscribe();
      mounted = false;
      loadVersion++;
      if (activeDb) closeTrainingDb(activeDb);
    };
  });
</script>

<WhatsNew
  automatic
  ready={!loading && learningSettled}
  hasActivity={hasExistingActivity}
  activeTraining={hasActiveTraining}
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
<div
  class="page-narrow page-stack home-boot"
  class:home-boot--hidden={homeView !== 'placeholder'}
  aria-hidden={homeView !== 'placeholder'}
>
  {#if homeView === 'placeholder'}
    <p class="sr-only" role="status">{m.common_loading()}</p>
  {/if}
  <div class="flex items-center justify-between gap-3 min-h-[2.5rem]">
    <span class="skeleton home-boot-title"></span>
    <span class="skeleton home-boot-link"></span>
  </div>
  <div class="home-boot-links grid gap-3">
    <span class="skeleton home-boot-card"></span>
    <span class="skeleton home-boot-card"></span>
    <span class="skeleton home-boot-card"></span>
  </div>
  <div class="grid gap-4">
    <span class="skeleton home-boot-progress-title"></span>
    <span class="skeleton home-boot-progress-body"></span>
  </div>
</div>
{#if dashboardVisible}
  <div class="page-narrow page-stack home-dashboard">
    <LearningRefreshNotice />
    <header class="flex items-center justify-between flex-wrap gap-y-1 gap-x-3">
      <h1 class="page-title">{m.home_dashboard_title()}</h1>
      <a class="link browse-lessons" href={href('/morse/learn')}>
        {m.home_all_lessons()}<ArrowRight size={16} aria-hidden="true" />
      </a>
    </header>
    {#if !$user && trainingSyncState.owner === 'unclaimed'}<p class="field-hint">
        {m.guest_progress()}
      </p>{/if}
    <nav aria-label={m.home_go_title()}>
      <ul class="training-links grid gap-3 m-0 p-0 list-none">
        <li>
          <a
            class="training-link training-link--recommended"
            href={href(lessonLink.path)}
            onclick={prepareCheckLink}
          >
            <Radio size={24} aria-hidden="true" />
            <span>
              <strong class="training-title">{lessonLink.title}</strong>
              {#if lessonLink.hint}<span
                  class="lesson-hint block mt-2 type-sm leading-normal text-accent"
                  >{lessonLink.hint}</span
                >{/if}
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </a>
        </li>
        {#if !lessonLink.path.startsWith('/morse/practice')}<li>
            <a class="training-link" href={href('/morse/practice')}>
              <Dumbbell size={24} aria-hidden="true" />
              <span>
                <strong class="training-title">{m.nav_practice()}</strong>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </a>
          </li>{/if}
        <li>
          <a class="training-link" href={href('/morse')}>
            <MorseTableIcon size={24} aria-hidden="true" />
            <strong class="training-title">{m.morse_title()}</strong>
            <ChevronRight size={18} aria-hidden="true" />
          </a>
        </li>
      </ul>
    </nav>
    <section class="home-progress" aria-labelledby="home-progress-title">
      <div class="progress-heading flex items-center justify-between flex-wrap gap-3">
        <h2 id="home-progress-title">{m.nav_progress()}</h2>
        <a class="link" href={href('/morse/progress')}
          >{m.home_view_progress()}<ArrowRight size={16} aria-hidden="true" /></a
        >
      </div>
      {#if loading}
        <div class="skeleton progress-skeleton" role="status">
          <span class="sr-only">{m.common_loading()}</span>
        </div>
      {:else if loadError}
        <p role="alert" class="body-text">{m.progress_load_error()}</p>
        <button type="button" class="btn-primary" onclick={loadHome}>{m.progress_retry()}</button>
      {:else if dashboard?.hasActivity}
        <PracticeActivity {...dashboard.summary} />
      {:else}
        <p class="body-text">{m.progress_empty_description()}</p>
      {/if}
      {#if dashboard}
        <TrainingSyncStatus {...trainingSyncState} />
      {/if}
    </section>
  </div>
{:else if homeView === 'landing'}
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
  .browse-lessons,
  .progress-heading a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--answer-target-min);
    font-size: var(--text-sm);
  }
  .training-link.training-link--recommended {
    background: var(--banner-cta-bg);
    border: 1px solid var(--banner-cta-border);
    border-radius: var(--radius-md);
    color: var(--banner-cta-fg);
    padding: var(--space-6) var(--space-5);
  }
  .training-link.training-link--recommended:hover {
    background: var(--banner-cta-hover);
  }
  .training-link.training-link--recommended:active {
    background: var(--banner-cta-active);
  }
  .training-link.training-link--recommended :global(svg) {
    color: var(--banner-cta-fg);
  }
  .training-link.training-link--recommended .lesson-hint {
    color: color-mix(in oklab, var(--banner-cta-fg) 84%, transparent);
  }
  .training-link {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-3);
    min-height: var(--answer-target-min);
    color: var(--text-primary);
    text-decoration: none;
    overflow-wrap: anywhere;
    padding: var(--space-3) var(--space-2);
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    height: 100%;
    transition:
      background-color var(--transition-fast) var(--ease-smooth),
      border-color var(--transition-fast) var(--ease-smooth);
  }
  .training-link:not(.training-link--recommended):hover {
    background: var(--bg-inset);
  }
  .training-link:not(.training-link--recommended):active {
    background: var(--selection-bg);
  }
  .training-links li:not(:first-child) + li {
    border-top: 1px solid color-mix(in oklab, var(--border) 55%, transparent);
  }
  @media (min-width: 36rem) {
    .training-links li:not(:first-child) + li {
      border-top: 0;
    }
  }
  .training-link :global(svg) {
    color: var(--text-secondary);
  }
  .training-link:not(.training-link--recommended):hover :global(svg) {
    color: var(--accent);
  }
  .training-link--recommended .training-title {
    font-size: var(--text-xl);
  }
  .training-title {
    font-size: var(--text-base);
    font-weight: 600;
  }
  .home-progress {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-4);
    margin-top: var(--space-8);
    padding: var(--space-6) 0 0;
    background: transparent;
    border: 0;
    border-top: 1px solid color-mix(in oklab, var(--border) 70%, transparent);
    border-radius: 0;
  }
  .progress-heading {
    padding-bottom: 0;
  }
  .progress-heading h2 {
    margin: 0;
    font-size: var(--text-lg);
    font-weight: 600;
  }
  .progress-skeleton {
    min-height: 8rem;
  }
  /* Neutral dashboard-shaped placeholder while an authenticated learner's
     local data resolves; geometry approximates the real dashboard. */
  .home-boot {
    display: none;
  }
  .home-boot:not(.home-boot--hidden) {
    display: block;
  }
  :global(html[data-auth-hint='present']) .home-boot,
  :global(html[data-home-hint='history']) .home-boot {
    display: block;
  }
  .home-boot-title {
    width: min(16rem, 50%);
    height: 2rem;
  }
  .home-boot-link {
    width: 7rem;
    height: 1.25rem;
  }
  .home-boot-card {
    display: block;
    min-height: 5.5rem;
    border-radius: var(--radius-md);
  }
  .home-boot-progress-title {
    width: 10rem;
    height: 1.75rem;
  }
  .home-boot-progress-body {
    display: block;
    min-height: 8rem;
    border-radius: var(--radius-md);
  }
  @media (min-width: 36rem) {
    .training-links,
    .home-boot-links {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      column-gap: var(--space-6);
    }
    .training-links li:first-child,
    .training-links li:nth-child(2):last-child,
    .home-boot-card:first-child {
      grid-column: 1/-1;
    }
  }
</style>
