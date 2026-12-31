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
    docked = true,
    actions
  }: {
    mode: ReturnType<typeof phoneKeyboard>;
    field?: HTMLInputElement | HTMLTextAreaElement | null;
    onEdit?: (value: string, source: KeySource) => void;
    lessonCharacters?: readonly string[];
    multiline?: boolean;
    disabled?: boolean;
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
    const keepFieldClear = () => {
      const target = field;
      if (!target || !mode.active || !target.isConnected) return;
      const overlap = target.getBoundingClientRect().bottom + 12 - node.getBoundingClientRect().top;
      if (overlap > 0) window.scrollBy({ top: overlap, behavior: 'instant' });
    };
    const measure = () => {
      frame = 0;
      root.style.setProperty('--training-dock-height', `${node.getBoundingClientRect().height}px`);
      // WebKit keeps the old scroll offset when the page gets shorter. Clamp it
      // first so fixed controls stay hit-testable and the field can be observed.
      const maxScroll = Math.max(0, root.scrollHeight - window.innerHeight);
      if (window.scrollY > maxScroll) window.scrollTo({ top: maxScroll, behavior: 'instant' });
      // The dock owns the bottom edge; after a height change (keyboard switch)
      // reflow the page and then keep the answer field above it.
      keepFieldClear();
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
    // Keep the field's place across the swap when the page can scroll that far.
    // trackDock corrects any remaining overlap once the new dock height lands.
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
  <div class="training-dock w-full flex flex-col gap-2" class:docked {@attach trackDock}>
    {#if actions}
      <div class="dock-actions flex flex-wrap gap-2">{@render actions()}</div>
    {/if}
    {#if controls}
      <div
        class="dock-bar flex flex-wrap items-center gap-y-1 gap-x-3 min-h-[44px]"
        class:reserved={disabled}
      >
        <button type="button" class="dock-switch" {disabled} onclick={switchMode}>
          <Keyboard size={16} aria-hidden="true" />
          <span class="switch-label grid text-start">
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
          {multiline}
          {disabled}
        />
      {/if}
    {/if}
  </div>
{:else if actions}
  <div class="dock-actions flex flex-wrap gap-2">{@render actions()}</div>
{/if}

<style>
  .training-dock.docked {
    position: fixed;
    z-index: 60;
    inset-inline: 0;
    bottom: var(--dock-inset, var(--ime-inset, 0px));
    gap: var(--space-1);
    /* Fixed chrome spacing: keys keep their size when reader text scaling grows. */
    padding: 8px env(safe-area-inset-right, 0px) calc(8px + env(safe-area-inset-bottom, 0px))
      env(safe-area-inset-left, 0px);
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-base);
    /* Reserve room for the question and answer field at enlarged text sizes. */
    max-height: min(100%, max(150px, calc(var(--visible-height, 100dvh) - 10rem)));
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
  .docked :is(.dock-bar, .dock-actions) {
    padding-inline: var(--space-2);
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
    .docked .dock-actions > :global(.btn-primary),
    .docked .dock-actions > :global(.btn-ghost) {
      flex-basis: 8rem;
      min-width: 0;
      padding: var(--space-1) var(--space-2);
      font-size: var(--text-sm);
    }
  }
  .dock-actions :global(kbd) {
    font: inherit;
    font-size: var(--text-xs);
    opacity: 0.8;
  }
  .dock-bar .dock-switch {
    margin-inline-start: auto;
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
  .switch-label span {
    grid-area: 1 / 1;
  }
  .reserved {
    visibility: hidden;
  }
  .dock-switch:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  .dock-switch:disabled {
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
