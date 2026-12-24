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
</script>

{#snippet lessons(start: number, end: number)}
  <ol class="grid gap-2 list-none m-0 p-0" {start} role="list">
    {#each LESSONS.slice(start - 1, end) as chars, idx (start + idx)}
      {@const stepNum = start + idx}
      <li>
        <CoursePathItem
          step={stepNum}
          characters={chars}
          status={deriveCoursePathItemStatus(stepNum, chars, {
            currentStep,
            unlockedStep,
            masteryMap,
            suggestedStep
          })}
          isCurrent={stepNum === currentStep}
          onSelect={() => onSelectStep(stepNum)}
        />
      </li>
    {/each}
  </ol>
{/snippet}

<section class="course-path grid gap-10 items-start" aria-label={m.learn_next_recommendation()}>
  <div class="path-panel">
    <div class="current-content grid gap-6">{@render current()}</div>
    {#if requirements}{@render requirements()}{/if}
  </div>
  {#if ready}
    <section class="course-rail min-w-0" aria-labelledby="course-heading">
      <h2 class="course-heading type-lg" id="course-heading">{m.lessons_course_heading()}</h2>
      {#if unlockedStep > 1}<p class="course-revisit type-xs text-muted">
          {m.learn_unlocked_revisit()}
        </p>{/if}
      {#if !expanded}{@render lessons(nearbyStart, nearbyStart + 2)}{/if}
      <details class="course-browse" bind:open={expanded}>
        <summary class="training-disclosure"
          >{m.lessons_browse_all({ count: LESSONS.length })}</summary
        >
        {@render lessons(1, LESSONS.length)}
      </details>
    </section>
  {/if}
</section>

<style>
  .path-panel {
    padding: 0;
    background: transparent;
    border: 0;
    min-width: 0;
  }
  .course-rail {
    padding-top: var(--space-6);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }
  .course-heading {
    margin: 0 0 var(--space-2);
  }
  .course-revisit {
    margin: 0 0 var(--space-4);
  }
  summary {
    --disclosure-chevron: var(--accent);
    min-height: var(--answer-target-min);
    padding-block: var(--space-3);
    margin-top: var(--space-3);
    color: var(--accent);
    font-size: var(--text-sm);
    font-weight: 600;
    cursor: pointer;
  }
  summary:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  details[open] > summary {
    margin-bottom: var(--space-4);
  }
  @media (min-width: 960px) {
    .course-path {
      grid-template-columns: minmax(0, 650fr) minmax(0, 422fr);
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
