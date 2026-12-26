<script lang="ts">
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    /** Optional classes for the wrapping <p> (e.g. `body-text`). */
    class?: string;
    /** Overrides the default trainer notice text (e.g. the forum's own notice). */
    message?: string;
  }

  let { class: className, message }: Props = $props();
</script>

<p class={['guest-notice', className]}>
  {message ?? m.trainer_guest_notice()}
  <span class="guest-notice-links">
    <a href={localizedHref('/login')} class="link standalone-target">{m.nav_login()}</a>
    <span class="guest-notice-sep" aria-hidden="true">/</span>
    <a href={localizedHref('/register')} class="link standalone-target">{m.nav_register()}</a>
  </span>
</p>

<style>
  .guest-notice {
    margin: 0;
    font-size: var(--text-xs);
    line-height: var(--leading-normal);
    color: var(--text-muted);
  }

  .guest-notice-links {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    margin-inline-start: var(--space-1);
  }

  .guest-notice-links .standalone-target {
    justify-content: center;
    padding-inline: var(--space-1);
    color: var(--text-secondary);
    text-decoration: underline;
    text-underline-offset: 0.18em;
    text-decoration-color: var(--border-control);
  }

  .guest-notice-links .standalone-target:hover,
  .guest-notice-links .standalone-target:focus-visible {
    color: var(--accent);
    text-decoration-color: currentColor;
  }

  .guest-notice-sep {
    color: var(--text-muted);
  }
</style>
