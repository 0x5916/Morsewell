<script lang="ts">
  import { Play, RotateCcw, AlertCircle } from '@lucide/svelte';
  import * as m from '#lib/paraglide/messages.js';
  import { LESSONS } from '#lib/training/sequence.ts';
  import type { KochTerrainHint } from './koch-terrain';
  import LessonHeading from './LessonHeading.svelte';

  export type HeroStateKind =
    'new' | 'next' | 'review-due' | 'resume' | 'complete' | 'loading' | 'error';

  interface Props {
    kind: HeroStateKind;
    step?: number;
    introducedChar?: string;
    reviewChars?: string[];
    resumableSessionId?: string;
    errorMessage?: string;
    sessionActionPending?: boolean;
    secondary?: boolean;
    hasPartialProgress?: boolean;
    hint?: string;
    terrainHint?: KochTerrainHint;
    recentAnswers?: { correct: number; total: number } | null;
    onStart: (step: number) => void;
    onResume?: (sessionId: string) => void;
    onDiscardResume?: () => void;
  }

  let {
    kind = 'new',
    step = 1,
    introducedChar = 'KM',
    reviewChars = [],
    resumableSessionId,
    errorMessage = '',
    sessionActionPending = false,
    secondary = false,
    hasPartialProgress = false,
    hint = '',
    terrainHint,
    recentAnswers = null,
    onStart = () => {},
    onResume = () => {},
    onDiscardResume = () => {}
  }: Props = $props();

  const actionClass = $derived([secondary ? 'btn-ghost' : 'btn-cta', 'training-start']);

  const statParts = $derived.by(() => {
    if (!recentAnswers || recentAnswers.total <= 0) return null;
    const ratio = `${recentAnswers.correct}/${recentAnswers.total}`;
    const full = m.guided_recent_answers(recentAnswers);
    const index = full.indexOf(ratio);
    if (index === -1) return { before: '', ratio, after: ` ${full}` };
    return {
      before: full.slice(0, index),
      ratio,
      after: full.slice(index + ratio.length)
    };
  });
</script>

