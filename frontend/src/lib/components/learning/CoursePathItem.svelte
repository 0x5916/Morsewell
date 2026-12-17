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
      {#if status === 'stable'}<Check size={18} />{:else if isCurrent}<Play
          size={18}
        />{:else if status === 'review'}<RotateCcw size={18} />{:else}<ChevronRight
          size={18}
        />{/if}
    </div>

    {@render details()}
  </button>
{:else}
  <div class="path-item is-locked">
    <div class="node-icon text-muted" aria-hidden="true">
      <LockKeyhole size={16} />
    </div>

    {@render details()}
  </div>
{/if}

<style>
  .path-item {
    display: flex;
    width: 100%;
    min-height: var(--answer-target-min);
    text-align: left;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) 0;
    background-color: transparent;
    border: 0;
    border-radius: var(--radius-sm);
    transition:
      background-color var(--transition-fast),
      border-color var(--transition-fast);
  }

  .is-interactive:hover {
    background-color: var(--bg-inset);
    border-color: var(--border-subtle);
  }

  .is-current {
    color: var(--text-primary);
  }

  .is-locked {
    background-color: var(--bg-base);
  }

  .node-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: var(--radius-xs);
    background-color: var(--bg-inset);
    flex-shrink: 0;
  }

  .status-stable {
    color: var(--learning-stable);
  }

  .status-current {
    background-color: var(--selection-bg);
    color: var(--learning-current);
  }

  .status-review {
    color: var(--learning-review);
  }

  .status-available,
  .status-legacy-unverified {
    color: var(--text-secondary);
  }

  .node-details {
    gap: 0.15rem;
  }

  .char-label {
    font-family: var(--font-mono);
    font-size: var(--text-lg);
    font-weight: 700;
    color: var(--text-primary);
  }

  .status-text {
    font-size: var(--text-xs);
  }

  .status-text-stable {
    color: var(--learning-stable);
  }

  .status-text-current {
    color: var(--text-primary);
    font-weight: 600;
  }

  .status-text-review {
    color: var(--learning-review);
  }

  .status-text-legacy-unverified {
    color: var(--text-muted);
  }
</style>
