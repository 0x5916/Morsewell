<script lang="ts">
  import { RotateCcw } from '@lucide/svelte';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    onReplay: () => void;
    describedBy?: string;
    disabled?: boolean;
  }

  let { onReplay, describedBy, disabled = false }: Props = $props();
  const label = $derived(m.lesson_replay_sound());
</script>

<!-- Icon-only replay control: a 44 px target with a quiet resting state. -->
<button
  type="button"
  class="replay-button"
  aria-label={label}
  aria-describedby={describedBy}
  aria-keyshortcuts="Space"
  data-tooltip={label}
  {disabled}
  onclick={onReplay}
>
  <RotateCcw size={22} aria-hidden="true" />
</button>

<style>
  .replay-button {
    position: relative;
    display: inline-grid;
    place-items: center;
    width: min(var(--answer-target-min), 48px);
    height: min(var(--answer-target-min), 48px);
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      color var(--transition-fast),
      background-color var(--transition-fast);
  }
  .replay-button:hover:not(:disabled) {
    background: var(--bg-inset);
    color: var(--text-primary);
  }
  .replay-button:active:not(:disabled) {
    background: var(--selection-bg);
    color: var(--accent);
  }
  .replay-button:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  .replay-button:disabled {
    color: var(--text-muted);
    cursor: wait;
  }
  .replay-button::after {
    content: attr(data-tooltip);
    position: absolute;
    left: 50%;
    top: calc(100% + 6px);
    z-index: 70;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-xs);
    background: var(--text-primary);
    box-shadow: var(--shadow-menu);
    color: var(--bg-surface);
    font: 500 var(--text-xs) / 1.3 var(--font-ui);
    white-space: nowrap;
    opacity: 0;
    transform: translate(-50%, -2px);
    transition:
      opacity var(--transition-fast),
      transform var(--transition-fast);
    pointer-events: none;
  }
  .replay-button:hover::after,
  .replay-button:focus-visible::after {
    opacity: 1;
    transform: translate(-50%, 0);
  }
  @media (prefers-reduced-motion: reduce) {
    .replay-button::after {
      transform: translateX(-50%);
      transition: none;
    }
  }
</style>
