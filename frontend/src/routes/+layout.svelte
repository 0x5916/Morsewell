<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import '../app.css';
  import { user, initAuth, getAuthSession } from '#lib/auth.ts';
  import { AdminMailSession, setAdminMailSession } from '#lib/admin-mail.svelte.ts';
  import { createSessionScope } from '#lib/session-scope.ts';
  import { AUTH_STORAGE_KEYS, UI_STORAGE_KEYS } from '#lib/storageKeys.ts';
  import { hasPendingTrainingPersistence } from '#lib/pending-training-persistence.ts';
  import { initializeTrainingSync, subscribeTrainingSync } from '#lib/training-sync.svelte.ts';
  import { initializeLearningSync } from '#lib/learning-sync.svelte.ts';
  import {
    initializeLearningData,
    learningData,
    primeLearningData
  } from '#lib/learning-data-state.svelte.ts';
  import { hasLocalTrainingProgress, hasSnapshotTrainingProgress } from '#lib/home-redirect.ts';
  import {
    HOME_HISTORY_HINT_KEY,
    TRAINING_STARTED_KEY,
    readHomeHistoryHint,
    readTrainingStarted,
    subscribeTrainingStarted,
    writeHomeHistoryHint
  } from '#lib/home-history-hint.ts';
  import { subscribeTrainingDataChanges } from '#lib/data/training-data-events.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
  import { reconcileSettingsWithServer } from '#lib/cwSync.ts';
  import {
    DEFAULT_OG_IMAGE_ALT,
    DEFAULT_OG_IMAGE_HEIGHT,
    DEFAULT_OG_IMAGE_WIDTH,
    SITE_NAME
  } from '#lib/seo.ts';
  import { logoutToHome } from '#lib/logout-to-home.ts';
  import { afterNavigate } from '$app/navigation';
  import { browser } from '$app/env';
  import { page } from '$app/state';
  import {
    Dumbbell,
    Ellipsis,
    LogIn,
    LogOut,
    Menu,
    Radio,
    Settings,
    ShieldUser,
    User,
    UserPlus
  } from '@lucide/svelte';
  import {
    lang,
    langPreference,
    setLangPreference,
    initLang,
    initializeBrowserLanguage,
    localizedHref as href
  } from '#lib/i18n.svelte.ts';
  import Dropdown from '#lib/components/Dropdown.svelte';
  import ThemeButton from '#lib/components/ThemeButton.svelte';
  import SiteFooter from '#lib/components/SiteFooter.svelte';
  import MigrationBanner from '#lib/components/migration/MigrationBanner.svelte';
  import TestEnvironmentNotice from '#lib/components/TestEnvironmentNotice.svelte';
  import { restoreAppearance } from '#lib/theme.svelte.ts';
  import { subscribeTrainingEpoch, tryGetTrainingOwner } from '#lib/training-owner.ts';
  import LocalDataRecovery from '#lib/components/LocalDataRecovery.svelte';
  import { navigationDestination } from '#lib/navigation.ts';
  import { hasLegacyLearningActivity, noteTrainingRoute } from '#lib/whats-new.ts';
  import { ProfileIcon, ProgressIcon } from '#lib/navigation-icons.ts';
  import * as m from '#lib/paraglide/messages.js';

  let { children, data } = $props();

  const PRIMARY_NAV = [
    { path: '/morse/learn', label: m.nav_learn },
    { path: '/morse/practice', label: m.nav_practice },
    { path: '/morse/progress', label: m.nav_progress },
    { path: '/forum', label: m.nav_forum }
  ];
  const TAB_NAV = [
    { path: '/morse/learn', label: m.nav_learn, icon: Radio },
    { path: '/morse/practice', label: m.nav_practice, icon: Dumbbell },
    { path: '/morse/progress', label: m.nav_progress, icon: ProgressIcon },
    { path: '/more', label: m.nav_more, icon: Ellipsis }
  ];
  const isHome = $derived(page.route.id === '/' && page.status < 400);
  let hasLocalProgress = $state(false);
  let hasLegacyProgress = $state(false);
  let hasEnteredTraining = $state(false);
  let localProgressChecked = $state(false);
  const hasSnapshotProgress = $derived(hasSnapshotTrainingProgress(learningData.snapshot));
  const isReturningLearner = $derived(
    browser &&
      Boolean(
        $user ||
        hasSnapshotProgress ||
        hasLocalProgress ||
        hasLegacyProgress ||
        (learningData.ownerKey === 'unclaimed' &&
          (hasEnteredTraining || (!localProgressChecked && readHomeHistoryHint())))
      )
  );
  const brandPath = $derived(isReturningLearner ? '/morse/learn' : '/');
  let mobileSection = $derived(navigationDestination(page.route.id, true));
  let desktopSection = $derived(navigationDestination(page.route.id));
  let bottomNavHeight = $state(0);
  let isTrainingSession = $derived(page.route.id === '/morse/learn/session' && page.status < 400);
  const MIGRATION_BANNER_HIDDEN_ROUTES = new Set([
    '/morse/practice',
    '/settings',
    '/login',
    '/register'
  ]);
  let showMigrationBanner = $derived(
    !isTrainingSession && !MIGRATION_BANNER_HIDDEN_ROUTES.has(page.route.id ?? '')
  );

  const adminMail = setAdminMailSession(new AdminMailSession());
  onMount(() => adminMail.observe());
  const scope = createSessionScope();
  onDestroy(scope.dispose);
  let reconciledSettingsForSession = $state<number | null>(null);
  // Corrupt local generation pointers must show a recovery surface, not crash
  // route loaders. Set after mount so hydration matches the prerendered markup.
  let ownerError = $state(false);

  const structuredDataScripts = $derived(
    data.seo.structuredData.map((schema) => {
      // eslint-disable-next-line no-useless-escape -- Svelte ends script blocks at a literal closing script tag
      return `<script type="application/ld+json">${JSON.stringify(schema)}<\/script>`;
    })
  );

  // Preserve the URL's prerendered language through hydration. Device language
  // preferences only canonicalize bare URLs once the client router has mounted.
  // svelte-ignore state_referenced_locally
  initLang(data.locale, data.localePreference);

  $effect(() => {
    initAuth();
    // The pre-paint session hint only suppresses guest chrome; once auth is
    // resolved the real state owns rendering. Clear the fail-open timer too.
    if (typeof document !== 'undefined') delete document.documentElement.dataset.authHint;
    if (typeof window !== 'undefined') clearTimeout(window.__morsewellAuthHintTimer);
  });

  $effect(() => {
    if (!$user) {
      reconciledSettingsForSession = null;
      return;
    }

    const session = getAuthSession();
    if (reconciledSettingsForSession === session.generation) return;
    reconciledSettingsForSession = session.generation;
    const current = scope.capture();

    void reconcileSettingsWithServer({
      maxLesson: LESSONS.length,
      // A static build cannot read the stored preference while prerendering,
      // so fall back to the client-resolved one.
      fallbackLanguagePreference: langPreference.value,
      onLocale: (preference, options) => {
        if (current()) setLangPreference(preference, options);
      }
    }).catch(() => {
      // Keep app startup/login resilient if reconciliation fails.
    });
  });

  restoreAppearance();

  $effect(() => {
    void $user;
    if (typeof window === 'undefined') return;
    ownerError = !tryGetTrainingOwner().ok;
  });

  $effect(() => {
    if (typeof window === 'undefined') return;
    if (!isHome) {
      delete document.documentElement.dataset.homeHint;
      clearTimeout(window.__morsewellHomeHintTimer);
    }
    if (learningData.ownerKey !== 'unclaimed') {
      writeHomeHistoryHint(false);
      return;
    }
    if (hasSnapshotProgress || hasLocalProgress || hasLegacyProgress || hasEnteredTraining) {
      writeHomeHistoryHint(true);
      return;
    }
    if (
      localProgressChecked &&
      (learningData.snapshot !== null || learningData.phase === 'failed')
    ) {
      writeHomeHistoryHint(false);
    }
  });

  // Begin the learning-data lifecycle during hydration so the first projection
  // starts before route components mount. This reads local storage only and
  // cannot change the prerendered markup.
  primeLearningData();

  let triggerLocalProgressCheck: (() => void) | null = null;

  onMount(() => {
    hasLegacyProgress = hasLegacyLearningActivity();
    hasEnteredTraining = readTrainingStarted();
    const unsubscribeTrainingStarted = subscribeTrainingStarted(() => {
      hasEnteredTraining = readTrainingStarted();
    });
    const unsubscribeEpoch = subscribeTrainingEpoch(refreshOwnerError);
    let stopLearningData = () => {};
    let stopTraining = () => {};
    let stopLearning = () => {};
    let stopLocalProgressCheck = () => {};
    let stopDataProgressCheck = () => {};
    let alive = true;
    let progressCheckVersion = 0;
    let lastRevision = '';
    const checkProgressForOwner = (owner: string) => {
      const checkId = ++progressCheckVersion;
      hasLegacyProgress = hasLegacyLearningActivity();
      void hasLocalTrainingProgress(owner).then((found) => {
        if (!alive || checkId !== progressCheckVersion) return;
        hasLocalProgress = found;
        localProgressChecked = true;
      });
    };
    triggerLocalProgressCheck = () => {
      const resolved = tryGetTrainingOwner();
      if (resolved.ok) checkProgressForOwner(resolved.owner);
    };
    try {
      stopLearningData = initializeLearningData();
      stopTraining = initializeTrainingSync();
      stopLearning = initializeLearningSync();
      stopLocalProgressCheck = subscribeTrainingSync(({ owner, version }) => {
        const next = `${owner}:${version}`;
        if (lastRevision === next) return;
        lastRevision = next;
        checkProgressForOwner(owner);
      });
      stopDataProgressCheck = subscribeTrainingDataChanges(({ ownerKey, scope }) => {
        if (scope !== 'checkpoint' && scope !== 'learning-evidence') return;
        const resolved = tryGetTrainingOwner();
        if (!resolved.ok || resolved.owner !== ownerKey) return;
        checkProgressForOwner(ownerKey);
      });
    } catch {
      // Blocked storage can throw from the runtimes' owner resolution; render
      // the recovery surface instead of an uncaught error in the layout effect.
      ownerError = true;
    }
    return () => {
      alive = false;
      triggerLocalProgressCheck = null;
      unsubscribeTrainingStarted();
      unsubscribeEpoch();
      stopDataProgressCheck();
      stopLocalProgressCheck();
      stopLearning();
      stopTraining();
      stopLearningData();
    };
  });

  function handlePendingTrainingUnload(event: BeforeUnloadEvent) {
    if (hasPendingTrainingPersistence()) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  function refreshOwnerError() {
    if (typeof window === 'undefined') return;
    ownerError = !tryGetTrainingOwner().ok;
  }

  function handleStorage(event: StorageEvent) {
    if (event.key === null || Object.values(UI_STORAGE_KEYS).some((key) => key === event.key)) {
      restoreAppearance();
    }
    if (event.key === null || Object.values(AUTH_STORAGE_KEYS).some((key) => key === event.key)) {
      initAuth();
      refreshOwnerError();
    }
    hasLegacyProgress = hasLegacyLearningActivity();
    if (
      event.key === null ||
      event.key === HOME_HISTORY_HINT_KEY ||
      event.key === TRAINING_STARTED_KEY
    ) {
      hasEnteredTraining = readTrainingStarted();
      triggerLocalProgressCheck?.();
    }
  }

  // Only text-entry controls open a soft keyboard; sliders and pickers leave
  // the phone navigation available.
  function usesTextKeyboard(target: EventTarget | null): boolean {
    return (
      (target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLInputElement &&
          ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(target.type))) &&
      !target.readOnly &&
      !target.disabled
    );
  }

  function onDocumentFocusIn(event: FocusEvent) {
    document.body.classList.toggle('keyboard-open', usesTextKeyboard(event.target));
  }

  function onDocumentFocusOut(event: FocusEvent) {
    if (usesTextKeyboard(event.target)) {
      document.body.classList.remove('keyboard-open');
    }
  }

  afterNavigate(({ to }) => {
    noteTrainingRoute(to?.route.id);
    void initializeBrowserLanguage().catch(() => {
      // A failed optional canonical navigation must not interrupt app startup.
    });
    // Navigation is not a data change: synchronization is driven by freshness,
    // pending work and explicit refresh, not by route changes.
  });

  $effect(() => {
    if (typeof document === 'undefined') return;

    document.addEventListener('focusin', onDocumentFocusIn);
    document.addEventListener('focusout', onDocumentFocusOut);

    return () => {
      document.removeEventListener('focusin', onDocumentFocusIn);
      document.removeEventListener('focusout', onDocumentFocusOut);
    };
  });
