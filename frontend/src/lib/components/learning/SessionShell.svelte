<script lang="ts">
  import type { Snippet } from 'svelte';
  import { browser } from '$app/env';
  import { ArrowLeft, Pause, Play } from '@lucide/svelte';
  import SessionProgress from './SessionProgress.svelte';
  import ExitSessionDialog from './ExitSessionDialog.svelte';
  import { acceptsSessionEscape } from './keyboard';
  import { trackVisibleViewport } from '../visible-viewport';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    phaseLabel?: string;
    currentPromptIndex: number;
    totalPrompts: number;
    isPaused?: boolean;
    canPause?: boolean;
    complete?: boolean;
    review?: boolean;
    assessment?: boolean;
    checkInterrupted?: boolean;
    saveWouldInvalidateCheck?: boolean;
    busy?: boolean;
    onExit: () => void;
    onSaveLeave?: () => void;
    onExitRequest?: () => void;
    onExitCancel?: () => void;
    onPauseToggle?: () => void;
    children?: Snippet;
    pauseDetails?: Snippet;
    showExitConfirm?: boolean;
  }

  let {
    phaseLabel,
    currentPromptIndex = 0,
    totalPrompts = 1,
    isPaused = false,
    canPause = true,
    complete = false,
    review = false,
    assessment = false,
    checkInterrupted = false,
    saveWouldInvalidateCheck = false,
    busy = false,
    onExit = () => {},
    onSaveLeave,
    onExitRequest = () => {},
    onExitCancel = () => {},
    onPauseToggle = () => {},
    children,
    pauseDetails,
    showExitConfirm = $bindable(false)
  }: Props = $props();

  let confirmCheckSave = $state(false);
  let saveButton = $state<HTMLButtonElement | null>(null);
  let exitButton = $state<HTMLButtonElement | null>(null);
  let returnFocusTo = $state<HTMLElement | null>(null);

  const exitLabel = $derived.by(() => (review ? m.review_exit() : m.lesson_exit()));
  const pauseLabel = $derived.by(() => {
    if (isPaused && checkInterrupted) return m.check_continue_practice();
    if (isPaused) return assessment ? m.check_resume() : m.lesson_resume();
    return assessment ? m.mixed_pause() : review ? m.review_pause() : m.lesson_pause();
  });

  function handleExitClick() {
    if (showExitConfirm || busy) return;
    if (complete) return onExit();
    returnFocusTo =
      browser && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onExitRequest();
    showExitConfirm = true;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (showExitConfirm || confirmCheckSave || !acceptsSessionEscape(event)) return;
    event.preventDefault();
    if (assessment && !isPaused && !complete) onPauseToggle();
    else handleExitClick();
  }

  function handleConfirmExit() {
    showExitConfirm = false;
    onExit();
  }

  function handleCancelExit() {
    showExitConfirm = false;
    onExitCancel();
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  class={['session-shell', complete && 'session-shell--complete', assessment && 'assessment']}
  {@attach (shell) => {
    if (!window.visualViewport) return;
    let frame = 0;
    let previousHeight = 0;
    const stop = trackVisibleViewport(shell, {
      onChange: ({ height }) => {
        shell.style.setProperty(
          '--session-stage-space',
          height < 600 ? 'var(--space-6)' : 'calc(var(--space-8) * 3 + var(--space-2))'
        );
        const resized = previousHeight !== height;
        previousHeight = height;
        if (!resized || !assessment) return;
        // Keep the focused field above a native keyboard that changed height.
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active instanceof HTMLInputElement && shell.contains(active))
            active
              .closest('.answer-input-container')
              ?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        });
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      stop?.();
    };
  }}
