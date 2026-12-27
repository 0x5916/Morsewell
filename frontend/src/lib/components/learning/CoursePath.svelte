<script lang="ts">
  import type { Snippet } from 'svelte';
  import { ArrowUp, ArrowDown } from '@lucide/svelte';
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

  let trailMapRef = $state<CourseTrailMap | null>(null);
  let activeOffscreen = $state(false);
  let activeAbove = $state(false);

  let coursePercent = $derived(
    Math.max(0, Math.min(100, Math.round((unlockedStep / LESSONS.length) * 100)))
  );

  function handleJumpCurrent() {
    onSelectStep(currentStep);
    trailMapRef?.scrollToActive(true);
  }
</script>

<section class={['course-path', ready && 'is-ready']} aria-label={m.learn_next_recommendation()}>
  <aside class="lesson-cockpit">
    <div class="current-content">{@render current()}</div>
    {#if requirements}
      <div class="requirements-wrap">{@render requirements()}</div>
    {/if}
    {#if ready}
      <div class="course-progress">
        <div class="course-progress-head">
          <h3 class="course-progress-heading">{m.learn_course_progress()}</h3>
          {#if activeOffscreen}
            <button type="button" class="action-quiet course-jump-btn" onclick={handleJumpCurrent}>
              {#if activeAbove}
                <ArrowUp size={13} aria-hidden="true" />
              {:else}
                <ArrowDown size={13} aria-hidden="true" />
              {/if}
              <span>{m.learn_status_current()}</span>
            </button>
          {/if}
        </div>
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
        bind:this={trailMapRef}
        {currentStep}
        {unlockedStep}
        {selectedStep}
        {masteryMap}
        {remainingMasteries}
        {suggestedStep}
        {courseComplete}
        {onSelectStep}
        {onPreviewLocked}
        onActiveVisibilityChange={({ offscreen, above }) => {
          activeOffscreen = offscreen;
          activeAbove = above;
        }}
      />
    </div>
  {/if}
</section>

<style>
  .course-path {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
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
    gap: var(--space-4);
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

  .course-progress-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    flex-wrap: wrap;
  }

  .course-progress-heading {
    margin: 0;
    font-family: var(--font-ui);
    font-size: var(--text-sm);
    font-weight: 600;
    line-height: var(--leading-snug);
    color: var(--text-primary);
  }

  .course-jump-btn {
    min-height: 2.75rem;
    margin-block: -0.55rem;
    padding-inline: 0.5rem;
    margin-inline-end: -0.5rem;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    font-weight: 500;
  }

  .course-jump-btn:hover,
  .course-jump-btn:focus-visible {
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
    padding-top: var(--space-4);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }

  @media (min-width: 960px) {
    /* Right column inner width matches button.training-start (16.25rem / 260px) so the
       primary CTA spans 100% of the Cockpit flush with the Unlock and Course progress bars. */
    .course-path.is-ready {
      display: grid;
      grid-template-columns: minmax(0, 1fr) calc(16.25rem + var(--space-8));
      gap: 0;
      align-items: start;
    }

    .course-path.is-ready .course-trail-column {
      grid-column: 1;
      grid-row: 1;
      padding-top: 0;
      padding-inline-end: var(--space-6);
      border-top: 0;
      border-inline-end: 1px solid var(--border-card);
    }

    .course-path.is-ready .lesson-cockpit {
      grid-column: 2;
      grid-row: 1;
      position: sticky;
      top: calc(var(--navbar-min-height, 4rem) + var(--space-6));
      padding-inline-start: var(--space-8);
    }

    .course-path.is-ready .lesson-cockpit :global(.cockpit-preview-actions > .btn-ghost) {
      width: 100%;
    }
  }

  @media (min-width: 1120px) {
    .course-path.is-ready .course-trail-column {
      padding-inline-end: var(--space-8);
    }
  }
</style>
