<script lang="ts">
  import type { Snippet } from 'svelte';
  import { LESSONS } from '../../training/sequence';
  import CoursePathItem from './CoursePathItem.svelte';
  import type { CharacterMastery } from '../../training/v2/types';
  import {
    deriveCoursePathItemStatus,
    type CoursePathItemStatus
  } from '../../training/v2/course-guidance';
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

  const CHAR_TOKEN = '\u0000';

  let nearbyStart = $derived(Math.max(1, Math.min(currentStep - 1, LESSONS.length - 2)));
  let liveStep = $state<number | null>(null);
  let pinnedStep = $derived.by<number | null>(() => {
    void currentStep;
    void unlockedStep;
    return null;
  });

  let activeInspectStep = $derived(liveStep ?? pinnedStep);

  function statusFor(stepNum: number, chars: string): CoursePathItemStatus {
    return deriveCoursePathItemStatus(stepNum, chars, {
      currentStep,
      unlockedStep,
      masteryMap,
      suggestedStep
    });
  }

  function statusTextFor(
    status: CoursePathItemStatus,
    isCurrent: boolean,
    isNextUnlock: boolean
  ): string {
    if (status === 'locked') {
      return isNextUnlock ? m.learn_roadmap_next_unlock() : m.learn_roadmap_locked();
    }
    if (isCurrent) return m.learn_status_current();
    if (status === 'stable') return m.learn_status_stable();
    if (status === 'review') return m.learn_status_review();
    if (status === 'legacy-unverified') return m.learn_status_unmeasured();
    return m.learn_status_available();
  }

  function tileAriaLabel(stepNum: number, chars: string, status: CoursePathItemStatus): string {
    const isCurrent = stepNum === currentStep;
    const characters =
      stepNum === 1 ? chars.split('').join(', ') : m.learn_lesson_adds({ characters: chars });
    const statusText =
      status === 'locked' ? m.learn_roadmap_locked() : statusTextFor(status, isCurrent, false);
    return m.learn_path_lesson_label({
      step: stepNum,
      characters,
      status: statusText
    });
  }

  function splitTemplate(template: string): { before: string; after: string } {
    const index = template.indexOf(CHAR_TOKEN);
    if (index === -1) return { before: template, after: '' };
    return {
      before: template.slice(0, index),
      after: template.slice(index + CHAR_TOKEN.length)
    };
  }

  let inspector = $derived.by(() => {
    if (activeInspectStep === null && unlockedStep < LESSONS.length) {
      const nextStep = unlockedStep + 1;
      const chars = LESSONS[nextStep - 1] ?? '';
      const parts = splitTemplate(
        m.learn_roadmap_next_unlock_summary({ step: nextStep, characters: CHAR_TOKEN })
      );
      return {
        before: parts.before,
        chars: chars.split(''),
        after: parts.after
      };
    }

    const step = activeInspectStep ?? currentStep;
    const chars = LESSONS[step - 1] ?? '';
    const status = statusFor(step, chars);
    const isCurrent = step === currentStep;
    const isNextUnlock = status === 'locked' && step === unlockedStep + 1;
    const charSlot = step === 1 ? CHAR_TOKEN : m.learn_lesson_adds({ characters: CHAR_TOKEN });
    const parts = splitTemplate(
      m.learn_roadmap_tile_summary({
        step,
        characters: charSlot,
        status: statusTextFor(status, isCurrent, isNextUnlock)
      })
    );
    return {
      before: parts.before,
      chars: chars.split(''),
      after: parts.after
    };
  });

  function handleTileClick(stepNum: number, isInteractive: boolean) {
    pinnedStep = stepNum;
    liveStep = stepNum;
    if (isInteractive) {
      onSelectStep(stepNum);
    }
  }

  function handleTileBlur(event: FocusEvent) {
    const target = event.currentTarget as HTMLElement | null;
    const next = event.relatedTarget as Node | null;
    if (!target?.closest('.roadmap-grid')?.contains(next)) {
      liveStep = null;
    }
  }
