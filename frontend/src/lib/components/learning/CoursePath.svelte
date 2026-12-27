<script lang="ts">
  import type { Snippet } from 'svelte';
  import { LESSONS } from '../../training/sequence';
  import type { CharacterMastery } from '../../training/v2/types';
  import CourseTrailMap from './CourseTrailMap.svelte';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    currentStep: number;
    /** Highest lesson whose unlock history is recorded; never decreased by review. */
    unlockedStep?: number;
    selectedStep?: number | null;
    current: Snippet;
    requirements?: Snippet;
    ready?: boolean;
    masteryMap?: ReadonlyMap<string, CharacterMastery>;
    remainingMasteries?: readonly CharacterMastery[];
    suggestedStep?: number;
    courseComplete?: boolean;
    onSelectStep: (step: number) => void;
    onPreviewLocked?: (step: number) => void;
  }

  let {
    currentStep = 1,
    unlockedStep = currentStep,
    selectedStep = null,
    current,
    requirements,
    ready = true,
    masteryMap = new Map(),
    remainingMasteries = [],
    suggestedStep,
    courseComplete = false,
    onSelectStep = () => {},
    onPreviewLocked
  }: Props = $props();

  let coursePercent = $derived(
    Math.max(0, Math.min(100, Math.round((unlockedStep / LESSONS.length) * 100)))
  );
</script>

<section class={['course-path', ready && 'is-ready']} aria-label={m.learn_next_recommendation()}>
  <aside class="lesson-cockpit">
    <div class="current-content">{@render current()}</div>
    {#if requirements}
      <div class="requirements-wrap">{@render requirements()}</div>
    {/if}
    {#if ready}
      <div class="course-progress">
        <h3 class="course-progress-heading">{m.learn_course_progress()}</h3>
        <p class="course-progress-count">
          {m.learn_path_unlocked({ count: unlockedStep, total: LESSONS.length })}
        </p>
        <div class="course-progress-track" aria-hidden="true">
          <div class="course-progress-fill" style:width={`${coursePercent}%`}></div>
        </div>
      </div>
    {/if}
  </aside>

  {#if ready}
    <div class="course-trail-column">
      <CourseTrailMap
        {currentStep}
        {unlockedStep}
        {selectedStep}
        {masteryMap}
        {remainingMasteries}
        {suggestedStep}
        {courseComplete}
        {onSelectStep}
        {onPreviewLocked}
      />
    </div>
  {/if}
</section>

<style>
  .course-path {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    min-width: 0;
    width: 100%;
  }

  .lesson-cockpit {
    display: flex;
    flex-direction: column;
    gap: 0;
    padding: 0;
    background: transparent;
    border: 0;
    min-width: 0;
  }

  .current-content {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    min-width: 0;
  }

  .requirements-wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  .requirements-wrap:has(> :global(*)) {
    margin-top: var(--space-5);
    padding-top: var(--space-5);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }

  .course-progress {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    margin-top: var(--space-5);
    padding-top: var(--space-5);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }

  .course-progress-heading {
    margin: 0;
    font-family: var(--font-ui);
    font-size: var(--text-sm);
    font-weight: 600;
    line-height: var(--leading-snug);
    color: var(--text-primary);
  }

  .course-progress-count {
    margin: 0;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    line-height: var(--leading-snug);
    color: var(--text-secondary);
  }

  .course-progress-track {
    width: 100%;
    height: 4px;
    border-radius: var(--radius-xs);
    background-color: var(--bg-surface);
    box-shadow: inset 0 0 0 1px var(--border-card);
    overflow: hidden;
  }

  .course-progress-fill {
    height: 100%;
    background-color: var(--accent);
    border-radius: var(--radius-xs);
    transition: width var(--transition-base) var(--ease-smooth);
  }

  .course-trail-column {
    min-width: 0;
    padding-top: var(--space-5);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }

  @media (min-width: 960px) {
    .course-path.is-ready {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(19rem, 23rem);
      gap: var(--space-6);
      align-items: start;
    }

    .course-path.is-ready .course-trail-column {
      grid-column: 1;
      grid-row: 1;
      padding-top: 0;
      border-top: 0;
    }

    .course-path.is-ready .lesson-cockpit {
      grid-column: 2;
      grid-row: 1;
      position: sticky;
      top: calc(var(--navbar-min-height, 4rem) + var(--space-6));
      padding-inline-start: var(--space-8);
      border-inline-start: 1px solid var(--border-card);
    }
  }

  @media (min-width: 1120px) {
    .course-path.is-ready {
      gap: var(--space-8);
    }
  }
</style>
