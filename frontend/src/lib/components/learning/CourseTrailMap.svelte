<script lang="ts">
  import { untrack } from 'svelte';
  import { Check, RotateCcw, LockKeyhole } from '@lucide/svelte';
  import type { CharacterMastery } from '../../training/v2/types';
  import {
    deriveCoursePathItemStatus,
    type CoursePathItemStatus
  } from '../../training/v2/course-guidance';
  import {
    buildTrailLayout,
    deriveLessonUnlockProgress,
    isSmallPunctuation,
    isTallPunctuation
  } from './course-trail';
  import { generateTopoContours } from './topo-contours';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    currentStep: number;
    unlockedStep: number;
    selectedStep: number | null;
    masteryMap?: ReadonlyMap<string, CharacterMastery>;
    remainingMasteries?: readonly CharacterMastery[];
    suggestedStep?: number;
    courseComplete?: boolean;
    onSelectStep: (step: number) => void;
    onPreviewLocked?: (step: number) => void;
    onActiveVisibilityChange?: (state: { offscreen: boolean; above: boolean }) => void;
  }

  let {
    currentStep = 1,
    unlockedStep = currentStep,
    selectedStep = null,
    masteryMap = new Map(),
    remainingMasteries = [],
    suggestedStep,
    courseComplete = false,
    onSelectStep = () => {},
    onPreviewLocked,
    onActiveVisibilityChange
  }: Props = $props();

  let trailWidth = $state(760);
  let activeNodeEl = $state<HTMLButtonElement | null>(null);
  let scrolledForStep = 0;

  let compact = $derived(trailWidth < 460);
  let layout = $derived(buildTrailLayout(trailWidth, compact));
  let contours = $derived(generateTopoContours(layout.width, layout.totalHeight, 13, layout.nodes));
  let activeProgress = $derived(
    deriveLessonUnlockProgress(currentStep, masteryMap, remainingMasteries, courseComplete)
  );

  function statusFor(stepNum: number, chars: string): CoursePathItemStatus {
    return deriveCoursePathItemStatus(stepNum, chars, {
      currentStep,
      unlockedStep,
      masteryMap,
      suggestedStep
    });
  }

  function ariaStatusText(status: CoursePathItemStatus, isCurrent: boolean): string {
    if (status === 'locked') return m.learn_roadmap_locked();
    if (isCurrent) return m.learn_status_current();
    if (status === 'stable') return m.learn_status_stable();
    if (status === 'review') return m.learn_status_review();
    if (status === 'legacy-unverified') return m.learn_status_unmeasured();
    return m.learn_status_available();
  }

  function nodeAriaLabel(stepNum: number, chars: string, status: CoursePathItemStatus): string {
    const isCurrent = stepNum === currentStep;
    const characters =
      stepNum === 1 ? chars.split('').join(', ') : m.learn_lesson_adds({ characters: chars });
    return m.learn_path_lesson_label({
      step: stepNum,
      characters,
      status: ariaStatusText(status, isCurrent)
    });
  }

  function nodeState(
    stepNum: number,
    status: CoursePathItemStatus
  ): 'current' | 'unlocked' | 'next' | 'locked' {
    if (stepNum === currentStep) return 'current';
    if (status !== 'locked') return 'unlocked';
    if (stepNum === unlockedStep + 1) return 'next';
    return 'locked';
  }

  function segmentKind(fromStep: number): 'completed' | 'frontier' | 'locked' {
    if (fromStep < unlockedStep) return 'completed';
    if (fromStep === unlockedStep) return 'frontier';
    return 'locked';
  }

  function handleNodeClick(stepNum: number) {
    onSelectStep(stepNum);
  }

  function handleNodeFocus(stepNum: number, isLocked: boolean) {
    if (isLocked) {
      onPreviewLocked?.(stepNum);
    }
  }

  export function scrollToActive(smooth = true) {
    if (!activeNodeEl) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    activeNodeEl.scrollIntoView({
      block: 'center',
      behavior: smooth && !reduced ? 'smooth' : 'auto'
    });
  }

  $effect(() => {
    const el = activeNodeEl;
    if (!el || typeof IntersectionObserver === 'undefined') {
      onActiveVisibilityChange?.({ offscreen: false, above: false });
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        onActiveVisibilityChange?.({
          offscreen: !entry.isIntersecting,
          above: entry.boundingClientRect.top < 0
        });
      },
      { threshold: 0.1 }
    );
    observer.observe(el);

    const step = currentStep;
    if (step >= 6 && scrolledForStep !== step && window.matchMedia('(min-width: 960px)').matches) {
      scrolledForStep = step;
      untrack(() => {
        requestAnimationFrame(() => scrollToActive(false));
      });
    }

    return () => {
      observer.disconnect();
    };
  });
