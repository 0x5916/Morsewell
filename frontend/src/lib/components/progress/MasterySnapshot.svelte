<script lang="ts">
  import { ArrowRight } from '@lucide/svelte';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import { formatPercent } from '#lib/format.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { DEFAULT_MASTERY_POLICY as policy, type CharacterMastery } from '../../training/v2/types';
  import { buildMasterySnapshot, type OverviewMasteryTile } from './mastery-snapshot';
  import * as m from '#lib/paraglide/messages.js';

  let {
    masteryMap,
    unlockedStep
  }: {
    masteryMap: ReadonlyMap<string, CharacterMastery>;
    unlockedStep: number;
  } = $props();

  const snapshot = $derived(buildMasterySnapshot(masteryMap, unlockedStep));

  const summaryLine = $derived(
    snapshot.reviewCount > 0
      ? m.progress_mastery_summary_review({
          mastered: snapshot.masteredCount,
          review: snapshot.reviewCount,
          inProgress: snapshot.inProgressCount,
          upcoming: snapshot.upcomingCount
        })
      : m.progress_mastery_summary({
          mastered: snapshot.masteredCount,
          inProgress: snapshot.inProgressCount,
          upcoming: snapshot.upcomingCount
        })
  );

  function tileStatusLabel(status: OverviewMasteryTile['status']): string {
    switch (status) {
      case 'mastered':
        return m.progress_mastery_mastered();
      case 'review':
        return m.progress_mastery_review();
      default:
        return m.progress_mastery_in_progress();
    }
  }

  function tileStatLine(tile: OverviewMasteryTile): string {
    if (tile.totalAttempts <= 0) {
      return m.progress_tile_zero_answers({ required: policy.minAttemptsForStability });
    }
    const parts = [
      formatPercent(tile.rollingAccuracy),
      `${Math.min(tile.totalAttempts, policy.minAttemptsForStability)}/${policy.minAttemptsForStability}`
    ];
    if (tile.medianLatencyMs !== null) {
      const seconds = (tile.medianLatencyMs / 1000).toLocaleString(getLocale(), {
        maximumFractionDigits: 1,
        minimumFractionDigits: 1
      });
      parts.push(m.lesson_result_seconds({ seconds }));
    }
    return parts.join(' · ');
  }
</script>

<section class="mastery-snapshot" aria-labelledby="mastery-snapshot-heading">
  <div class="section-row-head">
    <div>
      <h2 id="mastery-snapshot-heading">{m.progress_mastery_snapshot_title()}</h2>
      <p class="section-row-meta">{summaryLine}</p>
    </div>
    <a class="link-quiet" href={localizedHref('/morse/progress?view=characters')}>
      <span>{m.progress_view_all_characters()}</span>
      <ArrowRight size={15} aria-hidden="true" />
    </a>
  </div>

  <div class="mastery-tiles-grid">
    {#each snapshot.tiles as tile (tile.character)}
      <a class="mastery-tile" href={localizedHref('/morse/progress?view=characters')}>
        <div class="mastery-tile-top">
          <span class="mastery-glyph">{tile.character}</span>
          <span
            class={[
              'mastery-status',
              tile.status === 'mastered' && 'mastery-status--good',
              tile.status === 'review' && 'mastery-status--review'
            ]}
          >
            {tileStatusLabel(tile.status)}
          </span>
        </div>
        <span class="mastery-tile-stat">{tileStatLine(tile)}</span>
      </a>
    {/each}
  </div>

  {#if snapshot.upcomingPreview.length > 0}
    <p class="upcoming-line">
      <span>{m.progress_upcoming_next()}</span><span class="upcoming-letters"
        >{snapshot.upcomingPreview.join(' ')}</span
      >{#if snapshot.upcomingRemainder > 0}<span>
          · {m.progress_upcoming_more({ count: snapshot.upcomingRemainder })}</span
        >{/if}
    </p>
  {/if}
</section>

<style>
  .mastery-snapshot {
    margin-top: var(--space-4);
    padding-top: var(--space-8);
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }

  .section-row-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
  }

  .section-row-head h2 {
    margin: 0;
    font-size: var(--text-lg);
    font-weight: 600;
    color: var(--text-primary);
  }

  .section-row-meta {
    margin: 0.15rem 0 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }

  .mastery-tiles-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-4);
  }

  .mastery-tile {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: 1.15rem 1.25rem;
    background: var(--bg-surface);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-md);
    text-decoration: none;
    color: inherit;
    min-width: 0;
    transition:
      border-color var(--transition-fast),
      background-color var(--transition-fast),
      transform var(--transition-fast);
  }

  .mastery-tile:hover {
    border-color: var(--border-control);
    background: color-mix(in oklab, var(--bg-surface) 92%, var(--bg-inset));
  }

  .mastery-tile:active {
    transform: scale(0.99);
  }

  .mastery-tile-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-3);
  }

  .mastery-glyph {
    font-family: var(--font-mono);
    font-size: 1.875rem;
    font-weight: 700;
    line-height: 1;
    color: var(--text-primary);
  }

  .mastery-status {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
  }

  .mastery-status--good {
    color: var(--status-good);
  }

  .mastery-status--review {
    color: var(--status-ok);
  }

  .mastery-tile-stat {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }

  .upcoming-line {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
    line-height: var(--leading-normal);
  }

  .upcoming-letters {
    font-family: var(--font-mono);
    font-weight: 600;
    letter-spacing: 0.16em;
    color: var(--text-secondary);
    margin-inline: 0.35rem;
  }

  @media (max-width: 639px) {
    .mastery-snapshot {
      margin-top: var(--space-2);
      padding-top: var(--space-6);
      gap: var(--space-4);
    }
    .mastery-tiles-grid {
      grid-template-columns: 1fr;
      gap: 0.65rem;
    }
    .mastery-tile {
      padding: 0.9rem 1.05rem;
      gap: 0.45rem;
    }
    .mastery-glyph {
      font-size: 1.625rem;
    }
  }
</style>
