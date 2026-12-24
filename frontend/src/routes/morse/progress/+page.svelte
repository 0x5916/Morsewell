<script module lang="ts">
  import { trainingSyncState } from '#lib/training-sync.svelte.ts';
  import { SvelteMap } from 'svelte/reactivity';
  import type { ProgressSummary as RetainedSummary } from '#lib/training/v2/progress-summary.ts';
  import type { HistorySessionRecord as RetainedHistory } from '#lib/training/v2/types.ts';
  import type { SessionCheckpoint as RetainedCheckpoint } from '#lib/data/session-checkpoints.ts';
  import type { LearningPilotHistory as RetainedPilotHistory } from '#lib/data/learning-pilot.ts';

  export interface RetainedProgress {
    owner: string;
    dataVersion: number;
    summary: RetainedSummary;
    history: RetainedHistory[];
    knownCharacters: string[];
    guidedUnlockedStep: number;
    savedSession: RetainedCheckpoint | null;
    reviewHistory: RetainedPilotHistory[];
  }

  /**
   * Last successful account-scoped Progress data, retained across internal
   * navigation so a return visit renders real values instead of a skeleton.
   * It is display data only; every action still reads the authoritative
   * learning snapshot and owner fencing.
   */
  const retainedProgress = new SvelteMap<string, RetainedProgress>();

  export function retainedProgressFor(owner: string): RetainedProgress | null {
    const data = retainedProgress.get(owner);
    return data?.dataVersion === trainingSyncState.dataVersion ? data : null;
  }

  export function retainProgress(data: RetainedProgress): void {
    retainedProgress.delete(data.owner);
    retainedProgress.set(data.owner, data);
    while (retainedProgress.size > 3) {
      const oldest = retainedProgress.keys().next().value;
      if (oldest === undefined) break;
      retainedProgress.delete(oldest);
    }
  }
</script>

