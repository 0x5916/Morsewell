<script lang="ts">
  import { learningData, retryLearningData } from '#lib/learning-data-state.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';
</script>

{#if learningData.snapshot && learningData.error === 'LEARNING_DATA_REFRESH_FAILED'}
  <p class="notice learning-refresh-notice" role="status">
    {m.learning_refresh_failed()}
    <button type="button" class="link" onclick={retryLearningData}>
      {m.learning_history_retry()}
    </button>
  </p>
{/if}

<style>
  .learning-refresh-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    margin: 0 0 var(--space-4);
    font-size: var(--text-sm);
  }
  .learning-refresh-notice button {
    min-height: 2.5rem;
    padding-inline: var(--space-2);
  }
</style>
