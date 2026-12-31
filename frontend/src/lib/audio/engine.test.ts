import { describe, expect, it } from 'vitest';
import type { AudioEngine } from './engine';
import { MIN_OUTPUT_TAIL, START_LEAD_IN, createWebAudioEngine } from './engine';
import { buildAudioPlan } from '../training/timing';

type ParamCall = {
  method:
    'setValueAtTime' | 'linearRampToValueAtTime' | 'setTargetAtTime' | 'cancelScheduledValues';
  value: number;
  time: number;
};

class FakeParam {
  calls: ParamCall[] = [];

  constructor(public value = 0) {}

  setValueAtTime(value: number, time: number): void {
    this.calls.push({ method: 'setValueAtTime', value, time });
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push({ method: 'linearRampToValueAtTime', value, time });
  }
  setTargetAtTime(value: number, time: number): void {
    this.calls.push({ method: 'setTargetAtTime', value, time });
  }
  cancelScheduledValues(time: number): void {
    this.calls.push({ method: 'cancelScheduledValues', value: 0, time });
  }
}

class FakeGainNode {
  gain = new FakeParam(1);
  connected: unknown = null;

  connect(target: unknown): void {
    this.connected = target;
  }

  disconnect(): void {
    this.connected = null;
  }
}

class FakeOscillatorNode {
  frequency = new FakeParam();
  started = false;
  stoppedAt: number | null = null;
  stopTimes: number[] = [];
  onended: (() => void) | null = null;
  connected: unknown = null;

  connect(target: unknown): void {
    this.connected = target;
  }

  disconnect(): void {
    this.connected = null;
  }

  start(): void {
    this.started = true;
  }

  stop(time = 0): void {
    this.stoppedAt = time;
    this.stopTimes.push(time);
  }
}

class FakeAudioContext {
  currentTime = 10;
  destination = { name: 'destination' };
  state = 'running';
  baseLatency: number | undefined;
  outputLatency: number | undefined;
  onstatechange: (() => void) | null = null;
  oscillators: FakeOscillatorNode[] = [];
  gains: FakeGainNode[] = [];
  closeCalls = 0;
  suspendCalls = 0;
  resumeCalls = 0;
  suspendGate: Promise<void> | null = null;
  resumeGate: Promise<void> | null = null;
  private closeGate: Promise<void> | null = null;
  finishClose: () => void = () => {};

  constructor(delayClose = false) {
    if (delayClose) {
      this.closeGate = new Promise((resolve) => {
        this.finishClose = resolve;
      });
    }
  }

  createOscillator(): FakeOscillatorNode {
    const osc = new FakeOscillatorNode();
    this.oscillators.push(osc);
    return osc;
  }

  createGain(): FakeGainNode {
    const gain = new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    if (this.closeGate) await this.closeGate;
    this.state = 'closed';
  }

  async suspend(): Promise<void> {
    this.suspendCalls += 1;
    this.state = 'suspended';
    if (this.suspendGate) await this.suspendGate;
  }

