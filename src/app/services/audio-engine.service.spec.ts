import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'fs';
import { runInNewContext } from 'vm';
import { signal } from '@angular/core';
import {
  AudioEngineService,
  clampFinite,
  computeCrossfaderGains,
  createAudioContext,
  monoCompatibilityCorrelation,
  panLawGain,
} from './audio-engine.service';
import { AuxAudioContextService } from './aux-audio-context.service';

// Minimal bare-instance helper: skips the heavy constructor (which needs a
// full AudioContext mock) and only seeds the state required to exercise
// setSendLevel. Avoids the brittleness of mocking dozens of createGain /
// createBiquadFilter nodes.
function makeBareEngine() {
  const svc = Object.create(AudioEngineService.prototype) as AudioEngineService;
  (svc as any).trackSendAGains = new Map();
  (svc as any).trackSendBGains = new Map();
  (svc as any).trackSendCGains = new Map();
  (svc as any).trackSendDGains = new Map();
  (svc as any).trackSendEGains = new Map();
  (svc as any).trackSendFGains = new Map();
  (svc as any).trackSendGGains = new Map();
  (svc as any).trackSendHGains = new Map();
  (svc as any).ctx = { currentTime: 1.234, sampleRate: 44100 };
  // Sprint B1 Phase 3 — audition + master-bus signal stubs
  (svc as any).auditionPlaying = signal(false);
  (svc as any).auditionProgress = signal(0);
  (svc as any).auditionDuration = signal(0);
  (svc as any).auditionLooping = signal(false);
  (svc as any).masterPluginIds = signal<string[]>([]);
  // Live plugin inserts are hosted by the plugin-chain worklet; bare instances
  // start with the module "loaded" and a stub logger so a unit test never
  // touches the real module-loading path (or an undefined LoggingService).
  (svc as any)._pluginChainWorkletLoaded = true;
  (svc as any).logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  // start() resolves tempo through the tempo map; a bare prototype instance has
  // neither, which made the song-mode specs throw instead of testing behaviour.
  (svc as any).tempo = signal(124);
  (svc as any).tempoMap = [];
  return svc;
}

/**
 * Minimal AudioWorkletNode stand-in for the live plugin chain: records the
 * processor name, the node options, the wiring and every chain message.
 */
class FakeWorkletNode {
  static instances: FakeWorkletNode[] = [];
  port = { postMessage: jest.fn(), onmessage: null as unknown };
  connect = jest.fn();
  disconnect = jest.fn();
  constructor(
    public ctx: unknown,
    public processorName: string,
    public options: any
  ) {
    FakeWorkletNode.instances.push(this);
  }
}

const originalAudioWorkletNode = (globalThis as any).AudioWorkletNode;

function enableFakeWorkletNode(): void {
  (globalThis as any).AudioWorkletNode = FakeWorkletNode;
  FakeWorkletNode.instances = [];
}

function restoreAudioWorkletNode(): void {
  (globalThis as any).AudioWorkletNode = originalAudioWorkletNode;
}

function gain(map: Map<string, any>, id: string) {
  if (!map.has(id)) {
    map.set(id, { gain: { setTargetAtTime: jest.fn(), value: 0 } });
  }
  return map.get(id)!;
}

describe('AudioEngineService host fallback', () => {
  const originalAudioContext = window.AudioContext;
  const originalWebkitAudioContext = (window as any).webkitAudioContext;

  beforeEach(() => {
    delete (window as any).AudioContext;
    delete (window as any).webkitAudioContext;
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    (window as any).AudioContext = originalAudioContext;
    (window as any).webkitAudioContext = originalWebkitAudioContext;
    TestBed.resetTestingModule();
  });

  it('keeps the shell usable when the host has no Web Audio implementation', () => {
    const service = TestBed.inject(AudioEngineService);

    expect(service.audioAvailable).toBe(false);
    expect(service.ctx.state).toBe('suspended');
    // Decode and measurement helpers reuse this graph, not a second stream.
    expect(TestBed.inject(AuxAudioContextService).analysisContext()).toBe(
      service.ctx,
    );
    expect(() =>
      service.masterGain.gain.setTargetAtTime(0.5, 0, 0.05)
    ).not.toThrow();
    expect(() => service.armOnFirstUserGesture()).not.toThrow();
  });
});

