<script lang="ts">
  import { onMount } from 'svelte';
  import { ArrowUpRight } from '@lucide/svelte';
  import { PUBLIC_DISCORD_INVITE_URL } from '#lib/public-config.ts';
  import * as m from '#lib/paraglide/messages.js';

  const DISCORD_INVITE_URL = /^https:\/\/(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9_-]+\/?$/;
  let invite = $state('');
  onMount(() => {
    invite = DISCORD_INVITE_URL.test(PUBLIC_DISCORD_INVITE_URL) ? PUBLIC_DISCORD_INVITE_URL : '';
  });
</script>

{#if invite}
  <a class="link" href={invite} target="_blank" rel="noopener noreferrer">
    {m.discord_join()}
    <ArrowUpRight size={16} aria-hidden="true" />
  </a>
{/if}

<style>
  a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--text-sm);
    min-height: 44px;
  }
</style>
