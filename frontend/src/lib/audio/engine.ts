/**
 * Browser audio engine for Morse playback.
 *
 * The engine owns the AudioContext lifecycle and schedules the tone events of
 * an `AudioPlan` on the Web Audio timeline (never setTimeout/setInterval).
 * Browser resources are created lazily on the first `play()` — i.e. after a
 * user gesture — and torn down by `stop()`/`dispose()`, both of which are safe
 * to call repeatedly and while idle.
 *
 * A playback generation counter invalidates callbacks from an older playback,
 * so a stale oscillator ending can never stop or update a newer one.
 */

import type { AudioPlan } from '../training/timing';

export type AudioEngineEvent = 'ended' | 'error';

export interface AudioEngine {
  /** Unlock audio on the user gesture before an asynchronous evidence transaction. */
  prepare?(): Promise<void>;
  /** Schedule a plan on the audio timeline, replacing any current playback. */
  play(plan: AudioPlan): void;
  /** Change output level without disturbing the scheduled tones or playback clock. */
  setVolume?(volume: number): void;
  /** Suspend the timeline; safe while idle. */
  pause(): Promise<void>;
  /** Resume a suspended timeline; safe while idle. */
  resume(): Promise<void>;
  /** Stop and release playback. `notify: false` suppresses the ended event. */
  stop(options?: { notify?: boolean }): Promise<void>;
  /** Stop silently and release every resource; safe to call repeatedly. */
  dispose(): Promise<void>;
  /** Listen for playback end; returns an unsubscribe function. */
  subscribe(listener: (event: AudioEngineEvent) => void): () => void;
  /** True while a playback exists (playing or paused). */
  isActive(): boolean;
  isPaused(): boolean;
  /** Seconds since the plan's clock started (after the lead-in), including its start delay. */
  elapsed(): number;
}

export type AudioContextFactory = () => AudioContext;

/**
 * Silent time kept on the timeline after the last tone. The oscillator's
 * `ended` event fires when it is rendered, but the sound reaches the speaker
 * one output latency later. Without this tail the end of the final tone can be
 * clipped on a short last dot such as the end of R or S.
 */
export const MIN_OUTPUT_TAIL = 0.15;

/**
 * Minimum silence before the first tone on a cold AudioContext. A new context
 * needs a moment before its first samples reach the speaker, so a tone right at
 * the start loses its beginning. Warm reused contexts use a shorter lead-in.
 * `elapsed()` starts counting after this lead-in, so the clock is unchanged.
 */
export const START_LEAD_IN = 0.2;

const WARM_LEAD_IN = 0.025;
const STOP_FADE = 0.005;
const STOP_PAD = 0.006;
const PAUSE_FADE_MS = 10;

