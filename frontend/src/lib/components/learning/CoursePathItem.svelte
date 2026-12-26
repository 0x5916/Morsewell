<script lang="ts">
  import { LockKeyhole, Check, Play, RotateCcw, ChevronRight } from '@lucide/svelte';
  import * as m from '#lib/paraglide/messages.js';

  import type { CoursePathItemStatus } from '../../training/v2/course-guidance';

  interface Props {
    step: number;
    characters: string;
    status: CoursePathItemStatus;
    isCurrent: boolean;
    isFirst?: boolean;
    isLast?: boolean;
    topRailActive?: boolean;
    bottomRailActive?: boolean;
    onSelect: () => void;
  }

  let {
    step,
    characters,
    status,
    isCurrent,
    isFirst = false,
    isLast = false,
    topRailActive = false,
    bottomRailActive = false,
    onSelect
  }: Props = $props();

  const CHAR_TOKEN = '\u0000';
  let isInteractive = $derived(status !== 'locked');
  let lessonChars = $derived(characters.split(''));
  let characterLabel = $derived(
    step === 1 ? lessonChars.join(', ') : m.learn_lesson_adds({ characters })
  );
  let addsParts = $derived.by(() => {
    if (step === 1) return null;
    const template = m.learn_lesson_adds({ characters: CHAR_TOKEN });
    const index = template.indexOf(CHAR_TOKEN);
    if (index === -1) return { before: template, after: '' };
    return {
      before: template.slice(0, index),
      after: template.slice(index + CHAR_TOKEN.length)
    };
  });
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
    <div class="lesson-row-title">
      <span class={['step-label', isCurrent ? 'is-current-label' : '']}
        >{m.learn_path_lesson({ step })}</span
      ><span class="row-sep" aria-hidden="true">·</span>{#if addsParts}<span class="adds-copy"
          >{addsParts.before}{#each lessonChars as ch, i (ch)}{i > 0 ? ', ' : ''}<span
              class="char-glyph">{ch}</span
            >{/each}{addsParts.after}</span
        >{:else}<span class="adds-copy"
          >{#each lessonChars as ch, i (ch)}{i > 0 ? ', ' : ''}<span class="char-glyph">{ch}</span
            >{/each}</span
        >{/if}
    </div>
    <span class={isInteractive ? `status-text status-text-${status}` : 'sr-only'}
      >{statusLabel}</span
    >
  </div>
{/snippet}

{#snippet track()}
  <span class="node-track" aria-hidden="true">
    <span class={['rail-seg', isFirst && 'is-hidden', topRailActive && 'is-active']}></span>
    <span class={['node-icon', isInteractive ? `status-${status}` : 'text-muted']}>
      {#if !isInteractive}<LockKeyhole size={15} />{:else if status === 'stable'}<Check
          size={16}
        />{:else if isCurrent}<Play size={16} />{:else if status === 'review'}<RotateCcw
          size={15}
        />{:else}<ChevronRight size={16} />{/if}
    </span>
    <span class={['rail-seg', isLast && 'is-hidden', bottomRailActive && 'is-active']}></span>
  </span>
{/snippet}

{#if isInteractive}
  <button
    type="button"
    class={['path-item', 'is-interactive', 'cursor-pointer', isCurrent && 'is-current']}
    onclick={onSelect}
    aria-label={m.learn_path_lesson_label({
      step,
      characters: characterLabel,
      status: statusLabel
    })}
    aria-current={isCurrent ? 'step' : undefined}
  >
    {@render track()}
    {@render details()}
  </button>
{:else}
  <div class="path-item is-locked">
    {@render track()}
    {@render details()}
  </div>
{/if}

<style>
  .path-item {
    display: grid;
    grid-template-columns: 1.5rem minmax(0, 1fr);
    width: calc(100% + 2 * var(--space-2));
    margin-inline: calc(-1 * var(--space-2));
    min-height: var(--answer-target-min);
    text-align: left;
    align-items: stretch;
    gap: 0.75rem;
    padding: 0 var(--space-2);
    background-color: transparent;
    border: 0;
    border-radius: var(--radius-sm);
    transition: background-color var(--transition-fast);
  }

  .is-interactive:hover {
    background-color: var(--bg-inset);
  }

  .is-current {
    color: var(--text-primary);
  }

  .node-track {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 1.5rem;
    flex-shrink: 0;
  }

  .rail-seg {
    flex: 1 1 auto;
    width: 1px;
    min-height: 0.35rem;
    background-color: var(--border-card);
  }

  .rail-seg.is-active {
    background-color: color-mix(in oklab, var(--accent) 55%, var(--border-card));
  }

  .rail-seg.is-hidden {
    background-color: transparent;
  }

  .node-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.5rem;
    height: 1.5rem;
    margin-block: 2px;
    flex-shrink: 0;
  }

  .status-stable {
    color: var(--learning-stable);
  }

  .status-current {
    color: var(--accent);
  }

  .status-review {
    color: var(--learning-review);
  }

  .status-available,
  .status-legacy-unverified {
    color: var(--text-secondary);
  }

  .node-details {
    align-self: center;
    padding-block: 0.5rem;
    gap: 0.1rem;
  }

  .lesson-row-title {
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-sm);
    line-height: var(--leading-snug);
    color: var(--text-secondary);
  }

  .step-label {
    font-weight: 500;
    color: var(--text-secondary);
  }

  .is-current-label {
    color: var(--text-primary);
    font-weight: 600;
  }

  .row-sep {
    margin-inline: 0.35em;
    color: var(--text-muted);
  }

  .adds-copy {
    color: var(--text-secondary);
    font-weight: 400;
  }

  .char-glyph {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 700;
    color: var(--text-primary);
  }

  .is-locked .step-label,
  .is-locked .adds-copy {
    color: var(--text-muted);
    font-weight: 400;
  }

  .is-locked .char-glyph {
    color: var(--text-secondary);
    font-weight: 600;
  }

  .status-text {
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  .status-text-stable {
    color: var(--learning-stable);
  }

  .status-text-current {
    color: var(--accent);
    font-weight: 500;
  }

  .status-text-review {
    color: var(--learning-review);
  }

  .status-text-legacy-unverified {
    color: var(--text-muted);
  }
</style>
