<script lang="ts">
  import { untrack } from 'svelte';
  import { Check, RotateCcw, LockKeyhole, ArrowUp, ArrowDown } from '@lucide/svelte';
  import type { CharacterMastery } from '../../training/v2/types';
  import {
    deriveCoursePathItemStatus,
    type CoursePathItemStatus
  } from '../../training/v2/course-guidance';
  import { buildTrailLayout, deriveLessonUnlockProgress } from './course-trail';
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
    onPreviewLocked
  }: Props = $props();

  const patternId = $props.id();
  let trailWidth = $state(640);
  let activeNodeEl = $state<HTMLButtonElement | null>(null);
  let showJump = $state(false);
  let activeAboveViewport = $state(false);
  let scrolledForStep = 0;

  let compact = $derived(trailWidth < 460);
  let layout = $derived(buildTrailLayout(trailWidth, compact));
  let activeProgress = $derived(
    deriveLessonUnlockProgress(currentStep, masteryMap, remainingMasteries, courseComplete)
  );
  let ringRadius = $derived(layout.nodeSize / 2 - 2);
  let ringCircumference = $derived(2 * Math.PI * ringRadius);
  let ringDashOffset = $derived(ringCircumference * (1 - activeProgress));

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

  function scrollToActive(smooth = true) {
    if (!activeNodeEl) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    activeNodeEl.scrollIntoView({
      block: 'center',
      behavior: smooth && !reduced ? 'smooth' : 'auto'
    });
  }

  function handleJumpCurrent() {
    onSelectStep(currentStep);
    scrollToActive(true);
  }

  $effect(() => {
    const el = activeNodeEl;
    if (!el || typeof IntersectionObserver === 'undefined') {
      showJump = false;
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        showJump = !entry.isIntersecting;
        activeAboveViewport = entry.boundingClientRect.top < 0;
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
    <!-- Delicate abstract topographic contour pattern (purely decorative, zero elevation numbers) -->
    <div class="topo-backdrop" aria-hidden="true">
      <div class="topo-backdrop-inner">
        <svg class="topo-svg" width="100%" height={layout.totalHeight}>
          <defs>
            <pattern
              id={`topo-${patternId}`}
              width="540"
              height="520"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M -20 42 C 74 8, 178 96, 286 54 C 378 18, 456 76, 560 42"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M -20 78 C 82 42, 186 134, 298 92 C 392 56, 464 114, 560 78"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M -20 116 C 94 82, 194 172, 314 134 C 412 102, 474 150, 560 116"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M 48 214 C 36 164, 114 142, 176 166 C 232 188, 246 244, 188 272 C 130 298, 58 262, 48 214 Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M 86 212 C 80 182, 126 170, 162 184 C 194 196, 200 228, 168 244 C 134 260, 92 240, 86 212 Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M -20 318 C 72 356, 174 282, 286 322 C 384 358, 458 294, 560 318"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M -20 356 C 84 394, 188 324, 298 362 C 394 396, 466 334, 560 356"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M 308 424 C 298 378, 368 352, 428 372 C 482 390, 496 442, 444 470 C 388 498, 318 468, 308 424 Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M 346 422 C 342 396, 382 384, 414 396 C 444 408, 448 434, 420 448 C 390 462, 350 446, 346 422 Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
              <path
                d="M -20 478 C 68 446, 166 508, 266 476 C 356 448, 452 504, 560 478"
                fill="none"
                stroke="currentColor"
                stroke-width="1"
              />
            </pattern>
          </defs>
          <rect width="100%" height={layout.totalHeight} fill={`url(#topo-${patternId})`} />
        </svg>
      </div>
    </div>

    <!-- Sweeping cursive S-curve trail spline passing through exact waypoint centers -->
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

    <!-- Unboxed etched stage dividers crossing the trail -->
    {#each layout.dividers as divider (divider.stage.number)}
      <div
        class={['stage-divider', divider.isFirst && 'is-first']}
        style:top={`${divider.y}px`}
        aria-hidden="true"
      >
        <span class="stage-rule"></span>
        <span class="stage-label">
          {m.learn_stage_label({
            stage: divider.stage.number,
            count: divider.stage.cumulativeChars
          })}
        </span>
        <span class="stage-rule"></span>
      </div>
    {/each}

    <!-- All 39 circular waypoint buttons + inline labels -->
    <ol class="trail-nodes list-none m-0 p-0" role="list">
      {#each layout.nodes as node (node.step)}
        {@const status = statusFor(node.step, node.chars)}
        {@const state = nodeState(node.step, status)}
        {@const isCurrent = state === 'current'}
        {@const isLocked = status === 'locked'}
        {@const isSelected = selectedStep === node.step}
        {@const isPair = node.chars.length > 1}
        {@const formattedChars = isPair ? node.chars.split('').join(' ') : node.chars}
        <li class="trail-node-item" style:left={`${node.xPct}%`} style:top={`${node.y}px`}>
          {#if isCurrent}
            <button
              bind:this={activeNodeEl}
              type="button"
              class={[
                'trail-node',
                'is-current',
                isSelected && 'is-selected',
                activeProgress > 0 && 'has-progress'
              ]}
              data-step={node.step}
              data-state={state}
              data-selected={isSelected ? 'true' : undefined}
              data-progress={Math.round(activeProgress * 100)}
              aria-current="step"
              aria-label={nodeAriaLabel(node.step, node.chars, status)}
              onclick={() => handleNodeClick(node.step)}
            >
              <svg
                class="progress-ring"
                width={layout.nodeSize}
                height={layout.nodeSize}
                viewBox={`0 0 ${layout.nodeSize} ${layout.nodeSize}`}
                aria-hidden="true"
              >
                <circle
                  class="progress-ring-track"
                  cx={layout.nodeSize / 2}
                  cy={layout.nodeSize / 2}
                  r={ringRadius}
                  fill="none"
                  stroke-width="2"
                />
                {#if activeProgress > 0}
                  <circle
                    class="progress-ring-arc"
                    cx={layout.nodeSize / 2}
                    cy={layout.nodeSize / 2}
                    r={ringRadius}
                    fill="none"
                    stroke-width="2.5"
                    stroke-linecap="round"
                    stroke-dasharray={ringCircumference}
                    stroke-dashoffset={ringDashOffset}
                    transform={`rotate(-90 ${layout.nodeSize / 2} ${layout.nodeSize / 2})`}
                  />
                {/if}
              </svg>
              <span class={['node-glyph', isPair && 'is-pair']} aria-hidden="true"
                >{formattedChars}</span
              >
            </button>
          {:else}
            <button
              type="button"
              class={[
                'trail-node',
                `is-${state}`,
                status === 'stable' && 'is-stable',
                status === 'review' && 'is-review',
                isSelected && 'is-selected'
              ]}
              data-step={node.step}
              data-state={state}
              data-selected={isSelected ? 'true' : undefined}
              aria-label={nodeAriaLabel(node.step, node.chars, status)}
              onfocus={() => handleNodeFocus(node.step, isLocked)}
              onclick={() => handleNodeClick(node.step)}
            >
              {#if isLocked}
                <span class="node-locked-stack" aria-hidden="true">
                  <span class={['node-glyph', isPair && 'is-pair']}>{formattedChars}</span>
                  <LockKeyhole size={11} strokeWidth={1.9} />
                </span>
              {:else}
                <span class={['node-glyph', isPair && 'is-pair']} aria-hidden="true"
                  >{formattedChars}</span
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
            style:--label-max={node.labelSide === 'right'
              ? `${Math.max(96, Math.floor(layout.width - node.x - layout.nodeSize / 2 - 14))}px`
              : `${Math.max(96, Math.floor(node.x - layout.nodeSize / 2 - 14))}px`}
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
                <span class="trail-label-char">{formattedChars}</span>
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

  {#if showJump}
    <div class="trail-jump-bar">
      <button type="button" class="btn-ghost trail-jump-btn" onclick={handleJumpCurrent}>
        {#if activeAboveViewport}
          <ArrowUp size={15} aria-hidden="true" />
        {:else}
          <ArrowDown size={15} aria-hidden="true" />
        {/if}
        <span>{m.learn_status_current()}</span>
      </button>
    </div>
  {/if}
</section>

<style>
  .trail-map {
    position: relative;
    min-width: 0;
    width: 100%;
  }

  .trail-jump-bar {
    position: sticky;
    bottom: var(--space-5);
    z-index: 10;
    display: flex;
    justify-content: flex-end;
    margin-top: -2.75rem;
    pointer-events: none;
  }

  .trail-jump-btn {
    pointer-events: auto;
    min-height: 2.75rem;
    padding: 0 0.85rem;
    font-size: var(--text-xs);
    font-weight: 500;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-control);
    border-radius: 999px;
    box-shadow: var(--shadow-menu);
  }

  .trail-canvas {
    position: relative;
    width: 100%;
    min-width: 0;
    overflow: clip;
  }

  /* Abstract topographic contour lines with gentle edge fade */
  .topo-backdrop {
    position: absolute;
    inset: 0;
    pointer-events: none;
    color: var(--text-primary);
    opacity: 0.068;
    -webkit-mask-image: linear-gradient(
      to bottom,
      transparent 0%,
      black 48px,
      black calc(100% - 56px),
      transparent 100%
    );
    mask-image: linear-gradient(
      to bottom,
      transparent 0%,
      black 48px,
      black calc(100% - 56px),
      transparent 100%
    );
  }

  :global([data-theme='dark']) .topo-backdrop {
    opacity: 0.08;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) .topo-backdrop {
      opacity: 0.08;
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
    opacity: 0.8;
  }

  .spline-segment.is-locked {
    stroke: var(--border-control);
    stroke-width: 1.5;
    stroke-dasharray: 6 6;
    opacity: 0.72;
  }

  /* Unboxed etched stage dividers crossing the trail */
  .stage-divider {
    position: absolute;
    inset-inline: 0;
    transform: translateY(-50%);
    display: flex;
    align-items: center;
    gap: var(--space-3);
    pointer-events: none;
    z-index: 1;
  }

  .stage-rule {
    flex: 1 1 0;
    height: 1px;
    background-color: color-mix(in oklab, var(--border-card) 85%, transparent);
  }

  .stage-label {
    flex-shrink: 1;
    max-width: calc(100% - 2rem);
    padding-inline: 0.6rem;
    background-color: var(--bg-base);
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 500;
    line-height: 1.3;
    color: var(--text-muted);
    text-align: center;
    overflow-wrap: anywhere;
  }

  /* Positioned waypoint list */
  .trail-nodes {
    position: absolute;
    inset: 0;
    z-index: 2;
  }

  .trail-node-item {
    position: absolute;
    width: var(--node-size);
    height: var(--node-size);
    transform: translate(-50%, -50%);
  }

  .trail-node {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--node-size);
    height: var(--node-size);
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

  .node-glyph.is-pair {
    font-size: 0.9rem;
    letter-spacing: -0.02em;
  }

  .is-compact .node-glyph {
    font-size: 0.95rem;
  }

  .is-compact .node-glyph.is-pair {
    font-size: 0.82rem;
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
    gap: 0.12rem;
    pointer-events: none;
  }

  .node-locked-stack .node-glyph {
    font-size: 0.92rem;
  }

  .is-compact .node-locked-stack .node-glyph {
    font-size: 0.85rem;
  }

  /* Inline map labels beside each circular node */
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
    left: calc(100% + 0.75rem);
    text-align: left;
    align-items: flex-start;
  }

  .trail-label.side-left {
    right: calc(100% + 0.75rem);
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

  @media (max-width: 959px) {
    .trail-jump-bar {
      bottom: calc(var(--bottom-nav-height, 3.75rem) + var(--space-3));
    }
  }
</style>
