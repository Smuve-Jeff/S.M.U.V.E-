import { TestBed } from '@angular/core/testing';
import * as Tone from 'tone';
import { LiveEngineService } from './live-engine.service';
import { LoggingService } from './logging.service';
import { InstrumentsService } from './instruments.service';
import { AudioEngineService } from './audio-engine.service';
import { LIVE_PERFORMANCE_PREFS_KEY } from './live-performance-prefs';

// Mock Tone.js
function useMockAudioClock(): () => void {
  const now = Tone.now as jest.Mock;
  const previous = now.getMockImplementation();
  now.mockImplementation(() => performance.now() / 1000);
  return () => {
    if (previous) now.mockImplementation(previous);
    else now.mockReturnValue(0);
  };
}

function captureSampleFetchSignals(): {
  signals: AbortSignal[];
  restore: () => void;
} {
  const originalFetch = globalThis.fetch;
  const signals: AbortSignal[] = [];
  (globalThis as any).fetch = jest.fn(
    (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    },
  );
  return {
    signals,
    restore: () => {
      (globalThis as any).fetch = originalFetch;
    },
  };
}

jest.mock('tone', () => {
  return {
    PolySynth: jest.fn().mockImplementation(() => ({
      toDestination: jest.fn().mockReturnThis(),
      triggerAttackRelease: jest.fn(),
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      dispose: jest.fn(),
      connect: jest.fn(),
    })),
    MonoSynth: jest.fn().mockImplementation(() => ({
      toDestination: jest.fn().mockReturnThis(),
      triggerAttackRelease: jest.fn(),
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      dispose: jest.fn(),
    })),
    FMSynth: jest.fn().mockImplementation(() => ({
      toDestination: jest.fn().mockReturnThis(),
      triggerAttackRelease: jest.fn(),
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      dispose: jest.fn(),
    })),
    Sampler: jest.fn().mockImplementation(() => ({
      loaded: true,
      toDestination: jest.fn().mockReturnThis(),
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
      detune: { value: 0, rampTo: jest.fn() },
    })),
    Synth: jest.fn().mockImplementation(() => ({
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
      detune: { value: 0, rampTo: jest.fn() },
    })),
    Gain: jest.fn().mockImplementation(() => ({
      gain: { value: 1, rampTo: jest.fn() },
      connect: jest.fn(),
      disconnect: jest.fn(),
      dispose: jest.fn(),
    })),
    Filter: jest.fn().mockImplementation(() => ({
      toDestination: jest.fn().mockReturnThis(),
      connect: jest.fn().mockReturnThis(),
      frequency: { value: 0, rampTo: jest.fn() },
      Q: { value: 0 },
      dispose: jest.fn(),
    })),
    Panner: jest.fn().mockImplementation(() => ({
      pan: { value: 0, rampTo: jest.fn() },
      connect: jest.fn(),
      disconnect: jest.fn(),
      dispose: jest.fn(),
    })),
    start: jest.fn().mockResolvedValue(true),
    now: jest.fn().mockReturnValue(0),
    setContext: jest.fn(),
    getContext: jest.fn().mockReturnValue({ rawContext: 'mock-ctx' }),
    getDestination: jest.fn().mockReturnValue({ connect: jest.fn() }),
    Frequency: jest.fn().mockImplementation((_note: string) => ({
      toMidi: jest.fn().mockReturnValue(60),
    })),
  };
});

