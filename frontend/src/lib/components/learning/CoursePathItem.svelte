<script lang="ts">
  import { LockKeyhole, Check, Play, RotateCcw, ChevronRight } from '@lucide/svelte';
  import * as m from '#lib/paraglide/messages.js';

  import type { CoursePathItemStatus } from '../../training/v2/course-guidance';

  interface Props {
    step: number;
    characters: string;
    status: CoursePathItemStatus;
    isCurrent: boolean;
    onSelect: () => void;
  }

  let { step, characters, status, isCurrent, onSelect }: Props = $props();

  let isInteractive = $derived(status !== 'locked');
  let characterLabel = $derived(
    step === 1 ? characters.split('').join(', ') : m.learn_lesson_adds({ characters })
  );
  const labels = {
    stable: m.learn_status_stable,
    current: m.learn_status_current,
    review: m.learn_status_review,
    available: m.learn_status_available,
    locked: m.learn_status_locked,
    'legacy-unverified': m.learn_status_unmeasured
  };
  const statusLabel = $derived(labels[status]());
</script>

{#snippet details()}
  <div class="node-details flex flex-col min-w-0">
    <div class="flex items-baseline flex-wrap gap-2">
      <span class="type-xs text-muted">{m.learn_path_lesson({ step })}</span>
      <span class="char-label">{characterLabel}</span>
    </div>
    <span class={isInteractive ? `status-text status-text-${status}` : 'sr-only'}
      >{statusLabel}</span
    >
  </div>
{/snippet}

{#if isInteractive}
  <button
    type="button"
    class="path-item is-interactive cursor-pointer"
    class:is-current={isCurrent}
    onclick={onSelect}
    aria-label={m.learn_path_lesson_label({
      step,
      characters: characterLabel,
      status: statusLabel
    })}
    aria-current={isCurrent ? 'step' : undefined}
  >
    <div class="node-icon status-{status}" aria-hidden="true">
      {#if status === 'stable'}<Check size={16} />{:else if isCurrent}<Play
          size={14}
          fill="currentColor"
        />{:else if status === 'review'}<RotateCcw size={15} />{:else}<ChevronRight
          size={16}
        />{/if}
    </div>

    {@render details()}
  </button>
{:else}
  <div class="path-item is-locked">
    <div class="node-icon text-muted" aria-hidden="true">
      <LockKeyhole size={15} />
    </div>

    {@render details()}
  </div>
{/if}

<style>
  .path-item {
    display: grid;
    grid-template-columns: 1.5rem minmax(0, 1fr);
    width: 100%;
    min-height: var(--answer-target-min);
    text-align: left;
    align-items: center;
    gap: 0.75rem;
    padding: 0.7rem 0.85rem;
    background-color: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    transition:
      background-color var(--transition-fast),
      border-color var(--transition-fast);
  }

  .is-interactive:hover {
    background-color: var(--bg-surface);
    border-color: var(--border-card);
  }

  /* Matte tonal highlight for Current lesson — zero accent stripe */
  .is-current {
    background-color: var(--bg-surface);
    border-color: var(--border-control);
    color: var(--text-primary);
  }

  .is-current:hover {
    border-color: var(--border-control-hover);
  }

  .node-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .status-stable {
    color: var(--learning-stable);
  }

  .status-current {
    color: var(--text-primary);
  }

  .status-review {
    color: var(--learning-review);
  }

  .status-available,
  .status-legacy-unverified {
    color: var(--text-secondary);
  }

  .node-details {
    gap: 0.1rem;
  }

  .char-label {
    font-family: var(--font-mono);
    font-size: var(--text-base);
    font-weight: 700;
    color: var(--text-primary);
  }

  .is-locked .char-label {
    color: var(--text-secondary);
    font-weight: 600;
  }

  .status-text {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  .status-text-stable {
    color: var(--learning-stable);
  }

  .status-text-current {
    color: var(--text-primary);
    font-weight: 500;
  }

  .status-text-review {
    color: var(--learning-review);
  }

  .status-text-legacy-unverified {
    color: var(--text-muted);
  }
</style>