</script>

<section class="trail-map" aria-label={m.lessons_course_heading()}>
  <div
    class={['trail-canvas', compact && 'is-compact']}
    style:height={`${layout.totalHeight}px`}
    style:--node-size={`${layout.nodeSize}px`}
    bind:clientWidth={trailWidth}
  >
    <!-- Koch-coupled Marching Squares topographic contour lines (zero elevation numbers) -->
    <div class="topo-backdrop" aria-hidden="true">
      <div class="topo-backdrop-inner">
        <svg
          class="topo-svg"
          width={layout.width}
          height={layout.totalHeight}
          viewBox={`0 0 ${layout.width} ${layout.totalHeight}`}
        >
          {#each contours as contour, idx (idx)}
            <path
              d={contour.d}
              fill="none"
              stroke="currentColor"
              stroke-width={contour.isIndex ? 1.15 : 0.9}
              stroke-linecap="round"
              stroke-linejoin="round"
              class={['topo-line', contour.isIndex && 'is-index']}
            />
          {/each}
        </svg>
      </div>
    </div>

    <!-- Kink-free C1-continuous cubic Bézier trail passing through exact waypoint centers -->
    <svg
      class="trail-spline"
      width={layout.width}
      height={layout.totalHeight}
      viewBox={`0 0 ${layout.width} ${layout.totalHeight}`}
      aria-hidden="true"
    >
      {#each layout.segments as seg (seg.fromStep)}
        {@const kind = segmentKind(seg.fromStep)}
        <path
          d={seg.d}
          fill="none"
          class={['spline-segment', `is-${kind}`]}
          stroke-linecap="round"
        />
      {/each}
    </svg>

    <!-- Compact unboxed trail-etched stage markers (no full-width horizontal rules) -->
    {#each layout.dividers as divider (divider.stage.number)}
      <div
        class={['stage-divider', divider.isFirst && 'is-first']}
        style:left={`${divider.x}px`}
        style:top={`${divider.y}px`}
        aria-hidden="true"
      >
        <span class="stage-tick"></span>
        <span class="stage-label">
          {m.learn_stage_label({
            stage: divider.stage.number,
            count: divider.stage.cumulativeChars
          })}
        </span>
        <span class="stage-tick"></span>
      </div>
    {/each}

    <!-- All 39 circular waypoint buttons + side-aware cartographic inline labels -->
    <ol class="trail-nodes list-none m-0 p-0" role="list">
      {#each layout.nodes as node (node.step)}
        {@const status = statusFor(node.step, node.chars)}
        {@const state = nodeState(node.step, status)}
        {@const isCurrent = state === 'current'}
        {@const isLocked = status === 'locked'}
        {@const isSelected = selectedStep === node.step}
        {@const isPair = node.chars.length > 1}
        {@const isSmallPunct = isSmallPunctuation(node.chars)}
        {@const isTallPunct = isTallPunctuation(node.chars)}
        {@const isRidge = node.tier === 'ridge'}
        {@const formattedChars = isPair ? node.chars.split('').join(' ') : node.chars}
        {@const ringR = node.diameter / 2 - 2}
        {@const ringC = 2 * Math.PI * ringR}
        {@const ringDash = ringC * (1 - activeProgress)}
        <li
          class="trail-node-item"
          style:left={`${node.xPct}%`}
          style:top={`${node.y}px`}
          style:--x-pct={node.xPct}
          style:--node-diameter={`${node.diameter}px`}
        >
          {#if isRidge}
            <span
              class={[
                'ridge-ring',
                (isCurrent || status === 'stable') && 'is-accent',
                isLocked && 'is-locked'
              ]}
              aria-hidden="true"
            ></span>
          {/if}

          {#if isCurrent}
            <button
              bind:this={activeNodeEl}
              type="button"
              class={[
                'trail-node',
                'is-current',
                `tier-${node.tier}`,
                isSelected && 'is-selected',
                activeProgress > 0 && 'has-progress'
              ]}
              data-step={node.step}
              data-state={state}
              data-tier={node.tier}
              data-selected={isSelected ? 'true' : undefined}
              data-progress={Math.round(activeProgress * 100)}
              aria-current="step"
              aria-label={nodeAriaLabel(node.step, node.chars, status)}
              onclick={() => handleNodeClick(node.step)}
            >
              <svg
                class="progress-ring"
                width={node.diameter}
                height={node.diameter}
                viewBox={`0 0 ${node.diameter} ${node.diameter}`}
                aria-hidden="true"
              >
                <circle
                  class="progress-ring-track"
                  cx={node.diameter / 2}
                  cy={node.diameter / 2}
                  r={ringR}
                  fill="none"
                  stroke-width="2"
                />
                {#if activeProgress > 0}
                  <circle
                    class="progress-ring-arc"
                    cx={node.diameter / 2}
                    cy={node.diameter / 2}
                    r={ringR}
                    fill="none"
                    stroke-width="2.5"
                    stroke-linecap="round"
                    stroke-dasharray={ringC}
                    stroke-dashoffset={ringDash}
                    transform={`rotate(-90 ${node.diameter / 2} ${node.diameter / 2})`}
                  />
                {/if}
              </svg>
              <span
                class={[
                  'node-glyph',
                  isPair && 'is-pair',
                  isSmallPunct && 'is-small-punct',
                  isTallPunct && 'is-tall-punct'
                ]}
                aria-hidden="true">{formattedChars}</span
              >
            </button>
          {:else}
            <button
              type="button"
              class={[
                'trail-node',
                `is-${state}`,
                `tier-${node.tier}`,
                status === 'stable' && 'is-stable',
                status === 'review' && 'is-review',
                isSelected && 'is-selected'
              ]}
              data-step={node.step}
              data-state={state}
              data-tier={node.tier}
              data-selected={isSelected ? 'true' : undefined}
              aria-label={nodeAriaLabel(node.step, node.chars, status)}
              onfocus={() => handleNodeFocus(node.step, isLocked)}
              onclick={() => handleNodeClick(node.step)}
            >
              {#if isLocked}
                <span class="node-locked-stack" aria-hidden="true">
                  <span
                    class={[
                      'node-glyph',
                      isPair && 'is-pair',
                      isSmallPunct && 'is-small-punct',
                      isTallPunct && 'is-tall-punct'
                    ]}>{formattedChars}</span
                  >
                  <LockKeyhole size={11} strokeWidth={1.9} />
                </span>
              {:else}
                <span
                  class={[
                    'node-glyph',
                    isPair && 'is-pair',
                    isSmallPunct && 'is-small-punct',
                    isTallPunct && 'is-tall-punct'
                  ]}
                  aria-hidden="true">{formattedChars}</span
                >
                {#if status === 'stable'}
                  <span class="node-rim-badge is-stable" aria-hidden="true">
                    <Check size={11} strokeWidth={2.25} />
                  </span>
                {:else if status === 'review'}
                  <span class="node-rim-badge is-review" aria-hidden="true">
                    <RotateCcw size={10} strokeWidth={2.25} />
                  </span>
                {/if}
              {/if}
            </button>
          {/if}

          <span
            class={[
              'trail-label',
              `side-${node.labelSide}`,
              isCurrent && 'is-current',
              isLocked && 'is-locked',
              isSelected && 'is-selected'
            ]}
            data-label-side={node.labelSide}
            style:--label-offset={`${node.labelOffsetPx}px`}
            style:--label-max={`${node.labelMaxPx}px`}
            aria-hidden="true"
          >
            <span class="trail-label-main">
              {#if isCurrent}
                <span class="current-dot"></span>
                <span class="trail-label-step">{m.learn_path_lesson({ step: node.step })}</span>
                <span class="trail-label-sep">·</span>
                <span class="trail-label-current">{m.learn_trail_current()}</span>
              {:else}
                <span class="trail-label-step">{m.learn_path_lesson({ step: node.step })}</span>
                <span class="trail-label-sep">·</span>
                <span class={['trail-label-char', isSmallPunct && 'is-small-punct']}
                  >{formattedChars}</span
                >
              {/if}
            </span>
            {#if !isCurrent && status === 'stable'}
              <span class="trail-label-sub is-stable">{m.progress_mastery_mastered()}</span>
            {:else if !isCurrent && status === 'review'}
              <span class="trail-label-sub is-review">{m.progress_mastery_review()}</span>
            {:else if state === 'next'}
              <span class="trail-label-sub">{m.learn_roadmap_next_unlock()}</span>
            {/if}
          </span>
        </li>
      {/each}
    </ol>
  </div>
</section>

<style>
  .trail-map {
    position: relative;
    min-width: 0;
    width: 100%;
  }

  .trail-canvas {
    position: relative;
    width: 100%;
    min-width: 0;
    overflow: clip;
    container-type: inline-size;
  }

  /* Organic Marching Squares topographic contour lines with smooth edge fade */
  .topo-backdrop {
    position: absolute;
    inset: 0;
    pointer-events: none;
    color: var(--text-primary);
    opacity: 0.085;
    -webkit-mask-image: linear-gradient(
      to bottom,
      transparent 0%,
      black 56px,
      black calc(100% - 64px),
      transparent 100%
    );
    mask-image: linear-gradient(
      to bottom,
      transparent 0%,
      black 56px,
      black calc(100% - 64px),
      transparent 100%
    );
  }

  :global([data-theme='dark']) .topo-backdrop {
    opacity: 0.095;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) .topo-backdrop {
      opacity: 0.095;
    }
  }

  .topo-backdrop-inner {
    position: absolute;
    inset: 0;
    -webkit-mask-image: linear-gradient(
      to right,
      transparent 0%,
      black 24px,
      black calc(100% - 24px),
      transparent 100%
    );
    mask-image: linear-gradient(
      to right,
      transparent 0%,
      black 24px,
      black calc(100% - 24px),
      transparent 100%
    );
  }

  .topo-svg {
    display: block;
    width: 100%;
  }

  .topo-line {
    opacity: 0.72;
  }

  .topo-line.is-index {
    opacity: 1;
  }

  .trail-spline {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: visible;
  }

  .spline-segment.is-completed {
    stroke: var(--accent);
    stroke-width: 2;
  }

  .spline-segment.is-frontier {
    stroke: var(--accent);
    stroke-width: 2;
    stroke-dasharray: 6 6;
    opacity: 0.85;
  }

  .spline-segment.is-locked {
    stroke: var(--border-control);
    stroke-width: 1.5;
    stroke-dasharray: 6 6;
    opacity: 0.72;
  }

  /* Compact unboxed trail-etched stage markers (never full-width rules) */
  .stage-divider {
    position: absolute;
    transform: translate(-50%, -50%);
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    width: max-content;
    max-width: calc(100% - 1rem);
    pointer-events: none;
    z-index: 1;
  }

  .stage-tick {
    flex-shrink: 0;
    width: 1rem;
    height: 1px;
    background-color: var(--border-control);
    opacity: 0.6;
  }

  .stage-label {
    padding: 0.12rem 0.45rem;
    border-radius: 999px;
    background-color: var(--bg-base);
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 500;
    letter-spacing: 0.015em;
    line-height: 1.3;
    color: var(--text-muted);
    text-align: center;
    white-space: nowrap;
  }

  .is-compact .stage-label {
    white-space: normal;
    overflow-wrap: break-word;
  }

  /* Positioned waypoint list */
  .trail-nodes {
    position: absolute;
    inset: 0;
    z-index: 2;
  }

  .trail-node-item {
    position: absolute;
    width: var(--node-diameter, var(--node-size));
    height: var(--node-diameter, var(--node-size));
    transform: translate(-50%, -50%);
  }

  /* Faint concentric outer elevation ring on 'ridge' summit markers (+10px diameter) */
  .ridge-ring {
    position: absolute;
    top: 50%;
    left: 50%;
    width: calc(var(--node-diameter, var(--node-size)) + 10px);
    height: calc(var(--node-diameter, var(--node-size)) + 10px);
    transform: translate(-50%, -50%);
    border-radius: 50%;
    border: 1px solid var(--border-control);
    opacity: 0.62;
    pointer-events: none;
  }

  .ridge-ring.is-locked {
    opacity: 0.45;
  }

  .ridge-ring.is-accent {
    border-color: color-mix(in oklab, var(--accent) 52%, transparent);
    opacity: 1;
  }

  .trail-node {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--node-diameter, var(--node-size));
    height: var(--node-diameter, var(--node-size));
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border-radius: 50%;
    cursor: pointer;
    font-family: var(--font-ui);
    line-height: 1;
    transition:
      background-color var(--transition-fast) var(--ease-smooth),
      border-color var(--transition-fast) var(--ease-smooth),
      color var(--transition-fast) var(--ease-smooth);
  }

  .trail-node:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 3px;
    z-index: 4;
  }

  .node-glyph {
    font-family: var(--font-mono);
    font-size: 1.05rem;
    line-height: 1;
    white-space: nowrap;
  }

  .trail-node.tier-breather .node-glyph {
    font-size: 0.96rem;
  }

  .node-glyph.is-pair {
    font-size: 0.9rem;
    letter-spacing: -0.02em;
  }

  /* Optical centering & larger scale so '.' and ',' are unmistakable at a glance */
  .node-glyph.is-small-punct {
    font-size: 1.95rem;
    line-height: 0.6;
    transform: translateY(-0.18em);
  }

  .node-glyph.is-tall-punct {
    font-size: 1.2rem;
  }

  .is-compact .node-glyph {
    font-size: 0.95rem;
  }

  .is-compact .trail-node.tier-breather .node-glyph {
    font-size: 0.88rem;
  }

  .is-compact .node-glyph.is-pair {
    font-size: 0.82rem;
  }

  .is-compact .node-glyph.is-small-punct {
    font-size: 1.75rem;
  }

  /* Current active frontier node */
  .trail-node.is-current {
    background-color: var(--bg-surface);
    border: 1.5px solid var(--accent);
    color: var(--text-primary);
  }

  .trail-node.is-current.has-progress {
    border-color: transparent;
  }

  .trail-node.is-current .node-glyph {
    font-weight: 700;
  }

  .trail-node.is-current:hover {
    background-color: var(--bg-inset);
  }

  .progress-ring {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .progress-ring-track {
    stroke: var(--border-control);
    opacity: 0.5;
  }

  .trail-node.is-current:not(.has-progress) .progress-ring-track {
    opacity: 0;
  }

  .progress-ring-arc {
    stroke: var(--accent);
  }

  /* Completed / unlocked past nodes */
  .trail-node.is-unlocked {
    background-color: var(--bg-surface);
    border: 1.5px solid var(--border-control);
    color: var(--text-primary);
  }

  .trail-node.is-unlocked .node-glyph {
    font-weight: 700;
  }

  .trail-node.is-unlocked:hover {
    background-color: var(--bg-inset);
    border-color: var(--border-control-hover);
  }

  .trail-node.is-unlocked.is-selected {
    border: 2px solid var(--accent);
  }

  .node-rim-badge {
    position: absolute;
    inset-inline-end: -2px;
    bottom: -2px;
    width: 1.25rem;
    height: 1.25rem;
    border-radius: 50%;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-card);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .node-rim-badge.is-stable {
    color: var(--learning-stable);
  }

  .node-rim-badge.is-review {
    color: var(--learning-review);
  }

  /* Next unlock target */
  .trail-node.is-next {
    background-color: var(--bg-surface);
    border: 1.5px dashed var(--border-control);
    color: var(--text-label);
  }

  .trail-node.is-next .node-glyph {
    font-weight: 600;
  }

  .trail-node.is-next:hover,
  .trail-node.is-next.is-selected {
    background-color: var(--bg-inset);
    border-color: var(--border-control-hover);
    color: var(--text-primary);
  }

  /* Locked future nodes (meets >= 4.5:1 WCAG AA across all 4 palettes) */
  .trail-node.is-locked {
    background-color: var(--bg-base);
    border: 1px solid var(--border-card);
    color: var(--text-secondary);
  }

  .trail-node.is-locked .node-glyph {
    font-weight: 500;
  }

  .trail-node.is-locked:hover,
  .trail-node.is-locked.is-selected {
    background-color: var(--bg-surface);
    border: 1.5px solid var(--border-control-hover);
    color: var(--text-primary);
  }

  .node-locked-stack {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.1rem;
    pointer-events: none;
  }

  .node-locked-stack .node-glyph {
    font-size: 0.92rem;
  }

  .trail-node.tier-breather .node-locked-stack .node-glyph {
    font-size: 0.84rem;
  }

  .node-locked-stack .node-glyph.is-small-punct {
    font-size: 1.45rem;
    line-height: 0.55;
    transform: translateY(-0.14em);
  }

  .is-compact .node-locked-stack .node-glyph {
    font-size: 0.85rem;
  }

  .is-compact .trail-node.tier-breather .node-locked-stack .node-glyph {
    font-size: 0.78rem;
  }

  .is-compact .node-locked-stack .node-glyph.is-small-punct {
    font-size: 1.3rem;
  }

  /* Side-aware cartographic inline labels placed on the open side of the canvas */
  .trail-label {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    width: max-content;
    max-width: var(--label-max, 14rem);
    pointer-events: none;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
  }

  .trail-label.side-right {
    left: calc(100% + var(--label-offset, 12px));
    max-width: calc(
      (100 - var(--x-pct, 50)) * 1cqi - var(--node-diameter, var(--node-size)) / 2 -
        var(--label-offset, 12px) - 4px
    );
    text-align: left;
    align-items: flex-start;
  }

  .trail-label.side-left {
    right: calc(100% + var(--label-offset, 12px));
    max-width: calc(
      var(--x-pct, 50) * 1cqi - var(--node-diameter, var(--node-size)) / 2 -
        var(--label-offset, 12px) - 4px
    );
    text-align: right;
    align-items: flex-end;
  }

  .trail-label-main {
    display: inline-flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.3rem;
    font-size: var(--text-sm);
    color: var(--text-primary);
    overflow-wrap: break-word;
  }

  .is-compact .trail-label-main {
    font-size: var(--text-xs);
    gap: 0.22rem;
  }

  .trail-label.side-left .trail-label-main {
    justify-content: flex-end;
  }

  .trail-label-step {
    font-weight: 500;
    color: var(--text-primary);
  }

  .trail-label.is-current .trail-label-step {
    font-weight: 600;
  }

  .trail-label.is-locked .trail-label-step {
    font-weight: 400;
    color: var(--text-secondary);
  }

  .trail-label.is-locked.is-selected .trail-label-step {
    color: var(--text-primary);
    font-weight: 500;
  }

  .trail-label-sep {
    color: var(--text-muted);
  }

  .trail-label-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 600;
    color: var(--text-primary);
  }

  .trail-label-char.is-small-punct {
    font-size: 1.15em;
    font-weight: 700;
  }

  .trail-label.is-locked .trail-label-char {
    color: var(--text-secondary);
  }

  .trail-label.is-locked.is-selected .trail-label-char {
    color: var(--text-primary);
  }

  .current-dot {
    align-self: center;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background-color: var(--accent);
    flex-shrink: 0;
  }

  .trail-label-current {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--accent);
  }

  .trail-label-sub {
    font-size: var(--text-xs);
    font-weight: 400;
    color: var(--text-muted);
  }

  .trail-label-sub.is-stable {
    color: var(--learning-stable);
  }

  .trail-label-sub.is-review {
    color: var(--learning-review);
  }
</style>