describe('LiveEngineService', () => {
  let service: LiveEngineService;

  const configure = (): LiveEngineService => {
    const mockAudioEngine = {
      ctx: { currentTime: 0, state: 'running' } as any,
      tempo: { set: jest.fn(), value: 120 } as any,
      onScheduleStep: undefined,
      resume: jest.fn(),
      masterAnalyser: null,
      masterGain: { connect: jest.fn() },
    };

    TestBed.configureTestingModule({
      providers: [
        LiveEngineService,
        InstrumentsService,
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        { provide: AudioEngineService, useValue: mockAudioEngine },
      ],
    });
    return TestBed.inject(LiveEngineService);
  };

  beforeEach(() => {
    localStorage.removeItem(LIVE_PERFORMANCE_PREFS_KEY);
    service = configure();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('keeps Scale Lock and Note Repeat off with no saved preference', () => {
    expect(service.scaleLock()).toBe(false);
    expect(service.arpeggiatorEnabled()).toBe(false);
  });

  it('remembers Scale Lock and Note Repeat across a fresh engine', () => {
    service.setScaleLock(true);
    service.setArpeggiatorEnabled(true);
    expect(
      JSON.parse(localStorage.getItem(LIVE_PERFORMANCE_PREFS_KEY)!),
    ).toEqual({ v: 1, scaleLock: true, noteRepeat: true });

    TestBed.resetTestingModule();
    service = configure();
    expect(service.scaleLock()).toBe(true);
    expect(service.arpeggiatorEnabled()).toBe(true);

    service.setScaleLock(false);
    expect(
      JSON.parse(localStorage.getItem(LIVE_PERFORMANCE_PREFS_KEY)!),
    ).toEqual({ v: 1, scaleLock: false, noteRepeat: true });
  });

  it('falls back to off when saved preferences are unreadable', () => {
    localStorage.setItem(LIVE_PERFORMANCE_PREFS_KEY, '{not json');
    TestBed.resetTestingModule();
    service = configure();
    expect(service.scaleLock()).toBe(false);
    expect(service.arpeggiatorEnabled()).toBe(false);
  });

  it('should set instrument', async () => {
    await service.setInstrument('analog-warmth');
    expect(service.activeInstrument()).toBe('analog-warmth');
  });

  it('queues a note fired while a sampled preset is still loading', async () => {
    await service.initialize();
    let onLoad: (() => void) | undefined;
    const sampler: any = {
      loaded: false,
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
    };
    (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
      onLoad = options.onload;
      return sampler;
    });

    await service.setInstrument('solo-violin-elite');

    expect(() => service.triggerNoteStart(60, 0.8)).not.toThrow();
    expect(sampler.triggerAttack).not.toHaveBeenCalled();

    sampler.loaded = true;
    onLoad?.();

    expect(sampler.triggerAttack).toHaveBeenCalledTimes(1);
    expect(sampler.triggerAttack.mock.calls[0][0]).toBe('C4');

    service.triggerNoteEnd(60);
    expect(sampler.triggerRelease).toHaveBeenCalledWith(
      'C4',
      expect.anything(),
    );
  });

  it('drops a queued note when its key is released before the sample loads', async () => {
    await service.initialize();
    let onLoad: (() => void) | undefined;
    const sampler: any = {
      loaded: false,
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
    };
    (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
      onLoad = options.onload;
      return sampler;
    });

    await service.setInstrument('solo-violin-elite');
    service.triggerNoteStart(64, 0.7);
    service.triggerNoteEnd(64);

    sampler.loaded = true;
    onLoad?.();

    expect(sampler.triggerAttack).not.toHaveBeenCalled();
  });

  it('defers a sampled MPE member-channel note until its voice sampler loads', async () => {
    await service.initialize();
    await service.setInstrument('solo-violin-elite');

    let onLoad: (() => void) | undefined;
    const sampler: any = {
      loaded: false,
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
      detune: { value: 0, rampTo: jest.fn() },
    };
    (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
      onLoad = options.onload;
      return sampler;
    });
    const events: any[] = [];
    const sub = service.noteEvents$.subscribe((events_) => events.push(events_));

    try {
      expect(() => service.triggerNoteStart(60, 0.8, 1)).not.toThrow();
      expect(sampler.triggerAttack).not.toHaveBeenCalled();
      expect(events.filter((event) => event.type === 'on')).toHaveLength(0);

      sampler.loaded = true;
      onLoad?.();

      expect(sampler.triggerAttack).toHaveBeenCalledWith(
        'C4',
        expect.anything(),
        0.8,
      );
      expect(
        events.filter((event) => event.type === 'on' && event.channel === 1),
      ).toHaveLength(1);

      service.triggerNoteEnd(60, 1);
      expect(sampler.triggerRelease).toHaveBeenCalledTimes(1);
    } finally {
      sub.unsubscribe();
    }
  });

  it('drops a sampled MPE note released before its voice sampler loads', async () => {
    await service.initialize();
    await service.setInstrument('solo-violin-elite');

    let onLoad: (() => void) | undefined;
    const sampler: any = {
      loaded: false,
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
      detune: { value: 0, rampTo: jest.fn() },
    };
    (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
      onLoad = options.onload;
      return sampler;
    });
    const events: any[] = [];
    const sub = service.noteEvents$.subscribe((events_) => events.push(events_));

    try {
      service.triggerNoteStart(60, 0.8, 1);
      expect(sampler.triggerAttack).not.toHaveBeenCalled();

      service.triggerNoteEnd(60, 1);
      sampler.loaded = true;
      expect(onLoad).toBeDefined();
      onLoad?.();

      expect(sampler.triggerAttack).not.toHaveBeenCalled();
      expect(sampler.triggerRelease).not.toHaveBeenCalled();
      expect(
        events.filter((event) => event.type === 'on' && event.channel === 1),
      ).toHaveLength(0);
    } finally {
      sub.unsubscribe();
    }
  });

  it('falls back to a synth when an MPE sample voice fails to load', async () => {
    await service.initialize();
    await service.setInstrument('solo-violin-elite');

    let onError: ((error: Error) => void) | undefined;
    const sampler: any = {
      loaded: false,
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
      detune: { value: 0, rampTo: jest.fn() },
    };
    (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
      onError = options.onerror;
      return sampler;
    });
    const events: any[] = [];
    const sub = service.noteEvents$.subscribe((events_) => events.push(events_));

    try {
      service.triggerNoteStart(60, 0.8, 1);
      expect(sampler.triggerAttack).not.toHaveBeenCalled();
      expect(events.filter((event) => event.type === 'on')).toHaveLength(0);

      onError?.(new Error('sample unavailable'));

      const voice = (service as any).mpeVoices.get('1:60');
      expect(voice).toBeTruthy();
      expect(voice.node).not.toBe(sampler);
      expect(voice.started).toBe(true);
      expect(voice.node.connect).toHaveBeenCalledWith(voice.gain);
      expect(voice.node.triggerAttack).toHaveBeenCalledWith(
        'C4',
        expect.anything(),
        0.8,
      );
      expect(
        events.filter((event) => event.type === 'on' && event.channel === 1),
      ).toHaveLength(1);

      service.triggerNoteEnd(60, 1);
      expect(voice.node.triggerRelease).toHaveBeenCalled();
      expect(sampler.dispose).toHaveBeenCalled();
    } finally {
      sub.unsubscribe();
    }
  });

  it('times out a stalled sample load and offers a retry', async () => {
    await service.initialize();
    jest.useFakeTimers();
    const fetchCapture = captureSampleFetchSignals();

    try {
      let onLoad: (() => void) | undefined;
      const sampler: any = {
        loaded: false,
        triggerAttack: jest.fn(),
        triggerRelease: jest.fn(),
        set: jest.fn(),
        connect: jest.fn(),
        dispose: jest.fn(),
      };
      (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
        onLoad = options.onload;
        void fetch(Object.values(options.urls)[0] as string);
        return sampler;
      });

      await service.setInstrument('solo-violin-elite');
      expect(service.sampleLoading()).toBe(true);
      expect(fetchCapture.signals).toHaveLength(1);
      service.triggerNoteStart(60, 0.8);

      jest.advanceTimersByTime(LiveEngineService.SAMPLE_LOAD_TIMEOUT_MS);

      expect(service.sampleLoading()).toBe(false);
      expect(service.sampleLoadFailed()).toBe(true);
      expect(fetchCapture.signals[0].aborted).toBe(true);
      expect(sampler.dispose).toHaveBeenCalled();
      expect((service as any).currentInstrumentNode).not.toBe(sampler);

      // A late callback from the abandoned sampler must not revive it.
      sampler.loaded = true;
      onLoad?.();
      expect(sampler.triggerAttack).not.toHaveBeenCalled();

      let retryOnLoad: (() => void) | undefined;
      const retrySampler: any = {
        loaded: false,
        triggerAttack: jest.fn(),
        triggerRelease: jest.fn(),
        set: jest.fn(),
        connect: jest.fn(),
        dispose: jest.fn(),
      };
      (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
        retryOnLoad = options.onload;
        return retrySampler;
      });

      await service.retrySampleLoad();
      expect(service.sampleLoading()).toBe(true);
      expect(service.sampleLoadFailed()).toBe(false);

      retrySampler.loaded = true;
      retryOnLoad?.();
      expect(service.sampleLoading()).toBe(false);
      expect(service.sampleLoadFailed()).toBe(false);
      expect((service as any).currentInstrumentNode).toBe(retrySampler);

      // A successful retry must not be failed by its now-cleared watchdog.
      jest.advanceTimersByTime(LiveEngineService.SAMPLE_LOAD_TIMEOUT_MS);
      expect(service.sampleLoadFailed()).toBe(false);
    } finally {
      fetchCapture.restore();
      jest.useRealTimers();
    }
  });

  it('times out a stalled MPE sample voice and ignores late callbacks', async () => {
    await service.initialize();
    await service.setInstrument('solo-violin-elite');
    jest.useFakeTimers();
    const fetchCapture = captureSampleFetchSignals();

    try {
      let onLoad: (() => void) | undefined;
      let onError: ((error: Error) => void) | undefined;
      const sampler: any = {
        loaded: false,
        triggerAttack: jest.fn(),
        triggerRelease: jest.fn(),
        set: jest.fn(),
        connect: jest.fn(),
        dispose: jest.fn(),
        detune: { value: 0, rampTo: jest.fn() },
      };
      (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
        onLoad = options.onload;
        onError = options.onerror;
        void fetch(Object.values(options.urls)[0] as string);
        return sampler;
      });
      const events: any[] = [];
      const sub = service.noteEvents$.subscribe((events_) => events.push(events_));

      try {
        service.triggerNoteStart(60, 0.8, 1);
        expect(onLoad).toBeDefined();
        expect(onError).toBeDefined();
        expect(fetchCapture.signals).toHaveLength(1);
        expect(sampler.triggerAttack).not.toHaveBeenCalled();

        jest.advanceTimersByTime(LiveEngineService.SAMPLE_LOAD_TIMEOUT_MS);

        expect(fetchCapture.signals[0].aborted).toBe(true);
        const voice = (service as any).mpeVoices.get('1:60');
        expect(voice).toBeTruthy();
        expect(voice.node).not.toBe(sampler);
        expect(voice.started).toBe(true);
        const fallbackNode = voice.node;
        expect(fallbackNode.triggerAttack).toHaveBeenCalledWith(
          'C4',
          expect.anything(),
          0.8,
        );
        expect(
          events.filter((event) => event.type === 'on' && event.channel === 1),
        ).toHaveLength(1);

        // Neither late sampler callback may replace or retrigger the fallback.
        sampler.loaded = true;
        onLoad?.();
        onError?.(new Error('late sample failure'));
        expect(voice.node).toBe(fallbackNode);
        expect(sampler.triggerAttack).not.toHaveBeenCalled();
        expect(
          events.filter((event) => event.type === 'on' && event.channel === 1),
        ).toHaveLength(1);

        service.triggerNoteEnd(60, 1);
        expect(fallbackNode.triggerRelease).toHaveBeenCalled();
      } finally {
        sub.unsubscribe();
      }
    } finally {
      fetchCapture.restore();
      jest.useRealTimers();
    }
  });

  it('falls back to a modeled voice when a sampled preset fails to load', async () => {
    await service.initialize();

    let onError: ((error: Error) => void) | undefined;
    const sampler: any = {
      loaded: false,
      triggerAttack: jest.fn(),
      triggerRelease: jest.fn(),
      set: jest.fn(),
      connect: jest.fn(),
      dispose: jest.fn(),
    };
    (Tone.Sampler as jest.Mock).mockImplementationOnce((options: any) => {
      onError = options.onerror;
      return sampler;
    });

    await service.setInstrument('solo-violin-elite');
    expect(service.sampleLoading()).toBe(true);
    const filterBefore = (service as any).filterNode;
    service.triggerNoteStart(60, 0.8);

    onError?.(new Error('sample unavailable'));

    const fallback: any = (service as any).currentInstrumentNode;
    expect(service.sampleLoading()).toBe(false);
    expect(fallback).not.toBe(sampler);
    expect((service as any).filterNode).toBe(filterBefore);
    expect(fallback.connect).toHaveBeenCalledWith(filterBefore);
    expect(fallback.triggerAttack).toHaveBeenCalledWith(
      'C4',
      expect.anything(),
      0.8,
    );
  });

  it('assigns sample zones at their recorded pitches for melodic and hybrid presets', async () => {
    // The factory samples are midi-js-soundfonts files, whose names carry the
    // note in lower case (`...-g3.mp3`). What matters is that the zone is keyed
    // by the pitch the sample was recorded at.
    await service.setInstrument('strat-elite-clean');
    expect(Tone.Sampler).toHaveBeenLastCalledWith(expect.objectContaining({
      urls: { G3: expect.stringMatching(/g3\.mp3$/i) },
    }));
    await service.setInstrument('whisper-choir');
    expect(Tone.Sampler).toHaveBeenLastCalledWith(expect.objectContaining({
      urls: { C5: expect.stringMatching(/c5\.mp3$/i) },
    }));
  });

  it('should auto-load default instrument on initialize', async () => {
    expect(service.isInitialized()).toBe(false);
    expect((service as any).currentInstrumentNode).toBeNull();

    await service.initialize();

    expect(service.isInitialized()).toBe(true);
    // After initialize(), a default instrument (grand-piano) should be loaded
    expect(service.activeInstrument()).toBe('grand-piano');
    expect((service as any).currentInstrumentNode).not.toBeNull();
  });

  it('does not initialize Tone when the host has no Web Audio implementation', async () => {
    (service as any).audioEngine.audioAvailable = false;

    await expect(service.initialize()).resolves.toBeUndefined();
    expect(service.isInitialized()).toBe(false);
    expect((service as any).currentInstrumentNode).toBeNull();
  });

  it('should produce sound after initialize - triggerNoteStart works', async () => {
    await service.initialize();

    // Spy on triggerAttack
    const instrument = (service as any).currentInstrumentNode;
    expect(instrument).not.toBeNull();

    // Trigger a note - should not throw
    expect(() => service.triggerNoteStart(60, 0.8)).not.toThrow();
    expect(instrument.triggerAttack).toHaveBeenCalled();
  });

  it('should handle AudioContext resume safely', async () => {
    // Should not throw when called on a running context
    await expect(service.resumeContext()).resolves.not.toThrow();
  });

  it('should resume suspended AudioContext', async () => {
    // Mock a suspended context
    (service as any).audioEngine.ctx.state = 'suspended';
    await service.resumeContext();
    // ctx.resume should have been called (via the spy on audioEngine)
    expect((service as any).audioEngine.ctx.state).toBe('suspended');
  });

  it('should be idempotent - calling initialize twice does not re-init', async () => {
    await service.initialize();
    const node = (service as any).currentInstrumentNode;

    await service.initialize(); // call again

    // The same instrument node should still be active
    expect((service as any).currentInstrumentNode).toBe(node);
  });

  it('should convert midi to note', () => {
    const note = (service as any).midiToNote(60);
    expect(note).toBe('C4');
  });

  it('should generate smart chord notes', () => {
    const notes = (service as any).generateSmartChord('C4');
    expect(notes).toEqual(['C4', 'E4', 'G4']);
  });

  it('routes the instrument into a project channel instead of the raw destination', async () => {
    await service.initialize();

    const channel = { connect: jest.fn(), disconnect: jest.fn() } as any;
    expect(service.setOutputTarget(channel)).toBe(true);
    expect(service.getOutputTarget()).toBe(channel);

    const output = (service as any).outputNode;
    expect(output).not.toBeNull();
    expect(output.connect).toHaveBeenLastCalledWith(channel);
    // The instrument's filter drives the pan stage, and the pan stage drives
    // that output — never Tone's destination directly.
    expect((service as any).filterNode.connect).toHaveBeenCalledWith(
      (service as any).panNode,
    );
    expect((service as any).panNode.connect).toHaveBeenCalledWith(output);

    service.setOutputTarget(null);
    expect(service.getOutputTarget()).toBeNull();
    expect(output.connect).toHaveBeenLastCalledWith(
      (service as any).audioEngine.masterGain,
    );
  });

  it('should handle midi message for note on', () => {
    // Set up a spy on triggerNoteStart
    const spy = jest.spyOn(service, 'triggerNoteStart');
    const msg = { data: [0x90, 60, 100] }; // Note On, C4, vel 100
    (service as any).handleMidiMessage(msg);
    expect(spy).toHaveBeenCalledWith(60, 100 / 127, 0);
  });

  it('routes MPE member-channel bend and pressure to that note only', async () => {
    await service.setInstrument('analog-warmth');

    (service as any).handleMidiMessage({ data: [0x91, 60, 100] });
    (service as any).handleMidiMessage({ data: [0x92, 64, 100] });
    const voices = (service as any).mpeVoices as Map<string, any>;
    expect(voices.size).toBe(2);
    const first = voices.get('1:60');
    const second = voices.get('2:64');
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();

    (service as any).handleMidiMessage({ data: [0xe1, 127, 127] });
    expect(first.node.detune.rampTo).toHaveBeenCalled();
    const firstCents = first.node.detune.rampTo.mock.calls.at(-1)[0];
    expect(firstCents).toBeGreaterThan(4700);
    expect(second.node.detune.rampTo).toHaveBeenCalledTimes(1);
    expect(second.node.detune.rampTo.mock.calls[0][0]).toBe(0);

    (service as any).handleMidiMessage({ data: [0xd1, 127, 0] });
    expect(first.gain.gain.rampTo).toHaveBeenCalledWith(1, 0.03);
    expect(second.gain.gain.rampTo).not.toHaveBeenCalledWith(1, 0.03);

    (service as any).handleMidiMessage({ data: [0x81, 60, 0] });
    expect(voices.has('1:60')).toBe(false);
    expect(first.node.triggerRelease).toHaveBeenCalled();
  });

  it('should handle sustain pedal CC', () => {
    // The sustain pedal (CC 64, value >= 64 = pedal down)
    const msg = { data: [0xB0, 64, 100] };
    (service as any).handleMidiMessage(msg);
    expect((service as any).sustainActive).toBe(true);

    // Release pedal
    const msg2 = { data: [0xB0, 64, 0] };
    (service as any).handleMidiMessage(msg2);
    expect((service as any).sustainActive).toBe(false);
  });

  it('applies channel and polyphonic aftertouch to the live filter', () => {
    const rampTo = jest.fn();
    (service as any).filterNode = { frequency: { rampTo } };
    (service as any).activePreset = { synth: { cutoff: 1000 } };

    (service as any).handleMidiMessage({ data: [0xd0, 64, 0] });
    expect(service.aftertouch()).toBeCloseTo(64 / 127, 5);
    expect(rampTo).toHaveBeenCalled();

    rampTo.mockClear();
    (service as any).handleMidiMessage({ data: [0xa0, 60, 127] });
    expect(service.aftertouch()).toBe(1);
    expect(rampTo).toHaveBeenCalledWith(expect.closeTo(20000, 0), 0.03);
  });

  it('should initialize with fallback when grand-piano preset fails', async () => {
    // Clear the instrument so the fallback is triggered
    (service as any).currentInstrumentNode = null;
    // Mock setInstrument to reject
    jest.spyOn(service, 'setInstrument').mockRejectedValueOnce(new Error('fail'));

    // Reset initialized flag
    (service as any).isInitialized.set(false);

    await service.initialize();

    // Should have a fallback instrument (PolySynth)
    expect((service as any).currentInstrumentNode).not.toBeNull();
    expect(service.activeInstrument()).toBe('grand-piano');
  });
});

