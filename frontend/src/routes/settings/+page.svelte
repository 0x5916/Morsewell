<script lang="ts">
  import TemperatureSlider from '#lib/components/settings/TemperatureSlider.svelte';
  import {
    learningSyncState,
    syncLearningNow,
    subscribeLearningSync,
    getGuestEvidenceImportStatus,
    importGuestLearningEvidence
  } from '#lib/learning-sync.svelte.ts';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { PUBLIC_GOOGLE_CLIENT_ID } from '#lib/public-config.ts';
  import {
    assertAuthSessionCurrent,
    clearAuthSession,
    getAuthSession,
    isAuthResolved,
    isAuthSessionCurrent,
    user,
    type AuthSession
  } from '#lib/auth.ts';
  import { beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { createSessionScope } from '#lib/session-scope.ts';
  import {
    getTrainingOwner,
    trainingSyncState,
    subscribeTrainingSync,
    syncTrainingNow,
    importUnclaimedTraining,
    getUnclaimedTrainingCount
  } from '#lib/training-sync.svelte.ts';
  import { tryGetTrainingOwner } from '#lib/training-owner.ts';
  import {
    ApiError,
    deleteAccount,
    type AccountProof,
    saveCWSettings,
    getUserInfo,
    updateCallSign,
    updateEmail,
    requestEmailChallenge,
    sendVerificationEmail,
    verifyEmail,
    savePageSettings,
    type PageSettings
  } from '#lib/api.ts';
  import { langPreference, localizedHref, setLangPreference } from '#lib/i18n.svelte.ts';
  import { renderGoogleButton } from '#lib/google-sign-in.ts';
  import { locales, getLocale } from '#lib/paraglide/runtime.js';
  import { getLocaleLongLabel, type LocalePreference } from '#lib/locale.ts';
  import { LESSONS } from '#lib/training/sequence.ts';
  import { DEFAULT_LESSON_PLAN_CONFIG as guidedSound } from '#lib/training/v2/lesson-builder.ts';
  import {
    applyClientPageSettings,
    applyPageLanguagePreference,
    normalizeLesson,
    readClientCwSettings,
    readClientPageSettings,
    clearPracticeLesson,
    readDeviceVolume,
    saveDeviceVolume,
    readStoredLesson,
    restoreSettingsFromServer,
    saveClientCwSettings,
    savePageLanguagePreference
  } from '#lib/cwSync.ts';
  import { localizeApiError } from '#lib/errorLocalization.ts';
  import type { AudioEngine } from '#lib/audio/engine.ts';
  import { createEvidenceAudioEngine } from '#lib/audio/evidence-engine.ts';
  import { buildAudioPlan } from '#lib/training/timing.ts';
  import LoadingSpinner from '#lib/components/LoadingSpinner.svelte';
  import ErrorAlert from '#lib/components/ErrorAlert.svelte';
  import SaveButton from '#lib/components/SaveButton.svelte';
  import SegmentedControl from '#lib/components/SegmentedControl.svelte';
  import EmailPreferences from '#lib/components/settings/EmailPreferences.svelte';
  import SettingsPassword from '#lib/components/settings/SettingsPassword.svelte';
  import SettingsGoogleLink from '#lib/components/settings/SettingsGoogleLink.svelte';
  import SettingsLayout from '#lib/components/settings/SettingsLayout.svelte';
  import SettingsData from '#lib/components/settings/SettingsData.svelte';
  import SettingsAccountData from '#lib/components/settings/SettingsAccountData.svelte';
  import { clearDeletedAccountData, resetAccountProgress } from '#lib/account-data.ts';
  import { downloadAccountData } from '#lib/data/account-export.ts';
  import { themePreference, setTheme } from '#lib/theme.svelte.ts';
  import { Check, Volume2 } from '@lucide/svelte';
  import * as m from '#lib/paraglide/messages.js';

  // Account section
  let username = $state('');
  let callSign = $state('');
  let initialCallSign = $state('');
  let callSignSaving = $state(false);
  let callSignError = $state('');
  let callSignSaved = $state(false);
  let email = $state('');
  let initialEmail = $state('');
  let emailVerified = $state(false);
  let passwordEnabled = $state<boolean | null>(null);
  let googleLinked = $state<boolean | null>(null);
  let emailPassword = $state('');
  let emailChallenge = $state.raw<AbortController>();
  let emailProof = $state.raw<{ challenge: string; credential: string }>();
  let emailSaving = $state(false);
  let emailError = $state('');
  let emailSaved = $state(false);
  let verificationCode = $state('');
  let verificationSendLoading = $state(false);
  let verificationSendError = $state('');
  let verificationDeliveryFailed = $state(false);
  let retrySeconds = $state(0);
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  // Issuance consumes the account cooldown even if delivery fails or the address changes.
  function setVerificationCooldown(seconds: number) {
    clearTimeout(retryTimer);
    const deadline = Date.now() + seconds * 1000;
    function tick() {
      retrySeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (retrySeconds) retryTimer = setTimeout(tick, 1000);
    }
    tick();
  }

  onDestroy(() => clearTimeout(retryTimer));
  let verificationSent = $state(false);
  let verificationCheckLoading = $state(false);
  let verificationCheckError = $state('');
  let verificationSuccess = $state(false);

  // Page settings section
  let pageLesson = $state(1);
  let initialPageLesson = $state(1);
  let pageSaving = $state(false);
  let pageError = $state('');
  let pageSaved = $state(false);

  // CW Settings section
  let charWpm = $state(20);
  let initialCharWpm = $state(20);
  let effWpm = $state(12);
  let initialEffWpm = $state(12);
  let volume = $state(1);
  let freq = $state(600);
  let initialFreq = $state(600);
  let startDelay = $state(0);
  let initialStartDelay = $state(0);
  let cwSaving = $state(false);
  let cwError = $state('');
  let cwSaved = $state(false);

  let loading = $state(true);
  let loadError = $state('');
  let unclaimedCount = $state<number | null>(null);
  let unclaimedError = $state(false);
  let guestEvidence = $state({ count: 0, blocked: false });
  let guestImport = $state<'idle' | 'confirm' | 'busy' | 'done' | 'error'>('idle');
  const available = $derived((unclaimedCount ?? 0) + guestEvidence.count);
  const importing = $derived(guestImport === 'busy');
  let syncMounted = false;
  let countVersion = 0;
  let lastAuthLoaded: string | null = null;
  const accountIdentity = $derived(
    JSON.stringify([getAuthSession().generation, $user?.username ?? null])
  );
  const sessionScope = createSessionScope();
  onDestroy(sessionScope.dispose);

  async function loadUnclaimedCount() {
    const owner = getTrainingOwner();
    const sessionCurrent = sessionScope.capture();
    const version = ++countVersion;
    const current = () =>
      syncMounted && sessionCurrent() && owner === getTrainingOwner() && version === countVersion;
    try {
      const [history, evidence] = await Promise.allSettled([
        getUnclaimedTrainingCount(),
        getGuestEvidenceImportStatus()
      ]);
      if (!current()) return;
      unclaimedError = history.status === 'rejected' || evidence.status === 'rejected';
      if (history.status === 'fulfilled') unclaimedCount = history.value;
      if (evidence.status === 'fulfilled') guestEvidence = evidence.value;
    } catch {
      if (current()) unclaimedError = true;
    }
  }

  onMount(() => {
    syncMounted = true;
    let identity = '';
    let revision = '';
    let previousGeneration = -1;
    let previousOwner = '';
    const unsubscribe = subscribeTrainingSync((state) => {
      const { generation } = getAuthSession();
      const nextIdentity = `${state.owner}:${generation}`;
      if (identity !== nextIdentity) {
        if (
          generation === previousGeneration &&
          previousOwner.startsWith('account:') &&
          state.owner.split(':')[1] === previousOwner.split(':')[1]
        ) {
          pageLesson = initialPageLesson = 1;
        }
        previousOwner = state.owner;
        previousGeneration = generation;
        identity = nextIdentity;
        countVersion++;
        unclaimedCount = null;
        guestEvidence = { count: 0, blocked: false };
        guestImport = 'idle';
        unclaimedError = false;
      }
      const nextRevision = `${identity}:${state.version}`;
      if (revision === nextRevision) return;
      revision = nextRevision;
      void loadUnclaimedCount();
    });
    let evidenceRevision = '';
    const stopEvidence = subscribeLearningSync((state) => {
      const next = `${state.owner}:${state.version}:${getAuthSession().generation}`;
      if (next === evidenceRevision) return;
      evidenceRevision = next;
      void loadUnclaimedCount();
    });
    return () => {
      stopEvidence();
      syncMounted = false;
      countVersion++;
      unsubscribe();
    };
  });

  async function importHistory() {
    const owner = getTrainingOwner();
    if (
      guestImport !== 'confirm' ||
      !owner.startsWith('account:') ||
      owner !== trainingSyncState.owner ||
      owner !== learningSyncState.owner ||
      unclaimedError
    )
      return;
    const session = getAuthSession();
    const current = () => isAuthSessionCurrent(session) && owner === getTrainingOwner();
    guestImport = 'busy';
    try {
      // Re-read fresh status inside the action rather than trusting reactive
      // UI counts, and recheck the captured account/epoch before the second DB.
      const evidenceStatus = await getGuestEvidenceImportStatus();
      if (current() && !evidenceStatus.blocked && evidenceStatus.count > 0)
        await importGuestLearningEvidence();
      if (current()) await importUnclaimedTraining();
      if (current() && syncMounted) guestImport = 'done';
    } catch {
      if (current() && syncMounted) guestImport = 'error';
    } finally {
      if (current() && syncMounted) await loadUnclaimedCount();
    }
  }

  function syncHistory() {
    const options = { force: true, reason: 'manual' };
    void syncTrainingNow(options);
    void syncLearningNow(options);
    void loadUnclaimedCount();
  }

  let toneAudio: AudioEngine | null = null;
  const canTestTone = $derived(
    Number.isFinite(freq) &&
      freq >= 300 &&
      freq <= 2000 &&
      Number.isFinite(charWpm) &&
      charWpm >= 5 &&
      charWpm <= 50 &&
      Number.isFinite(effWpm) &&
      effWpm >= 5 &&
      effWpm <= 50
  );

  onMount(() => {
    volume = readDeviceVolume();
    toneAudio = createEvidenceAudioEngine({
      source: 'reference',
      onError: () => {
        cwError = m.lesson_feedback_audio_error();
      }
    });
    return () => {
      void toneAudio?.dispose();
      toneAudio = null;
    };
  });

  function playTestTone() {
    if (!toneAudio || !canTestTone) return;
    cwError = '';
    try {
      const plan = buildAudioPlan('AAA', {
        volume,
        frequency: freq,
        charWpm,
        effWpm: Math.min(effWpm, charWpm)
      });
      toneAudio.play(plan);
    } catch (err) {
      console.error('Failed to play test tone:', err);
      cwError = m.lesson_feedback_audio_error();
    }
  }

  const callSignDirty = $derived(callSign.trim().toUpperCase() !== initialCallSign);
  const emailDirty = $derived(email.trim() !== initialEmail.trim());
  const pageDirty = $derived(normalizeLesson(pageLesson, LESSONS.length) !== initialPageLesson);
  const cwDirty = $derived(
    charWpm !== initialCharWpm ||
      effWpm !== initialEffWpm ||
      freq !== initialFreq ||
      startDelay !== initialStartDelay
  );

  beforeNavigate((navigation) => {
    if (!cwDirty && !pageDirty && !emailDirty && !callSignDirty) return;
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return;
    if (navigation.type === 'leave' || !window.confirm(m.settings_discard_edits()))
      navigation.cancel();
  });

  $effect(() => {
    const identity = accountIdentity;
    if (lastAuthLoaded === identity) return;
    lastAuthLoaded = identity;
    untrack(() => void loadAll());
  });

  function applyCwState(cw: {
    char_wpm: number;
    eff_wpm: number;
    freq: number;
    start_delay: number;
  }) {
    charWpm = cw.char_wpm;
    initialCharWpm = cw.char_wpm;
    effWpm = cw.eff_wpm;
    initialEffWpm = cw.eff_wpm;
    freq = cw.freq;
    initialFreq = cw.freq;
    startDelay = cw.start_delay;
    initialStartDelay = cw.start_delay;
  }

  function applyPageState(page: PageSettings) {
    pageLesson = normalizeLesson(page.cur_lesson, LESSONS.length);
    initialPageLesson = pageLesson;
  }

  function resetEmailVerificationState() {
    verificationCode = '';
    verificationDeliveryFailed = false;
    verificationSent = false;
    verificationSuccess = false;
    verificationSendError = '';
    verificationCheckError = '';
  }

  function showSavedFlag(setter: (value: boolean) => void, durationMs: number = 3000) {
    setter(true);
    sessionScope.later(() => setter(false), durationMs);
  }

  async function resetProgress(signal: AbortSignal) {
    const current = sessionScope.capture();
    await resetAccountProgress(signal);
    if (current()) pageLesson = initialPageLesson = 1;
  }

  async function removeAccount(session: AuthSession, signal: AbortSignal, proof: AccountProof) {
    assertAuthSessionCurrent(session);
    const owner = getTrainingOwner();
    if (owner === 'unclaimed') throw new Error('INVALID_TOKEN');
    await deleteAccount(session, signal, proof);
    clearAuthSession(session);
    const signedOut = getAuthSession();
    let cleanupFailed = false;
    try {
      await clearDeletedAccountData(owner);
    } catch {
      cleanupFailed = true;
    }
    if (isAuthSessionCurrent(signedOut) && page.route.id === '/settings') {
      await goto(localizedHref('/'), {
        replace: true,
        state: { accountDeleted: cleanupFailed ? 'cleanup-failed' : 'done' }
      });
    }
  }

  let loadedOwner: string | null = null;
  let loadInFlightFor: string | null = null;
  let loadInFlightFence: (() => boolean) | null = null;

  function applyLocalSettings() {
    applyCwState(readClientCwSettings());
    applyPageState(
      readClientPageSettings(readStoredLesson(LESSONS.length), LESSONS.length, langPreference.value)
    );
  }

  async function loadAll() {
    const resolved = tryGetTrainingOwner();
    if (!resolved.ok) {
      sessionScope.begin();
      loading = false;
      loadError = m.settings_load_error();
      loadInFlightFor = null;
      return;
    }
    const requestedOwner = resolved.owner;
    // A stored session is still restoring; wait for the auth effect instead of
    // painting guest settings and then resetting the page. Do not register a
    // coalescing token here or the auth-driven retry would be swallowed.
    if (!$user && requestedOwner.startsWith('account:')) return;
    // Coalesce overlapping loads (mount, auth restore and sync publications)
    // BEFORE starting a new scope: a second load must not invalidate the first
    // one's request and leave the page stuck in its loading state. The fence
    // makes the coalescing token safe across auth-generation changes: when an
    // in-flight load has been fenced off (its requests aborted), a new load for
    // the same owner must still run instead of being swallowed by the stale
    // token.
    if (loadInFlightFor === requestedOwner && loadInFlightFence?.()) return;
    loadInFlightFor = requestedOwner;
    const current = sessionScope.begin();
    loadInFlightFence = current;
    sessionScope.clearTimers();
    const ownerChanged = requestedOwner !== loadedOwner;
    loadError = '';
    if (ownerChanged) {
      username = '';
      callSign = '';
      initialCallSign = '';
      clearEmailProof();
      email = '';
      initialEmail = '';
      emailVerified = false;
      passwordEnabled = null;
      googleLinked = null;
      callSignSaving = emailSaving = pageSaving = cwSaving = false;
      callSignSaved = emailSaved = pageSaved = cwSaved = false;
      callSignError = emailError = pageError = cwError = '';
      verificationSendLoading = verificationCheckLoading = false;
      setVerificationCooldown(0);
      resetEmailVerificationState();
      loading = true;
    }

    if (!$user) {
      // A stored session is still restoring; wait for the auth effect instead of
      // painting guest settings and then resetting the page. Once auth has
      // resolved (even to guest with a partial credential set), fall through to
      // local settings instead of waiting forever.
      if (requestedOwner.startsWith('account:') && !isAuthResolved()) return;
      applyLocalSettings();
      loading = false;
      loadedOwner = requestedOwner;
      loadInFlightFor = null;
      return;
    }

    try {
      const [info, settings] = await Promise.all([getUserInfo(), restoreSettingsFromServer()]);
      if (!current()) return;
      const { cw, page } = settings;
      username = info.username;
      callSign = (info.call_sign ?? '').trim().toUpperCase();
      initialCallSign = callSign;
      clearEmailProof();
      email = info.email;
      initialEmail = info.email;
      emailVerified = info.email_verified;
      passwordEnabled = info.password_enabled;
      googleLinked = info.google_linked ?? null;
      resetEmailVerificationState();
      if (ownerChanged || !cwDirty) applyCwState(cw);
      if (getTrainingOwner() !== requestedOwner) pageLesson = initialPageLesson = 1;
      else if (ownerChanged || !pageDirty) applyPageState(page);
    } catch (e) {
      if (!current()) return;
      // Keep local-only sections usable when the account API is unreachable.
      if (ownerChanged) applyLocalSettings();
      loadError = localizeApiError(e, () => m.settings_load_error());
    } finally {
      if (current()) {
        loading = false;
        loadedOwner = requestedOwner;
      }
      if (loadInFlightFence === current) {
        loadInFlightFor = null;
        loadInFlightFence = null;
      }
    }
  }

  async function saveCallSign(e: SubmitEvent) {
    const current = sessionScope.capture();
    e.preventDefault();
    if (!callSignDirty || callSignSaving) return;
    const submitted = callSign.trim().toUpperCase();
    callSignSaving = true;
    callSignError = '';
    callSignSaved = false;
    try {
      await updateCallSign(submitted);
      if (!current()) return;
      initialCallSign = submitted;
      if (callSign.trim().toUpperCase() !== submitted) return;
      callSign = submitted;
      showSavedFlag((value) => {
        callSignSaved = value;
      });
    } catch (err) {
      if (!current()) return;
      callSignError = localizeApiError(err, () => m.settings_save_error());
    } finally {
      if (current()) callSignSaving = false;
    }
  }

  // Language applies immediately and persists for the account so other
  // devices pick it up; saving advanced preferences still covers the lesson.
  function applyLanguageChange(next: LocalePreference) {
    applyPageLanguagePreference(next, setLangPreference);
    const current = sessionScope.capture();
    void savePageLanguagePreference(next, LESSONS.length).catch((err) => {
      if (current()) pageError = localizeApiError(err, () => m.settings_save_error());
    });
  }

  function clearEmailProof() {
    emailChallenge?.abort();
    emailChallenge = undefined;
    emailProof = undefined;
    emailPassword = '';
  }

  async function chooseEmailAccount(host: HTMLElement, request: AbortController) {
    const { signal } = request;
    const session = getAuthSession();
    const submitted = email.trim();
    try {
      if (!PUBLIC_GOOGLE_CLIENT_ID) throw new Error('GOOGLE_SIGN_IN_DISABLED');
      const { challenge, nonce } = await requestEmailChallenge(session, signal, submitted);
      if (signal.aborted || !isAuthSessionCurrent(session)) return;
      let clicked = false;
      await renderGoogleButton(host, {
        clientId: PUBLIC_GOOGLE_CLIENT_ID,
        nonce,
        locale: getLocale(),
        signal,
        fullWidth: true,
        begin: () => {
          clicked = true;
        },
        receive(credential) {
          if (
            !clicked ||
            !credential ||
            signal.aborted ||
            emailProof ||
            submitted !== email.trim() ||
            !isAuthSessionCurrent(session)
          )
            return;
          emailProof = { challenge, credential };
        }
      });
    } catch (err) {
      if (signal.aborted || !isAuthSessionCurrent(session)) return;
      clearEmailProof();
      emailError = localizeApiError(err, m.settings_account_data_google_unavailable);
    }
  }

  async function saveEmail(e: SubmitEvent) {
    const current = sessionScope.capture();
    e.preventDefault();
    if (!emailDirty || emailSaving || verificationSendLoading || verificationCheckLoading) return;
    if (passwordEnabled === null) return;
    const submitted = email.trim();
    if (!passwordEnabled && !emailProof) {
      emailError = '';
      emailChallenge ??= new AbortController();
      return;
    }
    const proof = passwordEnabled ? { current_password: emailPassword } : emailProof;
    if (!proof) return;
    clearEmailProof();
    emailSaving = true;
    emailError = '';
    emailSaved = false;
    try {
      await updateEmail(getAuthSession(), initialEmail, submitted, proof);
      if (!current()) return;
      initialEmail = submitted;
      emailVerified = false;
      resetEmailVerificationState();
      if (email.trim() !== submitted) return;
      email = submitted;
      showSavedFlag((value) => {
        emailSaved = value;
      });
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiError && err.code === 'MAIL_ADDRESS_CHANGED') {
        emailError = m.settings_email_reload();
      } else if (err instanceof ApiError && err.code === 'INVALID_CREDENTIALS') {
        emailError = m.settings_google_wrong_password();
      } else {
        emailError = localizeApiError(err, m.settings_save_error);
      }
    } finally {
      if (current()) emailSaving = false;
    }
  }

  async function requestEmailVerificationCode() {
    const current = sessionScope.capture();
    if (emailSaving || verificationSendLoading || verificationCheckLoading || retrySeconds) return;
    const submittedEmail = initialEmail;
    if (emailDirty) {
      verificationSendError = m.settings_email_verify_save_email_first();
      return;
    }
    if (emailVerified) {
      verificationSendError = '';
      return;
    }

    verificationSendLoading = true;
    verificationDeliveryFailed = false;
    verificationCheckError = '';
    verificationSendError = '';
    verificationSent = false;
    verificationSuccess = false;

    try {
      await sendVerificationEmail();
      if (!current()) return;
      setVerificationCooldown(60);
      if (emailDirty || initialEmail !== submittedEmail) return;
      verificationCode = '';
      verificationSent = true;
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiError && err.code === 'VERIFICATION_RATE_LIMITED') {
        setVerificationCooldown(err.retryAfterSeconds ?? 60);
        return;
      }
      verificationDeliveryFailed =
        !(err instanceof ApiError) || err.code === 'VERIFICATION_SEND_FAILED';
      if (verificationDeliveryFailed && err instanceof ApiError) setVerificationCooldown(60);
      verificationSendError = localizeApiError(err, () => m.api_error_verification_send_failed());
    } finally {
      if (current()) verificationSendLoading = false;
    }
  }

  async function submitEmailVerification(e: SubmitEvent) {
    e.preventDefault();
    const current = sessionScope.capture();
    if (emailSaving || verificationSendLoading || verificationCheckLoading) return;
    const submittedEmail = initialEmail;

    if (emailDirty) {
      verificationCheckError = m.settings_email_verify_save_email_first();
      return;
    }

    const code = verificationCode.trim();
    if (code === '') {
      verificationCheckError = m.settings_email_verify_code_required();
      return;
    }

    verificationCheckLoading = true;
    verificationCheckError = '';
    verificationSuccess = false;

    try {
      await verifyEmail(code);
      if (!current() || emailDirty || initialEmail !== submittedEmail) return;
      emailVerified = true;
      resetEmailVerificationState();
      verificationSuccess = true;
      sessionScope.later(() => (verificationSuccess = false), 5000);
    } catch (err) {
      if (!current()) return;
      verificationCheckError = localizeApiError(err, () => m.settings_save_error());
    } finally {
      if (current()) verificationCheckLoading = false;
    }
  }

  async function saveCW(e: SubmitEvent) {
    const current = sessionScope.capture();
    e.preventDefault();
    if (!cwDirty || cwSaving) return;
    cwSaving = true;
    cwError = '';
    cwSaved = false;
    try {
      const normalized = saveClientCwSettings({
        char_wpm: charWpm,
        eff_wpm: effWpm,
        freq,
        start_delay: startDelay
      });

      charWpm = normalized.char_wpm;
      effWpm = normalized.eff_wpm;
      freq = normalized.freq;
      startDelay = normalized.start_delay;

      if ($user) {
        await saveCWSettings(normalized);
        if (!current()) return;
      }

      initialCharWpm = normalized.char_wpm;
      initialEffWpm = normalized.eff_wpm;
      initialFreq = normalized.freq;
      initialStartDelay = normalized.start_delay;
      if (
        charWpm !== normalized.char_wpm ||
        effWpm !== normalized.eff_wpm ||
        freq !== normalized.freq ||
        startDelay !== normalized.start_delay
      )
        return;
      showSavedFlag((value) => {
        cwSaved = value;
      });
    } catch (err) {
      if (!current()) return;
      cwError = localizeApiError(err, () => m.settings_save_error());
    } finally {
      if (current()) cwSaving = false;
    }
  }

  async function savePage(e: SubmitEvent) {
    const current = sessionScope.capture();
    const owner = getTrainingOwner();
    e.preventDefault();
    if (!pageDirty || pageSaving) return;
    pageSaving = true;
    pageError = '';
    pageSaved = false;
    pageLesson = normalizeLesson(pageLesson, LESSONS.length);

    try {
      const pagePayload: PageSettings = {
        language: langPreference.value,
        cur_lesson: pageLesson
      };

      if ($user) {
        await savePageSettings(pagePayload);
        if (!current() || owner !== getTrainingOwner()) return;
      }

      applyClientPageSettings(pagePayload, LESSONS.length, setLangPreference, {
        applyLanguage: false
      });
      clearPracticeLesson();
      initialPageLesson = pagePayload.cur_lesson;
      if (pageLesson !== pagePayload.cur_lesson) return;
      showSavedFlag((value) => {
        pageSaved = value;
      });
    } catch (err) {
      if (!current()) return;
      pageError = localizeApiError(err, () => m.settings_save_error());
    } finally {
      if (current()) pageSaving = false;
    }
  }
