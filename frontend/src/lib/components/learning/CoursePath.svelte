<script lang="ts">
  import type { Snippet } from 'svelte';
  import { ArrowUp, ArrowDown, Compass } from '@lucide/svelte';
  import { LESSONS } from '../../training/sequence';
  import type { CharacterMastery } from '../../training/v2/types';
  import { DEFAULT_ROUTE_SEED } from './course-trail';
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
    routeSeed?: number;
    onSelectStep: (step: number) => void;
    onPreviewLocked?: (step: number) => void;
    onNewRoute?: () => void;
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
    routeSeed = DEFAULT_ROUTE_SEED,
    onSelectStep = () => {},
    onPreviewLocked,
    onNewRoute
  }: Props = $props();

  let trailMapRef = $state<CourseTrailMap | null>(null);
  let activeOffscreen = $state(false);
  let activeAbove = $state(false);
  let routeChangedCount = $state(0);

  let coursePercent = $derived(
    Math.max(0, Math.min(100, Math.round((unlockedStep / LESSONS.length) * 100)))
  );

  function handleJumpCurrent() {
    onSelectStep(currentStep);
    trailMapRef?.scrollToActive(true);
  }

  function handleNewRouteClick() {
    routeChangedCount += 1;
    onNewRoute?.();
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
        <div class="course-progress-meta">
          <p class="course-progress-count">
            {m.learn_path_unlocked({ count: unlockedStep, total: LESSONS.length })}
          </p>
          {#if onNewRoute}
            <button
              type="button"
              class="action-quiet course-reroll-btn"
              aria-label={m.learn_new_route_aria()}
              onclick={handleNewRouteClick}
            >
              <Compass size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{m.learn_new_route()}</span>
            </button>
          {/if}
        </div>
        <div class="course-progress-track" aria-hidden="true">
          <div class="course-progress-fill" style:width={`${coursePercent}%`}></div>
        </div>
        {#if onNewRoute}
          <p class="sr-only" role="status" aria-live="polite">
            {#if routeChangedCount > 0}
              {m.learn_new_route_announced()}
            {/if}
          </p>
        {/if}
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
        {routeSeed}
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

  .course-progress-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    column-gap: var(--space-2);
    row-gap: 0.15rem;
    flex-wrap: wrap;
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

  .course-reroll-btn {
    min-height: 2.75rem;
    margin-block: -0.65rem;
    margin-inline-start: auto;
    padding-inline: 0.45rem;
    margin-inline-end: -0.45rem;
    border: 0;
    background: transparent;
    font-family: var(--font-ui);
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-muted);
    white-space: nowrap;
  }

  .course-reroll-btn:hover:not(:disabled),
  .course-reroll-btn:focus-visible {
    color: var(--text-primary);
    background-color: transparent;
  }

  .course-reroll-btn:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: -4px;
    border-radius: var(--radius-xs);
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
      align-items: stretch;
    }

    .course-path.is-ready .course-trail-column {
      grid-column: 1;
      grid-row: 1;
      margin-inline-start: calc(-1 * max(24px, (100vw - 70rem) / 2));
      padding-top: 0;
      padding-inline: 0;
      border-top: 0;
      border-inline-end: 1px solid var(--border-card);
    }

    .course-path.is-ready .lesson-cockpit {
      grid-column: 2;
      grid-row: 1;
      align-self: start;
      position: sticky;
      top: var(--navbar-min-height, 4rem);
      padding-top: var(--space-8);
      padding-bottom: var(--space-8);
      padding-inline-start: var(--space-8);
    }

    .course-path.is-ready .lesson-cockpit :global(.cockpit-preview-actions > .btn-ghost) {
      width: 100%;
    }
  }
</style>
