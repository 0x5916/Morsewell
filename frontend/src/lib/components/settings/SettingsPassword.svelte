<script lang="ts">
  import { onDestroy } from 'svelte';
  import { updatePassword } from '#lib/api.ts';
  import { createSessionScope } from '#lib/session-scope.ts';
  import { localizeApiError } from '#lib/errorLocalization.ts';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import SaveButton from '#lib/components/SaveButton.svelte';
  import * as m from '#lib/paraglide/messages.js';

  const sessionScope = createSessionScope();
  onDestroy(sessionScope.dispose);

  const fields = [
    ['current', m.settings_current_password_label],
    ['next', m.settings_new_password_label],
    ['confirm', m.settings_confirm_new_password_label]
  ] as const;
  let passwords = $state({ current: '', next: '', confirm: '' });
  let passwordSaving = $state(false);
  let passwordError = $state('');
  let passwordSaved = $state(false);

  const passwordDirty = $derived(Object.values(passwords).some((value) => value.trim() !== ''));

  async function savePassword(e: SubmitEvent) {
    e.preventDefault();
    if (!passwordDirty || passwordSaving) return;
    passwordSaved = false;
    passwordError =
      passwords.next.length < 8
        ? m.settings_password_min_length()
        : passwords.next !== passwords.confirm
          ? m.register_error_mismatch()
          : '';
    if (passwordError) return;

    const current = sessionScope.capture();
    passwordSaving = true;
    try {
      await updatePassword(passwords.current, passwords.next);
      if (!current()) return;
      passwords = { current: '', next: '', confirm: '' };
      passwordSaved = true;
      sessionScope.later(() => (passwordSaved = false), 3000);
    } catch (err) {
      if (!current()) return;
      passwordError = localizeApiError(err, () => m.settings_save_error());
    } finally {
      if (current()) passwordSaving = false;
    }
  }
</script>

<details class="panel panel--ledger ui-disclosure">
  <summary>{m.settings_password_section()}</summary>
  <form onsubmit={savePassword} class="settings-form flex flex-col gap-3 mt-2">
    {#each fields as [key, label] (key)}
      <label class="field">
        <span class="label-text">{label()}</span>
        <input
          type="password"
          bind:value={passwords[key]}
          disabled={passwordSaving}
          class="input"
          minlength="8"
          autocomplete={key === 'current' ? 'current-password' : 'new-password'}
          required
        />
      </label>
    {/each}
    {#if passwordError}
      <ErrorAlert message={passwordError} />
    {/if}
    {#if passwordDirty || passwordSaving || passwordSaved}
      <div class="settings-action-row flex justify-end">
        <SaveButton saving={passwordSaving} saved={passwordSaved} />
      </div>
    {/if}
  </form>
</details>