</script>

<svelte:window
  ononline={() => {
    if (loadError) void loadAll();
  }}
/>

{#snippet sectionHeading(detail: boolean, label: string, id?: string)}
  <svelte:element this={detail ? 'h1' : 'h2'} {id} class={detail ? 'page-title' : 'card-title'}
    >{label}</svelte:element
  >
{/snippet}

{#snippet preferences(detail: boolean)}
  <section class="panel panel--ledger" id="preferences" aria-labelledby="preferences-title">
    {@render sectionHeading(detail, m.settings_appearance_title(), 'preferences-title')}
    <div class="settings-form">
      <TemperatureSlider />
      <SegmentedControl
        name="theme"
        label={m.settings_theme_label()}
        options={[
          { value: 'auto', label: m.theme_system() },
          { value: 'light', label: m.theme_light() },
          { value: 'dark', label: m.theme_dark() }
        ]}
        value={themePreference.value}
        onchange={setTheme}
      />
      <label class="field">
        <span class="label-text">{m.settings_language_label()}</span>
        <select
          class="select"
          value={langPreference.value}
          onchange={(e) => applyLanguageChange(e.currentTarget.value as LocalePreference)}
        >
          <option value="auto">{m.theme_auto()}</option>
          {#each locales as locale (locale)}
            <option value={locale}>{getLocaleLongLabel(locale)}</option>
          {/each}
        </select>
      </label>
    </div>
  </section>
{/snippet}

{#snippet sound(detail: boolean)}
  <section class="panel panel--ledger" id="sound-defaults">
    {@render sectionHeading(detail, m.settings_sound_defaults())}
    <p class="body-text">
      {m.settings_sound_scope({
        speed: guidedSound.charWpm,
        spacing: guidedSound.effWpm,
        tone: guidedSound.freqHz
      })}
    </p>
    <form
      onsubmit={saveCW}
      class="settings-form"
      onwheelcapture={(event) => {
        if (event.target instanceof HTMLInputElement) event.target.blur();
      }}
    >
      <label class="field">
        <span class="label-text">{m.trainer_label_char_wpm()}</span>
        <input type="number" bind:value={charWpm} min="5" max="50" class="input" />
      </label>
      <label class="field">
        <span class="label-text">{m.trainer_label_eff_wpm()}</span>
        <input
          type="number"
          bind:value={effWpm}
          min="5"
          max={Number.isFinite(charWpm) ? Math.min(50, Math.max(5, charWpm)) : 50}
          class="input"
        />
      </label>
      <div class="field">
        <label class="label-text" for="settings-frequency">{m.trainer_label_freq()}</label>
        <div class="settings-tone-action grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-stretch">
          <input
            id="settings-frequency"
            type="number"
            bind:value={freq}
            min="300"
            max="2000"
            class="input"
          />
          <button
            type="button"
            class="btn-ghost"
            onclick={playTestTone}
            disabled={!canTestTone}
            title={m.settings_test_tone_label()}
            aria-label={m.settings_test_tone_label()}
          >
            <Volume2 size={16} aria-hidden="true" />
            <span>{m.settings_test_tone()}</span>
          </button>
        </div>
      </div>
      <label class="field">
        <span class="label-text">{m.trainer_label_start_delay()}</span>
        <input type="number" bind:value={startDelay} min="0" max="10" step="0.5" class="input" />
      </label>
      <label class="field">
        <span class="label-text"
          >{m.settings_device_volume({ percent: Math.round(volume * 100) })}</span
        >
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={volume}
          style:--range-fill={`${Math.round(volume * 100)}%`}
          oninput={(event) => {
            volume = event.currentTarget.valueAsNumber;
            saveDeviceVolume(volume);
            toneAudio?.setVolume?.(volume);
          }}
        />
      </label>
      {#if cwError}
        <ErrorAlert message={cwError} />
      {/if}
      {#if cwDirty || cwSaving || cwSaved}
        <div class="settings-action-row flex items-center justify-end gap-3">
          {#if cwDirty && !cwSaving}<span class="type-sm bg-surface" role="status"
              >{m.settings_unsaved()}</span
            >{/if}
          <SaveButton saving={cwSaving} saved={cwSaved && !cwDirty} />
        </div>
      {/if}
    </form>
  </section>
{/snippet}

{#snippet sync(detail: boolean)}
  {#key trainingSyncState.owner}
    <SettingsData
      {detail}
      {...trainingSyncState}
      learning={learningSyncState}
      synced={unclaimedCount !== null &&
        trainingSyncState.synced &&
        !available &&
        !importing &&
        !unclaimedError &&
        guestImport !== 'error'}
      onSync={syncHistory}
    >
      {#if $user && trainingSyncState.owner.startsWith('account:') && trainingSyncState.owner === learningSyncState.owner}
        {#if guestEvidence.blocked}<p class="field-hint">{m.learning_import_other()}</p>{/if}
        {#if unclaimedError || guestImport === 'error'}
          <ErrorAlert message={m.learning_import_error()} />
        {:else if guestImport === 'done' && !available}
          <p class="body-text mt-2" role="status">{m.learning_import_done()}</p>
        {/if}
        {#if importing}
          <p role="status">{m.history_importing()}</p>
        {:else if available && !unclaimedError}
          <div class="grid gap-2 justify-items-start mt-4">
            <h3 class="card-title">{m.guest_progress()}</h3>
            <p class="body-text">{m.history_import_hint({ count: available })}</p>
            {#if guestImport === 'confirm'}
              <p class="body-text">{m.learning_import_confirm({ username: $user.username })}</p>
              {#if guestEvidence.count}<p class="field-hint">{m.learning_guest_boundary()}</p>{/if}
              <div class="evidence-import-actions flex flex-wrap gap-2">
                <button type="button" class="btn-primary" onclick={importHistory}
                  >{m.learning_import_action()}</button
                >
                <button type="button" class="btn-ghost" onclick={() => (guestImport = 'idle')}
                  >{m.learning_import_cancel()}</button
                >
              </div>
            {:else}
              <button type="button" class="btn-primary" onclick={() => (guestImport = 'confirm')}
                >{m.history_import()}</button
              >
            {/if}
          </div>
        {/if}
      {/if}
    </SettingsData>
  {/key}
{/snippet}

{#snippet status()}
  {#if loading}
    <LoadingSpinner />
  {:else if loadError}
    <ErrorAlert message={loadError}>
      {#snippet action()}
        <button type="button" class="btn-ghost" onclick={() => void loadAll()}
          >{m.common_retry()}</button
        >
      {/snippet}
    </ErrorAlert>
  {/if}
{/snippet}

{#snippet account(detail: boolean)}
  <section class="panel panel--ledger" id="account">
    {@render sectionHeading(detail, m.settings_account_section())}
    {#if $user && passwordEnabled === null}
      {#if loadError}{@render status()}{:else}<LoadingSpinner />{/if}
    {:else if $user}
      <form onsubmit={saveCallSign} class="settings-form">
        <label class="field">
          <span class="label-text">{m.settings_username_label()}</span>
          <input type="text" value={username} class="input" disabled />
          <span class="field-hint">{m.settings_username_locked_hint()}</span>
        </label>
        <div class="field">
          <label for="settings-call-sign" class="label-text">{m.settings_call_sign_label()}</label>
          <div class="settings-input-action">
            <input
              id="settings-call-sign"
              type="text"
              bind:value={callSign}
              class="input"
              placeholder={m.settings_call_sign_placeholder()}
              maxlength="32"
            />
            {#if callSignDirty || callSignSaving || callSignSaved}
              <SaveButton saving={callSignSaving} saved={callSignSaved} />
            {/if}
          </div>
        </div>
        {#if callSignError}
          <ErrorAlert message={callSignError} />
        {/if}
      </form>

      <form onsubmit={saveEmail} class="settings-form" {@attach () => clearEmailProof}>
        <div class="field">
          <label for="settings-email" class="label-text">{m.settings_email_label()}</label>
          <div class="settings-input-action">
            <input
              id="settings-email"
              type="email"
              bind:value={email}
              class="input"
              required
              disabled={emailSaving}
              oninput={() => {
                clearEmailProof();
                emailSaved = false;
                emailError = '';
              }}
            />
            {#if (emailDirty && (!emailChallenge || emailProof)) || emailSaving || emailSaved}
              <SaveButton saving={emailSaving} saved={emailSaved} />
            {/if}
          </div>
        </div>
        {#if emailDirty && passwordEnabled}
          <label class="field">
            <span class="label-text">{m.settings_current_password_label()}</span>
            <input
              type="password"
              class="input"
              bind:value={emailPassword}
              autocomplete="current-password"
              required
              disabled={emailSaving}
            />
          </label>
        {:else if emailChallenge}
          {@const request = emailChallenge}
          {#if emailProof}
            <p role="status">{m.settings_account_data_google_selected()}</p>
          {:else}
            <p>{m.settings_account_data_google_instruction()}</p>
            <div
              {@attach (host) => {
                void chooseEmailAccount(host, request);
                return () => request.abort();
              }}
            ></div>
          {/if}
        {/if}
        {#if emailDirty && !emailSaving}
          <button
            type="button"
            class="btn-ghost"
            onclick={() => {
              clearEmailProof();
              email = initialEmail;
              emailError = '';
            }}>{m.common_cancel()}</button
          >
        {/if}
        {#if emailError}
          <ErrorAlert message={emailError} />
        {/if}
      </form>

      <div class="settings-email-verification">
        <p class={`settings-email-status ${emailVerified ? 'is-verified' : 'is-unverified'}`}>
          {#if emailVerified}
            <Check
              size={14}
              class="shrink-0"
              aria-hidden="true"
            />{m.settings_email_verify_status_verified()}
          {:else}
            {m.settings_email_verify_status_unverified()}
          {/if}
        </p>

        {#if !emailVerified}
          <div class="settings-input-action">
            <button
              type="button"
              class="btn-primary settings-btn-compact"
              onclick={requestEmailVerificationCode}
              disabled={verificationSendLoading ||
                verificationCheckLoading ||
                emailSaving ||
                emailDirty ||
                retrySeconds > 0}
            >
              {verificationSendLoading
                ? m.settings_saving()
                : retrySeconds > 0
                  ? m.settings_email_verify_retry({ seconds: retrySeconds })
                  : m.settings_email_verify_send_code()}
            </button>
          </div>

          {#if verificationSent}
            <p role="status">{m.settings_email_verify_code_sent()}</p>
          {/if}

          <form onsubmit={submitEmailVerification} class="settings-form settings-verification-form">
            <div class="field">
              <label for="settings-verification-code" class="label-text"
                >{m.settings_email_verify_code_label()}</label
              >
              <div class="settings-input-action">
                <input
                  id="settings-verification-code"
                  type="text"
                  bind:value={verificationCode}
                  class="input"
                  placeholder={m.settings_email_verify_code_placeholder()}
                  inputmode="numeric"
                  autocomplete="one-time-code"
                />
                <button
                  type="submit"
                  class="btn-primary settings-btn-compact"
                  disabled={verificationCheckLoading ||
                    verificationSendLoading ||
                    emailSaving ||
                    emailDirty}
                >
                  {verificationCheckLoading
                    ? m.settings_saving()
                    : verificationSuccess
                      ? m.settings_email_verify_verified()
                      : m.settings_email_verify_confirm()}
                </button>
              </div>
            </div>
          </form>
        {/if}

        {#if verificationSendError}
          <ErrorAlert message={verificationSendError} />
          {#if verificationDeliveryFailed}
            <a class="link" href="mailto:contact@morsewell.com">contact@morsewell.com</a>
          {/if}
        {/if}
        {#if verificationCheckError}
          <ErrorAlert message={verificationCheckError} />
        {/if}
      </div>
    {:else}
      <p class="field-hint">{m.trainer_guest_notice()}</p>
      <div class="flex flex-wrap gap-2 mt-2">
        <a href={localizedHref('/login')} class="btn-primary">{m.nav_login()}</a>
        <a href={localizedHref('/register')} class="btn-ghost">{m.nav_register()}</a>
      </div>
    {/if}
  </section>

  {#if $user && passwordEnabled !== null}
    {#key [username, initialEmail, emailVerified].join('|')}<EmailPreferences />{/key}
    {#if passwordEnabled === true}
      {#if PUBLIC_GOOGLE_CLIENT_ID && googleLinked !== null}
        <SettingsGoogleLink
          {username}
          linked={googleLinked}
          onlinked={() => (googleLinked = true)}
        />
      {/if}
      <SettingsPassword />
    {:else if passwordEnabled === false}
      <section class="panel panel--ledger">
        <h2 class="card-title">{m.settings_password_section()}</h2>
        <p class="body-text">{m.google_password_notice()}</p>
      </section>
    {/if}
  {/if}
{/snippet}

{#snippet data(detail: boolean)}
  {#if $user && passwordEnabled !== null}
    {#key accountIdentity}
      <SettingsAccountData
        {detail}
        {passwordEnabled}
        onexport={downloadAccountData}
        onreset={resetProgress}
        ondelete={removeAccount}
      />
    {/key}
  {/if}
{/snippet}

{#snippet lessonPreferenceForm()}
  <form onsubmit={savePage} class="settings-form">
    <p class="body-text">{m.settings_lesson_preference_hint()}</p>
    <label class="field">
      <span class="label-text">{m.settings_current_lesson_label()}</span>
      <input type="number" bind:value={pageLesson} min="1" max={LESSONS.length} class="input" />
    </label>
    {#if pageError}
      <ErrorAlert message={pageError} />
    {/if}
    {#if pageDirty || pageSaving || pageSaved}
      <div class="settings-action-row flex justify-end">
        <SaveButton saving={pageSaving} saved={pageSaved} />
      </div>
    {/if}
  </form>
{/snippet}

{#snippet advanced(detail: boolean)}
  {#if detail}
    <section id="advanced-preferences" class="panel panel--ledger">
      <h1 class="page-title">{m.settings_advanced()}</h1>
      {@render lessonPreferenceForm()}
    </section>
  {:else}
    <details class="settings-advanced ui-disclosure" id="advanced-preferences">
      <summary>{m.settings_advanced()}</summary>
      {@render lessonPreferenceForm()}
    </details>
  {/if}
{/snippet}

<SettingsLayout
  loaded={!loading}
  accountData={!loading && !loadError && !!$user && passwordEnabled !== null}
  {preferences}
  {sound}
  {sync}
  {account}
  {data}
  {advanced}
  {status}
/>

<style>
  .evidence-import-actions button {
    min-height: var(--answer-target-min);
    max-width: 100%;
    padding-block: var(--space-2);
  }

  .settings-advanced summary {
    cursor: pointer;
    min-height: var(--answer-target-min);
    padding-block: var(--space-3);
  }
  .settings-form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-top: var(--space-2);
  }

  #sound-defaults input[type='range'] {
    --thumb-size: 18px;
    appearance: none;
    width: 100%;
    height: var(--answer-target-min);
    margin: 0;
    background: transparent;
    cursor: pointer;
  }

  #sound-defaults input[type='range']::-webkit-slider-runnable-track {
    height: 6px;
    border-radius: var(--radius-sm);
    background: linear-gradient(
      to right,
      var(--accent) 0%,
      var(--accent) var(--range-fill, 100%),
      var(--border) var(--range-fill, 100%),
      var(--border) 100%
    );
  }

  #sound-defaults input[type='range']::-moz-range-track {
    height: 6px;
    border-radius: var(--radius-sm);
    background: var(--border);
  }

  #sound-defaults input[type='range']::-moz-range-progress {
    height: 6px;
    border-radius: var(--radius-sm);
    background: var(--accent);
  }

  #sound-defaults input[type='range']::-webkit-slider-thumb {
    appearance: none;
    box-sizing: border-box;
    width: var(--thumb-size);
    height: var(--thumb-size);
    margin-top: -6px;
    border-radius: 50%;
    background-color: var(--thumb-fill, var(--temperature-thumb));
    border: 1px solid var(--thumb-border, var(--temperature-thumb-border));
    box-shadow: 0 0 0 1px var(--bg-base);
    transition:
      background-color 120ms,
      border-color 120ms;
  }

  #sound-defaults input[type='range']::-moz-range-thumb {
    box-sizing: border-box;
    width: var(--thumb-size);
    height: var(--thumb-size);
    border-radius: 50%;
    background-color: var(--thumb-fill, var(--temperature-thumb));
    border: 1px solid var(--thumb-border, var(--temperature-thumb-border));
    box-shadow: 0 0 0 1px var(--bg-base);
    transition:
      background-color 120ms,
      border-color 120ms;
  }

  @media (hover: hover) {
    #sound-defaults input[type='range']:hover {
      --thumb-border: var(--accent);
    }
  }

  #sound-defaults input[type='range']:is(:focus-visible, :active) {
    --thumb-fill: var(--accent);
    --thumb-border: var(--accent);
  }

  #sound-defaults input[type='range']:focus-visible {
    outline: 2px solid var(--focus-color);
    border-radius: var(--radius-sm);
  }

  @media (forced-colors: active) {
    #sound-defaults input[type='range'] {
      appearance: auto;
    }
  }

  #sound-defaults .settings-action-row {
    position: sticky;
    bottom: calc(var(--bottom-nav-height, 0px) + var(--space-2));
    pointer-events: none;
  }
  #sound-defaults .settings-action-row :global(button) {
    pointer-events: auto;
  }

  .settings-form + .settings-form {
    margin-top: var(--block-gap);
  }
  .settings-email-verification {
    margin-top: 0.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .settings-email-status {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    margin: 0;
    font-size: var(--text-sm);
    font-weight: 600;
  }
  .settings-email-status.is-verified {
    color: var(--status-good);
  }
  .settings-email-status.is-unverified {
    color: var(--status-ok);
  }
  .settings-verification-form {
    margin-top: 0;
  }
  .settings-input-action {
    display: flex;
    gap: 0.6rem;
    align-items: stretch;
  }
  .settings-input-action .input {
    flex: 1;
    min-width: 0;
  }
  .settings-tone-action .input {
    min-width: 0;
  }
  .settings-tone-action .btn-ghost {
    min-height: var(--answer-target-min);
    white-space: nowrap;
  }

  @media (max-width: 720px) {
    .settings-input-action {
      flex-direction: column;
      align-items: stretch;
    }
  }
</style>
