<script lang="ts">
  import { onDestroy } from 'svelte';
  import { createSessionScope } from '#lib/session-scope.ts';
  import { resetPassword, login, user, AuthStorageError, isAuthSessionCurrent } from '#lib/auth.ts';
  import { localizeApiError } from '#lib/errorLocalization.ts';
  import { goto } from '$app/navigation';
  import AuthCard from '#lib/components/AuthCard.svelte';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import PasswordInput from '#lib/components/PasswordInput.svelte';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';

  const scope = createSessionScope();
  onDestroy(scope.dispose);

  let username = $state('');
  let password = $state('');
  let err = $state('');
  let loading = $state(false);
  let authRevision = $state(0);
  let redirecting = $state(false);

  // A signed-in visitor has nothing to do here; send them home instead of
  // showing a login form for an account they're already in.
  $effect(() => {
    if ($user) {
      redirecting = true;
      void goto(localizedHref('/'), { replace: true });
    }
  });

  let recovery = $state<'email' | 'code' | null>(null);
  let email = $state('');
  let code = $state('');
  let newPassword = $state('');
  let complete = $state(false);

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

  async function handleLogin(e: SubmitEvent) {
    e.preventDefault();
    if (loading) return;
    complete = false;
    let current = scope.begin();
    err = '';
    loading = true;
    authRevision += 1;
    try {
      await login(username, password);
    } catch (error) {
      if (
        error instanceof AuthStorageError &&
        error.session &&
        isAuthSessionCurrent(error.session)
      ) {
        current = scope.capture();
      }
      if (!current() || (error instanceof Error && error.name === 'AbortError')) return;
      err = localizeApiError(error, () => m.login_error_unknown());
    } finally {
      if (current()) loading = false;
    }
  }
</script>

{#if redirecting}
  <h1 class="sr-only">{m.login_title()}</h1>
  <p class="page-narrow" role="status">{m.common_loading()}</p>
{:else if recovery}
  <AuthCard
    title={m.reset_title()}
    subtitle={recovery === 'email' ? m.reset_intro() : m.reset_sent()}
    allowGoogle={false}
    {loading}
    {authRevision}
  >
    <form onsubmit={recover} class="auth-form">
      <label class="field"
        ><span class="label-text">{m.register_email_label()}</span>
        <input
          type="email"
          autocomplete="email"
          class="input"
          bind:value={email}
          readonly={loading || recovery === 'code'}
          maxlength="254"
          required
        /></label
      >
      {#if recovery === 'code'}
        <label class="field"
          ><span class="label-text">{m.settings_email_verify_code_label()}</span>
          <input
            class="input"
            type="text"
            inputmode="numeric"
            pattern={'[0-9]{6}'}
            maxlength="6"
            autocomplete="one-time-code"
            bind:value={code}
            required
          /></label
        >
        <div class="field">
          <label class="label-text" for="reset-password">{m.settings_new_password_label()}</label>
          <PasswordInput
            id="reset-password"
            bind:value={newPassword}
            autocomplete="new-password"
            minlength={8}
            required
            showLabel={m.login_password_show()}
            hideLabel={m.login_password_hide()}
          />
        </div>
      {/if}
      {#if err}<ErrorAlert message={err} />{/if}
      <button class="btn-primary" disabled={loading} type="submit"
        >{loading
          ? m.common_loading()
          : recovery === 'email'
            ? m.settings_email_verify_send_code()
            : m.reset_title()}</button
      >
      {#if recovery === 'code'}<button
          class="link"
          disabled={loading}
          type="button"
          onclick={() => switchForm('email')}>{m.reset_retry()}</button
        >{/if}
    </form>
    {#snippet footer()}<button class="link" disabled={loading} onclick={() => switchForm(null)}
        >{m.register_login_link()}</button
      >{/snippet}
  </AuthCard>
{:else}
  <AuthCard title={m.login_title()} subtitle={m.login_subtitle()} {loading} {authRevision}>
    {#if complete}<p role="status">{m.reset_success()}</p>{/if}
    <form onsubmit={handleLogin} class="auth-form">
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

      <div class="field">
        <label for="login-password" class="label-text">{m.login_password_label()}</label>
        <PasswordInput
          id="login-password"
          bind:value={password}
          placeholder={m.login_password_placeholder()}
          autocomplete="current-password"
          required
          showLabel={m.login_password_show()}
          hideLabel={m.login_password_hide()}
        />
      </div>

      {#if err}
        <ErrorAlert message={err} />
      {/if}

      <button type="submit" class="btn-primary" disabled={loading}>
        {loading ? m.login_submitting() : m.login_submit()}
      </button>
      <button
        class="link"
        type="button"
        disabled={loading}
        onclick={() => {
          email = username.includes('@') ? username : '';
          switchForm('email');
        }}>{m.reset_forgot()}</button
      >
    </form>

    {#snippet footer()}
      {m.login_no_account()}
      <a href={localizedHref('/register')} class="link">{m.login_register_link()}</a>
    {/snippet}
  </AuthCard>
{/if}
