<script lang="ts">
  import { ArrowLeft, ArrowRight, Check, X } from '@lucide/svelte';
  import { tick } from 'svelte';
  import { readStorage } from '#lib/browser-storage.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { PUBLIC_DISCORD_INVITE_URL, PUBLIC_TEST_ENVIRONMENT } from '#lib/public-config.ts';
  import { TEST_ENVIRONMENT_NOTICE_STORAGE_KEY } from '#lib/test-environment.ts';
  import { hasPendingLocaleCanonicalization } from '#lib/i18n.svelte.ts';
  import {
    readWhatsNewVersion,
    rememberWhatsNewSeen,
    shouldAutoOpenWhatsNew
  } from '#lib/whats-new.ts';
  import DiscordInvite from './DiscordInvite.svelte';
  import ReleaseArt from './ReleaseArt.svelte';
  import { SITE_NAME } from '#lib/seo.ts';

  let {
    compact = false,
    automatic = false,
    ready = false,
    hasActivity = false,
    activeTraining = false,
    afterTraining = false
  }: {
    compact?: boolean;
    automatic?: boolean;
    ready?: boolean;
    hasActivity?: boolean;
    activeTraining?: boolean;
    afterTraining?: boolean;
  } = $props();
  const release = import.meta.env.RELEASE;
  const pages = [
    ['interface', m.news_interface, m.news_interface_body],
    ['training', m.news_training, m.news_training_body],
    ['progress', m.news_progress, m.news_progress_body],
    ['profile', m.news_profile, m.news_profile_body],
    ['community', m.news_community, m.news_community_body]
  ] as const;
  const count = PUBLIC_DISCORD_INVITE_URL ? pages.length : pages.length - 1;
  let dialog: HTMLDialogElement;
  let closeButton = $state<HTMLButtonElement>();
  let previousButton = $state<HTMLButtonElement>();
  let nextButton = $state<HTMLButtonElement>();
  let opener: HTMLElement | null = null;
  let index = $state(0);
  let visible = $state(false);
  let autoChecked = false;
  const last = $derived(index === count - 1);

  $effect(() => {
    if (!automatic || autoChecked || !ready) return;
    if (typeof window === 'undefined' || hasPendingLocaleCanonicalization()) return;
    if (
      PUBLIC_TEST_ENVIRONMENT === 'true' &&
      readStorage('session', TEST_ENVIRONMENT_NOTICE_STORAGE_KEY) !== '1'
    )
      return;
    autoChecked = true;
    if (
      shouldAutoOpenWhatsNew({
        release,
        versionState: readWhatsNewVersion(),
        hasExistingActivity: hasActivity,
        hasActiveTraining: activeTraining,
        afterTraining
      })
    )
      visible = true;
  });

  function show(element: HTMLDialogElement) {
    dialog = element;
    dialog.showModal();
    rememberWhatsNewSeen(release);
  }

  async function stepPrevious() {
    if (!index) return;
    const focused = document.activeElement === previousButton;
    index--;
    if (!focused || index) return;
    await tick();
    if (!visible) return;
    const fallback = nextButton && !nextButton.disabled ? nextButton : closeButton;
    fallback?.focus({ preventScroll: true });
  }

  function navigate(event: KeyboardEvent) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Tab') {
      const first = dialog.querySelector('button')!;
      const last = dialog.querySelector<HTMLButtonElement>('footer .btn-primary')!;
      if (event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    if (event.key === 'ArrowRight' && !last) index++;
    if (event.key === 'ArrowLeft' && index) void stepPrevious();
  }
</script>

