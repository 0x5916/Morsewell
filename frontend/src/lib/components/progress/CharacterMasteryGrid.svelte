<script lang="ts">
  import { LESSONS } from '../../training/sequence';
  import CharacterMasteryCell from './CharacterMasteryCell.svelte';
  import type { CharacterMastery, MasteryStatus } from '../../training/v2/types';
  import * as m from '#lib/paraglide/messages.js';

  let { masteryMap }: { masteryMap: ReadonlyMap<string, CharacterMastery> } = $props();
  const allChars = LESSONS.join('').split('');
  let groups = $derived(
    [
      { status: 'stable', label: m.learn_status_stable() },
      {
        status: 'learning',
        label: m.progress_status_learning()
      },
      { status: 'review', label: m.learn_status_review() },
      { status: 'new', label: m.progress_status_new() }
    ].map((group) => ({
      ...group,
      characters: allChars.filter(
        (character) =>
          (masteryMap.get(character)?.status ?? 'new') === (group.status as MasteryStatus)
      )
    }))
  );
</script>

{#snippet cells(characters: string[])}
  <div class="flex flex-wrap gap-2">
    {#each characters as character (character)}<CharacterMasteryCell
        {character}
        mastery={masteryMap.get(character)}
      />{/each}
  </div>
{/snippet}

<div class="mastery-grid-card" role="region" aria-label={m.progress_mastery_label()}>
  {#each groups as group (group.status)}
    {#if group.characters.length > 0}
      {#if group.status === 'new'}
        <details class="unmeasured">
          <summary class="training-disclosure"
            >{m.progress_group_count({
              status: group.label,
              count: group.characters.length
            })}</summary
          >
          {@render cells(group.characters)}
        </details>
      {:else}
        <div class="flex flex-col gap-3">
          <div class="flex items-center gap-2">
            <span class="status-dot dot-{group.status}" aria-hidden="true"></span>
            <h3 class="m-0 type-sm font-semibold text-primary">
              {m.progress_group_count({ status: group.label, count: group.characters.length })}
            </h3>
          </div>
          {@render cells(group.characters)}
        </div>
      {/if}
    {/if}
  {/each}
</div>

<style>
  .mastery-grid-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);

    width: 100%;
    max-width: var(--max-width-narrow);
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .dot-stable {
    background-color: var(--learning-stable);
  }

  .dot-learning {
    background-color: var(--learning-current);
  }

  .dot-review {
    background-color: var(--learning-review);
  }

  .unmeasured summary {
    cursor: pointer;
    min-height: var(--answer-target-min);
    padding-block: var(--space-3);
    font-size: var(--text-sm);
    font-weight: 600;
  }
</style>