describe('LiveEngineService live performance controls', () => {
  let service: LiveEngineService;

  const mockAudioEngine = {
    ctx: { currentTime: 0, state: 'running' } as any,
    tempo: { set: jest.fn(), value: 120 } as any,
    onScheduleStep: undefined,
    resume: jest.fn(),
    masterAnalyser: null,
    masterGain: { connect: jest.fn() },
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        LiveEngineService,
        InstrumentsService,
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        { provide: AudioEngineService, useValue: mockAudioEngine },
      ],
    });
    service = TestBed.inject(LiveEngineService);
  });

  it('names the selected patch before audio is allowed to start', () => {
    expect(service.isInitialized()).toBe(false);
    service.previewPatchReadout('grand-piano');
    expect(service.cutoff()).toBe(2000);
    expect(service.release()).toBe(1);
    service.previewPatchReadout('analog-warmth');
    expect(service.cutoff()).toBe(800);
    expect(service.isInitialized()).toBe(false);
  });

  it('seeds the rack read-out from the loaded patch', async () => {
    await service.setInstrument('analog-warmth');

    expect(service.cutoff()).toBe(800);
    expect(service.resonance()).toBe(2);
    expect(service.attack()).toBeCloseTo(0.1, 5);
    expect(service.release()).toBeCloseTo(0.4, 5);
  });

  it('stores parameter moves so a knob cannot drift from the engine', async () => {
    await service.setInstrument('analog-warmth');

    service.updateParameter('cutoff', 5000);
    expect(service.cutoff()).toBe(5000);
    expect((service as any).filterNode.frequency.rampTo).toHaveBeenCalledWith(
      5000,
      0.02,
    );

    service.updateParameter('attack', 1.5);
    expect(service.attack()).toBe(1.5);
  });

  it('applies ATK/REL to sampled instruments instead of dropping them', async () => {
    await service.setInstrument('grand-piano');
    const node = (service as any).currentInstrumentNode;

    service.updateParameter('release', 2);
    expect(service.release()).toBe(2);
    expect(node.set).toHaveBeenCalledWith({ release: 2 });

    service.updateParameter('attack', 0.2);
    expect(service.attack()).toBeCloseTo(0.2, 5);
    expect(node.set).toHaveBeenCalledWith({ attack: 0.2 });
  });

  it('plays the whole smart chord and releases every voice', async () => {
    await service.setInstrument('analog-warmth');
    const node = (service as any).currentInstrumentNode;
    service.smartChords.set(true);

    service.triggerNoteStart(60, 0.8);
    expect(node.triggerAttack.mock.calls.map((call: any[]) => call[0])).toEqual([
      'C4',
      'E4',
      'G4',
    ]);

    service.triggerNoteEnd(60);
    expect(
      node.triggerRelease.mock.calls.map((call: any[]) => call[0]),
    ).toEqual(['C4', 'E4', 'G4']);
  });

  it('holds the smart chord after key-up while Chord Latch is on', async () => {
    await service.setInstrument('analog-warmth');
    const node = (service as any).currentInstrumentNode;
    service.smartChords.set(true);
    service.setChordLatch(true);

    service.triggerNoteStart(60, 0.8);
    service.triggerNoteEnd(60);
    expect(node.triggerRelease).not.toHaveBeenCalled();

    // A new key releases the old chord and latches its own chord.
    service.triggerNoteStart(62, 0.8);
    expect(
      node.triggerRelease.mock.calls.map((call: any[]) => call[0]),
    ).toEqual(['C4', 'E4', 'G4']);

    service.setChordLatch(false);
    expect(
      node.triggerRelease.mock.calls.map((call: any[]) => call[0]),
    ).toEqual(['C4', 'E4', 'G4', 'C4', 'E4', 'G4']);
  });

  it('hands a latched chord to the sustain pedal when the latch turns off', async () => {
    await service.setInstrument('analog-warmth');
    const node = (service as any).currentInstrumentNode;
    service.smartChords.set(true);
    service.setChordLatch(true);
    service.triggerNoteStart(60, 0.8);
    service.triggerNoteEnd(60);

    (service as any).handleMidiCC(64, 127); // sustain pedal down
    service.setChordLatch(false);
    expect(node.triggerRelease).not.toHaveBeenCalled();

    (service as any).handleMidiCC(64, 0); // sustain pedal up
    expect(
      node.triggerRelease.mock.calls.map((call: any[]) => call[0]),
    ).toEqual(['C4', 'E4', 'G4']);
  });

  it('derives chord quality and the snap grid from the selected scale', async () => {
    await service.setInstrument('analog-warmth');

    service.setScale('minor');
    expect(service.scaleMode()).toBe('minor');
    expect(service.currentScale()).toEqual([0, 2, 3, 5, 7, 8, 10]);
    expect(service.generateSmartChord('C4')).toEqual(['C4', 'D#4', 'G4']);

    // An unknown mode resolves to the shipped default instead of leaving the
    // engine on a scale nothing recognises.
    service.setScale('locrian-nonexistent');
    expect(service.scaleMode()).toBe('major');
  });

  it('snaps notes into the scale only while Scale Lock is on', async () => {
    await service.setInstrument('analog-warmth');
    const node = (service as any).currentInstrumentNode;
    service.setScale('minor');

    service.triggerNoteStart(64);
    expect(node.triggerAttack).toHaveBeenLastCalledWith(
      'E4',
      expect.anything(),
      0.8,
    );

    node.triggerAttack.mockClear();
    service.setScaleLock(true);
    service.triggerNoteStart(64);
    expect(node.triggerAttack).toHaveBeenLastCalledWith(
      'D#4',
      expect.anything(),
      0.8,
    );
  });

  it('transposes Scale Lock and its chord shapes to any root and mode', () => {
    service.setScale('dorian');
    expect(service.currentScale()).toEqual([0, 2, 3, 5, 7, 9, 10]);

    service.setScale('minor');
    service.setScaleRoot(7); // G minor
    expect(service.scaleRoot()).toBe(7);
    // E4 sits exactly between Eb4 and F4 in G minor; ties resolve downward.
    expect(service.snapToScale(64)).toBe(63);
    expect(service.snapToScale(66)).toBe(65); // F#4 -> F4

    // C is the fourth degree of G minor: C, Eb, G — voiced within an octave.
    expect(service.generateSmartChord('C4')).toEqual(['C4', 'D#4', 'G4']);

    service.setScaleRoot(12);
    expect(service.scaleRoot()).toBe(0);
  });

  it('restores a saved live rig in one step', () => {
    service.restorePerformanceState({
      smartChords: true,
      chordLatch: true,
      scaleLock: true,
      scaleMode: 'dorian',
      scaleRoot: 5,
      arpEnabled: false,
      arpRate: '16n',
      arpPattern: 'down',
    });

    expect(service.smartChords()).toBe(true);
    expect(service.chordLatch()).toBe(true);
    expect(service.scaleLock()).toBe(true);
    expect(service.scaleMode()).toBe('dorian');
    expect(service.scaleRoot()).toBe(5);
    expect(service.arpeggiatorRate()).toBe('16n');
    expect(service.arpeggiatorPattern()).toBe('down');
  });

  it('routes CC7 volume and CC10 pan to the live output', async () => {
    await service.setInstrument('analog-warmth');

    (service as any).handleMidiCC(7, 64);
    expect(service.instrumentVolume()).toBeCloseTo(64 / 127, 5);
    expect((service as any).outputNode.gain.rampTo).toHaveBeenCalledWith(
      expect.closeTo(64 / 127, 5),
      0.03,
    );

    (service as any).handleMidiCC(10, 127);
    expect(service.instrumentPan()).toBe(1);
    expect((service as any).panNode.pan.rampTo).toHaveBeenCalledWith(1, 0.03);
  });

  it('publishes every chord tone so a take captures the whole chord', async () => {
    await service.setInstrument('analog-warmth');
    const events: any[] = [];
    const sub = service.noteEvents$.subscribe((event) => events.push(event));

    try {
      service.smartChords.set(true);
      service.triggerNoteStart(60, 0.9);
      service.triggerNoteEnd(60);
    } finally {
      sub.unsubscribe();
    }

    const onsets = events.filter((event) => event.type === 'on');
    expect(onsets.map((event) => event.note)).toEqual(['C4', 'E4', 'G4']);
    expect(onsets.map((event) => event.midi)).toEqual([60, 64, 67]);
    expect(onsets.map((event) => event.source)).toEqual(['key', 'chord', 'chord']);
    expect(onsets.every((event) => event.velocity === 0.9)).toBe(true);

    // The chord's release ends every voice it started, with the same pitches.
    const releases = events.filter((event) => event.type === 'off');
    expect(releases.map((event) => event.note)).toEqual(['C4', 'E4', 'G4']);
  });

  it('publishes every note repeat retrigger as its own note', async () => {
    jest.useFakeTimers();
    const restoreClock = useMockAudioClock();
    const events: any[] = [];
    let sub: { unsubscribe: () => void } | null = null;
    try {
      await service.setInstrument('analog-warmth');
      sub = service.noteEvents$.subscribe((event) => events.push(event));
      service.smartChords.set(true);
      service.setArpeggiatorRate('8n'); // 120 BPM -> 250 ms
      service.setArpeggiatorEnabled(true);

      service.triggerNoteStart(60, 0.7);
      jest.advanceTimersByTime(500);
      service.triggerNoteEnd(60);
      jest.advanceTimersByTime(1000);
    } finally {
      sub?.unsubscribe();
      restoreClock();
      jest.useRealTimers();
    }

    const repeats = events.filter((event) => event.type === 'on');
    expect(repeats.length).toBe(3);
    expect(repeats.every((event) => event.source === 'repeat')).toBe(true);
    expect(repeats.map((event) => event.note)).toEqual(['C4', 'E4', 'G4']);
    expect(repeats.every((event) => event.velocity === 0.7)).toBe(true);
    expect(repeats.every((event) => (event.durationMs ?? 0) > 0)).toBe(true);
  });

  it('keeps repeating after release while Note Repeat is latched', async () => {
    jest.useFakeTimers();
    const restoreClock = useMockAudioClock();
    try {
      await service.setInstrument('analog-warmth');
      const node = (service as any).currentInstrumentNode;
      service.setArpeggiatorRate('8n');
      service.setArpeggiatorLatch(true);
      service.setArpeggiatorEnabled(true);

      service.triggerNoteStart(60, 0.7);
      service.triggerNoteEnd(60);
      jest.advanceTimersByTime(500);
      expect(node.triggerAttackRelease).toHaveBeenCalledTimes(3);

      service.setArpeggiatorEnabled(false);
      jest.advanceTimersByTime(500);
      expect(node.triggerAttackRelease).toHaveBeenCalledTimes(3);
    } finally {
      restoreClock();
      jest.useRealTimers();
    }
  });

  it('swings alternate Note Repeat intervals on the audio clock', async () => {
    jest.useFakeTimers();
    const restoreClock = useMockAudioClock();
    try {
      await service.setInstrument('analog-warmth');
      const node = (service as any).currentInstrumentNode;
      service.setArpeggiatorRate('8n'); // 250 ms at 120 BPM
      service.setArpeggiatorSwing(0.5);
      service.setArpeggiatorEnabled(true);
      service.triggerNoteStart(60, 0.7);

      jest.advanceTimersByTime(600);
      const times = node.triggerAttackRelease.mock.calls.map(
        (call: any[]) => call[2] as number,
      );
      expect(times).toHaveLength(3);
      // First gap 312.5 ms (long), second 187.5 ms (short).
      expect(times[1] - times[0]).toBeCloseTo(0.3125, 5);
      expect(times[2] - times[1]).toBeCloseTo(0.1875, 5);
      service.triggerNoteEnd(60);
    } finally {
      restoreClock();
      jest.useRealTimers();
    }
  });

  it('queues repeat hits ahead on the audio clock and cancels pending hits on stop', async () => {
    jest.useFakeTimers();
    const restoreClock = useMockAudioClock();
    try {
      await service.setInstrument('analog-warmth');
      const node = (service as any).currentInstrumentNode;
      service.setArpeggiatorRate('8n'); // 250 ms at 120 BPM
      service.setArpeggiatorEnabled(true);
      service.triggerNoteStart(60, 0.7);

      // By 450 ms, the hit at 500 ms is inside the 60 ms lookahead window.
      jest.advanceTimersByTime(450);
      const calls = node.triggerAttackRelease.mock.calls;
      expect(calls).toHaveLength(3);
      expect(calls[1][2] - calls[0][2]).toBeCloseTo(0.25, 5);
      expect(calls[2][2] - calls[0][2]).toBeCloseTo(0.5, 5);

      // Releasing the key cancels the queued hit at its audio-clock time.
      service.triggerNoteEnd(60);
      expect(node.triggerRelease).toHaveBeenCalledWith('C4', calls[2][2]);
      jest.advanceTimersByTime(600);
      expect(node.triggerAttackRelease).toHaveBeenCalledTimes(3);
    } finally {
      restoreClock();
      jest.useRealTimers();
    }
  });

  it('leaves repeat velocity untouched while humanize is off', async () => {
    jest.useFakeTimers();
    const restoreClock = useMockAudioClock();
    const events: any[] = [];
    let sub: { unsubscribe: () => void } | null = null;
    try {
      await service.setInstrument('analog-warmth');
      sub = service.noteEvents$.subscribe((event) => events.push(event));
      service.setArpeggiatorRate('8n');
      service.setArpeggiatorHumanize(0);
      service.setArpeggiatorEnabled(true);
      service.triggerNoteStart(60, 0.7);
      jest.advanceTimersByTime(500);
      service.triggerNoteEnd(60);
    } finally {
      sub?.unsubscribe();
      restoreClock();
      jest.useRealTimers();
    }
    const repeats = events.filter((event) => event.type === 'on');
    expect(repeats.length).toBe(3);
    expect(repeats.every((event) => event.velocity === 0.7)).toBe(true);
  });

  it('varies repeat velocity with an accent when humanize is on', async () => {
    jest.useFakeTimers();
    const restoreClock = useMockAudioClock();
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.75);
    const events: any[] = [];
    let sub: { unsubscribe: () => void } | null = null;
    try {
      await service.setInstrument('analog-warmth');
      sub = service.noteEvents$.subscribe((event) => events.push(event));
      service.setArpeggiatorRate('8n');
      service.setArpeggiatorHumanize(0.2); // ±20%
      service.setArpeggiatorEnabled(true);
      service.triggerNoteStart(60, 0.7);
      jest.advanceTimersByTime(750);
      service.triggerNoteEnd(60);
    } finally {
      sub?.unsubscribe();
      randomSpy.mockRestore();
      restoreClock();
      jest.useRealTimers();
    }
    const repeats = events.filter((event) => event.type === 'on');
    expect(repeats.length).toBe(4);
    // Math.random() 0.75 -> factor 1 + 0.5 * 0.2 = 1.1; step 0 accented.
    expect(repeats[0].velocity).toBeCloseTo(0.77, 5);
    // Off-beats carry the 0.92 accent before the same human variation.
    expect(repeats[1].velocity).toBeCloseTo(0.7 * 0.92 * 1.1, 5);
    expect(
      repeats.every((event) => event.velocity >= 0.05 && event.velocity <= 1),
    ).toBe(true);
  });

  it('clamps humanize to 0..0.5 and persists it with the live rig', () => {
    service.setArpeggiatorHumanize(2);
    expect(service.arpeggiatorHumanize()).toBe(0.5);
    service.setArpeggiatorHumanize(-1);
    expect(service.arpeggiatorHumanize()).toBe(0);
    service.setArpeggiatorHumanize(NaN);
    expect(service.arpeggiatorHumanize()).toBe(0);
    service.setArpeggiatorHumanize(0.2);
    service.restorePerformanceState({ arpHumanize: 0.3 } as any);
    expect(service.arpeggiatorHumanize()).toBeCloseTo(0.3, 5);
  });

  it('retriggers held notes while note repeat is on and stops on release', async () => {
    jest.useFakeTimers();
    const restoreClock = useMockAudioClock();
    try {
      await service.setInstrument('analog-warmth');
      const node = (service as any).currentInstrumentNode;
      service.setArpeggiatorRate('8n'); // 120 BPM -> 250 ms
      service.setArpeggiatorEnabled(true);

      service.triggerNoteStart(60, 0.7);
      expect(node.triggerAttackRelease).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(500);
      expect(node.triggerAttackRelease).toHaveBeenCalledTimes(3);

      service.triggerNoteEnd(60);
      jest.advanceTimersByTime(1000);
      expect(node.triggerAttackRelease).toHaveBeenCalledTimes(3);
      expect((service as any).arpTimer).toBeNull();
    } finally {
      restoreClock();
      jest.useRealTimers();
    }
  });
});

