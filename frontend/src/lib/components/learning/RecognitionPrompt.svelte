<script lang="ts">
  import { Check, CircleAlert, Play, Volume2 } from '@lucide/svelte';
  import type { GuidedSessionPhase } from '../../training/v2/guided-session';
  import { acceptsSessionShortcut } from './keyboard';
  import CharacterGrid from './CharacterGrid.svelte';
  import AnswerInput from './AnswerInput.svelte';
  import ReplayButton from './ReplayButton.svelte';
  import { phoneKeyboard } from '../phone-keyboard.svelte';
  import type { AnswerSource } from '../../training/v2/types';
  import * as m from '#lib/paraglide/messages.js';
  import { MORSE } from '../../training/sequence';
  import { getLocale } from '#lib/paraglide/runtime.js';

  interface Props {
    phase: GuidedSessionPhase;
    lessonCharacters?: readonly string[];
    typed?: boolean;
    onSkip?: () => void;
    scored: boolean;
    coaching?: boolean;
    assessment?: boolean;
    firstRecall?: boolean;
    introduceFormat?: boolean;
    canPlayNextSound?: boolean;
    replayed?: boolean;
    draft?: string;
    restoredUnscored?: boolean;
    latencyMs?: number;
    options: string[];
    expected: string;
    entered?: string;
    isCorrect?: boolean;
    playingCharacter: string | null;
    audioError: string | null;
    onPlay: () => void;
    onReplay: () => void;
    onSelect: (character: string) => void;
    onSubmit: (text: string, mode: AnswerSource) => void;
    onHear: (character: string) => void;
    onContinue: () => void;
  }

  let {
    phase,
    lessonCharacters,
    typed = false,
    onSkip,
    scored,
    coaching = false,
    assessment = false,
    firstRecall = false,
    introduceFormat = false,
    canPlayNextSound = false,
    replayed = false,
    draft = $bindable(''),
    restoredUnscored = false,
    latencyMs,
    options,
    expected,
    entered = '',
    isCorrect = false,
    playingCharacter,
    audioError,
    onPlay,
    onReplay,
    onSelect,
    onSubmit,
    onHear,
    onContinue
  }: Props = $props();
  let feedback = $derived(phase === 'feedback');
  const keyboard = phoneKeyboard();
  let playing = $derived(phase === 'playing');
  let nativeFocused = $state(false);
  const keepNativeField = $derived(
    playing && assessment && nativeFocused && typed && keyboard.available && !keyboard.active
  );
  /** The phone shell sizes to the visual viewport whenever a typed prompt owns it. */
  const phoneResponse = $derived(typed && keyboard.available);
  /** Only the answered typed prompt carries the pinned keyboard dock. */
  const phoneDock = $derived(
    typed && keyboard.available && (phase === 'answering' || keepNativeField)
  );
  let canPlay = $derived(phase === 'ready' || phase === 'answering');
  const promptId = $props.id();
  const replayNoteId = $derived(`${promptId}-replay`);
  function focusHeading(heading: HTMLElement) {
    heading.focus();
  }

  function play() {
    if (feedback && playingCharacter !== expected) onHear(expected);
    else if (phase === 'answering') onReplay();
    else if (phase === 'ready') onPlay();
  }

  function handleKeydown(event: KeyboardEvent) {
    if (
      (canPlay || feedback) &&
      event.code === 'Space' &&
      !event.shiftKey &&
      acceptsSessionShortcut(event)
    ) {
      event.preventDefault();
      play();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet answerMeta()}
  <div class="answer-meta">
    {#if assessment}
      <p class="replay-note" id={replayNoteId}>
        {replayed ? m.check_credit_used() : m.check_replay_cost()}
      </p>
    {/if}
    {#if onSkip}
      <button type="button" class="btn-ghost skip" onclick={onSkip}>{m.mixed_skip()}</button>
    {/if}
  </div>
{/snippet}

{#snippet answerField(withMeta: boolean)}
  <AnswerInput
    {lessonCharacters}
    {keyboard}
    bind:value={draft}
    expectedLength={expected.length}
    listening={keepNativeField}
    disabled={false}
    onNativeFocusChange={(focused) => (nativeFocused = focused)}
    replayDescribedBy={assessment ? replayNoteId : undefined}
    meta={withMeta ? answerMeta : undefined}
    {onSubmit}
    onReplay={play}
  />
{/snippet}

<section
  class="recognition"
  class:assessment
  class:feedback
  class:phone-response={phoneResponse}
  class:phone-dock={phoneDock}
>
  {#if feedback}
    <div class="recognition-main">
      <header>
        <h1 tabindex="-1" class:correct={isCorrect} {@attach focusHeading}>
          {#if isCorrect}<Check size={24} aria-hidden="true" />
          {:else}<CircleAlert size={24} aria-hidden="true" />{/if}
          {isCorrect
            ? m.lesson_warmup_correct({ character: expected })
            : m.lesson_warmup_expected({ character: expected })}
        </h1>
      </header>
      <div class="sounds">
        {#each isCorrect ? [expected] : [entered, expected] as character (character)}
          {@const correctSound = character === expected}
          {@const label = correctSound
            ? m.lesson_feedback_expected({ character })
            : m.lesson_feedback_entered({ character })}
          {#if character && [...character].every((symbol) => Object.hasOwn(MORSE, symbol))}
            <button
              type="button"
              class="btn-ghost"
              aria-describedby={isCorrect ? undefined : `${promptId}-hear-sound`}
              aria-disabled={playingCharacter === character}
              aria-busy={playingCharacter === character}
              onclick={() => {
                if (playingCharacter !== character) onHear(character);
              }}
            >
              <Volume2 size={20} aria-hidden="true" />
              <span>
                {playingCharacter === character
                  ? m.lesson_playing_character({ character })
                  : isCorrect
                    ? m.lesson_hear_character({ character })
                    : label}
              </span>
            </button>
          {:else}<span class="unplayable">{label}</span>{/if}
        {/each}
        {#if !isCorrect}<span hidden id={`${promptId}-hear-sound`}>{m.lesson_play_sound()}</span
          >{/if}
      </div>
      {#if restoredUnscored}<p class="reassurance">{m.lesson_restored_unscored()}</p>
      {:else if scored && isCorrect && latencyMs !== undefined}<p class="reassurance">
          {m.lesson_answer_time({
            seconds: (latencyMs / 1000).toLocaleString(getLocale(), { maximumFractionDigits: 2 })
          })}
        </p>{/if}
      <div class="feedback-action">
        <button type="button" class="btn-primary" aria-keyshortcuts="Enter" onclick={onContinue}>
          {canPlayNextSound ? m.lesson_play_next_sound() : m.lesson_continue()}
        </button>
      </div>
    </div>
  {:else}
    <div class="recognition-main" class:listening={keepNativeField}>
      {#if playing}
        <h1 class="playback-state">
          <Volume2 size={24} aria-hidden="true" />{assessment
            ? m.check_playing()
            : m.lesson_listening()}
        </h1>
      {:else}
        <header>
          <h1
            tabindex="-1"
            {@attach (heading) => {
              if (phase !== 'answering' || !typed) focusHeading(heading);
            }}
          >
            {phase === 'answering'
              ? m.lesson_prompt_question()
              : typed &&
                  !assessment &&
                  !coaching &&
                  expected.length > 1 &&
                  (!introduceFormat || restoredUnscored)
                ? m.lesson_listen_group({ count: expected.length })
                : m.check_listen()}
          </h1>
          {#if phase === 'ready' && introduceFormat && !coaching && !assessment && !restoredUnscored}
            <p>
              {typed
                ? expected.length > 1
                  ? m.lesson_group_scored({ count: expected.length })
                  : firstRecall && scored
                    ? m.lesson_recall_scored()
                    : m.lesson_prepare_single()
                : scored
                  ? m.lesson_choice_scored()
                  : m.lesson_warmup_hint()}
            </p>
          {/if}
        </header>
      {/if}

      {#if phase === 'answering' || keepNativeField}
        {#if typed}
          {@render answerField(phase === 'answering')}
        {:else}
          <CharacterGrid {options} large {onSelect} />
          <div class="grid-controls">
            <ReplayButton
              onReplay={play}
              describedBy={assessment ? replayNoteId : undefined}
              disabled={false}
            />
            {#if onSkip}<button type="button" class="btn-ghost skip" onclick={onSkip}
                >{m.mixed_skip()}</button
              >{/if}
          </div>
          {#if assessment}
            <p class="replay-note" id={replayNoteId}>
              {replayed ? m.check_credit_used() : m.check_replay_cost()}
            </p>
          {/if}
        {/if}
      {:else if phase === 'ready'}
        {#if !typed}<CharacterGrid {options} large disabled {onSelect} />{/if}
        <button
          type="button"
          class="btn-primary start-button"
          aria-keyshortcuts="Space"
          onclick={play}
        >
          <Play size={20} aria-hidden="true" />{m.lesson_play_sound()}
          <kbd aria-hidden="true">{m.lesson_key_space()}</kbd>
        </button>
      {/if}

      {#if canPlay && restoredUnscored}<p class="reassurance">
          {m.lesson_restored_unscored()}
        </p>{/if}
      {#if audioError}<p class="notice" role="alert">{m.lesson_feedback_audio_error()}</p>
      {:else if assessment && phase === 'ready'}<p>{m.check_audio_tap()}</p>{/if}
    </div>
  {/if}
</section>

<style>
  /* One shared exercise column: the content sits centred in the visible area
     above the keyboard dock, whatever the prompt phase or input method. */
  .recognition {
    width: 100%;
    max-width: 30rem;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: var(--space-6);
    padding-block: var(--space-4);
  }
  .recognition-main {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-6);
    width: 100%;
  }
  /* On very short visible areas (landscape + keyboard) the exercise scrolls
     inside its band instead of compressing and overlapping the heading. */
  .recognition-main > * {
    flex-shrink: 0;
  }
  .recognition.feedback {
    gap: 0;
  }
  .recognition.feedback .recognition-main {
    /* Chrome spacing stays compact when reader text scaling grows. */
    gap: min(var(--space-4), 16px);
  }
  /* A phone-keyboard prompt owns the visible viewport; the dock stays pinned and
     its measured height is reserved so the exercise band can centre above it. */
  .recognition.phone-response {
    flex: 1 1 auto;
    min-height: 0;
    gap: 0;
    padding-block: 0;
  }
  .recognition.phone-response .recognition-main {
    flex: 1 1 auto;
    min-height: 0;
    justify-content: center;
    justify-content: safe center;
    gap: var(--space-4);
    padding-block: var(--space-6) var(--space-4);
    overflow-y: auto;
  }
  .recognition.phone-dock {
    padding-bottom: calc(var(--training-dock-height, 0px) + var(--space-2));
  }
  header {
    min-height: 0;
  }
  h1 {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    margin: 0;
    font-size: var(--text-2xl);
    font-weight: 600;
    line-height: var(--leading-tight);
  }
  header h1 :global(svg) {
    flex-shrink: 0;
    color: var(--status-bad);
  }
  h1:focus {
    outline: none;
  }
  header h1.correct :global(svg) {
    color: var(--status-good);
  }
  p {
    margin: 0;
    color: var(--text-secondary);
  }
  header p {
    margin-top: var(--space-3);
  }
  .sounds {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
    gap: min(var(--space-4), 16px);
    width: 100%;
  }
  .sounds button {
    padding: min(var(--space-3), 12px);
    gap: min(var(--space-2), 8px);
  }
  .sounds button span {
    text-wrap: balance;
  }
  .unplayable {
    align-self: center;
    overflow-wrap: anywhere;
  }
  button :global(svg) {
    flex-shrink: 0;
  }
  .sounds button,
  .start-button,
  .feedback-action button {
    width: 100%;
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
    min-height: 3.5rem;
    gap: var(--space-2);
    padding: var(--space-3);
    font-size: var(--text-base);
  }
  .start-button :global(svg),
  .sounds button :global(svg),
  .feedback-action :global(svg) {
    flex-shrink: 0;
  }
  .feedback-action {
    width: 100%;
    margin-top: min(var(--space-2), 8px);
  }
  .feedback-action button {
    justify-content: center;
    font-weight: 600;
  }
  .btn-ghost {
    border: 1px solid var(--border-control);
  }
  button[aria-disabled='true'] {
    color: var(--text-muted);
    cursor: wait;
  }
  .notice {
    color: var(--status-bad);
  }
  .reassurance {
    font-size: var(--text-sm);
    color: var(--text-muted);
  }
  .grid-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--space-2) var(--space-4);
    width: 100%;
  }
  .skip {
    width: auto;
    min-width: min(7rem, 100%);
    min-height: 44px;
    padding-inline: var(--space-4);
    font-size: var(--text-sm);
  }
  .answer-meta {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
  }
  .replay-note {
    font-size: var(--text-xs);
    color: var(--text-muted);
    text-align: center;
    max-width: 28rem;
  }
  kbd {
    font: inherit;
    font-size: var(--text-xs);
    opacity: 0.8;
  }
  .assessment {
    gap: 0;
  }
  .assessment header {
    min-height: auto;
    margin-bottom: var(--space-2);
  }
  .assessment .playback-state {
    margin-top: var(--space-4);
  }
  .assessment .sounds button {
    min-height: min(calc(var(--answer-target-min) + var(--space-1)), 64px);
    font-weight: 600;
    border-color: var(--border);
  }
  @media (any-pointer: coarse) {
    kbd {
      display: none;
    }
  }
  @media (max-height: 640px) {
    .recognition.phone-response .recognition-main {
      gap: var(--space-2);
      padding-block: var(--space-2);
    }
  }
</style>
