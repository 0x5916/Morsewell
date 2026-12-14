<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { createSessionScope } from '#lib/session-scope.ts';
  import { login, register, user, AuthStorageError, isAuthSessionCurrent } from '#lib/auth.ts';
  import { localizeApiError } from '#lib/errorLocalization.ts';
  import { goto } from '$app/navigation';
  import { PUBLIC_GOOGLE_CLIENT_ID } from '#lib/public-config.ts';
  import GoogleSignIn from '#lib/components/GoogleSignIn.svelte';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import PasswordInput from '#lib/components/PasswordInput.svelte';
  import RegistrationUsername from '#lib/components/RegistrationUsername.svelte';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  let { mode }: { mode: 'register' | 'login' } = $props();
  const registering = $derived(mode === 'register');
  const title = $derived(registering ? m.register_title() : m.login_title());
  const scope = createSessionScope();
  onDestroy(scope.dispose);

  let username = $state('');
  let email = $state('');
  let password = $state('');
  let confirmPassword = $state('');
  let err = $state('');
  let loading = $state(false);
  let authRevision = $state(0);
  let redirecting = $state(false);

  let googleEnabled = $state(false);
  onMount(() => {
    googleEnabled = Boolean(PUBLIC_GOOGLE_CLIENT_ID);
  });

  $effect(() => {
    if ($user) {
      redirecting = true;
      void goto(localizedHref('/'), { replace: true });
    }
  });

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (loading) return;
    let current = scope.begin();
    err = '';

    if (registering && password !== confirmPassword) {
      err = m.register_error_mismatch();
      return;
    }

    loading = true;
    authRevision += 1;
    try {
      if (registering) await register(username, email, password);
      else await login(username, password);
    } catch (error) {
      if (
        error instanceof AuthStorageError &&
        error.session &&
        isAuthSessionCurrent(error.session)
      ) {
        current = scope.capture();
      }
      if (!current() || (error instanceof Error && error.name === 'AbortError')) return;
      err = localizeApiError(error, registering ? m.register_error_unknown : m.login_error_unknown);
    } finally {
      if (current()) loading = false;
    }
  }
</script>

{#snippet passwordForm()}
  <form onsubmit={handleSubmit} class="auth-form">
    {#if registering}
      <RegistrationUsername label={m.register_username_label()} bind:value={username} />

      <label class="field">
        <span class="label-text">{m.register_email_label()}</span>
        <input
          type="email"
          bind:value={email}
          class="input"
          placeholder={m.register_email_placeholder()}
          autocomplete="email"
          required
        />
      </label>
    {:else}
      <label class="field">
        <span class="label-text">{m.login_username_label()}</span>
        <input
          type="text"
          bind:value={username}
          class="input"
          placeholder={m.login_username_placeholder()}
          autocomplete="username"
          required
        />
      </label>
    {/if}
    <div class="field">
      <label for="{mode}-password" class="label-text">
        {registering ? m.register_password_label() : m.login_password_label()}
      </label>
      <PasswordInput
        id="{mode}-password"
        bind:value={password}
        placeholder={registering
          ? m.register_password_placeholder()
          : m.login_password_placeholder()}
        autocomplete={registering ? 'new-password' : 'current-password'}
        minlength={registering ? 8 : undefined}
        showLabel={registering ? m.register_password_show() : m.login_password_show()}
        hideLabel={registering ? m.register_password_hide() : m.login_password_hide()}
      />
    </div>

    {#if registering}
      <div class="field">
        <label for="register-confirm-password" class="label-text"
          >{m.register_confirm_label()}</label
        >
        <PasswordInput
          id="register-confirm-password"
          bind:value={confirmPassword}
          placeholder={m.register_confirm_placeholder()}
          autocomplete="new-password"
          minlength={8}
          showLabel={m.register_confirm_show()}
          hideLabel={m.register_confirm_hide()}
        />
      </div>
    {/if}

    {#if err}
      <ErrorAlert message={err} />
    {/if}

    {#if registering}
      <p id="register-email-notice" class="body-text">{m.signup_email_notice()}</p>
      <button
        type="submit"
        class="btn-primary"
        aria-describedby="register-email-notice"
        disabled={loading}
      >
        {loading ? m.register_submitting() : m.register_submit()}
      </button>
    {:else}
      <button type="submit" class="btn-primary" disabled={loading}>
        {loading ? m.login_submitting() : m.login_submit()}
      </button>
    {/if}
  </form>
{/snippet}

{#if redirecting}
  <h1 class="sr-only">{title}</h1>
  <p class="page-narrow" role="status">{m.common_loading()}</p>
{:else}
  <div class="page-narrow auth-layout">
    <div class="auth-card max-w-[26rem] mx-auto p-0" class:with-google={googleEnabled}>
      <h1 class="page-title auth-title">{title}</h1>
      <p class="body-text auth-subtitle">
        {registering ? m.register_subtitle() : m.login_subtitle()}
      </p>

      {#if googleEnabled}
        <GoogleSignIn disabled={loading} {authRevision} {passwordForm} />
      {:else}
        {@render passwordForm()}
      {/if}

      <p class="body-text auth-footer-text">
        {#if registering}
          {m.register_has_account()}
          <a href={localizedHref('/login')} class="link">{m.register_login_link()}</a>
        {:else}
          {m.login_no_account()}
          <a href={localizedHref('/register')} class="link">{m.login_register_link()}</a>
        {/if}
      </p>
      <p class="body-text auth-footer-text">
        <a class="link" href={localizedHref('/privacy')}>{m.privacy_title()}</a>
      </p>
    </div>
  </div>
{/if}

<style>
  .auth-card.with-google {
    max-width: min(26rem, 400px);
  }

  .auth-title {
    margin-bottom: var(--space-2);
  }

  .auth-subtitle {
    margin-bottom: var(--space-4);
  }

  .auth-footer-text {
    margin: var(--space-4) 0 0;
    text-align: center;
  }
</style>
