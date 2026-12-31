<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { createSessionScope } from '#lib/session-scope.ts';
  import {
    login,
    register,
    registrationChoices,
    resetPassword,
    user,
    AuthStorageError,
    isAuthSessionCurrent
  } from '#lib/auth.ts';
  import { localizeApiError } from '#lib/errorLocalization.ts';
  import { goto } from '$app/navigation';
  import { PUBLIC_GOOGLE_CLIENT_ID } from '#lib/public-config.ts';
  import GoogleSignIn from '#lib/components/GoogleSignIn.svelte';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import PasswordInput from '#lib/components/PasswordInput.svelte';
  import EmailChoices from '#lib/components/EmailChoices.svelte';
  import RegistrationUsername from '#lib/components/RegistrationUsername.svelte';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  let { mode }: { mode: 'register' | 'login' } = $props();
  const registering = $derived(mode === 'register');
  const scope = createSessionScope();
  onDestroy(scope.dispose);

  let username = $state('');
  let choices = $state(registrationChoices());
  let email = $state('');
  let password = $state('');
  let confirmPassword = $state('');
  let err = $state('');
  let submitted = $state(false);
  let loading = $state(false);
  let authRevision = $state(0);
  let redirecting = $state(false);
  let recovery = $state<'email' | 'code' | null>(null);
  let code = $state('');
  let newPassword = $state('');
  let complete = $state(false);
  let googleSignup = $state(false);
  const title = $derived(
    recovery ? m.reset_title() : registering || googleSignup ? m.register_title() : m.login_title()
  );
  const subtitle = $derived(
    recovery === 'email'
      ? m.reset_intro()
      : recovery === 'code'
        ? m.reset_sent()
        : registering || googleSignup
          ? m.register_subtitle()
          : m.login_subtitle()
  );
  let googleEnabled = $state(false);
  onMount(() => {
    googleEnabled = Boolean(PUBLIC_GOOGLE_CLIENT_ID);
  });

  $effect(() => {
    if ($user) {
      redirecting = true;
      void goto(localizedHref('/morse/learn'), { replace: true });
    }
  });

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (loading) return;
    complete = false;
    let current = scope.begin();
    err = '';

    submitted = true;
    if (registering && password !== confirmPassword) return;

    loading = true;
    authRevision += 1;
    try {
      if (registering) await register(username, email, password, choices);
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

  function switchForm(step: typeof recovery) {
    recovery = step;
    code = newPassword = password = err = '';
    complete = false;
  }

  async function recover(event: SubmitEvent) {
    event.preventDefault();
    if (loading) return;
    loading = true;
    err = '';
    try {
      if (recovery === 'email') {
        await resetPassword(email);
        switchForm('code');
      } else {
        await resetPassword(email, { code, new_password: newPassword });
        username = email;
        switchForm(null);
        complete = true;
      }
    } catch (error) {
      err = localizeApiError(error, () => m.login_error_unknown());
    } finally {
      loading = false;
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

    {#if registering && submitted && password !== confirmPassword}
      <ErrorAlert message={m.register_error_mismatch()} />
    {:else if err}
      <ErrorAlert message={err} />
    {/if}

    {#if registering}
      <EmailChoices
        {choices}
        busy={loading}
        onchange={(topic, enabled) => (choices[topic] = enabled)}
      />
      <button type="submit" class="btn-primary" disabled={loading}>
        {loading ? m.register_submitting() : m.register_submit()}
      </button>
    {:else}
      <button type="submit" class="btn-primary" disabled={loading}>
        {loading ? m.login_submitting() : m.login_submit()}
      </button>
      <button
        class="link standalone-target"
        type="button"
        disabled={loading}
        onclick={() => {
          email = username.includes('@') ? username : '';
          switchForm('email');
        }}>{m.reset_forgot()}</button
      >
    {/if}
  </form>
{/snippet}

{#snippet recoveryForm()}
  <form onsubmit={recover} class="auth-form">
    <label class="field">
      <span class="label-text">{m.register_email_label()}</span>
      <input
        type="email"
        autocomplete="email"
        class="input"
        bind:value={email}
        readonly={loading || recovery === 'code'}
        maxlength="254"
        required
      />
    </label>
    {#if recovery === 'code'}
      <label class="field">
        <span class="label-text">{m.settings_email_verify_code_label()}</span>
        <input
          class="input"
          type="text"
          inputmode="numeric"
          pattern={'[0-9]{6}'}
          maxlength="6"
          autocomplete="one-time-code"
          bind:value={code}
          required
        />
      </label>
      <div class="field">
        <label class="label-text" for="reset-password">{m.settings_new_password_label()}</label>
        <PasswordInput
          id="reset-password"
          bind:value={newPassword}
          autocomplete="new-password"
          minlength={8}
          showLabel={m.login_password_show()}
          hideLabel={m.login_password_hide()}
        />
      </div>
    {/if}
    {#if err}
      <ErrorAlert message={err} />
    {/if}
    <button class="btn-primary" disabled={loading} type="submit"
      >{loading
        ? m.common_loading()
        : recovery === 'email'
          ? m.settings_email_verify_send_code()
          : m.reset_title()}</button
    >
    {#if recovery === 'code'}<button
        class="link standalone-target"
        disabled={loading}
        type="button"
        onclick={() => switchForm('email')}>{m.reset_retry()}</button
      >{/if}
  </form>
{/snippet}

{#if redirecting}
  <h1 class="sr-only">{title}</h1>
  <p class="page-narrow" role="status">{m.common_loading()}</p>
{:else}
  <div class="page-narrow auth-layout">
    <div class="auth-card max-w-[26rem] mx-auto p-0" class:with-google={googleEnabled && !recovery}>
      <h1 class="page-title auth-title">{title}</h1>
      <p class="body-text auth-subtitle">{subtitle}</p>

      {#if recovery}
        {@render recoveryForm()}
      {:else if googleEnabled}
        <GoogleSignIn
          disabled={loading}
          {authRevision}
          {passwordForm}
          onSignupChange={(active) => (googleSignup = active)}
        />
      {:else}
        {@render passwordForm()}
      {/if}

      <p class="body-text auth-footer-text" hidden={googleSignup}>
        {#if recovery}
          <button
            class="link standalone-target"
            disabled={loading}
            type="button"
            onclick={() => switchForm(null)}>{m.register_login_link()}</button
          >
        {:else if registering}
          {m.register_has_account()}
          <a href={localizedHref('/login')} class="link standalone-target"
            >{m.register_login_link()}</a
          >
        {:else}
          {m.login_no_account()}
          <a href={localizedHref('/register')} class="link standalone-target"
            >{m.login_register_link()}</a
          >
        {/if}
      </p>
      {#if complete}<p role="status">{m.reset_success()}</p>{/if}
      <p class="body-text auth-footer-text">
        <a class="link standalone-target" href={localizedHref('/privacy')}>{m.privacy_title()}</a>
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