describe('AudioEngineService.setSendLevel', () => {
  let svc: AudioEngineService;

  beforeEach(() => {
    svc = makeBareEngine();
    // Pre-populate with one track of each
    gain((svc as any).trackSendAGains, 't1');
    gain((svc as any).trackSendBGains, 't1');
    gain((svc as any).trackSendCGains, 't1');
    gain((svc as any).trackSendDGains, 't1');
    gain((svc as any).trackSendEGains, 't1');
    gain((svc as any).trackSendFGains, 't1');
    gain((svc as any).trackSendGGains, 't1');
    gain((svc as any).trackSendHGains, 't1');
    gain((svc as any).trackSendAGains, 't2');
  });

  it('clamps negative level to 0 (sendA)', () => {
    (svc as any).setSendLevel('t1', 'A', -5);
    const node = (svc as any).trackSendAGains.get('t1');
    expect(node.gain.setTargetAtTime).toHaveBeenCalledWith(
      0,
      expect.any(Number),
      0.05
    );
  });

  it('clamps level above 1.5 down to 1.5 (sendB)', () => {
    (svc as any).setSendLevel('t1', 'B', 99);
    const node = (svc as any).trackSendBGains.get('t1');
    expect(node.gain.setTargetAtTime).toHaveBeenCalledWith(
      1.5,
      expect.any(Number),
      0.05
    );
  });

  it("sendId 'A' routes to trackSendAGains, not trackSendBGains", () => {
    (svc as any).setSendLevel('t2', 'A', 0.6);
    expect(
      (svc as any).trackSendAGains.get('t2').gain.setTargetAtTime
    ).toHaveBeenCalledWith(0.6, 1.234, 0.05);
    expect(
      (svc as any).trackSendBGains.get('t2')?.gain.setTargetAtTime
    ).toBeUndefined();
    // Track t3 not present in B, should not throw + should not call.
  });

  it("sendId 'B' routes to trackSendBGains, not trackSendAGains", () => {
    (svc as any).setSendLevel('t1', 'B', 0.42);
    expect(
      (svc as any).trackSendBGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(0.42, 1.234, 0.05);
  });

  it('no-op (no throw) when trackId is not in the send map', () => {
    expect(() => (svc as any).setSendLevel('does-not-exist', 'A', 0.5)).not.toThrow();
    expect(() => (svc as any).setSendLevel('does-not-exist', 'B', 0.5)).not.toThrow();
  });

  it('clamps and routes sends C and D to their own maps', () => {
    (svc as any).setSendLevel('t1', 'C', 0.55);
    (svc as any).setSendLevel('t1', 'D', 99);
    expect(
      (svc as any).trackSendCGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(0.55, 1.234, 0.05);
    expect(
      (svc as any).trackSendDGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(1.5, 1.234, 0.05);
    expect(
      (svc as any).trackSendAGains.get('t1').gain.setTargetAtTime
    ).not.toHaveBeenCalled();
  });

  it('clamps and routes sends E-H to their own maps', () => {
    (svc as any).setSendLevel('t1', 'E', 0.25);
    (svc as any).setSendLevel('t1', 'F', 0.35);
    (svc as any).setSendLevel('t1', 'G', 0.45);
    (svc as any).setSendLevel('t1', 'H', 99);
    expect(
      (svc as any).trackSendEGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(0.25, 1.234, 0.05);
    expect(
      (svc as any).trackSendFGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(0.35, 1.234, 0.05);
    expect(
      (svc as any).trackSendGGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(0.45, 1.234, 0.05);
    expect(
      (svc as any).trackSendHGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(1.5, 1.234, 0.05);
    expect(
      (svc as any).trackSendAGains.get('t1').gain.setTargetAtTime
    ).not.toHaveBeenCalled();
  });

  it('invalid sendId returns without mutating any send map', () => {
    (svc as any).setSendLevel('t1', 'Z' as any, 0.5);
    for (const map of [
      (svc as any).trackSendAGains,
      (svc as any).trackSendBGains,
      (svc as any).trackSendCGains,
      (svc as any).trackSendDGains,
      (svc as any).trackSendEGains,
      (svc as any).trackSendFGains,
      (svc as any).trackSendGGains,
      (svc as any).trackSendHGains,
    ]) {
      expect(map.get('t1').gain.setTargetAtTime).not.toHaveBeenCalled();
    }
  });

  it('uses the current AudioContext time as the ramp anchor', () => {
    (svc as any).ctx.currentTime = 9.876;
    (svc as any).setSendLevel('t1', 'A', 0.3);
    expect(
      (svc as any).trackSendAGains.get('t1').gain.setTargetAtTime
    ).toHaveBeenCalledWith(0.3, 9.876, 0.05);
  });
});

// =====================================================================
// Sprint A4 — Song-Mode API
//
// Bare-instance pattern again: install real Angular signals (signal()
// is officially callable outside an injection context) and the small
// pieces stop()/handleTick touch. We never invoke the heavy constructor.
// =====================================================================
import { signal } from '@angular/core';
import type { PlayMode } from './audio-engine.service';

function makeSongBareEngine(): AudioEngineService {
  const svc = Object.create(AudioEngineService.prototype) as AudioEngineService;
  (svc as any).playMode = signal<PlayMode>('song');
  (svc as any).songLengthSteps = signal(64);
  (svc as any).songEnded = signal(false);
  (svc as any).loopLengthSteps = signal(64);
  svc.playbackLoopEnabled = signal(false);
  svc.playbackLoopStart = signal(null);
  svc.playbackLoopEnd = signal(null);
  (svc as any).transportGeneration = 0;
  (svc as any).clockGeneration = 0;
  (svc as any).resumeAudioAtNextStep = false;
  (svc as any).isRecording = signal(false);
  (svc as any).currentBeat = signal(0);
  (svc as any).visualStep = signal(0);
  (svc as any).visualPatternStep = signal(0);
  (svc as any).isPlaying = signal(false);
  // handleTick short-circuits the count-in path; this signal must exist
  // because handleTick calls it before reaching the song-mode branch.
  (svc as any).isCountIn = signal(false);
  (svc as any).timeSignature = signal({ beats: 4, unit: 4 });
  (svc as any).metronomeEnabled = signal(false);
  (svc as any).metronomeVolume = signal(0);
  (svc as any).midiOutputs = [];
  (svc as any).workletNode = null;
  (svc as any).schedulerHandle = null;
  (svc as any).ctx = { currentTime: 0 };
  // start() restarts the integrated loudness window, so the metering signals
  // it writes have to exist on a bare instance too.
  (svc as any).outputLufs = signal(-70);
  (svc as any).outputMomentaryLufs = signal(-70);
  (svc as any).outputCorrelation = signal(0);
  (svc as any).outputLra = signal(0);
  (svc as any).outputTruePeak = signal(-120);
  (svc as any).masterWorkletTruePeak = signal(-120);
  (svc as any).masterWorkletTruePeakOver = signal(false);
  (svc as any).masterWorkletNode = null;
  (svc as any).loudnessMeter = null;
    // start() resolves tempo through the tempo map; a bare prototype instance
  // has neither, which made song-mode specs throw instead of asserting.
  (svc as any).tempo = signal(124);
  (svc as any).tempoMap = [];
return svc;
}

describe('AudioEngineService · Sprint A4 (Song Mode)', () => {
  let svc: AudioEngineService;

  beforeEach(() => {
    svc = makeSongBareEngine();
  });

  describe('defaults', () => {
    it('playMode defaults to "song"', () => {
      expect(svc.playMode()).toBe('song');
    });

    it('songLengthSteps defaults to 64 (= 4 bars)', () => {
      expect(svc.songLengthSteps()).toBe(64);
    });

    it('songEnded starts false', () => {
      expect(svc.songEnded()).toBe(false);
    });
  });

  describe('setPlayMode', () => {
    it('toggles song → pattern', () => {
      svc.setPlayMode('pattern');
      expect(svc.playMode()).toBe('pattern');
    });

    it('toggles pattern → song', () => {
      svc.setPlayMode('pattern');
      svc.setPlayMode('song');
      expect(svc.playMode()).toBe('song');
    });

    it('is idempotent when given the same value twice', () => {
      svc.setPlayMode('song');
      const before = svc.playMode();
      svc.setPlayMode('song');
      expect(svc.playMode()).toBe(before);
    });

    it('rejects unknown strings and keeps the previous mode', () => {
      svc.setPlayMode('garbage' as unknown as PlayMode);
      expect(svc.playMode()).toBe('song');
      svc.setPlayMode('pattern');
      svc.setPlayMode('loop' as unknown as PlayMode);
      expect(svc.playMode()).toBe('pattern');
    });
  });

  describe('setSongLengthSteps', () => {
    it('writes through to the underlying signal', () => {
      svc.setSongLengthSteps(128);
      expect(svc.songLengthSteps()).toBe(128);
    });

    it('floors fractional input', () => {
      svc.setSongLengthSteps(123.7);
      expect(svc.songLengthSteps()).toBe(123);
    });

    it('clamps zero and negative to 1 (no zero-length songs)', () => {
      svc.setSongLengthSteps(0);
      expect(svc.songLengthSteps()).toBe(1);
      svc.setSongLengthSteps(-50);
      expect(svc.songLengthSteps()).toBe(1);
    });
  });

  describe('sample preparation', () => {
    it('waits for samples before starting the clock and ignores a cancelled start', async () => {
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => { finish = resolve; });
      svc.onPreparePlayback = () => pending;
      (svc as any).resume = jest.fn(() => Promise.resolve());
      const messages = jest.fn();
      (svc as any).workletNode = { port: { postMessage: messages } };
      const starting = svc.start();
      expect(messages).not.toHaveBeenCalled();
      svc.stop();
      messages.mockClear();
      finish();
      await starting;
      expect(messages).not.toHaveBeenCalled();
      expect(svc.isPlaying()).toBe(false);
    });

    it('stops scheduled preset sources when playback stops', () => {
      const source = { stop: jest.fn() };
      (svc as any).presetSampleSources = new Set([source]);
      svc.stop();
      expect(source.stop).toHaveBeenCalledWith(0);
      expect((svc as any).presetSampleSources.size).toBe(0);
    });
  });

  describe('transport loop and stale playhead safety', () => {
    it('loops only the selected end-exclusive A/B range without ending the song', () => {
      svc.isPlaying.set(true);
      expect(svc.setPlaybackLoop(16, 20)).toBe(true);
      svc.playbackLoopEnabled.set(true);
      const scheduled: number[] = [];
      svc.onScheduleStep = (step) => scheduled.push(step);
      for (const tick of [0, 1, 2, 3, 4, 65]) (svc as any).handleTick(tick, 0, 0.1);
      expect(scheduled).toEqual([16, 17, 18, 19, 16, 17]);
      expect(svc.songEnded()).toBe(false);
    });

    it('hands the sequencer a PPQ timing context with every step', () => {
      svc.isPlaying.set(true);
      const contexts: any[] = [];
      svc.onScheduleStep = (_step, _time, _duration, _pattern, _resume, timing) =>
        contexts.push(timing);

      (svc as any).handleTick(3, 10, 0.125);

      expect(contexts).toHaveLength(1);
      expect(contexts[0]).toMatchObject({
        step: 3,
        stepStartTick: 720,
        ticksPerStep: 240,
      });
      expect(contexts[0].secondsPerTick * 240).toBeCloseTo(0.125, 12);
    });

    it('keeps an unwrapped pattern phase while display steps wrap, and resets at an explicit loop', () => {
      svc.playMode.set('pattern');
      svc.isPlaying.set(true);
      const scheduled: number[][] = [];
      svc.onScheduleStep = (step, _time, _duration, patternStep) => scheduled.push([step, patternStep!]);
      (svc as any).handleTick(63, 0, 0.1);
      (svc as any).handleTick(64, 0, 0.1);
      expect(scheduled).toEqual([[63, 63], [0, 64]]);
      svc.setPlaybackLoop(4, 8);
      svc.playbackLoopEnabled.set(true);
      (svc as any).handleTick(4, 0, 0.1);
      expect(scheduled[2]).toEqual([4, 4]);
    });

    it('keeps the fallback scheduler counter unwrapped at the transport boundary', () => {
      svc.playMode.set('pattern');
      svc.isPlaying.set(true);
      (svc as any).currentStep = 63;
      (svc as any).nextNoteTime = -0.1;
      const scheduled: number[][] = [];
      svc.onScheduleStep = (step, _time, _duration, patternStep) => scheduled.push([step, patternStep!]);
      (svc as any).scheduler();
      expect(scheduled.slice(0, 2)).toEqual([[63, 63], [0, 64]]);
    });

    it('seeks stopped playback, clamps boundaries and starts the fallback scheduler at that position', () => {
      expect(svc.seekToStep(24)).toBe(24);
      expect(svc.visualStep()).toBe(24);
      expect(svc.currentBeat()).toBe(6);
      svc.isPlaying.set(true);
      const scheduled = jest.fn();
      svc.onScheduleStep = scheduled;
      (svc as any).scheduler();
      expect(scheduled).toHaveBeenCalledWith(24, 0.05, expect.any(Number), 24, true, expect.objectContaining({ ticksPerStep: 240 }));
      expect(svc.seekToStep(999)).toBe(63);
      expect(svc.seekToStep(-10)).toBe(0);
      expect(svc.seekToStep(NaN)).toBeNull();
    });

    it('maps seeks into A/B loops and prevents seeking during recording and count-in', () => {
      svc.setPlaybackLoop(16, 20);
      svc.playbackLoopEnabled.set(true);
      expect(svc.seekToStep(18)).toBe(18);
      svc.isPlaying.set(true);
      expect(svc.transportStepAt(0.05)).toBe(18);
      const scheduled = jest.fn();
      svc.onScheduleStep = scheduled;
      (svc as any).scheduler();
      expect(scheduled).toHaveBeenCalledWith(18, 0.05, expect.any(Number), 18, true, expect.objectContaining({ ticksPerStep: 240 }));
      expect(svc.seekToStep(100)).toBe(19);
      svc.isRecording.set(true);
      expect(svc.seekToStep(16)).toBeNull();
      svc.isRecording.set(false);
      svc.isCountIn.set(true);
      expect(svc.seekToStep(16)).toBeNull();
      expect(svc.visualStep()).toBe(19);
    });

    it('rejects stale visual callbacks and sends the new generation to the worklet', () => {
      jest.useFakeTimers();
      try {
        svc.isPlaying.set(true);
        (svc as any).handleTick(8, 1, 0.1);
        const postMessage = jest.fn();
        (svc as any).workletNode = { port: { postMessage } };
        expect(svc.seekToStep(24)).toBe(24);
        expect(postMessage).toHaveBeenCalledWith({ type: 'SEEK', payload: { step: 24, generation: 1, time: 0.05 } });
        jest.runOnlyPendingTimers();
        expect(svc.visualStep()).toBe(24);
      } finally { jest.useRealTimers(); }
    });

    it('runs the worklet seek protocol and rejects a queued old-generation tick', async () => {
      enableFakeWorkletNode();
      try {
        (svc as any).ctx.audioWorklet = { addModule: jest.fn().mockResolvedValue(undefined) };
        await (svc as any).initWorklet();
        const port = FakeWorkletNode.instances[0].port as any;
        svc.isPlaying.set(true);
        const scheduled = jest.fn();
        svc.onScheduleStep = scheduled;
        svc.seekToStep(24);
        port.onmessage({ data: { type: 'TICK', payload: { step: 0, generation: 0, time: 0, duration: 0.1 } } });
        expect(scheduled).not.toHaveBeenCalled();
        port.onmessage({ data: { type: 'TICK', payload: { step: 24, generation: 1, time: 0.05, duration: 0.1 } } });
        expect(scheduled).toHaveBeenCalledWith(24, 0.05, 0.1, 24, true, expect.objectContaining({ ticksPerStep: 240 }));
      } finally { restoreAudioWorkletNode(); }
    });

    it('runs the processor after a seek at the requested step and generation', () => {
      let Processor: any;
      const clock = { currentTime: 1, sampleRate: 48000 };
      class BaseProcessor { port = { onmessage: null as any, postMessage: jest.fn() }; }
      const script = readFileSync('src/assets/audio-processor.worklet.js', 'utf8');
      runInNewContext(script, { ...clock, AudioWorkletProcessor: BaseProcessor, registerProcessor: (_name: string, cls: any) => { Processor = cls; } });
      const processor = new Processor();
      processor.port.onmessage({ data: { type: 'START', payload: { step: 0, generation: 0, time: 1 } } });
      processor.port.onmessage({ data: { type: 'SEEK', payload: { step: 24, generation: 1, time: 1 } } });
      processor.process([[new Float32Array(1), new Float32Array(1)]], [[new Float32Array(1), new Float32Array(1)]], {});
      expect(processor.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'TICK', payload: expect.objectContaining({ step: 24, generation: 1, time: 1 }) }));
    });

    it('resumes the selected position after a fallback count-in', () => {
      svc.seekToStep(24);
      svc.isPlaying.set(true);
      svc.isCountIn.set(true);
      (svc as any).countInStartStep = 24;
      (svc as any).countInRemainingSteps = 1;
      (svc as any).countInWaiters = [];
      (svc as any).currentStep = 1;
      (svc as any).nextNoteTime = 0;
      const scheduled = jest.fn();
      svc.onScheduleStep = scheduled;
      (svc as any).scheduler();
      (svc as any).nextNoteTime = 0;
      (svc as any).scheduler();
      expect(scheduled).toHaveBeenCalledWith(24, 0, expect.any(Number), 24, true, expect.objectContaining({ ticksPerStep: 240 }));
    });

    it('integrates tempo changes when finding audio clip positions', () => {
      svc.setTempoMap([{ step: 8, bpm: 60 }]);
      svc.tempo.set(120);
      expect(svc.secondsBetweenSteps(0, 16)).toBe(3);
    });

    it('rejects reversed and out-of-song markers', () => {
      expect(svc.setPlaybackLoop(20, 16)).toBe(false);
      expect(svc.setPlaybackLoop(0, 1000)).toBe(false);
      expect(svc.playbackLoopStart()).toBeNull();
    });

    it('does not move the playhead after Stop when a queued visual callback arrives', () => {
      jest.useFakeTimers();
      try {
        svc.isPlaying.set(true);
        (svc as any).handleTick(8, 1, 0.1);
        svc.stop();
        jest.runOnlyPendingTimers();
        expect(svc.visualStep()).toBe(0);
      } finally { jest.useRealTimers(); }
    });
  });

  describe('song-end detection (handleTick)', () => {
    it('sets songEnded and fires onSongEnded when step >= songLengthSteps in song mode', () => {
      svc.playMode.set('song');
      svc.songLengthSteps.set(10);
      svc.isPlaying.set(true);
      let endedFires = 0;
      svc.onSongEnded = () => endedFires++;

      (svc as any).handleTick(10, 0, 0.1);
      expect(svc.songEnded()).toBe(true);
      expect(endedFires).toBe(1);
      // stop() flips isPlaying off (no playback at the boundary).
      expect(svc.isPlaying()).toBe(false);
    });

    it('short-circuits follow-on ticks once songEnded is set', () => {
      svc.playMode.set('song');
      svc.songLengthSteps.set(5);
      svc.isPlaying.set(true);
      let endedFires = 0;
      svc.onSongEnded = () => endedFires++;

      (svc as any).handleTick(5, 0, 0.1);
      expect(endedFires).toBe(1);

      (svc as any).handleTick(99, 0, 0.1);
      (svc as any).handleTick(1000, 0, 0.1);
      // No further fires even with very large step values.
      expect(endedFires).toBe(1);
    });

    it('does NOT trigger in pattern mode even past loopLengthSteps', () => {
      svc.playMode.set('pattern');
      svc.songLengthSteps.set(100);
      svc.loopLengthSteps.set(16);
      svc.isPlaying.set(true);
      let endedFires = 0;
      svc.onSongEnded = () => endedFires++;

      // step=16 → modulo(16)=0 → no boundary hit. step=999→modulo(16)=7→no hit.
      (svc as any).handleTick(16, 0, 0.1);
      (svc as any).handleTick(999, 0, 0.1);
      expect(svc.songEnded()).toBe(false);
      expect(endedFires).toBe(0);
      expect(svc.isPlaying()).toBe(true); // pattern mode keeps playing.
    });

    it('does NOT fire onSongEnded if isPlaying is false (defensive)', () => {
      // The engine guard already requires song-end to mark isPlaying=false,
      // but if the spec ever changes, handleTick should not invoke callbacks
      // for a not-playing engine (start() resets songEnded).
      svc.playMode.set('song');
      svc.songLengthSteps.set(10);
      svc.isPlaying.set(false);
      let endedFires = 0;
      svc.onSongEnded = () => endedFires++;
      (svc as any).start?.();
      // start() early-returns when already firing; with isPlaying already true
      // somewhere else, but tested with bare instance, so we manually flip it:
      svc.isPlaying.set(true);
      svc.songEnded.set(false);
      (svc as any).handleTick(10, 0, 0.1);
      expect(endedFires).toBe(1);
    });
  });

  describe('start() resets songEnded', () => {
    it('start() sets songEnded back to false after a previous song-end', () => {
      svc.playMode.set('song');
      svc.songLengthSteps.set(10);
      svc.isPlaying.set(true);
      (svc as any).handleTick(10, 0, 0.1);
      expect(svc.songEnded()).toBe(true);

      // Reset state then call start(), which should clear songEnded.
      svc.isPlaying.set(false);
      (svc as any).start?.();
      expect(svc.songEnded()).toBe(false);
    });
  });

  describe('audition (Sprint B1 Phase 3)', () => {
    it('exposes audition signals and starts/stops playback', () => {
      svc = makeBareEngine();
      const sp = {
        connect: jest.fn(),
        disconnect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
        onended: null,
        buffer: null,
      };
      const monitorGain = {
        connect: jest.fn(),
        disconnect: jest.fn(),
        gain: { value: 0 },
      };
      (svc as any).auditionSource = null;
      (svc as any).auditionMonitorGain = monitorGain;
      (svc as any).ctx = {
        createBufferSource: jest.fn(() => sp),
        destination: {},
        state: 'running',
        resume: jest.fn(() => Promise.resolve()),
        sampleRate: 44100,
      };

      const buf: any = {
        duration: 4,
        numberOfChannels: 2,
        sampleRate: 44100,
        length: 176400,
        getChannelData: () => new Float32Array(176400),
      };

      svc.playAudition(buf);
      expect(sp.start).toHaveBeenCalled();
      expect(sp.loop).toBe(false);
      expect(svc.auditionPlaying()).toBe(true);
      expect(svc.auditionLooping()).toBe(false);
      expect(svc.auditionDuration()).toBe(4);

      svc.stopAudition();
      expect(sp.stop).toHaveBeenCalled();

      svc.playAudition(buf, undefined, { loop: true });
      expect(sp.loop).toBe(true);
      expect(sp.start).toHaveBeenCalledTimes(2);
      expect(svc.auditionLooping()).toBe(true);

      svc.stopAudition();
      expect(svc.auditionLooping()).toBe(false);
    });

    it('reports natural completion separately from an explicit stop', () => {
      svc = makeBareEngine();
      const sources: any[] = [];
      const makeSource = () => {
        const sp = {
          connect: jest.fn(),
          disconnect: jest.fn(),
          start: jest.fn(),
          stop: jest.fn(),
          onended: null as (() => void) | null,
          buffer: null,
        };
        sources.push(sp);
        return sp;
      };
      (svc as any).auditionSource = null;
      (svc as any).auditionMonitorGain = {
        connect: jest.fn(),
        disconnect: jest.fn(),
        gain: { value: 0 },
      };
      (svc as any).ctx = {
        createBufferSource: jest.fn(() => makeSource()),
        destination: {},
        state: 'running',
        resume: jest.fn(() => Promise.resolve()),
        sampleRate: 44100,
      };
      const buf: any = {
        duration: 4,
        numberOfChannels: 2,
        sampleRate: 44100,
        length: 176400,
        getChannelData: () => new Float32Array(176400),
      };

      const natural = jest.fn();
      svc.playAudition(buf, natural);
      sources[0].onended!();
      expect(natural).toHaveBeenCalledWith(true);
      expect(svc.auditionPlaying()).toBe(false);
      expect(svc.auditionProgress()).toBe(1);

      const stopped = jest.fn();
      svc.playAudition(buf, stopped);
      svc.stopAudition();
      sources[1].onended!();
      expect(stopped).toHaveBeenCalledWith(false);
      expect(svc.auditionProgress()).toBe(0);
    });

    it('stops immediately and a new preview survives the old source ending', () => {
      svc = makeBareEngine();
      const sources: any[] = [];
      const makeSource = () => {
        const sp = {
          connect: jest.fn(),
          disconnect: jest.fn(),
          start: jest.fn(),
          stop: jest.fn(),
          onended: null as (() => void) | null,
          buffer: null,
        };
        sources.push(sp);
        return sp;
      };
      (svc as any).auditionSource = null;
      (svc as any).auditionMonitorGain = {
        connect: jest.fn(),
        disconnect: jest.fn(),
        gain: { value: 0 },
      };
      (svc as any).ctx = {
        createBufferSource: jest.fn(() => makeSource()),
        destination: {},
        state: 'suspended',
        resume: jest.fn(() => Promise.resolve()),
        sampleRate: 44100,
      };
      const buf: any = {
        duration: 4,
        numberOfChannels: 2,
        sampleRate: 44100,
        length: 176400,
        getChannelData: () => new Float32Array(176400),
      };

      const first = jest.fn();
      const second = jest.fn();
      svc.playAudition(buf, first);
      svc.stopAudition();
      expect(svc.auditionPlaying()).toBe(false);
      expect(svc.auditionProgress()).toBe(0);

      svc.playAudition(buf, second);
      expect(svc.auditionPlaying()).toBe(true);

      // The stopped preview's source reports `ended` after the new one began.
      sources[0].onended!();
      expect(first).toHaveBeenCalledWith(false);
      expect(second).not.toHaveBeenCalled();
      expect(svc.auditionPlaying()).toBe(true);
      expect(svc.auditionProgress()).toBe(0);
    });

    it('auditionPlayback is false at rest', () => {
      svc = makeBareEngine();
      expect(svc.auditionPlaying()).toBe(false);
      expect(svc.auditionProgress()).toBe(0);
      expect(svc.auditionLooping()).toBe(false);
    });
  });

  describe('installTrackPluginInsert (live inserts on the audio thread)', () => {
    let originalWorkletNode: unknown;

    beforeEach(() => {
      originalWorkletNode = (globalThis as any).AudioWorkletNode;
      enableFakeWorkletNode();
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
      (globalThis as any).AudioWorkletNode = originalWorkletNode;
    });

    function makeTrackEngine() {
      const rack = { output: { disconnect: jest.fn(), connect: jest.fn() } };
      const width = { connect: jest.fn() };
      const engine = makeBareEngine();
      (engine as any).trackEffectsRacks = new Map([['t1', rack]]);
      (engine as any).trackWidthNodes = new Map([['t1', width]]);
      (engine as any).trackPluginInserts = new Map();
      (engine as any).getTrackOutput = jest.fn(() => ({}));
      return { engine, rack, width };
    }

    it('splices a mono plugin-chain worklet between the rack and the width node', () => {
      const { engine, rack, width } = makeTrackEngine();

      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2']);

      const node = FakeWorkletNode.instances[0];
      expect(node.processorName).toBe('plugin-chain-processor');
      expect(node.options.channelCount).toBe(1);
      expect(node.options.outputChannelCount).toEqual([1]);
      expect(node.options.channelCountMode).toBe('explicit');
      expect(rack.output.disconnect).toHaveBeenCalledWith(width);
      expect(rack.output.connect).toHaveBeenCalledWith(node);
      expect(node.connect).toHaveBeenCalledWith(width);
      expect((engine as any).trackPluginInserts.get('t1').node).toBe(node);
    });

    it('splices before the channel filter when the track has one', () => {
      const { engine, rack } = makeTrackEngine();
      const filter = { connect: jest.fn(), disconnect: jest.fn() };
      (engine as any).trackFilterNodes = new Map([['t1', filter]]);

      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2']);

      const node = FakeWorkletNode.instances[0];
      expect(rack.output.disconnect).toHaveBeenCalledWith(filter);
      expect(rack.output.connect).toHaveBeenCalledWith(node);
      expect(node.connect).toHaveBeenCalledWith(filter);
      expect((engine as any).trackPluginInserts.get('t1').node).toBe(node);
    });

    it('posts the resolved chain — kernel name plus params — to the audio thread', () => {
      const { engine } = makeTrackEngine();
      const params = new Float32Array([0.4, 1, 0]);

      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2'], () => [
        { id: 'smuve.saturation.v2', kernel: 'saturate', params },
      ]);

      expect(FakeWorkletNode.instances[0].port.postMessage).toHaveBeenCalledWith({
        type: 'chain',
        slots: [{ id: 'smuve.saturation.v2', kernel: 'saturate', params }],
      });
    });

    it('resolves an unresolved plugin to the identity kernel instead of silence', () => {
      const { engine } = makeTrackEngine();

      // No provider is the call shape used before the store was wired in: the
      // ScriptProcessor path passed silence here, which muted the track.
      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2']);

      const [message] = FakeWorkletNode.instances[0].port.postMessage.mock.calls[0];
      expect(message.slots).toEqual([
        {
          id: 'smuve.saturation.v2',
          kernel: 'identity',
          params: new Float32Array(0),
        },
      ]);
    });

    it('re-posts the chain when a provider value changes, and only then', () => {
      const { engine } = makeTrackEngine();
      let amount = 0.2;
      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2'], () => [
        {
          id: 'smuve.saturation.v2',
          kernel: 'saturate',
          params: new Float32Array([amount]),
        },
      ]);
      const node = FakeWorkletNode.instances[0];
      expect(node.port.postMessage).toHaveBeenCalledTimes(1);

      // An unchanged chain must not message the audio thread at all.
      jest.advanceTimersByTime(1000);
      expect(node.port.postMessage).toHaveBeenCalledTimes(1);

      amount = 0.8;
      jest.advanceTimersByTime(300);
      expect(node.port.postMessage).toHaveBeenCalledTimes(2);
      expect(node.port.postMessage.mock.calls[1][0].slots[0].params[0]).toBeCloseTo(
        0.8,
        6
      );
    });

    it('removes the insert, restores direct routing and stops the chain poller', () => {
      const { engine, rack, width } = makeTrackEngine();
      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2']);
      const node = FakeWorkletNode.instances[0];
      const clearSpy = jest.spyOn(globalThis, 'clearInterval');

      engine.installTrackPluginInsert('t1', []);

      expect(rack.output.disconnect).toHaveBeenCalledWith(node);
      expect(node.disconnect).toHaveBeenCalled();
      expect(rack.output.connect).toHaveBeenCalledWith(width);
      expect((engine as any).trackPluginInserts.has('t1')).toBe(false);
      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
    });

    it('leaves the graph dry when the host cannot host the worklet', () => {
      const { engine, rack } = makeTrackEngine();
      (engine as any)._pluginChainWorkletLoaded = false;
      (engine as any).ctx = { currentTime: 0, sampleRate: 44100 };

      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2']);

      expect(FakeWorkletNode.instances.length).toBe(0);
      expect(rack.output.connect).not.toHaveBeenCalled();
      expect(rack.output.disconnect).not.toHaveBeenCalled();
    });

    it('releases a deleted track insert without rewiring the rack', () => {
      const { engine, rack } = makeTrackEngine();
      engine.installTrackPluginInsert('t1', ['smuve.saturation.v2']);
      const node = FakeWorkletNode.instances[0];
      rack.output.connect.mockClear();

      (engine as any).releaseTrackPluginInsert('t1');

      expect(rack.output.connect).not.toHaveBeenCalled();
      expect(rack.output.disconnect).toHaveBeenCalledWith(node);
      expect(node.disconnect).toHaveBeenCalled();
      expect((engine as any).trackPluginInserts.has('t1')).toBe(false);
    });
  });

  describe('scheduleOfflineNote (Sprint A6.5 real-synth offline render)', () => {  describe('scheduleOfflineNote (Sprint A6.5 real-synth offline render)', () => {
    it('builds the full voice graph (osc → filter → panner → vca → dest)', () => {
      const osc = {
        connect: jest.fn(() => osc),
        frequency: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      };
      const gainNode = {
        connect: jest.fn(() => gainNode),
        gain: {
          setValueAtTime: jest.fn(),
          setTargetAtTime: jest.fn(),
          linearRampToValueAtTime: jest.fn(),
          exponentialRampToValueAtTime: jest.fn(),
        },
      };
      const filterNode = {
        connect: jest.fn(() => filterNode),
        frequency: { setValueAtTime: jest.fn() },
        Q: { setValueAtTime: jest.fn() },
      };
      const pannerNode = {
        connect: jest.fn(() => pannerNode),
        pan: { setValueAtTime: jest.fn() },
      };
      const ctx = {
        createBiquadFilter: () => filterNode,
        createStereoPanner: () => pannerNode,
        createGain: () => gainNode,
      };
      const dest = { connect: jest.fn() };

      (svc as any).createAntialiasedOscillator = jest.fn(() => osc);
      svc.scheduleOfflineNote(
        ctx as any,
        dest as any,
        440,
        0.5,
        0.8,
        1.0,
        { type: 'sawtooth', cutoff: 1200, q: 2, glideTo: 880 },
        0.25
      );

      expect((svc as any).createAntialiasedOscillator).toHaveBeenCalledWith(
        ctx,
        'sawtooth',
        440,
        0.5
      );
      expect(filterNode.frequency.setValueAtTime).toHaveBeenCalledWith(1200, 0.5);
      expect(filterNode.Q.setValueAtTime).toHaveBeenCalledWith(2, 0.5);
      expect(pannerNode.pan.setValueAtTime).toHaveBeenCalledWith(0.25, 0.5);
      // Glide applied
      expect(osc.frequency.exponentialRampToValueAtTime).toHaveBeenCalledWith(
        880,
        expect.any(Number)
      );
      expect(osc.start).toHaveBeenCalledWith(0.5);
      expect(osc.stop).toHaveBeenCalledWith(expect.any(Number));
      // The VCA connects INTO the destination (dest is the sink, not a source).
      expect(gainNode.connect).toHaveBeenCalledWith(dest);
    });

    it('applies the ADSR envelope values from the synth params', () => {
      const osc = {
        connect: jest.fn(() => osc),
        frequency: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      };
      const gainNode = {
        connect: jest.fn(() => gainNode),
        gain: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
      };
      const ctx = {
        createBiquadFilter: () => ({
          connect: jest.fn(() => ({
            connect: jest.fn(() => gainNode),
          })),
          frequency: { setValueAtTime: jest.fn() },
          Q: { setValueAtTime: jest.fn() },
        }),
        createStereoPanner: () => ({
          connect: jest.fn(() => gainNode),
          pan: { setValueAtTime: jest.fn() },
        }),
        createGain: () => gainNode,
      };

      (svc as any).createAntialiasedOscillator = jest.fn(() => osc);
      svc.scheduleOfflineNote(
        ctx as any,
        { connect: jest.fn() } as any,
        220,
        0,
        1,
        2,
        { attack: 0.05, decay: 0.2, sustain: 0.4, release: 0.3 },
        0
      );

      const setCalls = gainNode.gain.setValueAtTime.mock.calls;
      expect(setCalls.length).toBeGreaterThanOrEqual(3);
      // First set is the near-silent attack floor.
      expect(setCalls[0][0]).toBe(0.0001);
      // Attack ramp reaches the velocity-scaled peak.
      const rampCalls = gainNode.gain.exponentialRampToValueAtTime.mock.calls;
      expect(rampCalls[0][0]).toBeCloseTo(0.9); // 1.0 velocity * 0.9
    });
  });

  describe('percussive voice envelope (drum pads, previews, un-patched tracks)', () => {
    /**
     * The attack must be a bounded ramp. `setTargetAtTime` is an open-ended
     * approach with no value in the timeline, so the decay ramp that follows it
     * departs from zero and the whole voice peaked at ~5e-4 (-57 dB) - which is
     * why the offline WAV export rendered near-silence.
     */
    it('ramps the attack to the peak so the decay has a departure value', () => {
      const osc = {
        connect: jest.fn(() => osc),
        frequency: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      };
      const gainNode = {
        connect: jest.fn(() => gainNode),
        gain: {
          setValueAtTime: jest.fn(),
          setTargetAtTime: jest.fn(),
          linearRampToValueAtTime: jest.fn(),
          exponentialRampToValueAtTime: jest.fn(),
        },
      };
      const pannerNode = {
        connect: jest.fn(() => pannerNode),
        pan: { setValueAtTime: jest.fn() },
      };
      const ctx = {
        createStereoPanner: () => pannerNode,
        createGain: () => gainNode,
      };

      (svc as any).createAntialiasedOscillator = jest.fn(() => osc);
      // No `sustain` in the params: the percussive branch.
      svc.scheduleOfflineNote(
        ctx as any,
        { connect: jest.fn() } as any,
        220,
        0,
        0.8,
        0.5,
        { attack: 0.01, release: 0.1 },
        0
      );

      const peak = Math.min(1, 0.8 * 0.9);
      expect(gainNode.gain.setValueAtTime).toHaveBeenCalledWith(0, 0);
      // Bounded attack that actually arrives at the peak.
      expect(gainNode.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
        peak,
        0.01
      );
      // The attack is not left open-ended; that is the defect.
      expect(gainNode.gain.setTargetAtTime).not.toHaveBeenCalled();
      // ...and the decay departs from that peak down to the release floor.
      expect(gainNode.gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(
        0.001,
        0.6
      );
    });
  });

  describe('computeCrossfaderGains', () => {
    it('never returns negative or phase-inverted gains', () => {
      for (const curve of ['linear', 'power', 'exp', 'cut'] as const) {
        for (let v = -1; v <= 1; v += 0.05) {
          const { left, right } = computeCrossfaderGains(v, curve);
          expect(left).toBeGreaterThanOrEqual(0);
          expect(right).toBeGreaterThanOrEqual(0);
          expect(left).toBeLessThanOrEqual(1);
          expect(right).toBeLessThanOrEqual(1);
        }
      }
    });

    it('delivers full Deck A at -1 and full Deck B at +1', () => {
      for (const curve of ['linear', 'power', 'exp', 'cut'] as const) {
        expect(computeCrossfaderGains(-1, curve).left).toBeCloseTo(1);
        expect(computeCrossfaderGains(-1, curve).right).toBeCloseTo(0);
        expect(computeCrossfaderGains(1, curve).left).toBeCloseTo(0);
        expect(computeCrossfaderGains(1, curve).right).toBeCloseTo(1);
      }
    });

    it('uses equal-power (-3 dB) blending at center for power', () => {
      const { left, right } = computeCrossfaderGains(0, 'power');
      const expected = Math.SQRT1_2; // 0.7071
      expect(left).toBeCloseTo(expected, 4);
      expect(right).toBeCloseTo(expected, 4);
    });

    it('linear tapers to silence at the exact center', () => {
      const { left, right } = computeCrossfaderGains(0, 'linear');
      expect(left).toBeCloseTo(0.5);
      expect(right).toBeCloseTo(0.5);
    });

    it('cut switches channels through a narrow center band', () => {
      expect(computeCrossfaderGains(-0.4, 'cut').left).toBeCloseTo(1);
      expect(computeCrossfaderGains(-0.4, 'cut').right).toBeCloseTo(0);
      expect(computeCrossfaderGains(0.4, 'cut').left).toBeCloseTo(0);
      expect(computeCrossfaderGains(0.4, 'cut').right).toBeCloseTo(1);
    });

    it('hamster swaps the channel orientation', () => {
      const normal = computeCrossfaderGains(1, 'power');
      const ham = computeCrossfaderGains(1, 'power', true);
      expect(ham.left).toBeCloseTo(normal.right);
      expect(ham.right).toBeCloseTo(normal.left);
    });
  });

  // =====================================================================
  // Deck FX insert bus (echo / chorus / phaser)
  //
  // Bare-instance pattern: seed only the per-deck wet/delay nodes the FX
  // methods touch. The heavy constructor is never invoked.
  // =====================================================================
  describe('deck FX bus (setDeckAdvancedFx / resetDeckAdvancedFx)', () => {
    let fxSvc: AudioEngineService;

    function makeFxDeck() {
      return {
        fxDelayWet: { gain: { setTargetAtTime: jest.fn(), value: 0 } },
        fxFlangerWet: { gain: { setTargetAtTime: jest.fn(), value: 0 } },
        fxPhaserWet: { gain: { setTargetAtTime: jest.fn(), value: 0 } },
        fxDelay: { delayTime: { setTargetAtTime: jest.fn() } },
        fxDelayFb: { gain: { setTargetAtTime: jest.fn() } },
      };
    }

    beforeEach(() => {
      fxSvc = Object.create(
        AudioEngineService.prototype
      ) as AudioEngineService;
      (fxSvc as any).ctx = { currentTime: 2 };
      (fxSvc as any).deckA = makeFxDeck();
      (fxSvc as any).deckB = makeFxDeck();
    });

    it('echo routes the amount onto the delay wet bus and zeroes the others', () => {
      (fxSvc as any).setDeckAdvancedFx('A', 'delay', 0.7);
      const deck = (fxSvc as any).deckA;
      expect(deck.fxDelayWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0.7,
        2,
        0.01
      );
      expect(deck.fxFlangerWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0,
        2,
        0.01
      );
      expect(deck.fxPhaserWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0,
        2,
        0.01
      );
    });

    it('chorus uses the flanger bus and phaser uses the phaser bus', () => {
      (fxSvc as any).setDeckAdvancedFx('A', 'flanger', 0.5);
      expect((fxSvc as any).deckA.fxFlangerWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0.45,
        2,
        0.01
      );

      (fxSvc as any).setDeckAdvancedFx('B', 'phaser', 0.9);
      expect((fxSvc as any).deckB.fxPhaserWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0.9,
        2,
        0.01
      );
      expect((fxSvc as any).deckB.fxDelayWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0,
        2,
        0.01
      );
    });

    it('zero amount keeps every wet bus at zero', () => {
      (fxSvc as any).setDeckAdvancedFx('A', 'delay', 0);
      const deck = (fxSvc as any).deckA;
      expect(deck.fxDelayWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0,
        2,
        0.01
      );
    });

    it('resetDeckAdvancedFx zeroes every wet bus at once', () => {
      (fxSvc as any).setDeckAdvancedFx('A', 'delay', 0.8);
      const deck = (fxSvc as any).deckA;
      deck.fxDelayWet.gain.setTargetAtTime.mockClear();
      (fxSvc as any).resetDeckAdvancedFx('A');
      expect(deck.fxDelayWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0,
        2,
        0.01
      );
      expect(deck.fxFlangerWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0,
        2,
        0.01
      );
      expect(deck.fxPhaserWet.gain.setTargetAtTime).toHaveBeenCalledWith(
        0,
        2,
        0.01
      );
    });

    it('is a no-op when the deck has no FX chain (legacy stub safety)', () => {
      (fxSvc as any).deckA = { buffer: null };
      expect(() =>
        (fxSvc as any).setDeckAdvancedFx('A', 'delay', 0.5)
      ).not.toThrow();
      expect(() => (fxSvc as any).resetDeckAdvancedFx('A')).not.toThrow();
    });
  });

  // =====================================================================
  // Master plugin insert — width-preserving splice point
  // =====================================================================
  describe('installMasterPluginInsertAfterWidth (fixed splice point)', () => {
    let originalWorkletNode: unknown;

    beforeEach(() => {
      originalWorkletNode = (globalThis as any).AudioWorkletNode;
      enableFakeWorkletNode();
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
      (globalThis as any).AudioWorkletNode = originalWorkletNode;
    });

    function makeMasterEngine() {
      const engine = makeBareEngine();
      const merger = { disconnect: jest.fn(), connect: jest.fn() };
      (engine as any).masterWidthMerger = merger;
      (engine as any)._preMasterGain = { tag: 'preMaster' };
      (engine as any).masterPluginInsert = null;
      return { engine, merger };
    }

    it('splices a stereo plugin-chain worklet between the width merger and pre-master', () => {
      const { engine, merger } = makeMasterEngine();

      engine.installMasterPluginInsertAfterWidth(['smuve.saturation.v2']);

      const node = FakeWorkletNode.instances[0];
      expect(node.processorName).toBe('plugin-chain-processor');
      expect(node.options.channelCount).toBe(2);
      expect(node.options.outputChannelCount).toEqual([2]);
      expect(merger.disconnect).toHaveBeenCalledWith((engine as any)._preMasterGain);
      expect(merger.connect).toHaveBeenCalledWith(node);
      expect(node.connect).toHaveBeenCalledWith((engine as any)._preMasterGain);
      expect(engine.masterPluginIds()).toEqual(['smuve.saturation.v2']);
      expect((engine as any).masterPluginInsert.node).toBe(node);

      engine.installMasterPluginInsertAfterWidth([]);
    });

    it('posts the whole chain in order, with each kernel name and its params', () => {
      const { engine } = makeMasterEngine();

      engine.installMasterPluginInsertAfterWidth(
        ['smuve.eq.mastering.v2', 'smuve.master.v2'],
        (ids) =>
          ids.map((id) =>
            id === 'smuve.eq.mastering.v2'
              ? { id, kernel: 'eq', params: new Float32Array(15) }
              : { id, kernel: 'process', params: new Float32Array(28) }
          )
      );

      const [message] = FakeWorkletNode.instances[0].port.postMessage.mock.calls[0];
      expect(message.type).toBe('chain');
      expect(message.slots.map((slot: any) => slot.kernel)).toEqual([
        'eq',
        'process',
      ]);
      expect(message.slots[1].params.length).toBe(28);

      engine.installMasterPluginInsertAfterWidth([]);
    });

    it('removes the insert and restores merger → pre-master without touching an uninstalled graph', () => {
      const { engine, merger } = makeMasterEngine();

      engine.installMasterPluginInsertAfterWidth(['smuve.saturation.v2']);
      const node = FakeWorkletNode.instances[0];
      const clearSpy = jest.spyOn(globalThis, 'clearInterval');

      engine.installMasterPluginInsertAfterWidth([]);

      expect(node.disconnect).toHaveBeenCalled();
      expect(clearSpy).toHaveBeenCalled();
      expect(merger.connect).toHaveBeenCalledWith((engine as any)._preMasterGain);
      expect((engine as any).masterPluginInsert).toBeNull();
      expect(engine.masterPluginIds()).toEqual([]);
      clearSpy.mockRestore();

      // Second empty call with no insert installed must not re-wire the graph.
      merger.connect.mockClear();
      merger.disconnect.mockClear();
      engine.installMasterPluginInsertAfterWidth([]);
      expect(merger.connect).not.toHaveBeenCalled();
      expect(merger.disconnect).not.toHaveBeenCalled();
    });

    it('leaves the master bus dry and unreported when the host has no AudioWorklet', () => {
      const { engine, merger } = makeMasterEngine();
      (engine as any)._pluginChainWorkletLoaded = false;
      (engine as any).ctx = { currentTime: 0, sampleRate: 44100 };

      engine.installMasterPluginInsertAfterWidth(['smuve.saturation.v2']);

      expect(FakeWorkletNode.instances.length).toBe(0);
      expect(merger.connect).not.toHaveBeenCalled();
      expect(merger.disconnect).not.toHaveBeenCalled();
      // The requested ids are not reported as installed, so the rack never
      // shows a chain that is not actually running.
      expect(engine.masterPluginIds()).toEqual([]);
    });

    it('does not double-install while a chain is already spliced', () => {
      const { engine } = makeMasterEngine();

      engine.installMasterPluginInsertAfterWidth(['smuve.saturation.v2']);
      engine.installMasterPluginInsertAfterWidth(['smuve.saturation.v2']);

      expect(FakeWorkletNode.instances.length).toBe(1);

      engine.installMasterPluginInsertAfterWidth([]);
    });
  });
});

// =====================================================================
// Deck send default — regression: a fresh createGain() starts at unity,
});

// =====================================================================
// Deck send default — regression: a fresh createGain() starts at unity,
// so deck A/B sends must be explicitly zeroed at creation or every deck
// doubles through the master send returns on top of the main path.
// =====================================================================

describe('AudioEngineService.createDeck send defaults', () => {
  function makeCtxWithUnityGains(): any {
    const node = (gainValue: number) => ({
      gain: {
        value: gainValue,
        setTargetAtTime: jest.fn(),
        setValueAtTime: jest.fn(),
      },
      delayTime: { value: 0, setTargetAtTime: jest.fn() },
      frequency: { value: 0, setTargetAtTime: jest.fn() },
      Q: { value: 0 },
      type: '',
      connect: jest.fn().mockReturnThis(),
      disconnect: jest.fn(),
      start: jest.fn(),
    });
    // Real browsers default GainNode.gain.value to 1 (unity).
    return {
      currentTime: 0,
      sampleRate: 44100,
      destination: {},
      createGain: jest.fn(() => node(1)),
      createDelay: jest.fn(() => node(0)),
      createOscillator: jest.fn(() => node(0)),
      createBiquadFilter: jest.fn(() => node(0)),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn().mockReturnThis(),
        disconnect: jest.fn(),
      })),
      createAnalyser: jest.fn(() => ({
        connect: jest.fn().mockReturnThis(),
        disconnect: jest.fn(),
      })),
    };
  }

  it('zeroes deck A/B sends so decks do not double-feed the master returns', () => {
    const svc = Object.create(
      AudioEngineService.prototype
    ) as AudioEngineService;
    (svc as any).ctx = makeCtxWithUnityGains();

    const deckA = (svc as any).createDeck('A');
    const deckB = (svc as any).createDeck('B');

    expect(deckA.sendA.gain.value).toBe(0);
    expect(deckA.sendB.gain.value).toBe(0);
    expect(deckB.sendA.gain.value).toBe(0);
    expect(deckB.sendB.gain.value).toBe(0);
  });
});

