<script module lang="ts">
  import { SvelteMap } from 'svelte/reactivity';
  import type { CharacterMastery as RetainedMastery } from '#lib/training/v2/types.ts';
  import type { SessionCheckpoint as RetainedCheckpoint } from '#lib/data/session-checkpoints.ts';

  export interface RetainedLearn {
    owner: string;
    currentStep: number;
    unlockedStep: number;
    suggestedStep: number | undefined;
    savedSessions: RetainedCheckpoint[];
    masteryMap: Map<string, RetainedMastery>;
    reviewChars: string[];
    remainingMasteries: RetainedMastery[];
    practiceHint: string;
    answerSummary: string;
    recentAnswers: { correct: number; total: number } | null;
    hasAttempts: boolean;
    courseComplete: boolean;
  }

  /** Last successful account-scoped Learn state per owner (bounded, display-only). */
  const retainedLearn = new SvelteMap<string, RetainedLearn>();

  export function retainedLearnFor(owner: string): RetainedLearn | null {
    return retainedLearn.get(owner) ?? null;
  }

  export function retainLearn(data: RetainedLearn): void {
    retainedLearn.delete(data.owner);
    retainedLearn.set(data.owner, data);
    while (retainedLearn.size > 3) {
      const oldest = retainedLearn.keys().next().value;
      if (oldest === undefined) break;
      retainedLearn.delete(oldest);
    }
  }
</script>

