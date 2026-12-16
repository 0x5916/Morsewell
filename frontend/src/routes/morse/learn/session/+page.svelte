<script lang="ts">
  import { getLessonCharacterSet } from '#lib/training/sequence.ts';
  import { armCheckStart, consumeCheckStart } from '#lib/check-start-intent.ts';
  import { mixedGapText } from '#lib/components/learning/recommendation-copy.ts';
  import {
    loadCheckpoint,
    listCheckpoints,
    saveCheckpoint,
    removeCheckpoint,
    claimSession,
    checkpointMetadata,
    type GuidedCheckpoint
  } from '#lib/data/session-checkpoints.ts';
  import type { EvidencePresentation } from '#lib/audio/evidence-engine.ts';
  import { browser } from '$app/env';
  import { page } from '$app/state';
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
  import { onDestroy, onMount, tick } from 'svelte';
  import { hasPendingLocaleCanonicalization, localizedHref } from '#lib/i18n.svelte.ts';
  import { createEvidenceAudioEngine } from '#lib/audio/evidence-engine.ts';
  import {
    createLearningEvidenceRepository,
    openLearningEvidenceDb
  } from '#lib/data/learning-evidence.ts';
  import { createEvidenceSessionRepositories } from '#lib/data/evidence-session.ts';
  import {
    activeLearningProfile,
    isAuthoritativeLearningSnapshot,
    learningRecommendationHref,
    returnScreeningTargets
  } from '#lib/data/learning-snapshot.ts';
  import {
    buildMixedCheck,
    type MixedCheckSession
  } from '#lib/training/learning-policy/mixed-plan.ts';
  import {
    deriveGuidedLessonAccess,
    isGuidedLessonUnlocked
  } from '#lib/training/v2/lesson-access.ts';
  import { createSessionId } from '#lib/training/v2/ids.ts';
  import MixedCheckPanel from '#lib/components/learning/MixedCheckPanel.svelte';
  import {
    learningData,
    learningSnapshotForOwner,
    retryLearningData
  } from '#lib/learning-data-state.svelte.ts';
  import { tryGetTrainingOwner } from '#lib/training-owner.ts';
  import { learningSyncState, syncLearningNow } from '#lib/learning-sync.svelte.ts';
  import { isHistoryReady } from '#lib/learning-history-status.ts';
  import { openTrainingDb } from '#lib/data/training-db.ts';
  import { createAttemptRepository } from '#lib/data/attempt-repository.ts';
  import { createSessionRepository } from '#lib/data/session-repository.ts';
  import { GuidedSessionController } from '#lib/training/v2/session-controller.svelte.ts';
  import type { AnswerSource } from '#lib/training/v2/types.ts';
  import SessionShell from '#lib/components/learning/SessionShell.svelte';
  import AudioPrompt from '#lib/components/learning/AudioPrompt.svelte';
  import RecognitionPrompt from '#lib/components/learning/RecognitionPrompt.svelte';
  import SessionResult from '#lib/components/learning/SessionResult.svelte';
  import ReviewPanel from '#lib/components/learning/ReviewPanel.svelte';
  import { buildReviewPlan, type ReviewPlan } from '#lib/training/targeted-review.ts';
  import { readClientCwSettings } from '#lib/cwSync.ts';
  import { acceptsSessionContinue } from '#lib/components/learning/keyboard.ts';
  import * as m from '#lib/paraglide/messages.js';
  import { retainTrainingPersistence } from '#lib/pending-training-persistence.ts';
  import { AlertCircle, Check, Lock, Pause } from '@lucide/svelte';
  import TrainingSyncStatus from '#lib/components/TrainingSyncStatus.svelte';
  import {
    getTrainingOwner,
    trainingSyncState,
    subscribeTrainingSync
  } from '#lib/training-sync.svelte.ts';
  import { saveBeforeSessionNavigation, type PendingSessionNavigation } from './navigation';
  import { readSessionIntent } from './intent';
  import { waitForHistoryRestore, type HistoryRestore } from '#lib/history-restore.ts';

  let mixedPlan = $state.raw<MixedCheckSession | null>(null);
  const intent = $derived(
    readSessionIntent(browser ? page.url.searchParams : new URLSearchParams())
  );
  const checkValue = $derived(intent.check);
  let controller = $state<GuidedSessionController | null>(null);
  let readCheckInterruption = $state.raw<(() => boolean) | undefined>();
  // Playback and pause transitions replace the current state after the audio evidence changes.
  const checkInterrupted = $derived(
    Boolean(mixedPlan && controller?.currentPrompt && readCheckInterruption?.())
  );
  const saveWouldInvalidateCheck = $derived(
    Boolean(
      mixedPlan &&
      !checkInterrupted &&
      controller?.state.promptStarted &&
      !['feedback', 'complete', 'abandoned'].includes(controller.phase)
    )
  );
  const unloadNeedsConfirmation = $derived(
    Boolean(controller && (controller.persistenceStatus !== 'saved' || saveWouldInvalidateCheck))
  );
  const checkResultStatus = $derived.by(() => {
    if (!isHistoryReady(learningData.historyStatus)) return null;
    const entry = learningData.snapshot?.history.find(
      (item) => item.id === controller?.state.sessionId
    );
    if (entry?.evidenceStatus === 'rejected') return 'rejected';
    if (entry?.recordedStatus === 'in-progress') return null;
    return entry?.status === 'completed' || entry?.status === 'incomplete' ? entry.status : null;
  });
  let db: IDBDatabase | null = null;
  let initializing = $state(true);
  let initializationError = $state(false);
  let lockedLesson = $state<{ step: number; unlockedStep: number } | null>(null);
  let guidedUnlockedStep = $state(1);
  let leaving = $state(false);
  let pendingAction = $state<'exit' | 'repeat' | 'next' | null>(null);
  let pendingSaveLeave = false;
  let pendingNavigation = $state.raw<PendingSessionNavigation | null>(null);
  let bypassDestination: string | null = null;
  let allowUnload = false;
  let historyRestore: HistoryRestore | null = null;
  let answerDraft = $state('');
  let onVisibility: (() => void) | null = null;
  let initialization = 0;
  let destroyed = false;
  let entryHidden = false;
  let sessionKey: string | null = null;
  let updatingSessionUrl = false;
  let reviewPlan = $state.raw<ReviewPlan | null>(null);
  let reviewStarted = $state(false);
  let reviewUnavailable = $state(false);
  let historyBlocked = $state<'initializing' | 'unavailable' | 'incomplete' | null>(null);
  // Revision at which a blocked entry last attempted validation. The recovery
  // effect only retries after the shared projection actually advances, so a
  // persistently failing refresh cannot livelock startSession.
  let lastBlockedRevision = -1;
  let reviewRound = $state(0);
  const reviewValue = $derived(intent.review);
  const previousPrompt = $derived(controller?.state.prompts[controller.currentPromptIndex - 1]);
  const introduceFormat = $derived(
    controller?.currentPrompt?.spec.kind !== previousPrompt?.spec.kind ||
      controller?.currentPrompt?.spec.expectedText.length !==
        previousPrompt?.spec.expectedText.length ||
      controller?.currentPrompt?.isScored !== previousPrompt?.isScored
  );
  let resumeAfterExit = $state(false);
  let showCheckExitConfirm = $state(false);
  let sessionOwner: string | null = null;
  const controllerOwners = new WeakMap<GuidedSessionController, string>();
  let discardPersistence = false;
  const suspendedControllers = new WeakSet<GuidedSessionController>();
  const sessionLeases = new WeakMap<GuidedSessionController, () => Promise<void>>();
  const resumeValue = $derived(intent.resume);
  const step = $derived(intent.step);
  const routeKey = $derived(intent.key);

  async function releaseSession(
    ctrl: GuidedSessionController | null,
    database: IDBDatabase | null,
    discard = false
  ) {
    if (!ctrl) {
      database?.close();
      return;
    }
    if (!suspendedControllers.has(ctrl)) ctrl.abandon();
    const cleanup = async () => {
      try {
        await ctrl.dispose();
      } finally {
        database?.close();
        await sessionLeases.get(ctrl)?.();
        sessionLeases.delete(ctrl);
      }
    };
    if (discard) await cleanup();
    else
      await retainTrainingPersistence({
        key: ctrl,
        owner: controllerOwners.get(ctrl) ?? getTrainingOwner(),
        save: () => ctrl.retryPersistence(),
        cleanup
      });
  }

  async function startSession(beginReview = false, continueSaved = true) {
    // A bare (non-localized) URL is replaced with its locale-prefixed equivalent
    // by a full document navigation after the router settles. Starting a session
    // in this document would persist a training session and guided checkpoint
    // that the replacement document then duplicates with a fresh session, so the
    // localized document owns the actual start.
    if (hasPendingLocaleCanonicalization()) return;
    entryHidden = document.hidden;
    const entryHref = page.url.pathname + page.url.search;
    let entryAudio = consumeCheckStart(entryHref);
    const releaseEntryAudio = () => {
      if (!entryAudio) return;
      // Re-arm the gesture-activated engine so a bounded retry keeps audio.
      armCheckStart(entryHref, entryAudio);
      entryAudio = undefined;
    };
    const {
      reviewTargets: requestedReviewTargets,
      reviewRequest,
      check: requestedCheck,
      checkTargets,
      invalid
    } = intent;
    mixedPlan = null;
    readCheckInterruption = undefined;
    reviewPlan = null;
    reviewUnavailable = invalid;
    historyBlocked = null;
    beginReview ||= requestedCheck !== null && Boolean(entryAudio);
    reviewStarted = beginReview;
    answerDraft = '';
    const resolvedOwner = tryGetTrainingOwner();
    if (!resolvedOwner.ok) {
      releaseEntryAudio();
      historyBlocked = 'unavailable';
      lastBlockedRevision = learningData.revision;
      initializing = false;
      return;
    }
    const owner = resolvedOwner.owner;
    sessionOwner = owner;
    const generation = ++initialization;
    const current = () =>
      !destroyed && generation === initialization && owner === getTrainingOwner();
    sessionKey = routeKey;
    discardPersistence = false;
    const previousController = controller;
    const previousDb = db;
    controller = null;
    db = null;
    initializing = true;
    initializationError = false;
    lockedLesson = null;
    pendingAction = null;
    pendingSaveLeave = false;
    pendingNavigation = null;
    resumeAfterExit = false;
    showCheckExitConfirm = false;
    let database: IDBDatabase | null = null;
    let pendingLease: (() => Promise<void>) | null = null;
    try {
      await releaseSession(previousController, previousDb);
      if (!current()) return;
      if (reviewUnavailable) return;
      database = await openTrainingDb();
      if (!current()) {
        database.close();
        return;
      }
      let attemptRepo = createAttemptRepository(database, owner);
      let sessionRepo = createSessionRepository(database, owner);
      const nowIso = new Date().toISOString();
      const allAttempts = await attemptRepo.getAttemptsByTimeRange(
        '0001-01-01T00:00:00.000Z',
        nowIso
      );
      if (!current()) {
        database.close();
        return;
      }
      const guidedAccess = deriveGuidedLessonAccess(allAttempts, nowIso);
      guidedUnlockedStep = guidedAccess.unlockedStep;
      const sound = readClientCwSettings();
      let loaded = continueSaved && resumeValue ? await loadCheckpoint(owner, resumeValue) : null;
      if (continueSaved && resumeValue && loaded?.kind !== 'guided')
        throw Error('Saved session unavailable');
      // A browser reload or history return of the same session URL keeps the
      // learner in the session they were running. Without this, the new document
      // starts a duplicate session and leaves the saved checkpoint orphaned.
      if (
        continueSaved &&
        resumeValue === null &&
        loaded === null &&
        !reviewRequest &&
        !checkTargets &&
        isReloadNavigation()
      ) {
        const saved = (await listCheckpoints(owner)).find(
          (entry) =>
            entry.kind === 'guided' &&
            !entry.review &&
            !entry.mixed &&
            entry.href === intent.checkpointHref &&
            entry.record.step === step
        );
        if (saved) loaded = saved;
      }
      const resume = loaded?.kind === 'guided' ? loaded : null;
      const resumeIsAssessment = Boolean(resume?.review || resume?.mixed);
      const guidedStep = resume?.record.step ?? step;
      if (
        !reviewRequest &&
        !checkTargets &&
        !resumeIsAssessment &&
        !isGuidedLessonUnlocked(guidedStep, guidedAccess)
      ) {
        lockedLesson = { step: guidedStep, unlockedStep: guidedAccess.unlockedStep };
        database.close();
        database = null;
        return;
      }
      const id = resume?.id ?? createSessionId();
      let firstPresentation: (id: string) => EvidencePresentation | null = () => null;
      let captureFirst: ((prompt: import('#lib/training/v2/types.ts').Prompt) => void) | undefined;
      let audio;
      if (resume) {
        pendingLease = await claimSession(owner, id, true);
        answerDraft = resume.draft;
        reviewPlan = resume.review;
        mixedPlan = resume.mixed;
        reviewStarted = true;
        if (resume.review || resume.mixed) {
          database.close();
          database = await openLearningEvidenceDb();
          const repo = createLearningEvidenceRepository(database, owner),
            records = await repo.all();
          if (records.some((r) => r.kind === 'terminal' && r.session_id === id)) {
            await removeCheckpoint(owner, id);
            throw Error('Saved session finalized');
          }
          const first = resume.first
            ? {
                ...resume.first,
                ...(resume.state.phase === 'feedback' ? {} : { valid: false, interrupted: true })
              }
            : null;
          audio = createEvidenceAudioEngine({
            ownerKey: owner,
            currentOwner: getTrainingOwner,
            source: resume.mixed
              ? 'mixed-check'
              : resume.review?.purpose === 'return-screening'
                ? 'screening'
                : 'coaching',
            sessionId: id,
            knownCharacters: checkpointMetadata(resume).knownCharacters,
            repository: repo
          });
          const adapted = createEvidenceSessionRepositories(
            repo,
            owner,
            checkpointMetadata(resume),
            audio,
            {
              session: resume.record,
              records,
              attempts: resume.state.attempts,
              first: first
                ? { promptId: resume.state.currentPrompt!.id, presentation: first }
                : undefined
            }
          );
          attemptRepo = adapted.attemptRepo;
          sessionRepo = adapted.sessionRepo;
          captureFirst = adapted.captureFirst;
          firstPresentation = adapted.firstPresentation;
          readCheckInterruption = adapted.hasInterruptedFirstListen;
        } else {
          const existing = await sessionRepo.getSession(id);
          if (existing && existing.status !== 'in-progress') {
            await removeCheckpoint(owner, id);
            throw Error('Saved session finalized');
          }
          if (!existing) await sessionRepo.saveSession(resume.record);
          audio = createEvidenceAudioEngine({
            ownerKey: owner,
            currentOwner: getTrainingOwner,
            source: 'guided'
          });
        }
      } else if (reviewRequest || checkTargets) {
        const snapshot = await learningSnapshotForOwner(owner);
        if (!current()) {
          database.close();
          return;
        }
        if (!snapshot) {
          releaseEntryAudio();
          historyBlocked = 'unavailable';
          lastBlockedRevision = learningData.revision;
          database.close();
          return;
        }
        // Never validate a review/check against an unresolved learning-history
        // projection. The type guard is the API-level guarantee: everything
        // below only runs on an authoritative snapshot.
        if (!isAuthoritativeLearningSnapshot(snapshot)) {
          releaseEntryAudio();
          historyBlocked =
            snapshot.historyStatus === 'initializing'
              ? 'initializing'
              : snapshot.historyStatus === 'unavailable'
                ? 'unavailable'
                : 'incomplete';
          lastBlockedRevision = learningData.revision;
          database.close();
          return;
        }
        const known = snapshot.knownCharacters;
        const screening =
          !checkTargets && reviewRequest?.purpose === 'return-screening'
            ? returnScreeningTargets(
                snapshot,
                requestedReviewTargets === null ? null : reviewRequest.targets
              )
            : null;
        if (!checkTargets && reviewRequest?.purpose === 'return-screening' && !screening?.length) {
          reviewUnavailable = true;
          database.close();
          return;
        }
        const targets = checkTargets ?? screening ?? reviewRequest!.targets;
        if (
          !known.length ||
          targets.some((target) => !known.includes(target)) ||
          (checkTargets && known.length < 2)
        ) {
          reviewUnavailable = true;
          database.close();
          return;
        }
        if (checkTargets) {
          mixedPlan = buildMixedCheck({
            ownerKey: owner,
            targets: checkTargets,
            knownCharacters: known,
            profile: activeLearningProfile(sound.char_wpm),
            effWpm: Math.min(sound.char_wpm, sound.eff_wpm),
            freqHz: sound.freq,
            startedAt: new Date().toISOString(),
            checkId: id,
            reviewCycleIds: Object.fromEntries(
              snapshot.characters
                .filter((c) => checkTargets.includes(c.character) && c.reviewState)
                .map((c) => [c.character, c.reviewState!.cycleId])
            )
          });
        } else {
          reviewPlan = buildReviewPlan(
            screening ? { ...reviewRequest!, targets: screening } : reviewRequest!,
            known,
            {
              charWpm: sound.char_wpm,
              effWpm: Math.min(sound.char_wpm, sound.eff_wpm),
              freqHz: sound.freq
            }
          );
        }
        database.close();
        database = null;
        if (!beginReview) return;
        pendingLease = await claimSession(owner, id);
        database = await openLearningEvidenceDb();
        if (!current()) {
          database.close();
          return;
        }
        const purpose = mixedPlan
          ? 'mixed-check'
          : reviewPlan!.purpose === 'return-screening'
            ? 'screening'
            : 'coaching';
        const evidenceRepository = createLearningEvidenceRepository(database, owner);
        audio = createEvidenceAudioEngine({
          ownerKey: owner,
          currentOwner: getTrainingOwner,
          source: purpose,
          base: entryAudio,
          sessionId: id,
          knownCharacters: known,
          repository: evidenceRepository
        });
        entryAudio = undefined;
        const local = createEvidenceSessionRepositories(
          evidenceRepository,
          owner,
          {
            purpose,
            targets: mixedPlan?.plan.targets ?? reviewPlan!.targets,
            knownCharacters: known,
            prompts: mixedPlan?.prompts ?? reviewPlan!.prompts,
            profile: activeLearningProfile(sound.char_wpm),
            reviewCycleIds: mixedPlan?.plan.reviewCycleIds
          },
          audio
        );
        attemptRepo = local.attemptRepo;
        sessionRepo = local.sessionRepo;
        captureFirst = local.captureFirst;
        firstPresentation = local.firstPresentation;
        readCheckInterruption = local.hasInterruptedFirstListen;
      } else {
        pendingLease = await claimSession(owner, id);
        audio = createEvidenceAudioEngine({
          ownerKey: owner,
          currentOwner: getTrainingOwner,
          source: 'guided'
        });
      }
      if (!current()) {
        await audio.dispose();
        database?.close();
        return;
      }
      const checkpointContext = {
        review: reviewPlan,
        mixed: mixedPlan,
        href: intent.checkpointHref
      };
      const ctrl = new GuidedSessionController({
        ...(resume
          ? {
              resume: { state: resume.state, record: resume.record, draft: resume.draft },
              prompts: resume.state.prompts
            }
          : {}),
        saveCheckpoint: async (state, record, draft) => {
          if (['complete', 'abandoned'].includes(state.phase)) {
            await removeCheckpoint(owner, id);
            return;
          }
          const value: GuidedCheckpoint = {
            version: 1,
            kind: 'guided',
            id,
            href: checkpointContext.href,
            savedAt: new Date().toISOString(),
            draft,
            state,
            record,
            review: checkpointContext.review,
            mixed: checkpointContext.mixed,
            first: state.currentPrompt ? firstPresentation(state.currentPrompt.id) : null
          };
          await saveCheckpoint(owner, JSON.parse(JSON.stringify(value)));
        },
        sessionId: id,
        step: guidedStep,
        ...(mixedPlan
          ? {
              prompts: mixedPlan.prompts,
              allowProgression: false,
              feedback: 'after-check' as const
            }
          : reviewPlan
            ? { prompts: reviewPlan.prompts, allowProgression: false }
            : {}),
        audioEngine: audio,
        onPromptPlayback: captureFirst,
        attemptRepo,
        sessionRepo,
        allHistoricalAttempts: allAttempts
      });
      if (pendingLease) {
        sessionLeases.set(ctrl, pendingLease);
        pendingLease = null;
      }
      controllerOwners.set(ctrl, owner);
      controller = ctrl;
      db = database;
      await ctrl.start();
      if (mixedPlan && !resume && current()) {
        if (ctrl.phase === 'idle' || !(await ctrl.flushPersistence())) {
          initializationError = true;
          return;
        }
        const url = new URL(page.url.href);
        url.searchParams.set('resume', id);
        updatingSessionUrl = true;
        try {
          bypassDestination = url.href;
          await goto(url, { shallow: true, replace: true, reset: false });
          await tick();
          sessionKey = routeKey;
        } finally {
          updatingSessionUrl = false;
        }
      }
      if (mixedPlan && beginReview && !resume && current() && !entryHidden && !document.hidden)
        ctrl.play();
      else if (mixedPlan && (document.hidden || entryHidden)) ctrl.pause();
    } catch (err) {
      database?.close();
      if (current()) {
        initializationError = true;
        console.error('Failed to initialize guided session:', err);
      }
    } finally {
      void entryAudio?.dispose();
      await pendingLease?.();
      if (current()) initializing = false;
    }
  }

  onMount(() => {
    void startSession();
    onVisibility = () => {
      if (document.hidden) entryHidden = true;
      controller?.handleVisibilityChange(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibility);
    const stopTraining = subscribeTrainingSync(() => {
      if (sessionOwner === null || sessionOwner === getTrainingOwner()) return;
      initialization++;
      pendingAction = null;
      pendingNavigation = null;
      resumeAfterExit = false;
      showCheckExitConfirm = false;
      sessionOwner = getTrainingOwner();
      const previousController = controller;
      const previousDb = db;
      controller = null;
      db = null;
      initializing = false;
      initializationError = true;
      void releaseSession(previousController, previousDb, discardPersistence).catch((error) =>
        console.error('Session cleanup failed:', error)
      );
    });
    return () => {
      stopTraining();
    };
  });

  // Re-validate as soon as the shared learning-history projection becomes usable,
  // and keep the recovery panel accurate if initialization settles as unavailable.
  $effect(() => {
    if (!historyBlocked) return;
    const status = learningData.historyStatus;
    const revision = learningData.revision;
    // Only retry after the projection advanced; otherwise keep the recovery
    // panel (with its explicit retry action) instead of looping startSession.
    if (isHistoryReady(status) && revision !== lastBlockedRevision) {
      historyBlocked = null;
      void startSession();
    } else if (status === 'unavailable' || status === 'incomplete') {
      historyBlocked = status;
    }
  });

  afterNavigate(() => {
    bypassDestination = null;
    allowUnload = false;
    if (!updatingSessionUrl && sessionKey !== null && sessionKey !== routeKey) {
      reviewRound = 0;
      void startSession();
    }
  });

  onDestroy(() => {
    destroyed = true;
    initialization += 1;
    historyRestore?.cancel();
    if (onVisibility && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
      onVisibility = null;
    }
    // Svelte cleanup is synchronous. This owned promise closes storage after queued writes settle.
    void releaseSession(controller, db, discardPersistence).catch((err) =>
      console.error('Session cleanup failed:', err)
    );
    controller = null;
    db = null;
  });

  async function continueNavigation(navigation: PendingSessionNavigation, discard = false) {
    if (leaving || !controller) return;
    const owner = getTrainingOwner();
    const ctrl = controller;
    leaving = true;
    try {
      if (discard) discardPersistence = true;
      await saveBeforeSessionNavigation(ctrl, navigation, {
        discard,
        isActive: () => !destroyed && owner === getTrainingOwner() && controller === ctrl
      });
    } finally {
      leaving = false;
    }
  }

  beforeNavigate((navigation) => {
    if (allowUnload || (navigation.to && navigation.to.url.href === bypassDestination)) {
      bypassDestination = null;
      return;
    }
    const ctrl = controller;
    if (!ctrl) return;
    if (!navigation.to) {
      // A tab close/reload cannot be replayed asynchronously; the browser owns this decision.
      if (unloadNeedsConfirmation) navigation.cancel();
      return;
    }
    const source = navigation.from?.url ?? page.url;
    const target = navigation.to.url;
    if (source.pathname === target.pathname && source.search === target.search) return;
    if (ctrl.persistenceStatus === 'saved' && ['complete', 'abandoned'].includes(ctrl.phase))
      return;
    navigation.cancel();
    if (leaving) return;
    const delta = navigation.type === 'popstate' ? navigation.delta : null;
    const destination = target.href;
    const restore = delta === null ? null : waitForHistoryRestore(source.href);
    historyRestore = restore;
    const pending: PendingSessionNavigation = {
      restored: restore?.promise ?? Promise.resolve(),
      resume: () => {
        bypassDestination = destination;
        if (delta !== null) window.history.go(delta);
        else if (navigation.willUnload) {
          allowUnload = true;
          window.location.assign(destination);
        } else return goto(destination);
      }
    };
    pendingAction = null;
    pendingNavigation = pending;
    if (!['complete', 'abandoned'].includes(ctrl.phase)) {
      handleExitRequest();
      showCheckExitConfirm = true;
    } else void continueNavigation(pending);
  });

  async function saveAndLeave() {
    const ctrl = controller,
      owner = getTrainingOwner();
    if (!ctrl || leaving) return;
    leaving = true;
    pendingSaveLeave = true;
    const navigation = pendingNavigation;
    ctrl.suspend();
    try {
      if (!(await ctrl.flushPersistence()) || destroyed || owner !== getTrainingOwner()) return;
      await navigation?.restored;
      if (destroyed || owner !== getTrainingOwner()) return;
      suspendedControllers.add(ctrl);
      await releaseSession(ctrl, db);
      db = null;
      if (destroyed || owner !== getTrainingOwner()) return;
      controller = null;
      pendingSaveLeave = false;
      if (navigation) await navigation.resume();
      else {
        bypassDestination = new URL(localizedHref('/morse/learn'), page.url.href).href;
        await goto(bypassDestination);
      }
    } finally {
      leaving = false;
    }
  }

  async function leaveSession(action: 'exit' | 'repeat' | 'next', discard = false) {
    if (leaving) return;
    leaving = true;
    pendingAction = action;
    pendingNavigation = null;
    const ctrl = controller;
    const owner = getTrainingOwner();
    const nextStep = (ctrl?.summary?.step ?? step) + 1;
    try {
      ctrl?.abandon();
      if (!discard && ctrl && !(await ctrl.flushPersistence())) return;
      if (destroyed || owner !== getTrainingOwner() || ctrl !== controller) return;
      discardPersistence = discard;
      await releaseSession(ctrl, db, discard);
      if (destroyed || owner !== getTrainingOwner() || ctrl !== controller) return;
      db = null;
      controller = null;
      if (action === 'repeat') {
        if (reviewPlan) reviewRound += 1;
        await startSession(Boolean(reviewPlan || mixedPlan), false);
      } else {
        const destination = localizedHref(
          action === 'next'
            ? `/morse/learn/session?step=${nextStep}`
            : reviewPlan || mixedPlan
              ? '/morse/progress'
              : '/morse/learn'
        );
        bypassDestination = new URL(destination, page.url.href).href;
        await goto(destination);
      }
    } finally {
      leaving = false;
    }
  }

  async function retrySaving() {
    const ctrl = controller;
    const owner = getTrainingOwner();
    if (await ctrl?.retryPersistence()) {
      if (destroyed || owner !== getTrainingOwner() || ctrl !== controller) return;
      if (pendingSaveLeave) await saveAndLeave();
      else if (pendingNavigation) await continueNavigation(pendingNavigation);
      else if (pendingAction) await leaveSession(pendingAction);
    }
  }

  function handleBeforeUnload(event: BeforeUnloadEvent) {
    if (!allowUnload && unloadNeedsConfirmation) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  function handleExit() {
    if (pendingNavigation) void continueNavigation(pendingNavigation);
    else void leaveSession('exit');
  }

  function handlePauseToggle() {
    if (!controller) return;
    if (controller.phase === 'paused') {
      controller.resume();
      if (mixedPlan && controller.state.phase === 'ready') controller.play();
    } else {
      controller.pause();
    }
  }

  function handleExitRequest() {
    if (!controller) return;
    // Opening a confirmation must not interrupt a check's first presentation.
    resumeAfterExit =
      !mixedPlan && ['introducing', 'ready', 'playing', 'answering'].includes(controller.phase);
    if (resumeAfterExit) controller.pause();
  }

  function handleExitCancel() {
    pendingNavigation = null;
    historyRestore?.cancel();
    historyRestore = null;
    if (resumeAfterExit) controller?.resume();
    resumeAfterExit = false;
  }

  function handleSubmitAnswer(text: string, mode: AnswerSource) {
    if (!controller) return;
    // Ordinary guided history syncs only the input mode. Reviews and checks also capture the interface.
    const source = mode === 'full-alphabet' && !reviewPlan && !mixedPlan ? 'touch' : mode;
    if (controller.submitAnswer(text, source)) {
      answerDraft = '';
      if (mixedPlan && controller.phase === 'ready' && !document.hidden) controller.play();
    }
  }

  /** A full-document reload or history return, as opposed to an in-app link. */
  function isReloadNavigation(): boolean {
    if (typeof performance === 'undefined') return false;
    const entry = performance.getEntriesByType('navigation')[0] as
      PerformanceNavigationTiming | undefined;
    return entry?.type === 'reload' || entry?.type === 'back_forward';
  }

  function handleContinue() {
    if (!controller || leaving) return;
    const playNext = controller.canPlayNextSound;
    if (controller.continue()) {
      answerDraft = '';
      if (playNext && !document.hidden) controller.play();
    }
  }

  function beginCheck(restart = false) {
    if (leaving || initializing) return;
    armCheckStart(page.url.pathname + page.url.search);
    if (restart) void leaveSession('repeat');
    else void startSession(true);
  }

  function handleKeydown(event: KeyboardEvent) {
    if (
      leaving ||
      pendingAction ||
      pendingNavigation ||
      !controller ||
      !acceptsSessionContinue(event, controller.phase)
    )
      return;
    event.preventDefault();
    handleContinue();
  }

  function handleNextLesson() {
    void leaveSession('next');
  }

  function handleRepeatLesson() {
    void leaveSession('repeat');
  }
</script>

<svelte:window onkeydown={handleKeydown} onbeforeunload={handleBeforeUnload} />

<svelte:head>
  <title
    >{checkValue !== null
      ? m.mixed_title()
      : reviewValue !== null
        ? m.review_history_heading()
        : m.lesson_page_title({ step })}</title
  >
</svelte:head>

{#if historyBlocked}
  <div class="loading-stage">
    <div class="recovery-panel">
      {#if historyBlocked === 'initializing'}
        <p role="status">{m.learning_history_loading()}</p>
      {:else}
        <h1>{m.learning_history_unavailable_title()}</h1>
        <p>
          {historyBlocked === 'incomplete'
            ? m.learning_coverage_partial()
            : m.learning_history_unavailable()}
        </p>
        <button
          type="button"
          class="btn-primary"
          onclick={() => {
            void syncLearningNow({ force: true, reason: 'manual' });
            void startSession();
          }}>{m.learning_history_retry()}</button
        >
        <a class="btn-ghost" href={localizedHref('/settings#learning-evidence')}
          >{m.learning_overview_heading()}</a
        >
      {/if}
    </div>
  </div>
{:else if reviewUnavailable}
  <div class="loading-stage">
    <div class="recovery-panel">
      <h1>{checkValue !== null ? m.mixed_title() : m.review_unavailable_title()}</h1>
      {#if intent.invalid}<p>{m.review_unavailable()}</p>
      {:else if checkValue !== null}<p>{m.mixed_needs_characters()}</p>
      {:else if intent.reviewRequest?.purpose === 'return-screening'}<p>
          {m.screening_needs_proficiency()}
        </p>
      {:else}<p>{m.coaching_needs_characters()}</p>{/if}
      <a class="btn-primary" href={localizedHref('/morse/learn')}>{m.home_all_lessons()}</a>
      {#if !intent.invalid && intent.reviewRequest?.purpose !== 'return-screening'}<a
          class="btn-ghost"
          href={localizedHref('/morse')}>{m.review_unavailable_familiarize()}</a
        >{/if}
    </div>
  </div>
{:else if lockedLesson}
  <div class="loading-stage">
    <div class="recovery-panel" role="alert">
      <Lock size={24} aria-hidden="true" />
      <h1>{m.lesson_locked_title({ step: lockedLesson.step })}</h1>
      <p>{m.lesson_locked_description()}</p>
      <a class="btn-primary" href={localizedHref('/morse/learn')}>{m.progress_return_course()}</a>
    </div>
  </div>
{:else if initializationError}
  <div class="loading-stage">
    <div class="recovery-panel" role="alert">
      <AlertCircle size={24} aria-hidden="true" />
      <p>{resumeValue ? m.session_resume_error() : m.lesson_initialization_error()}</p>
      <a class="btn-ghost" href={localizedHref('/morse/learn')}>{m.home_all_lessons()}</a>
      <button type="button" class="btn-primary" onclick={() => startSession()}
        >{m.lesson_retry_start()}</button
      >
    </div>
  </div>
{:else if reviewPlan && !reviewStarted && !initializing}
  <div class="loading-stage review-setup">
    <ReviewPanel
      plan={reviewPlan}
      onStart={() => startSession(true)}
      onRepeat={handleRepeatLesson}
      onFinish={handleExit}
    />
  </div>
{:else if mixedPlan && !reviewStarted && !initializing}
  <div class="loading-stage review-setup">
    <section class="mixed-setup">
      <h1>{m.mixed_targets({ characters: mixedPlan.plan.targets.join(', ') })}</h1>
      <p>{m.mixed_setup({ count: mixedPlan.prompts.length })}</p>
      <p>{m.mixed_support_hint()}</p>
      <button type="button" class="btn-primary" onclick={() => beginCheck()}
        >{m.check_begin_explicit()}</button
      >
      <a class="link" href={localizedHref('/morse/learn')}>{m.progress_return_course()}</a>
    </section>
  </div>
{:else if !browser || initializing || !controller}
  <div class="loading-stage" role="status" aria-label={m.lesson_loading()}>
    <div class="skeleton loading-box"></div>
  </div>
{:else}
  {#snippet storageStatus()}
    {#if controller?.persistenceStatus === 'failed'}
      <div class="recovery-panel" role="alert">
        <AlertCircle size={20} aria-hidden="true" />
        <p>{m.lesson_save_failed()}</p>
        <button type="button" class="btn-primary" disabled={leaving} onclick={retrySaving}
          >{m.lesson_retry_save()}</button
        >
        {#if pendingAction || pendingNavigation}
          <p>{m.lesson_save_discard_hint()}</p>
          <button
            type="button"
            class="btn-ghost"
            disabled={leaving}
            onclick={() =>
              pendingNavigation
                ? continueNavigation(pendingNavigation, true)
                : pendingAction && leaveSession(pendingAction, true)}
            >{m.lesson_leave_unsaved()}</button
          >
        {/if}
      </div>
    {:else if controller?.persistenceStatus === 'saving'}
      <p class="save-status" role="status">{m.lesson_saving()}</p>
    {:else if controller?.persistenceStatus === 'saved'}
      {#if controller.phase === 'complete' && !reviewPlan && !mixedPlan}
        <p class="save-status" role="status">
          <Check size={18} aria-hidden="true" />{m.lesson_saved()}
        </p>
      {/if}
      {#if reviewPlan || mixedPlan}<TrainingSyncStatus
          expanded={!mixedPlan || ['paused', 'complete'].includes(controller.phase)}
          owner={learningSyncState.owner}
          pending={learningSyncState.pending}
          rejected={learningSyncState.rejected}
          blocked={learningSyncState.blocked}
          error={learningSyncState.error}
          syncing={learningSyncState.syncing}
          synced={learningSyncState.synced}
        />{:else}<TrainingSyncStatus
          owner={trainingSyncState.owner}
          pending={trainingSyncState.pending}
          error={trainingSyncState.error}
          syncing={trainingSyncState.syncing}
          synced={trainingSyncState.synced && ['complete', 'abandoned'].includes(controller.phase)}
        />{/if}
    {/if}
  {/snippet}

  {#snippet checkRules()}<details class="ui-disclosure">
      <summary>{m.check_how()}</summary>
      <p>{m.mixed_setup({ count: mixedPlan?.prompts.length ?? 0 })}</p>
      <p>{m.mixed_support_hint()}</p>
      <p>{mixedGapText()}</p>
    </details>{/snippet}

  <SessionShell
    phaseLabel={controller.phase !== 'complete' && reviewPlan
      ? reviewPlan.purpose === 'return-screening'
        ? m.phase_return_round()
        : m.phase_coaching()
      : controller.currentPrompt?.spec.kind === 'unscored-match'
        ? m.phase_warmup()
        : undefined}
    review={Boolean(reviewPlan || mixedPlan)}
    assessment={Boolean(mixedPlan)}
    {checkInterrupted}
    {saveWouldInvalidateCheck}
    currentPromptIndex={controller.currentPromptIndex}
    totalPrompts={controller.totalPrompts}
    isPaused={controller.phase === 'paused'}
    complete={controller.phase === 'complete'}
    busy={leaving || (controller.phase === 'complete' && controller.persistenceStatus === 'saving')}
    canPause={!leaving &&
      ['introducing', 'ready', 'playing', 'answering', 'paused'].includes(controller.phase)}
    onSaveLeave={() => void saveAndLeave()}
    onExit={handleExit}
    onExitRequest={handleExitRequest}
    onExitCancel={handleExitCancel}
    onPauseToggle={handlePauseToggle}
    bind:showExitConfirm={showCheckExitConfirm}
    pauseDetails={mixedPlan ? checkRules : undefined}
  >
    {#if controller.phase !== 'complete'}
      <div class="session-status" data-saving={m.lesson_saving()}>{@render storageStatus()}</div>
    {/if}
    {#if controller.phase === 'paused' && !resumeAfterExit}
      <div class="paused-banner" class:check-paused={Boolean(mixedPlan)}>
        <Pause size={28} aria-hidden="true" />
        <h1
          tabindex="-1"
          {@attach (heading) => {
            heading.focus();
          }}
        >
          {mixedPlan ? m.check_paused() : m.lesson_paused()}
        </h1>
        <p>
          {checkInterrupted
            ? m.check_interrupted_hint()
            : reviewPlan
              ? m.review_unmeasured()
              : m.lesson_pause_hint()}
        </p>
        <button type="button" class="btn-primary" onclick={handlePauseToggle}>
          {checkInterrupted
            ? m.check_continue_practice()
            : mixedPlan
              ? m.check_resume()
              : m.lesson_resume()}
        </button>
        {#if checkInterrupted}
          <button
            type="button"
            class="btn-ghost"
            disabled={leaving}
            onclick={() => beginCheck(true)}>{m.check_restart()}</button
          >
        {/if}
      </div>
    {:else if controller.phase === 'complete' && controller.summary}
      {#if mixedPlan}<MixedCheckPanel
          plan={mixedPlan}
          snapshot={learningData.snapshot}
          unlockedLesson={guidedUnlockedStep}
          onRepeatCheck={learningData.authoritativeSnapshot &&
          learningRecommendationHref(
            learningData.authoritativeSnapshot.recommendation.primary,
            learningData.authoritativeSnapshot.knownCharacters
          ) === `/morse/learn/session?check=${checkValue}`
            ? () => beginCheck(true)
            : undefined}
          finalStatus={checkResultStatus}
          loadFailed={learningData.phase === 'failed' || Boolean(learningData.error)}
          onRetry={() => retryLearningData()}
          result={learningData.snapshot?.checks.find((c) => c.id === controller?.state.sessionId) ??
            null}
          busy={leaving || controller.persistenceStatus === 'saving'}
          {storageStatus}
          onFinish={handleExit}
        />
      {:else if reviewPlan}<ReviewPanel
          plan={reviewPlan}
          attempts={controller.attempts}
          status={controller.persistenceStatus}
          busy={leaving}
          round={reviewRound}
          {storageStatus}
          onStart={() => {}}
          onRepeat={handleRepeatLesson}
          onFinish={handleExit}
        />
      {:else}<SessionResult
          summary={controller.summary}
          persistenceStatus={controller.persistenceStatus}
          busy={leaving}
          {storageStatus}
          onNextLesson={handleNextLesson}
          onRepeatLesson={handleRepeatLesson}
          onFinish={handleExit}
        />{/if}
    {:else if controller.currentPrompt && ['unscored-match', 'contrast', 'recall', 'short-group'].includes(controller.currentPrompt.spec.kind) && ['ready', 'playing', 'answering', 'feedback', 'paused'].includes(controller.phase)}
      {#if checkInterrupted}<p class="save-status" role="status">{m.check_practice_only()}</p>{/if}
      <!-- A mixed check keeps one editor between sounds. Completing the check removes it. -->
      {#each controller.currentPrompt ? [controller.currentPrompt] : [] as prompt (mixedPlan?.plan.id ?? prompt.id)}
        <!-- Reviews and checks require unrestricted recall. Guided keys follow the whole lesson. -->
        <RecognitionPrompt
          lessonCharacters={reviewPlan || mixedPlan
            ? undefined
            : getLessonCharacterSet(controller.state.step)}
          phase={controller.phase}
          typed={['recall', 'short-group'].includes(prompt.spec.kind)}
          onSkip={mixedPlan ? () => handleSubmitAnswer('', 'keyboard') : undefined}
          scored={prompt.isScored}
          coaching={Boolean(reviewPlan)}
          assessment={Boolean(mixedPlan)}
          replayed={controller.replayCount > 0}
          canPlayNextSound={controller.canPlayNextSound}
          {introduceFormat}
          firstRecall={!reviewPlan &&
            !mixedPlan &&
            controller.currentPromptIndex ===
              controller.state.prompts.findIndex((prompt) => prompt.spec.kind === 'recall')}
          bind:draft={
            () => answerDraft,
            (value) => {
              answerDraft = value;
              controller?.setDraft(value);
            }
          }
          restoredUnscored={!reviewPlan &&
            !mixedPlan &&
            !prompt.isScored &&
            controller.state.prompts[controller.currentPromptIndex]?.isScored === true}
          latencyMs={controller.lastAttempt?.latencyMs}
          options={prompt.spec.options ?? []}
          expected={prompt.spec.expectedText}
          entered={controller.lastAttempt?.enteredText}
          isCorrect={controller.lastAttempt?.isCorrect}
          playingCharacter={controller.feedbackCharacter}
          audioError={controller.state.audioError}
          onPlay={() => controller?.play()}
          onReplay={() => controller?.replay()}
          onSelect={(ch) => handleSubmitAnswer(ch, 'grid')}
          onSubmit={handleSubmitAnswer}
          onHear={(ch) => controller?.playFeedback(ch)}
          onContinue={handleContinue}
        />
        {#if checkInterrupted && controller.phase === 'ready' && controller.state.audioError}
          <button
            type="button"
            class="btn-ghost"
            disabled={leaving}
            onclick={() => beginCheck(true)}>{m.check_restart()}</button
          >
        {/if}
      {/each}
    {:else if controller.currentPrompt?.spec.kind === 'introduction' && !['abandoned', 'idle'].includes(controller.phase)}
      <AudioPrompt
        phase={controller.phase}
        audioError={controller.state.audioError}
        isIntro
        introCharacter={controller.currentPrompt?.spec.expectedText ?? ''}
        introPlayed={controller.state.answerReadyAtMs !== null}
        showIntroHint={controller.currentPromptIndex === 0}
        onContinue={handleContinue}
        onPlay={() => controller?.play()}
        onReplay={() => controller?.replay()}
      />
    {/if}
    {#if controller.feedbackAudioError}
      <p role="alert">{m.lesson_feedback_audio_error()}</p>
    {/if}
  </SessionShell>
{/if}

<style>
  .mixed-setup {
    display: grid;
    gap: var(--space-4);
    max-width: 32rem;
  }
  .mixed-setup h1 {
    font-size: var(--text-2xl);
    font-weight: 600;
  }
  .mixed-setup .btn-primary {
    justify-self: start;
  }
  .loading-stage {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: var(--bg-base);
  }

  .review-setup {
    padding: var(--space-8) max(var(--space-4), env(safe-area-inset-right, 0px)) var(--space-8)
      max(var(--space-4), env(safe-area-inset-left, 0px));
  }

  .recovery-panel {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    max-width: 28rem;
    margin: var(--space-4) 0;
    padding: var(--space-4);
    border: 1px solid var(--status-bad);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    color: var(--text-primary);
    text-align: center;
  }

  .recovery-panel p {
    margin: 0;
  }
  .recovery-panel button {
    min-height: 3rem;
  }

  .loading-box {
    width: 20rem;
    height: 14rem;
  }

  .save-status {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    margin: 0;
  }
  .session-status {
    display: contents;
  }
  /* Reserve the translated saving line above the question through each autosave. */
  .session-status:has(~ :global(.phone-response)) {
    display: grid;
    width: 100%;
    margin-block-start: -1lh;
    font-size: var(--text-sm);
  }
  .session-status:has(~ :global(.phone-response))::before {
    content: attr(data-saving);
    visibility: hidden;
    grid-area: 1 / 1;
  }
  .session-status:has(~ :global(.phone-response)) > :global(*) {
    grid-area: 1 / 1;
  }
  .save-status :global(svg) {
    color: var(--status-good);
  }
  .paused-banner {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-6);
    width: 100%;
    max-width: 30rem;
    min-height: min(36rem, calc(100dvh - 8rem));
    padding-block: var(--space-8);
  }
  .paused-banner.check-paused {
    min-height: auto;
  }
  .paused-banner.check-paused button {
    margin-top: var(--space-4);
  }
  .paused-banner h1 {
    margin: 0;
    font-size: var(--text-2xl);
  }
  .paused-banner h1:focus {
    outline: none;
  }
  .paused-banner p {
    margin: 0;
    max-width: 24rem;
    color: var(--text-secondary);
  }
  .paused-banner button {
    margin-top: auto;
    min-height: 3.5rem;
    width: 100%;
  }
</style>
