<script lang="ts">
  import { CircleAlert } from '@lucide/svelte';
  interface Props {
    message: string;
  }

  let { message }: Props = $props();
</script>

<div class="error-alert" role="alert">
  <CircleAlert size={18} class="alert-mark" aria-hidden="true" />
  <p class="m-0 type-sm leading-snug text-primary">{message}</p>
</div>

<style>
  /* Error notice: hairline box with a status-coloured left rule. The severity
     is carried by the rule and the dot, the text stays readable ink. */
  .error-alert {
    display: flex;
    align-items: flex-start;
    gap: 0.6rem;
    width: 100%;
    max-width: var(--max-width-narrow);
    padding: 0.7rem 0.9rem;
    border: 1px solid color-mix(in srgb, var(--status-bad) 30%, transparent);
    border-left: 3px solid var(--status-bad);
    border-radius: var(--radius-sm);
    --alert-color: var(--status-bad);
    background: var(--status-bad-tint);
  }

  .error-alert :global(.alert-mark) {
    flex-shrink: 0;
    margin-top: 0.1rem;
    color: var(--status-bad);
  }
</style>
