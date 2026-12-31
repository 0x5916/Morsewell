<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Check } from '@lucide/svelte';
  import { DEFAULT_MASTERY_POLICY, type SessionSummary } from '../../training/v2/types';
  import type { SessionPersistenceStatus } from '../../training/v2/session-controller.svelte';
  import { resultView } from './result-view';
  import LessonRequirements from './LessonRequirements.svelte';
  import InfoTip from '../InfoTip.svelte';
  import * as m from '#lib/paraglide/messages.js';

  let {
    summary,
    persistenceStatus,
    busy = false,
    onNextLesson,
    onRepeatLesson,
    onFinish,
    storageStatus
  }: {
    summary: SessionSummary;
    persistenceStatus: SessionPersistenceStatus;
    busy?: boolean;
    onNextLesson: () => void;
    onRepeatLesson: () => void;
    onFinish: () => void;
    storageStatus?: Snippet;
  } = $props();
  const view = $derived(resultView(summary));
  const disabled = $derived(busy || persistenceStatus === 'saving');
  const courseComplete = $derived(persistenceStatus === 'saved' && view.reason === 'complete');
  const recommendation = $derived.by(() => {
    switch (view.reason) {
      case 'next':
        return m.lesson_result_unlocked({
          completed: summary.step,
          step: view.nextStep!,
          characters: view.nextCharacters
        });
      case 'accuracy':
        return m.lesson_result_accuracy_hint({
          percent: Math.round(DEFAULT_MASTERY_POLICY.targetAccuracy * 100)
        });
      case 'characters':
        return m.lesson_result_weak({
          step: summary.step,
          characters: summary.weakCharacters.join(', ')
        });
      case 'attempts':
        return m.lesson_result_more_answers();
      case 'sessions':
        return m.lesson_result_more_sessions();
      default:
        return '';
    }
  });
  function focusHeading(heading: HTMLElement) {
    heading.focus();
  }
</script>

<section
  class="result w-full max-w-[30rem] flex flex-col gap-6 py-4"
  aria-label={m.lesson_result_label()}
>
  <header>
    <p class="text-start mb-4 type-sm text-secondary">
      {m.home_lesson_title({ step: summary.step, characters: view.lessonCharacters })}
    </p>
    <h1 tabindex="-1" {@attach focusHeading}>
      <Check size={28} aria-hidden="true" />
      {courseComplete ? m.lesson_result_course_title() : m.lesson_result_title()}
    </h1>
  </header>

  <dl class="metrics accuracy-summary">
    <div>
      <dt>
        {view.accuracyPercent === null
          ? m.lesson_result_accuracy()
          : m.lesson_result_count({
              correct: summary.correctAttempts,
              total: summary.scoredAttempts
            })}
      </dt>
      <dd class="value m-0" class:unmeasured={view.accuracyPercent === null}>
        {view.accuracyPercent === null
          ? m.lesson_result_insufficient()
          : `${view.accuracyPercent}%`}
      </dd>
    </div>
  </dl>
  {#if persistenceStatus === 'saved' && recommendation}<p class="recommendation">
      {recommendation}
    </p>{/if}

  <div class="storage type-sm text-secondary">{@render storageStatus?.()}</div>

  <footer class="flex flex-col gap-2">
    {#if persistenceStatus === 'saved'}<button
        type="button"
        class="btn-primary"
        {disabled}
        onclick={view.action === 'next'
          ? onNextLesson
          : view.action === 'finish'
            ? onFinish
            : onRepeatLesson}
      >
        {view.action === 'next'
          ? m.lesson_result_next()
          : view.action === 'finish'
            ? m.lesson_result_finish()
            : m.lesson_result_repeat()}
      </button>{/if}
    <button
      type="button"
      class="btn-ghost"
      {disabled}
      onclick={courseComplete ? onRepeatLesson : onFinish}
    >
      {courseComplete ? m.lesson_result_repeat() : m.lesson_result_finish()}
    </button>
  </footer>

  {#if persistenceStatus === 'saved' && summary.remainingMasteries?.length}
    <LessonRequirements
      defaultOpen
      unlockTitle={m.lesson_result_requirements()}
      remainingMasteries={summary.remainingMasteries}
    />
  {/if}

  <details class="result-details ui-disclosure">
    <summary>{m.lesson_result_details()}</summary>
    {#if persistenceStatus === 'saved' && summary.coaching}<p
        class="detail text-secondary type-sm mt-2"
      >
        {#if summary.coaching.kind === 'accuracy'}{m.lesson_session_aim({
            percent: Math.round(DEFAULT_MASTERY_POLICY.targetAccuracy * 100)
          })}
        {:else if summary.coaching.kind === 'characters'}{m.lesson_session_review({
            characters: summary.coaching.characters.join(', ')
          })}
        {:else}{m.lesson_session_sample()}{/if}
      </p>{/if}

    <dl class="metrics">
      <div>
        <dt>
          {m.lesson_result_latency()}<InfoTip
            label={m.lesson_result_latency()}
            text={m.lesson_result_latency_hint()}
          />
        </dt>
        <dd class="value m-0" class:unmeasured={view.latencySeconds === null}>
          {view.latencySeconds === null
            ? m.lesson_result_insufficient()
            : m.lesson_result_seconds({ seconds: view.latencySeconds })}
        </dd>
      </div>
      <div class="replays">
        <dt>
          {m.lesson_result_replays()}<InfoTip
            label={m.lesson_result_replays()}
            text={m.lesson_result_replays_hint()}
          />
        </dt>
        <dd class="m-0">{summary.totalReplays}</dd>
      </div>
    </dl>
  </details>
</section>

<style>
  h1 {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: var(--space-3);
    margin: 0;
    font-size: var(--text-2xl);
    font-weight: 600;
    line-height: var(--leading-tight);
    overflow-wrap: anywhere;
  }
  h1:focus {
    outline: none;
  }
  h1 :global(svg) {
    color: var(--status-good);
    flex-shrink: 0;
  }
  .metrics {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4);
    margin: 0;
    text-align: start;
    font-variant-numeric: tabular-nums;
  }
  .metrics > div {
    flex: 1 1 8rem;
    min-width: 0;
  }
  dt {
    display: flex;
    align-items: center;
    min-height: 44px;
    color: var(--text-secondary);
    font-size: var(--text-sm);
  }
  .value {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-2xl);
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .unmeasured {
    font-family: var(--font-ui);
    font-size: var(--text-base);
    font-weight: 400;
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }
  .metrics > .replays {
    flex-basis: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .replays dd {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }
  .recommendation {
    margin: 0;
    font-size: var(--text-lg);
    font-weight: 500;
    text-align: start;
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }
  .accuracy-summary > div {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-2);
  }
  .accuracy-summary .value {
    text-align: end;
  }
  .result-details {
    text-align: start;
  }
  footer button {
    width: 100%;
    min-height: 3.5rem;
    white-space: normal;
  }
</style>
