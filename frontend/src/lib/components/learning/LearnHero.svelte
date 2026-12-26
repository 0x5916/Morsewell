<script lang="ts">
  import { Play, RotateCcw, AlertCircle } from '@lucide/svelte';
  import * as m from '#lib/paraglide/messages.js';
  import { getLessonCharacterSet, LESSONS } from '#lib/training/sequence.ts';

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
    embedded?: boolean;
    secondary?: boolean;
    hint?: string;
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
    embedded = false,
    secondary = false,
    hint = '',
    recentAnswers = null,
    onStart = () => {},
    onResume = () => {},
    onDiscardResume = () => {}
  }: Props = $props();

  const MAX_PRACTICED_TILES = 5;
  const CHAR_TOKEN = '\u0000';

  const actionClass = $derived([
    secondary ? 'btn-ghost' : 'btn-cta',
    embedded ? 'training-start' : 'hero-btn'
  ]);

  function lessonTitleParts(lessonStep: number) {
    const template = m.home_lesson_title({ step: lessonStep, characters: CHAR_TOKEN });
    const index = template.indexOf(CHAR_TOKEN);
    if (index === -1) return { before: template, after: '' };
    return {
      before: template.slice(0, index),
      after: template.slice(index + CHAR_TOKEN.length)
    };
  }

  const stageStep = $derived(kind === 'new' ? 1 : step);
  const newChars = $derived((kind === 'new' ? LESSONS[0] : introducedChar).split(''));
  const allPracticedChars = $derived(stageStep > 1 ? getLessonCharacterSet(stageStep - 1) : []);
  const visiblePracticedChars = $derived(allPracticedChars.slice(-MAX_PRACTICED_TILES));
  const hiddenPracticedCount = $derived(
    Math.max(0, allPracticedChars.length - visiblePracticedChars.length)
  );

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

{#snippet specimenStage()}
  <div class="specimen-stage" aria-label={m.learn_specimen_stage_label({ step: stageStep })}>
    <div class="specimen-group">
      <div class="specimen-new-row">
        {#each newChars as char (char)}
          <div class="specimen-tile-new" aria-hidden="true">
            <span class="glyph">{char}</span>
          </div>
        {/each}
      </div>
      <span class="specimen-caption">{m.learn_specimen_new()}</span>
    </div>

    {#if visiblePracticedChars.length > 0}
      <div class="specimen-group">
        <div class="specimen-context-row">
          {#each visiblePracticedChars as char (char)}
            <div class="specimen-tile-known" aria-hidden="true">
              <span class="glyph">{char}</span>
            </div>
          {/each}
          {#if hiddenPracticedCount > 0}
            <span class="specimen-overflow" aria-hidden="true">+{hiddenPracticedCount}</span>
          {/if}
        </div>
        <span class="specimen-caption">{m.learn_specimen_practiced()}</span>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet startLesson(lessonStep: number, characters: string, showInstruction = false)}
  {@const titleParts = lessonTitleParts(lessonStep)}
  {@const titleChars = characters.split('')}
  {#if embedded}
    {@render specimenStage()}
  {/if}
  <div class="learn-lesson-heading">
    <h2 class="hero-title">
      {titleParts.before}{#each titleChars as ch, i (ch)}{i > 0 ? ', ' : ''}<span class="hero-char"
          >{ch}</span
        >{/each}{titleParts.after}
    </h2>
    {#if statParts}
      <p class="learn-stat-line">
        {statParts.before}<span class="learn-stat-num">{statParts.ratio}</span>{statParts.after}
      </p>
    {:else if hint || showInstruction}
      <p class="hero-desc">{hint || m.learn_new_description()}</p>
    {/if}
  </div>
  <div class="hero-actions">
    <button type="button" class={actionClass} onclick={() => onStart(lessonStep)}>
      <Play size={18} aria-hidden="true" />
      <span>{m.learn_start_action({ step: lessonStep })}</span>
    </button>
  </div>
{/snippet}

<div
  class={['learn-hero-card', embedded && 'is-embedded']}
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
    {#if embedded}
      {@render specimenStage()}
    {/if}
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
    {#if embedded}
      {@render specimenStage()}
    {/if}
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
    padding: var(--space-5);
    background-color: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
    width: 100%;
    max-width: var(--max-width-narrow);
    position: relative;
  }

  .learn-hero-card.is-embedded {
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    max-width: none;
    gap: var(--space-6);
  }

  /* Pure sound-first character specimen stage: no neon border, no Morse dots */
  .specimen-stage {
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: var(--space-5);
  }

  .specimen-group {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.45rem;
  }

  .specimen-new-row,
  .specimen-context-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .specimen-tile-new {
    width: 5.5rem;
    height: 5.5rem;
    background: var(--bg-surface);
    border: 1px solid var(--border-control);
    border-radius: var(--radius-md);
    display: grid;
    place-items: center;
    user-select: none;
  }

  .specimen-tile-new .glyph {
    font-family: var(--font-mono);
    font-size: 2.75rem;
    font-weight: 700;
    line-height: 1;
    color: var(--text-primary);
  }

  .specimen-tile-known {
    width: 3.65rem;
    height: 3.65rem;
    background: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-sm);
    display: grid;
    place-items: center;
    user-select: none;
  }

  .specimen-tile-known .glyph {
    font-family: var(--font-mono);
    font-size: 1.5rem;
    font-weight: 700;
    line-height: 1;
    color: var(--text-secondary);
  }

  .specimen-overflow {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-muted);
    padding-inline: 0.25rem;
  }

  .specimen-caption {
    font-size: var(--text-xs);
    font-weight: 400;
    color: var(--text-muted);
    line-height: 1.2;
  }

  .learn-lesson-heading {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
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
    font-size: 1.75rem;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--text-primary);
    line-height: var(--leading-tight);
  }

  .hero-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 700;
    letter-spacing: normal;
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

  .hero-btn {
    min-height: var(--answer-target-min);
    padding: var(--space-3) var(--space-6);
    font-size: var(--text-base);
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
    .learn-hero-card.is-embedded {
      gap: var(--space-5);
    }
    .specimen-tile-new {
      width: 4.5rem;
      height: 4.5rem;
    }
    .specimen-tile-new .glyph {
      font-size: 2.25rem;
    }
    .specimen-tile-known {
      width: 3.15rem;
      height: 3.15rem;
    }
    .specimen-tile-known .glyph {
      font-size: 1.35rem;
    }
    .hero-title {
      font-size: 1.5rem;
    }
    .hero-actions > .btn-ghost {
      width: 100%;
    }
  }
</style>
