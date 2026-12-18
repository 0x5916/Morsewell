<script lang="ts">
  import { onDestroy, type ComponentProps } from 'svelte';
  import { createSessionScope } from '#lib/session-scope.ts';
  import { openTrainingDb, closeTrainingDb, clearTrainingCache } from '#lib/data/training-db.ts';
  import DeviceRecovery from '#lib/components/migration/DeviceRecovery.svelte';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import { Trash2 } from '@lucide/svelte';
  import { discardRejectedTraining } from '#lib/training-sync.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  let {
    detail = false,
    ...sync
  }: { detail?: boolean } & ComponentProps<typeof TrainingSyncStatus> = $props();

  const sessionScope = createSessionScope();
  onDestroy(sessionScope.dispose);

  let confirmClearOpen = $state(false);
  let clearSuccess = $state(false);
  let clearing = $state(false);
  let clearError = $state('');

  async function handleDiscardRejected() {
    if (clearing) return;
    clearing = true;
    try {
      await discardRejectedTraining();
    } finally {
      clearing = false;
    }
  }

  async function handleClearLocalData() {
    if (clearing) return;
    const current = sessionScope.capture();
    clearing = true;
    clearSuccess = false;
    clearError = '';
    try {
      const db = await openTrainingDb();
      try {
        await clearTrainingCache(db);
      } finally {
        closeTrainingDb(db);
      }
      if (!current()) return;
      confirmClearOpen = false;
      clearSuccess = true;
      sessionScope.later(() => (clearSuccess = false), 3000);
    } catch (error) {
      if (current())
        clearError =
          error instanceof Error &&
          error.message === 'Pending training uploads must be synchronized before clearing history'
            ? m.history_clear_pending()
            : m.settings_data_error();
    } finally {
      clearing = false;
    }
  }
</script>

<section id="sync-storage" class="panel panel--ledger" aria-labelledby="sync-storage-title">
  <svelte:element
    this={detail ? 'h1' : 'h2'}
    id="sync-storage-title"
    class={detail ? 'page-title' : 'card-title'}>{m.settings_sync_storage_title()}</svelte:element
  >
  <TrainingSyncStatus {...sync} expanded onDiscard={handleDiscardRejected} />
  <p class="field-hint">
    {sync.owner === 'unclaimed' ? m.review_local_only() : m.review_local_legacy()}
  </p>
  <DeviceRecovery />
  <details class="cache-options mt-2">
    <summary>{m.settings_data_title()}</summary>
    <p class="field-hint">{m.settings_data_description()}</p>

    <div class="flex items-center gap-4 mt-2">
      <button
        type="button"
        class="btn-ghost text-danger"
        disabled={clearing}
        aria-expanded={confirmClearOpen}
        aria-controls="confirm-clear-data"
        onclick={() => {
          clearError = '';
          confirmClearOpen = true;
        }}
      >
        <Trash2 size={16} />
        <span>{m.settings_data_clear()}</span>
      </button>
      {#if clearSuccess}
        <span class="type-xs text-status-good" role="status">{m.settings_data_cleared()}</span>
      {/if}
    </div>

    {#if confirmClearOpen}
      <div
        id="confirm-clear-data"
        class="confirm-clear-box"
        role="group"
        aria-labelledby="confirm-clear-title"
        aria-busy={clearing}
      >
        <p id="confirm-clear-title" class="m-0 type-xs text-secondary leading-normal">
          {m.settings_data_confirm()}
        </p>
        {#if clearError}
          <ErrorAlert message={clearError} />
        {/if}
        <div class="flex gap-3">
          <button
            type="button"
            class="btn-primary"
            disabled={clearing}
            onclick={handleClearLocalData}
          >
            {clearing ? m.common_loading() : m.settings_data_delete()}
          </button>
          <button
            type="button"
            class="btn-ghost"
            disabled={clearing}
            onclick={() => (confirmClearOpen = false)}
          >
            {m.forum_cancel()}
          </button>
        </div>
      </div>
    {/if}
  </details>
</section>

<style>
  #sync-storage > .field-hint {
    margin-block-start: var(--space-2);
  }

  .cache-options > summary {
    padding: var(--space-3) 0;
    cursor: pointer;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }

  .cache-options > summary:focus-visible {
    outline: none;
    box-shadow: var(--focus-ring);
    border-radius: var(--radius-xs);
  }

  .text-danger {
    color: var(--danger);
  }

  .confirm-clear-box {
    margin-top: var(--space-3);
    padding: var(--space-4);
    background-color: var(--bg-inset);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
</style>
