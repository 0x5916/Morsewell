<script lang="ts">
  import { CircleAlert } from '@lucide/svelte';
  import { resetInvalidTrainingEpoch } from '#lib/training-owner.ts';
  import * as m from '#lib/paraglide/messages.js';

  let confirming = $state(false);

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

<div class="page-narrow local-data-recovery" role="alert">
  <h1 class="page-title">
    <CircleAlert size={22} aria-hidden="true" />
    {m.local_data_unavailable_title()}
  </h1>
  <p class="body-text">{m.local_data_unavailable_body()}</p>
  <div class="recovery-actions">
    <button type="button" class="btn-primary" onclick={retry}>{m.local_data_retry()}</button>
    <button type="button" class="btn-ghost" onclick={reset}>
      {confirming ? m.local_data_reset_confirm() : m.local_data_reset()}
    </button>
  </div>
</div>

<style>
  .local-data-recovery {
    padding-block: var(--space-8);
  }
  .local-data-recovery .page-title {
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
