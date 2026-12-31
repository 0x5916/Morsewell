<script lang="ts">
  import { ChevronRight, Clock3 } from '@lucide/svelte';
  import { browser } from '$app/env';
  import { onDestroy, tick, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import type { PracticeContext } from '../../training/contextual-practice';
  import { getLessonCharacterSet, LESSONS } from '../../training/sequence';
  import { canCheck } from '../../training/session';
  import {
    createCopyAttempt,
    emptyCopyAttempt,
    copyPlaybackEvent,
    reviewCopyAttempt,
    restoreCopyAttempt,
    copyInputLimit,
    selectedGroupLesson,
    boundCopyInput,
    type CopyAttempt
  } from '../../practice/copy-attempt';
  import { normalizePlaybackSettings, type PlaybackSettings } from '../../practice/playback';
  import { practiceSessionId } from '../../training/contextual-practice';
  import { practiceKeyIntent } from '../../practice/keyboard';
  import TrainingDock from '../TrainingDock.svelte';
  import { trackVisibleViewport } from '../visible-viewport';
  import { phoneKeyboard } from '../phone-keyboard.svelte';
  import { formatClock, formatPercent } from '../../format';
  import MorsePlayer from '../MorsePlayer.svelte';
  import ResultOverlay from '../ResultOverlay.svelte';
  import ExitSessionDialog from '../learning/ExitSessionDialog.svelte';
  import AudioSettingsDialog from './AudioSettingsDialog.svelte';
  import * as m from '#lib/paraglide/messages.js';

  interface Props {
    initialMode?: PracticeContext;
    onSetup?: (mode: PracticeContext, lesson: number) => void;
    onVolume?: (volume: number) => void;
    onAudioChange?: (settings: PlaybackSettings) => void;
    onAudioDialogChange?: (open: boolean) => void;
    lesson?: number;
    resume?: import('../../data/session-checkpoints').CopyCheckpoint | null;
    onCheckpoint?: (attempt: CopyAttempt, draft: string) => void;
    charWpm?: number;
    effWpm?: number;
    freq?: number;
    volume?: number;
    startDelay?: number;
    onStart?: () => void;
    onReview?: (attempt: CopyAttempt) => void;
    onFinish?: () => void;
    persistenceStatus?: 'saving' | 'saved' | 'failed' | null;
    onRetrySave?: () => void;
  }

  let {
    initialMode = 'groups',
    onSetup,
    onVolume,
    onAudioChange,
    onAudioDialogChange,
    lesson = 1,
    resume = null,
    onCheckpoint,
    charWpm = 20,
    effWpm = 12,
    freq = 600,
    volume = 1.0,
    startDelay = 0.5,
    onStart,
    onReview,
    onFinish,
    persistenceStatus = null,
    onRetrySave
  }: Props = $props();

  let settings = $state(normalizePlaybackSettings({}));
  let attempt = $state.raw(emptyCopyAttempt());
  let activeLesson = $derived(selectedGroupLesson(attempt, lesson));
  let session = $derived(attempt.session);
  let lessonText = $derived(attempt.exercise.text);

  let context = $state<PracticeContext>('groups');
  let savedLessonBeforeAll = $state(1);
  let editSetup = $state(false);
  const narrowViewport = new MediaQuery('(max-width: 599px)', false);
  let compactActive = $state(false);
  const setupId = $props.id();

  function observeCompactSetup(node: HTMLElement) {
    const sync = () => {
      compactActive = node.getBoundingClientRect().width > 0;
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }
  const MAX_VISIBLE_SCOPE_CHARS = 14;
  const allCourseCharCount = LESSONS.join('').length;
  const PRACTICE_MODES: { value: PracticeContext; label: () => string }[] = [
    { value: 'groups', label: m.context_groups },
    { value: 'words', label: m.context_words },
    { value: 'callsigns', label: m.context_callsigns },
    { value: 'contact', label: m.context_contact }
  ];
  const MODE_SAMPLES: Record<Exclude<PracticeContext, 'groups'>, string> = {
    words: 'THE · AND · FOR · YOU · WITH · COPY',
    callsigns: 'K7M · W1AW · G3R · JA1 · VE3 · DL2',
    contact: 'CQ CQ DE W1AW · RST 599 · QTH CT · K'
  };
  let inputText = $state('');
  let result = $derived(attempt.review?.result.accuracy ?? -1);
  let showOverlay = $state(false);
  let comparison = $derived(attempt.review?.comparison);
  let playbackPaused = $state(false);
  let answerEl = $state<HTMLTextAreaElement | null>(null);
  let anotherPassageBtn = $state<HTMLButtonElement | null>(null);
  let retrySaveBtn = $state<HTMLButtonElement | null>(null);
  let reviewBtn = $state<HTMLButtonElement | null>(null);
  let prevLessonBtn = $state<HTMLButtonElement | null>(null);
  let nextLessonBtn = $state<HTMLButtonElement | null>(null);
  const keyboard = phoneKeyboard();
  let discardOpen = $state(false);
  let discardReturnFocus = $state<HTMLElement | null>(null);
  let resolveDiscard: ((confirmed: boolean) => void) | null = null;
  let audioDialogOpen = $state(false);
  let audioReturnFocus = $state<HTMLElement | null>(null);
  let destroyed = false;

  let player = $state<{
    playNow: () => Promise<void>;
    stopNow: () => Promise<void>;
    isStarted: () => boolean;
    focusPlay: () => void;
    setVolume: (volume: number) => void;
  } | null>(null);
  let savePending = $derived(persistenceStatus === 'saving' || persistenceStatus === 'failed');

  $effect.pre(() => {
    const next = normalizePlaybackSettings({ charWpm, effWpm, freq, volume, startDelay });
    const nextLesson = lesson;
    const mode = initialMode;
    untrack(() => {
      settings = next;
      if (resume) {
        const restored = restoreCopyAttempt(resume.attempt, resume.draft);
        restored.settings.volume = next.volume;
        settings = restored.settings;
        context = restored.exercise.context ?? 'groups';
        attempt = restored;
        inputText = resume.draft;
        showOverlay = Boolean(restored.review);
        onStart?.();
        if (restored.review) onReview?.(restored);
      } else {
        context = mode;
        regenerate(nextLesson);
      }
      onAudioChange?.({ ...settings });
    });
  });

  $effect(() => {
    const current = attempt,
      draft = inputText;
    untrack(() => onCheckpoint?.(current, draft));
  });

  let currentLessonChars = $derived(getLessonCharacterSet(activeLesson));
  let isAllLessons = $derived(activeLesson === LESSONS.length);
  let visibleScopeChars = $derived(currentLessonChars.slice(0, MAX_VISIBLE_SCOPE_CHARS));
  let hiddenScopeCount = $derived(
    Math.max(0, currentLessonChars.length - visibleScopeChars.length)
  );

  /** Keep the learner's copy field above the pinned keyboard tray. */
  function keepCopyAboveDock() {
    if (!answerEl || typeof window === 'undefined') return;
    const dock = document.querySelector<HTMLElement>('.training-dock.docked');
    if (!dock) return;
    const dockTop = dock.getBoundingClientRect().top;
    const field = answerEl.getBoundingClientRect();
    const overlap = field.bottom + 12 - dockTop;
    if (overlap > 0) window.scrollBy({ top: overlap, behavior: 'instant' });
  }

  function attachPracticeViewport(node: HTMLElement) {
    const stop = trackVisibleViewport(node, {
      onChange: () => requestAnimationFrame(keepCopyAboveDock)
    });
    return () => stop?.();
  }

  // The pinned keyboard tray owns the bottom edge; the site tabs must yield to it.
  $effect(() => {
    if (!browser) return;
    const tray = editingCopy && keyboard.available;
    document.body.classList.toggle('practice-keyboard-open', tray);
    return () => document.body.classList.remove('practice-keyboard-open');
  });

  $effect(() => {
    if (!keyboard.active || !editingCopy) return;
    const frame = requestAnimationFrame(() => requestAnimationFrame(keepCopyAboveDock));
    return () => cancelAnimationFrame(frame);
  });

  let transportLive = $derived(session.status === 'playing' || session.status === 'paused');
  let sessionStarted = $derived(session.status !== 'ready' && session.status !== 'disposed');
  let editingCopy = $derived(sessionStarted && result < 0);
  let checkEnabled = $derived(canCheck(session) && inputText.trim() !== '');
  let unfinished = $derived(result < 0 && (inputText.trim() !== '' || session.status !== 'ready'));

  const setupLabel = $derived(
    context === 'groups'
      ? m.practice_history_groups({ step: activeLesson })
      : context === 'words'
        ? m.context_words()
        : context === 'callsigns'
          ? m.context_callsigns()
          : m.context_contact()
  );
  const playbackStatus = $derived(
    result >= 0
      ? playbackPaused
        ? m.practice_review_replay_paused()
        : transportLive
          ? m.practice_review_replaying()
          : m.trainer_state_checked()
      : playbackPaused
        ? m.practice_paused()
        : transportLive
          ? m.trainer_state_listening()
          : m.trainer_state_idle()
  );

  function regenerate(nextLesson = activeLesson) {
    if (savePending) return;
    void player?.stopNow();
    attempt = {
      ...createCopyAttempt(nextLesson, settings, attempt, undefined, context),
      id: practiceSessionId(context, crypto.randomUUID())
    };
    inputText = '';
    showOverlay = false;
  }

  async function confirmReplaceExercise(): Promise<boolean> {
    if (destroyed || savePending || resolveDiscard) return false;
    if (!unfinished) return true;
    const exercise = attempt.exercise;
    discardReturnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void player?.stopNow();
    discardOpen = true;
    const confirmed = await new Promise<boolean>((resolve) => (resolveDiscard = resolve));
    return confirmed && !destroyed && !savePending && attempt.exercise === exercise;
  }

  function finishDiscardDecision(confirmed: boolean) {
    const resolve = resolveDiscard;
    resolveDiscard = null;
    discardOpen = false;
    resolve?.(confirmed);
  }

  async function requestNewExercise() {
    if (await confirmReplaceExercise()) await startNewExercise();
  }

  async function startNewExercise() {
    if (savePending) return;
    regenerate();
    await tick();
    if (!destroyed) player?.focusPlay();
  }

  async function applySelection(nextLesson = activeLesson) {
    onSetup?.(context, nextLesson);
    regenerate(nextLesson);
    await tick();
  }

  async function selectContext(next: PracticeContext) {
    if (next !== context && (await confirmReplaceExercise())) {
      context = next;
      await applySelection();
    }
  }

  async function selectLesson(nextLesson: number) {
    const clamped = Math.max(1, Math.min(LESSONS.length, nextLesson));
    const fromStepper =
      document.activeElement === prevLessonBtn
        ? 'prev'
        : document.activeElement === nextLessonBtn
          ? 'next'
          : null;
    if (clamped !== activeLesson && (await confirmReplaceExercise())) {
      if (clamped < LESSONS.length) savedLessonBeforeAll = clamped;
      await applySelection(clamped);
      if (destroyed) return;
      if (
        fromStepper === 'prev' &&
        prevLessonBtn?.disabled &&
        nextLessonBtn &&
        !nextLessonBtn.disabled
      ) {
        nextLessonBtn.focus({ preventScroll: true });
      } else if (
        fromStepper === 'next' &&
        nextLessonBtn?.disabled &&
        prevLessonBtn &&
        !prevLessonBtn.disabled
      ) {
        prevLessonBtn.focus({ preventScroll: true });
      }
    }
  }

  async function toggleAllLessons() {
    if (isAllLessons) {
      await selectLesson(Math.min(savedLessonBeforeAll, LESSONS.length - 1));
    } else {
      savedLessonBeforeAll = activeLesson;
      await selectLesson(LESSONS.length);
    }
  }

  export function focusCopy() {
    answerEl?.focus();
  }
  function editCopy(value: string) {
    inputText = boundCopyInput(lessonText, value);
  }
  export function hasUnfinishedCopy() {
    return unfinished;
  }
  export function openAudioSettings(trigger?: HTMLElement | null) {
    audioReturnFocus =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    audioDialogOpen = true;
    onAudioDialogChange?.(true);
  }

  function closeAudioSettings() {
    if (!audioDialogOpen) return;
    audioDialogOpen = false;
    onAudioDialogChange?.(false);
  }

  function handleVolumeChange(nextVolume: number) {
    const normalized = normalizePlaybackSettings({ volume: nextVolume }).volume;
    settings.volume = normalized;
    player?.setVolume(normalized);
    onVolume?.(normalized);
    attempt = { ...attempt, settings: { ...attempt.settings, volume: normalized } };
    onAudioChange?.({ ...settings });
  }

  async function handleAudioSettingCommit(
    key: 'charWpm' | 'effWpm' | 'freq' | 'startDelay',
    value: number
  ): Promise<boolean> {
    const current = normalizePlaybackSettings(settings);
    const next = normalizePlaybackSettings({ ...current, [key]: value });
    if (next[key] === current[key]) return false;
    if (!(await confirmReplaceExercise()) || destroyed) return false;
    settings = next;
    onAudioChange?.({ ...settings });
    regenerate();
    return true;
  }

  export function prepareToLeave() {
    void player?.stopNow();
    showOverlay = false;
    closeAudioSettings();
    finishDiscardDecision(false);
  }
  async function finishPractice() {
    prepareToLeave();
    await tick();
    onFinish?.();
  }

  async function handleStart() {
    onStart?.();
    editSetup = false;
    attempt = copyPlaybackEvent(attempt, 'start');
    // Focus as soon as the field exists, before the learner can choose another control.
    await tick();
    if (!destroyed && !showOverlay && !discardOpen && sessionStarted && !attempt.review) {
      answerEl?.focus({ preventScroll: true });
    }
  }

  function handleEnded() {
    attempt = copyPlaybackEvent(attempt, 'stop');
  }

  function handleCheck() {
    if (!checkEnabled) return;
    void player?.stopNow();
    attempt = reviewCopyAttempt(attempt, inputText);
    onReview?.(attempt);
    showOverlay = true;
  }

  function onPracticeKeydown(event: KeyboardEvent) {
    if (showOverlay || discardOpen || audioDialogOpen) return;
    const intent = practiceKeyIntent(event);
    if (intent === 'check' && sessionStarted) {
      event.preventDefault();
      if (checkEnabled) handleCheck();
    } else if (intent === 'stop' && transportLive) {
      event.preventDefault();
      void player?.stopNow();
    } else if (intent === 'replay') {
      event.preventDefault();
      void player?.playNow();
    }
  }

  onDestroy(() => {
    destroyed = true;
    finishDiscardDecision(false);
  });
</script>

<svelte:window onkeydown={onPracticeKeydown} />

<div
  class="continuous-copy-practice grid gap-3 w-full"
  class:ready={!sessionStarted}
  class:phone-keyboard={keyboard.available}
  role="region"
  aria-label={m.practice_copy_region()}
  {@attach attachPracticeViewport}
>
  {#snippet selectors()}
    <div class="instrument-cluster">
      <div class="mode-pills" role="group" aria-label={m.context_label()}>
        {#each PRACTICE_MODES as mode (mode.value)}
          <button
            type="button"
            class="mode-pill"
            aria-pressed={context === mode.value}
            disabled={savePending}
            onclick={() => void selectContext(mode.value)}
          >
            {mode.label()}
          </button>
        {/each}
      </div>

      {#if context === 'groups'}
        <div class="scope-panel">
          <div class="scope-head">
            <div class="scope-title-row">
              <span class="scope-title">
                {isAllLessons
                  ? m.practice_scope_all({ count: currentLessonChars.length })
                  : m.practice_scope_through({ step: activeLesson })}
              </span>
              {#if !sessionStarted && narrowViewport.current && !compactActive}
                {@render readyDuration()}
              {/if}
            </div>
            <div class="scope-controls">
              <div class="lesson-stepper" role="group" aria-label={m.trainer_current_lesson()}>
                <button
                  type="button"
                  class="stepper-btn"
                  bind:this={prevLessonBtn}
                  aria-label={m.practice_prev_lesson()}
                  disabled={savePending || activeLesson <= 1}
                  onclick={() => void selectLesson(activeLesson - 1)}>−</button
                >
                <span class="stepper-readout">{m.learn_path_lesson({ step: activeLesson })}</span>
                <button
                  type="button"
                  class="stepper-btn"
                  bind:this={nextLessonBtn}
                  aria-label={m.practice_next_lesson()}
                  disabled={savePending || activeLesson >= LESSONS.length}
                  onclick={() => void selectLesson(activeLesson + 1)}>+</button
                >
              </div>
              <button
                type="button"
                class="scope-all-btn"
                aria-pressed={isAllLessons}
                disabled={savePending}
                onclick={() => void toggleAllLessons()}
              >
                {m.practice_all_short({ count: allCourseCharCount })}
              </button>
            </div>
          </div>
          <div class="scope-chars-readout">
            <span class={['scope-chars-letters', currentLessonChars.length > 10 && 'is-dense']}>
              {visibleScopeChars.join(' ')}
            </span>
            <span class="scope-chars-meta">
              {#if hiddenScopeCount > 0}
                <span class="scope-chars-more"
                  >{m.practice_chars_more({ count: hiddenScopeCount })}</span
                >
                <span class="scope-chars-sep" aria-hidden="true">·</span>
              {/if}
              <span class="scope-chars-count">
                {m.practice_character_count({ count: currentLessonChars.length })}
              </span>
            </span>
          </div>
        </div>
      {:else}
        <div class="scope-passage">
          <div class="scope-title-row">
            <span class="scope-title">
              {context === 'words'
                ? m.practice_word_count()
                : context === 'callsigns'
                  ? m.practice_callsign_count()
                  : m.context_contact()}
            </span>
            {#if !sessionStarted && narrowViewport.current && !compactActive}
              {@render readyDuration()}
            {/if}
          </div>
          <p class="scope-passage-desc">
            {context === 'words'
              ? m.practice_words_summary()
              : context === 'callsigns'
                ? m.practice_callsigns_summary()
                : m.practice_contact_summary()}
          </p>
          <p class="scope-passage-sample">{MODE_SAMPLES[context]}</p>
        </div>
      {/if}
    </div>
  {/snippet}
  <div class="passage-setup">
    {#if sessionStarted}
      <details class="setup-details">
        <summary class="training-disclosure">{setupLabel}</summary>
        <div class="setup-details-body">
          {@render selectors()}
        </div>
      </details>
    {:else}
      <div class="compact-setup" {@attach observeCompactSetup}>
        <div class="compact-head">
          <p>{setupLabel}</p>
          {#if narrowViewport.current && compactActive}
            {@render readyDuration()}
          {/if}
        </div>
        {#if context === 'groups'}
          <p class="compact-characters">
            {currentLessonChars.length <= 6
              ? currentLessonChars.join(' ')
              : m.practice_character_count({ count: currentLessonChars.length })}
          </p>
        {/if}
        <button
          type="button"
          class="setup-toggle"
          aria-expanded={editSetup}
          aria-controls={setupId}
          onclick={() => (editSetup = !editSetup)}
          ><ChevronRight size={16} aria-hidden="true" />{m.practice_change_setup()}</button
        >
      </div>
      <div class="ready-selectors" class:editing={editSetup} id={setupId}>
        {@render selectors()}
      </div>
    {/if}
  </div>

  {#if sessionStarted}
    <p class="session-state" role="status">{playbackStatus}</p>
  {:else if lessonText}
    <p class="session-state copy-cue-ready">
      {context === 'groups' ? m.practice_groups_cue() : m.practice_passage_cue()}
    </p>
  {/if}
  {#snippet readyDuration()}
    {#if lessonText}
      <span class="audio-length inline-flex items-center gap-1.5 font-mono tabular-nums"
        ><Clock3 size={15} aria-hidden="true" /><span class="sr-only"
          >{m.practice_audio_length()}
        </span>{formatClock(attempt.duration)}</span
      >
    {/if}
  {/snippet}
  {#snippet answerActions()}
    {#if editingCopy}
      <button
        type="button"
        class="btn-primary"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        onclick={handleCheck}
        disabled={!checkEnabled}
        >{m.trainer_check()}<kbd class="score-shortcut" aria-hidden="true">Ctrl / ⌘ + Enter</kbd
        ></button
      >
    {/if}
    {#if sessionStarted}
      <button
        type="button"
        class={result >= 0 && !savePending ? 'btn-primary' : 'btn-ghost'}
        bind:this={anotherPassageBtn}
        onclick={requestNewExercise}
        disabled={savePending}>{m.trainer_try_again()}</button
      >
    {/if}
    {#if persistenceStatus === 'failed'}<button
        type="button"
        class="btn-ghost"
        bind:this={retrySaveBtn}
        onclick={() => {
          showOverlay = true;
          onRetrySave?.();
        }}>{m.lesson_retry_save()}</button
      >{/if}
  {/snippet}
  {#snippet answerControls()}
    <div
      class="answer-section min-w-0 flex flex-col gap-3"
      class:hidden={!sessionStarted}
      class:phone-answer={keyboard.available}
    >
      {#if sessionStarted}
        <label class="field">
          <span class="label-text">{m.trainer_answer_label()}</span>
          {#key keyboard.active}
            <textarea
              bind:this={answerEl}
              bind:value={() => inputText, editCopy}
              class="textarea copy-textarea"
              readonly={result >= 0}
              inputmode={keyboard.active ? 'none' : 'text'}
              maxlength={copyInputLimit(lessonText)}
              autocapitalize="characters"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"></textarea>
          {/key}
        </label>
      {/if}

      {#if result >= 0}
        <p class="m-0 flex items-center flex-wrap gap-2 type-sm" aria-live="polite">
          {m.trainer_result_last({ percent: formatPercent(result) })}
          <button
            type="button"
            class="quiet-btn"
            bind:this={reviewBtn}
            onclick={() => (showOverlay = true)}
          >
            {m.trainer_result_review()}
          </button>
        </p>
      {/if}

      {#if sessionStarted}
        <TrainingDock
          mode={keyboard}
          field={answerEl}
          onEdit={editCopy}
          disabled={!editingCopy}
          lessonCharacters={context === 'groups' ? currentLessonChars : undefined}
          multiline
          docked={editingCopy}
          controls={editingCopy}
          actions={answerActions}
        />
      {/if}
    </div>
  {/snippet}
  <div class="player-wrapper contents">
    {#key context}<MorsePlayer
        exposureSource={context === 'words'
          ? 'word'
          : context === 'callsigns'
            ? 'callsign'
            : 'group'}
        bind:this={player}
        text={lessonText}
        bind:charWpm={settings.charWpm}
        bind:effWpm={settings.effWpm}
        bind:freq={settings.freq}
        bind:volume={settings.volume}
        bind:startDelay={settings.startDelay}
        practiceLayout
        readyMeta={narrowViewport.current ? undefined : readyDuration}
        afterTransport={answerControls}
        playTone={sessionStarted ? 'quiet' : 'primary'}
        showTransportExtras={transportLive}
        onStart={handleStart}
        onEnded={handleEnded}
        playLabel={sessionStarted ? m.trainer_replay() : m.practice_start()}
        onPausedChange={(paused) => (playbackPaused = paused)}
      />{/key}
  </div>

  {#if showOverlay && comparison}
    <ResultOverlay
      {result}
      {comparison}
      contentLabel={context === 'groups'
        ? undefined
        : context === 'words'
          ? m.context_words()
          : context === 'callsigns'
            ? m.context_callsigns()
            : m.context_contact()}
      lessonNum={activeLesson}
      sourceText={lessonText}
      onClose={() => (showOverlay = false)}
      fallbackFocus={savePending ? (retrySaveBtn ?? reviewBtn) : anotherPassageBtn}
      onFinish={() => void finishPractice()}
      onRegenerate={() => void startNewExercise()}
      {persistenceStatus}
      {onRetrySave}
    />
  {/if}
</div>

<AudioSettingsDialog
  isOpen={audioDialogOpen}
  charWpm={settings.charWpm}
  effWpm={settings.effWpm}
  freq={settings.freq}
  startDelay={settings.startDelay}
  volume={settings.volume}
  returnFocusTo={audioReturnFocus}
  onClose={closeAudioSettings}
  onCommitSetting={handleAudioSettingCommit}
  onVolumeChange={handleVolumeChange}
/>

<ExitSessionDialog
  isOpen={discardOpen}
  title={m.practice_replace_title()}
  description={m.trainer_discard_description()}
  confirmLabel={m.trainer_discard_action()}
  cancelLabel={m.practice_keep_copy()}
  returnFocusTo={discardReturnFocus}
  fallbackFocus={answerEl}
  onConfirm={() => finishDiscardDecision(true)}
  onCancel={() => finishDiscardDecision(false)}
/>

<style>
  .continuous-copy-practice {
    --practice-card-padding: 0px;
    grid-template-columns: minmax(0, 1fr);
    isolation: isolate;
    container: copy-practice / inline-size;
  }
  .passage-setup {
    grid-column: 1;
    grid-row: 1;
    margin: 0;
    min-width: 0;
  }
  .compact-setup {
    display: none;
  }
  @container copy-practice (width < 16rem) {
    .compact-setup {
      display: grid;
      gap: var(--space-1);
      overflow-wrap: anywhere;
    }
    .compact-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: var(--space-1) var(--space-3);
    }
    .compact-setup p {
      margin: 0;
      line-height: var(--leading-snug);
    }
    .compact-characters {
      color: var(--text-secondary);
      font-size: var(--text-sm);
    }
    .setup-toggle {
      display: inline-flex;
      align-items: center;
      justify-self: start;
      gap: var(--space-1);
      min-height: max(44px, 2em);
      max-width: 100%;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--accent);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .setup-toggle :global(svg) {
      flex: none;
    }
    .setup-toggle[aria-expanded='true'] :global(svg) {
      transform: rotate(90deg);
    }
    .ready-selectors:not(.editing) {
      display: none;
    }
    .copy-cue-ready {
      font-size: var(--text-sm);
    }
  }
  .instrument-cluster {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .mode-pills {
    display: flex;
    align-items: stretch;
    flex-wrap: wrap;
    gap: 0 var(--space-5);
    width: 100%;
    border-bottom: 1px solid var(--border-card);
  }
  .mode-pill {
    appearance: none;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 2.75rem;
    min-height: 2.75rem;
    padding: 0.25rem var(--space-2) 0.55rem;
    border: 0;
    border-radius: var(--radius-xs) var(--radius-xs) 0 0;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: var(--text-sm);
    font-weight: 500;
    white-space: nowrap;
    text-align: center;
    cursor: pointer;
    transition:
      background-color var(--transition-fast) var(--ease-smooth),
      box-shadow var(--transition-fast) var(--ease-smooth),
      color var(--transition-fast) var(--ease-smooth);
  }
  @media (hover: hover) {
    .mode-pill:hover:not(:disabled):not([aria-pressed='true']) {
      color: var(--text-primary);
      background: color-mix(in oklab, var(--bg-inset) 55%, transparent);
    }
  }
  .mode-pill[aria-pressed='true'] {
    background: transparent;
    box-shadow: inset 0 -2px 0 var(--accent);
    color: var(--text-primary);
    font-weight: 600;
  }
  .mode-pill:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: -2px;
  }
  .mode-pill:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .scope-panel {
    width: 100%;
    padding-block: var(--space-1);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .scope-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
  }
  .scope-title-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    min-width: 0;
  }
  .scope-title {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-primary);
  }
  .scope-controls {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    max-width: 100%;
    gap: 0.5rem;
  }
  .lesson-stepper {
    display: inline-flex;
    align-items: stretch;
    max-width: 100%;
    border: 1px solid var(--border-card);
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    overflow: hidden;
  }
  .stepper-btn {
    appearance: none;
    flex: none;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    min-width: min(2.75rem, 48px);
    min-height: min(2.75rem, 48px);
    display: grid;
    place-items: center;
    font-family: var(--font-mono);
    font-size: var(--text-base);
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color var(--transition-fast),
      color var(--transition-fast);
  }
  .stepper-btn:hover:not(:disabled) {
    background: var(--selection-bg);
  }
  .stepper-btn:disabled {
    color: var(--text-muted);
    opacity: 0.45;
    cursor: not-allowed;
  }
  .stepper-readout {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 1 1 auto;
    min-width: min(5.5rem, 100px);
    padding: var(--space-1) 0.5rem;
    text-align: center;
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-primary);
    border-inline: 1px solid var(--border);
    line-height: 1.25;
  }
  .scope-all-btn {
    appearance: none;
    min-height: min(2.75rem, 48px);
    padding: 0 0.75rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-card);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color var(--transition-fast),
      border-color var(--transition-fast),
      color var(--transition-fast);
  }
  .scope-all-btn:hover:not(:disabled) {
    border-color: color-mix(in oklab, var(--border-card), var(--text-secondary) 22%);
    color: var(--text-primary);
  }
  .scope-all-btn[aria-pressed='true'] {
    background: var(--selection-bg);
    border-color: var(--border-control);
    color: var(--text-primary);
    font-weight: 600;
  }
  .scope-all-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .scope-chars-readout {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
  }
  .scope-chars-letters {
    font-family: var(--font-mono);
    font-size: 1.375rem;
    font-weight: 600;
    letter-spacing: 0.24em;
    line-height: 1.45;
    color: var(--text-primary);
    overflow-wrap: normal;
  }
  .scope-chars-letters.is-dense {
    font-size: 1.05rem;
    letter-spacing: 0.16em;
  }
  .scope-chars-meta {
    display: inline-flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    font-family: var(--font-ui);
    font-variant-numeric: tabular-nums;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .scope-chars-more,
  .scope-chars-count {
    white-space: nowrap;
  }
  .scope-passage {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding-block: var(--space-1);
  }
  .scope-passage-desc {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }
  .scope-passage-sample {
    margin: 0;
    padding-top: var(--space-1);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--text-muted);
    letter-spacing: 0.08em;
    overflow-wrap: anywhere;
  }
  .setup-details summary {
    min-height: var(--answer-target-min);
    padding-block: var(--space-2);
  }
  .setup-details-body {
    margin-top: var(--space-3);
  }
  .session-state {
    grid-column: 1;
    grid-row: 2;
    margin-inline: var(--practice-card-padding);
    margin-block: 0;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .copy-cue-ready {
    grid-row: 5;
    margin-top: var(--space-2);
  }
  .audio-length {
    font-size: var(--text-sm);
    color: var(--text-secondary);
    margin-inline-start: var(--space-2);
  }
  @media (max-width: 599px) {
    .mode-pills {
      column-gap: var(--space-3);
    }
    .mode-pill {
      padding: 0.25rem var(--space-1) 0.5rem;
    }
    .scope-head .scope-title-row {
      flex: 1 0 100%;
    }
    .scope-chars-letters.is-dense {
      font-size: 0.95rem;
      letter-spacing: 0.12em;
    }
    .audio-length {
      margin-inline-start: 0;
      font-size: var(--text-xs);
      color: var(--text-muted);
    }
  }
  .answer-section {
    --keyboard-outset: calc(var(--practice-card-padding) + var(--training-gutter));
    grid-column: 1;
    grid-row: 5;
    margin: 0 var(--practice-card-padding) var(--practice-card-padding);
  }
  .copy-textarea {
    width: 100%;
    min-height: 9rem;
    font-family: var(--font-mono);
    font-size: var(--text-lg);
    text-transform: uppercase;
  }
  .copy-textarea[readonly] {
    color: var(--text-secondary);
    border-color: var(--border-card);
  }
  .copy-textarea[readonly]:focus,
  .copy-textarea[readonly]:focus-visible {
    border-color: var(--border-control);
    box-shadow: none;
  }
  .phone-answer .copy-textarea {
    min-height: 2.25lh;
    height: calc(2.25lh + var(--space-4));
  }
  .quiet-btn {
    background: none;
    border: none;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    min-height: var(--answer-target-min);
  }
  .score-shortcut {
    display: none;
  }
  @media (hover: hover) and (pointer: fine) {
    .score-shortcut {
      display: inline;
      font: var(--text-xs) var(--font-mono);
      margin-inline-start: var(--space-2);
    }
  }
  .ready {
    row-gap: 0;
  }
  .ready :global(.player-playhead) {
    display: none;
  }
  .ready .passage-setup {
    margin-bottom: var(--space-6);
  }
  .ready :global(.player-media-controls) {
    gap: var(--space-3) var(--space-4);
    margin-bottom: 0;
  }
  @media (max-width: 959px) {
    .continuous-copy-practice {
      --practice-card-padding: 0px;
    }
  }
  .answer-section.hidden {
    display: none;
  }
  /* The dock is pinned above the app or system keyboard; reserve its height so
     the copy field and transport controls can always scroll clear of it. */
  .continuous-copy-practice.phone-keyboard {
    padding-bottom: calc(var(--training-dock-height, 0px) + var(--ime-inset, 0px));
  }
  .continuous-copy-practice.phone-keyboard .answer-section {
    margin-bottom: 0;
  }
</style>