  async resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = 'running';
    if (this.resumeGate) await this.resumeGate;
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function setup(delayClose = false) {
  const contexts: FakeAudioContext[] = [];
  const createContext = () => {
    const context = new FakeAudioContext(delayClose);
    contexts.push(context);
    return context as unknown as AudioContext;
  };
  const engine: AudioEngine = createWebAudioEngine({ createContext });
  return { contexts, createContext, engine };
}

const plan = buildAudioPlan('I', {
  charWpm: 20,
  effWpm: 10,
  frequency: 700,
  volume: 0.5,
  startDelay: 1
});

describe('WebAudioEngine', () => {
  it('creates the audio context only when play is called', () => {
    let created = 0;
    const engine = createWebAudioEngine({
      createContext: () => {
        created += 1;
        return new FakeAudioContext() as unknown as AudioContext;
      }
    });

    expect(created).toBe(0);
    engine.play(plan);
    expect(created).toBe(1);
  });

  it('schedules the plan on the audio timeline with gain ramps', () => {
    const { contexts, engine } = setup();
    engine.play(plan);

    const context = contexts[0];
    const osc = context.oscillators[0];
    expect(osc.frequency.value).toBe(700);
    expect(osc.started).toBe(true);
    const t0 = 10 + START_LEAD_IN + 1;
    expect(osc.stoppedAt).toBeCloseTo(t0 + plan.totalDuration + MIN_OUTPUT_TAIL, 12);

    const calls = context.gains[0].gain.calls;
    // Silence starts now, before the delayed first tone, as in the original
    // player. A future initial step leaves the default gain audible until then.
    expect(calls).toHaveLength(1 + plan.events.length * 4);
    expect(calls[0]).toEqual({ method: 'setValueAtTime', value: 0, time: 10 });
    expect(calls[1].method).toBe('setValueAtTime');
    expect(calls[1].value).toBe(0);
    expect(calls[1].time).toBeCloseTo(t0, 12);
    expect(calls[2].method).toBe('linearRampToValueAtTime');
    expect(calls[2].value).toBe(1);
    expect(calls[2].time).toBeCloseTo(t0 + 0.005, 12);
    expect(calls[3].method).toBe('setValueAtTime');
    expect(calls[3].value).toBe(1);
    expect(calls[3].time).toBeCloseTo(t0 + 0.055, 12);
    expect(calls[4].method).toBe('linearRampToValueAtTime');
    expect(calls[4].value).toBe(0);
    expect(calls[4].time).toBeCloseTo(t0 + 0.06, 12);
    // Second tone starts after the symbol gap.
    expect(calls[5].time).toBeCloseTo(t0 + 0.12, 12);
  });

  it('changes output volume without restarting or altering the scheduled tones', () => {
    const { contexts, engine } = setup();
    engine.play({ ...plan, volume: 0 });
    const audio = contexts[0];
    const [envelope, output] = audio.gains;
    const schedule = [...envelope.gain.calls];
    expect(output.gain.calls[0].value).toBe(0);
    audio.currentTime += 0.6;
    const position = engine.elapsed();
    engine.setVolume!(0.65);
    expect(output.gain.calls.at(-1)).toEqual({
      method: 'setTargetAtTime',
      value: 0.65,
      time: audio.currentTime
    });
    expect(audio.oscillators).toHaveLength(1);
    expect(envelope.gain.calls).toEqual(schedule);
    expect(engine.elapsed()).toBe(position);
    expect(engine.isActive()).toBe(true);
  });

  it('keeps the context alive after the last tone so a final dot is not clipped', () => {
    expect(MIN_OUTPUT_TAIL).toBeGreaterThanOrEqual(0.15);
    const { contexts, engine } = setup();
    const dots = buildAudioPlan('S', { charWpm: 20, effWpm: 20, startDelay: 0 });
    engine.play(dots);

    const context = contexts[0];
    const calls = context.gains[0].gain.calls;
    const lastTone = calls.at(-1)!;
    expect(lastTone.method).toBe('linearRampToValueAtTime');
    expect(lastTone.value).toBe(0);
    expect(lastTone.time).toBeCloseTo(10 + START_LEAD_IN + dots.totalDuration, 12);
    expect(context.oscillators[0].stoppedAt).toBeCloseTo(lastTone.time + MIN_OUTPUT_TAIL, 12);
  });

  it.each([
    [undefined, 0.3, 0.35],
    [0.2, undefined, 0.25],
    [NaN, 0.3, 0.35],
    [0.01, 0.3, 0.36],
    [0, 0, 0.15]
  ] as const)(
    'preserves usable latency with base %s and output %s (tail %s s)',
    (baseLatency, outputLatency, tail) => {
      const context = new FakeAudioContext();
      context.baseLatency = baseLatency;
      context.outputLatency = outputLatency;
      const engine = createWebAudioEngine({
        createContext: () => context as unknown as AudioContext
      });

      engine.play(plan);

      const leadIn = Math.max(START_LEAD_IN, tail);
      const firstTone = context.gains[0].gain.calls[1];
      expect(firstTone.time).toBeCloseTo(context.currentTime + leadIn + plan.startDelay, 12);
      const end = context.currentTime + leadIn + plan.startDelay + plan.totalDuration;
      expect(context.oscillators[0].stoppedAt).toBeCloseTo(end + tail, 12);
    }
  );

  it('falls back to the minimum tail when latency is missing or unusable', () => {
    for (const latency of [undefined, Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      const context = new FakeAudioContext();
      context.baseLatency = latency;
      context.outputLatency = latency;
      const engine = createWebAudioEngine({
        createContext: () => context as unknown as AudioContext
      });

      engine.play(plan);

      expect(context.oscillators[0].stoppedAt).toBeCloseTo(
        10 + START_LEAD_IN + 1 + plan.totalDuration + MIN_OUTPUT_TAIL,
        12
      );
    }
  });

  it('leaves a silent lead-in so a cold context does not swallow the first tone', () => {
    expect(START_LEAD_IN).toBeGreaterThanOrEqual(0.2);
    const { contexts, engine } = setup();
    engine.play({ ...plan, startDelay: 0 });

    const context = contexts[0];
    const firstTone = context.gains[0].gain.calls[1];
    expect(firstTone.time).toBeCloseTo(10 + START_LEAD_IN, 12);

    // The progress clock starts when the plan does, not during the lead-in.
    expect(engine.elapsed()).toBe(0);
    context.currentTime = 10 + START_LEAD_IN / 2;
    expect(engine.elapsed()).toBe(0);
    context.currentTime = 10 + START_LEAD_IN + 0.5;
    expect(engine.elapsed()).toBeCloseTo(0.5, 12);
  });

  it('captures the playback clock after constructing the graph', () => {
    for (const startDelay of [0, 1]) {
      const context = new FakeAudioContext();
      const createGain = context.createGain.bind(context);
      context.createGain = () => {
        // Native audio time continues advancing while the graph is built.
        context.currentTime += 0.25;
        return createGain();
      };
      const engine = createWebAudioEngine({
        createContext: () => context as unknown as AudioContext
      });

      engine.play({ ...plan, startDelay });

      const calls = context.gains[0].gain.calls;
      expect(engine.elapsed()).toBe(0);
      expect(calls[0]).toEqual({ method: 'setValueAtTime', value: 0, time: context.currentTime });
      expect(calls[1].time).toBeCloseTo(context.currentTime + START_LEAD_IN + startDelay, 12);
      expect(context.oscillators[0].stoppedAt).toBeCloseTo(
        context.currentTime + START_LEAD_IN + startDelay + plan.totalDuration + MIN_OUTPUT_TAIL,
        12
      );
    }
  });

  it('notifies ended exactly once when the oscillator finishes naturally and reuses the context', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));

    engine.play(plan);
    expect(engine.isActive()).toBe(true);
    contexts[0].oscillators[0].onended?.();
    await flush();

    expect(events).toEqual(['ended']);
    expect(engine.isActive()).toBe(false);
    expect(engine.elapsed()).toBe(0);
    expect(contexts[0].closeCalls).toBe(0);
    expect(contexts[0].oscillators[0].connected).toBeNull();
    expect(contexts[0].gains[0].connected).toBeNull();

    // A repeated callback from the same (stale) playback does nothing.
    contexts[0].oscillators[0].onended?.();
    await flush();
    expect(events).toEqual(['ended']);

    await engine.dispose();
    expect(contexts[0].closeCalls).toBe(1);
  });

