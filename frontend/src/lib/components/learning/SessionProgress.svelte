<script lang="ts">
  import * as m from '#lib/paraglide/messages.js';
  interface Props {
    phaseLabel?: string;
    current: number;
    total: number;
  }

  let { phaseLabel, current = 1, total = 1 }: Props = $props();

  let totalCount = $derived(Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0);
  let currentCount = $derived(
    Number.isFinite(current) ? Math.min(totalCount, Math.max(0, Math.trunc(current))) : 0
  );
  let percent = $derived(totalCount > 0 ? Math.round((currentCount / totalCount) * 100) : 0);
</script>

<div class="w-full">
  {#if phaseLabel}<span class="phase-label block mb-1 text-secondary type-xs">{phaseLabel}</span
    >{/if}
  <div
    class="session-progress flex items-center gap-3 min-w-[8rem]"
    role="progressbar"
    aria-valuenow={percent}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-label={totalCount > 0
      ? m.lesson_progress_label({ current: currentCount, total: totalCount })
      : m.lesson_progress_empty()}
  >
    <div class="progress-bar-track">
      <div class="progress-bar-fill" style:width={`${percent}%`}></div>
    </div>
    <div class="progress-readout font-mono type-xs text-muted tabular-nums whitespace-nowrap">
      <span class="text-primary font-semibold">{currentCount}</span>
      <span class="progress-divider">/</span>
      <span class="progress-total">{totalCount}</span>
    </div>
  </div>
</div>

<style>
  .progress-bar-track {
    flex: 1;
    height: 4px;
    background-color: var(--progress-track);
    border-radius: var(--radius-xs);
    overflow: hidden;
  }

  .progress-bar-fill {
    height: 100%;
    background-color: var(--progress-fill);
    transition: width var(--transition-base) var(--ease-smooth);
  }

  .progress-divider {
    margin: 0 0.15rem;
    opacity: 0.6;
  }

  @media (prefers-reduced-motion: reduce) {
    .progress-bar-fill {
      transition: none;
    }
  }
</style>
