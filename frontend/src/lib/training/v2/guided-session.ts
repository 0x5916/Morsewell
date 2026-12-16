/**
 * Guided Session State Machine for Morsewell V2.
 *
 * Models discrete prompt-by-prompt training according to the Koch method:
 * - Phases: idle -> introducing -> ready -> playing -> answering -> feedback -> complete / abandoned
 * - Reversible transitions: invalid transitions return an error verdict without mutating state.
 * - Idempotency: each prompt can produce at most one scored attempt event.
 * - Double-submit guard: submissions are rejected unless in 'answering' phase.
 * - Audio errors do not score prompts and return to a recoverable ready state.
 * - Single completion effect containing the full SessionSummary.
 */

import { evaluateProgression, sessionProgressionFields } from './progression';
import { calculateMedian } from './statistics';
import type { AttemptEvent, Prompt, SessionSummary } from './types';

export type GuidedSessionPhase =
  | 'idle'
  | 'introducing'
  | 'ready'
  | 'playing'
  | 'answering'
  | 'feedback'
  | 'paused'
  | 'complete'
  | 'abandoned';

export interface GuidedSessionState {
  phase: GuidedSessionPhase;
  sessionId: string;
  step: number;
  prompts: Prompt[];
  currentPromptIndex: number; // 0-based
  currentPrompt: Prompt | null;
  replayCount: number;
  /** Older checkpoints may omit whether playback has been requested. */
  promptStarted?: boolean;
  /** Epoch milliseconds when prompt audio ended and input became active. */
  answerReadyAtMs: number | null;
  /** Attempts successfully scored in this session. */
  attempts: AttemptEvent[];
  /** Most recent attempt recorded during the session. */
  lastAttempt: AttemptEvent | null;
  /** Phase prior to pause for safe resumption. */
  pausedFromPhase: 'introducing' | 'ready' | 'playing' | 'answering' | null;
  summary: SessionSummary | null;
  audioError: string | null;
}

export type GuidedSessionEvent =
  | { type: 'start' }
  | { type: 'play' }
  | { type: 'play-end'; endedAtMs: number }
  | { type: 'audio-error'; error: string }
  | { type: 'replay' }
  | { type: 'submit-answer'; attempt: AttemptEvent }
  | { type: 'continue' }
  | { type: 'pause' }
  | { type: 'resume'; pausedForMs?: number }
  | { type: 'abandon' };

export type GuidedSessionEffect =
  | { kind: 'play-audio'; prompt: Prompt }
  | { kind: 'record-attempt'; attempt: AttemptEvent }
  | { kind: 'session-complete'; summary: SessionSummary }
  | { kind: 'session-abandoned'; sessionId: string };

export type GuidedSessionTransition =
  | { ok: true; state: GuidedSessionState; effects: GuidedSessionEffect[] }
  | { ok: false; reason: string; state: GuidedSessionState };

export interface CreateGuidedSessionOptions {
  sessionId: string;
  step: number;
  prompts: Prompt[];
  initialAttempts?: AttemptEvent[];
  initialPromptIndex?: number;
}

/**
 * Initializes a new guided session.
 */
export function createGuidedSession(options: CreateGuidedSessionOptions): GuidedSessionState {
  if (options.prompts.length === 0) {
    throw new Error('Cannot create guided session with empty prompts array');
  }

  const initialIndex = options.initialPromptIndex ?? 0;
  const currentPrompt = options.prompts[initialIndex] ?? null;

  return {
    phase: 'idle',
    sessionId: options.sessionId,
    step: options.step,
    prompts: options.prompts,
    currentPromptIndex: initialIndex,
    currentPrompt,
    replayCount: 0,
    promptStarted: false,
    answerReadyAtMs: null,
    attempts: options.initialAttempts ?? [],
    lastAttempt: null,
    pausedFromPhase: null,
    summary: null,
    audioError: null
  };
}

/**
 * Pure transition reducer for the guided session state machine.
 */
