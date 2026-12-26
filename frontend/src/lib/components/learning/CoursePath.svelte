<script lang="ts">
  import type { Snippet } from 'svelte';
  import { LESSONS } from '../../training/sequence';
  import CoursePathItem from './CoursePathItem.svelte';
  import type { CharacterMastery } from '../../training/v2/types';
  import { deriveCoursePathItemStatus } from '../../training/v2/course-guidance';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    currentStep: number;
    /** Highest lesson whose unlock history is recorded; never decreased by review. */
    unlockedStep?: number;
    current: Snippet;
    requirements?: Snippet;
    ready?: boolean;
    masteryMap?: Map<string, CharacterMastery>;
    suggestedStep?: number;
    onSelectStep: (step: number) => void;
  }

  let {
    currentStep = 1,
    unlockedStep = currentStep,
    current,
    requirements,
    ready = true,
    masteryMap = new Map(),
    suggestedStep,
    onSelectStep = () => {}
  }: Props = $props();

  let expanded = $state(false);
  let nearbyStart = $derived(Math.max(1, Math.min(currentStep - 1, LESSONS.length - 2)));

  function statusFor(stepNum: number, chars: string) {
    return deriveCoursePathItemStatus(stepNum, chars, {
      currentStep,
      unlockedStep,
      masteryMap,
      suggestedStep
    });
  }
</script>

{#snippet lessons(start: number, end: number)}
  <ol class="course-list grid gap-1 list-none m-0 p-0" {start} role="list">
    {#each LESSONS.slice(start - 1, end) as chars, idx (start + idx)}
      {@const stepNum = start + idx}
      <li>
        <CoursePathItem
          step={stepNum}
          characters={chars}
          status={statusFor(stepNum, chars)}
          isCurrent={stepNum === currentStep}
          onSelect={() => onSelectStep(stepNum)}
        />
      </li>
    {/each}
  </ol>
{/snippet}

<section class="course-path grid gap-10 items-start" aria-label={m.learn_next_recommendation()}>
  <div class="path-panel">
    <div class="current-content">{@render current()}</div>
    {#if requirements}
      <div class="requirements-wrap">{@render requirements()}</div>
    {/if}
  </div>
  {#if ready}
    <section class="course-rail min-w-0" aria-labelledby="course-heading">
      <div class="course-rail-head">
        <div class="course-rail-top">
          <h2 class="course-heading type-lg" id="course-heading">{m.lessons_course_heading()}</h2>
          <span class="course-count">
            {m.learn_path_unlocked({ count: unlockedStep, total: LESSONS.length })}
          </span>
        </div>
        {#if unlockedStep > 1}
          <p class="course-revisit type-xs text-muted">{m.learn_unlocked_revisit()}</p>
        {/if}
      </div>
      {@render lessons(nearbyStart, nearbyStart + 2)}
      <details class="course-browse" bind:open={expanded}>
        <summary class="training-disclosure"
          >{m.lessons_browse_all({ count: LESSONS.length })}</summary
        >
        <ol class="course-all-grid list-none m-0 p-0" role="list">
          {#each LESSONS as chars, idx (idx)}
            {@const stepNum = idx + 1}
            {@const status = statusFor(stepNum, chars)}
            {@const isCurrent = stepNum === currentStep}
            {@const isInteractive = status !== 'locked'}
            <li>
              {#if isInteractive}
                <button
                  type="button"
                  class={[
                    'course-all-item',
                    status === 'stable' && 'is-done',
                    isCurrent && 'is-now'
                  ]}
                  aria-current={isCurrent ? 'step' : undefined}
                  aria-label={m.learn_path_lesson_label({
                    step: stepNum,
                    characters:
                      stepNum === 1
                        ? chars.split('').join(', ')
                        : m.learn_lesson_adds({ characters: chars }),
                    status: isCurrent ? m.learn_status_current() : m.learn_status_available()
                  })}
                  onclick={() => onSelectStep(stepNum)}
                >
                  <span class="course-all-step">{stepNum}</span>
                  <span class="course-all-chars">{chars}</span>
                </button>
              {:else}
                <span class="course-all-item is-locked">
                  <span class="course-all-step">{stepNum}</span>
                  <span class="course-all-chars">{chars}</span>
                </span>
              {/if}
            </li>
          {/each}
        </ol>
      </details>
    </section>
  {/if}
</section>

<style>
  .path-panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: 0;
    background: transparent;
    border: 0;
    min-width: 0;
  }
  .current-content {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    min-width: 0;
  }
  .requirements-wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }
  .current-content + .requirements-wrap:has(> :global(*)) {
    margin-top: 1.75rem;
    padding-top: var(--space-4);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }
  .course-rail {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding-top: var(--space-6);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }
  .course-rail-head {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .course-rail-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
  }
  .course-heading {
    margin: 0;
  }
  .course-count {
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .course-revisit {
    margin: 0;
  }
  .course-browse {
    margin-top: var(--space-1);
  }
  summary {
    --disclosure-chevron: var(--text-secondary);
    width: fit-content;
    max-width: 100%;
    min-height: var(--nav-control-height);
    padding: var(--space-2) var(--space-2);
    margin-inline: calc(-1 * var(--space-2));
    color: var(--text-secondary);
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-sm);
    font-weight: 500;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition:
      color var(--transition-fast),
      background-color var(--transition-fast);
  }
  summary:hover {
    color: var(--text-primary);
    background: var(--bg-inset);
  }
  summary:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  details[open] > summary {
    margin-bottom: var(--space-2);
    color: var(--text-primary);
  }
  .course-all-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(3.75rem, 1fr));
    gap: 0.25rem 0.5rem;
    padding: var(--space-1) 0.25rem 0;
  }
  .course-all-item {
    display: inline-flex;
    align-items: baseline;
    gap: 0.4rem;
    width: 100%;
    min-height: 2rem;
    padding: 0.2rem 0.3rem;
    border: 0;
    border-radius: var(--radius-xs);
    background: transparent;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    text-align: left;
  }
  .course-all-chars {
    font-family: var(--font-mono);
    font-size: 0.94em;
  }
  button.course-all-item {
    cursor: pointer;
    transition:
      background-color var(--transition-fast),
      color var(--transition-fast);
  }
  button.course-all-item:hover {
    background: var(--bg-inset);
    color: var(--text-primary);
  }
  .course-all-item.is-done {
    color: var(--status-good);
    font-weight: 600;
  }
  .course-all-item.is-now {
    color: var(--text-primary);
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
  .course-all-item.is-now .course-all-chars {
    font-weight: 700;
  }
  .course-all-item.is-locked {
    color: var(--text-muted);
  }
  .course-all-step {
    opacity: 0.72;
  }
  .course-all-item.is-now .course-all-step,
  .course-all-item.is-done .course-all-step {
    opacity: 0.85;
  }
  @media (pointer: coarse) {
    button.course-all-item {
      min-height: 2.75rem;
      align-items: center;
    }
  }
  @media (min-width: 960px) {
    .course-path {
      grid-template-columns: minmax(0, 640fr) minmax(0, 400fr);
      gap: 3.5rem;
    }
    .course-rail {
      padding-top: 0;
      padding-inline-start: var(--space-8);
      border-top: 0;
      border-inline-start: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    }
  }
</style>