<script lang="ts">
  import { browser } from '$app/env';
  import { page } from '$app/state';
  const view = $derived(
    browser && ['characters', 'history'].includes(page.url.searchParams.get('view') ?? '')
      ? page.url.searchParams.get('view')
      : 'overview'
  );

  import LearningHistory from '#lib/components/learning/LearningHistory.svelte';
  import { learningData, retryLearningData } from '#lib/learning-data-state.svelte.ts';
  import { syncLearningNow } from '#lib/learning-sync.svelte.ts';
  import { isHistoryReady } from '#lib/learning-history-status.ts';
  import LearningOverview from '#lib/components/learning/LearningOverview.svelte';
  import LearningRefreshNotice from '#lib/components/LearningRefreshNotice.svelte';
  import { onMount } from 'svelte';
  import { CircleCheck, CircleMinus, Dumbbell, History, Radio } from '@lucide/svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import InfoTip from '#lib/components/InfoTip.svelte';
  import { getTrainingOwner, subscribeTrainingSync } from '#lib/training-sync.svelte.ts';
  import { tryGetTrainingOwner } from '#lib/training-owner.ts';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import { SITE_NAME } from '#lib/seo.ts';
  import { formatDateTime, formatPercent } from '#lib/format.ts';
  import { closeTrainingDb, openTrainingDb } from '#lib/data/training-db.ts';
  import { createAttemptRepository } from '#lib/data/attempt-repository.ts';
  import { createSessionRepository } from '#lib/data/session-repository.ts';
  import {
    historyWithAnswerAccuracy,
    sessionOccurredAt,
    summarizeProgress,
    type ProgressSummary
  } from '#lib/training/v2/progress-summary.ts';
  import { deriveGuidedLessonAccess } from '#lib/training/v2/lesson-access.ts';
  import type { HistorySessionRecord } from '#lib/training/v2/types.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
  import CharacterMasteryGrid from '#lib/components/progress/CharacterMasteryGrid.svelte';
  import ConfusionList from '#lib/components/progress/ConfusionList.svelte';
  import PracticeActivity from '#lib/components/progress/PracticeActivity.svelte';
  import * as m from '#lib/paraglide/messages.js';
  import { recordedCharacters } from '#lib/training/targeted-review.ts';
  import { listCheckpoints, type SessionCheckpoint } from '#lib/data/session-checkpoints.ts';
  import {
    confusionSummary,
    isOptionalCheck,
    guidedRepeatPair,
    savedSessionAction
  } from '#lib/components/learning/recommendation-copy.ts';
  import { loadLearningPilotHistory, type LearningPilotHistory } from '#lib/data/learning-pilot.ts';

  const TABS = [
    { value: 'overview', label: m.progress_tab_overview },
    { value: 'characters', label: m.progress_tab_characters },
    { value: 'history', label: m.progress_tab_history }
  ] as const;

  let showHistory = $state(false);
  const initialOwner = (() => {
    const resolved = tryGetTrainingOwner();
    return resolved.ok ? resolved.owner : null;
  })();
  const retained = initialOwner ? retainedProgressFor(initialOwner) : null;
  let loading = $state(!retained);
  let loadError = $state(false);
  let summary = $state.raw<ProgressSummary | null>(retained?.summary ?? null);
  let history = $state.raw<HistorySessionRecord[]>(retained?.history ?? []);
  let knownCharacters = $state.raw<string[]>(retained?.knownCharacters ?? []);
  let savedSession = $state.raw<SessionCheckpoint | null>(retained?.savedSession ?? null);
  const resumeAction = $derived(savedSession ? savedSessionAction(savedSession) : null);
  const historyStatus = $derived(learningData.historyStatus);
  const evidenceReady = $derived(isHistoryReady(historyStatus));
  const authoritative = $derived(learningData.authoritativeSnapshot);
  const optionalCheck = $derived(
    authoritative && isOptionalCheck(authoritative.recommendation.primary)
  );
  let guidedUnlockedStep = $state(retained?.guidedUnlockedStep ?? 1);
  let reviewHistory = $state.raw<LearningPilotHistory[]>(retained?.reviewHistory ?? []);
  let reviewHistoryError = $state(false);
  const hasActivity = $derived(
    savedSession ||
      summary?.hasRecentActivity ||
      history.length > 0 ||
      reviewHistory.length > 0 ||
      learningData.snapshot?.knownCharacters.length ||
      learningData.snapshot?.history.length ||
      learningData.snapshot?.hasProspectiveEvidence
  );
  const pilotCharacters = $derived(
    recordedCharacters(reviewHistory.flatMap((review) => review.attempts))
  );
  const characterRecords = $derived(
    authoritative?.characters.filter(
      (c) => c.hasGuidedRecord || pilotCharacters.includes(c.character)
    ) ?? []
  );
  const featuredPair = $derived(
    optionalCheck && !resumeAction && characterRecords.length && summary
      ? guidedRepeatPair(summary.confusionPairs, guidedUnlockedStep)
      : undefined
  );
  let mounted = false;
  let loadVersion = 0;
  let loadedOwner: string | null = initialOwner && retained ? initialOwner : null;
  let activeDb: IDBDatabase | null = null;

  async function loadProgress() {
    const resolved = tryGetTrainingOwner();
    if (!resolved.ok) {
      loadError = true;
      loading = false;
      return;
    }
    const owner = resolved.owner;
    const version = ++loadVersion;
    const current = () => mounted && version === loadVersion && owner === getTrainingOwner();
    // Background history updates replace the result only after they finish.
    if (owner !== loadedOwner) {
      loadedOwner = null;
      summary = null;
      history = [];
      knownCharacters = [];
      guidedUnlockedStep = 1;
      savedSession = null;
      reviewHistory = [];
      showHistory = false;
      loading = true;
    }
    loadError = false;
    let db: IDBDatabase | null = null;
    try {
      db = await openTrainingDb();
      if (!current()) return;
      activeDb = db;
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const repository = createSessionRepository(db, owner);
      const attemptRepository = createAttemptRepository(db, owner);
      const [attempts, sessions, checkpoints] = await Promise.all([
        attemptRepository.getAttemptsByTimeRange('0001-01-01T00:00:00.000Z', nowIso),
        repository.getSessions(),
        listCheckpoints(owner)
      ]);
      if (!current()) return;
      savedSession = checkpoints[0] ?? null;
      knownCharacters = recordedCharacters(attempts);
      guidedUnlockedStep = deriveGuidedLessonAccess(attempts, nowIso).unlockedStep;
      summary = summarizeProgress(attempts, sessions, nowIso);
      history = historyWithAnswerAccuracy(
        sessions.filter((session) => session.status !== 'in-progress').slice(0, 20),
        attempts
      );
      loadedOwner = owner;
      try {
        const reviews = await loadLearningPilotHistory(owner);
        if (current()) {
          reviewHistory = reviews
            .filter((review) => review.status !== 'in-progress' || review.completedPromptCount > 0)
            .slice(0, 10);
          reviewHistoryError = false;
        }
      } catch {
        if (current()) reviewHistoryError = true;
      }
      if (current())
        retainProgress({
          owner,
          dataVersion: trainingSyncState.dataVersion,
          summary,
          history,
          knownCharacters,
          guidedUnlockedStep,
          savedSession,
          reviewHistory
        });
    } catch (error) {
      if (current()) {
        console.error('Failed to load progress data:', error);
        loadError = true;
      }
    } finally {
      if (db) closeTrainingDb(db);
      if (activeDb === db) activeDb = null;
      if (current()) loading = false;
    }
  }

  onMount(() => {
    mounted = true;
    let revision = '';
    const unsubscribe = subscribeTrainingSync((state) => {
      const next = `${state.owner}:${state.version}`;
      if (revision === next) return;
      revision = next;
      void loadProgress();
    });
    return () => {
      unsubscribe();
      mounted = false;
      loadVersion++;
      if (activeDb) closeTrainingDb(activeDb);
    };
  });
