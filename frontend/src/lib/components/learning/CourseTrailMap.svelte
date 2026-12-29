<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import { Check, RotateCcw, LockKeyhole } from '@lucide/svelte';
  import type { CharacterMastery } from '../../training/v2/types';
  import {
    deriveCoursePathItemStatus,
    type CoursePathItemStatus
  } from '../../training/v2/course-guidance';
  import {
    DEFAULT_ROUTE_SEED,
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
    routeSeed?: number;
    stickyTopInset?: number;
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
    routeSeed = DEFAULT_ROUTE_SEED,
    stickyTopInset = 0,
    onSelectStep = () => {},
    onPreviewLocked,
    onActiveVisibilityChange
  }: Props = $props();

  let trailWidth = $state(920);
  let canvasEl = $state<HTMLDivElement | null>(null);
  let activeNodeEl = $state<HTMLButtonElement | null>(null);
  let scrolledForStep = 0;

  function syncTrailWidth() {
    if (canvasEl && canvasEl.clientWidth > 0 && canvasEl.clientWidth !== trailWidth) {
      flushSync(() => {
        trailWidth = canvasEl!.clientWidth;
      });
    }
  }

  let compact = $derived(trailWidth < 460);
  let layout = $derived(buildTrailLayout(trailWidth, compact, routeSeed));
  let contours = $derived(
    generateTopoContours(
      layout.width,
      layout.totalHeight,
      22,
      layout.nodes,
      layout.terrainFeatures,
      routeSeed
    )
  );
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

  function visualDiscDiameter(
    state: 'current' | 'unlocked' | 'next' | 'locked',
    tierDiameter: number,
    isSelected: boolean,
    isCompact: boolean
  ): number {
    if (state === 'current' || isSelected) return isCompact ? 50 : 56;
    if (state === 'unlocked') return isCompact ? 40 : 42;
    return tierDiameter;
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

  function getTopInset(inset = stickyTopInset): number {
    if (typeof window === 'undefined') return 0;
    if (window.matchMedia('(min-width: 960px)').matches) {
      const nav = document.querySelector<HTMLElement>('.navbar');
      const rect = nav?.getBoundingClientRect();
      return rect && rect.height > 0 && rect.bottom > 0 ? rect.bottom : 0;
    }
    if (inset > 0) return inset;
    const progress = document.querySelector<HTMLElement>('.course-progress');
    return progress ? progress.getBoundingClientRect().height : 0;
  }

  function getBottomInset(): number {
    if (typeof window === 'undefined') return 0;
    const selectors =
      window.innerWidth < 960
        ? ['.bottom-nav', '[data-test-environment="indicator"]']
        : ['.bottom-nav'];
    let inset = 0;
    for (const selector of selectors) {
      const bar = document.querySelector<HTMLElement>(selector);
      if (!bar) continue;
      const rect = bar.getBoundingClientRect();
      if (rect.height > 0 && rect.top < window.innerHeight) {
        inset = Math.max(inset, window.innerHeight - rect.top);
      }
    }
    return inset;
  }

  export function scrollToActive(smooth = true) {
    if (!activeNodeEl || typeof window === 'undefined') return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = smooth && !reduced ? 'smooth' : 'auto';

    const nodeRect = activeNodeEl.getBoundingClientRect();
    const labelEl = activeNodeEl.parentElement?.querySelector<HTMLElement>('.trail-label');
    const labelRect = labelEl ? labelEl.getBoundingClientRect() : null;

    const topClearance = getTopInset() + 24;
    const bottomClearance = getBottomInset() + 24;
    const groupTop = labelRect ? Math.min(nodeRect.top, labelRect.top) : nodeRect.top;
    const groupBottom = labelRect ? Math.max(nodeRect.bottom, labelRect.bottom) : nodeRect.bottom;
    const groupCenter = (groupTop + groupBottom) / 2;
    const visibleHeight = Math.max(1, window.innerHeight - topClearance - bottomClearance);
    const targetCenter = topClearance + visibleHeight / 2;

    const centeredScrollTop = window.scrollY + (groupCenter - targetCenter);
    const maxScrollTopForTopClearance = window.scrollY + (groupTop - topClearance);
    const targetScrollTop = Math.max(0, Math.min(centeredScrollTop, maxScrollTopForTopClearance));

    window.scrollTo({
      top: targetScrollTop,
      behavior
    });
  }

  $effect(() => {
    const el = activeNodeEl;
    const inset = stickyTopInset;
    if (!el || typeof window === 'undefined') {
      onActiveVisibilityChange?.({ offscreen: false, above: false });
      return;
    }

    let rafId = 0;
    const updateVisibility = () => {
      rafId = 0;
      if (!el.isConnected) return;
      const rect = el.getBoundingClientRect();
      const visibleTop = getTopInset(inset);
      const visibleBottom = Math.max(visibleTop, window.innerHeight - getBottomInset());
      onActiveVisibilityChange?.({
        offscreen: rect.top < visibleTop || rect.bottom > visibleBottom,
        above: rect.top < visibleTop
      });
    };

    const scheduleUpdate = () => {
      if (rafId === 0) {
        rafId = requestAnimationFrame(updateVisibility);
      }
    };

    updateVisibility();

    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(() => scheduleUpdate(), { threshold: [0, 0.5, 1] })
        : null;
    observer?.observe(el);

    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });

    const step = currentStep;
    if (step >= 6 && scrolledForStep !== step && window.matchMedia('(min-width: 960px)').matches) {
      scrolledForStep = step;
      untrack(() => {
        requestAnimationFrame(() => scrollToActive(false));
      });
    }

    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
  });