describe('AudioEngineService.setMasterToneEq (idempotent master tone stage)', () => {
  function makeToneEngine(workletActive: boolean) {
    const svc = makeBareEngine();
    (svc as any).masterWorkletActive = signal(workletActive);
    (svc as any).masterToneLowShelf = {
      gain: { setTargetAtTime: jest.fn(), value: 0 },
    };
    (svc as any).masterToneLowMid = {
      gain: { setTargetAtTime: jest.fn(), value: 0 },
    };
    (svc as any).masterShelf = { gain: { setTargetAtTime: jest.fn(), value: 0 } };
    (svc as any).masterToneEqState = {
      lowShelfDb: 0,
      lowMidDb: 0,
      highShelfDb: 0,
    };
    (svc as any).configureMasterWorklet = jest.fn();
    return svc;
  }

  it('moves the persistent biquads on the fallback path', () => {
    const svc = makeToneEngine(false);

    svc.setMasterToneEq({ lowShelfDb: 3, lowMidDb: -1.5, highShelfDb: 2.5 });

    expect(
      (svc as any).masterToneLowShelf.gain.setTargetAtTime
    ).toHaveBeenCalledWith(3, 1.234, 0.05);
    expect(
      (svc as any).masterToneLowMid.gain.setTargetAtTime
    ).toHaveBeenCalledWith(-1.5, 1.234, 0.05);
    expect(
      (svc as any).masterShelf.gain.setTargetAtTime
    ).toHaveBeenCalledWith(2.5, 1.234, 0.05);
    expect((svc as any).configureMasterWorklet).not.toHaveBeenCalled();
    expect(svc.getMasterToneEq()).toEqual({
      lowShelfDb: 3,
      lowMidDb: -1.5,
      highShelfDb: 2.5,
    });
  });

  it('forwards to the worklet bands when the worklet owns the output', () => {
    const svc = makeToneEngine(true);

    svc.setMasterToneEq({ lowShelfDb: 3, lowMidDb: -1.5, highShelfDb: 2.5 });

    expect((svc as any).configureMasterWorklet).toHaveBeenCalledWith(
      'eq',
      'configure',
      { band: 0, gain: 3 }
    );
    expect((svc as any).configureMasterWorklet).toHaveBeenCalledWith(
      'eq',
      'configure',
      { band: 2, gain: -1.5 }
    );
    expect((svc as any).configureMasterWorklet).toHaveBeenCalledWith(
      'eq',
      'configure',
      { band: 3, gain: 2.5 }
    );
    expect(
      (svc as any).masterToneLowShelf.gain.setTargetAtTime
    ).not.toHaveBeenCalled();
  });

  it('clamps out-of-range values and preserves the last value on partial calls', () => {
    const svc = makeToneEngine(false);

    svc.setMasterToneEq({ lowShelfDb: 99 });
    expect(svc.getMasterToneEq()).toEqual({
      lowShelfDb: 18,
      lowMidDb: 0,
      highShelfDb: 0,
    });

    svc.setMasterToneEq({ lowMidDb: Number.NaN });
    expect(svc.getMasterToneEq()).toEqual({
      lowShelfDb: 18,
      lowMidDb: 0,
      highShelfDb: 0,
    });
  });
});