<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { Play } from '@lucide/svelte';
  import { createAttemptRepository } from '#lib/data/attempt-repository.ts';
  import { migrateLegacyLocalStorage } from '#lib/data/legacy-migration.ts';
  import { createSessionRepository, type SessionRepository } from '#lib/data/session-repository.ts';
  import {
    listCheckpoints,
    discardCheckpoint,
    type SessionCheckpoint
  } from '#lib/data/session-checkpoints.ts';
  import { closeTrainingDb, openTrainingDb } from '#lib/data/training-db.ts';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import { learningData, retryLearningData } from '#lib/learning-data-state.svelte.ts';
  import { tryGetTrainingOwner } from '#lib/training-owner.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { SITE_NAME } from '#lib/seo.ts';
  import {
    getTrainingOwner,
    subscribeTrainingSync,
    trainingSyncState
  } from '#lib/training-sync.svelte.ts';
  import {
    guidedRepeatHint,
    isOptionalCheck
  } from '#lib/components/learning/recommendation-copy.ts';
  import { recentAnswerCounts, recentConfusionPairs } from '#lib/training/v2/progress-summary.ts';
  import {
    deriveCourseGuidance,
    deriveCoursePathItemStatus
  } from '#lib/training/v2/course-guidance.ts';
  import { isRecommendationLessonLocked } from '#lib/training/v2/lesson-access.ts';
  import type { CharacterMastery, TrainingSessionRecord } from '#lib/training/v2/types.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
  import {
    DEFAULT_ROUTE_SEED,
    ROUTE_SEED_STORAGE_KEY,
    isSmallPunctuation,
    lessonHasPartialProgress,
    nextRouteSeed,
    normalizeRouteSeed
  } from '#lib/components/learning/course-trail.ts';
  import { getKochLessonTerrain } from '#lib/components/learning/koch-terrain.ts';
  import { formatTerrainHint } from '#lib/components/learning/terrain-copy.ts';
  import CoursePath from '#lib/components/learning/CoursePath.svelte';
  import LearnHero, { type HeroStateKind } from '#lib/components/learning/LearnHero.svelte';
  import LearningOverview from '#lib/components/learning/LearningOverview.svelte';
  import LessonRequirements from '#lib/components/learning/LessonRequirements.svelte';
  import SavedSessions from '#lib/components/learning/SavedSessions.svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import LearningRefreshNotice from '#lib/components/LearningRefreshNotice.svelte';
  import WhatsNew from '#lib/components/WhatsNew.svelte';
  import { isHistoryReady } from '#lib/learning-history-status.ts';
  import { consumeTrainingVisit, hasLegacyLearningActivity } from '#lib/whats-new.ts';

  const CHAR_TOKEN = '\u0000';

  const initialOwner = (() => {
    const resolved = tryGetTrainingOwner();
    return resolved.ok ? resolved.owner : null;
  })();
  const retained = initialOwner ? retainedLearnFor(initialOwner) : null;
  let loading = $state(!retained);
  let errorMsg = $state('');
  let currentStep = $state(retained?.currentStep ?? 1);
  let unlockedStep = $state(retained?.unlockedStep ?? 1);
  let suggestedStep = $state<number | undefined>(retained?.suggestedStep);
  let savedSessions = $state.raw<SessionCheckpoint[]>(retained?.savedSessions ?? []);
  let inProgressSession = $state<TrainingSessionRecord | null>(null);
  let masteryMap = $state.raw<Map<string, CharacterMastery>>(retained?.masteryMap ?? new Map());
  let reviewChars = $state<string[]>(retained?.reviewChars ?? []);
  let remainingMasteries = $state.raw<CharacterMastery[]>(retained?.remainingMasteries ?? []);
  let answerSummary = $state(retained?.answerSummary ?? '');
  let recentAnswers = $state<{ correct: number; total: number } | null>(
    retained?.recentAnswers ?? null
  );
  let practiceHint = $state(retained?.practiceHint ?? '');
  let hasAttempts = $state(retained?.hasAttempts ?? false);
  let courseComplete = $state(retained?.courseComplete ?? false);
  let selectedStep = $state<number | null>(null);
  let routeSeed = $state(DEFAULT_ROUTE_SEED);
  let mounted = false;
  let loadVersion = 0;
  let activeDb: IDBDatabase | null = null;
  let sessionRepo: SessionRepository | null = null;
  let sessionActionPending = $state(false);
  let sessionActionError = $state('');
  let loadedOwner: string | null = initialOwner && retained ? initialOwner : null;
  let legacyActivity = $state(false);
  let afterTraining = $state(false);
  const learningSettled = $derived(
    learningData.snapshot !== null || learningData.phase === 'failed'
  );
  const hasExistingActivity = $derived(
    Boolean(
      legacyActivity ||
      hasAttempts ||
      savedSessions.length > 0 ||
      inProgressSession ||
      learningData.snapshot?.hasProspectiveEvidence ||
      learningData.snapshot?.knownCharacters.length
    )
  );
  const hasActiveTraining = $derived(Boolean(inProgressSession || savedSessions.length > 0));

  async function discardSaved(entry: SessionCheckpoint) {
    if (sessionActionPending) return;
    sessionActionPending = true;
    const owner = getTrainingOwner();
    try {
      await discardCheckpoint(owner, entry);
      if (owner === getTrainingOwner()) await loadLessons(true);
    } catch {
      if (owner === getTrainingOwner()) sessionActionError = m.session_resume_error();
    } finally {
      if (owner === getTrainingOwner()) sessionActionPending = false;
    }
  }

  const heroError = $derived(
    errorMsg || (learningData.phase === 'failed' ? m.learn_data_error_description() : '')
  );
  let heroKind = $derived.by<HeroStateKind>(() => {
    if (loading) return 'loading';
    if (heroError) return 'error';
    // Never present a dashboard-only guidance action as the recommendation
    // while the learning-evidence projection is still initializing.
    if (!learningData.snapshot || learningData.historyStatus === 'initializing') return 'loading';
    if (inProgressSession) return 'resume';
    if (reviewChars.length > 0) return 'review-due';
    if (courseComplete) return 'complete';
    if (currentStep === 1 && !hasAttempts) return 'new';
    return 'next';
  });

  let activeStep = $derived(inProgressSession?.step ?? currentStep);
  let activeIntroduced = $derived(LESSONS[activeStep - 1] ?? 'KM');
  let activeTerrainHint = $derived(getKochLessonTerrain(activeStep).terrainHint);
  let activeHasPartialProgress = $derived(
    lessonHasPartialProgress(activeStep, masteryMap, remainingMasteries)
  );
  let nextUnlockCharacters = $derived(
    currentStep < LESSONS.length ? LESSONS[currentStep].split('').join(', ') : ''
  );
  let unlockTitle = $derived(
    currentStep < LESSONS.length
      ? m.learn_unlock_next_title({
          step: currentStep + 1,
          characters: nextUnlockCharacters
        })
      : m.learn_unlock_complete_title()
  );
  let unlockHeading = $derived(
    currentStep < LESSONS.length
      ? m.learn_unlock_heading({
          step: currentStep + 1,
          characters: nextUnlockCharacters
        })
      : m.learn_unlock_complete_title()
  );
  let recommendationLocked = $derived(
    learningData.authoritativeSnapshot
      ? isRecommendationLessonLocked(
          learningData.authoritativeSnapshot.recommendation.primary,
          unlockedStep
        )
      : false
  );

  let selectedStatus = $derived.by(() => {
    if (selectedStep === null) return null;
    const chars = LESSONS[selectedStep - 1] ?? '';
    return deriveCoursePathItemStatus(selectedStep, chars, {
      currentStep,
      unlockedStep,
      masteryMap,
      suggestedStep
    });
  });

  let isInspectingLocked = $derived(selectedStep !== null && selectedStatus === 'locked');
  let isInspectingPast = $derived(
    selectedStep !== null && selectedStatus !== 'locked' && selectedStep !== activeStep
  );
  let selectedTerrainNote = $derived(
    selectedStep !== null ? formatTerrainHint(getKochLessonTerrain(selectedStep).terrainHint) : null
  );

  function lessonTitleParts(lessonStep: number) {
    const template =
      lessonStep === 1
        ? m.home_lesson_title({ step: lessonStep, characters: CHAR_TOKEN })
        : m.learn_lesson_adds_title({ step: lessonStep, characters: CHAR_TOKEN });
    const index = template.indexOf(CHAR_TOKEN);
    if (index === -1) return { before: template, after: '' };
    return {
      before: template.slice(0, index),
      after: template.slice(index + CHAR_TOKEN.length)
    };
  }

  function pastStatusCopy(status: typeof selectedStatus): string {
    if (status === 'stable') return m.learn_status_stable();
    if (status === 'review') return m.learn_status_review();
    if (status === 'legacy-unverified') return m.learn_status_unmeasured();
    return m.learn_status_available();
  }

  async function loadLessons(keepContent = false) {
    const resolved = tryGetTrainingOwner();
    if (!resolved.ok) {
      loading = false;
      errorMsg = m.learn_data_error_description();
      return;
    }
    const owner = resolved.owner;
    // Background synchronization refreshes this route without re-entering cold
    // initialization: existing content stays rendered until new data lands.
    const keep = keepContent && loadedOwner === owner && !loading && !errorMsg;
    if (loadedOwner !== owner) {
      loadedOwner = owner;
      savedSessions = [];
      selectedStep = null;
      sessionActionPending = false;
      sessionActionError = '';
    }
    const version = ++loadVersion;
    const current = () => mounted && version === loadVersion && owner === getTrainingOwner();
    const previousDb = activeDb;
    if (!keep) {
      inProgressSession = null;
      masteryMap = new Map();
      reviewChars = [];
      remainingMasteries = [];
      hasAttempts = false;
      currentStep = 1;
      unlockedStep = 1;
      courseComplete = false;
      selectedStep = null;
      loading = true;
    }
    errorMsg = '';
    let db: IDBDatabase | null = null;
    let initialized = false;
    try {
      db = await openTrainingDb();
      if (!current()) return;
      activeDb = db;
      const migration = await migrateLegacyLocalStorage(db);
      if (!current()) return;
      const repository = createSessionRepository(db, owner);
      const attemptRepo = createAttemptRepository(db, owner);
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const [unfinished, allAttempts, attemptCount, checkpoints] = await Promise.all([
        repository.getLatestInProgressSession(),
        attemptRepo.getAttemptsByTimeRange('0001-01-01T00:00:00.000Z', nowIso),
        attemptRepo.countAttempts(),
        listCheckpoints(owner)
      ]);
      if (!current()) return;
      const recentAttempts = allAttempts.filter(
        (attempt) => Date.parse(attempt.createdAt) >= now - 60 * 86400000
      );
      const guidance = deriveCourseGuidance(recentAttempts, nowIso, LESSONS, {
        history: allAttempts
      });
      currentStep = guidance.currentStep;
      const counts = recentAnswerCounts(recentAttempts);
      recentAnswers = counts.total ? counts : null;
      answerSummary = counts.total ? m.guided_recent_answers(counts) : '';
      practiceHint = guidedRepeatHint(recentConfusionPairs(recentAttempts), currentStep);
      unlockedStep = guidance.unlockedStep;
      masteryMap = guidance.masteryMap;
      remainingMasteries = guidance.remainingMasteries;
      reviewChars = guidance.reviewChars;
      courseComplete = guidance.courseComplete;
      hasAttempts = attemptCount > 0;
      savedSessions = checkpoints;
      inProgressSession =
        unfinished && !savedSessions.some((c) => c.id === unfinished.id) ? unfinished : null;
      suggestedStep =
        owner === 'unclaimed' && migration.suggestedStep > 1 ? migration.suggestedStep : undefined;
      sessionRepo = repository;
      initialized = true;
      if (previousDb && previousDb !== db) closeTrainingDb(previousDb);
      if (current())
        retainLearn({
          owner,
          currentStep,
          unlockedStep,
          suggestedStep,
          savedSessions,
          masteryMap,
          reviewChars,
          remainingMasteries,
          answerSummary,
          recentAnswers,
          practiceHint,
          hasAttempts,
          courseComplete
        });
    } catch (error) {
      if (current()) {
        console.error('Failed to load Learn home data:', error);
        if (!keep) errorMsg = m.learn_data_error_description();
      }
    } finally {
      if (!initialized) {
        if (db) closeTrainingDb(db);
        if (keep) {
          // The retained content still owns the previous connection and repo;
          // restore them if the replacement failed before the swap.
          if (activeDb === db) activeDb = previousDb;
        } else {
          if (previousDb) closeTrainingDb(previousDb);
          if (activeDb === previousDb || activeDb === db) activeDb = null;
          sessionRepo = null;
        }
      }
      if (current()) loading = false;
    }
  }

  onMount(() => {
    mounted = true;
    legacyActivity = hasLegacyLearningActivity();
    afterTraining = consumeTrainingVisit();
    try {
      const savedSeed = window.localStorage.getItem(ROUTE_SEED_STORAGE_KEY);
      if (savedSeed !== null) {
        routeSeed = normalizeRouteSeed(savedSeed);
      }
    } catch {
      // Ignore unavailable storage (private browsing / restricted iframe).
    }
    let revision = '';
    const unsubscribe = subscribeTrainingSync((state) => {
      const next = `${state.owner}:${state.version}`;
      if (revision === next) return;
      revision = next;
      void loadLessons(true);
    });
    return () => {
      unsubscribe();
      mounted = false;
      loadVersion++;
      sessionRepo = null;
      if (activeDb) closeTrainingDb(activeDb);
    };
  });

  function handleStartLesson(step: number) {
    void goto(localizedHref(`/morse/learn/session?step=${step}`));
  }

  function handleSelectTrailStep(step: number) {
    selectedStep = step === activeStep ? null : step;
  }

  function handlePreviewLockedStep(step: number) {
    selectedStep = step;
  }

  function handleReturnToActive() {
    selectedStep = null;
  }

  function handleNewRoute() {
    const next = nextRouteSeed(routeSeed);
    routeSeed = next;
    try {
      window.localStorage.setItem(ROUTE_SEED_STORAGE_KEY, String(next));
    } catch {
      // In-memory route still updates when localStorage is unavailable.
    }
  }

  async function handleResumeSession() {
    const s = inProgressSession?.step ?? currentStep;
    if (!(await handleDiscardResume())) return;
    void goto(localizedHref(`/morse/learn/session?step=${s}`));
  }

  async function handleDiscardResume(): Promise<boolean> {
    if (!sessionRepo || !inProgressSession || sessionActionPending) return false;
    const owner = getTrainingOwner();
    sessionActionPending = true;
    sessionActionError = '';
    try {
      await sessionRepo.updateSessionProgress(
        inProgressSession.id,
        inProgressSession.completedPromptCount,
        'abandoned'
      );
      if (!mounted || owner !== getTrainingOwner()) return false;
      inProgressSession = null;
      return true;
    } catch {
      if (mounted && owner === getTrainingOwner())
        sessionActionError = m.learn_session_update_error();
      return false;
    } finally {
      if (mounted && owner === getTrainingOwner()) sessionActionPending = false;
    }
  }
