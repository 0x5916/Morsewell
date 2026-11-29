<script lang="ts">
  import { Keyboard } from '@lucide/svelte';
  import { flushSync, type Snippet } from 'svelte';
  import TrainingKeyboard from './TrainingKeyboard.svelte';
  import type { phoneKeyboard } from './phone-keyboard.svelte';
  import { trackVisibleViewport } from './visible-viewport';
  import * as m from '#lib/paraglide/messages.js';

  type KeySource = 'keyboard' | 'full-alphabet' | 'touch';

  let {
    mode,
    field,
    onEdit,
    lessonCharacters,
    multiline = false,
    disabled = false,
    controls = false,
    lessonFilter = false,
    docked = true,
    actions
  }: {
    mode: ReturnType<typeof phoneKeyboard>;
    field?: HTMLInputElement | HTMLTextAreaElement | null;
    onEdit?: (value: string, source: KeySource) => void;
    lessonCharacters?: readonly string[];
    multiline?: boolean;
    disabled?: boolean;
    /** Offer the stored "Lesson keys only" preference as a visible filter. */
    lessonFilter?: boolean;
    /** Show the keyboard-switch row and the on-screen deck. */
    controls?: boolean;
    /** Pin the tray above the keyboard; false keeps the actions in normal flow. */
    docked?: boolean;
    actions?: Snippet;
  } = $props();

  const isDocked = $derived(mode.available && docked);

  /** Reserve page space for the dock and keep the visible-viewport metrics fresh. */
  function trackDock(node: HTMLElement) {
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      frame = 0;
      root.style.setProperty('--training-dock-height', `${node.getBoundingClientRect().height}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    measure();
    const stopViewport = trackVisibleViewport(node);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      stopViewport?.();
      root.style.removeProperty('--training-dock-height');
    };
  }

  function switchMode(event: MouseEvent) {
    if (disabled) return;
    const start = field?.selectionStart;
    const end = field?.selectionEnd;
    const topBefore = field?.getBoundingClientRect().top;
    field?.blur();
    flushSync(() => mode.switchMode());
    field?.focus({ preventScroll: true });
    if (start != null && end != null) field?.setSelectionRange(start, end);
    if (event.detail) field?.focus({ preventScroll: true });
    // A different keyboard changes the dock height; keep the field at the same
    // place in the visual viewport instead of letting the page scroll clamp move it.
    if (topBefore !== undefined) {
      requestAnimationFrame(() => {
        if (!field) return;
        const delta = field.getBoundingClientRect().top - topBefore;
        if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: 'instant' });
      });
    }
  }
</script>

{#if isDocked}
  <div class="training-dock" class:docked {@attach trackDock}>
    {#if actions}
      <div class="dock-actions">{@render actions()}</div>
    {/if}
    {#if controls}
      <div class="dock-bar" class:reserved={disabled}>
        {#if lessonCharacters && lessonFilter && mode.active}
          <label class="lesson-filter" inert={disabled}>
            <input type="checkbox" bind:checked={mode.lessonKeysOnly} {disabled} />
            {m.training_lesson_keys_only()}
          </label>
        {/if}
        <button type="button" class="dock-switch" {disabled} onclick={switchMode}>
          <Keyboard size={16} aria-hidden="true" />
          <span class="switch-label">
            <span class:reserved={disabled || !mode.active}>{m.training_use_system()}</span>
            <span class:reserved={disabled || mode.active}>{m.training_use_app()}</span>
          </span>
        </button>
      </div>
      {#if field && mode.active}
        <TrainingKeyboard
          {mode}
          {field}
          onEdit={onEdit ?? (() => {})}
          {lessonCharacters}
          restrictToLesson={lessonCharacters ? (lessonFilter ? mode.lessonKeysOnly : true) : false}
          {multiline}
          {disabled}
        />
      {/if}
    {/if}
  </div>
{:else if actions}
  <div class="dock-actions flow">{@render actions()}</div>
{/if}

<style>
  .training-dock {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .training-dock.docked {
    position: fixed;
    z-index: 60;
    inset-inline: 0;
    bottom: var(--dock-inset, var(--ime-inset, 0px));
    gap: var(--space-1);
    /* Fixed chrome spacing: keys keep their size when reader text scaling grows. */
    padding: 8px max(8px, env(safe-area-inset-left, 0px))
      calc(8px + env(safe-area-inset-bottom, 0px)) max(8px, env(safe-area-inset-right, 0px));
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-base);
    /* Reserve room for the question and answer field at enlarged text sizes. */
    max-height: min(100%, max(150px, calc(var(--visible-height, 100dvh) - 10rem - 9svh)));
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  .training-dock.docked::-webkit-scrollbar {
    display: none;
  }
  .docked > :global(*) {
    width: 100%;
    max-width: var(--session-max-width, 42rem);
    margin-inline: auto;
  }
  .dock-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .dock-actions > :global(.btn-primary),
  .dock-actions > :global(.btn-ghost) {
    flex: 1 1 min(100%, 10rem);
    width: auto;
    min-height: 48px;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-base);
    line-height: var(--leading-snug);
    white-space: normal;
    overflow-wrap: anywhere;
    text-wrap: balance;
  }
  /* A lone primary action spans the tray; paired actions share the row. */
  .dock-actions > :global(:only-child) {
    flex-basis: 100%;
  }
  @media (max-width: 379px) {
    .dock-actions > :global(.btn-primary),
    .dock-actions > :global(.btn-ghost) {
      flex-basis: 100%;
    }
  }
  .dock-actions :global(kbd) {
    font: inherit;
    font-size: var(--text-xs);
    opacity: 0.8;
  }
  .dock-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-3);
    min-height: 44px;
  }
  .dock-bar .dock-switch {
    margin-inline-start: auto;
  }
  .lesson-filter {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 44px;
    font-size: var(--text-sm);
    color: var(--text-secondary);
    cursor: pointer;
  }
  .lesson-filter input {
    accent-color: var(--accent);
  }
  .dock-switch {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: 44px;
    padding: 0 var(--space-1);
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }
  .dock-switch :global(svg) {
    flex: none;
  }
  .switch-label {
    display: grid;
    text-align: start;
  }
  .switch-label span {
    grid-area: 1 / 1;
  }
  .reserved {
    visibility: hidden;
  }
  .dock-switch:focus-visible,
  .lesson-filter input:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  .dock-switch:disabled,
  .lesson-filter[inert] {
    cursor: default;
    color: var(--text-muted);
  }
  @media (hover: hover) and (pointer: fine) {
    .dock-switch:hover:not(:disabled) {
      color: var(--text-primary);
    }
  }
  @media (max-width: 359px) {
    .dock-switch :global(svg) {
      display: none;
    }
    .dock-bar {
      gap: var(--space-1) var(--space-2);
    }
  }
</style>