</script>

<svelte:window onresize={syncTrailWidth} />

<section
  class="trail-map"
  aria-label={m.lessons_course_heading()}
  style:--trail-sticky-top={stickyTopInset > 0 ? `${stickyTopInset}px` : undefined}
>
  <div
    bind:this={canvasEl}
    class={['trail-canvas', compact && 'is-compact']}
    data-route-seed={routeSeed}
    style:height={`${layout.totalHeight}px`}
    style:--node-size={`${layout.nodeSize}px`}
    bind:clientWidth={trailWidth}
  >
    <!-- Edge-to-edge Koch- & spline-coupled Marching Squares topographic contours -->
    <div class="topo-backdrop" aria-hidden="true">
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
            stroke-width={contour.isIndex ? 1.2 : 0.9}
            stroke-linecap="round"
            stroke-linejoin="round"
            class={['topo-line', contour.isIndex && 'is-index']}
          />
        {/each}
      </svg>
    </div>

    <!-- Free-flowing C1 cubic Bézier route passing cleanly behind opaque matte discs -->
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
          stroke-linejoin="round"
        />
      {/each}
    </svg>

    <!-- Quiet unboxed trail-anchored stage markers (no full-width rules) -->
    {#each layout.dividers as divider (divider.stage.number)}
      <div
        class={['stage-divider', divider.isFirst && 'is-first']}
        style:left={`${divider.x}px`}
        style:top={`${divider.y}px`}
        aria-hidden="true"
      >
        <span class="stage-label">
          {m.learn_stage_label({
            stage: divider.stage.number,
            count: divider.stage.cumulativeChars
          })}
        </span>
      </div>
    {/each}

    <!-- All 39 arc-length circular waypoints + collision-free cartographic labels -->
    <ol class="trail-nodes list-none m-0 p-0" role="list">
      {#each layout.nodes as node (node.step)}
        {@const status = statusFor(node.step, node.chars)}
        {@const state = nodeState(node.step, status)}
        {@const isCurrent = state === 'current'}
        {@const isLocked = status === 'locked'}
        {@const isSelected = selectedStep === node.step}
        {@const discDiameter = visualDiscDiameter(state, node.diameter, isSelected, compact)}
        {@const hitDiameter = Math.max(44, discDiameter)}
        {@const isHorizAnchor = node.labelAnchor === 'left' || node.labelAnchor === 'right'}
        {@const liveDx = isHorizAnchor
          ? Math.max(node.labelDxPx, discDiameter / 2 + node.labelOffsetPx)
          : node.labelDxPx}
        {@const liveMaxPx = Math.max(
          48,
          Math.floor(
            (node.labelSide === 'right' ? layout.width - (node.x + liveDx) : node.x - liveDx) - 6
          )
        )}
        {@const isPair = node.chars.length > 1}
        {@const isSmallPunct = isSmallPunctuation(node.chars)}
        {@const isPunctDot = node.chars === '.'}
        {@const isPunctComma = node.chars === ','}
        {@const isTallPunct = isTallPunctuation(node.chars)}
        {@const formattedChars = isPair ? node.chars.split('').join(' ') : node.chars}
        {@const ringR = discDiameter / 2 - 2.5}
        {@const ringC = 2 * Math.PI * ringR}
        {@const ringDash = ringC * (1 - activeProgress)}
        <li
          class="trail-node-item"
          style:left={`${node.xPct}%`}
          style:top={`${node.y}px`}
          style:--x-pct={node.xPct}
          style:--hit-diameter={`${hitDiameter}px`}
          style:--visual-diameter={`${discDiameter}px`}
        >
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
              <span class="node-disc">
                <svg
                  class="progress-ring"
                  width={discDiameter}
                  height={discDiameter}
                  viewBox={`0 0 ${discDiameter} ${discDiameter}`}
                  aria-hidden="true"
                >
                  <circle
                    class="progress-ring-track"
                    cx={discDiameter / 2}
                    cy={discDiameter / 2}
                    r={ringR}
                    fill="none"
                    stroke-width="2.5"
                  />
                  {#if activeProgress > 0}
                    <circle
                      class="progress-ring-arc"
                      cx={discDiameter / 2}
                      cy={discDiameter / 2}
                      r={ringR}
                      fill="none"
                      stroke-width="3"
                      stroke-linecap="round"
                      stroke-dasharray={ringC}
                      stroke-dashoffset={ringDash}
                      transform={`rotate(-90 ${discDiameter / 2} ${discDiameter / 2})`}
                    />
                  {:else}
                    <circle
                      class="progress-ring-start-cap"
                      cx={discDiameter / 2}
                      cy={discDiameter / 2 - ringR}
                      r="2"
                    />
                  {/if}
                </svg>
                <span
                  class={[
                    'node-glyph',
                    isPair && 'is-pair',
                    isSmallPunct && 'is-small-punct',
                    isPunctDot && 'is-punct-dot',
                    isPunctComma && 'is-punct-comma',
                    isTallPunct && 'is-tall-punct'
                  ]}
                  aria-hidden="true">{formattedChars}</span
                >
              </span>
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
              <span class="node-disc">
                <span
                  class={[
                    'node-glyph',
                    isPair && 'is-pair',
                    isSmallPunct && 'is-small-punct',
                    isPunctDot && 'is-punct-dot',
                    isPunctComma && 'is-punct-comma',
                    isTallPunct && 'is-tall-punct'
                  ]}
                  aria-hidden="true">{formattedChars}</span
                >
                {#if !isLocked && status === 'stable'}
                  <span class="node-rim-badge is-stable" aria-hidden="true">
                    <Check size={10} strokeWidth={2.25} />
                  </span>
                {:else if !isLocked && status === 'review'}
                  <span class="node-rim-badge is-review" aria-hidden="true">
                    <RotateCcw size={9} strokeWidth={2.25} />
                  </span>
                {/if}
              </span>
            </button>
          {/if}

          <span
            class={[
              'trail-label',
              `anchor-${node.labelAnchor}`,
              `side-${node.labelSide}`,
              isCurrent && 'is-current',
              isLocked && 'is-locked',
              isSelected && 'is-selected'
            ]}
            data-label-anchor={node.labelAnchor}
            data-label-side={node.labelSide}
            style:--label-dx={`${node.labelDxPx}px`}
            style:--label-dy={`${node.labelDyPx}px`}
            style:--label-gap={`${node.labelOffsetPx}px`}
            style:--live-dx={`${liveDx}px`}
            style:max-width={`${liveMaxPx}px`}
            aria-hidden="true"
          >
            <span class="trail-label-main">
              {#if isCurrent}
                <span class="trail-label-head">
                  <span class="current-dot"></span>
                  <span class="trail-label-step">{m.learn_path_lesson({ step: node.step })}</span>
                </span>
                <span class="trail-label-tail">
                  <span class="trail-label-sep">·</span>
                  <span class="trail-label-current">{m.learn_trail_current()}</span>
                </span>
              {:else}
                <span class="trail-label-head">
                  {#if isLocked}
                    <span class="trail-label-lock">
                      <LockKeyhole size={10.5} strokeWidth={1.85} />
                    </span>
                  {/if}
                  <span class="trail-label-step">{m.learn_path_lesson({ step: node.step })}</span>
                </span>
                <span class="trail-label-tail">
                  <span class="trail-label-sep">·</span>
                  <span class={['trail-label-char', isSmallPunct && 'is-small-punct']}
                    >{formattedChars}</span
                  >
                </span>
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
  }

  /* Continuous edge-to-edge Marching Squares topographic contour lines */
  .topo-backdrop {
    position: absolute;
    inset: 0;
    pointer-events: none;
    color: var(--text-primary);
    opacity: 0.09;
  }

  :global([data-theme='dark']) .topo-backdrop {
    opacity: 0.11;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) .topo-backdrop {
      opacity: 0.11;
    }
  }

  .topo-svg {
    display: block;
    width: 100%;
  }

  .topo-line {
    opacity: 0.68;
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
    stroke-width: 2.25;
  }

  .spline-segment.is-frontier {
    stroke: var(--accent);
    stroke-width: 2;
    stroke-dasharray: 6 5;
    opacity: 0.92;
  }

  .spline-segment.is-locked {
    stroke: var(--border-control);
    stroke-width: 1.75;
    opacity: 0.86;
  }

  /* Quiet unboxed trail-anchored stage markers */
  .stage-divider {
    position: absolute;
    transform: translate(-50%, -50%);
    display: inline-flex;
    align-items: center;
    width: max-content;
    max-width: calc(100% - 1rem);
    pointer-events: none;
    z-index: 1;
  }

  .stage-label {
    padding: 0.125rem 0.45rem;
    border-radius: 999px;
    background-color: color-mix(in oklab, var(--bg-base) 88%, transparent);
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
    width: var(--hit-diameter, 44px);
    height: var(--hit-diameter, 44px);
    transform: translate(-50%, -50%);
    transition-property: none;
  }

  /* Interactive hit target stays strictly >= 44x44px while the visible matte disc stays compact */
  .trail-node {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--hit-diameter, 44px);
    height: var(--hit-diameter, 44px);
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
    font-family: var(--font-ui);
    line-height: 1;
    scroll-margin-top: calc(var(--trail-sticky-top, 4.75rem) + 2rem);
    scroll-margin-bottom: calc(var(--bottom-nav-height, 0px) + 2rem);
  }

  .trail-node:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
    z-index: 4;
  }

  /* Opaque matte circular disc: trail spline and contours pass cleanly behind */
  .node-disc {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--visual-diameter, 36px);
    height: var(--visual-diameter, 36px);
    border-radius: 50%;
    background-color: var(--bg-surface);
    transition:
      width var(--transition-fast) var(--ease-smooth),
      height var(--transition-fast) var(--ease-smooth),
      background-color var(--transition-fast) var(--ease-smooth),
      border-color var(--transition-fast) var(--ease-smooth),
      color var(--transition-fast) var(--ease-smooth);
  }

  .node-glyph {
    font-family: var(--font-mono);
    font-size: 0.92rem;
    line-height: 1;
    white-space: nowrap;
  }

  .trail-node.tier-breather .node-glyph {
    font-size: 0.86rem;
  }

  .trail-node.is-current .node-glyph,
  .trail-node.is-selected .node-glyph {
    font-size: 1.08rem;
  }

  .trail-node.is-unlocked .node-glyph {
    font-size: 0.96rem;
  }

  .node-glyph.is-pair {
    font-size: 0.82rem;
    letter-spacing: -0.03em;
  }

  .trail-node.is-current .node-glyph.is-pair,
  .trail-node.is-selected .node-glyph.is-pair {
    font-size: 0.92rem;
  }

  /* Optical centering & larger scale so '.', ',', '/', and '?' are unmistakable at a glance */
  .trail-node .node-glyph.is-small-punct {
    font-size: 2.05rem;
    font-weight: 700;
    line-height: 0.55;
    transform: translateY(-0.21em);
  }

  .trail-node .node-glyph.is-punct-comma {
    font-size: 1.85rem;
    transform: translateY(-0.13em);
  }

  .trail-node.is-current .node-glyph.is-small-punct,
  .trail-node.is-selected .node-glyph.is-small-punct {
    font-size: 2.35rem;
  }

  .trail-node.is-current .node-glyph.is-punct-comma,
  .trail-node.is-selected .node-glyph.is-punct-comma {
    font-size: 2.1rem;
  }

  .trail-node .node-glyph.is-tall-punct {
    font-size: 1.12rem;
    font-weight: 600;
  }

  .trail-node.is-current .node-glyph.is-tall-punct,
  .trail-node.is-selected .node-glyph.is-tall-punct {
    font-size: 1.28rem;
    font-weight: 700;
  }

  .is-compact .node-glyph {
    font-size: 0.86rem;
  }

  .is-compact .trail-node.tier-breather .node-glyph {
    font-size: 0.82rem;
  }

  .is-compact .trail-node.is-current .node-glyph,
  .is-compact .trail-node.is-selected .node-glyph {
    font-size: 0.98rem;
  }

  .is-compact .node-glyph.is-pair {
    font-size: 0.76rem;
  }

  .is-compact .trail-node.is-current .node-glyph.is-pair,
  .is-compact .trail-node.is-selected .node-glyph.is-pair {
    font-size: 0.84rem;
  }

  .is-compact .trail-node .node-glyph.is-small-punct {
    font-size: 1.9rem;
  }

  .is-compact .trail-node .node-glyph.is-punct-comma {
    font-size: 1.72rem;
  }

  .is-compact .trail-node.is-current .node-glyph.is-small-punct,
  .is-compact .trail-node.is-selected .node-glyph.is-small-punct {
    font-size: 2.15rem;
  }

  .is-compact .trail-node.is-current .node-glyph.is-punct-comma,
  .is-compact .trail-node.is-selected .node-glyph.is-punct-comma {
    font-size: 1.95rem;
  }

  .is-compact .trail-node .node-glyph.is-tall-punct {
    font-size: 1.04rem;
  }

  .is-compact .trail-node.is-current .node-glyph.is-tall-punct,
  .is-compact .trail-node.is-selected .node-glyph.is-tall-punct {
    font-size: 1.18rem;
  }

  /* Current active frontier node */
  .trail-node.is-current .node-disc {
    background-color: var(--bg-surface);
    border: 2px solid transparent;
    color: var(--text-primary);
  }

  .trail-node.is-current .node-glyph {
    font-weight: 700;
  }

  .trail-node.is-current:hover .node-disc {
    background-color: var(--bg-inset);
  }

  .progress-ring {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .progress-ring-track {
    stroke: var(--border-control);
    opacity: 0.9;
  }

  .progress-ring-arc {
    stroke: var(--accent);
  }

  .progress-ring-start-cap {
    fill: var(--accent);
  }

  /* Completed / unlocked past nodes */
  .trail-node.is-unlocked .node-disc {
    background-color: var(--bg-surface);
    border: 1.5px solid var(--border-control);
    color: var(--text-primary);
  }

  .trail-node.is-unlocked .node-glyph {
    font-weight: 700;
  }

  .trail-node.is-unlocked:hover .node-disc {
    background-color: var(--bg-inset);
    border-color: var(--border-control-hover);
  }

  .trail-node.is-unlocked.is-selected .node-disc {
    border: 2px solid var(--accent);
  }

  .node-rim-badge {
    position: absolute;
    inset-inline-end: -3px;
    bottom: -3px;
    width: 1.05rem;
    height: 1.05rem;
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

  /* Next unlock target: compact opaque matte circle with subtle dashed ring */
  .trail-node.is-next .node-disc {
    background-color: var(--bg-surface);
    border: 1.5px dashed var(--border-control);
    color: var(--text-label);
  }

  .trail-node.is-next .node-glyph {
    font-weight: 600;
  }

  .trail-node.is-next .node-glyph.is-small-punct {
    font-weight: 700;
  }

  .trail-node.is-next:hover .node-disc {
    background-color: var(--bg-inset);
    border-color: var(--border-control-hover);
    color: var(--text-primary);
  }

  .trail-node.is-next.is-selected .node-disc {
    background-color: var(--bg-inset);
    border-style: solid;
    border-width: 2px;
    border-color: var(--text-primary);
    color: var(--text-primary);
  }

  /* Locked future nodes: sleek compact opaque matte circle showing only the glyph */
  .trail-node.is-locked .node-disc {
    background-color: var(--bg-surface);
    border: 1.5px solid color-mix(in oklab, var(--border-control) 75%, var(--border-card));
    color: var(--text-secondary);
  }

  .trail-node.is-locked .node-glyph {
    font-weight: 500;
  }

  .trail-node.is-locked .node-glyph.is-small-punct {
    font-weight: 700;
    color: var(--text-label);
  }

  .trail-node.is-locked .node-glyph.is-tall-punct {
    font-weight: 600;
    color: var(--text-label);
  }

  .trail-node.is-locked.is-selected .node-glyph.is-small-punct,
  .trail-node.is-locked.is-selected .node-glyph.is-tall-punct,
  .trail-node.is-locked:hover .node-glyph.is-small-punct,
  .trail-node.is-locked:hover .node-glyph.is-tall-punct {
    color: var(--text-primary);
  }

  .trail-node.is-locked:hover .node-disc {
    background-color: var(--bg-inset);
    border-color: var(--border-control-hover);
    color: var(--text-primary);
  }

  .trail-node.is-locked.is-selected .node-disc {
    background-color: var(--bg-inset);
    border: 2px solid var(--text-primary);
    color: var(--text-primary);
  }

  /* Collision-free 6-anchor cartographic labels with live pixel edge clamping */
  .trail-label {
    --eff-dy: max(var(--label-dy, 28px), calc(var(--visual-diameter, 36px) / 2 + 7px));
    position: absolute;
    display: flex;
    flex-direction: column;
    gap: 0.08rem;
    width: max-content;
    pointer-events: none;
    transition-property: none;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
  }

  .trail-label.anchor-right {
    left: calc(50% + var(--live-dx, 28px));
    top: 50%;
    transform: translateY(-50%);
    text-align: left;
    align-items: flex-start;
  }

  .trail-label.anchor-left {
    right: calc(50% + var(--live-dx, 28px));
    top: 50%;
    transform: translateY(-50%);
    text-align: right;
    align-items: flex-end;
  }

  .trail-label.anchor-top-right {
    left: calc(50% + var(--live-dx, 4px));
    bottom: calc(50% + var(--eff-dy));
    text-align: left;
    align-items: flex-start;
  }

  .trail-label.anchor-bottom-right {
    left: calc(50% + var(--live-dx, 4px));
    top: calc(50% + var(--eff-dy));
    text-align: left;
    align-items: flex-start;
  }

  .trail-label.anchor-top-left {
    right: calc(50% + var(--live-dx, 4px));
    bottom: calc(50% + var(--eff-dy));
    text-align: right;
    align-items: flex-end;
  }

  .trail-label.anchor-bottom-left {
    right: calc(50% + var(--live-dx, 4px));
    top: calc(50% + var(--eff-dy));
    text-align: right;
    align-items: flex-end;
  }

  .trail-label-main {
    display: inline-flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.28rem;
    font-size: var(--text-sm);
    color: var(--text-primary);
    overflow-wrap: break-word;
  }

  .is-compact .trail-label-main {
    font-size: var(--text-xs);
    gap: 0.2rem;
  }

  .trail-label.side-left .trail-label-main {
    justify-content: flex-end;
  }

  .trail-label-lock {
    display: inline-flex;
    align-items: center;
    align-self: center;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .trail-label.is-locked.is-selected .trail-label-lock {
    color: var(--text-primary);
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

  .trail-label-head {
    display: inline-flex;
    align-items: baseline;
    flex-wrap: nowrap;
    gap: 0.24rem;
    max-width: 100%;
  }

  .trail-label-tail {
    display: inline-flex;
    align-items: baseline;
    flex-wrap: nowrap;
    gap: 0.24rem;
    white-space: nowrap;
  }

  .trail-label.side-left .trail-label-head {
    justify-content: flex-end;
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
    font-size: 1.25em;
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

  @media (prefers-reduced-motion: reduce) {
    .node-disc {
      transition: none;
    }
  }
</style>
