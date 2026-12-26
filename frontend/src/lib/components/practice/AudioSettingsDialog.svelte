<script lang="ts">
  import { X } from '@lucide/svelte';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import { normalizePlaybackSettings } from '#lib/practice/playback.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { dialogFocusables, dialogFocusTarget } from '../dialog-focus';

  type NumericAudioKey = 'charWpm' | 'effWpm' | 'freq' | 'startDelay';

  interface Props {
    isOpen: boolean;
    charWpm: number;
    effWpm: number;
    freq: number;
    startDelay: number;
    volume: number;
    returnFocusTo?: HTMLElement | null;
    onClose: () => void;
    onCommitSetting: (key: NumericAudioKey, value: number) => Promise<boolean>;
    onVolumeChange: (volume: number) => void;
  }

  let {
    isOpen = false,
    charWpm,
    effWpm,
    freq,
    startDelay,
    volume,
    returnFocusTo = null,
    onClose,
    onCommitSetting,
    onVolumeChange
  }: Props = $props();

  const dialogId = $props.id();
  let dialogEl = $state<HTMLDialogElement | null>(null);
  let heading = $state<HTMLHeadingElement | null>(null);
  let pending = false;
  let backdropPress: boolean | null = null;

  const normalized = $derived(
    normalizePlaybackSettings({ charWpm, effWpm, freq, volume, startDelay })
  );

  $effect(() => {
    if (!dialogEl) return;
    if (isOpen && !dialogEl.open) {
      dialogEl.showModal();
      heading?.focus({ preventScroll: true });
      dialogEl.scrollTo({ top: 0, behavior: 'instant' });
    } else if (!isOpen && dialogEl.open) {
      dialogEl.close();
      if (returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
    }
  });

  function isOutsideDialog(event: MouseEvent | PointerEvent) {
    if (!dialogEl) return false;
    const { left, right, top, bottom } = dialogEl.getBoundingClientRect();
    return (
      event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom
    );
  }

  function handlePointerDown(event: PointerEvent) {
    backdropPress = event.target === dialogEl && isOutsideDialog(event);
  }

  function handleBackdropClick(event: MouseEvent) {
    const startedOnBackdrop = backdropPress;
    backdropPress = null;
    if (startedOnBackdrop === false) return;
    if (event.target !== dialogEl || !isOutsideDialog(event)) return;
    onClose();
  }

  function handleKeydown(event: KeyboardEvent) {
    event.stopPropagation();
    if (
      event.key === 'Escape' &&
      (event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey)
    ) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'Tab' || !dialogEl) return;
    const target = dialogFocusTarget(
      dialogFocusables(dialogEl),
      dialogEl.ownerDocument.activeElement as HTMLElement | null,
      event.shiftKey,
      dialogEl
    );
    if (target) {
      event.preventDefault();
      target.focus();
    }
  }

  function handleVolumeInput(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    onVolumeChange(normalizePlaybackSettings({ volume: input.valueAsNumber }).volume);
  }

  async function handleSettingChange(key: NumericAudioKey, event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const next = normalizePlaybackSettings({ ...normalized, [key]: input.valueAsNumber });
    input.value = String(normalized[key]);
    if (pending || next[key] === normalized[key]) return;
    pending = true;
    try {
      const applied = await onCommitSetting(key, next[key]);
      if (applied) input.value = String(next[key]);
    } finally {
      pending = false;
    }
  }
</script>

<dialog
  class="audio-dialog"
  aria-labelledby={`${dialogId}-title`}
  bind:this={dialogEl}
  oncancel={(event) => {
    event.preventDefault();
    onClose();
  }}
  onpointerdown={handlePointerDown}
  onclick={handleBackdropClick}
  onkeydown={handleKeydown}
