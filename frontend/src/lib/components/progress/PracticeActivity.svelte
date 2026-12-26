<script lang="ts">
  import InfoTip from '#lib/components/InfoTip.svelte';
  import { accuracyClass, formatPercent } from '#lib/format.ts';
  import * as m from '#lib/paraglide/messages.js';

  let {
    progressPage = false,
    sessionCount,
    guidedSessionCount,
    practiceSessionCount,
    legacySessionCount = 0,
    totalMinutes,
    accuracyPercent,
    timedSessionCount,
    scored7DayAnswers = null
  }: {
    progressPage?: boolean;
    sessionCount: number;
    guidedSessionCount: number;
    practiceSessionCount: number;
    legacySessionCount?: number;
    totalMinutes: number | null;
    accuracyPercent: number | null;
    timedSessionCount: number;
    scored7DayAnswers?: { correct: number; total: number } | null;
  } = $props();
</script>

<div
  class="activity-ledger-card"
  class:progress-page={progressPage}
  role="region"
  aria-label={m.progress_activity_label()}
>
  <div class="ledger-head flex flex-wrap items-baseline justify-between gap-3 wrap-anywhere">
    <h2 class="ledger-title m-0 type-lg font-semibold text-primary">
      {m.progress_activity_title()}
    </h2>
    <span class="ledger-period type-xs text-muted max-w-full">{m.progress_activity_period()}</span>
  </div>
  <div class="ledger-metrics">
    <div class="metric-block session-metric">
      <div class="metric-label session-label">
        <span class="session-label-text">{m.progress_sessions()}</span>
        <span class="session-tip">
          <InfoTip
            label={m.common_tip_label({ topic: m.progress_sessions() })}
            text={m.progress_session_breakdown({
              guided: guidedSessionCount,
              practice: practiceSessionCount
            })}
          />
        </span>
      </div>
      <span class="metric-val font-mono font-bold text-primary">{sessionCount}</span>
      <span class="metric-sub">
        {m.progress_activity_guided_practice({
          guided: guidedSessionCount,
          practice: practiceSessionCount
        })}
      </span>
    </div>
    <div class="metric-block">
      <span class="metric-label">{m.progress_time()}</span>
      <span
        class="metric-val font-mono font-bold text-primary"
        class:is-unmeasured={totalMinutes === null}
        >{totalMinutes === null
          ? m.progress_unmeasured()
          : m.progress_minutes({ minutes: totalMinutes })}</span
      >
      <span class="metric-sub">
        {#if timedSessionCount > 0}
          {timedSessionCount === 1
            ? m.progress_timed_sessions_one()
            : m.progress_timed_sessions({ count: timedSessionCount })}
        {/if}
      </span>
    </div>
    <div class="metric-block">
      <span class="metric-label">
        <span>{m.progress_accuracy()}</span><InfoTip
          label={m.common_tip_label({ topic: m.progress_accuracy() })}
          text={m.progress_accuracy_hint()}
        /></span
      >
      <div
        class={`accuracy-measure ${accuracyPercent === null ? '' : accuracyClass(accuracyPercent / 100)}`}
      >
        <span
          class="metric-val font-mono font-bold text-primary"
          class:is-unmeasured={accuracyPercent === null}
          >{accuracyPercent === null
            ? m.progress_unmeasured()
            : formatPercent(accuracyPercent / 100)}</span
        >
      </div>
      <span class="metric-sub">
        {#if scored7DayAnswers && scored7DayAnswers.total > 0}
          {m.progress_scored_answers_sub(scored7DayAnswers)}
        {/if}
      </span>
    </div>
  </div>
  {#if legacySessionCount > 0}
    <p class="m-0 type-xs text-muted">
      {m.progress_legacy_sessions({ count: legacySessionCount })}
    </p>
  {/if}
  {#if timedSessionCount < sessionCount}
    <p class="m-0 type-xs text-muted">
      {m.progress_recorded_time_hint({ count: timedSessionCount })}
    </p>
  {/if}
</div>

<style>
  .activity-ledger-card.progress-page {
    max-width: none;
    padding: 0;
    background: transparent;
    border: 0;
    border-radius: 0;
  }
  .progress-page .ledger-head {
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .progress-page .metric-block {
    justify-items: start;
    text-align: start;
  }
  .progress-page .metric-label {
    justify-content: flex-start;
    gap: 0;
    --tip-trigger-justify: flex-start;
    --tip-trigger-padding-start: 6px;
  }
  .progress-page .session-label {
    display: flex;
  }

  .activity-ledger-card {
    container: activity / inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    width: 100%;
    max-width: var(--max-width-narrow);
  }

  .ledger-metrics {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.3rem var(--space-6);
    padding: 0;
  }

  .metric-block {
    display: grid;
    grid-row: span 3;
    grid-template-rows: subgrid;
    justify-items: start;
    align-items: start;
    gap: 0.25rem;
    text-align: start;
    min-width: 0;
  }

  .metric-label {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    min-height: 2.75rem;
    gap: 0.15rem;
    font-size: var(--text-xs);
    color: var(--text-muted);
    font-weight: 500;
    letter-spacing: normal;
    text-transform: none;
    line-height: 1.3;
    align-self: end;
    overflow-wrap: normal;
    hyphens: none;
    --tip-trigger-size: 44px;
    --tip-trigger-justify: flex-start;
    --tip-trigger-padding-start: 4px;
  }

  .session-label {
    display: flex;
    align-items: center;
    width: 100%;
  }

  .session-label-text {
    min-width: 0;
  }

  .session-tip {
    display: inline-flex;
  }

  .metric-val {
    font-size: 2.25rem;
    line-height: 1.1;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .metric-val.is-unmeasured {
    display: inline-flex;
    align-items: center;
    min-height: calc(2.25rem * 1.1);
    font-family: var(--font-ui);
    font-size: var(--text-base);
    line-height: var(--leading-snug);
    font-weight: 500;
    letter-spacing: normal;
    color: var(--text-muted);
    white-space: normal;
  }

  .metric-sub {
    font-size: var(--text-xs);
    color: var(--text-secondary);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
  }

  .accuracy-measure {
    display: inline-flex;
    align-items: baseline;
  }

  .accuracy-measure.acc-good {
    --accuracy-color: var(--status-good);
  }

  .accuracy-measure.acc-ok {
    --accuracy-color: var(--status-ok);
  }

  .accuracy-measure.acc-bad {
    --accuracy-color: var(--status-bad);
  }

  .accuracy-measure .metric-val {
    color: var(--accuracy-color, var(--text-muted));
  }

  @media (max-width: 599px) {
    .ledger-metrics {
      grid-template-columns: 1fr;
      gap: 0;
    }
    .metric-block {
      grid-row: auto;
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-rows: auto auto;
      column-gap: var(--space-4);
      row-gap: 0.15rem;
      align-items: center;
      padding-block: var(--space-3);
      border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    }
    .metric-block:first-child {
      padding-top: 0;
      border-top: 0;
    }
    .metric-block:last-child {
      padding-bottom: 0;
    }
    .metric-label {
      grid-column: 1;
      grid-row: 1;
      min-height: 0;
      align-self: end;
      --tip-trigger-size: 44px;
      --tip-trigger-padding-start: 4px;
    }
    .metric-label :global(.tip-trigger) {
      margin-block: -0.5rem;
    }
    .metric-sub {
      grid-column: 1;
      grid-row: 2;
      align-self: start;
    }
    .metric-block > .metric-val,
    .metric-block > .accuracy-measure {
      grid-column: 2;
      grid-row: 1 / span 2;
      justify-self: end;
      align-self: center;
      text-align: end;
    }
    .metric-val {
      font-size: 1.75rem;
    }
    .metric-val.is-unmeasured {
      min-height: 0;
      font-size: var(--text-sm);
    }
  }

  @container activity (width < 18rem) {
    .ledger-metrics {
      grid-template-columns: 1fr;
      gap: var(--space-4);
    }
    .metric-block {
      grid-row: auto;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto;
      gap: 0.2rem;
      padding-block: 0;
      border-top: 0;
    }
    .metric-label {
      grid-column: 1;
      grid-row: auto;
      min-height: 0;
      align-items: center;
      flex-wrap: wrap;
      overflow-wrap: anywhere;
    }
    .metric-label :global(.tip-trigger) {
      margin-block: 0;
    }
    .metric-sub {
      grid-column: 1;
      grid-row: auto;
    }
    .metric-block > .metric-val,
    .metric-block > .accuracy-measure {
      grid-column: 1;
      grid-row: auto;
      justify-self: start;
      text-align: start;
    }
    .metric-val {
      font-size: 1.5rem;
    }
    .metric-val.is-unmeasured {
      min-height: 0;
      font-size: var(--text-sm);
    }
  }
</style>