</script>

{#snippet lessons(start: number, end: number)}
  {@const slice = LESSONS.slice(start - 1, end)}
  <ol class="course-list list-none m-0 p-0" {start} role="list">
    {#each slice as chars, idx (start + idx)}
      {@const stepNum = start + idx}
      <li>
        <CoursePathItem
          step={stepNum}
          characters={chars}
          status={statusFor(stepNum, chars)}
          isCurrent={stepNum === currentStep}
          isFirst={idx === 0}
          isLast={idx === slice.length - 1}
          topRailActive={stepNum > 1 && stepNum <= unlockedStep}
          bottomRailActive={stepNum < unlockedStep}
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

      <div class="course-roadmap">
        <h3 class="roadmap-heading" id="course-roadmap-heading">
          {m.lessons_roadmap_heading({ count: LESSONS.length })}
        </h3>
        <ol
          class="roadmap-grid list-none m-0 p-0"
          role="list"
          aria-labelledby="course-roadmap-heading"
          onmouseleave={() => (liveStep = null)}
        >
          {#each LESSONS as chars, idx (idx)}
            {@const stepNum = idx + 1}
            {@const status = statusFor(stepNum, chars)}
            {@const isCurrent = stepNum === currentStep}
            {@const isInteractive = status !== 'locked'}
            {@const isNextUnlock = !isInteractive && stepNum === unlockedStep + 1}
            {@const isInspected = !isInteractive && activeInspectStep === stepNum}
            <li>
              <button
                type="button"
                class={[
                  'roadmap-tile',
                  isCurrent
                    ? 'is-current'
                    : isInteractive
                      ? 'is-unlocked'
                      : isNextUnlock
                        ? 'is-next'
                        : 'is-locked',
                  !isCurrent && status === 'stable' && 'is-stable',
                  !isCurrent && status === 'review' && 'is-review',
                  isInspected && 'is-inspected'
                ]}
                data-step={stepNum}
                data-state={isCurrent
                  ? 'current'
                  : isInteractive
                    ? 'unlocked'
                    : isNextUnlock
                      ? 'next'
                      : 'locked'}
                aria-current={isCurrent ? 'step' : undefined}
                aria-label={tileAriaLabel(stepNum, chars, status)}
                onmouseenter={() => (liveStep = stepNum)}
                onfocus={() => (liveStep = stepNum)}
                onblur={handleTileBlur}
                onclick={() => handleTileClick(stepNum, isInteractive)}
              >
                <span class={['roadmap-glyph', chars.length > 1 && 'is-pair']} aria-hidden="true"
                  >{chars.length > 1 ? chars.split('').join(' ') : chars}</span
                >
                {#if !isCurrent && (status === 'stable' || status === 'review')}
                  <span
                    class={['roadmap-dot', status === 'stable' ? 'is-stable' : 'is-review']}
                    aria-hidden="true"
                  ></span>
                {/if}
              </button>
            </li>
          {/each}
        </ol>
        <p class="roadmap-inspector" aria-live="polite">
          {inspector.before}{#each inspector.chars as ch, i (ch)}{i > 0 ? ', ' : ''}<span
              class="roadmap-inspector-char">{ch}</span
            >{/each}{inspector.after}
        </p>
      </div>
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
  .course-list {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .course-roadmap {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding-top: var(--space-4);
    border-top: 1px solid color-mix(in oklab, var(--border) 55%, transparent);
  }
  .roadmap-heading {
    margin: 0;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 600;
    line-height: var(--leading-snug);
    color: var(--text-muted);
  }
  .roadmap-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 2.75rem), 1fr));
    gap: 0.5rem;
  }
  .roadmap-grid > li {
    min-width: 0;
  }
  .roadmap-tile {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-height: 2.75rem;
    padding: 0;
    border-radius: var(--radius-sm);
    font-family: var(--font-ui);
    font-size: var(--text-sm);
    line-height: 1;
    transition:
      background-color var(--transition-fast),
      border-color var(--transition-fast),
      color var(--transition-fast);
  }
  .roadmap-tile:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
    z-index: 1;
  }
  .roadmap-glyph {
    font-family: var(--font-mono);
    font-size: 0.94em;
    line-height: 1;
    white-space: nowrap;
  }
  .roadmap-glyph.is-pair {
    font-size: 0.8em;
    letter-spacing: -0.02em;
  }
  .roadmap-dot {
    position: absolute;
    top: 5px;
    inset-inline-end: 5px;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    pointer-events: none;
  }
  .roadmap-dot.is-stable {
    background-color: var(--learning-stable);
  }
  .roadmap-dot.is-review {
    background-color: var(--learning-review);
  }

  /* Unlocked / completed tile */
  .roadmap-tile.is-unlocked {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-card);
    color: var(--text-primary);
    cursor: pointer;
  }
  .roadmap-tile.is-unlocked .roadmap-glyph {
    font-weight: 600;
  }
  .roadmap-tile.is-unlocked:hover {
    background-color: var(--bg-inset);
    border-color: var(--border-control);
  }

  /* Current / active tile */
  .roadmap-tile.is-current {
    background-color: color-mix(in oklab, var(--accent) 11%, var(--bg-surface));
    border: 1.5px solid var(--accent);
    color: var(--accent);
    cursor: pointer;
  }
  .roadmap-tile.is-current .roadmap-glyph {
    font-weight: 700;
  }
  .roadmap-tile.is-current:hover {
    background-color: color-mix(in oklab, var(--accent) 16%, var(--bg-surface));
  }

  /* Next unlock target */
  .roadmap-tile.is-next {
    background-color: color-mix(in oklab, var(--bg-surface) 60%, var(--bg-base));
    border: 1px dashed var(--border-control);
    color: var(--text-label);
    cursor: default;
  }
  .roadmap-tile.is-next .roadmap-glyph {
    font-weight: 600;
  }
  .roadmap-tile.is-next:hover,
  .roadmap-tile.is-next.is-inspected {
    background-color: var(--bg-inset);
    color: var(--text-primary);
  }

  /* Deeper locked tiles */
  .roadmap-tile.is-locked {
    background-color: var(--bg-base);
    border: 1px solid color-mix(in oklab, var(--border-card) 70%, transparent);
    color: var(--text-muted);
    cursor: default;
  }
  .roadmap-tile.is-locked .roadmap-glyph {
    font-weight: 500;
  }
  .roadmap-tile.is-locked:hover,
  .roadmap-tile.is-locked.is-inspected {
    background-color: var(--bg-inset);
    border-color: var(--border-control);
    color: var(--text-primary);
  }

  .roadmap-inspector {
    margin: 0;
    min-height: 1.35rem;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    line-height: var(--leading-snug);
    color: var(--text-muted);
    overflow-wrap: anywhere;
  }
  .roadmap-inspector-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 600;
    color: var(--text-primary);
  }

  @media (min-width: 960px) {
    .course-path {
      grid-template-columns: minmax(0, 620fr) minmax(0, 420fr);
      gap: 2rem;
    }
    .course-rail {
      padding-top: 0;
      padding-inline-start: var(--space-6);
      border-top: 0;
      border-inline-start: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    }
    .roadmap-grid {
      grid-template-columns: repeat(8, minmax(0, 1fr));
      gap: 0.375rem;
    }
    .roadmap-tile {
      min-height: 2.5rem;
    }
  }
  @media (min-width: 1120px) {
    .course-path {
      gap: 3rem;
    }
    .course-rail {
      padding-inline-start: var(--space-8);
    }
    .roadmap-tile {
      min-height: 2.625rem;
    }
  }
</style>