</script>

<svelte:window onstorage={handleStorage} onbeforeunload={handlePendingTrainingUnload} />

<svelte:head>
  <title>{data.seo.title}</title>
  <meta name="description" content={data.seo.description} />
  <meta name="robots" content={data.seo.robots} />
  <link rel="canonical" href={data.seo.canonicalUrl} />
  {#each data.seo.alternates as alternate (alternate.locale)}
    <link rel="alternate" hreflang={alternate.locale} href={alternate.href} />
  {/each}
  <link rel="alternate" hreflang="x-default" href={data.seo.xDefaultHref} />
  <meta property="og:site_name" content={data.seo.siteName} />
  <meta property="og:type" content={data.seo.ogType} />
  <meta property="og:title" content={data.seo.title} />
  <meta property="og:description" content={data.seo.description} />
  <meta property="og:url" content={data.seo.canonicalUrl} />
  <meta property="og:locale" content={data.seo.openGraphLocale} />
  <meta property="og:image" content={data.seo.openGraphImage} />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content={String(DEFAULT_OG_IMAGE_WIDTH)} />
  <meta property="og:image:height" content={String(DEFAULT_OG_IMAGE_HEIGHT)} />
  <meta property="og:image:alt" content={DEFAULT_OG_IMAGE_ALT} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={data.seo.title} />
  <meta name="twitter:description" content={data.seo.description} />
  <meta name="twitter:image" content={data.seo.openGraphImage} />
  <meta name="twitter:image:alt" content={DEFAULT_OG_IMAGE_ALT} />
  {#each structuredDataScripts as scriptTag (scriptTag)}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- server-built JSON-LD, no user input -->
    {@html scriptTag}
  {/each}
</svelte:head>

<div class="page-wrapper" style:--bottom-nav-height={`${bottomNavHeight}px`}>
  {#if !isTrainingSession}
    <a class="skip-link" href="#main-content">{m.nav_skip_to_content()}</a>
    <nav class="navbar" aria-label={m.nav_primary()}>
      <div class="navbar-inner">
        <!-- Brand -->
        <!-- Brand routes returning learners straight to Learn and newcomers to the Welcome page -->
        <a
          href={href(brandPath)}
          class="navbar-brand"
          title={isReturningLearner ? m.nav_learn() : m.nav_home()}
          aria-current={!isReturningLearner && isHome ? 'page' : undefined}
        >
          {SITE_NAME}
        </a>

        <!-- Main links follow the wordmark; one account control serves every width. -->
        <div class="navbar-links navbar-desktop">
          {#each PRIMARY_NAV as item (item.path)}
            <a
              href={href(item.path)}
              class="navbar-link"
              class:active={desktopSection === item.path}
              aria-current={desktopSection === item.path
                ? page.route.id === item.path
                  ? 'page'
                  : 'location'
                : undefined}>{item.label()}</a
            >
          {/each}
        </div>
        <div class="navbar-tools">
          <div class="navbar-account">
            <span class="navbar-auth-placeholder" aria-hidden="true"></span>
            {#if $user}
              <Dropdown id="user-menu" label={$user.username}>
                {#snippet trigger()}
                  <span class="nav-account-label">{$user.username}</span>
                  <User class="nav-icon" aria-hidden="true" />
                {/snippet}
                {#snippet menu()}
                  <a href={href('/profile')} class="user-dropdown-item" role="menuitem"
                    ><ProfileIcon size={14} aria-hidden="true" /> {m.nav_profile()}</a
                  >
                  {#if adminMail.owner}
                    <a href={href('/admin')} class="user-dropdown-item" role="menuitem"
                      ><ShieldUser size={14} /> {m.admin_title()}</a
                    >
                  {/if}
                  <a href={href('/settings')} class="user-dropdown-item" role="menuitem"
                    ><Settings size={14} /> {m.nav_settings()}</a
                  >
                  <button
                    type="button"
                    onclick={logoutToHome}
                    class="user-dropdown-item"
                    role="menuitem"><LogOut size={14} /> {m.nav_logout()}</button
                  >
                {/snippet}
              </Dropdown>
            {:else}
              <div class="navbar-guest">
                <Dropdown id="guest-menu" label={m.nav_guest()}>
                  {#snippet trigger()}
                    <span class="nav-account-label">{m.nav_guest()}</span>
                    <User class="nav-icon" aria-hidden="true" />
                  {/snippet}
                  {#snippet menu()}
                    <a href={href('/profile')} class="user-dropdown-item" role="menuitem"
                      ><ProfileIcon size={14} aria-hidden="true" /> {m.nav_profile()}</a
                    >
                    <a href={href('/settings')} class="user-dropdown-item" role="menuitem"
                      ><Settings size={14} /> {m.nav_settings()}</a
                    >
                    <a href={href('/login')} class="user-dropdown-item" role="menuitem"
                      ><LogIn size={14} /> {m.nav_login()}</a
                    >
                    <a href={href('/register')} class="user-dropdown-item" role="menuitem"
                      ><UserPlus size={14} /> {m.nav_register()}</a
                    >
                  {/snippet}
                </Dropdown>
              </div>
            {/if}
          </div>
          <ThemeButton />
          {#if isHome}
            <div class="navbar-mobile">
              <Dropdown id="product-menu" label={m.nav_menu()}>
                {#snippet trigger()}
                  <Menu class="nav-icon" aria-hidden="true" />
                {/snippet}
                {#snippet menu()}
                  {#each PRIMARY_NAV as item (item.path)}
                    <a href={href(item.path)} class="user-dropdown-item" role="menuitem"
                      >{item.label()}</a
                    >
                  {/each}
                {/snippet}
              </Dropdown>
            </div>
          {/if}
        </div>
      </div>
    </nav>
  {/if}

  <main
    class="page-content"
    class:page-content--session={isTrainingSession}
    class:page-content--home={isHome}
    id="main-content"
    tabindex="-1"
  >
    {#key lang.value}
      {#if ownerError}
        <LocalDataRecovery />
      {:else if showMigrationBanner}
        <MigrationBanner allowCompact={isHome}>{@render children()}</MigrationBanner>
      {:else}
        {@render children()}
      {/if}
    {/key}
    <TestEnvironmentNotice />
  </main>

  {#if !isTrainingSession}
    {#if isHome}
      <SiteFooter variant="full" primaryLinks={PRIMARY_NAV} />
    {/if}
    <SiteFooter variant="minimal" primaryLinks={PRIMARY_NAV} />

    <!-- The compact shell uses bottom tabs for internal views, including the Home dashboard. -->
    <nav class="bottom-nav" aria-label={m.nav_primary()} bind:offsetHeight={bottomNavHeight}>
      {#each TAB_NAV as item (item.path)}
        <a
          href={href(item.path)}
          class="bottom-nav-item"
          class:active={mobileSection === item.path}
          aria-current={mobileSection === item.path
            ? page.route.id === item.path
              ? 'page'
              : 'location'
            : undefined}
          ><item.icon size={20} class="bottom-nav-icon" aria-hidden="true" /><span
            class="bottom-nav-label">{item.label()}</span
          ></a
        >
      {/each}
    </nav>
  {/if}
</div>

<style>
  .page-content.page-content--session {
    padding: 0;
    max-width: 100%;
    margin: 0;
  }
</style>
