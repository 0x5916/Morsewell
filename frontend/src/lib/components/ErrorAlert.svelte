<script lang="ts">
  import type { Snippet } from 'svelte';
  import { CircleAlert } from '@lucide/svelte';
  interface Props {
    message: string;
    fullWidth?: boolean;
    action?: Snippet;
  }

  let { message, fullWidth = false, action }: Props = $props();
</script>

<div class={['error-alert', fullWidth && 'is-full', action && 'has-action']}>
  <div class="alert-body" role="alert">
    <CircleAlert size={18} class="alert-mark" aria-hidden="true" />
    <p class="m-0 type-sm leading-snug text-primary">{message}</p>
  </div>
  {#if action}
    <div class="alert-action">
      {@render action()}
    </div>
  {/if}
</div>

<style>
  /* Error notice: hairline box with a status-coloured left rule. The severity
     is carried by the rule and the dot, the text stays readable ink. */
  .error-alert {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3) var(--space-4);
    width: 100%;
    max-width: var(--max-width-narrow);
    padding: 0.7rem 0.9rem;
    border: 1px solid color-mix(in srgb, var(--status-bad) 30%, transparent);
    border-left: 3px solid var(--status-bad);
    border-radius: var(--radius-sm);
    --alert-color: var(--status-bad);
    background: var(--status-bad-tint);
  }

  .error-alert.is-full {
    max-width: none;
  }

  .alert-body {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    flex: 1 1 auto;
    min-width: 0;
  }

  .alert-action {
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }

  .alert-action :global(.btn-ghost) {
    padding-inline: 0.9rem;
    white-space: nowrap;
  }

  .error-alert :global(.alert-mark) {
    flex-shrink: 0;
    margin-top: 0.1rem;
    color: var(--status-bad);
  }

  @media (max-width: 599px) {
    .error-alert.has-action {
      flex-direction: column;
      align-items: stretch;
      gap: var(--space-3);
    }

    .alert-action :global(.btn-ghost) {
      width: 100%;
    }
  }
</style>
