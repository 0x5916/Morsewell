<script lang="ts">
  import { prepareCheckLink } from '#lib/check-start-intent.ts';
  import { LEARNING_POLICY } from '#lib/training/learning-policy/policy.ts';
  import type { LearningCharacter, LearningSnapshot } from '../../data/learning-snapshot';
  import { learningRecommendationHref } from '../../data/learning-snapshot';
  import {
    recommendationTitle,
    recommendationHint,
    criterionLabel,
    mixedGapText,
    mixedCriteriaText
  } from './recommendation-copy';
  import { isRecommendationLessonLocked } from '#lib/training/v2/lesson-access.ts';
  import { isHistoryReady } from '#lib/learning-history-status.ts';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import { formatDateTime, formatPercent } from '#lib/format.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { DEFAULT_MASTERY_POLICY as policy, type CharacterMastery } from '../../training/v2/types';
  import {
    buildCourseCharactersView,
    masteryStatusFor,
    type OverviewTileStatus
  } from '../progress/mastery-snapshot';
  import type { Attainment } from '../../training/learning-policy/types';
  import * as m from '#lib/paraglide/messages.js';
  let {
    snapshot,
    characterRecords = [],
    masteryMap,
    details = false,
    compact = false,
    secondary = false,
    progressView = null,
    unlockedLesson = null,
    onAction
  }: {
    snapshot: LearningSnapshot;
    characterRecords?: LearningCharacter[];
    masteryMap?: ReadonlyMap<string, CharacterMastery>;
    details?: boolean;
    compact?: boolean;
    secondary?: boolean;
    progressView?: string | null;
    /** Guided-course unlock boundary; learning evidence cannot exceed it. */
    unlockedLesson?: number | null;
    onAction?: () => void;
  } = $props();
  import { browser } from '$app/env';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { tick } from 'svelte';
  import { ChevronDown } from '@lucide/svelte';
  let scrollRegion = $state<HTMLDivElement>();
  let filterControl = $state<HTMLSelectElement>();
  const filter = $derived(
    browser &&
      progressView &&
      ['met', 'not-met', 'stale'].includes(page.url.searchParams.get('status') ?? '')
      ? page.url.searchParams.get('status')!
      : 'all'
  );
  async function changeFilter(value: string, focusFilter = false) {
    const url = new URL(page.url.href);
    url.searchParams.set('view', 'characters');
    url.searchParams.set('status', value);
    await goto(url, { reset: false });
    await tick();
    if (focusFilter) filterControl?.focus({ preventScroll: true });
    scrollRegion?.scrollTo({ top: 0 });
    if (filterControl && filterControl.getBoundingClientRect().top < 0)
      filterControl.scrollIntoView({ block: 'start' });
  }
  const primary = $derived(snapshot.recommendation.primary);
  const recommendationLocked = $derived(
    unlockedLesson !== null && isRecommendationLessonLocked(primary, unlockedLesson)
  );
  const nextHref = $derived(
    localizedHref(
      recommendationLocked
        ? '/morse/learn'
        : learningRecommendationHref(primary, snapshot.knownCharacters)
    )
  );
  const checkTargets = $derived(
    new URL(nextHref, 'https://local.invalid').searchParams.get('check')
  );
  const hasCompanions = $derived(
    checkTargets && snapshot.knownCharacters.some((c) => !checkTargets?.includes(c))
  );
  const promptCount = $derived(
    (checkTargets?.length ?? 0) * LEARNING_POLICY.opportunitiesPerTarget +
      (hasCompanions ? LEARNING_POLICY.anchorCount : 0)
  );
  function characterCheckLabel(character: LearningCharacter): string {
    if (character.current.criterion !== 'insufficient')
      return criterionLabel(character.current.criterion);
    if (!isHistoryReady(snapshot.historyStatus)) return m.learning_check_sync();
    switch (character.current.freshness) {
      case 'stale':
        return m.learning_check_old({ days: LEARNING_POLICY.freshnessMs / 86_400_000 });
      case 'none':
        return m.learning_check_none();
      default:
        return m.learning_check_incomplete();
    }
  }
  function checkStatus(character: LearningCharacter) {
    const criterion = character.current.criterion;
    return criterion === 'met' || criterion === 'not-met' ? criterion : 'stale';
  }
  // Keep the control available to reset a deep link and receive focus after reset.
  const showFilter = $derived(
    (browser && page.url.searchParams.has('status')) ||
      new Set(characterRecords.map(checkStatus)).size > 1
  );
  const filtered = $derived(
    characterRecords.filter((c) => filter === 'all' || checkStatus(c) === filter)
  );
  const recordedCharSet = $derived(new Set(characterRecords.map((c) => c.character)));
  const courseView = $derived(
    masteryMap && unlockedLesson !== null
      ? buildCourseCharactersView(masteryMap, unlockedLesson, recordedCharSet)
      : null
  );
  const masterySummaryLine = $derived(
    courseView
      ? courseView.summary.reviewCount > 0
        ? m.progress_mastery_summary_review({
            mastered: courseView.summary.masteredCount,
            review: courseView.summary.reviewCount,
            inProgress: courseView.summary.inProgressCount,
            upcoming: courseView.summary.upcomingCount
          })
        : m.progress_mastery_summary({
            mastered: courseView.summary.masteredCount,
            inProgress: courseView.summary.inProgressCount,
            upcoming: courseView.summary.upcomingCount
          })
      : null
  );
  function guidedStatusLabel(status: OverviewTileStatus): string {
    switch (status) {
      case 'mastered':
        return m.progress_mastery_mastered();
      case 'review':
        return m.progress_mastery_review();
      default:
        return m.progress_mastery_in_progress();
    }
  }
  function guidedStatLine(mastery: CharacterMastery): string {
    if (mastery.totalAttempts <= 0) {
      return m.progress_tile_zero_answers({ required: policy.minAttemptsForStability });
    }
    const parts = [
      formatPercent(mastery.rollingAccuracy),
      `${Math.min(mastery.totalAttempts, policy.minAttemptsForStability)}/${policy.minAttemptsForStability}`
    ];
    if (mastery.medianLatencyMs !== null) {
      const seconds = (mastery.medianLatencyMs / 1000).toLocaleString(getLocale(), {
        maximumFractionDigits: 1,
        minimumFractionDigits: 1
      });
      parts.push(m.lesson_result_seconds({ seconds }));
    }
    return parts.join(' · ');
  }
  const award = (value: Attainment | null) =>
    !value
      ? m.learning_notyet()
      : value.status === 'verified'
        ? m.learning_awarded()
        : m.learning_provisional();
