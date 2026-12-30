<script lang="ts">
  import { untrack } from 'svelte';
  import { browser } from '$app/env';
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
  import type { TrailNodeLayout } from './trail-geometry';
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
    currentStep,
    unlockedStep = currentStep,
    selectedStep = null,
    masteryMap = new Map(),
    remainingMasteries = [],
    suggestedStep,
    courseComplete = false,
    routeSeed = DEFAULT_ROUTE_SEED,
    stickyTopInset = 0,
    onSelectStep,
    onPreviewLocked,
    onActiveVisibilityChange
  }: Props = $props();

  let trailWidth = $state(browser ? 0 : 920);
  let canvasEl = $state<HTMLDivElement | null>(null);
  let activeNodeEl = $state<HTMLButtonElement | null>(null);
  let scrolledForStep = 0;

  let compact = $derived(trailWidth < 460);
  let layout = $derived(trailWidth > 0 ? buildTrailLayout(trailWidth, compact, routeSeed) : null);
  let contourPaths = $derived.by(() => {
    if (!layout) return { minor: '', index: '' };
    const contours = generateTopoContours(
      layout.width,
      layout.totalHeight,
      22,
      layout.nodes,
      layout.terrainFeatures,
      routeSeed
    );
    const minor: string[] = [];
    const index: string[] = [];
    for (const contour of contours) {
      (contour.isIndex ? index : minor).push(contour.d);
    }
    return { minor: minor.join(' '), index: index.join(' ') };
  });
  let activeProgress = $derived(
    deriveLessonUnlockProgress(currentStep, masteryMap, remainingMasteries, courseComplete)
  );

  function ariaStatusText(status: CoursePathItemStatus, isCurrent: boolean): string {
    if (status === 'locked') return m.learn_roadmap_locked();
    if (isCurrent) return m.learn_status_current();
    if (status === 'stable') return m.learn_status_stable();
    if (status === 'review') return m.learn_status_review();
    if (status === 'legacy-unverified') return m.learn_status_unmeasured();
    return m.learn_status_available();
  }

  function nodeAriaLabel(stepNum: number, chars: string, status: CoursePathItemStatus): string {
    const characters =
      stepNum === 1 ? chars.split('').join(', ') : m.learn_lesson_adds({ characters: chars });
    return m.learn_path_lesson_label({
      step: stepNum,
      characters,
      status: ariaStatusText(status, stepNum === currentStep)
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

  function buildNodeView(node: TrailNodeLayout) {
    const status = deriveCoursePathItemStatus(node.step, node.chars, {
      currentStep,
      unlockedStep,
      masteryMap,
      suggestedStep
    });
    const state = nodeState(node.step, status);
    const isCurrent = state === 'current';
    const isLocked = status === 'locked';
    const isSelected = selectedStep === node.step;
    const discDiameter = visualDiscDiameter(state, node.diameter, isSelected, compact);
    const isHorizAnchor = node.labelAnchor === 'left' || node.labelAnchor === 'right';
    const liveDx = isHorizAnchor
      ? Math.max(node.labelDxPx, discDiameter / 2 + node.labelOffsetPx)
      : node.labelDxPx;
    const availW =
      node.labelSide === 'right'
        ? (layout?.width ?? trailWidth) - (node.x + liveDx)
        : node.x - liveDx;

    return {
      node,
      status,
      state,
      isCurrent,
      isLocked,
      isSelected,
      discDiameter,
      hitDiameter: Math.max(44, discDiameter),
      liveDx,
      liveMaxPx: Math.max(48, Math.floor(availW - 6)),
      isSmallPunct: isSmallPunctuation(node.chars),
      formattedChars: node.chars.length > 1 ? node.chars.split('').join(' ') : node.chars,
      ariaLabel: nodeAriaLabel(node.step, node.chars, status)
    };
  }

  let nodeViews = $derived(layout ? layout.nodes.map(buildNodeView) : []);

  function trackActiveNode(el: HTMLButtonElement, active: boolean) {
    const sync = (isActive: boolean) => {
      if (isActive) activeNodeEl = el;
      else if (activeNodeEl === el) activeNodeEl = null;
    };
    sync(active);
    return {
      update: sync,
      destroy: () => {
        if (activeNodeEl === el) activeNodeEl = null;
      }
    };
  }

  function isDesktopViewport(): boolean {
    return window.matchMedia('(min-width: 960px)').matches;
  }

  function getViewportInsets(inset = stickyTopInset): { top: number; bottom: number } {
    let top: number;
    if (isDesktopViewport()) {
      const rect = document.querySelector<HTMLElement>('.navbar')?.getBoundingClientRect();
      top = rect && rect.height > 0 && rect.bottom > 0 ? rect.bottom : 0;
    } else if (inset > 0) {
      top = inset;
    } else {
      top =
        document.querySelector<HTMLElement>('.course-progress')?.getBoundingClientRect().height ??
        0;
    }

    const selectors =
      window.innerWidth < 960
        ? ['.bottom-nav', '[data-test-environment="indicator"]']
        : ['.bottom-nav'];
    let bottom = 0;
    for (const selector of selectors) {
      const rect = document.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
      if (rect && rect.height > 0 && rect.top < window.innerHeight) {
        bottom = Math.max(bottom, window.innerHeight - rect.top);
      }
    }
    return { top, bottom };
  }

  export function scrollToActive(smooth = true) {
    if (!activeNodeEl) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = smooth && !reduced ? 'smooth' : 'auto';

    const nodeRect = activeNodeEl.getBoundingClientRect();
    const labelRect =
      activeNodeEl.parentElement
        ?.querySelector<HTMLElement>('.trail-label')
        ?.getBoundingClientRect() ?? null;

    const { top, bottom } = getViewportInsets();
    const topClearance = top + 24;
    const bottomClearance = bottom + 24;
    const groupTop = labelRect ? Math.min(nodeRect.top, labelRect.top) : nodeRect.top;
    const groupBottom = labelRect ? Math.max(nodeRect.bottom, labelRect.bottom) : nodeRect.bottom;
    const groupCenter = (groupTop + groupBottom) / 2;
    const visibleHeight = Math.max(1, window.innerHeight - topClearance - bottomClearance);
    const targetCenter = topClearance + visibleHeight / 2;

    const centeredScrollTop = window.scrollY + (groupCenter - targetCenter);
    const maxScrollTopForTopClearance = window.scrollY + (groupTop - topClearance);

    window.scrollTo({
      top: Math.max(0, Math.min(centeredScrollTop, maxScrollTopForTopClearance)),
      behavior
    });
  }

  $effect(() => {
    const el = canvasEl;
    if (!el) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      const next = el.clientWidth;
      if (next > 0) trailWidth = next;
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      if (untrack(() => trailWidth) === 0) {
        measure();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(measure, 120);
    });
    observer.observe(el);

    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  });

  $effect(() => {
    const el = activeNodeEl;
    const inset = stickyTopInset;
    if (!el) {
      onActiveVisibilityChange?.({ offscreen: false, above: false });
      return;
    }

    let lastOffscreen: boolean | null = null;
    let lastAbove: boolean | null = null;
    const emit = (offscreen: boolean, above: boolean) => {
      if (offscreen === lastOffscreen && above === lastAbove) return;
      lastOffscreen = offscreen;
      lastAbove = above;
      onActiveVisibilityChange?.({ offscreen, above });
    };

    const checkRect = (rect: DOMRectReadOnly, top: number, bottom: number) => {
      const visibleBottom = Math.max(top, bottom);
      emit(rect.top < top - 0.5 || rect.bottom > visibleBottom + 0.5, rect.top < top - 0.5);
    };

    let observer: IntersectionObserver | null = null;
    const attachObserver = () => {
      observer?.disconnect();
      const { top, bottom } = getViewportInsets(inset);
      const rootMargin = `${-Math.ceil(top)}px 0px ${-Math.ceil(bottom)}px 0px`;
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          const rootTop = entry.rootBounds?.top ?? top;
          const rootBottom = entry.rootBounds?.bottom ?? window.innerHeight - bottom;
          checkRect(entry.boundingClientRect, rootTop, rootBottom);
        },
        { rootMargin, threshold: [0, 0.99, 1] }
      );
      observer.observe(el);
    };

    const checkCurrent = () => {
      if (!el.isConnected) return;
      const { top, bottom } = getViewportInsets(inset);
      checkRect(el.getBoundingClientRect(), top, window.innerHeight - bottom);
    };

    attachObserver();
    window.addEventListener('resize', attachObserver, { passive: true });
    window.addEventListener('scrollend', checkCurrent, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', attachObserver);
      window.removeEventListener('scrollend', checkCurrent);
    };
  });

  $effect(() => {
    const step = currentStep;
    if (!activeNodeEl || step < 6 || scrolledForStep === step || !isDesktopViewport()) return;
    scrolledForStep = step;
    untrack(() => {
      requestAnimationFrame(() => scrollToActive(false));
    });
  });
