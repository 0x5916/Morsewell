<script lang="ts">
  import { onMount } from 'svelte';
  import WhatsNew from '#lib/components/WhatsNew.svelte';
  import {
    ArrowRight,
    ChevronRight,
    CircleAlert,
    CircleCheck,
    Dumbbell,
    Play,
    Radio
  } from '@lucide/svelte';
  import { prepareCheckLink } from '#lib/check-start-intent.ts';
  import { page } from '$app/state';
  import { user } from '#lib/auth.ts';
  import { homeHeroView } from '#lib/components/home/home-lesson-link.ts';
  import { resolveHomeView } from '#lib/components/home/home-view.ts';
  import { writeHomeHistoryHint } from '#lib/home-history-hint.ts';
  import HomeLanding from '#lib/components/home/HomeLanding.svelte';
  import LearningRefreshNotice from '#lib/components/LearningRefreshNotice.svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import { loadLearningPilotHistory } from '#lib/data/learning-pilot.ts';
  import { loadHomeDashboard, type HomeDashboard } from '#lib/data/home-dashboard.ts';
  import { closeTrainingDb, openTrainingDb } from '#lib/data/training-db.ts';
  import { formatPercent } from '#lib/format.ts';
  import { localizedHref as href } from '#lib/i18n.svelte.ts';
  import { MorseTableIcon } from '#lib/navigation-icons.ts';
  import { learningData } from '#lib/learning-data-state.svelte.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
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
  const hero = $derived(
    homeHeroView({
      dashboard,
      snapshot,
      recentReview,
      historyFailed: learningData.phase === 'failed'
    })
  );
  const heroSubtitleParts = $derived.by(() => {
    const sub = hero.subtitle;
    if (!sub) return null;
    const match = /\d+(?:\/\d+)?\s+WPM/.exec(sub);
    if (!match) return { before: sub, speed: '', after: '' };
    return {
      before: sub.slice(0, match.index),
      speed: match[0],
      after: sub.slice(match.index + match[0].length)
    };
  });
  const totalCourseChars = LESSONS.join('').length;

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
  <div class="page-narrow home-dashboard">
    <LearningRefreshNotice />
    <header class="home-header">
      <h1 class="page-title">{m.home_dashboard_title()}</h1>
      <a class="link-quiet" href={href('/morse/learn')}>
        <span>{m.home_all_lessons()}</span>
        <ArrowRight size={15} aria-hidden="true" />
      </a>
    </header>

    <div class="home-hero-card">
      <div class="char-tile--hero" aria-hidden="true">
        {#if hero.glyph}
          <span class={['char-glyph', hero.glyph.length > 1 && 'char-glyph--multi']}
            >{hero.glyph}</span
          >
        {:else if hero.icon === 'dumbbell'}
          <Dumbbell size={26} />
        {:else if hero.icon === 'check'}
          <CircleCheck size={26} />
        {:else}
          <Radio size={26} />
        {/if}
      </div>
      <div class="home-hero-copy">
        <h2 class="home-hero-title">{hero.heading}</h2>
        {#if heroSubtitleParts}
          <p class="home-hero-sub">
            {heroSubtitleParts.before}{#if heroSubtitleParts.speed}<span class="home-hero-speed"
                >{heroSubtitleParts.speed}</span
              >{/if}{heroSubtitleParts.after}
          </p>
        {/if}
      </div>
      <a class="btn-cta home-hero-cta" href={href(hero.path)} onclick={prepareCheckLink}>
        {#if hero.showPlayIcon}<Play size={18} aria-hidden="true" />{/if}
        <span>{hero.ctaLabel}</span>
      </a>
    </div>

    <nav aria-label={m.home_go_title()}>
      <ul class="home-secondary-grid m-0 p-0 list-none">
        {#if !hero.path.startsWith('/morse/practice')}
          <li>
            <a
              class="action-tile"
              href={href('/morse/practice')}
              aria-labelledby="home-tile-practice-title"
              aria-describedby="home-tile-practice-desc"
            >
              <span class="action-tile-icon" aria-hidden="true">
                <Dumbbell size={20} />
              </span>
              <span class="action-tile-body">
                <span id="home-tile-practice-title" class="action-tile-title"
                  >{m.nav_practice()}</span
                >
                <span id="home-tile-practice-desc" class="action-tile-desc"
                  >{m.home_practice_tile_desc()}</span
                >
              </span>
              <ChevronRight class="action-tile-chevron" size={16} aria-hidden="true" />
            </a>
          </li>
        {/if}
        <li>
          <a
            class="action-tile"
            href={href('/morse')}
            aria-labelledby="home-tile-morse-title"
            aria-describedby="home-tile-morse-desc"
          >
            <span class="action-tile-icon" aria-hidden="true">
              <MorseTableIcon size={20} aria-hidden="true" />
            </span>
            <span class="action-tile-body">
              <span id="home-tile-morse-title" class="action-tile-title">{m.morse_title()}</span>
              <span id="home-tile-morse-desc" class="action-tile-desc"
                >{m.home_morse_tile_desc({ count: totalCourseChars })}</span
              >
            </span>
            <ChevronRight class="action-tile-chevron" size={16} aria-hidden="true" />
          </a>
        </li>
      </ul>
    </nav>

    <section class="home-pulse" aria-label={m.progress_activity_label()}>
      {#if loading}
        <div class="skeleton progress-skeleton" role="status">
          <span class="sr-only">{m.common_loading()}</span>
        </div>
      {:else if loadError}
        <div class="home-pulse-error">
          <p role="alert" class="body-text">{m.progress_load_error()}</p>
          <button type="button" class="btn-ghost" onclick={loadHome}>{m.progress_retry()}</button>
        </div>
      {:else}
        <div class="home-pulse-stats">
          <span class="home-pulse-period ledger-period">{m.progress_activity_period()}</span>
          {#if dashboard?.hasActivity}
            <div class="home-pulse-readout">
              <span
                >{dashboard.summary.sessionCount === 1
                  ? m.home_pulse_session_one()
                  : m.home_pulse_sessions({ count: dashboard.summary.sessionCount })}</span
              >
              {#if dashboard.summary.totalMinutes !== null}
                <span class="home-pulse-sep" aria-hidden="true">·</span>
                <span>{m.progress_minutes({ minutes: dashboard.summary.totalMinutes })}</span>
              {/if}
              {#if dashboard.summary.accuracyPercent !== null}
                <span class="home-pulse-sep" aria-hidden="true">·</span>
                <span>{formatPercent(dashboard.summary.accuracyPercent / 100)}</span>
              {/if}
            </div>
          {:else}
            <p class="body-text m-0">{m.progress_empty_description()}</p>
          {/if}
        </div>
        <a class="link-quiet" href={href('/morse/progress')}>
          <span>{m.home_view_progress()}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </a>
      {/if}
    </section>

    {#if dashboard}
      <TrainingSyncStatus {...trainingSyncState} />
    {/if}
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
  .home-dashboard {
    display: flex;
    flex-direction: column;
  }
  .home-dashboard > :global(* + *) {
    margin-top: 0;
  }
  .home-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    margin-bottom: var(--space-6);
  }
  .home-hero-card {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-5);
    padding: var(--space-6);
    background: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
    transition: border-color var(--transition-fast) var(--ease-smooth);
  }
  .home-hero-card:hover {
    border-color: var(--border-control);
  }
  .char-tile--hero {
    width: 4.75rem;
    height: 4.75rem;
    background: var(--input-bg);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-sm);
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--text-secondary);
    user-select: none;
  }
  .char-glyph {
    font-family: var(--font-mono);
    font-size: 2.375rem;
    font-weight: 700;
    line-height: 1;
    color: var(--text-primary);
  }
  .char-glyph--multi {
    font-size: 1.75rem;
    letter-spacing: 0.04em;
  }
  .home-hero-copy {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    min-width: 0;
  }
  .home-hero-title {
    margin: 0;
    font-size: 1.5rem;
    line-height: var(--leading-tight);
    letter-spacing: -0.015em;
    font-weight: 600;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .home-hero-title:lang(ja),
  .home-hero-title:lang(zh) {
    letter-spacing: normal;
  }
  .home-hero-sub {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-secondary);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
  }
  .home-hero-speed {
    white-space: nowrap;
  }
  .home-hero-cta {
    min-height: 3.125rem;
    padding: 0 1.5rem;
    white-space: nowrap;
  }
  .home-secondary-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-4);
    margin-top: var(--space-4);
  }
  .home-secondary-grid > li:only-child {
    grid-column: 1 / -1;
  }
  .action-tile {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-4);
    height: 100%;
    min-height: var(--answer-target-min);
    padding: var(--space-5);
    background: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    text-decoration: none;
    overflow-wrap: anywhere;
    transition:
      border-color var(--transition-fast) var(--ease-smooth),
      background-color var(--transition-fast) var(--ease-smooth),
      transform var(--transition-fast) var(--ease-smooth);
  }
  .action-tile:hover {
    border-color: var(--border-control);
    background: color-mix(in oklab, var(--bg-surface) 90%, var(--bg-inset));
  }
  .action-tile:active {
    transform: scale(0.99);
  }
  .action-tile-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
    flex-shrink: 0;
    transition: color var(--transition-fast);
  }
  .action-tile:hover .action-tile-icon {
    color: var(--text-primary);
  }
  .action-tile-body {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
  }
  .action-tile-title {
    font-size: var(--text-base);
    font-weight: 600;
    line-height: var(--leading-snug);
    color: var(--text-primary);
  }
  .action-tile-desc {
    font-size: var(--text-xs);
    color: var(--text-secondary);
    line-height: var(--leading-snug);
  }
  .action-tile :global(.action-tile-chevron) {
    color: var(--text-muted);
    flex-shrink: 0;
    transition:
      transform var(--transition-fast),
      color var(--transition-fast);
  }
  .action-tile:hover :global(.action-tile-chevron) {
    color: var(--text-primary);
    transform: translateX(2px);
  }
  .home-pulse {
    margin-top: var(--space-10);
    padding-top: var(--space-6);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-3) var(--space-6);
  }
  .home-pulse-stats {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.35rem 0.9rem;
    min-width: 0;
  }
  .home-pulse-period {
    font-size: var(--text-sm);
    font-weight: 400;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .home-pulse-readout {
    display: inline-flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.45rem;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--text-primary);
  }
  .home-pulse-sep {
    color: var(--text-muted);
    font-weight: 400;
  }
  .home-pulse-error {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-3);
  }
  .progress-skeleton {
    width: 100%;
    min-height: 3rem;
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
    min-height: 4rem;
    border-radius: var(--radius-md);
  }
  @media (max-width: 639px) {
    .home-header {
      margin-bottom: var(--space-4);
    }
    .home-hero-card {
      grid-template-columns: auto minmax(0, 1fr);
      padding: var(--space-4) var(--space-5);
      gap: var(--space-4);
    }
    .home-hero-cta {
      grid-column: 1 / -1;
      width: 100%;
      white-space: normal;
      text-align: center;
    }
    .char-tile--hero {
      width: 4.25rem;
      height: 4.25rem;
    }
    .char-glyph {
      font-size: 2rem;
    }
    .char-glyph--multi {
      font-size: 1.5rem;
    }
    .home-secondary-grid {
      grid-template-columns: 1fr;
      gap: var(--space-3);
      margin-top: var(--space-3);
    }
    .action-tile {
      padding: var(--space-4);
    }
    .home-pulse {
      margin-top: var(--space-5);
      padding-top: var(--space-4);
      flex-direction: column;
      align-items: flex-start;
      gap: var(--space-1);
    }
  }
  @media (min-width: 36rem) {
    .home-boot-links {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      column-gap: var(--space-6);
    }
    .home-boot-card:first-child {
      grid-column: 1/-1;
    }
  }
</style>