{#snippet startLesson(lessonStep: number, characters: string, showInstruction = false)}
  <LessonHeading step={lessonStep} {characters} {terrainHint}>
    {#if statParts}
      <p class="learn-stat-line">
        {statParts.before}<span class="learn-stat-num">{statParts.ratio}</span>{statParts.after}
      </p>
    {:else if hint || showInstruction}
      <p class="hero-desc">{hint || m.learn_new_description()}</p>
    {/if}
  </LessonHeading>
  <div class="hero-actions">
    <button type="button" class={actionClass} onclick={() => onStart(lessonStep)}>
      <Play size={18} aria-hidden="true" />
      <span
        >{hasPartialProgress
          ? m.learn_continue_action({ step: lessonStep })
          : m.learn_start_action({ step: lessonStep })}</span
      >
    </button>
  </div>
{/snippet}

<div
  class="learn-hero-card"
  role="region"
  aria-label={secondary
    ? m.home_lesson_title({ step, characters: introducedChar.split('').join(', ') })
    : m.learn_next_recommendation()}
  aria-busy={kind === 'loading' || sessionActionPending}
>
  {#if kind === 'loading'}
    <span class="sr-only" role="status">{m.common_loading()}</span>
    <div class="skeleton hero-skeleton-eyebrow" aria-hidden="true"></div>
    <div class="skeleton hero-skeleton-title" aria-hidden="true"></div>
    <div class="skeleton hero-skeleton-desc" aria-hidden="true"></div>
    <div class="skeleton hero-skeleton-btn" aria-hidden="true"></div>
  {:else if kind === 'error'}
    <div class="hero-error flex items-start gap-3" role="alert">
      <AlertCircle size={24} />
      <div>
        <h2 class="hero-title">{m.learn_data_error_title()}</h2>
        <p class="hero-desc">{errorMessage || m.learn_data_error_description()}</p>
      </div>
    </div>
  {:else if kind === 'resume' && resumableSessionId}
    <div class="learn-lesson-heading">
      <h2 class="hero-title">{m.learn_restart_title({ step })}</h2>
      <p class="hero-desc">{m.learn_restart_description()}</p>
    </div>
    <div class="hero-actions">
      <button
        type="button"
        class={actionClass}
        disabled={sessionActionPending}
        onclick={() => onResume(resumableSessionId)}
      >
        <Play size={18} aria-hidden="true" />
        <span>{m.learn_restart_action()}</span>
      </button>
      <button
        type="button"
        class="btn-ghost"
        disabled={sessionActionPending}
        onclick={onDiscardResume}
      >
        {m.learn_dismiss_action()}
      </button>
    </div>
  {:else if kind === 'review-due'}
    <div class="learn-lesson-heading">
      <p class="hero-status is-review">{m.learn_review_eyebrow()}</p>
      <h2 class="hero-title">{m.learn_review_title({ characters: reviewChars.join(', ') })}</h2>
      {#if statParts}
        <p class="learn-stat-line">
          {statParts.before}<span class="learn-stat-num">{statParts.ratio}</span>{statParts.after}
        </p>
      {:else}
        <p class="hero-desc">{hint || m.learn_review_description()}</p>
      {/if}
    </div>
    <div class="hero-actions">
      <button type="button" class={actionClass} onclick={() => onStart(step)}>
        <RotateCcw size={16} aria-hidden="true" />
        <span>{m.learn_review_action({ step })}</span>
      </button>
    </div>
  {:else if kind === 'complete'}
    <div class="learn-lesson-heading">
      <p class="hero-status is-complete">{m.learn_complete_eyebrow()}</p>
      <h2 class="hero-title">{m.learn_complete_title()}</h2>
      <p class="hero-desc">{m.learn_complete_description({ count: LESSONS.join('').length })}</p>
    </div>
    <div class="hero-actions">
      <button type="button" class={actionClass} onclick={() => onStart(LESSONS.length)}>
        <Play size={18} aria-hidden="true" />
        <span>{m.learn_complete_action()}</span>
      </button>
    </div>
  {:else if kind === 'new'}
    {@render startLesson(1, LESSONS[0], true)}
  {:else}
    {@render startLesson(step, introducedChar)}
  {/if}
</div>

<style>
  .learn-hero-card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-4);
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    width: 100%;
    position: relative;
  }

  .learn-lesson-heading {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }

  .hero-status {
    margin: 0;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
  }

  .hero-status.is-review {
    color: var(--learning-review);
  }

  .hero-status.is-complete {
    color: var(--learning-stable);
  }

  .hero-title {
    margin: 0;
    font-variant-numeric: tabular-nums;
    font-size: 1.5rem;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--text-primary);
    line-height: var(--leading-tight);
  }

  .hero-title:lang(ja),
  .hero-title:lang(zh) {
    letter-spacing: normal;
  }

  .hero-desc,
  .learn-stat-line {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-secondary);
    line-height: var(--leading-normal);
    max-width: 36rem;
  }

  .learn-stat-num {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 0.94em;
    font-weight: 600;
    color: var(--text-primary);
  }

  .hero-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-3);
    width: 100%;
  }

  .hero-error {
    color: var(--learning-error);
  }

  .skeleton {
    max-width: 100%;
  }

  .hero-skeleton-eyebrow {
    height: 0.8rem;
    width: 6rem;
  }

  .hero-skeleton-title {
    height: 1.75rem;
    width: 16rem;
  }

  .hero-skeleton-desc {
    height: 1rem;
    width: 22rem;
  }

  .hero-skeleton-btn {
    height: 3rem;
    width: 12rem;
    margin-top: var(--space-3);
  }

  @media (max-width: 599px) {
    .hero-title {
      font-size: 1.375rem;
    }
    .hero-actions > .btn-ghost {
      width: 100%;
    }
  }
</style>
