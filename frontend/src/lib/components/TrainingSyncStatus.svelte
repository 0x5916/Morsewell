<script lang="ts">
  import { ChevronRight, CloudCheck, CloudUpload, HardDrive, CircleAlert } from '@lucide/svelte';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  let {
    owner,
    pending,
    rejected = 0,
    blocked = 0,
    error,
    syncing,
    synced = false,
    expanded = false,
    onSync,
    onImport,
    onDiscard,
    unclaimedCount = 0,
    importing = false
  }: {
    owner: string;
    pending: number;
    /** Permanently rejected records retained locally for diagnosis. */
    rejected?: number;
    /** Pending records whose permanently rejected dependency blocks upload. */
    blocked?: number;
    error: string | null;
    syncing: boolean;
    synced?: boolean;
    expanded?: boolean;
    onSync?: () => void;
    onImport?: () => void;
    onDiscard?: () => void;
    unclaimedCount?: number;
    importing?: boolean;
  } = $props();

  let offline = $state(false);

  const needsAttention = $derived(
    owner !== 'unclaimed' &&
      (Boolean(error) || rejected > 0 || blocked > 0 || (pending > 0 && !syncing))
  );
</script>

<svelte:window ononline={() => (offline = false)} />

{#if expanded}
  <aside class="w-full text-secondary type-sm" aria-live="polite">
    {#if owner === 'unclaimed'}
      <p class="sync-state">
        <HardDrive size={16} aria-hidden="true" />{m.history_saved_device()}
      </p>
    {:else if error}
      <p class="sync-state">
        <CircleAlert size={16} aria-hidden="true" />{m.history_sync_error()}
      </p>
    {:else if syncing}
      <p class="sync-state">
        <CloudUpload size={16} aria-hidden="true" />{m.history_syncing()}
      </p>
    {:else if pending > 0 || rejected > 0 || blocked > 0}
      <ul class="sync-state sync-issues">
        {#if pending > 0}<li>
            <CloudUpload size={16} aria-hidden="true" />{pending === 1
              ? m.history_sync_pending_one()
              : m.history_sync_pending({
                  count: pending
                })}
          </li>{/if}
        {#if rejected > 0}<li>
            <CircleAlert size={16} aria-hidden="true" />{m.history_sync_rejected({
              count: rejected
            })}
          </li>{/if}
        {#if blocked > 0}<li>
            <CircleAlert size={16} aria-hidden="true" />{m.history_sync_blocked({
              count: blocked
            })}
          </li>{/if}
      </ul>
      {#if rejected > 0 && onDiscard}
        <button type="button" class="btn-ghost" onclick={onDiscard}>
          {m.history_sync_discard_rejected()}
        </button>
      {/if}
    {:else if !synced}
      <p class="sync-state">
        <HardDrive size={16} aria-hidden="true" />{m.history_saved_device()}
      </p>
    {:else}
      <p class="sync-state">
        <CloudCheck size={16} aria-hidden="true" />{m.history_synced()}
      </p>
    {/if}
    {#if owner !== 'unclaimed' && onSync}
      <button
        type="button"
        class="btn-ghost"
        disabled={syncing}
        onclick={() => {
          offline = !navigator.onLine;
          if (!offline) onSync?.();
        }}>{m.history_sync_now()}</button
      >
    {/if}
    {#if offline}<p role="status">{m.history_sync_offline()}</p>{/if}
    {#if owner !== 'unclaimed' && unclaimedCount > 0 && onImport}
      <p>{m.history_import_hint({ count: unclaimedCount })}</p>
      <button type="button" class="btn-ghost" disabled={importing} onclick={onImport}>
        {importing ? m.history_importing() : m.history_import()}
      </button>
    {/if}
  </aside>
{:else if needsAttention}
  <aside class="w-full text-secondary type-sm" aria-live="polite">
    <a
      class="sync-details flex items-center gap-2 min-h-(--answer-target-min) text-secondary no-underline"
      href={`${localizedHref('/settings')}#sync-storage`}
    >
      {#if error || rejected > 0 || blocked > 0}
        <CircleAlert size={16} aria-hidden="true" />
        <span>{m.history_sync_attention()}</span>
      {:else}
        <CloudUpload size={16} aria-hidden="true" />
        <span
          >{pending === 1
            ? m.history_sync_waiting_one()
            : m.history_sync_waiting({ count: pending })}</span
        >
      {/if}
      <ChevronRight size={16} aria-hidden="true" />
    </a>
  </aside>
{/if}

<style>
  .sync-state {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: var(--space-2) 0;
  }
  .sync-issues {
    display: grid;
    list-style: none;
    padding: 0;
  }
  .sync-issues li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  p {
    line-height: var(--leading-normal);
  }
  .sync-details span {
    flex: 1;
  }
  .sync-details :global(svg) {
    flex-shrink: 0;
  }
  .sync-details:hover {
    color: var(--accent);
  }
</style>
