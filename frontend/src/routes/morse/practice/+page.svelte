<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { SlidersHorizontal } from '@lucide/svelte';
  import { onDestroy, onMount, tick } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import ContinuousCopyPractice from '#lib/components/practice/ContinuousCopyPractice.svelte';
  import ExitSessionDialog from '#lib/components/learning/ExitSessionDialog.svelte';
  import InfoTip from '#lib/components/InfoTip.svelte';
  import SavedSessions from '#lib/components/learning/SavedSessions.svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import {
    readClientCwSettings,
    readPracticeSetup,
    savePracticeSetup,
    readDeviceVolume,
    saveDeviceVolume
  } from '#lib/cwSync.ts';
  import { createSessionRepository } from '#lib/data/session-repository.ts';
  import { closeTrainingDb, openTrainingDb } from '#lib/data/training-db.ts';
  import { waitForHistoryRestore, type HistoryRestore } from '#lib/history-restore.ts';
  import { localizedHref } from '#lib/i18n.svelte.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { SITE_NAME } from '#lib/seo.ts';
  import { createPracticeSessionRecord, type CopyAttempt } from '#lib/practice/copy-attempt.ts';
  import { createCopyCheckpointStore } from '#lib/practice/copy-checkpoint.svelte.ts';
  import { createPracticeDeparture } from '#lib/practice/departure.ts';
  import { normalizePlaybackSettings, type PlaybackSettings } from '#lib/practice/playback.ts';
  import type { PracticeContext } from '#lib/training/contextual-practice.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
  import type { TrainingSessionRecord } from '#lib/training/v2/types.ts';
  import {
    getTrainingOwner,
    subscribeTrainingSync,
    trainingSyncState
  } from '#lib/training-sync.svelte.ts';
  import { tryGetTrainingOwner } from '#lib/training-owner.ts';

  let practice = $state<{
    hasUnfinishedCopy: () => boolean;
    prepareToLeave: () => void;
    focusCopy: () => void;
    openAudioSettings: (trigger?: HTMLElement | null) => void;
  } | null>(null);
  const copyStore = createCopyCheckpointStore();

  let departure = $state.raw<ReturnType<typeof createPracticeDeparture> | null>(null);
  let returnFocus = $state<HTMLElement | null>(null);
  let navigationError = $state(false);
  let confirming = $state(false);
  let bypassDestination: string | null = null;
  let allowUnload = false;
  let destroyed = false;
  let historyRestore: HistoryRestore | null = null;
  let ownerSwitchTimer: ReturnType<typeof setTimeout> | undefined;

  let defaults = $state({
    initialMode: 'groups' as PracticeContext,
    lesson: 1,
    volume: 1,
    charWpm: 20,
    effWpm: 12,
    freq: 600,
    startDelay: 0.5
  });

  let audioDisplay = $state<PlaybackSettings>(
    normalizePlaybackSettings({
      charWpm: 20,
      effWpm: 12,
      freq: 600,
      volume: 1,
      startDelay: 0.5
    })
  );
  let audioDialogOpen = $state(false);

  const audioVolumePct = $derived(Math.round(audioDisplay.volume * 100));
  const audioButtonLabel = $derived(
    `${m.practice_audio_heading()} · ${audioDisplay.charWpm}/${audioDisplay.effWpm} WPM · ${audioDisplay.freq} Hz · ${audioVolumePct}%`
  );

  function loadDefaults() {
    const cw = readClientCwSettings();
    const volume = readDeviceVolume();
    defaults = {
      ...readPracticeSetup(LESSONS.length),
      volume,
      charWpm: cw.char_wpm,
      effWpm: cw.eff_wpm,
      freq: cw.freq,
      startDelay: cw.start_delay
    };
    audioDisplay = normalizePlaybackSettings({
      charWpm: cw.char_wpm,
      effWpm: cw.eff_wpm,
      freq: cw.freq,
      volume,
      startDelay: cw.start_delay
    });
  }

  async function saveCopyAndLeave() {
    const owner = practiceOwner;
    if (confirming || allowUnload || owner !== getTrainingOwner() || hasPendingResult) return;
    confirming = true;
    practice?.prepareToLeave();
    try {
      await tick();
      if (owner !== getTrainingOwner()) return;
      if (!(await copyStore.flushForDeparture()) || destroyed || owner !== getTrainingOwner())
        return;
      // Reopen Learn in a fresh document after the checkpoint write succeeds.
      allowUnload = true;
      window.location.assign(localizedHref('/morse/learn'));
    } finally {
      confirming = false;
    }
  }

  let persistenceStatus = $state<'saving' | 'saved' | 'failed' | null>(null);
  let pendingRecord: TrainingSessionRecord | null = null;
  let attemptOwner: string | null = null;
  let recordOwner: string | null = null;
  let practiceOwner = $state('unclaimed');
  let entryError = $state(false);
  let ownerSwitched = $state(false);
  const unsavedRecords = new SvelteMap<string, TrainingSessionRecord>();
  const hasPendingResult = $derived(unsavedRecords.has(practiceOwner));
  const showPractice = $derived(
    !entryError && !copyStore.loading && !copyStore.saved && !copyStore.blocked
  );
  const showSaveLeave = $derived(showPractice && copyStore.hasWork && !hasPendingResult);

  function recordPractice(attempt: CopyAttempt) {
    if (attemptOwner === null || attemptOwner !== getTrainingOwner()) return;
    recordOwner = attemptOwner;
    pendingRecord = createPracticeSessionRecord(attempt, attempt.id ?? crypto.randomUUID());
    if (pendingRecord) {
      unsavedRecords.set(recordOwner, pendingRecord);
      void savePractice();
    }
  }

  async function savePractice() {
    if (!pendingRecord || persistenceStatus === 'saving') return;
    const record = pendingRecord;
    const owner = recordOwner ?? getTrainingOwner();
    persistenceStatus = 'saving';
    let db: IDBDatabase | null = null;
    try {
      db = await openTrainingDb();
      await createSessionRepository(db, owner).saveSession(record);
      await tick();
      await copyStore.clearForAttempt(record.id, owner);
      if (unsavedRecords.get(owner) === record) unsavedRecords.delete(owner);
      if (owner === getTrainingOwner() && pendingRecord === record) {
        pendingRecord = null;
        persistenceStatus = 'saved';
      }
    } catch (error) {
      console.error('Failed to save practice history:', error);
      if (owner === getTrainingOwner() && pendingRecord === record) persistenceStatus = 'failed';
    } finally {
      if (db) closeTrainingDb(db);
    }
  }

  function hasWorkAtRisk() {
    return hasPendingResult || Boolean(practice?.hasUnfinishedCopy());
  }

  beforeNavigate((navigation) => {
    if (allowUnload || navigation.to?.url.href === bypassDestination) {
      bypassDestination = null;
      return;
    }
    if (!hasWorkAtRisk()) return;
    if (!navigation.to) {
      navigation.cancel();
      return;
    }
    const source = navigation.from?.url ?? page.url;
    const target = navigation.to.url;
    if (source.pathname === target.pathname && source.search === target.search) return;
    navigation.cancel();
    if (departure) return;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    practice?.prepareToLeave();
    const owner = getTrainingOwner();
    const delta = navigation.type === 'popstate' ? navigation.delta : null;
    navigationError = false;
    const restore = delta === null ? null : waitForHistoryRestore(source.href);
    historyRestore = restore;
    departure = createPracticeDeparture(
      restore?.promise ?? Promise.resolve(),
      () => {
        bypassDestination = target.href;
        if (delta !== null) window.history.go(delta);
        else if (navigation.willUnload) {
          allowUnload = true;
          window.location.assign(target.href);
        } else return goto(target.href);
      },
      () => !destroyed && owner === getTrainingOwner()
    );
  });

  async function cancelDeparture() {
    departure?.cancel();
    departure = null;
    historyRestore?.cancel();
    historyRestore = null;
    navigationError = false;
    await tick();
    if (!returnFocus?.isConnected) practice?.focusCopy();
  }

  async function confirmDeparture(saveDraft: boolean) {
    if (!departure || confirming || practiceOwner !== getTrainingOwner()) return;
    const pending = departure;
    confirming = true;
    navigationError = false;
    try {
      if (saveDraft) {
        await tick();
        if (departure !== pending || practiceOwner !== getTrainingOwner()) return;
        if (!(await copyStore.flushForDeparture())) return;
      } else await copyStore.clear();
      if (await pending.confirm()) departure = null;
    } catch {
      if (departure !== pending) return;
      bypassDestination = null;
      allowUnload = false;
      navigationError = true;
    } finally {
      confirming = false;
    }
  }

  afterNavigate(() => {
    bypassDestination = null;
    allowUnload = false;
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(ownerSwitchTimer);
    void copyStore.dispose();
    departure?.cancel();
    historyRestore?.cancel();
  });

  function handleBeforeUnload(event: BeforeUnloadEvent) {
    if (!allowUnload && hasWorkAtRisk()) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  async function loadEntry() {
    const resolved = tryGetTrainingOwner();
    if (!resolved.ok) {
      entryError = true;
      return;
    }
    entryError = false;
    const owner = resolved.owner;
    const resumeRequested = page.url.searchParams.get('resume') === 'copy';
    try {
      await copyStore.load();
    } catch {
      if (!destroyed) entryError = true;
      return;
    }
    if (resumeRequested && !destroyed && owner === getTrainingOwner() && copyStore.saved) {
      await copyStore.resume(copyStore.saved);
    }
  }

  // Keep existing character-explorer bookmarks useful after giving the tool its own page.
  onMount(() => {
    const initialOwner = tryGetTrainingOwner();
    practiceOwner = initialOwner.ok ? initialOwner.owner : 'unclaimed';
    if (!initialOwner.ok) entryError = true;
    loadDefaults();
    void loadEntry();
    const unsubscribe = subscribeTrainingSync(() => {
      const owner = getTrainingOwner();
      if (practiceOwner === owner) return;
      void cancelDeparture();
      practiceOwner = owner;
      ownerSwitched = true;
      clearTimeout(ownerSwitchTimer);
      ownerSwitchTimer = setTimeout(() => {
        if (!destroyed) ownerSwitched = false;
      }, 6000);
      void copyStore.load();
      loadDefaults();
      attemptOwner = null;
      recordOwner = owner;
      pendingRecord = unsavedRecords.get(owner) ?? null;
      persistenceStatus = pendingRecord ? 'failed' : null;
    });
    if (page.url.searchParams.get('mode') === 'familiarize') {
      void goto(localizedHref('/morse'), { replace: true });
    }
    return unsubscribe;
  });
</script>

<svelte:window onbeforeunload={handleBeforeUnload} />

<svelte:head>
  <title>{m.nav_practice()} · {SITE_NAME}</title>
</svelte:head>

<div class="practice-page training-page">
  <header class="practice-header flex items-center justify-between flex-wrap gap-2">
    <div class="practice-title">
      <h1 class="page-title training-title">{m.nav_practice()}</h1>
      <InfoTip
        heading
        label={m.common_tip_label({ topic: m.nav_practice() })}
        text={m.practice_mastery_notice()}
      />
    </div>
    {#if showPractice || showSaveLeave}
      <div class="practice-header-actions">
        {#if showSaveLeave}
          <button class="btn-ghost" disabled={confirming} onclick={() => void saveCopyAndLeave()}
            >{m.session_save_leave()}</button
          >
        {/if}
        {#if showPractice}
          <button
            type="button"
            class="practice-audio-trigger"
            aria-haspopup="dialog"
            aria-expanded={audioDialogOpen}
            aria-label={audioButtonLabel}
            title={m.practice_audio_heading()}
            onclick={(event) => practice?.openAudioSettings(event.currentTarget)}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span class="audio-trigger-readout" aria-hidden="true">
              <span class="audio-trigger-metric"
                >{audioDisplay.charWpm}/{audioDisplay.effWpm}<span class="audio-trigger-unit"
                  >&nbsp;WPM</span
                ></span
              >
              <span class="audio-trigger-sep">·</span>
              <span class="audio-trigger-metric">{audioDisplay.freq}&nbsp;Hz</span>
              {#if audioVolumePct !== 100}
                <span class="audio-trigger-vol">
                  <span class="audio-trigger-sep">·</span>
                  <span>{audioVolumePct}%</span>
                </span>
              {/if}
            </span>
          </button>
        {/if}
      </div>
    {/if}
  </header>

  <TrainingSyncStatus {...trainingSyncState} />
  {#if copyStore.blocked}<p role="alert">{m.session_resume_error()}</p>
    <button class="btn-ghost" onclick={() => void copyStore.load()}>{m.common_retry()}</button>
  {:else if copyStore.saveError}<p role="alert">{m.session_save_error()}</p>
    <button class="btn-ghost" onclick={() => copyStore.retry()}>{m.common_retry()}</button>
  {/if}
  {#if ownerSwitched}
    <p class="notice" role="status">{m.practice_owner_switched()}</p>
  {/if}
  {#if entryError}
    <p role="alert">{m.common_load_error()}</p>
    <button class="btn-ghost" onclick={() => void loadEntry()}>{m.common_retry()}</button>
  {:else if copyStore.loading}<p role="status">{m.common_loading()}</p>
  {:else if copyStore.saved && !copyStore.blocked}<SavedSessions
      entries={[copyStore.saved]}
      onContinue={(entry) => void copyStore.resume(entry)}
      onDiscard={(entry) => void copyStore.discard(entry)}
    />
  {:else if !copyStore.blocked}
    {#key practiceOwner}
      <ContinuousCopyPractice
        resume={copyStore.restore}
        onSetup={savePracticeSetup}
        onVolume={saveDeviceVolume}
        onAudioChange={(next) => {
          audioDisplay = next;
        }}
        onAudioDialogChange={(open) => {
          audioDialogOpen = open;
        }}
        onCheckpoint={copyStore.checkpoint}
        bind:this={practice}
        {...defaults}
        onFinish={() => void goto(localizedHref('/morse/learn'))}
        onStart={() => {
          attemptOwner ??= getTrainingOwner();
        }}
        onReview={recordPractice}
        {persistenceStatus}
        onRetrySave={() => void savePractice()}
      />
    {/key}
  {/if}
</div>

<ExitSessionDialog
  isOpen={departure !== null}
  title={hasPendingResult ? m.practice_leave_title() : m.practice_save_draft_question()}
  description={copyStore.saveError
    ? m.session_save_error()
    : navigationError
      ? m.practice_navigation_error()
      : hasPendingResult
        ? m.lesson_save_discard_hint()
        : m.practice_leave_description()}
  confirmLabel={hasPendingResult ? m.lesson_leave_unsaved() : m.practice_discard_leave()}
  cancelLabel={m.practice_keep_result()}
  returnFocusTo={returnFocus}
  onCancel={() => void cancelDeparture()}
  busy={confirming}
  onSaveLeave={hasPendingResult ? undefined : () => void confirmDeparture(true)}
  saveLabel={m.practice_save_continue()}
  onConfirm={() => void confirmDeparture(false)}
/>

<style>
  .practice-header {
    margin-bottom: min(var(--space-8), 5vw);
    --tip-trigger-size: 48px;
  }
  .practice-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    min-width: 0;
    max-width: 100%;
  }
  .practice-title h1 {
    min-width: 0;
    max-width: 100%;
  }
  .practice-header-actions {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: var(--space-2);
    max-width: 100%;
  }
  .practice-audio-trigger {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    min-width: 2.75rem;
    min-height: 2.75rem;
    max-width: 100%;
    padding: 0.35rem 0.75rem;
    border: 1px solid var(--border-card);
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
    line-height: 1.25;
    cursor: pointer;
    transition:
      border-color var(--transition-fast) var(--ease-smooth),
      background-color var(--transition-fast) var(--ease-smooth),
      color var(--transition-fast) var(--ease-smooth);
  }
  .practice-audio-trigger :global(svg) {
    flex-shrink: 0;
    color: var(--text-secondary);
    transition: color var(--transition-fast) var(--ease-smooth);
  }
  .practice-audio-trigger:hover {
    border-color: var(--border-control);
    background: var(--bg-inset);
    color: var(--text-primary);
  }
  .practice-audio-trigger:hover :global(svg),
  .practice-audio-trigger[aria-expanded='true'] :global(svg) {
    color: var(--text-primary);
  }
  .practice-audio-trigger:active {
    border-color: var(--border-control-hover);
    background: var(--selection-bg);
  }
  .practice-audio-trigger[aria-expanded='true'] {
    border-color: var(--border-control);
    color: var(--text-primary);
  }
  .audio-trigger-readout {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.15rem 0.35rem;
    min-width: 0;
    color: var(--text-primary);
    font-weight: 500;
  }
  .audio-trigger-metric {
    white-space: nowrap;
  }
  .audio-trigger-sep {
    color: var(--text-muted);
  }
  .audio-trigger-vol {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    white-space: nowrap;
    color: var(--text-secondary);
  }
  @media (max-width: 599px) {
    .practice-audio-trigger {
      gap: 0.375rem;
      padding-inline: 0.625rem;
    }
    .audio-trigger-readout {
      gap: 0.15rem 0.3rem;
    }
    .audio-trigger-vol {
      display: none;
    }
  }
  @media (max-width: 359px) {
    .audio-trigger-unit {
      display: none;
    }
  }
  .practice-page :global(.saved-sessions) {
    padding: var(--space-4) 0;
    background: transparent;
    border-top: 1px solid color-mix(in oklab, var(--border) 65%, transparent);
    border-radius: 0;
  }
</style>