>
  <header class="audio-dialog-head">
    <h2 id={`${dialogId}-title`} class="audio-dialog-title" tabindex="-1" bind:this={heading}>
      {m.practice_audio_heading()}
    </h2>
    <button
      type="button"
      class="audio-dialog-close"
      aria-label={m.overlay_close()}
      title={m.overlay_close()}
      onclick={onClose}
    >
      <X size={18} aria-hidden="true" />
    </button>
  </header>

  <div class="audio-dialog-body">
    <label class="audio-field">
      <span class="label-text">{m.trainer_label_char_wpm()}</span>
      <input
        type="number"
        value={normalized.charWpm}
        min="5"
        max="50"
        class="input audio-number-input"
        onchange={(event) => void handleSettingChange('charWpm', event)}
      />
    </label>
    <label class="audio-field">
      <span class="label-text">{m.trainer_label_eff_wpm()}</span>
      <input
        type="number"
        value={normalized.effWpm}
        min="5"
        max={normalized.charWpm}
        class="input audio-number-input"
        onchange={(event) => void handleSettingChange('effWpm', event)}
      />
    </label>
    <label class="audio-field">
      <span class="label-text">{m.trainer_label_freq()}</span>
      <input
        type="number"
        value={normalized.freq}
        min="300"
        max="2000"
        class="input audio-number-input"
        onchange={(event) => void handleSettingChange('freq', event)}
      />
    </label>
    <label class="audio-field">
      <span class="label-text">{m.trainer_label_start_delay()}</span>
      <input
        type="number"
        value={normalized.startDelay}
        min="0"
        max="10"
        step="0.5"
        class="input audio-number-input"
        onchange={(event) => void handleSettingChange('startDelay', event)}
      />
    </label>
    <label class="audio-field audio-field--wide">
      <span class="label-text">{m.player_volume()}</span>
      <div class="audio-volume-row">
        <input
          type="range"
          value={normalized.volume}
          min="0"
          max="1"
          step="0.05"
          class="audio-volume-slider"
          oninput={handleVolumeInput}
        />
        <span class="audio-volume-value">{Math.round(normalized.volume * 100)}%</span>
      </div>
    </label>
  </div>

  <footer class="audio-dialog-footer">
    <p class="audio-dialog-note">{m.practice_audio_visit()}</p>
    <div class="audio-dialog-actions">
      <a class="link-quiet" href={localizedHref('/settings#sound-defaults')}
        >{m.settings_sound_defaults()}</a
      >
      <button type="button" class="btn-ghost" onclick={onClose}>{m.news_done()}</button>
    </div>
  </footer>
</dialog>

<style>
  :global(body:has(dialog.audio-dialog[open])) {
    overflow: hidden;
  }

  .audio-dialog::backdrop {
    background: color-mix(in srgb, var(--bg-base) 72%, transparent);
  }

  .audio-dialog {
    margin: auto;
    padding: 0;
    width: min(26rem, calc(100% - 2 * var(--space-4)));
    max-height: calc(
      100dvh - 2 * var(--space-4) - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px)
    );
    background: var(--bg-surface);
    color: var(--text-primary);
    border: 1px solid var(--border-card);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    container-type: inline-size;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .audio-dialog[open] {
    display: flex;
    flex-direction: column;
  }

  .audio-dialog-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-2) var(--space-3) var(--space-5);
    border-bottom: 1px solid var(--border);
  }

  .audio-dialog-title {
    margin: 0;
    min-width: 0;
    font-size: var(--text-lg);
    line-height: var(--leading-snug);
    color: var(--text-primary);
  }

  .audio-dialog-title:focus:not(:focus-visible) {
    outline: none;
  }

  .audio-dialog-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    min-width: 2.75rem;
    min-height: 2.75rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    transition:
      color var(--transition-fast),
      background-color var(--transition-fast);
  }

  .audio-dialog-close:hover {
    color: var(--text-primary);
    background: var(--bg-inset);
  }

  .audio-dialog-close:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }

  .audio-dialog-body {
    padding: var(--space-4) var(--space-5);
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-3) var(--space-4);
  }

  .audio-field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }

  .audio-field--wide {
    grid-column: 1 / -1;
  }

  .audio-number-input {
    min-height: 2.75rem;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }

  .audio-volume-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-3);
  }

  .audio-volume-slider {
    width: 100%;
    min-height: 2.75rem;
    margin: 0;
    accent-color: var(--text-secondary);
    cursor: pointer;
  }

  .audio-volume-value {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    min-width: 3.5ch;
    text-align: right;
  }

  .audio-dialog-footer {
    padding: var(--space-3) var(--space-5) var(--space-4);
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .audio-dialog-note {
    margin: 0;
    font-size: var(--text-xs);
    line-height: var(--leading-snug);
    color: var(--text-muted);
  }

  .audio-dialog-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  @container (width < 17rem) {
    .audio-dialog-head {
      padding-inline: var(--space-4) var(--space-2);
    }

    .audio-dialog-body {
      padding-inline: var(--space-4);
      grid-template-columns: minmax(0, 1fr);
    }

    .audio-dialog-footer {
      padding-inline: var(--space-4);
    }
  }
</style>