function usableSeconds(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** How long to keep the oscillator alive after the last tone has been rendered. */
function outputTail(audio: AudioContext): number {
  const reported = usableSeconds(audio.baseLatency) + usableSeconds(audio.outputLatency);
  return Math.max(MIN_OUTPUT_TAIL, reported + 0.05);
}

function startLeadIn(audio: AudioContext, warmed: boolean): number {
  if (warmed) return WARM_LEAD_IN;
  const reported = usableSeconds(audio.baseLatency) + usableSeconds(audio.outputLatency);
  return Math.max(START_LEAD_IN, reported + 0.05);
}

function fadeOut(gain: AudioParam, now: number, current: number): void {
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(current, now);
  gain.linearRampToValueAtTime(0, now + STOP_FADE);
}

const waitFade = () => new Promise<void>((resolve) => setTimeout(resolve, PAUSE_FADE_MS));

export interface WebAudioEngineOptions {
  /** Test seam; defaults to `new AudioContext()` on first play. */
  createContext?: AudioContextFactory;
}

export function createWebAudioEngine(options: WebAudioEngineOptions = {}): AudioEngine {
  const createContext: AudioContextFactory = options.createContext ?? (() => new AudioContext());
  const listeners = new Set<(event: AudioEngineEvent) => void>();

  let ctx: AudioContext | null = null;
  let warmed = false;
  let oscillator: OscillatorNode | null = null;
  let envelope: GainNode | null = null;
  let outputGain: GainNode | null = null;
  let currentVolume = 1;
  let ctxStartTime = 0;
  let generation = 0;
  let active = false;
  let paused = false;
  let disposed = false;
  let endedNotified = true;

  function notify(event: AudioEngineEvent): void {
    for (const listener of [...listeners]) listener(event);
  }

  function ensureContext(): AudioContext {
    if (ctx && ctx.state === 'closed') {
      ctx.onstatechange = null;
      ctx = null;
      warmed = false;
    }
    if (!ctx) {
      const audio = createContext();
      warmed = false;
      audio.onstatechange = () => {
        if (ctx !== audio || audio.state !== 'closed') return;
        audio.onstatechange = null;
        ctx = null;
        warmed = false;
        if (active && !disposed) {
          active = false;
          paused = false;
          ++generation;
          oscillator = null;
          envelope = null;
          outputGain = null;
          endedNotified = true;
          notify('error');
        }
      };
      ctx = audio;
    }
    return ctx;
  }

  async function stopInternal(
    notifyEnd: boolean,
    options: { close?: boolean; fade?: boolean } = {}
  ): Promise<void> {
    const close = options.close ?? false;
    const fade = options.fade ?? true;
    const hadPlayback = active || oscillator !== null;
    if (!hadPlayback && (!close || !ctx)) return;

    const wasActive = active;
    active = false;
    paused = false;
    const stoppedGeneration = ++generation;
    const audio = ctx;
    const oldOscillator = oscillator;
    const oldGain = outputGain;
    const oldEnvelope = envelope;
    oscillator = null;
    outputGain = null;
    envelope = null;
    if (close) {
      ctx = null;
      warmed = false;
      if (audio) audio.onstatechange = null;
    }
    // Close the notification window synchronously so a silent stop can never
    // clobber the ended flag of a playback that starts while shutdown settles.
    const shouldNotify = notifyEnd && !endedNotified;
    endedNotified = true;

    const disconnectOld = () => {
      oldGain?.disconnect();
      oldEnvelope?.disconnect();
      oldOscillator?.disconnect();
    };

    const canFade = fade && wasActive && audio?.state === 'running' && oldGain !== null;
    if (oldOscillator && canFade) {
      const now = audio.currentTime;
      fadeOut(oldGain.gain, now, currentVolume);
      if (close) {
        oldOscillator.onended = null;
        try {
          oldOscillator.stop(now + STOP_PAD);
        } catch {
          // An oscillator that has already ended needs no further stop.
        }
        await waitFade();
        disconnectOld();
      } else {
        oldOscillator.onended = () => {
          oldOscillator.onended = null;
          disconnectOld();
        };
        try {
          oldOscillator.stop(now + STOP_PAD);
        } catch {
          oldOscillator.onended = null;
          disconnectOld();
        }
      }
    } else {
      if (oldOscillator) oldOscillator.onended = null;
      disconnectOld();
      if (oldOscillator) {
        try {
          oldOscillator.stop(audio?.currentTime);
        } catch {
          // An oscillator that has already ended needs no further stop.
        }
      }
    }

    if (close && audio) {
      try {
        await audio.close();
      } catch {
        // Closing an already-closed context is harmless.
      }
    }
    if (shouldNotify && !disposed && generation === stoppedGeneration) notify('ended');
  }

  function play(plan: AudioPlan): void {
    if (disposed) return;
    if (active) void stopInternal(false, { fade: true });

    const gen = ++generation;
    endedNotified = false;
    active = true;
    paused = false;
    currentVolume = Number.isFinite(plan.volume) ? Math.min(1, Math.max(0, plan.volume)) : 1;

    try {
      const audio = ensureContext();
      if ((audio.state as string) !== 'running') {
        void audio.resume().catch(() => {
          if (!disposed && gen === generation && active) {
            void stopInternal(false, { fade: false });
            notify('error');
          }
        });
      }

      const osc = audio.createOscillator();
      oscillator = osc;
      const gain = audio.createGain();
      envelope = gain;
      outputGain = audio.createGain();
      osc.connect(gain);
      gain.connect(outputGain);
      outputGain.connect(audio.destination);
      osc.frequency.value = plan.frequency;

      // Read the clock after graph setup and silence the oscillator immediately.
      // A future zero leaves GainNode's default gain of 1 audible during delay.
      const now = audio.currentTime;
      outputGain.gain.setValueAtTime(currentVolume, now);
      ctxStartTime = now + startLeadIn(audio, warmed);
      const t0 = ctxStartTime + plan.startDelay;
      gain.gain.setValueAtTime(0, now);
      for (const event of plan.events) {
        const start = t0 + event.start;
        const end = start + event.duration;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(1, start + plan.fade);
        gain.gain.setValueAtTime(1, end - plan.fade);
        gain.gain.linearRampToValueAtTime(0, end);
      }

      osc.onended = () => {
        // A callback from a replaced playback must never touch this one.
        if (disposed || gen !== generation) return;
        void stopInternal(true, { fade: false });
      };

      osc.start();
      // The gain is already 0 after the last tone, so the extra time is silent.
      osc.stop(t0 + plan.totalDuration + outputTail(audio));
      warmed = true;
    } catch (error) {
      void stopInternal(false, { fade: false });
      throw error;
    }
  }

  async function pause(): Promise<void> {
    if (disposed || !active || paused || !ctx) return;
    const audio = ctx;
    const gen = generation;
    if (audio.state === 'running' && outputGain) {
      fadeOut(outputGain.gain, audio.currentTime, currentVolume);
      await waitFade();
      if (disposed || gen !== generation || ctx !== audio || !active || paused) return;
    }
    await audio.suspend();
    if (!disposed && gen === generation && ctx === audio) paused = true;
  }

  async function resume(): Promise<void> {
    if (disposed || !active || !ctx) return;
    const audio = ctx;
    if (!paused && (audio.state as string) === 'running') return;
    const gen = generation;
    await audio.resume();
    if (!disposed && gen === generation && ctx === audio) {
      paused = false;
      if (outputGain) {
        const now = audio.currentTime;
        outputGain.gain.cancelScheduledValues(now);
        outputGain.gain.setValueAtTime(0, now);
        outputGain.gain.linearRampToValueAtTime(currentVolume, now + STOP_FADE);
      }
    }
  }

  async function stop(options: { notify?: boolean } = {}): Promise<void> {
    if (disposed) return;
    await stopInternal(options.notify ?? true, { fade: true });
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    await stopInternal(false, { close: true, fade: true });
    listeners.clear();
  }

  return {
    async prepare() {
      if (disposed) return;
      const audio = ensureContext();
      if ((audio.state as string) !== 'running') await audio.resume();
    },
    play,
    setVolume(volume) {
      if (!Number.isFinite(volume)) return;
      currentVolume = Math.min(1, Math.max(0, volume));
      if (ctx && outputGain && !paused) {
        // Smooth slider changes over a few milliseconds to avoid clicking mid-tone.
        outputGain.gain.setTargetAtTime(currentVolume, ctx.currentTime, 0.004);
      }
    },
    pause,
    resume,
    stop,
    dispose,
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isActive: () => active,
    isPaused: () => paused,
    elapsed: () => (active && ctx ? Math.max(ctx.currentTime - ctxStartTime, 0) : 0)
  };
}