>
  <header class="session-header" class:with-actions={!complete && Boolean(onSaveLeave)}>
    {#if !assessment}<button
        type="button"
        class="btn-icon"
        aria-label={exitLabel}
        title={exitLabel}
        disabled={busy}
        bind:this={exitButton}
        onclick={handleExitClick}
      >
        <ArrowLeft size={18} />
      </button>{/if}

    <div class="session-progress-container">
      <SessionProgress
        {phaseLabel}
        current={Math.min(currentPromptIndex + 1, totalPrompts)}
        total={totalPrompts}
      />
    </div>

    {#if (onSaveLeave && !complete) || canPause}
      <div class="header-actions">
        {#if onSaveLeave && !complete}<button
            type="button"
            class="btn-ghost"
            disabled={busy}
            bind:this={saveButton}
            onclick={() => {
              if (saveWouldInvalidateCheck) confirmCheckSave = true;
              else onSaveLeave();
            }}>{m.session_save_leave()}</button
          >{/if}
        {#if canPause}
          <button
            type="button"
            class="btn-icon"
            aria-label={pauseLabel}
            title={pauseLabel}
            onclick={onPauseToggle}
          >
            {#if isPaused}
              <Play size={18} />
            {:else}
              <Pause size={18} />
            {/if}
          </button>
        {/if}
      </div>
    {/if}
  </header>

  <div class="session-stage">
    <div class="session-content">
      {#if children}
        {@render children()}
      {/if}
      {#if assessment && isPaused}
        {#if pauseDetails}{@render pauseDetails()}{/if}
        <button type="button" class="btn-ghost" disabled={busy} onclick={handleExitClick}
          >{m.mixed_exit()}</button
        >
        <p>{m.check_end_hint()}</p>
      {/if}
    </div>
  </div>

  {#if assessment && onSaveLeave && !complete}
    <ExitSessionDialog
      isOpen={confirmCheckSave}
      title={m.check_save_title()}
      description={m.check_save_warning()}
      confirmLabel={m.session_save_leave()}
      cancelLabel={m.check_keep_checking()}
      onConfirm={() => {
        confirmCheckSave = false;
        onSaveLeave?.();
      }}
      onCancel={() => (confirmCheckSave = false)}
      returnFocusTo={saveButton}
    />
  {/if}
  <ExitSessionDialog
    isOpen={showExitConfirm}
    title={assessment ? m.check_end_title() : review ? m.review_leave_title() : undefined}
    description={assessment
      ? saveWouldInvalidateCheck
        ? m.check_end_checkpoint_warning()
        : m.check_end_description()
      : review
        ? m.review_leave_description()
        : undefined}
    onSaveLeave={onSaveLeave
      ? () => {
          showExitConfirm = false;
          onSaveLeave?.();
        }
      : undefined}
    cancelLabel={assessment ? m.check_keep_checking() : undefined}
    confirmLabel={assessment ? m.mixed_exit() : review ? m.review_exit() : undefined}
    onConfirm={handleConfirmExit}
    onCancel={handleCancelExit}
    {returnFocusTo}
    fallbackFocus={exitButton}
  />
</div>

<style>
  .session-shell.assessment {
    container-type: size;
    position: fixed;
    inset-inline: 0;
    top: 0;
    transform: translateY(var(--visible-top, 0px));
    height: var(--visible-height, 100dvh);
    min-height: 0;
    overflow-y: auto;
  }
  .assessment .session-stage {
    min-height: 0;
    overflow-y: auto;
  }
  .assessment .session-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 0;
  }
  .assessment .session-progress-container {
    margin: 0 auto 0 0;
    justify-content: flex-start;
    max-width: 5rem;
    min-width: 4rem;
  }
  .assessment .session-content {
    gap: var(--space-6);
    margin: 0;
  }
  .assessment .session-stage {
    align-items: safe center;
    /* Keep check chrome from inflating at 200% reader text. */
    padding: min(var(--space-6), 24px)
      max(min(var(--space-6), 24px), env(safe-area-inset-right, 0px)) min(var(--space-6), 24px)
      max(min(var(--space-6), 24px), env(safe-area-inset-left, 0px));
  }
  .assessment .session-header {
    padding: var(--space-5) max(var(--space-6), env(safe-area-inset-right, 0px)) var(--space-5)
      max(var(--space-6), env(safe-area-inset-left, 0px));
  }
  .assessment .session-header .btn-ghost {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .assessment .session-header button {
    color: var(--accent);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    font-size: var(--text-base);
    font-weight: 600;
  }
  .assessment .session-header :global(.progress-readout) {
    font-family: inherit;
    font-weight: 600;
    color: var(--text-primary);
  }
  @media (min-width: 768px) {
    .assessment .session-header {
      padding-inline: max(calc(var(--space-6) * 2), env(safe-area-inset-left, 0px))
        max(calc(var(--space-6) * 2), env(safe-area-inset-right, 0px));
    }
    .assessment .session-progress-container {
      max-width: 10rem;
    }
  }
  @media (max-height: 600px) {
    .assessment .session-stage {
      padding-top: var(--space-6);
    }
  }
  .assessment .session-header :global(.session-progress) {
    flex-direction: column-reverse;
    align-items: stretch;
    width: 100%;
    min-width: 4rem;
    gap: var(--space-2);
  }
  .assessment .session-header :global(.progress-bar-track) {
    flex: none;
  }
  .assessment .session-header :global(.progress-readout) {
    font-size: var(--text-base);
    text-align: left;
  }
  /* A short visual viewport must be able to scroll the header away with the prompt. */
  @container (height < 14rem) {
    .assessment .session-header {
      position: static;
      flex-shrink: 0;
    }
    .assessment .session-stage {
      flex: 1 0 auto;
      overflow: visible;
    }
  }
  .session-shell {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    min-height: 100vh;
    min-height: 100dvh;
    background-color: var(--bg-base);
    color: var(--text-primary);
    overflow-x: hidden;
  }

  .session-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(8rem, 14rem) minmax(0, 1fr);
    align-items: center;
    gap: var(--space-2);
    padding-top: calc(var(--space-3) + env(safe-area-inset-top, 0px));
    padding-right: calc(var(--space-4) + env(safe-area-inset-right, 0px));
    padding-bottom: var(--space-3);
    padding-left: calc(var(--space-4) + env(safe-area-inset-left, 0px));
    border-bottom: 1px solid var(--border);
    background-color: var(--bg-surface);
    position: sticky;
    top: 0;
    z-index: 50;
  }

  .session-header > .btn-icon {
    grid-column: 1;
    justify-self: start;
  }

  .session-progress-container {
    grid-column: 2;
    display: flex;
    justify-content: center;
    width: 100%;
    min-width: 0;
  }

  .header-actions {
    grid-column: 3;
    justify-self: end;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-2);
    min-width: 0;
  }

  .session-header button {
    min-width: var(--answer-target-min);
    min-height: var(--answer-target-min);
  }

  .session-stage {
    flex: 1;
    display: flex;
    justify-content: center;
    align-items: center;
    padding-top: var(--space-4);
    padding-right: calc(var(--space-4) + env(safe-area-inset-right, 0px));
    padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
    padding-left: calc(var(--space-4) + env(safe-area-inset-left, 0px));
  }

  .session-content {
    width: 100%;
    max-width: var(--session-max-width, 42rem);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    margin: auto 0;
  }

  /* A phone-keyboard prompt owns the visible viewport: the question, the
     answer field and the pinned dock share one column that never hides behind
     the app or system keyboard. */
  .session-shell:has(:global(.phone-response)) {
    --dock-inset: 0px;
    container-type: size;
    position: fixed;
    inset-inline: 0;
    top: 0;
    transform: translateY(var(--visible-top, 0px));
    height: var(--visible-height, 100dvh);
    min-height: 0;
    overflow: hidden;
  }
  .session-shell:has(:global(.phone-response)) .session-stage {
    flex: 1;
    min-height: 0;
    align-items: stretch;
    padding-block: 0;
  }
  .session-shell:has(:global(.phone-response)) .session-content {
    margin-block: 0;
    gap: 0;
    height: 100%;
  }
  /* A very short visible area (landscape with a keyboard) cannot fit a pinned
     tray; fall back to the scrollable flow so every control stays reachable. */
  @container (height < 14rem) {
    .session-shell:has(:global(.phone-response)) {
      overflow-y: auto;
      overflow-x: hidden;
    }
    .session-shell:has(:global(.phone-response)) .session-stage {
      flex: 0 0 auto;
      min-height: auto;
      overflow: visible;
    }
    .session-shell:has(:global(.phone-response)) .session-content {
      height: auto;
    }
    .session-shell:has(:global(.phone-response)) :global(.recognition.phone-response) {
      flex: none;
      min-height: auto;
      padding-bottom: 0;
    }
    .session-shell:has(:global(.phone-response)) :global(.recognition-main) {
      flex: none;
      min-height: auto;
      overflow: visible;
    }
    .session-shell:has(:global(.phone-response)) :global(.training-dock.docked) {
      position: static;
      max-height: none;
      overflow: visible;
      border-top: 0;
    }
  }

  .session-shell--complete .session-stage {
    align-items: flex-start;
    padding-top: var(--space-8);
  }
  .session-shell--complete .session-content {
    margin: 0;
  }

  @media (max-width: 480px) {
    .session-header {
      padding-top: calc(var(--space-2) + env(safe-area-inset-top, 0px));
      padding-right: calc(var(--space-3) + env(safe-area-inset-right, 0px));
      padding-bottom: var(--space-2);
      padding-left: calc(var(--space-3) + env(safe-area-inset-left, 0px));
    }
  }

  @container (width < 30rem) {
    :where(.session-shell:not(.assessment)) .with-actions {
      grid-template-columns: auto minmax(0, 1fr);
    }
    :where(.session-shell:not(.assessment)) .with-actions .header-actions {
      grid-column: 2;
      justify-self: end;
      max-width: 100%;
    }
    .with-actions .btn-ghost {
      white-space: normal;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    :where(.session-shell:not(.assessment)) .with-actions .session-progress-container {
      display: block;
      grid-column: 1 / -1;
      grid-row: 2;
      max-width: none;
      margin: 0;
    }
  }

  /* Keep the icon targets at touch size when enlarged text needs the middle column. */
  @container (width < 18rem) {
    .session-header:not(.with-actions) {
      grid-template-columns: 1fr 1fr;
    }
    .assessment .session-header:not(.with-actions) {
      display: flex;
    }
    .session-header:not(.with-actions) .header-actions {
      grid-column: 2;
      justify-self: end;
    }
    .session-header:not(.with-actions) .session-progress-container {
      grid-row: 2;
      grid-column: 1 / -1;
      max-width: none;
      margin: 0;
    }
    .assessment .session-stage {
      padding: min(var(--session-stage-space, var(--space-6)), 24px)
        max(16px, env(safe-area-inset-right, 0px)) max(16px, env(safe-area-inset-bottom, 0px))
        max(16px, env(safe-area-inset-left, 0px));
    }
    .session-header.with-actions {
      grid-template-columns: 48px minmax(0, 1fr);
      column-gap: 8px;
      padding-inline: max(8px, env(safe-area-inset-left, 0px))
        max(8px, env(safe-area-inset-right, 0px));
    }
    .session-header.with-actions .header-actions {
      gap: 8px;
      width: 100%;
    }
    .assessment .with-actions {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      padding-block: max(8px, env(safe-area-inset-top, 0px)) 8px;
    }
    .assessment .with-actions .header-actions {
      grid-column: 1;
      justify-self: stretch;
      justify-content: space-between;
    }
    .assessment .with-actions .session-progress-container {
      grid-column: 1;
      grid-row: 2;
      max-width: none;
      margin: 0;
    }
    .assessment .with-actions :global(.session-progress) {
      flex-direction: row;
      align-items: center;
    }
    .assessment .with-actions :global(.progress-bar-track) {
      flex: 1;
    }
    .with-actions .btn-icon {
      width: 48px;
      min-width: 48px;
      min-height: 48px;
      height: 48px;
      padding: 0;
      flex-shrink: 0;
    }
    .with-actions .btn-ghost {
      min-width: 0;
      min-height: 48px;
      padding: var(--space-1) 8px;
    }
  }
</style>
