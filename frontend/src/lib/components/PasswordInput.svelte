<script lang="ts">
  import { Eye, EyeOff } from '@lucide/svelte';
  import type { FullAutoFill } from 'svelte/elements';

  interface Props {
    id?: string;
    value: string;
    placeholder?: string;
    autocomplete?: FullAutoFill;
    minlength?: number;
    showLabel: string;
    hideLabel: string;
  }

  let { value = $bindable(''), showLabel, hideLabel, ...input }: Props = $props();
  let visible = $state(false);
</script>

<!-- Keep the toggle outside the input label so its accessible name stays separate. -->
<div class="relative flex">
  <input
    {...input}
    type={visible ? 'text' : 'password'}
    bind:value
    class="input password-input"
    required
  />
  <button
    type="button"
    class="password-toggle"
    onclick={() => (visible = !visible)}
    aria-label={visible ? hideLabel : showLabel}
    aria-pressed={visible}
  >
    {#if visible}
      <EyeOff size={16} aria-hidden="true" />
    {:else}
      <Eye size={16} aria-hidden="true" />
    {/if}
  </button>
</div>

<style>
  .password-input {
    flex: 1;
    min-width: 0;
    min-height: var(--answer-target-min);
    padding-right: calc(var(--answer-target-min) + var(--space-2));
  }

  .password-toggle {
    position: absolute;
    top: 50%;
    right: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--answer-target-min);
    height: var(--answer-target-min);
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-muted);
    cursor: pointer;
    transform: translateY(-50%);
    transition: color var(--transition-fast);
  }

  .password-toggle:hover {
    color: var(--text-primary);
  }

  .password-toggle:focus-visible {
    outline: none;
    box-shadow: var(--focus-ring);
  }
</style>
