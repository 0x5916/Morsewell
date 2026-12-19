<script lang="ts">
  import { ArrowLeft, ArrowRight, Check, X } from '@lucide/svelte';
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
    ['lessons', m.news_lessons, m.news_lessons_body],
    ['keys', m.news_keys, m.news_keys_body],
    ['sync', m.news_sync, m.news_sync_body],
    ['jade', m.news_jade, m.news_jade_body],
    ['reset', m.news_reset, m.news_reset_body],
    ['community', m.news_community, m.news_community_body]
  ] as const;
  const count = PUBLIC_DISCORD_INVITE_URL ? pages.length : pages.length - 1;
  let dialog: HTMLDialogElement;
  let opener: HTMLElement | null = null;
  let index = $state(0);
  let visible = $state(false);
  let autoChecked = false;
  const last = $derived(index === count - 1);

  $effect(() => {
    if (!automatic || autoChecked || !ready) return;
    if (typeof window === 'undefined' || hasPendingLocaleCanonicalization()) return;
    try {
      if (
        PUBLIC_TEST_ENVIRONMENT === 'true' &&
        sessionStorage.getItem(TEST_ENVIRONMENT_NOTICE_STORAGE_KEY) !== '1'
      )
        return;
    } catch {
      return;
    }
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
    if (event.key === 'ArrowLeft' && index) index--;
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
      <button class="btn-icon" aria-label={m.overlay_close()} onclick={() => dialog.close()}
        ><X size={20} /></button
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
        disabled={!index}
        aria-label={m.news_previous()}
        onclick={() => index--}><ArrowLeft size={18} /></button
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
      <button class="btn-primary" onclick={() => (last ? dialog.close() : index++)}>
        {#if last}{m.news_done()} <Check size={16} />{:else}{m.news_next()}
          <ArrowRight size={16} />{/if}
      </button>
    </footer>
  </dialog>
{/if}

<style>
  dialog {
    margin: auto;
    width: min(29rem, 100% - var(--space-6));
    max-height: calc(100dvh - var(--space-6));
    padding: var(--space-4);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-overlay);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-lg);
    text-align: center;
    overscroll-behavior: contain;
  }
  dialog::backdrop {
    background: color-mix(in srgb, var(--bg-base) 76%, transparent);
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
    align-items: center;
    gap: var(--space-1);
    color: var(--text-muted);
    font-size: var(--text-xs);
    line-height: var(--leading-snug);
    white-space: nowrap;
  }
  .release-version {
    font-variant-numeric: tabular-nums;
  }
  .release-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 0.15em;
    cursor: pointer;
  }
  .release-info.compact .release-link {
    min-height: var(--space-8);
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
    border-radius: 1rem;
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
    .steps:has(:nth-child(6)) + .btn-primary {
      padding-inline: var(--space-1);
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
