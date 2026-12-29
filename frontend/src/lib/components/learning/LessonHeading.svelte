<script lang="ts">
  import type { Snippet } from 'svelte';
  import { isSmallPunctuation } from './course-trail';
  import type { KochTerrainHint } from './koch-terrain';
  import { formatTerrainHint, lessonTitleParts } from './terrain-copy';

  let {
    step,
    characters,
    terrainHint,
    children
  }: {
    step: number;
    characters: string;
    terrainHint?: KochTerrainHint;
    children?: Snippet;
  } = $props();

  const titleParts = $derived(lessonTitleParts(step));
  const titleChars = $derived(characters.split(''));
  const terrainNote = $derived(formatTerrainHint(terrainHint));
</script>

<div class="lesson-heading">
  <h2 class="lesson-heading-title">
    {titleParts.before}{#each titleChars as ch, i (ch)}{i > 0 ? ', ' : ''}<span
        class={['lesson-heading-char', isSmallPunctuation(ch) && 'is-small-punct']}>{ch}</span
      >{/each}{titleParts.after}
  </h2>
  {@render children?.()}
  {#if terrainNote}
    <p class="cockpit-terrain-note">
      {terrainNote.before}{#if terrainNote.character}<span
          class={[
            'cockpit-terrain-char',
            isSmallPunctuation(terrainNote.character) && 'is-small-punct'
          ]}>{terrainNote.character}</span
        >{/if}{terrainNote.after}
    </p>
  {/if}
</div>

<style>
  .lesson-heading {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }

  .lesson-heading-title {
    margin: 0;
    font-variant-numeric: tabular-nums;
    font-size: 1.5rem;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--text-primary);
    line-height: var(--leading-tight);
  }

  .lesson-heading-title:lang(ja),
  .lesson-heading-title:lang(zh) {
    letter-spacing: normal;
  }

  .lesson-heading-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 700;
    letter-spacing: normal;
  }

  .lesson-heading-char.is-small-punct {
    font-size: 1.15em;
  }

  .cockpit-terrain-note {
    margin: 0;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }

  .cockpit-terrain-char {
    font-family: var(--font-mono);
    font-size: 0.94em;
    font-weight: 600;
    color: var(--text-primary);
  }

  .cockpit-terrain-char.is-small-punct {
    font-size: 1.15em;
  }

  @media (max-width: 599px) {
    .lesson-heading-title {
      font-size: 1.375rem;
    }
  }
</style>
