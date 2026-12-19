<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import type { AnswerSource } from '../../training/v2/types';
  import TrainingDock from '../TrainingDock.svelte';
  import ReplayButton from './ReplayButton.svelte';
  import type { phoneKeyboard } from '../phone-keyboard.svelte';
  import { acceptsAnswerReplay } from './keyboard';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    lessonCharacters?: readonly string[];
    keyboard: ReturnType<typeof phoneKeyboard>;
    listening: boolean;
    onNativeFocusChange: (focused: boolean) => void;
    disabled?: boolean;
    expectedLength?: number;
    autoFocus?: boolean;
    value?: string;
    /** Extra line under the instruction: check warnings and the skip action. */
    meta?: Snippet;
    replayDescribedBy?: string;
    onReplay?: () => void;
    onSubmit: (text: string, mode: AnswerSource) => void;
  }

  let {
    lessonCharacters,
    keyboard,
    listening,
    onNativeFocusChange,
    disabled = false,
    expectedLength = 1,
    autoFocus = true,
    value = $bindable(''),
    meta,
    replayDescribedBy,
    onReplay = () => {},
    onSubmit = () => {}
  }: Props = $props();

  let outsideLesson = $state(false);
  let composing = false;
  let field = $state<HTMLInputElement | null>(null);
  const inputId = $props.id();
  let inputLength = $derived(
    Number.isFinite(expectedLength) ? Math.max(1, Math.trunc(expectedLength)) : 1
  );

  function focusWhenReady(input: HTMLInputElement) {
    if (disabled || !autoFocus) return;
    let active = true;
    let frame = 0;
    const focus = () => {
      if (!active || disabled || !autoFocus) return;
      input.focus({ preventScroll: keyboard.active });
    };
    void tick().then(() => {
      focus();
      // The dock may still be measuring on the frame after mount; focus again
      // so a remount during keyboard changes never leaves the field inactive.
      frame = requestAnimationFrame(() => {
        if (document.activeElement === input) return;
        focus();
      });
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }

  /** Feed the measured field width to the replay control's absolute slot. */
  function trackAnswerWidth(input: HTMLInputElement) {
    const line = input.closest<HTMLElement>('.answer-line');
    if (!line) return;
    const update = () => {
      line.style.setProperty('--answer-width', `${input.getBoundingClientRect().width}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(input);
    update();
    return () => {
      observer.disconnect();
      line.style.removeProperty('--answer-width');
    };
  }

  /**
   * Keep the field inside the visible area above the app keyboard. The dock's
   * height settles after mount, so follow its resizes instead of scrolling once.
   */
  function revealField(input: HTMLInputElement) {
    if (!keyboard.active) return;
    const scroller = input.closest<HTMLElement>('.recognition-main');
    if (!scroller) return;
    const keepVisible = () => {
      const fieldBox = input.getBoundingClientRect();
      const scrollBox = scroller.getBoundingClientRect();
      if (fieldBox.bottom > scrollBox.bottom - 8 || fieldBox.top < scrollBox.top + 8)
        input.scrollIntoView({ block: 'center', behavior: 'instant' });
    };
    const observer = new ResizeObserver(keepVisible);
    observer.observe(scroller);
    const frame = requestAnimationFrame(keepVisible);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }

  function handleInput(event: Event) {
    if (listening) {
      // Some mobile IMEs emit a non-cancelable edit even when beforeinput is guarded.
      if (field) field.value = value;
      return;
    }
    if (disabled || composing || (event as InputEvent).isComposing) return;
    edit((event.target as HTMLInputElement).value, 'keyboard');
  }

  function edit(text: string, source: AnswerSource) {
    const clean = text.trim().toUpperCase();
    outsideLesson = Boolean(
      lessonCharacters && [...clean].some((ch) => !lessonCharacters.includes(ch))
    );
    if (outsideLesson) {
      if (field) field.value = value;
      return;
    }
    value = clean;
    if (field && field.value !== clean) field.value = clean;

    // Auto-submit when expected single character or group length is reached.
    // IME composition never reaches this path: handleInput ignores composing edits.
    if (clean.length === inputLength) {
      submit(clean, source);
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (disabled || listening || composing || event.isComposing || event.keyCode === 229) return;

    if (acceptsAnswerReplay(event)) {
      event.preventDefault();
      event.stopPropagation();
      onReplay();
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (
        !event.repeat &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        value.length === inputLength
      ) {
        submit(value, 'keyboard');
      }
    }
  }

  function submit(text: string, mode: AnswerSource) {
    if (disabled || text.trim() === '') return;
    const finalVal = text.trim().toUpperCase();
    value = '';
    if (field) field.value = '';
    onSubmit(finalVal, mode);
  }
</script>

<div class="flex flex-col items-center w-full">
  <div class="flex flex-col items-center gap-3 w-full" class:phone-answer={keyboard.available}>
    <div class="answer-line">
      <!-- Switching keyboards replaces the editable node so iOS re-opens the right one. -->
      {#key keyboard.active}
        <input
          bind:this={field}
          {@attach focusWhenReady}
          {@attach revealField}
          {@attach trackAnswerWidth}
          type="text"
          class="answer-field"
          class:single={inputLength === 1}
          {value}
          {disabled}
          aria-disabled={listening || undefined}
          maxlength={inputLength}
          style:--answer-length={inputLength}
          autocomplete="off"
          autocorrect="off"
          readonly={keyboard.active}
          inputmode={keyboard.active ? 'none' : 'text'}
          enterkeyhint="done"
          autocapitalize="characters"
          spellcheck="false"
          aria-label={m.lesson_answer_label()}
          aria-describedby={disabled || listening ? undefined : `${inputId}-instruction`}
          onfocus={() => onNativeFocusChange(keyboard.available && !keyboard.active)}
          onblur={() => onNativeFocusChange(false)}
          onbeforeinput={(event) => {
            if (listening) event.preventDefault();
          }}
          oninput={handleInput}
          onkeydown={handleKeydown}
          oncompositionstart={() => (composing = true)}
          oncompositionend={(event) => {
            composing = false;
            handleInput(event);
          }}
        />
      {/key}
      <span class="answer-replay" class:listening>
        <ReplayButton {onReplay} describedBy={replayDescribedBy} disabled={disabled || listening} />
      </span>
    </div>
    <div
      class="input-instruction type-xs text-muted"
      class:listening
      id={`${inputId}-instruction`}
      hidden={disabled}
    >
      <span role="status"
        >{#if outsideLesson && lessonCharacters}
          {m.lesson_outside_set({ characters: lessonCharacters.join(', ') })}
        {:else}{keyboard.available
            ? inputLength === 1
              ? m.training_answer_single()
              : m.training_answer_group({ count: inputLength })
            : inputLength === 1
              ? m.lesson_type_character()
              : m.lesson_type_group({ count: inputLength })}{/if}</span
      >
    </div>
  </div>
</div>

{#if meta}{@render meta()}{/if}

<TrainingDock mode={keyboard} {lessonCharacters} {field} onEdit={edit} controls {disabled} />

<style>
  .phone-answer {
    gap: var(--space-2);
  }

  .answer-line {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
  }

  .answer-field {
    /* Width follows the expected answer length; height is shared with the
       single-character field through --answer-field-height. */
    width: min(100%, calc(var(--answer-length) * 1.1em + var(--space-6)));
    /* Reserved side space keeps the field optically centred while the compact
       replay control sits immediately to its right at every width. */
    max-width: calc(100% - 2 * (var(--answer-field-replay-size) + var(--answer-field-replay-gap)));
    min-width: 5.5rem;
    height: var(--answer-field-height);
    background-color: var(--input-bg);
    border: var(--answer-field-border-width) solid var(--border-control);
    border-radius: var(--answer-field-radius);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--answer-field-font-size);
    font-weight: 700;
    text-align: center;
    text-transform: uppercase;
    transition: border-color var(--transition-fast);
  }

  /* Single-character recalls stay square at every supported height. */
  .answer-field.single {
    width: var(--answer-field-height);
    min-width: var(--answer-field-height);
  }

  .answer-field:focus {
    border-color: var(--focus-color);
    outline: none;
    box-shadow: var(--focus-ring);
  }

  .answer-field:disabled {
    background-color: var(--control-disabled-bg);
    color: var(--control-disabled-fg);
    cursor: not-allowed;
  }

  .answer-replay {
    position: absolute;
    left: calc(50% + var(--answer-width, 0px) / 2 + var(--answer-field-replay-gap));
    top: 50%;
    display: flex;
    transform: translateY(-50%);
  }
  .answer-replay.listening {
    visibility: hidden;
  }
  .input-instruction.listening {
    visibility: hidden;
  }

  @media (max-width: 359px) {
    .answer-replay {
      left: calc(50% + var(--answer-width, 0px) / 2 + var(--space-1));
    }
    .answer-field {
      /* Same height token, slightly tighter reserve on very narrow screens. */
      max-width: calc(100% - 2 * (var(--answer-field-replay-size) + var(--space-1)));
    }
  }
</style>
