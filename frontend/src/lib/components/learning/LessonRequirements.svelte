<script lang="ts">
  import { DEFAULT_MASTERY_POLICY as policy, type CharacterMastery } from '../../training/v2/types';
  import { masteryRequirements } from './lesson-requirements';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import * as m from '#lib/paraglide/messages.js';

  let {
    unlockTitle,
    remainingMasteries,
    defaultOpen = false
  }: {
    unlockTitle: string;
    remainingMasteries: CharacterMastery[];
    defaultOpen?: boolean;
  } = $props();

  const summaryProgress = $derived(
    remainingMasteries
      .map(
        (item) =>
          `${item.character} ${Math.min(item.totalAttempts, policy.minAttemptsForStability)}/${policy.minAttemptsForStability}`
      )
      .join(' · ')
  );
</script>

<details open={defaultOpen} class="unlock-checks text-start">
  <summary class="training-disclosure">
    <span class="unlock-summary-title">{unlockTitle}</span>
    {#if summaryProgress}
      <span class="unlock-summary-meta" aria-hidden="true">· {summaryProgress}</span>
    {/if}
  </summary>
  <ul class="grid gap-6 list-none m-0 p-0" role="list">
    {#each remainingMasteries as mastery (mastery.character)}
      <li class="mastery-character">
        <strong class="check-character type-xl text-primary">{mastery.character}</strong>
        <div class="grid gap-3 min-w-0 type-sm text-secondary">
          {#each masteryRequirements(mastery) as requirement (requirement.id)}
            <div class="mastery-check">
              <div class="check-values">
                <span>{requirement.label}</span><strong>{requirement.value}</strong>
              </div>
              {#if requirement.current !== undefined && requirement.target !== undefined}
                <progress aria-hidden="true" value={requirement.current} max={requirement.target}
                ></progress>
              {/if}
            </div>
          {/each}
        </div>
      </li>
    {/each}
  </ul>
  <details class="calculation">
    <summary class="training-disclosure">{m.learn_unlock_calculation()}</summary>
    <p class="mb-4 type-sm text-secondary">
      {m.learn_unlock_checks_hint({
        count: policy.minAttemptsForStability,
        sessions: policy.minSessionsForStability,
        window: policy.rollingWindowSize,
        percent: Math.round(policy.targetAccuracy * 100),
        seconds: (policy.maxAutomaticLatencyMs / 1000).toLocaleString(getLocale())
      })}
    </p>
  </details>
</details>

<style>
  .unlock-checks {
    margin-top: var(--space-4);
    padding-top: var(--space-3);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
  }
  .check-character {
    font-family: var(--font-mono);
    font-weight: 700;
  }
  .unlock-checks summary {
    min-height: var(--answer-target-min);
    padding-block: var(--space-3);
    color: var(--text-secondary);
    font-size: var(--text-sm);
    font-weight: 500;
  }
  .unlock-summary-meta {
    margin-inline-start: var(--space-2);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
  }
  .unlock-checks[open] > summary {
    margin-bottom: var(--space-3);
    color: var(--text-primary);
  }

  .calculation {
    margin-top: var(--space-3);
  }

  .mastery-character {
    display: grid;
    grid-template-columns: 2rem minmax(0, 1fr);
    gap: var(--space-3);
  }

  .mastery-check {
    container-type: inline-size;
  }

  .check-values {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: baseline;
    gap: var(--space-1) var(--space-4);
    overflow-wrap: anywhere;
  }

  .check-values strong {
    color: var(--text-primary);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    text-align: end;
    white-space: nowrap;
  }

  @container (width < 26rem) {
    .check-values {
      grid-template-columns: minmax(0, 1fr);
    }

    .check-values strong {
      text-align: start;
      white-space: normal;
    }
  }

  .mastery-check progress {
    appearance: none;
    display: block;
    width: 100%;
    height: var(--space-1);
    margin-top: var(--space-2);
    border: 0;
    background: var(--border);
  }

  .mastery-check progress::-webkit-progress-bar {
    background: var(--border);
  }

  .mastery-check progress::-webkit-progress-value {
    background: var(--accent);
  }

  .mastery-check progress::-moz-progress-bar {
    background: var(--accent);
  }
</style>