</script>

<section
  class="learning-overview flex flex-col items-start gap-4 w-full"
  class:progress-evidence={details}
  class:secondary
>
  {#if progressView !== 'characters' && progressView !== 'history'}{#if snapshot.historyStatus === 'initializing' || snapshot.historyStatus === 'unavailable'}<div
        class="recommendation"
      >
        {#if snapshot.historyStatus === 'unavailable'}
          <p role="status">{m.learning_history_unavailable()}</p>
          <a class="link" href={localizedHref('/settings#learning-evidence')}
            >{m.learning_history_retry()}</a
          >
        {:else}
          <p role="status">{m.learning_history_loading()}</p>
        {/if}
      </div>
    {:else if secondary && checkTargets && !compact && !details}
      <details class="optional-check-disclosure">
        <summary class="training-disclosure">
          <span class="disclosure-title"
            >{m.optional_check_targets({
              characters: checkTargets.split('').join(', ')
            })}</span
          >
          <span class="disclosure-meta" aria-hidden="true">
            {m.check_entry_facts({
              count: promptCount,
              speed: snapshot.profile.charWpm
            })}
          </span>
        </summary>
        <div class="optional-check-body">
          <p>{m.check_first_credit()}</p>
          <p>{m.mixed_setup({ count: promptCount })}</p>
          {#if hasCompanions}<p>
              {m.check_extra_prompts({ count: LEARNING_POLICY.anchorCount })}
            </p>{/if}
          <p>{m.mixed_support_hint()}</p>
          {#if snapshot.coverage === 'local-only'}
            <p class="supporting">{m.learning_coverage_local()}</p>
          {/if}
          {#if recommendationLocked}
            <p role="status">{m.learning_next_locked({ step: primary.lesson ?? 1 })}</p>
            <div>
              <a class="btn-ghost" href={localizedHref('/morse/learn')}
                >{m.progress_return_course()}</a
              >
            </div>
          {:else if onAction}
            <div>
              <button type="button" class="btn-ghost" onclick={onAction}
                >{m.check_begin_explicit()}</button
              >
            </div>
          {:else}
            <div>
              <a class="btn-ghost" href={nextHref} onclick={prepareCheckLink}
                >{m.check_begin_explicit()}</a
              >
            </div>
          {/if}
        </div>
      </details>
    {:else}<div class="recommendation">
        {#if !compact}<header class="flex flex-col gap-2">
            <h2 class="type-xl">
              {checkTargets
                ? (secondary ? m.optional_check_targets : m.mixed_targets)({
                    characters: checkTargets.split('').join(', ')
                  })
                : m.learning_overview_heading()}
            </h2>
            <p>
              {checkTargets
                ? m.check_entry_facts({ count: promptCount, speed: snapshot.profile.charWpm })
                : recommendationHint(primary, snapshot.profile.charWpm)}
            </p>
            {#if checkTargets}<p>{m.check_first_credit()}</p>{/if}
          </header>{:else if checkTargets}<div>
            <p>{m.check_entry_facts({ count: promptCount, speed: snapshot.profile.charWpm })}</p>
            <p>{m.check_first_credit()}</p>
          </div>{/if}
        {#if recommendationLocked}
          <p role="status">
            {m.learning_next_locked({ step: primary.lesson ?? 1 })}
          </p>
          <a class={secondary ? 'btn-ghost' : 'btn-primary'} href={localizedHref('/morse/learn')}
            >{m.progress_return_course()}</a
          >
        {:else if onAction}<button
            type="button"
            class={secondary ? 'btn-ghost' : 'btn-primary'}
            onclick={onAction}
            >{checkTargets ? m.check_begin_explicit() : recommendationTitle(primary)}</button
          >
        {:else}
          <a
            class={secondary ? 'btn-ghost' : 'btn-primary'}
            href={nextHref}
            onclick={prepareCheckLink}
            >{checkTargets ? m.check_begin_explicit() : recommendationTitle(primary)}</a
          >
        {/if}
      </div>
      {#if checkTargets && !compact}<details class="ui-disclosure">
          <summary>{m.check_how()}</summary>
          <p>{m.mixed_setup({ count: promptCount })}</p>
          {#if hasCompanions}<p>
              {m.check_extra_prompts({ count: LEARNING_POLICY.anchorCount })}
            </p>{/if}
          <p>{m.mixed_support_hint()}</p>
          <p>{mixedGapText()}</p>
        </details>{/if}{/if}
  {/if}
  {#if !compact && !progressView && snapshot.historyStatus === 'incomplete'}<p role="status">
      {m.learning_coverage_partial()}
    </p>
  {:else if !compact && !progressView && !(secondary && checkTargets) && snapshot.coverage === 'local-only'}<p
      class="supporting type-sm"
    >
      {m.learning_coverage_local()}
    </p>{/if}
  {#if details && (snapshot.historyStatus === 'initializing' || snapshot.historyStatus === 'unavailable')}
    <p role="status" class="supporting type-sm">{m.learning_history_loading()}</p>
  {:else if details}
    <div
      class="characters-view w-full"
      hidden={progressView !== null && progressView !== 'characters'}
    >
      <div class="characters-toolbar">
        <div class="characters-heading-group">
          <h2 class="type-xl">{m.progress_character_records()}</h2>
          <p class="record-count" aria-live="polite">
            {#if masterySummaryLine && filter === 'all'}
              <span>{masterySummaryLine}</span>
            {:else}
              <span>{m.progress_record_count({ count: filtered.length })}</span>
            {/if}
          </p>
        </div>
        {#if showFilter}<label class="character-filter">
            <span class="sr-only">{m.progress_character_filter()}</span>
            <select
              class="select"
              bind:this={filterControl}
              bind:value={() => filter, (value) => void changeFilter(value)}
            >
              <option value="all">{m.history_all()}</option>
              <option value="not-met">{m.learning_current_notmet()}</option>
              <option value="met">{m.learning_current_met()}</option>
              <option value="stale">{m.learning_current_stale()}</option>
            </select>
          </label>{/if}
      </div>
      {#if snapshot.confusions.length}
        <section class="characters-confusions">
          <h3>{m.progress_confusions()}</h3>
          {#each snapshot.confusions as finding (`${finding.expected}-${finding.actual}`)}
            <p>
              {m.learning_confusion({
                expected: finding.expected,
                actual: finding.actual,
                count: finding.confusionCount,
                total: finding.opportunityCount
              })}
            </p>
            {#if [finding.expected, finding.actual].every( (ch) => snapshot.knownCharacters.includes(ch) )}<a
                class="link"
                href={localizedHref(
                  `/morse/learn/session?review=${finding.expected}${finding.actual}`
                )}>{m.review_title({ characters: `${finding.expected}, ${finding.actual}` })}</a
              >{/if}
          {/each}
        </section>
      {/if}
      {#if filtered.length === 0}
        <div class="empty-records">
          <p>{m.progress_no_characters()}</p>
          <button type="button" class="btn-ghost" onclick={() => void changeFilter('all', true)}>
            {m.progress_show_all_characters()}
          </button>
        </div>
      {:else}
        <!-- Keyboard users must be able to scroll this named region. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
          bind:this={scrollRegion}
          class="character-scroll w-full"
          role="region"
          tabindex="0"
          aria-label={m.progress_tab_characters()}
        >
          <ul class="characters-grid">
            {#each filtered as character (character.character)}
              {@const guidedMastery = masteryMap?.get(character.character)}
              {@const guidedStatus = guidedMastery ? masteryStatusFor(guidedMastery) : null}
              <li class="character-card">
                <details class="character-evidence w-full">
                  <summary>
                    <div class="character-summary-top">
                      <strong>{character.character}</strong>
                      <span class="character-summary-right">
                        {#if guidedStatus}
                          <span
                            class={[
                              'character-mastery-status',
                              guidedStatus === 'mastered' && 'is-good',
                              guidedStatus === 'review' && 'is-review'
                            ]}
                          >
                            {guidedStatusLabel(guidedStatus)}
                          </span>
                        {/if}
                        <ChevronDown size={18} aria-hidden="true" />
                      </span>
                    </div>
                    {#if guidedMastery}
                      <span class="character-mastery-stat">{guidedStatLine(guidedMastery)}</span>
                    {/if}
                    {#if guidedStatus !== 'mastered' || character.current.freshness !== 'none' || !isHistoryReady(snapshot.historyStatus)}
                      <span class="character-check-status">{characterCheckLabel(character)}</span>
                    {/if}
                  </summary>
                  <div class="evidence-details">
                    {#if character.current.counts && character.current.counts.eligible > 0}<p>
                        {m.mixed_count({
                          character: character.character,
                          correct: character.current.counts.unassistedCorrect,
                          total: character.current.counts.eligible
                        })}
                      </p>{/if}
                    <h3>{m.progress_past_milestones()}</h3>
                    <dl class="flex flex-col gap-2">
                      <div>
                        <dt class="text-secondary">{m.learning_proficiency()}</dt>
                        <dd class="m-0">{award(character.proficiency)}</dd>
                      </div>
                      <div>
                        <dt class="text-secondary">{m.learning_retention()}</dt>
                        <dd class="m-0">{award(character.retention)}</dd>
                      </div>
                    </dl>
                    {#if character.evidence.revalidation.length || character.evidence.historical.some((a) => a.status === 'unverified')}<p
                      >
                        {m.learning_claim_uncertain()}
                      </p>{/if}
                    {#if character.review && isHistoryReady(snapshot.historyStatus)}
                      {#if character.review.lastExposureAt}
                        <p>
                          {m.learning_last_heard({
                            character: character.character,
                            date: formatDateTime(character.review.lastExposureAt)
                          })}
                        </p>
                      {/if}
                      <p>
                        {character.review.ready
                          ? m.learning_review_due()
                          : character.review.actionableAt
                            ? m.learning_review_on({
                                date: formatDateTime(character.review.actionableAt)
                              })
                            : m.learning_review_wait()}
                      </p>
                    {/if}
                    {#if snapshot.knownCharacters.length >= 2 && snapshot.knownCharacters.includes(character.character)}
                      <p>
                        {m.check_character_plan({
                          targets: LEARNING_POLICY.opportunitiesPerTarget,
                          character: character.character,
                          other: LEARNING_POLICY.anchorCount
                        })}
                      </p>
                      <p>{m.check_first_credit()}</p>
                      <a
                        class="link"
                        onclick={prepareCheckLink}
                        href={localizedHref(
                          `/morse/learn/session?check=${encodeURIComponent(character.character)}`
                        )}>{m.learning_check({ character: character.character })}</a
                      >
                    {:else}
                      <p>
                        {snapshot.knownCharacters.includes(character.character)
                          ? m.learning_check_needs_partner()
                          : m.learning_check_needs_target({ character: character.character })}
                      </p>
                      <a class="link" href={localizedHref('/morse')}>{m.morse_title()}</a>
                    {/if}
                  </div>
                </details>
              </li>
            {/each}
            {#if filter === 'all' && courseView && courseView.unlockedUnrecorded.length > 0}
              {#each courseView.unlockedUnrecorded as item (item.character)}
                <li class="character-card character-card--course">
                  <div class="course-tile">
                    <div class="character-summary-top">
                      <span class="course-tile-glyph">{item.character}</span>
                      <span class="character-mastery-status"
                        >{m.progress_mastery_in_progress()}</span
                      >
                    </div>
                    <span class="character-mastery-stat">
                      {m.progress_tile_zero_answers({ required: policy.minAttemptsForStability })}
                    </span>
                    <span class="character-check-status"
                      >{m.learn_path_lesson({ step: item.step })}</span
                    >
                  </div>
                </li>
              {/each}
            {/if}
          </ul>
        </div>
        {#if filter === 'all' && courseView && courseView.upcoming.length > 0}
          <section class="upcoming-course" aria-label={m.progress_upcoming_next()}>
            <div class="upcoming-course-head">
              <h3>{m.progress_upcoming_next()}</h3>
              <span class="upcoming-course-count">{courseView.upcoming.length}</span>
            </div>
            <div class="upcoming-course-grid">
              {#each courseView.upcoming as item (item.character)}
                <span class="upcoming-chip" title={m.learn_path_lesson({ step: item.step })}
                  >{item.character}</span
                >
              {/each}
            </div>
          </section>
        {/if}
      {/if}
      <div class="characters-footer">
        <details class="ui-disclosure check-rules-disclosure">
          <summary>{m.check_how()}</summary>
          <p>
            {m.check_current_rule({
              speed: snapshot.profile.charWpm,
              days: LEARNING_POLICY.freshnessMs / 86_400_000,
              correct: LEARNING_POLICY.successesPerCheck,
              total: LEARNING_POLICY.opportunitiesPerTarget
            })}
          </p>
          <p>{m.mixed_support_hint()}</p>
          <p>{mixedCriteriaText()}</p>
          <p>{mixedGapText()}</p>
          <p>{m.learning_review_gap({ hours: LEARNING_POLICY.coldGapMs / 3_600_000 })}</p>
        </details>
        {#if filtered.length > 0}
          <p class="record-note">{m.learning_history_hint()}</p>
        {/if}
      </div>
    </div>
  {/if}
</section>

<style>
  .characters-view {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }
  .characters-toolbar {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-3) var(--space-5);
  }
  .characters-heading-group {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    min-width: 0;
  }
  .characters-heading-group h2 {
    font-size: var(--text-lg);
    font-weight: 600;
    color: var(--text-primary);
  }
  .record-count {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .characters-confusions {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-4);
    background: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
  }
  .characters-confusions h3 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-primary);
  }
  .record-note {
    margin-top: var(--space-2);
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .empty-records {
    display: grid;
    justify-items: start;
    gap: var(--space-3);
    padding-block: var(--space-4);
  }
  .evidence-details h3 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-primary);
  }
  .character-evidence summary,
  .evidence-details a {
    scroll-margin-block: 6rem;
  }
  .character-scroll:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 4px;
    border-radius: var(--radius-sm);
  }
  .character-filter {
    display: grid;
    flex: 0 1 15rem;
    min-width: min(100%, 11rem);
  }
  .character-filter select {
    min-height: 48px;
    min-width: 0;
    width: 100%;
  }
  @media (max-width: 639px) {
    .character-filter {
      flex: 1 1 100%;
    }
  }
  @media (min-width: 960px) and (min-height: 700px) {
    .character-scroll {
      max-height: min(55dvh, max(12rem, calc(100dvh - 24rem)));
      overflow-y: auto;
      scrollbar-gutter: stable;
    }
  }

  .recommendation {
    display: contents;
  }
  .progress-evidence {
    gap: var(--space-3);
  }
  .progress-evidence .recommendation {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-6);
    padding: var(--space-5) 0 0;
    width: 100%;
    background: transparent;
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    border-radius: 0;
  }
  .progress-evidence.secondary .recommendation h2 {
    font-size: var(--text-base);
  }
  .progress-evidence .ui-disclosure > summary {
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-secondary);
    --disclosure-chevron: var(--text-secondary);
  }
  .secondary:not(.progress-evidence) {
    margin-top: 0;
    padding-top: 0;
    border-top: 0;
    gap: var(--space-2);
  }
  .optional-check-disclosure {
    width: 100%;
    container-type: inline-size;
    background: transparent;
    border: 0;
    border-radius: 0;
  }
  .optional-check-disclosure > summary {
    position: relative;
    width: fit-content;
    max-width: 100%;
    overflow-wrap: anywhere;
    hyphens: auto;
    min-height: var(--answer-target-min);
    padding-block: var(--space-2);
    padding-inline: calc(var(--space-2) + 1.15rem) var(--space-2);
    margin-inline: calc(-1 * var(--space-2));
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: var(--text-sm);
    font-weight: 500;
    line-height: var(--leading-snug);
    transition: background-color var(--transition-fast);
  }
  .optional-check-disclosure > summary::before {
    position: absolute;
    inset-inline-start: calc(var(--space-2) + 0.1rem);
    top: calc(var(--space-2) + 0.36rem);
    margin: 0;
  }
  .optional-check-disclosure > summary:hover {
    background: var(--bg-inset);
  }
  .disclosure-title {
    color: var(--text-primary);
    font-weight: 500;
  }
  .disclosure-meta {
    display: inline;
    max-width: 100%;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
    color: var(--text-muted);
  }
  .disclosure-meta::before {
    content: '·';
    margin-inline: 0.4rem;
  }
  @media (max-width: 599px) {
    .disclosure-meta {
      display: block;
      margin-top: 0.15rem;
    }
    .disclosure-meta::before {
      content: none;
    }
  }
  @container (width < 30rem) {
    .disclosure-meta {
      display: block;
      margin-top: 0.15rem;
    }
    .disclosure-meta::before {
      content: none;
    }
  }
  .optional-check-disclosure[open] .disclosure-meta {
    opacity: 0.55;
  }
  .optional-check-body {
    max-width: 36rem;
    padding: var(--space-2) 0 var(--space-3) 1.35rem;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .optional-check-body p {
    margin: 0;
  }
  .secondary:not(.progress-evidence) .recommendation h2 {
    font-size: var(--text-base);
    color: var(--text-primary);
  }
  .secondary:not(.progress-evidence) .recommendation p {
    font-size: var(--text-sm);
  }
  .secondary:not(.progress-evidence) .ui-disclosure > summary {
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-secondary);
    --disclosure-chevron: var(--text-secondary);
  }
  .supporting {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .progress-evidence header p {
    font-size: var(--text-sm);
  }
  .progress-evidence .recommendation .btn-primary {
    flex-shrink: 0;
    min-height: 3.25rem;
  }
  .progress-evidence > p {
    font-size: var(--text-sm);
  }
  .characters-grid {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 17.5rem), 1fr));
    gap: var(--space-4);
    align-items: start;
    width: 100%;
  }
  .character-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    background: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
    transition: border-color var(--transition-fast);
  }
  .character-card:not(.character-card--course):hover {
    border-color: var(--border-control);
  }
  .character-evidence summary,
  .course-tile {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: 1.1rem 1.2rem;
    min-width: 0;
  }
  .character-evidence summary {
    cursor: pointer;
    list-style: none;
  }
  .character-evidence summary::-webkit-details-marker {
    display: none;
  }
  .character-summary-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .character-summary-right {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
  }
  .character-evidence summary :global(svg) {
    flex-shrink: 0;
    color: var(--text-muted);
    transition: transform var(--transition-fast) var(--ease-smooth);
  }
  .character-evidence[open] summary :global(svg) {
    transform: rotate(180deg);
  }
  .character-evidence summary strong,
  .course-tile-glyph {
    font-family: var(--font-mono);
    font-size: 1.875rem;
    font-weight: 700;
    line-height: 1;
    color: var(--text-primary);
  }
  .character-mastery-status {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
  }
  .character-mastery-status.is-good {
    color: var(--status-good);
  }
  .character-mastery-status.is-review {
    color: var(--status-ok);
  }
  .character-mastery-stat {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .character-check-status {
    font-size: var(--text-xs);
    color: var(--text-muted);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
  }
  .evidence-details {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-4) 1.2rem 1.15rem;
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    font-size: var(--text-sm);
  }
  .upcoming-course {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding-top: var(--space-5);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }
  .upcoming-course-head {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }
  .upcoming-course-head h3 {
    margin: 0;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-muted);
  }
  .upcoming-course-count {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .upcoming-course-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(2.25rem, 1fr));
    gap: var(--space-1);
  }
  .upcoming-chip {
    display: inline-grid;
    place-items: center;
    min-width: 2.25rem;
    height: 2.25rem;
    padding-inline: 0.35rem;
    background: var(--bg-inset);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-muted);
  }
  .characters-footer {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding-top: var(--space-4);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }
  .check-rules-disclosure p {
    font-size: var(--text-sm);
    margin-bottom: var(--space-2);
  }
  .check-rules-disclosure p:last-child {
    margin-bottom: 0;
  }
  @media (max-width: 639px) {
    .progress-evidence .recommendation {
      flex-direction: column;
      align-items: flex-start;
    }
    .characters-grid {
      gap: 0.65rem;
    }
    .character-evidence summary,
    .course-tile {
      padding: 0.9rem 1.05rem;
    }
    .character-evidence summary strong,
    .course-tile-glyph {
      font-size: 1.625rem;
    }
  }
  h2,
  p,
  dl {
    margin: 0;
  }
  p {
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }
  section a.link {
    min-height: 3rem;
    display: inline-flex;
    align-items: center;
  }
  a.btn-primary,
  button.btn-primary {
    min-height: 3rem;
    white-space: normal;
    text-align: center;
  }
  dl div {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--space-4);
  }
</style>