describe('LiveEngineService portamento', () => {
  let service: LiveEngineService;

  const mockAudioEngine = {
    ctx: { currentTime: 0, state: 'running' } as any,
    tempo: { set: jest.fn(), value: 120 } as any,
    onScheduleStep: undefined,
    resume: jest.fn(),
    masterAnalyser: null,
    masterGain: { connect: jest.fn() },
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        LiveEngineService,
        InstrumentsService,
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        { provide: AudioEngineService, useValue: mockAudioEngine },
      ],
    });
    service = TestBed.inject(LiveEngineService);
  });

  it('starts with glide off and clamps the glide time', () => {
    expect(service.portamento()).toBe(0);
    service.setPortamento(2);
    expect(service.portamento()).toBe(0.5);
    service.setPortamento(-1);
    expect(service.portamento()).toBe(0);
    service.setPortamento(NaN);
    expect(service.portamento()).toBe(0);
  });

  it('pushes the glide time onto the live instrument', async () => {
    await service.setInstrument('analog-warmth');
    const node = (service as any).currentInstrumentNode;
    service.setPortamento(0.08);
    expect(service.portamento()).toBeCloseTo(0.08, 5);
    expect(node.set).toHaveBeenCalledWith({ portamento: 0.08 });
  });

  it('routes portamento through updateParameter like cutoff', async () => {
    await service.setInstrument('analog-warmth');
    service.updateParameter('portamento', 0.12);
    expect(service.portamento()).toBeCloseTo(0.12, 5);
    expect((service as any).currentInstrumentNode.set).toHaveBeenCalledWith({
      portamento: 0.12,
    });
  });
});
