<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { Check } from '@lucide/svelte';
  import {
    getEmailPreferences,
    setEmailPreference,
    type EmailPreferences,
    type EmailTopic
  } from '#lib/api.ts';
  import EmailChoices from '#lib/components/EmailChoices.svelte';
  import { mailError } from '#lib/admin-mail.svelte.ts';
  import { createSessionScope } from '#lib/session-scope.ts';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import * as m from '#lib/paraglide/messages.js';

  const scope = createSessionScope();
  let prefs = $state.raw<EmailPreferences | null>(null);
  let busy = $state(false);
  let error = $state('');
  let saved = $state(false);
  let errorBox = $state<HTMLDivElement>();
  async function load() {
    const current = scope.begin();
    busy = true;
    error = '';
    saved = false;
    try {
      const result = await getEmailPreferences();
      if (current()) prefs = result;
    } catch (e) {
      if (current()) error = mailError(e);
    } finally {
      if (current()) busy = false;
    }
  }
  async function change(topic: EmailTopic, enabled: boolean) {
    if (!prefs || busy) return;
    const current = scope.begin();
    busy = true;
    error = '';
    saved = false;
    try {
      const result = await setEmailPreference(prefs.email, topic, enabled);
      if (current()) {
        prefs = result;
        saved = true;
      }
    } catch (e) {
      if (current()) {
        error = mailError(e);
        await tick();
        if (current()) errorBox?.focus();
      }
    } finally {
      if (current()) busy = false;
    }
  }
  onMount(() => {
    void load();
  });
  onDestroy(scope.dispose);
</script>

<section class="panel panel--ledger" aria-labelledby="mail-pref-title">
  <h2 class="card-title" id="mail-pref-title">{m.mail_prefs()}</h2>
  {#if prefs}
    <p class="body-text">
      {prefs.verified ? m.mail_pref_address({ email: prefs.email }) : m.mail_verify_first()}
    </p>
    <EmailChoices
      choices={prefs}
      serviceScope={prefs.service_scope}
      verified={prefs.verified}
      {busy}
      onchange={change}
    />
  {/if}
  {#if error}
    <div tabindex="-1" bind:this={errorBox}>
      <ErrorAlert message={error}>
        {#snippet action()}
          <button type="button" class="btn-ghost" onclick={load}>{m.common_retry()}</button>
        {/snippet}
      </ErrorAlert>
    </div>
  {/if}
  <p role="status">
    {#if busy}{prefs ? m.common_saving() : m.common_loading()}{:else if saved}<Check
        size={16}
        aria-hidden="true"
      />{m.settings_saved()}{/if}
  </p>
</section>

<style>
  .body-text {
    margin-bottom: var(--space-3);
  }
  [role='status'] {
    display: flex;
    gap: var(--space-1);
    align-items: center;
  }
  [role='status']:empty {
    margin: 0;
  }
</style>