export function guidedSessionTransition(
  state: GuidedSessionState,
  event: GuidedSessionEvent,
  allHistoricalAttempts: AttemptEvent[] = [],
  nowIso = new Date().toISOString(),
  allowProgression = true
): GuidedSessionTransition {
  const { phase, currentPrompt, answerReadyAtMs, attempts } = state;
  const reject = (reason: string): GuidedSessionTransition => ({ ok: false, reason, state });
  const advance = (
    phase: GuidedSessionPhase,
    changes: Partial<GuidedSessionState>,
    effects: GuidedSessionEffect[] = []
  ): GuidedSessionTransition => ({
    ok: true,
    state: { ...state, ...changes, phase },
    effects
  });

  switch (event.type) {
    case 'start': {
      if (phase !== 'idle') return reject(`Cannot start session from phase '${phase}'`);
      if (!currentPrompt) return reject('No prompt available to start');
      return advance(currentPrompt.spec.kind === 'introduction' ? 'introducing' : 'ready', {
        replayCount: 0,
        audioError: null
      });
    }

    case 'play':
    case 'replay': {
      const replay = event.type === 'replay';
      const playable =
        phase === 'answering' || (!replay && (phase === 'ready' || phase === 'introducing'));
      if (!playable) {
        return reject(`Cannot ${event.type} audio from phase '${phase}'`);
      }
      if (!currentPrompt) return reject(`No active prompt to ${event.type}`);
      return advance(
        'playing',
        {
          promptStarted: true,
          replayCount: replay ? state.replayCount + 1 : state.replayCount,
          audioError: null
        },
        [{ kind: 'play-audio', prompt: currentPrompt }]
      );
    }

    case 'play-end': {
      if (phase !== 'playing') return reject(`Unexpected play-end in phase '${phase}'`);
      return advance(currentPrompt?.spec.kind === 'introduction' ? 'introducing' : 'answering', {
        answerReadyAtMs: event.endedAtMs
      });
    }

    case 'audio-error': {
      if (phase !== 'playing' && phase !== 'ready') {
        return reject(`Cannot report audio error in phase '${phase}'`);
      }
      return advance('ready', { audioError: event.error });
    }

    case 'submit-answer': {
      if (phase !== 'answering') {
        return reject(
          `Cannot submit answer in phase '${phase}' (already submitted or not answerable)`
        );
      }
      const { attempt } = event;
      if (attempts.some((a) => a.promptId === attempt.promptId)) {
        return reject(`Prompt '${attempt.promptId}' has already been scored`);
      }
      return advance('feedback', { attempts: [...attempts, attempt], lastAttempt: attempt }, [
        { kind: 'record-attempt', attempt }
      ]);
    }

    case 'continue': {
      if (phase === 'introducing' && answerReadyAtMs === null) {
        return reject('Listen to the introduction before continuing');
      }
      if (phase !== 'feedback' && phase !== 'introducing') {
        return reject(`Cannot continue from phase '${phase}'`);
      }
      const currentPromptIndex = state.currentPromptIndex + 1;
      if (currentPromptIndex < state.prompts.length) {
        const next = state.prompts[currentPromptIndex];
        return advance(next.spec.kind === 'introduction' ? 'introducing' : 'ready', {
          currentPromptIndex,
          currentPrompt: next,
          replayCount: 0,
          promptStarted: false,
          answerReadyAtMs: null,
          lastAttempt: null,
          audioError: null
        });
      }

      const progression = evaluateProgression(state.step, attempts, allHistoricalAttempts, {
        nowIso,
        isFreePractice: !allowProgression
      });
      const scored = attempts.filter((a) => a.classification !== 'unmeasured');
      const correct = scored.filter((a) => a.isCorrect);
      const summary: SessionSummary = {
        sessionId: state.sessionId,
        step: state.step,
        totalAttempts: attempts.length,
        scoredAttempts: scored.length,
        correctAttempts: correct.length,
        accuracy: progression.sessionAccuracy,
        medianLatencyMs: calculateMedian(correct.map((a) => a.latencyMs)),
        totalReplays: attempts.reduce((sum, a) => sum + a.replayCount, 0),
        strongCharacters: [],
        ...sessionProgressionFields(progression),
        completedAt: nowIso
      };
      return advance('complete', { currentPromptIndex, currentPrompt: null, summary }, [
        { kind: 'session-complete', summary }
      ]);
    }

    case 'pause': {
      if (
        phase !== 'introducing' &&
        phase !== 'ready' &&
        phase !== 'playing' &&
        phase !== 'answering'
      ) {
        return reject(`Cannot pause from phase '${phase}'`);
      }
      return advance('paused', { pausedFromPhase: phase });
    }

    case 'resume': {
      if (phase !== 'paused') return reject(`Cannot resume from phase '${phase}'`);
      // Interrupted audio needs a fresh play. Exclude pauses from answer latency.
      const previous = state.pausedFromPhase;
      const resumePhase = previous === 'playing' ? 'ready' : (previous ?? 'ready');
      return advance(resumePhase, {
        answerReadyAtMs:
          resumePhase === 'answering' && answerReadyAtMs !== null
            ? answerReadyAtMs + (event.pausedForMs ?? 0)
            : answerReadyAtMs,
        pausedFromPhase: null
      });
    }

    case 'abandon': {
      if (phase === 'complete' || phase === 'abandoned') {
        return reject(`Cannot abandon finished session in '${phase}'`);
      }
      return advance('abandoned', {}, [{ kind: 'session-abandoned', sessionId: state.sessionId }]);
    }
  }
}
