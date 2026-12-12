<script lang="ts">
  import { onMount } from 'svelte';
  import { CircleAlert } from '@lucide/svelte';
  import { resetInvalidTrainingEpoch } from '#lib/training-owner.ts';
  import * as m from '#lib/paraglide/messages.js';

  let confirming = $state(false);
  let heading = $state<HTMLElement | null>(null);
  let resetButton = $state<HTMLButtonElement | null>(null);

  onMount(() => heading?.focus());

  function cancel() {
    confirming = false;
    resetButton?.focus();
  }

  function retry() {
    window.location.reload();
  }

  function reset() {
    if (!confirming) {
      confirming = true;
      return;
    }
    if (resetInvalidTrainingEpoch()) window.location.reload();
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === 'Escape' && confirming) cancel();
  }}
/>
<div class="page-narrow local-data-recovery">
  <div role="alert" class="recovery-message">
    <h1 class="page-title" tabindex="-1" bind:this={heading}>
      <CircleAlert size={22} aria-hidden="true" />
      {m.local_data_unavailable_title()}
    </h1>
    <p class="body-text">{m.local_data_unavailable_body()}</p>
  </div>
  <p class="sr-only" aria-live="polite">
    {confirming ? m.local_data_reset_confirm() : ''}
  </p>
  <div class="recovery-actions">
    <button type="button" class="btn-primary" onclick={retry}>{m.local_data_retry()}</button>
    {#if confirming}
      <button type="button" class="btn-ghost" onclick={cancel}>
        {m.common_cancel()}
      </button>
    {/if}
    <button type="button" class="btn-ghost" bind:this={resetButton} onclick={reset}>
      {confirming ? m.local_data_reset_confirm() : m.local_data_reset()}
    </button>
  </div>
</div>

<style>
  .local-data-recovery {
    padding-block: var(--space-8);
  }
  .recovery-message .page-title {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: 0 0 var(--space-3);
  }
  .recovery-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
    margin-top: var(--space-4);
  }
</style>
