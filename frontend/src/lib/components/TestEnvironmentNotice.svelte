<script lang="ts">
  import { onMount } from 'svelte';
  import { readStorage, writeStorage } from '#lib/browser-storage.ts';
  import { PUBLIC_OFFICIAL_URL, PUBLIC_TEST_ENVIRONMENT } from '#lib/public-config.ts';
  import ExitSessionDialog from './learning/ExitSessionDialog.svelte';
  import {
    isTestEnvironmentEnabled,
    officialSiteHost,
    parseOfficialSiteUrl,
    TEST_ENVIRONMENT_NOTICE_STORAGE_KEY
  } from '../test-environment';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    /** Explicit opt-in from the public deployment configuration. */
    enabled?: boolean;
    /** Official production site; the notice never redirects on its own. */
    officialUrl?: string;
  }

  let {
    enabled = isTestEnvironmentEnabled(PUBLIC_TEST_ENVIRONMENT),
    officialUrl = PUBLIC_OFFICIAL_URL
  }: Props = $props();

  // Session storage keeps the acknowledgement for this browser session only.
  // The client-only render avoids flashing the dialog before hydration.
  let hydrated = $state(false);
  let dismissed = $state(false);

  onMount(() => {
    hydrated = true;
    dismissed = readStorage('session', TEST_ENVIRONMENT_NOTICE_STORAGE_KEY) === '1';
  });

  function dismiss() {
    dismissed = true;
    writeStorage('session', TEST_ENVIRONMENT_NOTICE_STORAGE_KEY, '1');
  }

  const safeOfficialUrl = $derived.by(() => {
    try {
      return parseOfficialSiteUrl(officialUrl);
    } catch {
      return 'https://morsewell.com';
    }
  });
  const officialHost = $derived(officialSiteHost(safeOfficialUrl));
</script>

{#snippet noticeActions()}
  <a class="btn-primary" href={safeOfficialUrl} onclick={dismiss}
    >{m.test_notice_primary({ domain: officialHost })}</a
  >
  <button type="button" class="btn-ghost" onclick={dismiss}>{m.test_notice_continue()}</button>
{/snippet}

{#if hydrated && enabled}
  {#if dismissed}
    <aside
      class="test-environment-indicator"
      role="note"
      aria-label={m.test_notice_indicator_label()}
      data-test-environment="indicator"
    >
      <span class="test-environment-dot" aria-hidden="true"></span>
      {m.test_notice_indicator()}
    </aside>
  {:else}
    <ExitSessionDialog
      isOpen={true}
      role="dialog"
      title={m.test_notice_title()}
      description={m.test_notice_message()}
      onConfirm={dismiss}
      onCancel={dismiss}
      actions={noticeActions}
    />
  {/if}
{/if}

<style>
  .test-environment-indicator {
    position: fixed;
    z-index: 25;
    left: max(var(--space-2), env(safe-area-inset-left, 0px));
    bottom: calc(var(--bottom-nav-height, 0px) + var(--space-2) + env(safe-area-inset-bottom, 0px));
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    max-width: min(15rem, calc(100vw - 2 * var(--space-3)));
    margin: 0;
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background-color: var(--bg-surface);
    color: var(--text-muted);
    font-size: var(--text-xs);
    font-weight: 600;
    line-height: var(--leading-tight);
    pointer-events: none;
    box-shadow: var(--shadow-menu);
  }

  .test-environment-dot {
    width: 6px;
    height: 6px;
    flex: none;
    border-radius: 999px;
    background-color: var(--status-extra);
  }

  @media (width < 960px) {
    .test-environment-indicator {
      left: 0;
      right: 0;
      bottom: var(--bottom-nav-height, 0px);
      max-width: none;
      min-height: var(--test-bar-height, 1.5rem);
      justify-content: center;
      padding: var(--space-1) max(var(--space-3), env(safe-area-inset-right, 0px)) var(--space-1)
        max(var(--space-3), env(safe-area-inset-left, 0px));
      border-inline: 0;
      border-bottom: 0;
      border-radius: 0;
      box-shadow: none;
    }

    :global(.page-wrapper:has(> .page-content--home .welcome)) .test-environment-indicator,
    :global(.page-wrapper:has(> .page-content--session)) .test-environment-indicator {
      padding-bottom: calc(var(--space-1) + env(safe-area-inset-bottom, 0px));
    }
  }

  /* A pinned training keyboard hides the corner label so it cannot cover controls. */
  :global(body:has(.training-dock.docked)) .test-environment-indicator {
    display: none;
  }
  :global(body.keyboard-open) .test-environment-indicator {
    display: none;
  }
</style>