</script>

{#snippet nodeGlyph(chars: string, formatted: string)}
  <span
    class={[
      'node-glyph',
      chars.length > 1 && 'is-pair',
      isSmallPunctuation(chars) && 'is-small-punct',
      chars === '.' && 'is-punct-dot',
      chars === ',' && 'is-punct-comma',
      isTallPunctuation(chars) && 'is-tall-punct'
    ]}
    aria-hidden="true">{formatted}</span
  >
{/snippet}

{#snippet progressRing(diameter: number)}
  {@const r = diameter / 2 - 2.5}
  {@const c = 2 * Math.PI * r}
  <svg
    class="progress-ring"
    width={diameter}
    height={diameter}
    viewBox={`0 0 ${diameter} ${diameter}`}
    aria-hidden="true"
  >
    <circle
      class="progress-ring-track"
      cx={diameter / 2}
      cy={diameter / 2}
      {r}
      fill="none"
      stroke-width="2.5"
    />
    {#if activeProgress > 0}
      <circle
        class="progress-ring-arc"
        cx={diameter / 2}
        cy={diameter / 2}
        {r}
        fill="none"
        stroke-width="3"
        stroke-linecap="round"
        stroke-dasharray={c}
        stroke-dashoffset={c * (1 - activeProgress)}
        transform={`rotate(-90 ${diameter / 2} ${diameter / 2})`}
      />
    {:else}
      <circle class="progress-ring-start-cap" cx={diameter / 2} cy={diameter / 2 - r} r="2" />
    {/if}
  </svg>
{/snippet}

<section
  class="trail-map"
  aria-label={m.lessons_course_heading()}
  style:--trail-sticky-top={stickyTopInset > 0 ? `${stickyTopInset}px` : undefined}
>
  <div
    bind:this={canvasEl}
    class={['trail-canvas', compact && 'is-compact']}
    data-route-seed={routeSeed}
    style:height={layout ? `${layout.totalHeight}px` : undefined}
  >
    {#if layout}
      <!-- Edge-to-edge Koch- & spline-coupled Marching Squares topographic contours -->
      <div class="topo-backdrop" aria-hidden="true">
        <svg
          class="topo-svg"
          width={layout.width}
          height={layout.totalHeight}
          viewBox={`0 0 ${layout.width} ${layout.totalHeight}`}
        >
          {#if contourPaths.minor}
            <path
              d={contourPaths.minor}
              fill="none"
              stroke="currentColor"
              stroke-width="0.9"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="topo-line"
            />
          {/if}
          {#if contourPaths.index}
            <path
              d={contourPaths.index}
              fill="none"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="topo-line is-index"
            />
          {/if}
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
          class="stage-divider"
          style:left={`${divider.x}px`}
          style:top={`${divider.y}px`}
          style:max-width={`${Math.max(96, Math.floor(2 * Math.min(divider.x, layout.width - divider.x) - 8))}px`}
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
        {#each nodeViews as view (view.node.step)}
          {@const { node, status, state, isCurrent, isLocked, isSelected } = view}
          <li
            class="trail-node-item"
            style:left={`${node.xPct}%`}
            style:top={`${node.y}px`}
            style:--hit-diameter={`${view.hitDiameter}px`}
            style:--visual-diameter={`${view.discDiameter}px`}
          >
            <button
              use:trackActiveNode={isCurrent}
              type="button"
              class={[
                'trail-node',
                `is-${state}`,
                `tier-${node.tier}`,
                !isCurrent && status === 'stable' && 'is-stable',
                !isCurrent && status === 'review' && 'is-review',
                isSelected && 'is-selected',
                isCurrent && activeProgress > 0 && 'has-progress'
              ]}
              data-step={node.step}
              data-state={state}
              data-tier={node.tier}
              data-selected={isSelected ? 'true' : undefined}
              data-progress={isCurrent ? Math.round(activeProgress * 100) : undefined}
              aria-current={isCurrent ? 'step' : undefined}
              aria-label={view.ariaLabel}
              onfocus={isLocked ? () => onPreviewLocked?.(node.step) : undefined}
              onclick={() => onSelectStep(node.step)}
            >
              <span class="node-disc">
                {#if isCurrent}
                  {@render progressRing(view.discDiameter)}
                {/if}
                {@render nodeGlyph(node.chars, view.formattedChars)}
                {#if !isCurrent && !isLocked && status === 'stable'}
                  <span class="node-rim-badge is-stable" aria-hidden="true">
                    <Check size={10} strokeWidth={2.25} />
                  </span>
                {:else if !isCurrent && !isLocked && status === 'review'}
                  <span class="node-rim-badge is-review" aria-hidden="true">
                    <RotateCcw size={9} strokeWidth={2.25} />
                  </span>
                {/if}
              </span>
            </button>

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
              style:--label-dy={`${node.labelDyPx}px`}
              style:--live-dx={`${view.liveDx}px`}
              style:max-width={`${view.liveMaxPx}px`}
              aria-hidden="true"
            >
              <span class="trail-label-main">
                <span class="trail-label-head">
                  {#if isCurrent}
                    <span class="current-dot"></span>
                  {:else if isLocked}
                    <span class="trail-label-lock">
                      <LockKeyhole size={10.5} strokeWidth={1.85} />
                    </span>
                  {/if}
                  <span class="trail-label-step">{m.learn_path_lesson({ step: node.step })}</span>
                </span>
                <span class="trail-label-tail">
                  <span class="trail-label-sep">·</span>
                  {#if isCurrent}
                    <span class="trail-label-current">{m.learn_trail_current()}</span>
                  {:else}
                    <span class={['trail-label-char', view.isSmallPunct && 'is-small-punct']}
                      >{view.formattedChars}</span
                    >
                  {/if}
                </span>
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
    {/if}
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

  .trail-node:hover .node-disc {
    background-color: var(--bg-inset);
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
    border: 0;
    color: var(--text-primary);
  }

  .trail-node.is-current .node-glyph {
    font-weight: 700;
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
    border: 1.5px solid var(--border-control);
    color: var(--text-primary);
  }

  .trail-node.is-unlocked .node-glyph {
    font-weight: 700;
  }

  .trail-node.is-unlocked:hover .node-disc {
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

  .trail-label.side-right {
    text-align: left;
    align-items: flex-start;
  }

  .trail-label.side-left {
    text-align: right;
    align-items: flex-end;
  }

  .trail-label.anchor-right,
  .trail-label.anchor-left {
    top: 50%;
    transform: translateY(-50%);
  }

  .trail-label.anchor-right {
    left: calc(50% + var(--live-dx, 28px));
  }

  .trail-label.anchor-left {
    right: calc(50% + var(--live-dx, 28px));
  }

  .trail-label.anchor-top-right,
  .trail-label.anchor-bottom-right {
    left: calc(50% + var(--live-dx, 4px));
  }

  .trail-label.anchor-top-left,
  .trail-label.anchor-bottom-left {
    right: calc(50% + var(--live-dx, 4px));
  }

  .trail-label.anchor-top-right,
  .trail-label.anchor-top-left {
    bottom: calc(50% + var(--eff-dy));
  }

  .trail-label.anchor-bottom-right,
  .trail-label.anchor-bottom-left {
    top: calc(50% + var(--eff-dy));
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