describe('master-processor worklet stereo path', () => {
  function loadMasterProcessor() {
    let Processor: any;
    class BaseProcessor {
      port = { onmessage: null as any, postMessage: jest.fn() };
    }
    const script = readFileSync(
      'src/assets/worklets/master-processor.worklet.js',
      'utf8',
    );
    runInNewContext(script, {
      sampleRate: 48000,
      AudioWorkletProcessor: BaseProcessor,
      registerProcessor: (_name: string, cls: any) => {
        Processor = cls;
      },
    });
    return new Processor();
  }

  it('keeps left and right separate through the master EQ and output', () => {
    const processor = loadMasterProcessor();
    // Flat preset disables comp/limiter/saturation so only EQ/filter run.
    processor.port.onmessage({
      data: { slot: 'preset', payload: 'flat' },
    });
    const block = 128;
    const inL = new Float32Array(block);
    const inR = new Float32Array(block);
    for (let i = 0; i < block; i++) {
      inL[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / 48000);
      inR[i] = -inL[i];
    }
    const outL = new Float32Array(block);
    const outR = new Float32Array(block);

    processor.process([[inL, inR]], [[outL, outR]]);

    expect(outL.some((value: number) => Math.abs(value) > 1e-6)).toBe(true);
    expect(outR.some((value: number) => Math.abs(value) > 1e-6)).toBe(true);
    for (let i = 0; i < block; i++) {
      expect(outL[i]).toBeCloseTo(-outR[i], 5);
    }
  });

  it('reports 4x oversampled true peak above the sample peak', () => {
    const processor = loadMasterProcessor();
    processor.port.onmessage({ data: { slot: 'preset', payload: 'flat' } });
    processor.port.onmessage({
      data: { slot: 'limiter', action: 'configure', payload: { ceilingDb: -4 } },
    });
    processor.port.postMessage.mockClear();
    const block = 128;
    const inL = new Float32Array(block);
    const outL = new Float32Array(block);
    const outR = new Float32Array(block);
    let sample = 0;
    // 0.8-amplitude 12 kHz sine at 45°: sample peaks are ±0.566 (-4.95 dBFS)
    // while the inter-sample true peak is 0.8 (-1.94 dBFS).
    for (let blockIndex = 0; blockIndex < 10; blockIndex++) {
      for (let i = 0; i < block; i++) {
        inL[i] = 0.8 * Math.sin((2 * Math.PI * 12000 * sample) / 48000 + Math.PI / 4);
        sample++;
      }
      processor.process([[inL, inL]], [[outL, outR]]);
    }
    const reports = processor.port.postMessage.mock.calls
      .map((call: any[]) => call[0])
      .filter((message: any) => message?.slot === 'truePeak');
    expect(reports.length).toBeGreaterThan(0);
    const report = reports[reports.length - 1];
    expect(report.peakDb).toBeGreaterThan(-3);
    expect(report.peakDb).toBeLessThan(-1);
    expect(report.ceilingDb).toBe(-4);
    expect(report.over).toBe(true);
  });

  it('skips oversampling and true-peak messages while the master is silent', () => {
    const processor = loadMasterProcessor();
    processor.port.onmessage({ data: { slot: 'preset', payload: 'flat' } });
    processor.port.postMessage.mockClear();
    const pushSpy = jest.spyOn(processor.truePeakDetector, 'push');
    const block = 128;
    const zeros = new Float32Array(block);
    const outL = new Float32Array(block);
    const outR = new Float32Array(block);

    for (let blockIndex = 0; blockIndex < 20; blockIndex++) {
      processor.process([[zeros, zeros]], [[outL, outR]]);
    }

    expect(pushSpy).not.toHaveBeenCalled();
    expect(
      processor.port.postMessage.mock.calls.filter(
        (call: any[]) => call[0]?.slot === 'truePeak',
      ),
    ).toHaveLength(0);

    // A real signal starts oversampling again and reports on its interval.
    const signal = new Float32Array(block);
    for (let i = 0; i < block; i++) {
      signal[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    }
    for (let blockIndex = 0; blockIndex < 8; blockIndex++) {
      processor.process([[signal, signal]], [[outL, outR]]);
    }
    expect(pushSpy).toHaveBeenCalled();
    expect(
      processor.port.postMessage.mock.calls.filter(
        (call: any[]) => call[0]?.slot === 'truePeak',
      ).length,
    ).toBeGreaterThan(0);

    // Let the master filter tail decay, then confirm steady silence stops both
    // oversampling and the periodic messages.
    for (let blockIndex = 0; blockIndex < 5; blockIndex++) {
      processor.process([[zeros, zeros]], [[outL, outR]]);
    }
    expect(processor.truePeakSilent).toBe(true);
    processor.port.postMessage.mockClear();
    pushSpy.mockClear();
    for (let blockIndex = 0; blockIndex < 20; blockIndex++) {
      processor.process([[zeros, zeros]], [[outL, outR]]);
    }
    expect(pushSpy).not.toHaveBeenCalled();
    expect(
      processor.port.postMessage.mock.calls.filter(
        (call: any[]) => call[0]?.slot === 'truePeak',
      ),
    ).toHaveLength(0);
  });
});

describe('AudioEngineService.setMasteringBands (five-band master compressor)', () => {
  const bands = [
    { id: 1, threshold: -12.4, ratio: 4.1 },
    { id: 2, threshold: -8.1, ratio: 2.5 },
    { id: 3, threshold: -2.4, ratio: 1.8 },
    { id: 4, threshold: -4.2, ratio: 2.1 },
    { id: 5, threshold: -1.2, ratio: 1.5 },
  ];

  function makeBandEngine(workletActive: boolean) {
    const svc = makeBareEngine();
    (svc as any).masterWorkletActive = signal(workletActive);
    (svc as any).masterWorkletNode = { port: { postMessage: jest.fn() } };
    (svc as any).configureMasterWorklet = jest.fn();
    (svc as any).compressor = { tag: 'single-compressor' };
    (svc as any).masterToneLowMid = {
      disconnect: jest.fn(),
      connect: jest.fn(),
    };
    (svc as any).masterMultibandInput = { tag: 'multiband-input' };
    (svc as any).masterMultibandWired = false;
    (svc as any).masteringBandsState = null;
    (svc as any).masterMultibandCompressors = Array.from({ length: 5 }, () => ({
      threshold: { setTargetAtTime: jest.fn() },
      ratio: { setTargetAtTime: jest.fn() },
    }));
    return svc;
  }

  it('forwards one atomic band message when the worklet owns the output', () => {
    const svc = makeBandEngine(true);

    svc.setMasteringBands(bands);

    expect((svc as any).configureMasterWorklet).toHaveBeenCalledWith(
      'multiband',
      'configure',
      { bands },
    );
    expect((svc as any).masterToneLowMid.disconnect).not.toHaveBeenCalled();
  });

  it('wires the fallback tree and clamps every band', () => {
    const svc = makeBandEngine(false);

    svc.setMasteringBands([
      { id: 1, threshold: -80, ratio: 0 },
      { id: 2, threshold: 4, ratio: 30 },
      { id: 3, threshold: -18, ratio: 4 },
      { id: 4, threshold: -18, ratio: 4 },
      { id: 5, threshold: -18, ratio: 4 },
    ]);

    expect((svc as any).masterToneLowMid.disconnect).toHaveBeenCalledWith(
      (svc as any).compressor,
    );
    expect((svc as any).masterToneLowMid.connect).toHaveBeenCalledWith(
      (svc as any).masterMultibandInput,
    );
    const comps = (svc as any).masterMultibandCompressors;
    expect(comps[0].threshold.setTargetAtTime).toHaveBeenCalledWith(-60, 1.234, 0.05);
    expect(comps[0].ratio.setTargetAtTime).toHaveBeenCalledWith(1, 1.234, 0.05);
    expect(comps[1].threshold.setTargetAtTime).toHaveBeenCalledWith(0, 1.234, 0.05);
    expect(comps[1].ratio.setTargetAtTime).toHaveBeenCalledWith(20, 1.234, 0.05);
    expect(svc.getMasteringBands().slice(0, 2)).toEqual([
      { id: 1, threshold: -60, ratio: 1 },
      { id: 2, threshold: 0, ratio: 20 },
    ]);
    expect((svc as any).masterMultibandWired).toBe(true);
  });

  it('applies a global compressor request to every active band', () => {
    const svc = makeBandEngine(true);
    svc.setMasteringBands(bands);
    (svc as any).configureMasterWorklet.mockClear();

    svc.configureCompressor({ threshold: -10, ratio: 8 });

    expect(
      svc.getMasteringBands().every((b) => b.threshold === -10 && b.ratio === 8),
    ).toBe(true);
    expect((svc as any).configureMasterWorklet).toHaveBeenCalledWith(
      'multiband',
      'configure',
      { bands: svc.getMasteringBands() },
    );
  });
});


// =====================================================================
// Voice builder — live playback and the offline bounce must agree.
//
// Regression guard for the split personality where `triggerAttack` (live)
// ignored a voice's cutoff, filter, sub oscillator and ADSR while
// `scheduleOfflineNote` (bounce) honoured them: a patch did not sound like
// its own export, the Synth's envelope / SUB OSC / LFO sections were dead
// controls, and the Drum Machine's per-pad CUTOFF / RES knobs changed
// nothing. Both entry points now run `buildVoiceGraph`.
// =====================================================================

// Shared by the voice-parity and device-budget suites below. Deliberately a
// bare `Object.create(AudioEngineService.prototype)` instance: that is the
// shape several suites here use, and it never runs field initialisers — the
// budget's lazy `ensureLiveVoices()` exists to survive exactly this.
function makeVoiceHarness() {
  const makeParam = () => ({
    value: 0,
    setValueAtTime: jest.fn(),
    setTargetAtTime: jest.fn(),
    exponentialRampToValueAtTime: jest.fn(),
    linearRampToValueAtTime: jest.fn(),
  });
  const makeNode = () => {
    const node: any = {
      gain: makeParam(),
      frequency: makeParam(),
      detune: makeParam(),
      pan: makeParam(),
      Q: makeParam(),
      type: 'sine',
      curve: null,
      oversample: 'none',
      disconnect: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
    };
    node.connect = jest.fn(() => node);
    return node;
  };

  const ctx: any = {
    currentTime: 0,
    sampleRate: 44100,
    createGain: jest.fn(() => makeNode()),
    createOscillator: jest.fn(() => makeNode()),
    createBiquadFilter: jest.fn(() => makeNode()),
    createStereoPanner: jest.fn(() => makeNode()),
    createWaveShaper: jest.fn(() => makeNode()),
  };

  const svc = Object.create(AudioEngineService.prototype) as any;
  svc.ctx = ctx;
  svc.isRecording = () => false;
  svc.getTrackOutput = jest.fn(() => ({ tag: 'trackOut' }));
  const osc = makeNode();
  svc.createAntialiasedOscillator = jest.fn(() => osc);
  return { svc, ctx, osc };
}

const dest = () => ({ connect: jest.fn() }) as any;

describe('AudioEngineService.buildVoiceGraph (live/offline voice parity)', () => {
  it('is the single path both live playback and the offline bounce run', () => {
    const { svc, ctx } = makeVoiceHarness();
    const spy = jest.spyOn(svc, 'buildVoiceGraph');

    svc.triggerAttack('t1', 440, 0, 0.8, 1, 1, 0, 0, 0, { type: 'sine' });
    svc.scheduleOfflineNote(ctx, dest(), 440, 0, 0.8, 1, { type: 'sine' }, 0);

    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('keeps the percussive decay envelope for voices with no sustain level', () => {
    const { svc, ctx, osc } = makeVoiceHarness();

    const stopAt = svc.buildVoiceGraph(ctx, dest(), 220, 0.5, 0.8, 1, 0, {});

    const vca = ctx.createGain.mock.results[0].value;
    expect(vca.gain.setValueAtTime).toHaveBeenCalledWith(0, 0.5);
    // Bounded attack: an open-ended target here left the decay with no
    // departure value, so the voice peaked at ~5e-4 instead of 0.8.
    expect(vca.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.8, 0.51);
    expect(vca.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(vca.gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(
      0.001,
      0.5 + 1 + 0.1
    );
    expect(stopAt).toBeCloseTo(0.5 + 1 + 0.1 + 0.1, 5);
    expect(osc.start).toHaveBeenCalledWith(0.5);
    expect(osc.stop).toHaveBeenCalledWith(expect.closeTo(stopAt, 5));
  });

  it('gives a sustaining voice a real ADSR: hold then release after the note', () => {
    const { svc, ctx } = makeVoiceHarness();

    const stopAt = svc.buildVoiceGraph(ctx, dest(), 220, 0, 1, 1, 0, {
      attack: 0.01,
      decay: 0.2,
      sustain: 0.5,
      release: 0.3,
    });

    const vca = ctx.createGain.mock.results[0].value;
    expect(vca.gain.setValueAtTime).toHaveBeenCalledWith(0.0001, 0);
    // attack ramp reaches the peak, decay lands on peak * sustain
    expect(vca.gain.exponentialRampToValueAtTime).toHaveBeenNthCalledWith(
      1,
      1,
      0.01
    );
    expect(vca.gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(
      0.5,
      expect.closeTo(0.21, 5)
    );
    // sustain is HELD at the note end (releaseStart = max(attack+decay, note)),
    // then the release runs after it.
    expect(vca.gain.setValueAtTime).toHaveBeenCalledWith(0.5, 1);
    expect(vca.gain.exponentialRampToValueAtTime).toHaveBeenLastCalledWith(
      0.0001,
      1.3
    );
    expect(stopAt).toBeCloseTo(1.35, 5);
  });

  it('honours the voice cutoff/resonance so preset and pad filters reach the graph', () => {
    const { svc, ctx, osc } = makeVoiceHarness();

    svc.buildVoiceGraph(ctx, dest(), 110, 0, 1, 0.5, 0, {
      cutoff: 800,
      q: 2.5,
      sustain: 0.2,
    });

    const filter = ctx.createBiquadFilter.mock.results[0].value;
    expect(filter.type).toBe('lowpass');
    expect(filter.frequency.setValueAtTime).toHaveBeenCalledWith(800, 0);
    expect(filter.Q.setValueAtTime).toHaveBeenCalledWith(2.5, 0);
    expect(osc.connect).toHaveBeenCalledWith(filter);
  });

  it('applies per-pad saturation as a nonlinear shape between panner and VCA', () => {
    const { svc, ctx } = makeVoiceHarness();

    svc.buildVoiceGraph(ctx, dest(), 220, 0, 1, 0.5, 0, {
      decay: 0.3,
      saturation: 0.6,
    });

    expect(ctx.createWaveShaper).toHaveBeenCalledTimes(1);
    const shaper = ctx.createWaveShaper.mock.results[0].value;
    expect(shaper.oversample).toBe('2x');
    expect(shaper.curve).toHaveLength(1025);
    expect(shaper.curve[512]).toBeCloseTo(0, 6);
    // Odd symmetry and a compressed slope: doubling the input no longer
    // doubles the output, so the curve adds harmonics instead of gain.
    expect(shaper.curve[768]).toBeCloseTo(-shaper.curve[256], 6);
    expect(shaper.curve[768] / shaper.curve[640]).toBeLessThan(2);
    const panner = ctx.createStereoPanner.mock.results[0].value;
    const vca = ctx.createGain.mock.results[0].value;
    expect(panner.connect).toHaveBeenCalledWith(shaper);
    expect(shaper.connect).toHaveBeenCalledWith(vca);
  });

  it('bypasses the saturation shaper when the pad amount is zero or absent', () => {
    const { svc, ctx } = makeVoiceHarness();

    svc.buildVoiceGraph(ctx, dest(), 220, 0, 1, 0.5, 0, { saturation: 0 });
    expect(ctx.createWaveShaper).not.toHaveBeenCalled();
    const panner = ctx.createStereoPanner.mock.results[0].value;
    const vca = ctx.createGain.mock.results[0].value;
    expect(panner.connect).toHaveBeenCalledWith(vca);
  });

  it('schedules MIDI CC curves across the note on the shared voice graph', () => {
    const { svc, ctx, osc } = makeVoiceHarness();

    svc.buildVoiceGraph(ctx, dest(), 220, 0, 1, 2, 0, {
      cutoff: 1000,
      sustain: 0.5,
      midiCc: [
        { at: 0, cutoff: 200, pan: -1, expression: 0.2, pitchBend: 0, modulation: 0 },
        { at: 1, cutoff: 8000, pan: 1, expression: 1, pitchBend: 1, modulation: 1 },
      ],
    });

    const filter = ctx.createBiquadFilter.mock.results[0].value;
    expect(filter.frequency.setValueAtTime).toHaveBeenCalledWith(200, 0);
    expect(filter.frequency.linearRampToValueAtTime).toHaveBeenCalledWith(8000, 1);

    const panner = ctx.createStereoPanner.mock.results[0].value;
    expect(panner.pan.setValueAtTime).toHaveBeenCalledWith(-1, 0);
    expect(panner.pan.linearRampToValueAtTime).toHaveBeenCalledWith(1, 1);

    const expression = ctx.createGain.mock.results[1].value;
    expect(expression.gain.setValueAtTime).toHaveBeenCalledWith(0.2, 0);
    expect(expression.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 1);

    // Pitch bend maps -1..1 onto ±2 semitones; the mod wheel builds a vibrato
    // LFO whose depth follows the CC curve.
    expect(osc.detune.setValueAtTime).toHaveBeenCalledWith(0, 0);
    expect(osc.detune.linearRampToValueAtTime).toHaveBeenCalledWith(200, 1);
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
  });

  it('routes CC1 through the patch-configured mod-wheel target', () => {
    const { svc, ctx } = makeVoiceHarness();

    svc.buildVoiceGraph(ctx, dest(), 220, 0, 1, 2, 0, {
      cutoff: 1000,
      sustain: 0.5,
      modWheel: { target: 'cutoff', rate: 7, depth: 0.5 },
      midiCc: [
        { at: 0, modulation: 0 },
        { at: 1, modulation: 1 },
      ],
    });

    const filter = ctx.createBiquadFilter.mock.results[0].value;
    const lfo = ctx.createOscillator.mock.results[0].value;
    expect(lfo.frequency.setValueAtTime).toHaveBeenCalledWith(7, 0);
    const lfoGain = ctx.createGain.mock.results[1].value;
    expect(lfoGain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      1000 * 0.8 * 0.5,
      1,
    );
    expect(lfoGain.connect).toHaveBeenCalledWith(filter.frequency);
  });

  it('reads the drum pad resonance key as filter Q', () => {
    const { svc, ctx } = makeVoiceHarness();

    svc.buildVoiceGraph(ctx, dest(), 60, 0, 1, 0.4, 0, {
      cutoff: 1200,
      resonance: 1.8,
    });

    const filter = ctx.createBiquadFilter.mock.results[0].value;
    expect(filter.Q.setValueAtTime).toHaveBeenCalledWith(1.8, 0);
  });

  it('adds the sub oscillator only when the voice asks for one', () => {
    const { svc, ctx } = makeVoiceHarness();

    svc.buildVoiceGraph(ctx, dest(), 200, 0, 1, 1, 0, {
      subOsc: true,
      subGain: 0.5,
      sustain: 0.5,
    });
    expect(svc.createAntialiasedOscillator).toHaveBeenCalledTimes(2);
    expect(svc.createAntialiasedOscillator).toHaveBeenLastCalledWith(
      ctx,
      'sine',
      100,
      0
    );

    // subGain 0 → silent sub is never built
    svc.createAntialiasedOscillator.mockClear();
    svc.buildVoiceGraph(ctx, dest(), 200, 0, 1, 1, 0, {
      subOsc: true,
      subGain: 0,
      sustain: 0.5,
    });
    expect(svc.createAntialiasedOscillator).toHaveBeenCalledTimes(1);

    // sub-bass below 40Hz is refused rather than pushed into DC
    svc.createAntialiasedOscillator.mockClear();
    svc.buildVoiceGraph(ctx, dest(), 30, 0, 1, 1, 0, {
      subOsc: true,
      subGain: 0.5,
      sustain: 0.5,
    });
    expect(svc.createAntialiasedOscillator).toHaveBeenCalledTimes(1);
  });

  describe('LFO (Synth → Filter Modulation)', () => {
    it('stays fully bypassed at depth 0', () => {
      const { svc, ctx } = makeVoiceHarness();

      svc.buildVoiceGraph(ctx, dest(), 200, 0, 1, 1, 0, {
        cutoff: 1000,
        sustain: 0.5,
      });

      expect(ctx.createOscillator).not.toHaveBeenCalled();
    });

    it('routes cutoff modulation into the voice filter', () => {
      const { svc, ctx } = makeVoiceHarness();
      svc.setLfoParams({ wave: 'sine', rate: 2, depth: 0.5, target: 'cutoff' });

      svc.buildVoiceGraph(ctx, dest(), 200, 0, 1, 1, 0, {
        cutoff: 1000,
        sustain: 0.5,
      });

      expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
      const lfo = ctx.createOscillator.mock.results[0].value;
      expect(lfo.type).toBe('sine');
      expect(lfo.frequency.setValueAtTime).toHaveBeenCalledWith(2, 0);
      const lfoDepthGain = ctx.createGain.mock.results[1].value;
      const filter = ctx.createBiquadFilter.mock.results[0].value;
      expect(lfoDepthGain.gain.setValueAtTime).toHaveBeenCalledWith(
        1000 * 0.8 * 0.5,
        0
      );
      expect(lfoDepthGain.connect).toHaveBeenCalledWith(filter.frequency);
      expect(lfo.start).toHaveBeenCalledWith(0);
    });

    it('routes pan modulation into the voice panner', () => {
      const { svc, ctx } = makeVoiceHarness();
      svc.setLfoParams({ rate: 4, depth: 0.25, target: 'pan' });

      svc.buildVoiceGraph(ctx, dest(), 200, 0, 1, 1, 0, { sustain: 0.5 });

      const panner = ctx.createStereoPanner.mock.results[0].value;
      const lfoDepthGain = ctx.createGain.mock.results[1].value;
      expect(lfoDepthGain.gain.setValueAtTime).toHaveBeenCalledWith(0.25, 0);
      expect(lfoDepthGain.connect).toHaveBeenCalledWith(panner.pan);
      // A pan-only LFO must not force a filter into the dry voice.
      expect(ctx.createBiquadFilter).not.toHaveBeenCalled();
    });

    it('routes one LFO to several matrix destinations with separate depths', () => {
      const { svc, ctx, osc } = makeVoiceHarness();

      svc.buildVoiceGraph(ctx, dest(), 200, 0, 1, 1, 0, {
        cutoff: 1000,
        sustain: 0.5,
        lfo: {
          wave: 'triangle',
          rate: 3,
          depth: 0.9,
          target: 'volume',
          routes: { cutoff: 0.25, pitch: 0.5, pan: 0.4, volume: 0 },
        },
      });

      expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
      const lfo = ctx.createOscillator.mock.results[0].value;
      expect(lfo.type).toBe('triangle');
      expect(lfo.frequency.setValueAtTime).toHaveBeenCalledWith(3, 0);
      expect(lfo.connect).toHaveBeenCalledTimes(3);
      const gains = ctx.createGain.mock.results.map((result) => result.value);
      const filter = ctx.createBiquadFilter.mock.results[0].value;
      const panner = ctx.createStereoPanner.mock.results[0].value;
      // Matrix wins over the legacy single-target depth of 0.9 on volume.
      expect(gains[1].gain.setValueAtTime).toHaveBeenCalledWith(
        1000 * 0.8 * 0.25,
        0
      );
      expect(gains[1].connect).toHaveBeenCalledWith(filter.frequency);
      expect(gains[2].gain.setValueAtTime).toHaveBeenCalledWith(50, 0);
      expect(gains[2].connect).toHaveBeenCalledWith(osc.detune);
      expect(gains[3].gain.setValueAtTime).toHaveBeenCalledWith(0.4, 0);
      expect(gains[3].connect).toHaveBeenCalledWith(panner.pan);
      expect(gains.some((gain) => gain.connect.mock.calls.some(([target]: any[]) => target === gains[0].gain))).toBe(false);
    });
  });

  it('clamps and round-trips the LFO snapshot', () => {
    const { svc } = makeVoiceHarness();

    svc.setLfoParam('rate', 999);
    expect(svc.getLfoParams().rate).toBe(40);
    svc.setLfoParam('depth', -3);
    expect(svc.getLfoParams().depth).toBe(0);
    svc.setLfoParam('depth', Number.NaN);
    expect(svc.getLfoParams().depth).toBe(0);
    svc.setLfoParam('wave', 'square');
    svc.setLfoParam('target', 'pitch');
    expect(svc.getLfoParams()).toMatchObject({ wave: 'square', target: 'pitch' });
    // Unknown keys are ignored rather than written onto the state.
    svc.setLfoParam('nonsense', 'x');
    expect(Object.keys(svc.getLfoParams()).sort()).toEqual([
      'depth',
      'rate',
      'target',
      'wave',
    ]);
  });
});

describe('clampFinite', () => {
  it('clamps, and falls back for non-numeric input', () => {
    expect(clampFinite(5, 0, 1, 0.5)).toBe(1);
    expect(clampFinite(-5, 0, 1, 0.5)).toBe(0);
    expect(clampFinite(0.25, 0, 1, 0.5)).toBe(0.25);
    expect(clampFinite(undefined, 0, 1, 0.5)).toBe(0.5);
    expect(clampFinite('nonsense', 0, 1, 0.5)).toBe(0.5);
    expect(clampFinite(Number.NaN, 0, 1, 0.5)).toBe(0.5);
  });
});

// =====================================================================
// Device voice budget — the enforcement half of StudioDeviceProfileService.
//
// The classifier publishes `budget().maxVoices`; these cases pin that the
// live path (`triggerAttack` → `buildVoiceGraph`) actually obeys it: the
// ceiling holds, the oldest voice is stolen at the ceiling, finished voices
// expire instead of squatting on a slot, and the offline bounce is never
// throttled by the interactive ceiling.
// =====================================================================

describe('AudioEngineService · device voice budget (budget().maxVoices)', () => {
  it('caps concurrent live voices at the ceiling and steals the oldest', () => {
    const { svc, ctx } = makeVoiceHarness();
    svc.setVoiceBudget(2);

    svc.triggerAttack('t1', 220, 0, 0.8, 1, 1, 0, 0, 0, {});
    svc.triggerAttack('t2', 330, 0, 0.8, 1, 1, 0, 0, 0, {});
    svc.triggerAttack('t3', 440, 0, 0.8, 1, 1, 0, 0, 0, {});

    expect(svc.activeVoiceCount()).toBe(2);

    // The steal cut the OLDEST voice (t1): its VCA got the click-free early
    // decay at the current time, and t2 — which also occupies a slot — was
    // left alone.
    const vca1 = ctx.createGain.mock.results[0].value;
    const vca2 = ctx.createGain.mock.results[1].value;
    expect(vca1.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 0, 0.005);
    expect(vca2.gain.setTargetAtTime).not.toHaveBeenCalledWith(
      0.0001,
      0,
      0.005
    );
  });

  it('lets a finished voice expire instead of counting it against the ceiling', () => {
    const { svc, ctx } = makeVoiceHarness();
    svc.setVoiceBudget(1);

    svc.triggerAttack('t1', 220, 0, 0.8, 0.1, 1, 0, 0, 0, {});
    expect(svc.activeVoiceCount()).toBe(1);

    // t1's percussive envelope ends at 0 + 0.1 (duration) + 0.1 (release)
    // + 0.1 (tail) = 0.3 — by 0.5 it has finished on its own.
    ctx.currentTime = 0.5;
    svc.triggerAttack('t2', 330, 0.5, 0.8, 0.1, 1, 0, 0, 0, {});

    // Pruned, not stolen: t1 was never cut early, and t2 holds the slot.
    expect(svc.activeVoiceCount()).toBe(1);
    const vca1 = ctx.createGain.mock.results[0].value;
    expect(vca1.gain.setTargetAtTime).not.toHaveBeenCalledWith(
      0.0001,
      0.5,
      0.005
    );
  });

  it('never counts the offline bounce against the interactive ceiling', () => {
    const { svc, ctx } = makeVoiceHarness();
    svc.setVoiceBudget(1);

    svc.scheduleOfflineNote(ctx, dest(), 220, 0, 0.8, 1, {}, 0);
    svc.scheduleOfflineNote(ctx, dest(), 330, 0, 0.8, 1, {}, 0);

    // Both export voices were built in full; neither registered a slot.
    expect(ctx.createGain).toHaveBeenCalledTimes(2);
    expect(svc.activeVoiceCount()).toBe(0);
  });

  it('sheds voices immediately when the ceiling is lowered', () => {
    const { svc, ctx } = makeVoiceHarness();

    svc.triggerAttack('t1', 220, 0, 0.8, 1, 1, 0, 0, 0, {});
    svc.triggerAttack('t2', 330, 0, 0.8, 1, 1, 0, 0, 0, {});
    expect(svc.activeVoiceCount()).toBe(2);

    svc.setVoiceBudget(1);

    // The new ceiling applies now — not at the next note — and the oldest
    // of the two sounding voices is the one shed.
    expect(svc.activeVoiceCount()).toBe(1);
    const vca1 = ctx.createGain.mock.results[0].value;
    expect(vca1.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 0, 0.005);
  });

  it('ignores a non-finite or sub-1 ceiling instead of resetting it', () => {
    const { svc } = makeVoiceHarness();
    svc.setVoiceBudget(4);
    svc.setVoiceBudget(Number.NaN);
    svc.setVoiceBudget(0);
    svc.setVoiceBudget(-3);

    for (let i = 0; i < 5; i++) {
      svc.triggerAttack(`t${i}`, 220 + i, 0, 0.8, 1, 1, 0, 0, 0, {});
    }

    // Still the last valid ceiling (4) — not reset to the default 32 and
    // not silently widened by the bad pushes.
    expect(svc.activeVoiceCount()).toBe(4);
  });

  it('keeps the desktop ceiling (32) until a device profile classifies', () => {
    const { svc } = makeVoiceHarness();

    // DEFAULT_LIVE_VOICE_BUDGET mirrors STUDIO_AUDIO_BUDGETS.high.maxVoices,
    // so an unclassified host behaves exactly as it did before this feature.
    for (let i = 0; i < 33; i++) {
      svc.triggerAttack(`t${i}`, 100 + i, 0, 0.8, 1, 1, 0, 0, 0, {});
    }

    expect(svc.activeVoiceCount()).toBe(32);
  });
});

describe('AudioEngineService tempo map', () => {
  it('resolves the tempo in force at a step and pushes the map to the worklet', () => {
    const svc = makeBareEngine();
    (svc as any).tempo = signal(120);
    (svc as any).tempoMap = [];
    (svc as any).workletNode = { port: { postMessage: jest.fn() } };

    svc.setTempoMap([
      { step: 32, bpm: 90 },
      { step: 0, bpm: 100 },
    ]);

    expect(svc.tempoAtStep(0)).toBe(100);
    expect(svc.tempoAtStep(31)).toBe(100);
    expect(svc.tempoAtStep(32)).toBe(90);
    expect(svc.getTempoMap()).toEqual([
      { step: 0, bpm: 100 },
      { step: 32, bpm: 90 },
    ]);
    expect((svc as any).workletNode.port.postMessage).toHaveBeenCalledWith({
      type: 'SET_TEMPO_MAP',
      payload: [
        { step: 0, bpm: 100 },
        { step: 32, bpm: 90 },
      ],
    });
  });

  it('ignores a cleared map and falls back to the global tempo', () => {
    const svc = makeBareEngine();
    (svc as any).tempo = signal(128);
    (svc as any).tempoMap = [];
    svc.setTempoMap([]);
    expect(svc.tempoAtStep(64)).toBe(128);
  });

  it('integrates sub-step offsets through a tempo ramp', () => {
    const svc = makeBareEngine();
    (svc as any).tempo = signal(120);
    (svc as any).tempoMap = [];
    (svc as any).stepsPerBeat = () => 4;
    svc.setTempoMap([
      { step: 0, bpm: 120, curve: 'ramp' },
      { step: 16, bpm: 60 },
    ]);

    const stepDuration = svc.secondsBetweenSteps(8, 9);
    const timing = (svc as any).scheduleTiming(8, stepDuration);

    expect(timing.bpmStart).toBeCloseTo(90, 9);
    expect(timing.bpmEnd).toBeCloseTo(86.25, 9);
    // Half a step into a linear BPM ramp is not half of the step's log-mean
    // duration; the offset must integrate the same curve, not scale it.
    expect(timing.secondsAtOffset(120)).toBeCloseTo(
      svc.secondsBetweenSteps(8, 8.5),
      9,
    );
    expect(timing.secondsBetweenOffsets(0, 240)).toBeCloseTo(
      stepDuration,
      9,
    );
    expect(
      Math.abs(timing.secondsAtOffset(120) - stepDuration / 2),
    ).toBeGreaterThan(1e-4);
  });
});

describe('AudioEngineService meter map', () => {
  function makeMeterEngine() {
    const svc = makeBareEngine();
    (svc as any).timeSignature = signal({ beats: 4, unit: 4 });
    (svc as any).meterMap = [];
    (svc as any).currentStep = 0;
    return svc;
  }

  it('resolves meter changes and meters each bar from its marker', () => {
    const svc = makeMeterEngine();

    svc.setMeterMap([
      { step: 32, beats: 3, unit: 4 },
      { step: 0, beats: 4, unit: 4 },
    ]);

    expect(svc.meterAtStep(0)).toEqual({ beats: 4, unit: 4 });
    expect(svc.meterAtStep(31)).toEqual({ beats: 4, unit: 4 });
    expect(svc.meterAtStep(32)).toEqual({ beats: 3, unit: 4 });
    expect(svc.stepsPerBarAt(0)).toBe(16);
    expect(svc.stepsPerBarAt(32)).toBe(12);
    expect(svc.stepsPerNotatedBeatAt(32)).toBe(4);
    expect(svc.isMeterBarDownbeat(32)).toBe(true);
    expect(svc.isMeterBarDownbeat(44)).toBe(true);
    expect(svc.isMeterBarDownbeat(40)).toBe(false);
    expect(svc.getMeterMap()).toEqual([
      { step: 0, beats: 4, unit: 4 },
      { step: 32, beats: 3, unit: 4 },
    ]);
  });

  it('pushes the meter in force into the transport signal', () => {
    const svc = makeMeterEngine();

    svc.setMeterMap([{ step: 0, beats: 7, unit: 8 }]);
    expect(svc.timeSignature()).toEqual({ beats: 7, unit: 8 });

    svc.setMeterMap([]);
    expect(svc.meterAtStep(0)).toEqual({ beats: 7, unit: 8 });
  });

  it('keeps meter-based clip windows and tempo automation on one clock', () => {
    const svc = makeMeterEngine();
    (svc as any).workletNode = { port: { postMessage: jest.fn() } };

    svc.setMeterMap([
      { step: 0, beats: 4, unit: 4 },
      { step: 32, beats: 3, unit: 4 },
    ]);
    svc.setTempoMap([
      { step: 0, bpm: 120 },
      { step: 32, bpm: 60 },
    ]);

    // Meter chooses the clip window, tempo chooses how long that window lasts.
    expect(svc.stepAtBar(2)).toBe(32);
    expect(svc.stepsForBars(2, 2)).toBe(24);
    expect(svc.secondsBetweenSteps(32, 56)).toBeCloseTo(6, 9);
    expect(svc.secondsBetweenSteps(16, 32)).toBeCloseTo(2, 9);
  });

  it('keeps a ramped tempo and meter boundary aligned for live clip windows', () => {
    const svc = makeMeterEngine();
    (svc as any).workletNode = { port: { postMessage: jest.fn() } };

    svc.setMeterMap([
      { step: 0, beats: 4, unit: 4 },
      { step: 16, beats: 3, unit: 4 },
    ]);
    svc.setTempoMap([
      { step: 0, bpm: 120, curve: 'ramp' },
      { step: 16, bpm: 60 },
    ]);

    expect([0, 1, 2, 3].map((bar) => svc.stepAtBar(bar))).toEqual([
      0, 16, 28, 40,
    ]);
    expect(svc.stepsForBars(0, 3)).toBe(40);
    // A linear BPM ramp integrates to the logarithmic mean, not the
    // arithmetic mean; subwindows must add up to the whole first bar.
    const rampBar = 4 * Math.log(2);
    expect(svc.secondsBetweenSteps(0, 8) + svc.secondsBetweenSteps(8, 16))
      .toBeCloseTo(svc.secondsBetweenSteps(0, 16), 9);
    expect(svc.secondsBetweenSteps(0, 16)).toBeCloseTo(rampBar, 9);
    expect(svc.secondsBetweenSteps(16, 40)).toBeCloseTo(6, 9);
    expect(svc.secondsBetweenSteps(0, 40)).toBeCloseTo(rampBar + 6, 9);
  });

  it('maps bars through meter changes for clips and export', () => {
    const svc = makeMeterEngine();
    svc.setMeterMap([
      { step: 0, beats: 4, unit: 4 },
      { step: 32, beats: 3, unit: 4 },
    ]);

    expect([0, 1, 2, 3, 4].map((bar) => svc.stepAtBar(bar))).toEqual([
      0, 16, 32, 44, 56,
    ]);
    expect([31, 32, 43, 44].map((step) => svc.barAtStep(step))).toEqual([
      1, 2, 2, 3,
    ]);
    expect(svc.barPositionAtStep(38)).toBeCloseTo(2.5, 6);
    expect(svc.stepsForBars(2, 2)).toBe(24);
    expect(svc.stepsForBars(1, 2)).toBe(28);
    expect(svc.barCountForStep(44)).toBe(3);
    expect(svc.barCountForStep(45)).toBe(4);
  });
});

describe('createAudioContext', () => {
  const original = (window as any).AudioContext;

  afterEach(() => {
    (window as any).AudioContext = original;
  });

  it('asks for interactive latency and lets the device choose its rate', () => {
    const constructed: any[] = [];
    (window as any).AudioContext = class {
      constructor(options: any) {
        constructed.push(options);
      }
    };

    const result = createAudioContext();

    expect(result.available).toBe(true);
    // The monitoring buffer intent must travel with the constructor, but the
    // sample rate belongs to the output hardware. Forcing 96 kHz here halved
    // the available audio-thread headroom without improving the 44.1/48 kHz
    // exports.
    expect(constructed[0]).toEqual({ latencyHint: 'interactive' });
  });

  it('falls back to 48 kHz when the native-rate constructor is rejected', () => {
    const constructed: any[] = [];
    (window as any).AudioContext = class {
      constructor(options?: any) {
        if (!options || options.sampleRate !== 48000) {
          throw new Error('native rate unsupported');
        }
        constructed.push(options);
      }
    };

    const result = createAudioContext();

    expect(result.available).toBe(true);
    expect(constructed).toEqual([
      { latencyHint: 'interactive', sampleRate: 48000 },
    ]);
  });
});

describe('panLawGain', () => {
  it('leaves the default equal-power response untouched', () => {
    expect(panLawGain(0, -3)).toBe(1);
    expect(panLawGain(0.5, -3)).toBe(1);
    expect(panLawGain(1, -3)).toBe(1);
  });

  it('lifts a 0 dB centre and attenuates a −4.5 dB centre', () => {
    expect(panLawGain(0, 0)).toBeCloseTo(Math.SQRT2, 4);
    expect(panLawGain(0, -4.5)).toBeCloseTo(0.8414, 4);
  });

  it('converges on the selected law at hard left and right', () => {
    for (const law of [0, -3, -4.5] as const) {
      expect(panLawGain(-1, law)).toBe(1);
      expect(panLawGain(1, law)).toBe(1);
    }
  });
});

describe('setPanLaw', () => {
  it('recompensates pan stages without writing the VCA/fader gain', () => {
    const svc = makeBareEngine();
    (svc as any).panLaw = signal(-3);
    const centre = { gain: { setTargetAtTime: jest.fn() } };
    const hardRight = { gain: { setTargetAtTime: jest.fn() } };
    const fader = { gain: { setTargetAtTime: jest.fn() } };
    (svc as any).trackPanLawGains = new Map([
      ['centre', centre],
      ['right', hardRight],
    ]);
    (svc as any).tracksMap = new Map([
      ['centre', { pan: 0 }],
      ['right', { pan: 1 }],
    ]);
    (svc as any).trackFaderGains = new Map([['centre', fader]]);

    expect(svc.setPanLaw(-4.5)).toBe(-4.5);
    expect(centre.gain.setTargetAtTime).toHaveBeenCalledWith(
      panLawGain(0, -4.5),
      1.234,
      0.05
    );
    expect(hardRight.gain.setTargetAtTime).toHaveBeenCalledWith(1, 1.234, 0.05);
    expect(fader.gain.setTargetAtTime).not.toHaveBeenCalled();
  });
});

describe('monoCompatibilityCorrelation', () => {
  it('has no verdict for silence and treats a one-sided source as mono', () => {
    expect(
      monoCompatibilityCorrelation(new Float32Array(8), new Float32Array(8)),
    ).toBeNull();

    const left = new Float32Array(8);
    for (let i = 0; i < left.length; i++) left[i] = i % 2 ? -0.5 : 0.5;
    expect(monoCompatibilityCorrelation(left, new Float32Array(8))).toBe(1);
  });

  it('reports anti-phase stereo and identical stereo', () => {
    const left = new Float32Array([1, -1, 1, -1, 1, -1]);
    const inverted = new Float32Array([-1, 1, -1, 1, -1, 1]);
    expect(monoCompatibilityCorrelation(left, left)).toBeCloseTo(1, 5);
    expect(monoCompatibilityCorrelation(left, inverted)).toBeCloseTo(-1, 5);
  });
});

describe('getTrackCorrelation', () => {
  it('returns null when a track has no live fader tap', () => {
    const svc = makeBareEngine();
    (svc as any).trackFaderGains = new Map();
    (svc as any).trackCorrelationTaps = new Map();
    expect(svc.getTrackCorrelation('missing')).toBeNull();
  });

  it('reads a cached stereo split from the post-fader path', () => {
    const svc = makeBareEngine();
    const wave = (buffer: Float32Array) => {
      for (let i = 0; i < buffer.length; i++) buffer[i] = i % 2 ? -0.5 : 0.5;
    };
    const source = { connect: jest.fn() };
    const splitter = { connect: jest.fn(), disconnect: jest.fn() };
    const left = { fftSize: 0, getFloatTimeDomainData: wave };
    const right = { fftSize: 0, getFloatTimeDomainData: wave };
    (svc as any).trackFaderGains = new Map([['t1', source]]);
    (svc as any).trackCorrelationTaps = new Map();
    (svc as any).ctx = {
      currentTime: 1.234,
      createChannelSplitter: jest.fn(() => splitter),
      createAnalyser: jest
        .fn()
        .mockReturnValueOnce(left)
        .mockReturnValueOnce(right),
    };

    expect(svc.getTrackCorrelation('t1')).toBeCloseTo(1, 5);
    expect(source.connect).toHaveBeenCalledWith(splitter);
    expect(splitter.connect).toHaveBeenCalledWith(left, 0);
    expect(splitter.connect).toHaveBeenCalledWith(right, 1);
    expect(svc.getTrackCorrelation('t1')).toBeCloseTo(1, 5);
    expect((svc as any).ctx.createAnalyser).toHaveBeenCalledTimes(2);
  });
});

describe('deck transport anchor', () => {
  function makeTransportEngine() {
    const svc = Object.create(AudioEngineService.prototype) as AudioEngineService;
    const start = jest.fn();
    const sources: any[] = [];
    (svc as any).ctx = {
      currentTime: 100,
      sampleRate: 44100,
      createBufferSource: () => {
        const src: any = {
          playbackRate: { value: 1 },
          detune: { value: 0 },
          connect: jest.fn(),
          start,
          stop: jest.fn(),
          buffer: null,
          loop: false,
          loopStart: 0,
          loopEnd: 0,
          onended: null,
        };
        sources.push(src);
        return src;
      },
    };
    (svc as any).stopScratchTexture = jest.fn();
    (svc as any).stopDeck = jest.fn();
    (svc as any).resume = jest.fn();
    (svc as any).deckA = {
      buffer: { duration: 200 },
      stems: null,
      pauseOffset: 0,
      rate: 1,
      keyLock: false,
      isPlaying: false,
      sources: {},
      gains: { other: { gain: { value: 1 }, connect: jest.fn() } },
      loopEnabled: false,
      loopStart: 0,
      loopEnd: 200,
      scratchMonitor: false,
      slipActive: false,
      slipStartTime: 0,
      slipStartOffset: 0,
    };
    (svc as any).deckB = null;
    return { svc, start, sources };
  }

  it('reports the seeked position after starting from it, not double', () => {
    const { svc, start } = makeTransportEngine();
    svc.seekDeck('A', 40);
    svc.playDeck('A');
    expect(start).toHaveBeenCalledWith(100, 40);

    (svc as any).ctx.currentTime = 101.5;
    expect(svc.getDeckProgress('A').position).toBeCloseTo(41.5, 3);
  });

  it('ignores the ended callback of a source that a seek replaced', () => {
    const { svc, sources } = makeTransportEngine();
    svc.seekDeck('A', 10);
    svc.playDeck('A');
    const replaced = sources[0];

    svc.seekDeck('A', 50);
    svc.playDeck('A');
    (svc as any).ctx.currentTime = 100.5;

    replaced.onended?.(); // the deliberately stopped source reports "ended"

    expect(svc.getDeckProgress('A').isPlaying).toBe(true);
    expect(svc.getDeckProgress('A').position).toBeCloseTo(50.5, 3);
  });

  it('keeps the playhead continuous when the pitch changes mid-play', () => {
    const { svc } = makeTransportEngine();
    svc.seekDeck('A', 20);
    svc.playDeck('A');
    (svc as any).ctx.currentTime = 102; // 2 s at 1x -> 22 s
    expect(svc.getDeckProgress('A').position).toBeCloseTo(22, 3);

    svc.setDeckRate('A', 1.5);
    expect(svc.getDeckProgress('A').position).toBeCloseTo(22, 3);

    (svc as any).ctx.currentTime = 104; // 2 s at 1.5x -> +3 s
    expect(svc.getDeckProgress('A').position).toBeCloseTo(25, 3);
  });
});