</script>

<svelte:head>
  <title>{m.nav_progress()} · {SITE_NAME}</title>
</svelte:head>

<div class="progress-page training-page">
  <div class="progress-container">
    <header class="flex items-center justify-between flex-wrap gap-3 w-full text-start">
      <h1 class="page-title training-title">{m.nav_progress()}</h1>
    </header>
    {#if browser && trainingSyncState.owner === 'unclaimed'}
      <p class="progress-guest-cue">
        {m.guest_progress()}
        <a class="link standalone-target" href={localizedHref('/settings#sync-storage')}
          >{m.guest_clear()}</a
        >
      </p>
    {/if}
    <nav class="section-nav" aria-label={m.nav_progress()}>
      {#each TABS as tab (tab.value)}
        <a
          href={localizedHref(
            `/morse/progress?view=${tab.value}${browser && page.url.searchParams.has('status') ? `&status=${encodeURIComponent(page.url.searchParams.get('status')!)}` : ''}`
          )}
          aria-current={view === tab.value ? 'page' : undefined}>{tab.label()}</a
        >
      {/each}
    </nav>

    <LearningRefreshNotice />
    <TrainingSyncStatus {...trainingSyncState} />

    {#if (loadError && !summary) || learningData.phase === 'failed'}
      <div class="progress-section">
        <p role="alert">{m.progress_load_error()}</p>
        <button
          type="button"
          class="btn-primary"
          onclick={() => {
            void loadProgress();
            retryLearningData();
          }}>{m.progress_retry()}</button
        >
      </div>
    {:else if loading || !learningData.snapshot}
      <div class="loading-card" role="status">
        <span class="sr-only">{m.common_loading()}</span>
        <div class="skeleton loading-card" aria-hidden="true"></div>
      </div>
    {:else if summary}
      {#if loadError}
        <p class="notice" role="status">
          {m.progress_load_error()}
          <button type="button" class="link" onclick={() => void loadProgress()}
            >{m.progress_retry()}</button
          >
        </p>
      {/if}
      {#if historyStatus === 'incomplete'}
        <p role="status" class="progress-subtitle">{m.learning_coverage_partial()}</p>
      {:else if historyStatus === 'initializing'}
        <p role="status" class="progress-subtitle">{m.learning_history_loading()}</p>
      {:else if historyStatus === 'unavailable'}
        <p role="alert" class="progress-subtitle">{m.learning_history_unavailable()}</p>
        <button
          type="button"
          class="btn-ghost"
          onclick={() => {
            void syncLearningNow({ force: true, reason: 'manual' });
            retryLearningData();
          }}>{m.learning_history_retry()}</button
        >
      {/if}
      {#if !hasActivity && historyStatus === 'incomplete'}
        <a class="link" href={localizedHref('/settings#learning-evidence')}
          >{m.learning_next_history()}</a
        >
      {:else if !hasActivity && !evidenceReady}
        <!-- Initialization/unavailability status is shown above; do not claim an empty history. -->
      {:else if !hasActivity}
        <section class="progress-section progress-empty" aria-labelledby="empty-heading">
          <h2 id="empty-heading" class="section-title">{m.progress_empty_title()}</h2>
          <p class="progress-subtitle">{m.progress_empty_description()}</p>
          <a class="btn-primary" href={localizedHref('/morse/learn')}
            >{m.progress_return_course()}</a
          >
        </section>
      {:else}
        {#if view === 'overview' && resumeAction}
          <div class="guided-next">
            {#if resumeAction.hint}<p>{resumeAction.hint}</p>{/if}
            <a class="btn-primary" href={localizedHref(resumeAction.path)}>{resumeAction.title}</a>
          </div>
        {/if}
        {#if view === 'overview'}<PracticeActivity
            progressPage
            sessionCount={summary.sessionCount}
            guidedSessionCount={summary.guidedSessionCount}
            practiceSessionCount={summary.practiceSessionCount}
            legacySessionCount={summary.legacySessionCount}
            totalMinutes={summary.totalMinutes}
            timedSessionCount={summary.timedSessionCount}
            accuracyPercent={summary.accuracyPercent}
          />
        {/if}
        {#if view === 'overview' && !resumeAction && optionalCheck && characterRecords.length}
          <div class="guided-next">
            {#if featuredPair}
              <p>{m.guided_recent_answers(summary.recentAnswers)}</p>
              <p class="type-sm text-secondary">{confusionSummary(featuredPair)}</p>
            {/if}
            <a
              class="btn-primary"
              href={localizedHref('/morse/learn/session?step=' + guidedUnlockedStep)}
              >{m.learn_start_action({ step: guidedUnlockedStep })}</a
            >
          </div>
        {/if}
        {#if view === 'overview' && !learningData.snapshot?.checks.length && (summary.confusionPairs.length > 0 || summary.slowChars.length > 0)}
          <section class="progress-section" aria-label={m.progress_attention()}>
            <ConfusionList
              confusionPairs={summary.confusionPairs}
              slowChars={summary.slowChars}
              {knownCharacters}
              {featuredPair}
            />
          </section>
        {/if}

        {#if characterRecords.length && (view === 'characters' || (view === 'overview' && learningData.snapshot.knownCharacters.length >= 2))}
          <LearningOverview
            snapshot={learningData.snapshot}
            {characterRecords}
            unlockedLesson={guidedUnlockedStep}
            secondary={Boolean(resumeAction || optionalCheck)}
            details
            progressView={view}
          />
        {/if}
        {#if view !== 'history' && characterRecords.length === 0 && evidenceReady}
          <section
            class="progress-section progress-empty"
            aria-labelledby="character-empty-heading"
          >
            <h2 class="section-title" id="character-empty-heading">
              {m.progress_no_guided_characters()}
            </h2>
            <p class="progress-subtitle">{m.progress_guided_characters_hint()}</p>
            {#if summary.hasPracticeHistory}
              <a class="link" href={localizedHref('/morse/progress?view=history')}
                >{m.progress_view_practice_history()}</a
              >
            {/if}
            <a class={resumeAction ? 'link' : 'btn-primary'} href={localizedHref('/morse/learn')}
              >{m.progress_return_course()}</a
            >
          </section>
        {/if}
        {#if view === 'overview' && characterRecords.length}
          {#if !learningData.snapshot.hasMixedCheckHistory}
            <section class="check-summary grid gap-2" aria-label={m.progress_tab_characters()}>
              {#if isHistoryReady(historyStatus)}<p>{m.progress_no_checks_yet()}</p>{/if}
              <a
                class="link standalone-target"
                href={localizedHref('/morse/progress?view=characters')}
                >{m.progress_view_characters()}</a
              >
            </section>
          {:else}
            <section class="check-summary grid gap-2" aria-labelledby="check-summary-title">
              <h2 id="check-summary-title" class="section-title">{m.progress_latest_check()}</h2>
              <div class="recall-summary">
                {#each [['not-met', m.progress_below_target()], ['met', m.progress_passed()], ['stale', m.progress_no_current_result()]] as [criterion, label] (criterion)}
                  <a
                    aria-describedby="check-summary-title"
                    href={localizedHref(`/morse/progress?view=characters&status=${criterion}`)}
                  >
                    <span>{label}</span>
                    <strong
                      >{characterRecords.filter((c) =>
                        criterion === 'stale'
                          ? !['met', 'not-met'].includes(c.current.criterion)
                          : c.current.criterion === criterion
                      ).length}</strong
                    >
                  </a>
                {/each}
              </div>
            </section>
          {/if}
        {/if}
        {#if view === 'history'}
          <section class="progress-section" aria-labelledby="recent-sessions-heading">
            <div class="flex items-center gap-2">
              <h2 id="recent-sessions-heading" class="section-title">
                {m.progress_history_heading()}
              </h2>
              <InfoTip
                label={m.common_tip_label({ topic: m.progress_history_heading() })}
                text={m.history_unknown_hint()}
              />
            </div>
            {#if history.length > 0}
              <ol class="m-0 p-0 list-none" role="list">
                {#each showHistory ? history : history.slice(0, 5) as session (session.id)}
                  {@const introduced = LESSONS[session.step - 1]?.split('').join(', ')}
                  <li class="history-row">
                    <div class="session-summary justify-between flex-wrap">
                      <div class="session-copy">
                        <strong class="session-title">
                          {#if session.mode === 'practice'}
                            <Dumbbell size={18} class="practice-icon" aria-hidden="true" />
                            {#if session.practiceContext === 'groups'}
                              {m.practice_history_groups({ step: session.step })}
                            {:else if session.practiceContext === 'words'}
                              {m.context_words()}
                            {:else if session.practiceContext === 'callsigns'}
                              {m.context_callsigns()}
                            {:else if session.practiceContext === 'contact'}
                              {m.context_contact()}
                            {:else}
                              {m.practice_passage()}
                            {/if}
                          {:else if session.mode === 'legacy'}
                            <History size={18} aria-hidden="true" />
                            {m.progress_history_legacy_lesson({ step: session.step })}
                          {:else}
                            <Radio size={18} aria-hidden="true" />
                            {introduced
                              ? m.progress_history_lesson_characters({
                                  step: session.step,
                                  characters: introduced
                                })
                              : m.progress_history_lesson({ step: session.step })}
                          {/if}
                        </strong>
                        <time class="block mt-1" datetime={sessionOccurredAt(session)}
                          >{formatDateTime(sessionOccurredAt(session))}</time
                        >
                      </div>
                      <span class="session-status" class:abandoned={session.status === 'abandoned'}>
                        {#if session.status === 'abandoned'}
                          <CircleMinus size={14} aria-hidden="true" />{m.history_abandoned()}
                        {:else}
                          <CircleCheck size={14} aria-hidden="true" />{m.history_completed()}
                        {/if}
                      </span>
                    </div>
                    <dl class="session-metrics grid grid-cols-3 gap-3 m-0 type-sm wrap-anywhere">
                      <div>
                        <dt>{m.profile_cw_char_wpm()}</dt>
                        <dd class="mt-1 font-semibold">
                          {session.charWpm ?? m.progress_unmeasured()}
                        </dd>
                      </div>
                      <div>
                        <dt>{m.profile_cw_eff_wpm()}</dt>
                        <dd class="mt-1 font-semibold">
                          {session.effWpm ?? m.progress_unmeasured()}
                        </dd>
                      </div>
                      <div>
                        <dt>
                          {session.mode === 'practice'
                            ? m.practice_passage_accuracy()
                            : m.profile_history_accuracy()}
                        </dt>
                        <dd class="mt-1 font-semibold">
                          {session.accuracy == null
                            ? m.progress_unmeasured()
                            : formatPercent(session.accuracy)}
                          {#if session.accuracy != null}
                            <span class="accuracy-bar" aria-hidden="true">
                              <span style:width={`${session.accuracy * 100}%`}></span>
                            </span>
                          {/if}
                        </dd>
                      </div>
                    </dl>
                  </li>
                {/each}
              </ol>
              {#if history.length > 5}
                <button
                  type="button"
                  class="btn-ghost history-toggle"
                  aria-expanded={showHistory}
                  onclick={() => (showHistory = !showHistory)}
                  >{showHistory ? m.common_show_less() : m.progress_show_history()}</button
                >
              {/if}
            {:else}
              <p class="progress-subtitle">{m.progress_empty_description()}</p>
            {/if}
          </section>

          <details class="progress-section ui-disclosure">
            <summary>{m.progress_mastery_heading()}</summary>
            <p>{m.learning_legacy_hint()}</p>
            <CharacterMasteryGrid masteryMap={summary.masteryMap} />
          </details>
        {/if}
      {/if}
    {/if}
    {#if view === 'history' && learningData.snapshot?.history.length}<details
        class="progress-section ui-disclosure"
      >
        <summary>{m.history_learning()}</summary>
        <LearningHistory entries={learningData.snapshot.history} />
      </details>{/if}

    {#if view === 'history' && (reviewHistory.length || (reviewHistoryError && hasActivity))}
      <details class="progress-section ui-disclosure" open={reviewHistoryError}>
        <summary>{m.review_history_heading()}</summary>
        <p class="progress-subtitle">{m.review_local_only()}</p>
        {#if reviewHistoryError}<p role="alert">{m.progress_load_error()}</p>
          <button class="btn-ghost" onclick={loadProgress}>{m.progress_retry()}</button>{/if}
        <ol class="m-0 p-0 list-none">
          {#each reviewHistory as review (review.id)}
            <li class="history-row">
              <div class="session-summary justify-between flex-wrap">
                <strong
                  >{review.purpose === 'coaching'
                    ? m.review_title({ characters: review.targets.join(', ') })
                    : m.review_return_title()}</strong
                ><time class="block mt-1" datetime={review.completedAt ?? review.startedAt}
                  >{formatDateTime(review.completedAt ?? review.startedAt)}</time
                ><span>{m.review_answer_count({ count: review.attempts.length })}</span>
              </div>
              <span
                >{review.status === 'completed'
                  ? m.review_result_title()
                  : m.review_unfinished()}</span
              >
            </li>
          {/each}
        </ol>
      </details>
    {/if}
  </div>
</div>

<style>
  .section-nav {
    flex-wrap: wrap;
    container: progress-tabs / inline-size;
  }
  .section-nav a {
    flex-shrink: 0;
    white-space: nowrap;
  }
  @container progress-tabs (width < 16rem) {
    .section-nav a {
      flex-grow: 0;
    }
  }
  .guided-next {
    display: grid;
    justify-items: start;
    gap: var(--space-3);
  }
  .check-summary {
    padding-top: var(--space-5);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }
  .check-summary > a {
    justify-self: start;
  }
  .recall-summary {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--space-4);
  }
  .recall-summary a {
    display: grid;
    gap: var(--space-3);
    min-height: 48px;
    text-decoration: none;
    color: var(--text-secondary);
  }
  .recall-summary strong {
    color: var(--text-primary);
    font-size: var(--text-xl);
  }
  @media (max-width: 639px) {
    .recall-summary {
      grid-template-columns: 1fr;
    }
    .recall-summary a {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
  }

  .history-toggle {
    align-self: flex-start;
    min-height: var(--answer-target-min);
  }
  .history-row {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-4) 0;
    border-bottom: 1px solid var(--border);
  }
  .history-row:first-child {
    padding-top: 0;
  }
  .session-summary,
  .session-title,
  .session-status {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .session-title :global(svg) {
    flex-shrink: 0;
    color: var(--accent);
  }
  .session-title :global(.practice-icon) {
    color: var(--status-extra);
  }
  time,
  dt {
    color: var(--text-secondary);
    font-size: var(--text-xs);
  }
  .session-status {
    color: var(--status-good);
    font-size: var(--text-xs);
    gap: var(--space-1);
  }
  .session-status.abandoned {
    color: var(--status-ok);
  }
  .accuracy-bar {
    display: block;
    height: 4px;
    margin-top: var(--space-2);
    background: var(--progress-track);
  }
  .accuracy-bar > span {
    display: block;
    height: 100%;
    background: var(--progress-fill);
  }
  @media (min-width: 680px) {
    .history-row {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: var(--space-6);
      align-items: center;
    }
  }

  .progress-empty {
    padding: var(--space-6) 0;
    background: transparent;
    border: 0;
    border-radius: 0;
    align-items: flex-start;
    gap: var(--space-4);
  }
  .progress-empty .btn-primary {
    min-height: 3.25rem;
    margin-top: var(--space-2);
  }
  .progress-container :global(.learning-history) {
    margin-block: var(--space-4) 0;
  }
  .progress-container :global(.learning-history > h2) {
    display: none;
  }
  .progress-container {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-6);
    width: 100%;
    margin: 0 auto;
    overflow-wrap: anywhere;
    hyphens: auto;
  }

  .progress-guest-cue {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 var(--space-3);
    margin: calc(-1 * var(--space-4)) 0 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .progress-guest-cue .link {
    color: var(--text-secondary);
    text-decoration: underline;
    text-underline-offset: 0.18em;
    text-decoration-color: var(--border-control);
  }
  .progress-guest-cue .link:hover,
  .progress-guest-cue .link:focus-visible {
    color: var(--accent);
    text-decoration-color: currentColor;
  }

  .progress-subtitle {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-secondary);
    max-width: 28rem;
    line-height: var(--leading-normal);
  }

  .progress-section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    width: 100%;
    max-width: none;
  }

  .section-title {
    margin: 0;
    font-size: var(--text-lg);
    font-weight: 600;
    color: var(--text-primary);
  }

  details.progress-section {
    display: block;
  }

  .loading-card {
    height: 16rem;
    width: 100%;
    max-width: none;
  }
</style>