{#if !automatic}
  <span class="release-info" class:compact>
    <span class="release-version">{release}</span>
    <span aria-hidden="true">·</span>
    <button
      type="button"
      class="release-link"
      title={m.news_title()}
      aria-label={`${SITE_NAME} ${release} · ${m.news_title()}`}
      onclick={(event) => {
        opener = event.currentTarget;
        visible = true;
      }}
      aria-haspopup="dialog">{m.news_title()}</button
    >
  </span>
{/if}

{#if visible}
  {@const [scene, title, body] = pages[index]}
  <dialog
    class="modal-dialog"
    {@attach show}
    aria-label={m.news_title()}
    onkeydown={navigate}
    onclose={() => {
      const target = opener;
      opener = null;
      visible = false;
      rememberWhatsNewSeen(release);
      index = 0;
      if (target?.isConnected) target.focus({ preventScroll: true });
    }}
  >
    <header>
      <strong>{m.news_title()} <span>{release}</span></strong>
      <button
        class="btn-icon"
        bind:this={closeButton}
        aria-label={m.overlay_close()}
        onclick={() => dialog.close()}><X size={20} /></button
      >
    </header>
    {#key scene}
      <ReleaseArt {scene} />
    {/key}
    <div class="copy" aria-live="polite" aria-atomic="true">
      <h2>{title()}</h2>
      <p>{body()}</p>
      {#if scene === 'community'}<DiscordInvite />{/if}
    </div>
    <footer>
      <button
        class="btn-ghost"
        bind:this={previousButton}
        disabled={!index}
        aria-label={m.news_previous()}
        onclick={() => void stepPrevious()}><ArrowLeft size={18} /></button
      >
      <div class="steps">
        {#each pages.slice(0, count) as [id, label], i (id)}
          <button
            aria-label={label()}
            aria-current={i === index ? 'step' : undefined}
            onclick={() => (index = i)}
          ></button>
        {/each}
      </div>
      <button
        class="btn-primary"
        bind:this={nextButton}
        onclick={() => (last ? dialog.close() : index++)}
      >
        {#if last}{m.news_done()} <Check size={16} />{:else}{m.news_next()}
          <ArrowRight size={16} />{/if}
      </button>
    </footer>
  </dialog>
{/if}

<style>
  dialog {
    --dialog-max-width: 29rem;
    padding: var(--space-4);
    text-align: center;
  }
  header,
  footer,
  .steps {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  header {
    margin-bottom: var(--space-2);
    font-size: var(--text-sm);
  }
  header span {
    color: var(--accent);
    margin-left: var(--space-2);
    font-family: var(--font-mono);
  }
  .release-info {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    max-width: 100%;
    color: var(--text-muted);
    font-size: var(--text-xs);
    line-height: var(--leading-snug);
  }
  .release-version {
    font-variant-numeric: tabular-nums;
  }
  .release-link {
    display: inline-flex;
    align-items: center;
    min-width: var(--nav-control-height);
    min-height: var(--nav-control-height);
    max-width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    text-align: start;
    text-decoration: underline;
    text-underline-offset: 0.15em;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  .release-info.compact .release-link {
    min-height: var(--footer-link-height, var(--nav-control-height));
  }
  .release-link:hover {
    color: var(--accent);
  }
  .release-link:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  .btn-icon,
  footer .btn-ghost {
    width: 44px;
    height: 44px;
    padding: 0;
  }
  .copy {
    padding: var(--space-5) var(--space-2);
    min-height: 10rem;
    text-wrap: balance;
  }
  h2 {
    font-size: var(--text-xl);
    font-weight: 600;
    line-height: 1.2;
  }
  p {
    color: var(--text-secondary);
    margin: var(--space-2) 0 0;
    font-size: var(--text-base);
  }
  .steps button {
    width: 44px;
    height: 44px;
    cursor: pointer;
  }
  .steps button::before {
    content: '';
    display: block;
    margin: auto;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 999px;
    background: var(--border-control);
  }
  .steps [aria-current]::before {
    width: 1.25rem;
    background: var(--accent);
  }
  footer {
    gap: var(--space-1);
  }
  @media (width > 32rem) {
    footer {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
    }
    footer .btn-primary {
      justify-self: end;
    }
  }
  @media (max-width: 32rem) {
    dialog {
      padding-inline: 8px;
    }
    footer {
      flex-wrap: wrap;
    }
    .steps {
      order: -1;
      width: 100%;
      justify-content: center;
    }
    .copy {
      padding: var(--space-4) 0;
      min-height: 0;
    }
  }
</style>