  it('reuses a warm context with a short lead-in and ignores stale completion', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));

    engine.play(plan);
    const staleOsc = contexts[0].oscillators[0];
    engine.play({ ...plan, startDelay: 0 });

    expect(contexts).toHaveLength(1);
    expect(contexts[0].closeCalls).toBe(0);
    expect(contexts[0].oscillators).toHaveLength(2);
    expect(contexts[0].gains[2].gain.calls[1].time).toBeCloseTo(10 + 0.025, 12);
    expect(engine.isActive()).toBe(true);

    staleOsc.onended?.();
    await flush();
    expect(events).toEqual([]);
    expect(engine.isActive()).toBe(true);

    contexts[0].oscillators[1].onended?.();
    await flush();
    expect(events).toEqual(['ended']);
    expect(engine.isActive()).toBe(false);
    await engine.dispose();
  });

  it('fades out replaced audio and disconnects it on old oscillator end', async () => {
    const { contexts, engine } = setup();
    engine.play(plan);
    const audio = contexts[0];
    const previousOsc = audio.oscillators[0];
    const previousOutput = audio.gains[1];

    engine.play(plan);

    expect(contexts).toHaveLength(1);
    expect(audio.closeCalls).toBe(0);
    expect(previousOsc.stopTimes).toHaveLength(2);
    expect(previousOsc.stopTimes[1]).toBeCloseTo(audio.currentTime + 0.006, 12);
    expect(previousOutput.gain.calls.slice(-3)).toEqual([
      { method: 'cancelScheduledValues', value: 0, time: audio.currentTime },
      { method: 'setValueAtTime', value: 0.5, time: audio.currentTime },
      { method: 'linearRampToValueAtTime', value: 0, time: audio.currentTime + 0.005 }
    ]);
    expect(audio.gains[3].connected).toBe(audio.destination);
    expect(engine.isActive()).toBe(true);

    previousOsc.onended?.();
    expect(previousOsc.connected).toBeNull();
    expect(audio.gains[0].connected).toBeNull();
    expect(previousOutput.connected).toBeNull();
    expect(audio.gains[3].connected).toBe(audio.destination);

    await engine.dispose();
    expect(audio.closeCalls).toBe(1);
  });

  it('fades out on stop without closing context and closes cleanly on dispose', async () => {
    const { contexts, engine } = setup(true);
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));
    engine.play(plan);
    const audio = contexts[0];
    const osc = audio.oscillators[0];

    await engine.stop();

    expect(engine.isActive()).toBe(false);
    expect(audio.closeCalls).toBe(0);
    expect(osc.stopTimes[1]).toBeCloseTo(audio.currentTime + 0.006, 12);
    expect(audio.gains[1].gain.calls.at(-1)).toEqual({
      method: 'linearRampToValueAtTime',
      value: 0,
      time: audio.currentTime + 0.005
    });
    expect(events).toEqual(['ended']);
    osc.onended?.();
    expect(osc.connected).toBeNull();
    expect(audio.gains[0].connected).toBeNull();

    engine.play(plan);
    const disposing = engine.dispose();
    expect(engine.isActive()).toBe(false);
    // Allow the short fade wait to schedule close(), then resolve the close gate.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(audio.closeCalls).toBe(1);
    audio.finishClose();
    await disposing;
    expect(events).toEqual(['ended']);
  });

  it('completes naturally without closing the context and supports immediate replay', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));
    engine.play(plan);
    contexts[0].oscillators[0].onended?.();
    expect(events).toEqual(['ended']);
    expect(engine.isActive()).toBe(false);

    engine.play(plan);
    await flush();
    expect(events).toEqual(['ended']);
    expect(engine.isActive()).toBe(true);
    contexts[0].oscillators[1].onended?.();
    await flush();
    expect(events).toEqual(['ended', 'ended']);
    await engine.dispose();
  });

  it('keeps only the newest graph connected during rapid replay', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));
    for (let index = 0; index < 5; index += 1) {
      engine.play(plan);
    }

    expect(contexts).toHaveLength(1);
    const audio = contexts[0];
    expect(audio.oscillators).toHaveLength(5);
    for (const previous of audio.oscillators.slice(0, -1)) previous.onended?.();
    for (let index = 0; index < 4; index += 1) {
      expect(audio.oscillators[index].connected).toBeNull();
      expect(audio.gains[index * 2].connected).toBeNull();
      expect(audio.gains[index * 2 + 1].connected).toBeNull();
    }
    const latestOsc = audio.oscillators.at(-1)!;
    const latestEnv = audio.gains.at(-2)!;
    const latestOut = audio.gains.at(-1)!;
    expect(latestOsc.connected).toBe(latestEnv);
    expect(latestEnv.connected).toBe(latestOut);
    expect(latestOut.connected).toBe(audio.destination);
    await flush();
    expect(events).toEqual([]);
    expect(engine.isActive()).toBe(true);

    latestOsc.onended?.();
    await flush();
    expect(events).toEqual(['ended']);
    expect(engine.isActive()).toBe(false);
    await engine.dispose();
  });

  it('stops idempotently and notifies once', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));

    engine.play(plan);
    await engine.stop();
    await engine.stop();

    expect(events).toEqual(['ended']);
    expect(engine.isActive()).toBe(false);
    expect(contexts[0].closeCalls).toBe(0);
    await engine.dispose();
    expect(contexts[0].closeCalls).toBe(1);
  });

  it('supports a silent stop without notifying', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));

    engine.play(plan);
    await engine.stop({ notify: false });

    expect(events).toEqual([]);
    expect(engine.isActive()).toBe(false);
    expect(contexts[0].closeCalls).toBe(0);
    await engine.dispose();
  });

  it('suspends and resumes the timeline with gain ramps, and is safe while idle', async () => {
    const { contexts, engine } = setup();

    await engine.pause();
    await engine.resume();
    expect(engine.isPaused()).toBe(false);

    engine.play(plan);
    await engine.pause();
    expect(engine.isPaused()).toBe(true);
    expect(contexts[0].suspendCalls).toBe(1);
    expect(contexts[0].gains[1].gain.calls.at(-1)).toEqual({
      method: 'linearRampToValueAtTime',
      value: 0,
      time: contexts[0].currentTime + 0.005
    });

    await engine.pause();
    expect(contexts[0].suspendCalls).toBe(1);

    await engine.resume();
    expect(engine.isPaused()).toBe(false);
    expect(contexts[0].resumeCalls).toBe(1);
    expect(contexts[0].gains[1].gain.calls.at(-1)).toEqual({
      method: 'linearRampToValueAtTime',
      value: 0.5,
      time: contexts[0].currentTime + 0.005
    });

    await engine.resume();
    expect(contexts[0].resumeCalls).toBe(1);
    await engine.dispose();
  });

  it('ignores delayed suspension after replay, stop, or dispose', async () => {
    for (const action of ['replay', 'stop', 'dispose'] as const) {
      const { contexts, engine } = setup();
      engine.play(plan);
      const gate = deferred();
      contexts[0].suspendGate = gate.promise;
      const pausing = engine.pause();

      if (action === 'replay') engine.play(plan);
      else await engine[action]();
      gate.resolve();
      await pausing;

      expect(engine.isPaused()).toBe(false);
      expect(engine.isActive()).toBe(action === 'replay');
      if (action === 'replay') expect(contexts[0].state).toBe('running');
      await engine.dispose();
    }
  });

  it('ignores delayed resumption after the replacement playback is paused', async () => {
    const { contexts, engine } = setup();
    engine.play(plan);
    await engine.pause();
    const gate = deferred();
    contexts[0].resumeGate = gate.promise;
    const resuming = engine.resume();

    engine.play(plan);
    await engine.pause();
    gate.resolve();
    await resuming;

    expect(engine.isActive()).toBe(true);
    expect(engine.isPaused()).toBe(true);
    expect(contexts[0].state).toBe('suspended');
    await engine.dispose();
  });

  it('resumes suspended and iOS-interrupted contexts across play, prepare, and resume', async () => {
    const { contexts, engine } = setup();
    await engine.prepare!();
    const audio = contexts[0];
    audio.state = 'interrupted';
    await engine.prepare!();
    expect(audio.resumeCalls).toBe(1);
    expect(audio.state).toBe('running');

    audio.state = 'suspended';
    engine.play(plan);
    expect(audio.resumeCalls).toBe(2);

    // Recover from an OS interruption even when pause() was never called.
    audio.state = 'interrupted';
    await engine.resume();
    expect(audio.resumeCalls).toBe(3);
    expect(audio.state).toBe('running');
    await engine.dispose();
  });

  it('emits error when resume rejects during play or context closes unexpectedly', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));

    await engine.prepare!();
    const first = contexts[0];
    first.state = 'suspended';
    first.resume = async () => {
      throw new Error('autoplay blocked');
    };
    engine.play(plan);
    await flush();
    expect(events).toEqual(['error']);
    expect(engine.isActive()).toBe(false);

    // Unexpected context close triggers error and recreates on next play().
    first.state = 'running';
    engine.play(plan);
    first.state = 'closed';
    first.onstatechange?.();
    expect(events).toEqual(['error', 'error']);
    expect(engine.isActive()).toBe(false);

    engine.play(plan);
    expect(contexts).toHaveLength(2);
    expect(engine.isActive()).toBe(true);
    await engine.dispose();
  });

  it('cleans up active state and nodes if play throws mid-setup', async () => {
    const { contexts, engine } = setup();
    await engine.prepare!();
    const createOsc = contexts[0].createOscillator.bind(contexts[0]);
    contexts[0].createOscillator = () => {
      const osc = createOsc();
      osc.start = () => {
        throw new Error('start failed');
      };
      return osc;
    };

    expect(() => engine.play(plan)).toThrow('start failed');
    expect(engine.isActive()).toBe(false);
    expect(contexts[0].oscillators[0].connected).toBeNull();
    expect(contexts[0].gains[0].connected).toBeNull();
    await engine.dispose();
  });

  it('disposes silently, repeatedly, and blocks further playback', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    engine.subscribe((event) => events.push(event));

    engine.play(plan);
    await engine.dispose();

    expect(events).toEqual([]);
    expect(engine.isActive()).toBe(false);
    expect(contexts[0].closeCalls).toBe(1);

    await engine.dispose();
    engine.play(plan);
    expect(contexts).toHaveLength(1);
  });

  it('unsubscribes listeners and ignores subscriptions after disposal', async () => {
    const { contexts, engine } = setup();
    const events: string[] = [];
    const unsubscribe = engine.subscribe((event) => events.push(event));

    unsubscribe();
    engine.play(plan);
    contexts[0].oscillators[0].onended?.();
    await flush();
    expect(events).toEqual([]);

    await engine.dispose();
    const late = engine.subscribe((event) => events.push(event));
    late();
    expect(events).toEqual([]);
  });
});
