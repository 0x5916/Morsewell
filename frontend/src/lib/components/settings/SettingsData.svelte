<script lang="ts">
  import { onDestroy, onMount, type Snippet, type ComponentProps } from 'svelte';
  import { createSessionScope } from '#lib/session-scope.ts';
  import { openTrainingDb, closeTrainingDb, clearTrainingCache } from '#lib/data/training-db.ts';
  import { listCheckpoints } from '#lib/data/session-checkpoints.ts';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import DeviceRecovery from '#lib/components/migration/DeviceRecovery.svelte';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import type { LearningSyncSnapshot } from '#lib/learning-sync.svelte.ts';
  import { isAuthStorageBlocked } from '#lib/auth.ts';
  import { getTrainingOwner } from '#lib/training-owner.ts';
  import { clearGuestProgress } from '#lib/data/clear-guest.ts';
  import { Trash2 } from '@lucide/svelte';
  import { discardRejectedTraining } from '#lib/training-sync.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  let {
    detail = false,
    children,
    learning,
    ...sync
  }: { detail?: boolean; children?: Snippet; learning?: LearningSyncSnapshot } & ComponentProps<
    typeof TrainingSyncStatus
  > = $props();

  const guest = $derived(sync.owner === 'unclaimed');
  const evidence = $derived(learning?.owner === sync.owner ? learning : undefined);
  const sessionScope = createSessionScope();
  onDestroy(sessionScope.dispose);

  let confirmClearOpen = $state(false);
  let clearSuccess = $state(false);
  let clearing = $state(false);
  let clearError = $state('');
  let guestCheckpointHref = $state<string | null>(null);

  onMount(() => {
    if (!guest) return;
    const current = sessionScope.capture();
    void listCheckpoints('unclaimed')
      .then((checkpoints) => {
        if (!current()) return;
        if (checkpoints.some((c) => c.kind === 'guided')) guestCheckpointHref = '/morse/learn';
        else if (checkpoints.some((c) => c.kind === 'copy'))
          guestCheckpointHref = '/morse/practice';
      })
      .catch(() => {});
  });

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
      if (guest)
        await clearGuestProgress(
          () => current() && !isAuthStorageBlocked() && getTrainingOwner() === 'unclaimed'
        );
      else {
        const db = await openTrainingDb();
        try {
          await clearTrainingCache(db);
        } finally {
          closeTrainingDb(db);
        }
      }
      if (!current()) return;
      confirmClearOpen = false;
      clearSuccess = true;
      sessionScope.later(() => (clearSuccess = false), 3000);
    } catch (error) {
      if (current())
        clearError = guest
          ? m.guest_clear_error()
          : error instanceof Error &&
              error.message ===
                'Pending training uploads must be synchronized before clearing history'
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
  <TrainingSyncStatus
    {...sync}
    expanded
    pending={sync.pending + (evidence?.pending ?? 0)}
    rejected={(sync.rejected ?? 0) + (evidence?.rejected ?? 0)}
    blocked={evidence?.blocked}
    error={sync.error ?? evidence?.error ?? (evidence?.unavailable ? 'unavailable' : null)}
    syncing={sync.syncing || !!evidence?.syncing}
    synced={sync.synced && !!evidence?.initialized && evidence.synced}
    onDiscard={sync.rejected ? handleDiscardRejected : undefined}
  />
  {@render children?.()}
  {#if guest}
    <details class="cache-options mt-2">
      <summary class="training-disclosure">{m.migration_guest_sync_heading()}</summary>
      <p class="field-hint">{m.migration_guest_history_body()}</p>
      <p class="field-hint">{m.migration_guest_sync_steps()}</p>
      <p class="field-hint">{m.review_local_only()}</p>
      {#if guestCheckpointHref}
        <p class="field-hint mt-2">{m.migration_checkpoint_body()}</p>
        <a class="link standalone-target mt-1" href={localizedHref(guestCheckpointHref)}
          >{m.migration_finish_saved_cta()}</a
        >
      {/if}
    </details>
  {:else}
    <p class="field-hint">{m.review_local_legacy()}</p>
  {/if}
  <DeviceRecovery />
  <details class="cache-options mt-2" open={guest}>
    <summary class="training-disclosure"
      >{guest ? m.guest_progress() : m.settings_data_title()}</summary
    >
    {#if !guest}<p class="field-hint">{m.settings_data_description()}</p>{/if}

    <div class="flex flex-wrap items-center gap-4 mt-2">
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
        <span>{guest ? m.guest_clear() : m.settings_data_clear()}</span>
      </button>
      {#if clearSuccess}
        <span class="type-xs text-status-good" role="status"
          >{guest ? m.guest_cleared() : m.settings_data_cleared()}</span
        >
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
          {guest ? m.guest_clear_confirm() : m.settings_data_confirm()}
        </p>
        {#if clearError}
          <ErrorAlert message={clearError} />
        {/if}
        <div class="flex flex-wrap gap-3">
          <button
            type="button"
            class="btn-danger"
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
