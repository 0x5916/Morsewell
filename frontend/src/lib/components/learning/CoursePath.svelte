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
    <section class="min-w-0" aria-labelledby="course-heading">
      <h2 class="mb-6 type-xl" id="course-heading">{m.lessons_course_heading()}</h2>
      {#if unlockedStep > 1}<p>{m.learn_unlocked_revisit()}</p>{/if}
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
    padding: var(--space-6);
    background: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
    min-width: 0;
  }
  summary {
    --disclosure-chevron: var(--accent);
    min-height: var(--answer-target-min);
    padding-block: var(--space-3);
    margin-top: var(--space-4);
    color: var(--accent);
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
      gap: 3rem;
    }
  }
</style>
