<script lang="ts">
  import { online } from 'svelte/reactivity/window';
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
    assessment = false,
    onSync,
    onDiscard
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
    assessment?: boolean;
    onSync?: () => void;
    onDiscard?: () => void;
  } = $props();

  const needsAttention = $derived(
    owner !== 'unclaimed' &&
      (Boolean(error) || rejected > 0 || blocked > 0 || (pending > 0 && !syncing))
  );
</script>

{#if expanded}
  <aside class="w-full text-secondary type-sm" aria-live="polite">
    {#if owner === 'unclaimed'}
      <p class="sync-state">
        <HardDrive size={16} aria-hidden="true" />{m.history_saved_device()}
      </p>
    {:else if syncing}
      <p class="sync-state">
        <CloudUpload size={16} aria-hidden="true" />{m.history_syncing()}
      </p>
    {:else if error || pending > 0 || rejected > 0 || blocked > 0}
      {#if error}<p class="sync-state">
          <CircleAlert
            size={16}
            class="sync-alert-icon"
            aria-hidden="true"
          />{m.history_sync_error()}
        </p>{/if}
      <ul class="sync-state sync-issues">
        {#if pending > 0}<li>
            <CloudUpload size={16} aria-hidden="true" />{pending === 1
              ? m.history_sync_pending_one()
              : m.history_sync_pending({
                  count: pending
                })}
          </li>{/if}
        {#if rejected > 0}<li>
            <CircleAlert
              size={16}
              class="sync-alert-icon"
              aria-hidden="true"
            />{m.history_sync_rejected({
              count: rejected
            })}
          </li>{/if}
        {#if blocked > 0}<li>
            <CircleAlert
              size={16}
              class="sync-alert-icon"
              aria-hidden="true"
            />{m.history_sync_blocked({
              count: blocked
            })}
          </li>{/if}
      </ul>
      {#if rejected > 0 && onDiscard}
        <button type="button" class="btn-ghost" onclick={onDiscard}>
          {m.history_sync_discard_rejected()}
        </button>
      {/if}
    {:else if !synced || online.current === false}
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
        disabled={syncing || online.current === false}
        onclick={onSync}>{m.history_sync_now()}</button
      >
      {#if online.current === false}<p role="status">{m.history_sync_offline()}</p>{/if}
    {/if}
  </aside>
{:else if needsAttention}
  <aside class="w-full text-secondary type-sm" aria-live={assessment ? undefined : 'polite'}>
    <a
      class="sync-details flex items-center gap-2 min-h-(--answer-target-min) text-secondary no-underline"
      href={`${localizedHref('/settings')}#sync-storage`}
    >
      {#if error || rejected > 0 || blocked > 0}
        <CircleAlert size={16} class="sync-alert-icon" aria-hidden="true" />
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
  .sync-state :global(svg),
  .sync-details :global(svg) {
    flex-shrink: 0;
  }
  .sync-state :global(.sync-alert-icon) {
    align-self: flex-start;
    margin-top: 0.2rem;
    color: var(--status-bad);
  }
  .sync-details :global(.sync-alert-icon) {
    color: var(--status-bad);
  }
  .sync-details:hover {
    color: var(--accent);
  }
</style>
