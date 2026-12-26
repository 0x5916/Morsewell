<script lang="ts">
  import { DEFAULT_MASTERY_POLICY as policy, type CharacterMastery } from '../../training/v2/types';
  import { masteryRequirements } from './lesson-requirements';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import * as m from '#lib/paraglide/messages.js';

  let {
    unlockTitle,
    unlockCharacters = '',
    remainingMasteries,
    defaultOpen = false
  }: {
    unlockTitle: string;
    unlockCharacters?: string;
    remainingMasteries: CharacterMastery[];
    defaultOpen?: boolean;
  } = $props();

  const titleParts = $derived.by(() => {
    if (!unlockCharacters) return null;
    const index = unlockTitle.lastIndexOf(unlockCharacters);
    if (index === -1) return null;
    return {
      before: unlockTitle.slice(0, index),
      chars: unlockCharacters.split(', '),
      after: unlockTitle.slice(index + unlockCharacters.length)
    };
  });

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
    <span class="unlock-summary-title"
      >{#if titleParts}{titleParts.before}{#each titleParts.chars as ch, i (ch)}{i > 0
            ? ', '
            : ''}<span class="unlock-char">{ch}</span
          >{/each}{titleParts.after}{:else}{unlockTitle}{/if}</span
    >{#if summaryProgress}<span class="unlock-summary-meta" aria-hidden="true"
        >{summaryProgress}</span
      >{/if}
  </summary>
  <div class="unlock-checks-body">
    <ul class="grid gap-5 list-none m-0 p-0" role="list">
      {#each remainingMasteries as mastery (mastery.character)}
        <li class="mastery-character">
          <strong class="check-character type-lg text-primary">{mastery.character}</strong>
          <div class="grid gap-3 min-w-0 type-sm text-secondary">
            {#each masteryRequirements(mastery) as requirement (requirement.id)}
              <div class="mastery-check">
                <div class="check-values">
                  <span>{requirement.label}</span><strong
                    class={[
                      'check-value',
                      (requirement.id === 'attempts' || requirement.id === 'sessions') &&
                        'is-readout'
                    ]}>{requirement.value}</strong
                  >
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
    <p class="unlock-rule">
      {m.learn_unlock_checks_hint({
        count: policy.minAttemptsForStability,
        sessions: policy.minSessionsForStability,
        window: policy.rollingWindowSize,
        percent: Math.round(policy.targetAccuracy * 100),
        seconds: (policy.maxAutomaticLatencyMs / 1000).toLocaleString(getLocale())
      })}
    </p>
  </div>
</details>

<style>
  .unlock-checks {
    width: 100%;
    container-type: inline-size;
    background: transparent;
    border: 0;
    border-radius: 0;
  }
  .check-character {
    font-family: var(--font-mono);
    font-weight: 700;
  }
  .unlock-checks > summary {
    position: relative;
    width: fit-content;
    max-width: 100%;
    overflow-wrap: anywhere;
    hyphens: auto;
    min-height: var(--answer-target-min);
    padding-block: var(--space-2);
    padding-inline: calc(var(--space-2) + 1.15rem) var(--space-2);
    margin-inline: calc(-1 * var(--space-2));
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: var(--text-sm);
    font-weight: 500;
    line-height: var(--leading-snug);
    transition: background-color var(--transition-fast);
  }
  .unlock-checks > summary::before {
    position: absolute;
    inset-inline-start: calc(var(--space-2) + 0.1rem);
    top: calc(var(--space-2) + 0.36rem);
    margin: 0;
  }
  .unlock-checks > summary:hover {
    background: var(--bg-inset);
  }
  .unlock-summary-title {
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
    font-weight: 500;
  }
  .unlock-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 700;
  }
  .unlock-summary-meta {
    display: inline;
    max-width: 100%;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
    color: var(--text-muted);
  }
  .unlock-summary-meta::before {
    content: '·';
    margin-inline: 0.4rem;
  }
  @media (max-width: 599px) {
    .unlock-summary-meta {
      display: block;
      margin-top: 0.15rem;
    }
    .unlock-summary-meta::before {
      content: none;
    }
  }
  @container (width < 30rem) {
    .unlock-summary-meta {
      display: block;
      margin-top: 0.15rem;
    }
    .unlock-summary-meta::before {
      content: none;
    }
  }
  .unlock-checks[open] .unlock-summary-meta {
    opacity: 0.55;
  }
  .unlock-checks-body {
    max-width: 34rem;
    padding: var(--space-3) 0 var(--space-3) 1.35rem;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .unlock-rule {
    margin: var(--space-1) 0 0;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-muted);
    line-height: var(--leading-normal);
  }

  .mastery-character {
    display: grid;
    grid-template-columns: 1.75rem minmax(0, 1fr);
    gap: var(--space-3);
  }

  .mastery-check {
    container-type: inline-size;
  }

  .check-values {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.15rem var(--space-3);
    font-family: var(--font-ui);
    font-size: var(--text-xs);
    overflow-wrap: anywhere;
  }

  .check-value {
    color: var(--text-primary);
    font-family: var(--font-ui);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    margin-inline-start: auto;
    text-align: end;
  }

  .check-value.is-readout {
    font-family: var(--font-mono);
    font-size: 0.94em;
    white-space: nowrap;
  }

  .mastery-check progress {
    appearance: none;
    display: block;
    width: 100%;
    height: 4px;
    margin-top: 0.3rem;
    border: 0;
    border-radius: var(--radius-xs);
    background: var(--border);
    overflow: hidden;
  }

  .mastery-check progress::-webkit-progress-bar {
    background: var(--border);
  }

  .mastery-check progress::-webkit-progress-value {
    background: var(--text-secondary);
  }

  .mastery-check progress::-moz-progress-bar {
    background: var(--text-secondary);
  }
</style>