</script>

<svelte:head>
  <title>{m.nav_learn()} · {SITE_NAME}</title>
</svelte:head>

<WhatsNew
  automatic
  ready={!loading && learningSettled}
  hasActivity={hasExistingActivity}
  activeTraining={hasActiveTraining}
  {afterTraining}
/>

{#snippet lessonHero(secondary: boolean)}
  <LearnHero
    embedded
    {secondary}
    hasPartialProgress={activeHasPartialProgress}
    hint={answerSummary}
    terrainHint={activeTerrainHint}
    {recentAnswers}
    kind={heroKind}
    step={activeStep}
    introducedChar={activeIntroduced}
    {reviewChars}
    resumableSessionId={inProgressSession?.id}
    errorMessage={heroError}
    {sessionActionPending}
    onStart={handleStartLesson}
    onResume={handleResumeSession}
    onDiscardResume={handleDiscardResume}
  />
{/snippet}

{#snippet currentLesson()}
  {#if !loading && !heroError && isInspectingLocked && selectedStep !== null}
    {@const lockedStep = selectedStep}
    {@const lockedChars = (LESSONS[lockedStep - 1] ?? '').split('')}
    {@const titleParts = lessonTitleParts(lockedStep)}
    <div class="cockpit-preview" role="region" aria-live="polite">
      <div class="cockpit-preview-heading">
        <h2 class="cockpit-preview-title">
          {titleParts.before}{#each lockedChars as ch, i (ch)}{i > 0 ? ', ' : ''}<span
              class={['cockpit-char', isSmallPunctuation(ch) && 'is-small-punct']}>{ch}</span
            >{/each}{titleParts.after}
        </h2>
        <p class="cockpit-preview-status">
          {m.learn_locked_prerequisite({ step: Math.max(1, lockedStep - 1) })}
        </p>
        {#if selectedTerrainNote}
          <p class="cockpit-terrain-note">
            {selectedTerrainNote.before}{#if selectedTerrainNote.character}<span
                class={[
                  'cockpit-terrain-char',
                  isSmallPunctuation(selectedTerrainNote.character) && 'is-small-punct'
                ]}>{selectedTerrainNote.character}</span
              >{/if}{selectedTerrainNote.after}
          </p>
        {/if}
      </div>
      <div class="cockpit-preview-actions">
        <button type="button" class="btn-ghost" onclick={handleReturnToActive}>
          {m.learn_go_to_lesson({ step: unlockedStep })}
        </button>
      </div>
    </div>
  {:else if !loading && !heroError && isInspectingPast && selectedStep !== null}
    {@const pastStep = selectedStep}
    {@const pastChars = (LESSONS[pastStep - 1] ?? '').split('')}
    {@const titleParts = lessonTitleParts(pastStep)}
    <div class="cockpit-preview" role="region" aria-live="polite">
      <div class="cockpit-preview-heading">
        <h2 class="cockpit-preview-title">
          {titleParts.before}{#each pastChars as ch, i (ch)}{i > 0 ? ', ' : ''}<span
              class={['cockpit-char', isSmallPunctuation(ch) && 'is-small-punct']}>{ch}</span
            >{/each}{titleParts.after}
        </h2>
        <p class="cockpit-preview-status">{pastStatusCopy(selectedStatus)}</p>
        {#if selectedTerrainNote}
          <p class="cockpit-terrain-note">
            {selectedTerrainNote.before}{#if selectedTerrainNote.character}<span
                class={[
                  'cockpit-terrain-char',
                  isSmallPunctuation(selectedTerrainNote.character) && 'is-small-punct'
                ]}>{selectedTerrainNote.character}</span
              >{/if}{selectedTerrainNote.after}
          </p>
        {/if}
      </div>
      <div class="cockpit-preview-actions">
        <button
          type="button"
          class="btn-cta training-start"
          onclick={() => handleStartLesson(pastStep)}
        >
          <Play size={18} aria-hidden="true" />
          <span>{m.learn_practice_action({ step: pastStep })}</span>
        </button>
        <button type="button" class="btn-ghost" onclick={handleReturnToActive}>
          {m.learn_go_to_lesson({ step: unlockedStep })}
        </button>
      </div>
    </div>
  {:else}
    <SavedSessions
      entries={savedSessions}
      onDiscard={(entry) => void discardSaved(entry)}
      busy={sessionActionPending}
    />
    {#if !loading && !heroError && learningData.snapshot && !isHistoryReady(learningData.historyStatus)}
      <LearningOverview snapshot={learningData.snapshot} unlockedLesson={unlockedStep} />
    {:else if !loading && !heroError && learningData.snapshot && learningData.snapshot.knownCharacters.length >= 2 && !inProgressSession && !savedSessions.length && !recommendationLocked && learningData.snapshot.recommendation.primary.reason !== 'new-lesson' && !isOptionalCheck(learningData.snapshot.recommendation.primary)}
      <LearningOverview snapshot={learningData.snapshot} unlockedLesson={unlockedStep} />
      {@render lessonHero(true)}
    {:else if !savedSessions.length || heroError}
      {@render lessonHero(false)}
    {/if}
    {#if heroError}
      <button
        type="button"
        class="btn-primary"
        onclick={() => {
          retryLearningData();
          void loadLessons();
        }}>{m.progress_retry()}</button
      >
    {/if}
    {#if sessionActionError}<p role="alert">{sessionActionError}</p>{/if}
  {/if}
{/snippet}

{#snippet lessonRequirements()}
  {#if !loading && !heroError && !isInspectingLocked && !isInspectingPast && remainingMasteries.length > 0}
    {#if practiceHint}<p class="type-sm text-secondary">{practiceHint}</p>{/if}
    <LessonRequirements
      expandOnDesktop
      {unlockTitle}
      expandedTitle={unlockHeading}
      unlockCharacters={nextUnlockCharacters}
      {remainingMasteries}
    />
  {/if}
{/snippet}

<div class="lessons-page training-page">
  <div class="learn-home-container flex flex-col items-stretch w-full my-0 mx-auto">
    <header class={['learn-header', !page.state.lessonComplete && 'is-sr-desktop']}>
      <h1 class="page-title training-title">{m.nav_learn()}</h1>
      {#if page.state.lessonComplete}<p class="learn-complete-status" role="status">
          {m.lesson_result_title()}
        </p>{/if}
    </header>

    <LearningRefreshNotice />
    <TrainingSyncStatus {...trainingSyncState} />

    <CoursePath
      {currentStep}
      {unlockedStep}
      {selectedStep}
      {masteryMap}
      {remainingMasteries}
      {suggestedStep}
      {courseComplete}
      {routeSeed}
      ready={!loading && !heroError}
      current={currentLesson}
      requirements={lessonRequirements}
      onSelectStep={handleSelectTrailStep}
      onPreviewLocked={handlePreviewLockedStep}
      onNewRoute={handleNewRoute}
    />
  </div>
</div>

<style>
  .learn-home-container {
    position: relative;
    gap: var(--space-4);
  }
  .learn-header {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-2);
  }
  @media (min-width: 960px) {
    .learn-home-container {
      gap: 0;
    }
    .learn-header.is-sr-desktop {
      position: absolute;
      top: 0;
      left: 0;
      margin: 0;
      pointer-events: none;
    }
    .learn-header h1.training-title {
      position: absolute;
      top: 0;
      left: 0;
      width: 1px;
      height: 1px;
      margin: 0;
      padding: 0;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
    .learn-complete-status {
      padding-top: var(--space-4);
    }
  }
  .learn-complete-status {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--status-good);
  }
  .learn-home-container :global(.learning-overview h2) {
    font-size: var(--text-xl);
  }
  .cockpit-preview {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-4);
    min-width: 0;
  }
  .cockpit-preview-heading {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }
  .cockpit-preview-title {
    margin: 0;
    font-variant-numeric: tabular-nums;
    font-size: 1.5rem;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--text-primary);
    line-height: var(--leading-tight);
  }
  .cockpit-preview-title:lang(ja),
  .cockpit-preview-title:lang(zh) {
    letter-spacing: normal;
  }
  .cockpit-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 700;
    letter-spacing: normal;
  }
  .cockpit-char.is-small-punct {
    font-size: 1.15em;
  }
  .cockpit-preview-status {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
    line-height: var(--leading-normal);
  }
  .cockpit-terrain-note {
    margin: 0;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }
  .cockpit-terrain-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 600;
    color: var(--text-primary);
  }
  .cockpit-terrain-char.is-small-punct {
    font-size: 1.15em;
  }
  .cockpit-preview-actions {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-3);
    width: 100%;
  }
  @media (max-width: 599px) {
    .cockpit-preview-title {
      font-size: 1.375rem;
    }
    .cockpit-preview-actions > .btn-ghost {
      width: 100%;
    }
  }
</style>
