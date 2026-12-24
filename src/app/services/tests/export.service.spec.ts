import { TestBed } from "@angular/core/testing";
import { ExportService } from "../export.service";
import { AudioEngineService, panLawGain } from "../audio-engine.service";
import { MusicManagerService } from "../music-manager.service";
import { LoggingService } from "../logging.service";
import { VideoEngineService } from "../video-engine.service";
import { PluginRegistry } from "../../studio/effects/plugin-interface";

describe("ExportService", () => {
  let service: ExportService;
  let audioEngineMock: any;
  let mediaRecorderMock: any;
  let videoEngineMock: any;
  /** Every recorder this suite created, so a test can end one mid-capture. */
  let recorders: any[] = [];

  beforeEach(() => {
    const mockCtx = {
      sampleRate: 44100,
      currentTime: 0,
      state: "running",
      destination: {} as any,
      createGain: jest.fn().mockReturnValue({
        gain: {
          value: 0,
          setTargetAtTime: jest.fn(),
          setValueAtTime: jest.fn(),
        },
        connect: jest.fn(),
      }),
      createBuffer: jest.fn().mockReturnValue({
        numberOfChannels: 2,
        length: 44100,
        sampleRate: 44100,
        getChannelData: jest.fn().mockReturnValue(new Float32Array(44100)),
      }),
      createMediaStreamDestination: jest.fn().mockReturnValue({
        stream: new MediaStream(),
      }),
      createBufferSource: jest.fn().mockReturnValue({
        buffer: null,
        connect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
      }),
      createStereoPanner: jest.fn().mockReturnValue({
        pan: { setValueAtTime: jest.fn(), value: 0 },
        connect: jest.fn(),
      }),
      resume: jest.fn(),
      createOscillator: jest.fn().mockReturnValue({
        type: "sine",
        frequency: { setValueAtTime: jest.fn(), value: 440 },
        connect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
      }),
    };

    audioEngineMock = {
      ctx: mockCtx,
      masterGain: mockCtx.createGain(),
      limiter: mockCtx.createGain(),
      captureAutomationFallback: jest.fn(),
      restoreAutomationFallback: jest.fn(),
      masterAnalyser: {
        connect: jest.fn(),
        frequencyBinCount: 1024,
        getByteFrequencyData: jest.fn(),
        getByteTimeDomainData: jest.fn(),
      },
      getContext: jest.fn().mockReturnValue(mockCtx),
      resume: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
      isPlaying: jest.fn().mockReturnValue(false),
      isRecording: jest.fn().mockReturnValue(false),
      tempo: jest.fn().mockReturnValue(124),
      scheduleOfflineNote: jest.fn(),
      getMasterStream: jest.fn().mockReturnValue({
        stream: { getAudioTracks: jest.fn().mockReturnValue([]) },
      }),
    };

    recorders = [];
    mediaRecorderMock = class {
      static isTypeSupported = jest.fn().mockReturnValue(true);
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((event: { error: Error }) => void) | null = null;
      mimeType = "audio/webm";
      state = "inactive";
      constructor(
        public stream: MediaStream,
        public options: MediaRecorderOptions = {},
      ) {
        recorders.push(this);
      }
      start = jest.fn(() => {
        this.state = "recording";
      });
      stop = jest.fn(() => {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["sample"]) });
        this.onstop?.();
      });
      fail = jest.fn((error: Error) => {
        this.state = "inactive";
        this.onerror?.({ error });
      });
    };
    (globalThis as any).MediaRecorder = mediaRecorderMock;

    videoEngineMock = {
      isPlaying: jest.fn().mockReturnValue(false),
      pause: jest.fn(),
      play: jest.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        ExportService,
        { provide: AudioEngineService, useValue: audioEngineMock },
        { provide: VideoEngineService, useValue: videoEngineMock },
        {
          provide: MusicManagerService,
          useValue: {
            playStep: jest.fn(),
          },
        },
        {
          provide: LoggingService,
          useValue: {
            system: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
          },
        },
      ],
    });
    service = TestBed.inject(ExportService);
  });

  it("should be created", () => {
    expect(service).toBeTruthy();
  });

  it("should correctly encode AudioBuffer to WAV", async () => {
    const sampleRate = 44100;
    const length = 100;
    const buffer = {
      numberOfChannels: 1,
      sampleRate: sampleRate,
      length: length,
      getChannelData: (_channel: number) => new Float32Array(length).fill(0.5),
    } as any;

    const wavArrayBuffer = await service.audioBufferToWav(buffer);
    const view = new DataView(wavArrayBuffer);

    // Check RIFF header
    expect(view.getUint8(0)).toBe("R".charCodeAt(0));
    expect(view.getUint8(1)).toBe("I".charCodeAt(0));
    expect(view.getUint8(2)).toBe("F".charCodeAt(0));
    expect(view.getUint8(3)).toBe("F".charCodeAt(0));

    // Check WAVE header
    expect(view.getUint8(8)).toBe("W".charCodeAt(0));
    expect(view.getUint8(9)).toBe("A".charCodeAt(0));
    expect(view.getUint8(10)).toBe("V".charCodeAt(0));
    expect(view.getUint8(11)).toBe("E".charCodeAt(0));

    // Check audio format at offset 20 (1 = PCM)
    expect(view.getUint16(20, true)).toBe(1);

    // Check sample rate at offset 24
    expect(view.getUint32(24, true)).toBe(sampleRate);

    // Check bits per sample at offset 34
    expect(view.getUint16(34, true)).toBe(16);
  });

  it("offline export schedules every resident window of a long streamed clip", async () => {
    const first = { duration: 4, sampleRate: 44100 } as AudioBuffer;
    const second = { duration: 4, sampleRate: 44100 } as AudioBuffer;
    const streamer = {
      setPlayhead: jest.fn(),
      getResidentBuffer: jest
        .fn()
        .mockReturnValueOnce(first)
        .mockReturnValueOnce(second),
      getResidentOffsetSeconds: jest.fn(() => 0),
      getRemainingSecondsFrom: jest.fn(() => 8),
    };
    const starts: number[][] = [];
    const offline = {
      destination: {},
      createGain: jest.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: jest.fn(),
          linearRampToValueAtTime: jest.fn(),
          setTargetAtTime: jest.fn(),
        },
        connect: jest.fn(),
      })),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => ({
        buffer: null,
        connect: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
        start: (...args: number[]) => starts.push(args),
      })),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const originalOfflineAudioContext = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn(() => offline);
    (service as any).engine.masterGain = { gain: { value: 1 } };
    (service as any).engine.tempo = jest.fn(() => 120);
    (service as any).musicManager.tracks = jest.fn(() => [
      {
        id: "stream-track",
        name: "Long sample",
        type: "audio",
        muted: false,
        soloed: false,
        gain: 1,
        pan: 0,
        notes: [],
        clips: [
          {
            type: "audio",
            start: 0,
            length: 8,
            clipStreamer: streamer,
            clipOriginSeconds: 0,
            clipLengthSeconds: 8,
            clipSampleRate: 44100,
          },
        ],
      },
    ]);
    (service as any).musicManager.activeLoopBars = jest.fn(() => 2);

    try {
      await service.renderProjectOffline();
    } finally {
      if (originalOfflineAudioContext === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = originalOfflineAudioContext;
      }
    }

    expect(starts).toEqual([
      [0, 0, 4],
      [4, 0, 4],
    ]);
    expect(streamer.setPlayhead).toHaveBeenLastCalledWith(4 * 44100);
  });

  it("offline export awaits compressed streamer windows without setPlayhead", async () => {
    const first = { duration: 4, sampleRate: 44100 } as AudioBuffer;
    const second = { duration: 4, sampleRate: 44100 } as AudioBuffer;
    const streamer = {
      isAsyncWindowed: jest.fn(() => true),
      prepareWindowAt: jest
        .fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second),
      getResidentBuffer: jest.fn(() => first),
      getResidentOffsetSeconds: jest.fn(() => 0),
      getRemainingSecondsFrom: jest.fn(() => 8),
    };
    const starts: number[][] = [];
    const offline = {
      destination: {},
      createGain: jest.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: jest.fn(),
          linearRampToValueAtTime: jest.fn(),
          setTargetAtTime: jest.fn(),
        },
        connect: jest.fn(),
      })),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => ({
        buffer: null,
        connect: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
        start: (...args: number[]) => starts.push(args),
      })),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const originalOfflineAudioContext = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn(() => offline);
    (service as any).engine.masterGain = { gain: { value: 1 } };
    (service as any).engine.tempo = jest.fn(() => 120);
    (service as any).musicManager.tracks = jest.fn(() => [
      {
        id: "compressed-stream-track",
        name: "Long compressed sample",
        type: "audio",
        muted: false,
        soloed: false,
        gain: 1,
        pan: 0,
        notes: [],
        clips: [
          {
            type: "audio",
            start: 0,
            length: 8,
            clipStreamer: streamer,
            clipOriginSeconds: 0,
            clipLengthSeconds: 8,
            clipSampleRate: 44100,
          },
        ],
      },
    ]);
    (service as any).musicManager.activeLoopBars = jest.fn(() => 2);

    try {
      await service.renderProjectOffline();
    } finally {
      if (originalOfflineAudioContext === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = originalOfflineAudioContext;
      }
    }

    expect(starts).toEqual([
      [0, 0, 4],
      [4, 0, 4],
    ]);
    expect(streamer.prepareWindowAt).toHaveBeenNthCalledWith(1, 0);
    expect(streamer.prepareWindowAt).toHaveBeenNthCalledWith(2, 0);
    expect(streamer.prepareWindowAt).toHaveBeenNthCalledWith(3, 4 * 44100);
  });

  it("bounces an audio clip's fades instead of exporting a hard edge", async () => {
    const gains: any[] = [];
    const offline = {
      destination: {},
      createGain: jest.fn(() => {
        const node = {
          gain: {
            value: 1,
            setValueAtTime: jest.fn(),
            linearRampToValueAtTime: jest.fn(),
            setTargetAtTime: jest.fn(),
          },
          connect: jest.fn(),
        };
        gains.push(node);
        return node;
      }),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => ({
        buffer: null,
        connect: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      })),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn(() => offline);
    (service as any).engine.masterGain = { gain: { value: 1 } };
    (service as any).engine.tempo = jest.fn(() => 120);
    (service as any).musicManager.activeLoopBars = jest.fn(() => 4);
    (service as any).musicManager.tracks = jest.fn(() => [
      {
        id: "vo",
        name: "Vocal",
        type: "audio",
        muted: false,
        soloed: false,
        gain: 1,
        pan: 0,
        notes: [],
        clips: [
          {
            type: "audio",
            start: 0,
            length: 4,
            fadeIn: 1,
            fadeOut: 1,
            audioData: { duration: 8, sampleRate: 44100 },
          },
        ],
      },
    ]);

    try {
      await service.renderProjectOffline();
    } finally {
      if (original === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = original;
      }
    }

    // 120 BPM → 2 s per bar: the 1-bar fades are 2 s inside the 8 s clip, so
    // the envelope is 0→1 over 0–2 s and 1→0 over 6–8 s — the live sampler's
    // ramps, now present in the bounce.
    const fader = gains.find(
      (node) => node.gain.linearRampToValueAtTime.mock.calls.length > 0,
    );
    expect(fader).toBeTruthy();
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(1, 0, 0);
    expect(fader!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(
      1,
      1,
      2,
    );
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(2, 1, 6);
    expect(fader!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(
      2,
      0,
      8,
    );
  });

  /**
   * Render one audio clip through the offline bounce and hand back every gain
   * the mocked context created, so an envelope test can pick out the clip's
   * fader (the only stage carrying ramps / a target approach).
   */
  async function renderClipBounce(clip: Record<string, unknown>) {
    const gains: any[] = [];
    const sources: any[] = [];
    const offline = {
      destination: {},
      createGain: jest.fn(() => {
        const node = {
          gain: {
            value: 1,
            setValueAtTime: jest.fn(),
            linearRampToValueAtTime: jest.fn(),
            setTargetAtTime: jest.fn(),
          },
          connect: jest.fn(),
        };
        gains.push(node);
        return node;
      }),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => {
        const node = {
          buffer: null,
          connect: jest.fn(),
          playbackRate: { setValueAtTime: jest.fn() },
          start: jest.fn(),
          stop: jest.fn(),
        };
        sources.push(node);
        return node;
      }),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn(() => offline);
    (service as any).engine.masterGain = { gain: { value: 1 } };
    (service as any).engine.tempo = jest.fn(() => 120);
    (service as any).musicManager.activeLoopBars = jest.fn(() => 4);
    (service as any).musicManager.tracks = jest.fn(() => [
      {
        id: "vo",
        name: "Vocal",
        type: "audio",
        muted: false,
        soloed: false,
        gain: 1,
        pan: 0,
        notes: [],
        clips: [clip],
      },
    ]);
    try {
      await service.renderProjectOffline();
    } finally {
      if (original === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = original;
      }
    }
    return { gains, sources };
  }

  /** Gains only, for envelope tests. */
  async function renderClipGains(clip: Record<string, unknown>) {
    return (await renderClipBounce(clip)).gains;
  }

  it("applies clip-level gain as the fade envelope's ceiling in the bounce", async () => {
    // Phase L regression: clipGain used to be stamped with a standalone
    // setValueAtTime(0.5, 0) that the envelope's own setValueAtTime(0, 0)
    // overwrote at the same instant — every ramp then targeted 1 and the
    // clip gain silently vanished from the export.
    const gains = await renderClipGains({
      type: "audio",
      start: 0,
      length: 4,
      fadeIn: 1,
      fadeOut: 1,
      clipGain: 0.5,
      audioData: { duration: 8, sampleRate: 44100 },
    });

    const fader = gains.find(
      (node) => node.gain.linearRampToValueAtTime.mock.calls.length > 0,
    );
    expect(fader).toBeTruthy();
    // 120 BPM → 2 s per bar: the envelope is 0 → 0.5 over the 2 s fade-in,
    // holds at clipGain, then 0.5 → 0 over the last 2 s — the live
    // triggerSampler shape with velocity = t.gain * clipGain (gain 1 here).
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(1, 0, 0);
    expect(fader!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(
      1,
      0.5,
      2,
    );
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(2, 0.5, 6);
    expect(fader!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(
      2,
      0,
      8,
    );
  });

  it("renders a persisted equal-power crossfade without a centre dip", async () => {
    const gains = await renderClipGains({
      type: "audio",
      start: 0,
      length: 4,
      fadeIn: 1,
      fadeOut: 1,
      fadeCurve: "equalPower",
      audioData: { duration: 8, sampleRate: 44100 },
    });

    const fader = gains.find(
      (node) => node.gain.linearRampToValueAtTime.mock.calls.length > 0,
    );
    expect(fader).toBeTruthy();
    const calls = fader!.gain.linearRampToValueAtTime.mock.calls;
    expect(calls).toHaveLength(48);
    const midpointIn = calls.find(([, time]) => Math.abs(time - 1) < 1e-9);
    const midpointOut = calls.find(([, time]) => Math.abs(time - 7) < 1e-9);
    expect(midpointIn?.[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(midpointOut?.[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(calls.find(([, time]) => Math.abs(time - 2) < 1e-9)?.[0]).toBe(1);
    expect(calls.find(([, time]) => Math.abs(time - 8) < 1e-9)?.[0]).toBe(0);
  });

  it("time-stretches a clip by its original tempo in the bounce", async () => {
    const rate = jest.fn(() => 1.5);
    (service as any).engine.calculatePlaybackRate = rate;

    const { sources } = await renderClipBounce({
      type: "audio",
      start: 0,
      length: 4,
      originalBpm: 80,
      audioData: { duration: 8, sampleRate: 44100 },
    });

    // The clip was recorded at 80 BPM in a 120 BPM project; playing it at
    // unity speed made the export drift against the arrangement.
    expect(rate).toHaveBeenCalledWith(80);
    expect(sources).toHaveLength(1);
    expect(sources[0].playbackRate.setValueAtTime).toHaveBeenCalledWith(1.5, 0);
  });

  it("starts a clip from its saved offset and bounds it to the buffer", async () => {
    const { sources } = await renderClipBounce({
      type: "audio",
      start: 0,
      length: 4,
      offset: 0.75,
      audioData: { duration: 8, sampleRate: 44100 },
    });

    // 4 bars at 120 BPM is 8 s, but only 7.25 s of the buffer is left after
    // the 0.75 s offset, so the source starts late and stops at the end.
    expect(sources).toHaveLength(1);
    expect(sources[0].start).toHaveBeenCalledWith(0, 0.75, 7.25);
    expect(sources[0].playbackRate.setValueAtTime).toHaveBeenCalledWith(1, 0);
  });

  it("reverses a clip's buffer before it is scheduled", async () => {
    const reversedBuffer = { duration: 8, sampleRate: 44100 } as AudioBuffer;
    // Exactly representable in Float32, so the comparison is exact.
    const channel = Float32Array.from([0.25, 0.5, 1]);
    const reverseBuffer = jest.fn(
      (buffer: AudioBuffer, reverse: (channelIndex: number, src: any) => Float32Array) => {
        const flipped = reverse(0, { getChannelData: () => channel });
        expect(Array.from(flipped)).toEqual([1, 0.5, 0.25]);
        return reversedBuffer;
      },
    );
    (service as any).engine.reverseBuffer = reverseBuffer;

    const source = { duration: 8, sampleRate: 44100 } as AudioBuffer;
    const { sources } = await renderClipBounce({
      type: "audio",
      start: 0,
      length: 4,
      reversed: true,
      audioData: source,
    });

    // The scheduled source must read the flipped buffer, not the original.
    expect(reverseBuffer).toHaveBeenCalledWith(source, expect.any(Function));
    expect(sources).toHaveLength(1);
    expect(sources[0].buffer).toBe(reversedBuffer);
  });

  it("leaves a streamed clip forward even when it is marked reversed", async () => {
    const resident = {
      duration: 1,
      length: 48000,
      sampleRate: 48000,
      numberOfChannels: 2,
      getChannelData: () => new Float32Array(48000),
    };
    const streamer = {
      setPlayhead: jest.fn(),
      getResidentBuffer: jest.fn(() => resident),
      getResidentOffsetSeconds: jest.fn(() => 0),
      getRemainingSecondsFrom: jest.fn(() => 1),
    };
    const reverseBuffer = jest.fn();
    (service as any).engine.reverseBuffer = reverseBuffer;

    const { sources } = await renderClipBounce({
      type: "audio",
      start: 0,
      length: 4,
      reversed: true,
      clipStreamer: streamer,
      clipOriginSeconds: 0,
      clipSampleRate: 48000,
    });

    // Only the resident window is in memory; reversing a whole take would need
    // the file, so a streamed clip is exported forward.
    expect(reverseBuffer).not.toHaveBeenCalled();
    expect(sources).toHaveLength(1);
    expect(sources[0].buffer).toBe(resident);
  });

  it("exports a restored clip with a serialized clipStreamer stub from its cached buffer", async () => {
    const restored = {
      duration: 8,
      length: 8 * 44100,
      sampleRate: 44100,
      numberOfChannels: 2,
      getChannelData: () => new Float32Array(8 * 44100),
    } as AudioBuffer;
    const manager = (service as any).musicManager;
    const previousCache = manager.stemAudioCache;
    manager.stemAudioCache = new Map([["restored-clip", restored]]);

    try {
      const { sources } = await renderClipBounce({
        type: "audio",
        start: 0,
        length: 4,
        audioRefId: "restored-clip",
        clipStreamer: {
          sourceUrl: "blob:https://dead/stream",
          compressed: { totalFrames: 8 * 48000, windowFrames: 2 * 48000 },
        },
        clipOriginSeconds: 2,
        clipLengthSeconds: 2,
      });

      expect(sources).toHaveLength(1);
      expect(sources[0].buffer).toBe(restored);
      // Read position comes from the saved stream origin, not source start.
      expect(sources[0].start).toHaveBeenCalledWith(0, 2, 2);
    } finally {
      manager.stemAudioCache = previousCache;
    }
  });

  it("uses meter-aware bar starts and lengths for audio clips", async () => {
    const engine = (service as any).engine;
    const stepAtBar = jest.fn((bar: number) =>
      bar <= 2 ? bar * 16 : 32 + (bar - 2) * 12,
    );
    const stepsForBars = jest.fn((startBar: number, bars: number) => {
      let total = 0;
      for (let offset = 0; offset < bars; offset++) {
        total += startBar + offset < 2 ? 16 : 12;
      }
      return total;
    });
    engine.stepAtBar = stepAtBar;
    engine.stepsForBars = stepsForBars;
    engine.barCountForStep = jest.fn((step: number) => Math.ceil(step / 12));

    await renderClipGains({
      type: "audio",
      start: 2,
      length: 2,
      fadeIn: 1,
      fadeOut: 1,
      audioData: { duration: 8, sampleRate: 44100 },
    });

    expect(stepAtBar).toHaveBeenCalledWith(2);
    expect(stepsForBars).toHaveBeenCalledWith(2, 2);
  });

  it("retimes export duration and fades through meter and tempo changes", async () => {
    const gains: any[] = [];
    const contexts: any[][] = [];
    const offline = {
      destination: {},
      createGain: jest.fn(() => {
        const node = {
          gain: {
            value: 1,
            setValueAtTime: jest.fn(),
            linearRampToValueAtTime: jest.fn(),
            setTargetAtTime: jest.fn(),
          },
          connect: jest.fn(),
        };
        gains.push(node);
        return node;
      }),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => ({
        buffer: null,
        connect: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      })),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn((...args: any[]) => {
      contexts.push(args);
      return offline;
    });

    const engine = (service as any).engine;
    engine.masterGain = { gain: { value: 1 } };
    engine.tempo = jest.fn(() => 120);
    engine.getTempoMap = jest.fn(() => [
      { step: 0, bpm: 120 },
      { step: 32, bpm: 60 },
    ]);
    engine.stepAtBar = jest.fn((bar: number) =>
      bar <= 2 ? bar * 16 : 32 + (bar - 2) * 12,
    );
    engine.stepsForBars = jest.fn((startBar: number, bars: number) =>
      engine.stepAtBar(startBar + bars) - engine.stepAtBar(startBar),
    );
    engine.barCountForStep = jest.fn((step: number) =>
      [0, 16, 32, 44, 56].filter((boundary) => boundary < step).length || 1,
    );
    (service as any).musicManager.activeLoopBars = jest.fn(() => 4);
    (service as any).musicManager.tracks = jest.fn(() => [
      {
        id: "vo",
        name: "Vocal",
        type: "audio",
        muted: false,
        soloed: false,
        gain: 1,
        pan: 0,
        notes: [],
        clips: [
          {
            type: "audio",
            start: 2,
            length: 2,
            fadeIn: 1,
            fadeOut: 1,
            audioData: { duration: 8, sampleRate: 44100 },
          },
        ],
      },
    ]);

    try {
      await service.renderProjectOffline();
    } finally {
      if (original === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = original;
      }
    }

    // Bar 2 starts at step 32; two 3/4 bars end at 56. The tempo drops to
    // 60 BPM there, so the six-second clip spans 4 s to 10 s and each
    // one-bar fade is three seconds, with the render tail ending at 11 s.
    expect(engine.stepAtBar).toHaveBeenCalledWith(2);
    expect(engine.stepsForBars).toHaveBeenCalledWith(2, 2);
    expect(contexts[0]).toEqual([2, 11 * 44100, 44100]);
    const fader = gains.find(
      (node) => node.gain.linearRampToValueAtTime.mock.calls.length > 0,
    );
    expect(fader).toBeTruthy();
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(1, 0, 4);
    expect(fader!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(1, 1, 7);
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(2, 1, 7);
    expect(fader!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(2, 0, 10);
  });

  it("retimes a clip across a ramped tempo and meter boundary in the bounce", async () => {
    const gains: any[] = [];
    const contexts: any[][] = [];
    const offline = {
      destination: {},
      createGain: jest.fn(() => {
        const node = {
          gain: {
            value: 1,
            setValueAtTime: jest.fn(),
            linearRampToValueAtTime: jest.fn(),
            setTargetAtTime: jest.fn(),
          },
          connect: jest.fn(),
        };
        gains.push(node);
        return node;
      }),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => ({
        buffer: null,
        connect: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      })),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn((...args: any[]) => {
      contexts.push(args);
      return offline;
    });

    const engine = (service as any).engine;
    engine.masterGain = { gain: { value: 1 } };
    engine.tempo = jest.fn(() => 120);
    engine.getTempoMap = jest.fn(() => [
      { step: 0, bpm: 120, curve: 'ramp' },
      { step: 16, bpm: 60 },
    ]);
    engine.stepAtBar = jest.fn((bar: number) => {
      const bars = [0, 16, 28, 40];
      return bars[Math.min(bar, bars.length - 1)];
    });
    engine.stepsForBars = jest.fn((startBar: number, bars: number) =>
      engine.stepAtBar(startBar + bars) - engine.stepAtBar(startBar),
    );
    engine.barCountForStep = jest.fn((step: number) =>
      [0, 16, 28, 40].filter((boundary) => boundary < step).length || 1,
    );
    (service as any).musicManager.activeLoopBars = jest.fn(() => 3);
    (service as any).musicManager.tracks = jest.fn(() => [
      {
        id: "vo",
        name: "Vocal",
        type: "audio",
        muted: false,
        soloed: false,
        gain: 1,
        pan: 0,
        notes: [],
        clips: [
          {
            type: "audio",
            start: 0,
            length: 3,
            fadeIn: 1,
            fadeOut: 1,
            audioData: { duration: 12, sampleRate: 44100 },
          },
        ],
      },
    ]);

    try {
      await service.renderProjectOffline();
    } finally {
      if (original === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = original;
      }
    }

    // The 120→60 ramp integrates to 4 ln 2 seconds for the first bar, then
    // 60 BPM makes the two 3/4 bars six seconds. The one-bar fades are
    // 4 ln 2 s and 3 s, and the render adds a one-second tail.
    const rampBar = 4 * Math.log(2);
    const fader = gains.find(
      (node) => node.gain.linearRampToValueAtTime.mock.calls.length > 0,
    );
    expect(fader).toBeTruthy();
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(1, 0, 0);
    const fadeIn = fader!.gain.linearRampToValueAtTime.mock.calls[0];
    expect(fadeIn[0]).toBe(1);
    expect(fadeIn[1]).toBeCloseTo(rampBar, 6);
    const hold = fader!.gain.setValueAtTime.mock.calls[1];
    expect(hold[0]).toBe(1);
    expect(hold[1]).toBeCloseTo(rampBar + 3, 6);
    const fadeOut = fader!.gain.linearRampToValueAtTime.mock.calls[1];
    expect(fadeOut[0]).toBe(0);
    expect(fadeOut[1]).toBeCloseTo(rampBar + 6, 6);
    expect(contexts[0][2]).toBe(44100);
    expect(contexts[0][1]).toBe(Math.ceil((rampBar + 7) * 44100));
  });

  it("keeps ramped export timing additive across subwindows", () => {
    const engine = (service as any).engine;
    engine.tempo = jest.fn(() => 120);
    engine.getTempoMap = jest.fn(() => [
      { step: 0, bpm: 120, curve: "ramp" },
      { step: 16, bpm: 60 },
    ]);

    const timing = (service as any).buildTempoTimeline();
    const whole = timing.secondsForSteps(0, 16);
    expect(timing.secondsForSteps(0, 8) + timing.secondsForSteps(8, 8))
      .toBeCloseTo(whole, 9);
    expect(whole).toBeCloseTo(4 * Math.log(2), 9);
  });

  it("applies clip-level gain when the clip has no fades", async () => {
    const gains = await renderClipGains({
      type: "audio",
      start: 0,
      length: 4,
      clipGain: 0.5,
      audioData: { duration: 8, sampleRate: 44100 },
    });

    const fader = gains.find(
      (node) => node.gain.setTargetAtTime.mock.calls.length > 0,
    );
    expect(fader).toBeTruthy();
    // The no-fade branch mirrors triggerSampler: zero the stage, then a
    // 5 ms approach to clipGain — not to full scale.
    expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(1, 0, 0);
    expect(fader!.gain.setTargetAtTime).toHaveBeenNthCalledWith(
      1,
      0.5,
      0,
      0.005,
    );
  });

  it("renders a 48 kHz master at 48 kHz instead of relabelling a 44.1 kHz bounce", async () => {
    const offline = {
      destination: {},
      createGain: jest.fn(() => ({
        gain: { value: 1 },
        connect: jest.fn(),
      })),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => ({
        buffer: null,
        connect: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      })),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const contexts: any[][] = [];
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn((...args: any[]) => {
      contexts.push(args);
      return offline;
    });
    (service as any).engine.masterGain = { gain: { value: 1 } };
    (service as any).engine.tempo = jest.fn(() => 120);
    (service as any).musicManager.activeLoopBars = jest.fn(() => 2);
    (service as any).musicManager.tracks = jest.fn(() => []);

    const percents: number[] = [];
    try {
      await service.renderProjectOffline({
        sampleRate: 48000,
        onProgress: (percent) => percents.push(percent),
      });
    } finally {
      if (original === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = original;
      }
    }

    // 2 bars at 120 BPM = 4 s, plus the 1 s tail: 5 s of frames at 48 kHz.
    expect(contexts).toEqual([[2, 5 * 48000, 48000]]);
    expect(percents[0]).toBe(8);
    expect(percents.at(-1)).toBe(92);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
  });

  it("renders only the requested tracks and can ignore solo for a stem set", async () => {
    const offline = {
      destination: {},
      createGain: jest.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: jest.fn(),
          linearRampToValueAtTime: jest.fn(),
          setTargetAtTime: jest.fn(),
        },
        connect: jest.fn(),
      })),
      createStereoPanner: jest.fn(() => ({
        pan: { value: 0 },
        connect: jest.fn(),
      })),
      createBufferSource: jest.fn(() => ({
        buffer: null,
        connect: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
        start: jest.fn(),
        stop: jest.fn(),
      })),
      startRendering: jest.fn().mockResolvedValue({}),
    };
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn(() => offline);
    const schedule = audioEngineMock.scheduleOfflineNote as jest.Mock;
    schedule.mockClear();
    (service as any).engine.masterGain = { gain: { value: 1 } };
    (service as any).engine.tempo = jest.fn(() => 120);
    (service as any).musicManager.activeLoopBars = jest.fn(() => 2);
    (service as any).musicManager.tracks = jest.fn(() => [
      {
        id: "a",
        name: "Lead",
        type: "midi",
        muted: false,
        soloed: false,
        gain: 1,
        pan: 0,
        synthParams: { type: "sine" },
        clips: [],
        notes: [{ midi: 60, step: 0, length: 4, velocity: 0.8 }],
      },
      {
        id: "b",
        name: "Soloed pad",
        type: "midi",
        muted: false,
        soloed: true,
        gain: 1,
        pan: 0,
        synthParams: { type: "sine" },
        clips: [],
        notes: [{ midi: 67, step: 0, length: 4, velocity: 0.8 }],
      },
    ]);

    try {
      // Stem render: one track, even though the other track is soloed.
      await service.renderProjectOffline({ onlyTrackIds: new Set(["a"]) });
      expect(schedule).toHaveBeenCalledTimes(1);

      // Full render with solo respected: only the soloed pad.
      schedule.mockClear();
      await service.renderProjectOffline();
      expect(schedule).toHaveBeenCalledTimes(1);

      // Full render ignoring solo: every track.
      schedule.mockClear();
      await service.renderProjectOffline({ ignoreSolo: true });
      expect(schedule).toHaveBeenCalledTimes(2);
    } finally {
      if (original === undefined) {
        delete (globalThis as any).OfflineAudioContext;
      } else {
        (globalThis as any).OfflineAudioContext = original;
      }
    }
  });

  it("exportStems bundles the master plus one WAV per unmuted track", async () => {
    const stemBuffer = {
      numberOfChannels: 1,
      sampleRate: 44100,
      length: 32,
      getChannelData: () => new Float32Array(32).fill(0.25),
    } as unknown as AudioBuffer;
    jest.spyOn(service, "renderProjectOffline").mockResolvedValue(stemBuffer);
    const download = jest
      .spyOn(service, "downloadBlob")
      .mockImplementation(() => {});
    (service as any).musicManager.tracks = () => [
      {
        id: "t1",
        name: "Lead",
        type: "midi",
        muted: false,
        notes: [],
        clips: [],
      },
      {
        id: "t2",
        name: "Vocal",
        type: "audio",
        muted: false,
        notes: [],
        clips: [],
      },
      {
        id: "t3",
        name: "Muted",
        type: "midi",
        muted: true,
        notes: [],
        clips: [],
      },
      {
        id: "bus1",
        name: "Drum Bus",
        type: "bus",
        muted: false,
        notes: [],
        clips: [],
      },
    ];

    const wavDepth = jest.spyOn(service, "audioBufferToWav");
    const zip = await service.exportStems();

    // Stems are delivery files, so every entry is written at 24-bit.
    expect(wavDepth).toHaveBeenCalledTimes(3);
    expect(wavDepth.mock.calls.every(([, depth]) => depth === 24)).toBe(true);

    // Master + the two audible tracks; muted tracks and buses are skipped.
    expect(service.renderProjectOffline).toHaveBeenCalledTimes(3);
    expect(service.renderProjectOffline).toHaveBeenNthCalledWith(1, {
      sampleRate: 44100,
    });
    expect(service.renderProjectOffline).toHaveBeenNthCalledWith(2, {
      onlyTrackIds: new Set(["t1"]),
      ignoreSolo: true,
      sampleRate: 44100,
    });
    expect(service.renderProjectOffline).toHaveBeenNthCalledWith(3, {
      onlyTrackIds: new Set(["t2"]),
      ignoreSolo: true,
      sampleRate: 44100,
    });
    expect(zip.type).toBe("application/zip");
    expect(zip.size).toBeGreaterThan(0);
    expect(download).toHaveBeenCalledWith(
      zip,
      expect.stringMatching(/_124BPM_stems_\d+\.zip$/),
    );
  });

  it("starts live recording and creates a media stream destination", () => {
    const { recorder, result } = service.startLiveRecording();

    expect(audioEngineMock.ctx.createMediaStreamDestination).toHaveBeenCalled();
    expect(audioEngineMock.masterGain.connect).toHaveBeenCalled();
    expect(recorder).toBeDefined();
    expect(recorder.start).toHaveBeenCalled();

    recorder.stop();
    return expect(result).resolves.toBeInstanceOf(Blob);
  });

  it("can stop a live recording and receive a blob", async () => {
    const { recorder, result } = service.startLiveRecording();

    recorder.stop();
    const blob = await result;
    expect(blob).toBeInstanceOf(Blob);
  });

  it("captures the preview canvas into a real video recording", async () => {
    const canvas = {
      captureStream: jest.fn().mockReturnValue({ addTrack: jest.fn() }),
    } as unknown as HTMLCanvasElement;

    const { recorder, result } = await service.startVideoExport(canvas, {
      fps: 30,
    });

    expect(canvas.captureStream).toHaveBeenCalledWith(30);
    expect(recorder).toBeDefined();
    expect(typeof recorder.stop).toBe("function");

    recorder.stop();
    const blob = await result;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
  });

  it("refuses a canvas that cannot be captured", async () => {
    await expect(
      service.startVideoExport({} as HTMLCanvasElement),
    ).rejects.toThrow(/Canvas capture/);
  });

  it("sums a tapped clip into the export track and reports its container", async () => {
    audioEngineMock.ctx.createMediaStreamDestination.mockReturnValueOnce({
      stream: { getAudioTracks: () => [{ id: "mix-audio" }] },
    });
    const addTrack = jest.fn();
    const canvas = {
      captureStream: jest.fn().mockReturnValue({ addTrack }),
    } as unknown as HTMLCanvasElement;
    const clipAudio = { connect: jest.fn() };

    const session = await service.startVideoExport(canvas, {
      clipAudio: clipAudio as unknown as AudioNode,
    });

    // The clip's own soundtrack has to reach the recording, or a take with
    // dialogue in it downloads silent.
    expect(clipAudio.connect).toHaveBeenCalled();
    expect(addTrack).toHaveBeenCalledWith(
      expect.objectContaining({ id: "mix-audio" }),
    );
    // The caller names the file from this, so it cannot guess `.webm`.
    expect(session.mimeType).toMatch(/webm/);

    session.recorder.stop();
    await session.result;
  });

  it("declines a clip it cannot tap instead of throwing", () => {
    expect(service.connectClipAudio({} as HTMLMediaElement)).toBe(false);
    expect(() => service.setClipAudioLevel(1)).not.toThrow();
  });

  /**
   * A capture always rolls the timeline, but it can also end on a path the
   * caller's capture window never sees. The transport has to be handed back
   * either way, otherwise the timeline is left rolling with no export to show.
   */
  describe("transport handoff around a capture", () => {
    const canvas = () =>
      ({
        captureStream: jest.fn().mockReturnValue({ addTrack: jest.fn() }),
      }) as unknown as HTMLCanvasElement;

    it("stops the timeline when the recorder ends before the capture window", async () => {
      // Transport idle before the take: it must be idle again afterwards.
      videoEngineMock.isPlaying.mockReturnValue(false);

      const { result } = await service.startVideoExport(canvas());
      recorders[0].fail(new Error("display track ended"));

      await expect(result).rejects.toThrow("display track ended");
      expect(videoEngineMock.pause).toHaveBeenCalled();
      expect(videoEngineMock.play).not.toHaveBeenCalled();
    });

    it("resumes the timeline when it was rolling before the take", async () => {
      videoEngineMock.isPlaying.mockReturnValue(true);

      const { result } = await service.startVideoExport(canvas());
      recorders[0].fail(new Error("recorder crashed"));

      await expect(result).rejects.toThrow("recorder crashed");
      expect(videoEngineMock.pause).toHaveBeenCalled();
      expect(videoEngineMock.play).toHaveBeenCalled();
    });

    it("hands the transport back after a normal stop without resuming", async () => {
      videoEngineMock.isPlaying.mockReturnValue(false);

      const { recorder, result } = await service.startVideoExport(canvas());
      recorder.stop();
      await result;

      // A late `onerror` must not roll the timeline a second time.
      recorders[0].fail(new Error("late error"));

      expect(videoEngineMock.pause).toHaveBeenCalledTimes(1);
      expect(videoEngineMock.play).not.toHaveBeenCalled();
    });
  });
  /**
   * Offline bounce — automation and aux sends.
   *
   * The renderer used to follow the static mix only: a lane drew a curve that
   * song playback honoured and the bounce dropped, and a raised send added a
   * dry copy of the track because no return existed offline. These tests drive
   * the real renderer against a recording context and read the ramps it wrote.
   */
  describe("offline bounce: automation and aux sends", () => {
    const param = () => ({
      value: 0,
      setValueAtTime: jest.fn(),
      linearRampToValueAtTime: jest.fn(),
      setTargetAtTime: jest.fn(),
    });

    function recordingContext() {
      const gains: any[] = [];
      const panners: any[] = [];
      const filters: any[] = [];
      const convolvers: any[] = [];
      const delays: any[] = [];
      const offline = {
        destination: {},
        createGain: jest.fn(() => {
          const node = { gain: param(), connect: jest.fn() };
          gains.push(node);
          return node;
        }),
        createStereoPanner: jest.fn(() => {
          const node = { pan: param(), connect: jest.fn() };
          panners.push(node);
          return node;
        }),
        createChannelSplitter: jest.fn(() => ({ connect: jest.fn() })),
        createChannelMerger: jest.fn(() => ({ connect: jest.fn() })),
        createBiquadFilter: jest.fn(() => {
          const node = {
            type: "lowpass",
            frequency: param(),
            Q: param(),
            connect: jest.fn(),
          };
          filters.push(node);
          return node;
        }),
        createConvolver: jest.fn(() => {
          const node = { buffer: null, connect: jest.fn() };
          convolvers.push(node);
          return node;
        }),
        createDelay: jest.fn(() => {
          const node = { delayTime: param(), connect: jest.fn() };
          delays.push(node);
          return node;
        }),
        createBufferSource: jest.fn(() => ({
          buffer: null,
          connect: jest.fn(),
          playbackRate: { setValueAtTime: jest.fn() },
          start: jest.fn(),
          stop: jest.fn(),
        })),
        startRendering: jest.fn().mockResolvedValue({}),
      };
      return { offline, gains, panners, filters, convolvers, delays };
    }

    function installWorklet(recording: ReturnType<typeof recordingContext>) {
      const nodes: any[] = [];
      const original = (globalThis as any).AudioWorkletNode;
      class FakeWorkletNode {
        port = { postMessage: jest.fn(), onmessage: null };
        connect = jest.fn();
        disconnect = jest.fn();
        constructor(
          public context: any,
          public name: string,
          public options: any,
        ) {
          nodes.push(this);
        }
      }
      (globalThis as any).AudioWorkletNode = FakeWorkletNode;
      (recording.offline as any).audioWorklet = {
        addModule: jest.fn().mockResolvedValue(undefined),
      };
      return {
        nodes,
        restore: () => {
          if (original === undefined) {
            delete (globalThis as any).AudioWorkletNode;
          } else {
            (globalThis as any).AudioWorkletNode = original;
          }
        },
      };
    }

    function lane(
      parameter: string,
      points: Array<{ time: number; value: number }>,
      trackId = "lead",
      interpolation: "linear" | "step" | "smooth" | "bezier" = "linear",
    ) {
      return {
        id: `lane-${trackId}-${parameter}-${interpolation}`,
        target: { trackId, parameter },
        points,
        enabled: true,
        interpolation,
        modulationDepth: 0,
      };
    }

    /**
     * Read a scheduled `AudioParam` back as the value it holds at `time`.
     *
     * `setValueAtTime` holds from its event onward while
     * `linearRampToValueAtTime` travels to its target from the previous event,
     * matching the offline context — so a step lane is not read as a glide.
     */
    function curveValueAt(param: any, time: number): number | null {
      const events = [
        ...param.setValueAtTime.mock.calls.map(
          ([value, at]: [number, number]) => ({ at, value, ramp: false }),
        ),
        ...param.linearRampToValueAtTime.mock.calls.map(
          ([value, at]: [number, number]) => ({ at, value, ramp: true }),
        ),
      ].sort((a, b) => a.at - b.at || Number(a.ramp) - Number(b.ramp));
      if (events.length === 0) return null;
      let index = -1;
      for (let i = 0; i < events.length; i += 1) {
        if (events[i].at <= time + 1e-9) index = i;
      }
      if (index < 0) return events[0].ramp ? null : events[0].value;
      const current = events[index];
      const next = events[index + 1];
      if (next?.ramp && next.at > current.at) {
        const span = next.at - current.at;
        const ratio = Math.max(0, Math.min(1, (time - current.at) / span));
        return current.value + (next.value - current.value) * ratio;
      }
      return current.value;
    }

    function track(overrides: Record<string, unknown> = {}) {
      return {
        id: "lead",
        name: "Lead",
        type: "midi",
        muted: false,
        soloed: false,
        gain: 0.8,
        volume: 0.8,
        pan: 0,
        sendA: 0,
        sendB: 0,
        notes: [],
        clips: [],
        synthParams: { type: "sine" },
        ...overrides,
      };
    }

    async function render(
      recording: ReturnType<typeof recordingContext>,
      tracks: any[],
      options: Record<string, unknown> = {},
    ) {
      const original = (globalThis as any).OfflineAudioContext;
      (globalThis as any).OfflineAudioContext = jest.fn(
        () => recording.offline,
      );
      (service as any).engine.masterGain = { gain: { value: 1 } };
      (service as any).engine.tempo = jest.fn(() => 120);
      (service as any).musicManager.tracks = jest.fn(() => tracks);
      (service as any).musicManager.activeLoopBars = jest.fn(() => 4);
      try {
        await service.renderProjectOffline(options);
      } finally {
        if (original === undefined) {
          delete (globalThis as any).OfflineAudioContext;
        } else {
          (globalThis as any).OfflineAudioContext = original;
        }
      }
    }

    it("bounces a level lane onto the channel fader instead of the static gain", async () => {
      const recording = recordingContext();
      (service as any).automation.lanes.set([
        lane("volume", [
          { time: 0, value: 0.2 },
          { time: 4, value: 1 },
        ]),
      ]);

      await render(recording, [track()]);

      // 120 BPM, 4 bars → the render is 9 s long; the lane is 0 → 4 s and then
      // holds. The fader is the only stage carrying ramps in this bounce.
      const fader = recording.gains.find(
        (node) => node.gain.linearRampToValueAtTime.mock.calls.length > 0,
      );
      expect(fader).toBeTruthy();
      expect(fader!.gain.setValueAtTime).toHaveBeenNthCalledWith(1, 0.2, 0);
      const midpoint = fader!.gain.linearRampToValueAtTime.mock.calls.find(
        ([, time]: [number, number]) => Math.abs(time - 2) < 0.001,
      );
      expect(midpoint?.[0]).toBeCloseTo(0.6, 5);
      const last = fader!.gain.linearRampToValueAtTime.mock.calls.at(-1)!;
      expect(last[0]).toBeCloseTo(1, 5);
    });

    it("bounces pan and cutoff lanes onto the channel's own stages", async () => {
      const recording = recordingContext();
      (service as any).automation.lanes.set([
        lane("pan", [
          { time: 0, value: 0 },
          { time: 4, value: -1 },
        ]),
        lane("cutoff", [
          { time: 0, value: 20000 },
          { time: 4, value: 200 },
        ]),
      ]);

      await render(recording, [track()]);

      expect(recording.panners).toHaveLength(1);
      const panRamps = recording.panners[0].pan.linearRampToValueAtTime.mock.calls;
      expect(panRamps.at(-1)![0]).toBeCloseTo(-1, 5);

      expect(recording.filters).toHaveLength(1);
      const cutoffRamps =
        recording.filters[0].frequency.linearRampToValueAtTime.mock.calls;
      expect(cutoffRamps.at(-1)![0]).toBeCloseTo(200, 5);
    });

    it("bounces a stereoWidth lane onto the mid/side side gains", async () => {
      const recording = recordingContext();
      (service as any).automation.lanes.set([
        lane("stereoWidth", [
          { time: 0, value: 0 },
          { time: 4, value: 1 },
        ]),
      ]);

      try {
        await render(recording, [track({ stereoWidth: 0 })]);
      } finally {
        (service as any).automation.lanes.set([]);
      }

      const sideL = recording.gains.find(
        (node) =>
          node.gain.linearRampToValueAtTime.mock.calls.length > 0 &&
          node.gain.value === 1,
      );
      const sideR = recording.gains.find(
        (node) =>
          node.gain.linearRampToValueAtTime.mock.calls.length > 0 &&
          node.gain.value === -1,
      );
      expect(sideL).toBeTruthy();
      expect(sideR).toBeTruthy();
      expect(curveValueAt(sideL!.gain, 2)).toBeCloseTo(1.5, 5);
      expect(curveValueAt(sideR!.gain, 2)).toBeCloseTo(-1.5, 5);
      expect(curveValueAt(sideL!.gain, 4)).toBeCloseTo(2, 5);
      expect(curveValueAt(sideR!.gain, 4)).toBeCloseTo(-2, 5);
    });

    it("feeds a raised send into a real reverb return in the bounce", async () => {
      const recording = recordingContext();
      const impulse = { duration: 2, sampleRate: 44100 } as AudioBuffer;
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.375, feedback: 0.32, dampingHz: 3200, wet: 0.45 },
      }));

      await render(recording, [track({ sendA: 0.4, sendB: 0.5 })]);

      // Both returns exist, with the live convolver's own impulse and the
      // echo's tempo-synced delay — not a dry copy of the track.
      expect(recording.convolvers).toHaveLength(1);
      expect(recording.convolvers[0].buffer).toBe(impulse);
      expect(recording.delays).toHaveLength(1);
      expect(recording.delays[0].delayTime.value).toBeCloseTo(0.375, 5);
      // The send tap itself sits post-fader at the model's level.
      const tap = recording.gains.find((node) => node.gain.value === 0.4);
      expect(tap).toBeTruthy();
    });

    it("feeds sends C and D into chorus and room returns in the bounce", async () => {
      const recording = recordingContext();
      const reverbImpulse = { duration: 2, sampleRate: 44100 } as AudioBuffer;
      const roomImpulse = { duration: 0.9, sampleRate: 44100 } as AudioBuffer;
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse: reverbImpulse,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.375, feedback: 0.32, dampingHz: 3200, wet: 0.45 },
        chorus: { delaySeconds: 0.02, depthSeconds: 0.004, rateHz: 0.8, wet: 0.55 },
        room: { impulse: roomImpulse, wet: 0.38 },
      }));

      await render(recording, [track({ sendC: 0.3, sendD: 0.2 })]);

      expect(recording.delays).toHaveLength(1);
      expect(recording.delays[0].delayTime.value).toBeCloseTo(0.02, 5);
      expect(recording.convolvers).toHaveLength(1);
      expect(recording.convolvers[0].buffer).toBe(roomImpulse);
      expect(recording.gains.some((node) => node.gain.value === 0.3)).toBe(true);
      expect(recording.gains.some((node) => node.gain.value === 0.2)).toBe(true);
    });

    it("feeds sends E-H into plate, ping-pong, flanger and spring returns in the bounce", async () => {
      const recording = recordingContext();
      const plateImpulse = { duration: 1.4, sampleRate: 44100 } as AudioBuffer;
      const springImpulse = { duration: 0.8, sampleRate: 44100 } as AudioBuffer;
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse: plateImpulse,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.375, feedback: 0.32, dampingHz: 3200, wet: 0.45 },
        chorus: { delaySeconds: 0.02, depthSeconds: 0.004, rateHz: 0.8, wet: 0.55 },
        room: { impulse: plateImpulse, wet: 0.38 },
        plate: { impulse: plateImpulse, wet: 0.35 },
        pingPong: { delaySeconds: 0.28, feedback: 0.32, dampingHz: 2800, wet: 0.4 },
        flanger: { delaySeconds: 0.004, depthSeconds: 0.002, rateHz: 0.25, feedback: 0.45, wet: 0.45 },
        spring: { impulse: springImpulse, wet: 0.3 },
      }));

      await render(recording, [
        track({ sendE: 0.11, sendF: 0.12, sendG: 0.13, sendH: 0.14 }),
      ]);

      expect(recording.convolvers).toHaveLength(2);
      expect(recording.convolvers.map((node) => node.buffer)).toEqual([
        plateImpulse,
        springImpulse,
      ]);
      expect(recording.delays).toHaveLength(3);
      expect(recording.delays[0].delayTime.value).toBeCloseTo(0.28, 5);
      expect(recording.delays[1].delayTime.value).toBeCloseTo(0.28, 5);
      expect(recording.delays[2].delayTime.value).toBeCloseTo(0.004, 5);
      for (const level of [0.11, 0.12, 0.13, 0.14]) {
        expect(recording.gains.some((node) => node.gain.value === level)).toBe(true);
      }
    });

    it("routes aux buses by their selected effect type in the bounce", async () => {
      const recording = recordingContext();
      const reverbImpulse = { duration: 2, sampleRate: 44100 } as AudioBuffer;
      const roomImpulse = { duration: 0.9, sampleRate: 44100 } as AudioBuffer;
      const springImpulse = { duration: 0.8, sampleRate: 44100 } as AudioBuffer;
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse: reverbImpulse,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.375, feedback: 0.32, dampingHz: 3200, wet: 0.45 },
        chorus: { delaySeconds: 0.02, depthSeconds: 0.004, rateHz: 0.8, wet: 0.55 },
        room: { impulse: roomImpulse, wet: 0.38 },
        plate: { impulse: roomImpulse, wet: 0.35 },
        pingPong: { delaySeconds: 0.28, feedback: 0.32, dampingHz: 2800, wet: 0.4 },
        flanger: { delaySeconds: 0.004, depthSeconds: 0.002, rateHz: 0.25, feedback: 0.45, wet: 0.45 },
        spring: { impulse: springImpulse, wet: 0.3 },
        effects: {
          A: "spring",
          B: "room",
          C: "chorus",
          D: "room",
          E: "plate",
          F: "pingPong",
          G: "flanger",
          H: "reverb",
        },
      }));

      await render(recording, [track({ sendA: 0.4, sendB: 0.5 })]);

      expect(recording.convolvers.map((node) => node.buffer)).toEqual([
        springImpulse,
        roomImpulse,
      ]);
      expect(recording.delays).toHaveLength(0);
    });

    it("taps aux sends after the VCA so the wet path follows the group fader", async () => {
      const recording = recordingContext();
      const vca = (service as any).vcaBuses;
      vca.replaceRouting([], {});
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse: { duration: 1, sampleRate: 44100 } as AudioBuffer,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.375, feedback: 0.3, dampingHz: 3200, wet: 0.4 },
      }));
      const bus = vca.createBus("Drums");
      vca.assignTrack("lead", bus.id);
      vca.setBusFader(bus.id, 0.5);

      try {
        await render(recording, [track({ sendA: 1 })]);

        const vcaGain = recording.gains.find((node) => node.gain.value === 0.5);
        expect(vcaGain).toBeTruthy();
        const sendTap = vcaGain!.connect.mock.calls
          .map(([node]: [any]) => node)
          .find((node: any) => node?.gain?.value === 1);
        expect(sendTap).toBeTruthy();
      } finally {
        vca.replaceRouting([], {});
      }
    });

    it("bounces VCA lanes onto the assigned channel's post-fader gain", async () => {
      const recording = recordingContext();
      const vca = (service as any).vcaBuses;
      vca.replaceRouting([], {});
      const bus = vca.createBus("Drums");
      vca.assignTrack("lead", bus.id);
      vca.setBusFader(bus.id, 0.8);
      (service as any).automation.lanes.set([
        lane(
          "vca",
          [
            { time: 0, value: 0.2 },
            { time: 4, value: 1.2 },
          ],
          `vca:${bus.id}`,
        ),
      ]);

      try {
        await render(recording, [track({ gain: 0.5 })]);

        const vcaGain = recording.gains.find((node) => node.gain.value === 0.8);
        expect(vcaGain).toBeTruthy();
        expect(vcaGain!.gain.setValueAtTime).toHaveBeenNthCalledWith(1, 0.2, 0);
        expect(
          vcaGain!.gain.linearRampToValueAtTime.mock.calls.at(-1)![0],
        ).toBeCloseTo(1.2, 5);
      } finally {
        vca.replaceRouting([], {});
      }
    });

    it("bounces aux-return trim lanes onto the wet returns", async () => {
      const recording = recordingContext();
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse: { duration: 1, sampleRate: 44100 } as AudioBuffer,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.72, feedback: 0.3, dampingHz: 3200, wet: 0.42 },
      }));
      (service as any).automation.lanes.set([
        lane(
          "volume",
          [
            { time: 0, value: 0.1 },
            { time: 4, value: 0.9 },
          ],
          "aux:reverb",
        ),
        lane(
          "volume",
          [
            { time: 0, value: 0.2 },
            { time: 4, value: 0.8 },
          ],
          "aux:echo",
        ),
      ]);

      await render(recording, [track({ sendA: 0.4, sendB: 0.5 })]);

      const reverbWet = recording.gains.find((node) => node.gain.value === 0.25);
      const echoWet = recording.gains.find((node) => node.gain.value === 0.42);
      expect(reverbWet).toBeTruthy();
      expect(echoWet).toBeTruthy();
      expect(
        reverbWet!.gain.linearRampToValueAtTime.mock.calls.at(-1)![0],
      ).toBeCloseTo(0.9, 5);
      expect(
        echoWet!.gain.linearRampToValueAtTime.mock.calls.at(-1)![0],
      ).toBeCloseTo(0.8, 5);
      expect(recording.delays[0].delayTime.value).toBeCloseTo(0.72, 5);
    });

    /**
     * End-to-end parity: the curve the live transport writes and the curve the
     * renderer draws must be the same number. The real `AutomationService`, the
     * real `VcaBusService` and the real renderer are wired together here — only
     * the audio context is a recording double — so a divergence in either the
     * clamping, the tap point or the lane resolution fails the test.
     */
    it("matches live VCA and aux-return automation in the rendered curves", async () => {
      const recording = recordingContext();
      const automation = (service as any).automation;
      const vca = (service as any).vcaBuses;
      vca.replaceRouting([], {});
      audioEngineMock.setVcaMultiplier = jest.fn();
      audioEngineMock.setMasterReverbWet = jest.fn();
      audioEngineMock.setMasterEchoWet = jest.fn();
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse: { duration: 1, sampleRate: 44100 } as AudioBuffer,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.375, feedback: 0.3, dampingHz: 3200, wet: 0.42 },
      }));
      const bus = vca.createBus("Drums");
      vca.assignTrack("lead", bus.id);
      vca.setBusFader(bus.id, 0.8);
      automation.lanes.set([
        lane(
          "vca",
          [
            { time: 0, value: 0.5 },
            { time: 4, value: 1.5 },
          ],
          `vca:${bus.id}`,
        ),
        lane(
          "volume",
          [
            { time: 0, value: 0.1 },
            { time: 4, value: 0.9 },
          ],
          "aux:reverb",
        ),
        lane(
          "volume",
          [
            { time: 0, value: 0.2 },
            { time: 4, value: 1 },
          ],
          "aux:echo",
        ),
      ]);

      try {
        // Live transport at t = 2: the lane midpoints, clamped the way the
        // engine bridge clamps them.
        automation.applyAutomation(2, 0.5);
        const liveVca = audioEngineMock.setVcaMultiplier.mock.calls.at(-1)![1];
        const liveReverb =
          audioEngineMock.setMasterReverbWet.mock.calls.at(-1)![0];
        const liveEcho = audioEngineMock.setMasterEchoWet.mock.calls.at(-1)![0];
        expect(liveVca).toBeCloseTo(1, 5);
        expect(liveReverb).toBeCloseTo(0.5, 5);
        expect(liveEcho).toBeCloseTo(0.6, 5);

        await render(recording, [track({ gain: 0.5, sendA: 0.4, sendB: 0.5 })]);

        // Offline: the group gain carries the VCA curve and the two wet returns
        // carry the aux trim curves. Base values identify each node.
        const vcaNode = recording.gains.find((node) => node.gain.value === 0.8);
        const reverbWet = recording.gains.find(
          (node) => node.gain.value === 0.25,
        );
        const echoWet = recording.gains.find((node) => node.gain.value === 0.42);
        expect(vcaNode).toBeTruthy();
        expect(reverbWet).toBeTruthy();
        expect(echoWet).toBeTruthy();

        expect(curveValueAt(vcaNode!.gain, 2)).toBeCloseTo(liveVca, 5);
        expect(curveValueAt(reverbWet!.gain, 2)).toBeCloseTo(liveReverb, 5);
        expect(curveValueAt(echoWet!.gain, 2)).toBeCloseTo(liveEcho, 5);
      } finally {
        automation.lanes.set([]);
        vca.replaceRouting([], {});
      }
    });

    it("matches live aux send-level automation at the rendered send taps", async () => {
      const recording = recordingContext();
      const automation = (service as any).automation;
      audioEngineMock.applyProductionParameter = jest.fn();
      (service as any).engine.getSendBusSnapshot = jest.fn(() => ({
        impulse: { duration: 1, sampleRate: 44100 } as AudioBuffer,
        reverbWet: 0.25,
        echo: { delaySeconds: 0.375, feedback: 0.3, dampingHz: 3200, wet: 0.42 },
      }));
      automation.lanes.set([
        lane("sendA", [
          { time: 0, value: 0.1 },
          { time: 4, value: 0.9 },
        ]),
        lane("sendB", [
          { time: 0, value: 0.2 },
          { time: 4, value: 1 },
        ]),
      ]);

      try {
        // Live transport at t = 2: the bridge hands the level to the engine,
        // whose track send feeds the same reverb and echo returns.
        automation.applyAutomation(2, 0.5);
        const calls = audioEngineMock.applyProductionParameter.mock.calls;
        const liveSendA = calls.find(
          ([trackId, parameter]: [string, string]) =>
            trackId === "lead" && parameter === "sendA",
        )![2];
        const liveSendB = calls.find(
          ([trackId, parameter]: [string, string]) =>
            trackId === "lead" && parameter === "sendB",
        )![2];
        expect(liveSendA).toBeCloseTo(0.5, 5);
        expect(liveSendB).toBeCloseTo(0.6, 5);

        // Distinct saved sends identify the two taps; the lane must override
        // them, otherwise the bounce would follow the static mix again.
        await render(recording, [
          track({ gain: 0.53, sendA: 0.31, sendB: 0.37 }),
        ]);

        const sendA = recording.gains.find((node) => node.gain.value === 0.31);
        const sendB = recording.gains.find((node) => node.gain.value === 0.37);
        expect(sendA).toBeTruthy();
        expect(sendB).toBeTruthy();
        expect(curveValueAt(sendA!.gain, 2)).toBeCloseTo(liveSendA, 5);
        expect(curveValueAt(sendB!.gain, 2)).toBeCloseTo(liveSendB, 5);
        expect(curveValueAt(sendA!.gain, 2)).not.toBeCloseTo(0.31, 3);
        expect(curveValueAt(sendB!.gain, 2)).not.toBeCloseTo(0.37, 3);
      } finally {
        automation.lanes.set([]);
      }
    });

    it("matches live step lanes and keeps the step hard in the curve", async () => {
      const recording = recordingContext();
      const automation = (service as any).automation;
      const stepLane = lane(
        "volume",
        [
          { time: 0, value: 0.2 },
          { time: 2, value: 0.9 },
          { time: 4, value: 0.3 },
        ],
        "lead",
        "step",
      );
      automation.lanes.set([stepLane]);

      try {
        await render(recording, [track({ gain: 0.53 })]);
        const fader = recording.gains.find((node) => node.gain.value === 0.53);
        expect(fader).toBeTruthy();

        // Every sample written must be the live evaluation, and the lane may
        // only ever hold its point values: a ramp anywhere would draw a glide
        // the live curve never plays.
        for (const [value, at] of fader!.gain.setValueAtTime.mock.calls) {
          expect(value).toBeCloseTo(automation.sampleLane(stepLane.id, at)!, 5);
        }
        const written = [
          ...fader!.gain.setValueAtTime.mock.calls,
          ...fader!.gain.linearRampToValueAtTime.mock.calls,
        ].map(([value]: [number]) => value);
        expect(
          written.every((value) =>
            [0.2, 0.9, 0.3].some((step) => Math.abs(value - step) < 1e-9),
          ),
        ).toBe(true);

        // Before the step boundary the curve still holds the previous value;
        // after it the new one. No early glide into 0.9.
        expect(curveValueAt(fader!.gain, 1.999)).toBeCloseTo(0.2, 5);
        expect(curveValueAt(fader!.gain, 3)).toBeCloseTo(0.9, 5);
        expect(curveValueAt(fader!.gain, 0.5)).toBeCloseTo(0.2, 5);
      } finally {
        automation.lanes.set([]);
      }
    });

    it("matches live bezier lanes across the sampled render", async () => {
      const recording = recordingContext();
      const automation = (service as any).automation;
      const bezierLane = lane(
        "volume",
        [
          { time: 0, value: 0.1 },
          { time: 4, value: 0.9 },
        ],
        "lead",
        "bezier",
      );
      automation.lanes.set([bezierLane]);

      try {
        await render(recording, [track({ gain: 0.53 })]);
        const fader = recording.gains.find((node) => node.gain.value === 0.53);
        expect(fader).toBeTruthy();


        // Every sample the renderer writes is the live evaluation of the same
        // lane, so the eased shape — not a linear stand-in — reaches the node.
        for (const [value, at] of fader!.gain.setValueAtTime.mock.calls) {
          expect(value).toBeCloseTo(automation.sampleLane(bezierLane.id, at)!, 5);
        }
        for (const [value, at] of fader!.gain.linearRampToValueAtTime.mock.calls) {
          expect(value).toBeCloseTo(automation.sampleLane(bezierLane.id, at)!, 5);
        }
        // Between samples the linear join stays inside the grid's error budget;
        // a linear draw of this lane would drift ~0.08 mid-curve.
        // The live curve snaps to the point value at the point itself while a
        // sampled render approaches that jump over its final slice, so the
        // instant of the jump cannot match; compare the body of the lane.
        for (let time = 0.1; time <= 3.9; time += 0.05) {
          expect(curveValueAt(fader!.gain, time)).toBeCloseTo(
            automation.sampleLane(bezierLane.id, time)!,
            2,
          );
        }
      } finally {
        automation.lanes.set([]);
      }
    });

    it("applies a group bus's static pan in the bounce", async () => {
      const recording = recordingContext();

      await render(recording, [
        track({
          id: "kick",
          name: "Kick",
          busId: "drum-bus",
          notes: [
            { id: "kick-note", midi: 36, step: 0, length: 1, velocity: 0.9 },
          ],
        }),
        track({
          id: "drum-bus",
          name: "Drum Bus",
          type: "bus",
          pan: -0.6,
          notes: [],
        }),
      ]);

      const busPanner = recording.panners.find(
        (node) => Math.abs(node.pan.value + 0.6) < 1e-6,
      );
      expect(busPanner).toBeTruthy();
    });

    it("keeps a soloed group bus's members audible in the bounce", async () => {
      const recording = recordingContext();
      (audioEngineMock.scheduleOfflineNote as jest.Mock).mockClear();

      await render(recording, [
        track({
          id: "kick",
          name: "Kick",
          busId: "drum-bus",
          notes: [
            { id: "kick-note", midi: 36, step: 0, length: 1, velocity: 0.9 },
          ],
        }),
        track({
          id: "bass",
          name: "Bass",
          notes: [
            { id: "bass-note", midi: 36, step: 0, length: 1, velocity: 0.9 },
          ],
        }),
        track({
          id: "drum-bus",
          name: "Drum Bus",
          type: "bus",
          soloed: true,
          notes: [],
        }),
      ]);

      // The bus is soloed, so its kick member renders; the unrelated bass does not.
      expect(audioEngineMock.scheduleOfflineNote).toHaveBeenCalledTimes(1);
    });

    it("uses clip-aware arrangement notes for non-drum synth tracks", async () => {
      const recording = recordingContext();
      const manager = (service as any).musicManager;
      const raw = { id: "raw", step: 0, midi: 60, length: 4, velocity: 0.8 };
      // A synth clip placed at bar 2 projects to step 16; the raw note list
      // still starts at step 0.
      manager.arrangementNotes = jest.fn(() => [{ ...raw, step: 16 }]);
      audioEngineMock.scheduleOfflineNote.mockClear();

      await render(recording, [
        track({ instrumentId: "subtractive-elite", notes: [raw] }),
      ]);

      expect(manager.arrangementNotes).toHaveBeenCalledWith(
        expect.objectContaining({ type: "midi" }),
        64,
      );
      // 120 BPM, step 16 = 2 s. Reading raw track.notes played at 0 s.
      expect(audioEngineMock.scheduleOfflineNote.mock.calls[0][3]).toBeCloseTo(
        2,
        5,
      );
    });

    it("inverts phase before the inserts in the bounce", async () => {
      const recording = recordingContext();

      await render(recording, [track({ phaseInvert: true })]);

      expect(
        recording.gains.some((node) => node.gain.value === -1),
      ).toBe(true);
    });

    it("applies the live pan law and follows pan automation in the bounce", async () => {
      const recording = recordingContext();
      audioEngineMock.panLaw = jest.fn(() => -4.5);
      (service as any).automation.lanes.set([
        lane("pan", [
          { time: 0, value: 0 },
          { time: 4, value: 1 },
        ]),
      ]);

      try {
        await render(recording, [track({ pan: 0 })]);
      } finally {
        (service as any).automation.lanes.set([]);
      }

      // -4.5 dB law attenuates the equal-power +3 dB centre by 1.5 dB.
      const panComp = recording.gains.find(
        (node) =>
          Math.abs(node.gain.value - panLawGain(0, -4.5)) < 1e-6,
      );
      expect(panComp).toBeTruthy();
      // Hard left converges to unity under every law, exactly like live.
      expect(
        panComp!.gain.linearRampToValueAtTime.mock.calls.at(-1)![0],
      ).toBeCloseTo(1, 5);
    });

    it("applies stereo width with a mid/side stage without moving the channel pan", async () => {
      const recording = recordingContext();
      audioEngineMock.panLaw = jest.fn(() => -4.5);
      audioEngineMock.scheduleOfflineNote.mockClear();
      try {
        await render(recording, [
          track({
            pan: -0.4,
            stereoWidth: 0.5,
            notes: [{ id: "n", step: 0, midi: 60, length: 1, velocity: 0.8 }],
          }),
        ]);
      } finally {
        delete audioEngineMock.panLaw;
      }
      // Track pan lives on the channel panner, after the width stage.
      expect(audioEngineMock.scheduleOfflineNote.mock.calls[0][7]).toBe(0);
      const channelPanner = recording.panners.find(
        (node) => Math.abs(node.pan.value + 0.4) < 1e-6,
      );
      expect(channelPanner).toBeTruthy();
      const merger = recording.offline.createChannelMerger.mock.results.at(-1)!.value;
      expect(merger.connect).toHaveBeenCalledWith(channelPanner);
      const panComp = recording.gains.find(
        (node) =>
          Math.abs(node.gain.value - panLawGain(-0.4, -4.5)) < 1e-6,
      );
      expect(panComp).toBeTruthy();
      // Width +0.5 widens the side gain to 1.5 and passes it to both sides.
      expect(
        recording.gains.some(
          (node) => Math.abs(node.gain.value - 1.5) < 1e-6,
        ),
      ).toBe(true);
      expect(
        recording.gains.some(
          (node) => Math.abs(node.gain.value + 1.5) < 1e-6,
        ),
      ).toBe(true);
      expect(recording.offline.createChannelSplitter).toHaveBeenCalled();
      expect(recording.offline.createChannelMerger).toHaveBeenCalled();
    });

    it("keeps a real pan when legacy stereo width is zero", async () => {
      const recording = recordingContext();
      audioEngineMock.panLaw = jest.fn(() => -4.5);
      audioEngineMock.scheduleOfflineNote.mockClear();
      try {
        await render(recording, [
          track({
            pan: -0.4,
            stereoWidth: 0,
            notes: [{ id: "n", step: 0, midi: 60, length: 1, velocity: 0.8 }],
          }),
        ]);
      } finally {
        delete audioEngineMock.panLaw;
      }
      expect(audioEngineMock.scheduleOfflineNote.mock.calls[0][7]).toBe(0);
      const channelPanner = recording.panners.find(
        (node) => Math.abs(node.pan.value + 0.4) < 1e-6,
      );
      expect(channelPanner).toBeTruthy();
      const panComp = recording.gains.find(
        (node) =>
          Math.abs(node.gain.value - panLawGain(-0.4, -4.5)) < 1e-6,
      );
      expect(panComp).toBeTruthy();
    });

    it("narrows a panned track before panning so it stays off-centre", async () => {
      const recording = recordingContext();
      audioEngineMock.panLaw = jest.fn(() => -3);
      audioEngineMock.scheduleOfflineNote.mockClear();
      try {
        await render(recording, [
          track({
            pan: -0.8,
            stereoWidth: -1,
            notes: [{ id: "n", step: 0, midi: 60, length: 1, velocity: 0.8 }],
          }),
        ]);
      } finally {
        delete audioEngineMock.panLaw;
      }

      expect(audioEngineMock.scheduleOfflineNote.mock.calls[0][7]).toBe(0);
      const channelPanner = recording.panners.find(
        (node) => Math.abs(node.pan.value + 0.8) < 1e-6,
      );
      expect(channelPanner).toBeTruthy();
      const merger = recording.offline.createChannelMerger.mock.results.at(-1)!.value;
      expect(merger.connect).toHaveBeenCalledWith(channelPanner);
      expect(channelPanner!.connect).toHaveBeenCalled();
    });

    it("keeps inserts but skips live channel controls for a freeze source", async () => {
      const recording = recordingContext();
      const created: any[] = [];
      const create = jest
        .spyOn(PluginRegistry, "create")
        .mockImplementation((id: string) => {
          const plugin = {
            id,
            input: { connect: jest.fn() },
            output: { connect: jest.fn() },
          };
          created.push(plugin);
          return plugin as any;
        });
      const raw = { id: "n", step: 0, midi: 60, length: 4, velocity: 0.8 };
      (service as any).musicManager.arrangementNotes = jest.fn(() => [raw]);
      (service as any).automation.lanes.set([
        lane("cutoff", [
          { time: 0, value: 20000 },
          { time: 4, value: 400 },
        ]),
      ]);
      audioEngineMock.scheduleOfflineNote.mockClear();

      try {
        await render(
          recording,
          [
            track({
              gain: 0.5,
              pan: 0.35,
              phaseInvert: true,
              sendA: 0.6,
              sendB: 0.4,
              fxSlots: [
                { id: "eq", type: "EQ", params: {}, enabled: true },
              ],
              notes: [raw],
            }),
          ],
          { onlyTrackIds: new Set(["lead"]), preChannel: true },
        );
      } finally {
        create.mockRestore();
        (service as any).automation.lanes.set([]);
      }

      // Inserts are baked into the freeze source.
      expect(created).toHaveLength(1);
      expect(audioEngineMock.scheduleOfflineNote.mock.calls[0][1]).toBe(
        created[0].input,
      );
      // Channel controls stay live on the frozen track, so the freeze source
      // must not bake them a second time.
      expect(audioEngineMock.scheduleOfflineNote.mock.calls[0][7]).toBe(0);
      expect(recording.panners).toHaveLength(0);
      expect(recording.filters).toHaveLength(0);
      expect(recording.convolvers).toHaveLength(0);
      expect(recording.delays).toHaveLength(0);
      expect(recording.gains.some((node) => node.gain.value === 0.5)).toBe(
        false,
      );
      expect(recording.gains.some((node) => node.gain.value === -1)).toBe(
        false,
      );
    });

    it("chains a track's enabled insert slots into the bounce in rack order", async () => {
      const recording = recordingContext();
      const created: any[] = [];
      const create = jest
        .spyOn(PluginRegistry, "create")
        .mockImplementation((id: string) => {
          const plugin = {
            id,
            input: { connect: jest.fn() },
            output: { connect: jest.fn() },
          };
          created.push(plugin);
          return plugin as any;
        });

      try {
        await render(recording, [
          track({
            notes: [{ step: 0, midi: 60, length: 1, velocity: 0.8 }],
            fxSlots: [
              { id: "a", type: "EQ", params: {}, enabled: true },
              { id: "b", type: "Compressor", params: {}, enabled: false },
              { id: "c", type: "Reverb", params: {}, enabled: true },
            ],
          }),
        ]);
      } finally {
        create.mockRestore();
      }

      // Built from the tail backwards so the rack's first slot sits closest to
      // the sources; the bypassed compressor never instantiates.
      expect(created.map((plugin) => plugin.id)).toEqual([
        "smuve.reverb.v1",
        "smuve.eq.v1",
      ]);
      expect(created[1].output.connect).toHaveBeenCalledWith(created[0].input);

      // The voices feed the head of the chain, not the fader.
      const [, head] = audioEngineMock.scheduleOfflineNote.mock.calls[0];
      expect(head).toBe(created[1].input);
    });

    it("bounces the slot's knob values into its plugin", async () => {
      const recording = recordingContext();
      const setParam = jest.fn();
      const create = jest
        .spyOn(PluginRegistry, "create")
        .mockImplementation((id: string) => ({
          id,
          input: { connect: jest.fn() },
          output: { connect: jest.fn() },
          params: [
            { id: "wet", value: 60 },
            { id: "decay", value: 2.5 },
          ],
          setParam,
        }) as any);

      try {
        await render(recording, [
          track({
            notes: [{ step: 0, midi: 60, length: 1, velocity: 0.8 }],
            fxSlots: [
              {
                id: "a",
                type: "Reverb",
                params: { wet: 80, decay: 4.5 },
                enabled: true,
              },
            ],
          }),
        ]);
      } finally {
        create.mockRestore();
      }

      // A bounced insert has to be the one the artist dialled in, not the
      // plugin's factory defaults.
      expect(setParam).toHaveBeenCalledWith("wet", 80);
      expect(setParam).toHaveBeenCalledWith("decay", 4.5);
    });

    it("keeps bouncing when an insert cannot be built offline", async () => {
      const recording = recordingContext();
      const create = jest
        .spyOn(PluginRegistry, "create")
        .mockImplementation((id: string) => {
          if (id === "smuve.reverb.v1") throw new Error("no convolver offline");
          return {
            id,
            input: { connect: jest.fn() },
            output: { connect: jest.fn() },
          } as any;
        });

      try {
        await expect(
          render(recording, [
            track({
              notes: [{ step: 0, midi: 60, length: 1, velocity: 0.8 }],
              fxSlots: [
                { id: "a", type: "EQ", params: {}, enabled: true },
                { id: "c", type: "Reverb", params: {}, enabled: true },
              ],
            }),
          ]),
        ).resolves.toBeUndefined();
      } finally {
        create.mockRestore();
      }

      // One failed insert must not silence the track: the EQ still rendered.
      expect(audioEngineMock.scheduleOfflineNote).toHaveBeenCalled();
    });

    it("ignores a disabled lane and leaves the static mix untouched", async () => {
      const recording = recordingContext();
      const disabled = lane("volume", [
        { time: 0, value: 0 },
        { time: 4, value: 1 },
      ]);
      disabled.enabled = false;
      (service as any).automation.lanes.set([disabled]);

      await render(recording, [track()]);

      const fader = recording.gains.find(
        (node) => node.gain.value === 0.8,
      );
      expect(fader).toBeTruthy();
      expect(fader!.gain.linearRampToValueAtTime).not.toHaveBeenCalled();
    });

    it("bounces CC curves into the offline voice", async () => {
      const recording = recordingContext();
      const cutoff = lane("cc_cutoff", [
        { time: 0, value: 0 },
        { time: 4, value: 127 },
      ]);
      (service as any).automation.lanes.set([cutoff]);
      audioEngineMock.scheduleOfflineNote.mockClear();

      await render(recording, [
        track({ notes: [{ step: 0, midi: 60, length: 4, velocity: 0.8 }] }),
      ]);

      const params = audioEngineMock.scheduleOfflineNote.mock.calls[0][6];
      expect(params.midiCc.length).toBeGreaterThan(1);
      expect(params.midiCc[0].cutoff).toBeCloseTo(20, 5);
      expect(params.midiCc[params.midiCc.length - 1].cutoff).toBeGreaterThan(20);
    });

    it("loads and schedules a preset sample through the offline channel", async () => {
      const recording = recordingContext();
      const sample = { duration: 2 } as AudioBuffer;
      const source = { buffer: null, connect: jest.fn(), start: jest.fn(), stop: jest.fn(), playbackRate: { setValueAtTime: jest.fn() } };
      recording.offline.createBufferSource = jest.fn(() => source);
      const instruments = (service as any).instruments;
      jest.spyOn(instruments, "isSamplePreset").mockReturnValue(true);
      jest.spyOn(instruments, "getPresetSample").mockReturnValue({ buffer: sample, rate: 2, oneShot: false, release: 0.05 });
      const manager = (service as any).musicManager;
      manager.prepareTrackSamples = jest.fn(async () => undefined);
      manager.arrangementNotes = jest.fn((t: any) => t.notes);
      audioEngineMock.scheduleOfflineNote.mockClear();
      await render(recording, [track({ instrumentId: "grand-piano", notes: [
        { midi: 72, step: 2, length: 2, velocity: 0.8 },
      ] })]);
      expect(manager.prepareTrackSamples).toHaveBeenCalledWith(expect.anything(), true);
      expect(source.buffer).toBe(sample);
      expect(source.playbackRate.setValueAtTime).toHaveBeenCalledWith(2, 0.25);
      expect(source.start).toHaveBeenCalledWith(0.25);
      expect(audioEngineMock.scheduleOfflineNote).not.toHaveBeenCalled();
    });

    it("renders the drum manager's swing-adjusted arrangement for synth kits", async () => {
      const recording = recordingContext();
      const manager = (service as any).musicManager;
      const raw = { id: 'hit', step: 1, midi: 36, length: 1, velocity: 0.8 };
      manager.arrangementNotes = jest.fn(() => [{ ...raw, microOffset: 0.5 }]);
      audioEngineMock.scheduleOfflineNote.mockClear();
      await render(recording, [track({ type: 'drum', instrumentId: 'synth-kit', notes: [raw] })]);
      expect(manager.arrangementNotes).toHaveBeenCalledWith(expect.objectContaining({ type: 'drum' }), 64);
      expect(audioEngineMock.scheduleOfflineNote.mock.calls[0][3]).toBeCloseTo(0.1875);
    });

    it("starts bounced slide notes at the un-bent pitch so the glide is audible", async () => {
      const recording = recordingContext();
      audioEngineMock.scheduleOfflineNote.mockClear();
      await render(recording, [track({ notes: [
        { id: 'slide', step: 0, midi: 45, length: 4, velocity: 0.8, isSlide: true, pitchBend: 7 },
      ] })]);
      const call = audioEngineMock.scheduleOfflineNote.mock.calls[0];
      expect(call[2]).toBeCloseTo(110, 5);
      expect(call[6].glideTo).toBeCloseTo(110 * Math.pow(2, 7 / 12), 4);
      expect(call[6].glideTo).toBeGreaterThan(call[2]);
    });

    it("shifts bounced drum notes by the per-pad tune", async () => {
      const recording = recordingContext();
      audioEngineMock.scheduleOfflineNote.mockClear();
      await render(recording, [track({ notes: [
        { id: 'tuned', step: 0, midi: 36, length: 1, velocity: 0.8, params: { tune: 12 } },
      ] })]);
      const call = audioEngineMock.scheduleOfflineNote.mock.calls[0];
      expect(call[2]).toBeCloseTo(65.406 * 2, 2);
      expect(call[6]?.glideTo).toBeUndefined();
    });

    it("renders the actual five-step drum cycle throughout the mix", async () => {
      const recording = recordingContext();
      const realManager = Object.create(MusicManagerService.prototype) as MusicManagerService;
      (realManager as any).engine = { loopLengthSteps: () => 64 };
      const manager = (service as any).musicManager;
      manager.arrangementNotes = realManager.arrangementNotes.bind(realManager);
      manager.drumPatternSpan = realManager.drumPatternSpan.bind(realManager);
      audioEngineMock.scheduleOfflineNote.mockClear();
      await render(recording, [track({ type: 'drum', drumPatternLength: 5, instrumentId: 'synth-kit', notes: [
        { id: 'hit', step: 1, midi: 36, length: 1, velocity: 0.8 },
        { id: 'hidden', step: 8, midi: 38, length: 1, velocity: 0.8 },
      ] })]);
      expect(audioEngineMock.scheduleOfflineNote.mock.calls.map((call: any[]) => call[3])).toEqual(
        Array.from({ length: 13 }, (_, i) => (1 + i * 5) * 0.125),
      );
    });

    it("renders ratcheted drum synths with one probability decision", async () => {
      const recording = recordingContext();
      const manager = (service as any).musicManager;
      const hit = { id: 'hit', step: 1, midi: 36, length: 1, velocity: 0.8, microOffset: 0.5, probability: 0.75, params: { ratchet: 4 } };
      manager.arrangementNotes = jest.fn(() => [hit]);
      const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
      try {
        audioEngineMock.scheduleOfflineNote.mockClear();
        await render(recording, [track({ type: 'drum', instrumentId: 'synth-kit', notes: [hit] })]);
        expect(random).toHaveBeenCalledTimes(1);
        expect(audioEngineMock.scheduleOfflineNote.mock.calls.map((call: any[]) => call[3])).toEqual([0.1875, 0.21875, 0.25, 0.28125]);
        expect(audioEngineMock.scheduleOfflineNote.mock.calls.every((call: any[]) => call[5] === 0.03125)).toBe(true);
      } finally { random.mockRestore(); }
    });

    it("repeats preset kit samples at the same step subdivisions", async () => {
      const recording = recordingContext();
      const sources: any[] = [];
      recording.offline.createBufferSource = jest.fn(() => {
        const node = { buffer: null, connect: jest.fn(), start: jest.fn(), stop: jest.fn(), playbackRate: { setValueAtTime: jest.fn() } };
        sources.push(node);
        return node;
      });
      const sample = { duration: 0.4 } as AudioBuffer;
      const instruments = (service as any).instruments;
      jest.spyOn(instruments, 'isSamplePreset').mockReturnValue(true);
      jest.spyOn(instruments, 'getPresetSample').mockReturnValue({ buffer: sample, rate: 1, oneShot: true, release: 0 });
      const hit = { id: 'hit', step: 0, midi: 36, length: 1, velocity: 0.8, params: { ratchet: 2 } };
      const manager = (service as any).musicManager;
      manager.arrangementNotes = jest.fn(() => [hit]);
      manager.prepareTrackSamples = jest.fn(async () => undefined);
      await render(recording, [track({ type: 'drum', instrumentId: 'kit', notes: [hit] })]);
      expect(sources.map((source) => source.start.mock.calls[0][0])).toEqual([0, 0.0625]);
      expect(sources.every((source) => source.buffer === sample)).toBe(true);
    });

    it("repeats an imported drum one-shot in the offline mix", async () => {
      const recording = recordingContext();
      const sources: any[] = [];
      recording.offline.createBufferSource = jest.fn(() => {
        const node = { buffer: null, connect: jest.fn(), start: jest.fn() };
        sources.push(node);
        return node;
      });
      const sample = { duration: 0.4 } as AudioBuffer;
      const hit = { id: 'hit', step: 0, midi: 36, length: 1, velocity: 0.8, params: { ratchet: 2, sampleBuffer: sample } };
      (service as any).musicManager.arrangementNotes = jest.fn(() => [hit]);
      await render(recording, [track({ type: 'drum', instrumentId: 'synth-kit', notes: [hit] })]);
      expect(sources.map((source) => source.start.mock.calls[0][0])).toEqual([0, 0.0625]);
      expect(sources.every((source) => source.buffer === sample)).toBe(true);
    });

    it("bounces an imported pad one-shot as PCM instead of its MIDI pitch", async () => {
    const recording = recordingContext();
    const sample = { duration: 0.4, sampleRate: 48000 } as AudioBuffer;
    const sources: any[] = [];
    recording.offline.createBufferSource = jest.fn(() => {
      const node = {
        buffer: null,
        connect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
        playbackRate: { setValueAtTime: jest.fn() },
      };
      sources.push(node);
      return node;
    });

    await render(recording, [
      track({
        notes: [
          {
            id: "hit",
            step: 0,
            midi: 36,
            length: 1,
            velocity: 0.8,
            params: { sampleBuffer: sample },
          },
        ],
      }),
    ]);

      expect(sources[0].buffer).toBe(sample);
      expect(sources[0].start).toHaveBeenCalledWith(0);
    });
  });

  describe("offline WASM plugin inserts", () => {
    const param = () => ({
      value: 0,
      setValueAtTime: jest.fn(),
      linearRampToValueAtTime: jest.fn(),
      setTargetAtTime: jest.fn(),
    });

    function recordingContext() {
      const gains: any[] = [];
      const panners: any[] = [];
      const filters: any[] = [];
      const offline: any = {
        destination: {},
        createGain: jest.fn(() => {
          const node = { gain: param(), connect: jest.fn() };
          gains.push(node);
          return node;
        }),
        createStereoPanner: jest.fn(() => {
          const node = { pan: param(), connect: jest.fn() };
          panners.push(node);
          return node;
        }),
        createBiquadFilter: jest.fn(() => {
          const node = {
            type: "lowpass",
            frequency: param(),
            Q: param(),
            connect: jest.fn(),
          };
          filters.push(node);
          return node;
        }),
        createBufferSource: jest.fn(() => ({
          buffer: null,
          connect: jest.fn(),
          playbackRate: { setValueAtTime: jest.fn() },
          start: jest.fn(),
          stop: jest.fn(),
        })),
        startRendering: jest.fn().mockResolvedValue({}),
      };
      return { offline, gains, panners, filters };
    }

    function installWorklet(recording: ReturnType<typeof recordingContext>) {
      const nodes: any[] = [];
      const original = (globalThis as any).AudioWorkletNode;
      class FakeWorkletNode {
        port = { postMessage: jest.fn(), onmessage: null };
        connect = jest.fn();
        disconnect = jest.fn();
        constructor(
          public context: any,
          public name: string,
          public options: any,
        ) {
          nodes.push(this);
        }
      }
      (globalThis as any).AudioWorkletNode = FakeWorkletNode;
      (recording.offline as any).audioWorklet = {
        addModule: jest.fn().mockResolvedValue(undefined),
      };
      return {
        nodes,
        restore: () => {
          if (original === undefined) {
            delete (globalThis as any).AudioWorkletNode;
          } else {
            (globalThis as any).AudioWorkletNode = original;
          }
        },
      };
    }

    function track(overrides: Record<string, unknown> = {}) {
      return {
        id: "lead",
        name: "Lead",
        type: "midi",
        muted: false,
        soloed: false,
        gain: 0.8,
        volume: 0.8,
        pan: 0,
        sendA: 0,
        sendB: 0,
        notes: [],
        clips: [],
        synthParams: { type: "sine" },
        ...overrides,
      };
    }

    async function render(
      recording: ReturnType<typeof recordingContext>,
      tracks: any[],
      options: Record<string, unknown> = {},
    ) {
      const original = (globalThis as any).OfflineAudioContext;
      (globalThis as any).OfflineAudioContext = jest.fn(() => recording.offline);
      (service as any).engine.masterGain = { gain: { value: 1 } };
      (service as any).engine.tempo = jest.fn(() => 120);
      (service as any).musicManager.tracks = jest.fn(() => tracks);
      (service as any).musicManager.activeLoopBars = jest.fn(() => 4);
      try {
        await service.renderProjectOffline(options);
      } finally {
        if (original === undefined) {
          delete (globalThis as any).OfflineAudioContext;
        } else {
          (globalThis as any).OfflineAudioContext = original;
        }
      }
    }

    function installPluginStore() {
      const store = (service as any).pluginStore;
      const preload = jest.spyOn(store, "preload").mockResolvedValue(undefined);
      const liveInsertSlot = jest
        .spyOn(store, "liveInsertSlot")
        .mockImplementation((id: string) => ({
          id,
          kernel: id === "smuve.master.v2"
            ? "process"
            : id.includes("eq")
              ? "eq"
              : "saturate",
          params: new Float32Array([0.4, 1, 0]),
        }));
      return { preload, liveInsertSlot, restore: () => {
        preload.mockRestore();
        liveInsertSlot.mockRestore();
      } };
    }

    it("renders a track's live WASM plugin chain offline in rack order", async () => {
      const recording = recordingContext();
      const worklet = installWorklet(recording);
      const store = installPluginStore();
      const created: any[] = [];
      const create = jest
        .spyOn(PluginRegistry, "create")
        .mockImplementation((id: string) => {
          const plugin = {
            id,
            input: { connect: jest.fn() },
            output: { connect: jest.fn() },
          };
          created.push(plugin);
          return plugin as any;
        });
      try {
        await render(recording, [
          track({
            notes: [{ id: "n", step: 0, midi: 60, length: 1, velocity: 0.8 }],
            fxSlots: [{ id: "eq", type: "EQ", params: {}, enabled: true }],
            pluginIds: ["smuve.eq.mastering.v2", "smuve.saturation.v2"],
          }),
        ]);

        expect(store.preload).toHaveBeenCalledWith([
          "smuve.eq.mastering.v2",
          "smuve.saturation.v2",
        ]);
        expect(recording.offline.audioWorklet.addModule).toHaveBeenCalledWith(
          "assets/worklets/plugin-chain-processor.worklet.js",
        );
        expect(worklet.nodes).toHaveLength(1);
        const node = worklet.nodes[0];
        expect(node.name).toBe("plugin-chain-processor");
        expect(node.options.channelCount).toBe(1);
        expect(node.options.processorOptions.channels).toBe(1);
        expect(
          node.options.processorOptions.chain.map((slot: any) => slot.id),
        ).toEqual(["smuve.eq.mastering.v2", "smuve.saturation.v2"]);
        expect(node.options.processorOptions.chain[0].kernel).toBe("eq");
        const params = node.options.processorOptions.chain[0].params;
        expect(params).toHaveLength(3);
        expect(params[0]).toBeCloseTo(0.4, 6);
        expect(params[1]).toBe(1);
        expect(params[2]).toBe(0);
        // Source → macro rack → WASM chain → live channel controls.
        expect(created).toHaveLength(1);
        expect(created[0].output.connect).toHaveBeenCalledWith(node);
        const fader = recording.gains[1];
        const panComp = recording.gains.find(
          (gain) =>
            gain !== fader &&
            gain.connect.mock.calls.some(([target]: any[]) => target === fader),
        );
        expect(panComp).toBeTruthy();
        const channelPanner = recording.panners.find(
          (panner) =>
            panner.connect.mock.calls.some(
              ([target]: any[]) => target === panComp,
            ),
        );
        expect(channelPanner).toBeTruthy();
        expect(node.connect).toHaveBeenCalledWith(channelPanner);
      } finally {
        create.mockRestore();
        store.restore();
        worklet.restore();
      }
    });

    it("skips bypassed WASM inserts and honours whole-chain bypass", async () => {
      const recording = recordingContext();
      const worklet = installWorklet(recording);
      const store = installPluginStore();
      try {
        await render(recording, [
          track({
            pluginIds: [
              "smuve.eq.mastering.v2",
              "smuve.saturation.v2",
            ],
            bypassedPluginIds: ["smuve.eq.mastering.v2"],
          }),
        ]);
        expect(store.preload).toHaveBeenCalledWith(["smuve.saturation.v2"]);
        expect(worklet.nodes).toHaveLength(1);
        expect(
          worklet.nodes[0].options.processorOptions.chain.map(
            (slot: any) => slot.id,
          ),
        ).toEqual(["smuve.saturation.v2"]);

        store.preload.mockClear();
        recording.offline.audioWorklet.addModule.mockClear();
        worklet.nodes.length = 0;
        await render(recording, [
          track({
            pluginIds: ["smuve.saturation.v2"],
            insertsBypassed: true,
          }),
        ]);
        expect(store.preload).not.toHaveBeenCalled();
        expect(recording.offline.audioWorklet.addModule).not.toHaveBeenCalled();
        expect(worklet.nodes).toHaveLength(0);
      } finally {
        store.restore();
        worklet.restore();
      }
    });

    it("bakes a track's live WASM chain into a freeze source", async () => {
      const recording = recordingContext();
      const worklet = installWorklet(recording);
      const store = installPluginStore();
      try {
        await render(
          recording,
          [
            track({
              gain: 0.5,
              pluginIds: ["smuve.saturation.v2"],
            }),
          ],
          { onlyTrackIds: new Set(["lead"]), preChannel: true },
        );
        // Freeze renders inserts (macro and WASM) but not channel controls.
        expect(worklet.nodes).toHaveLength(1);
        expect(worklet.nodes[0].options.channelCount).toBe(1);
        expect(
          worklet.nodes[0].options.processorOptions.chain.map(
            (slot: any) => slot.id,
          ),
        ).toEqual(["smuve.saturation.v2"]);
        expect(recording.panners).toHaveLength(0);
        expect(recording.filters).toHaveLength(0);
        expect(recording.gains.some((node) => node.gain.value === 0.5)).toBe(
          false,
        );
      } finally {
        store.restore();
        worklet.restore();
      }
    });

    it("honours macro bypass and the live effect budget", async () => {
      const recording = recordingContext();
      const worklet = installWorklet(recording);
      const store = installPluginStore();
      const manager = (service as any).musicManager;
      const created: any[] = [];
      const create = jest
        .spyOn(PluginRegistry, "create")
        .mockImplementation((id: string) => {
          const plugin = {
            id,
            input: { connect: jest.fn() },
            output: { connect: jest.fn() },
          };
          created.push(plugin);
          return plugin as any;
        });
      const slots = [
        { id: "eq", type: "EQ", params: {}, enabled: true },
        { id: "rev", type: "Reverb", params: {}, enabled: true },
      ];
      try {
        // One WASM insert uses the single effect slot, so no macro renders.
        manager.effectLimit = jest.fn(() => 1);
        await render(recording, [
          track({ fxSlots: slots, pluginIds: ["smuve.saturation.v2"] }),
        ]);
        expect(worklet.nodes).toHaveLength(1);
        expect(created).toHaveLength(0);

        // With no WASM insert, one macro slot fits the budget.
        await render(recording, [
          track({ fxSlots: slots, pluginIds: [] }),
        ]);
        expect(created).toHaveLength(1);
        expect(created[0].id).toBe("smuve.eq.v1");

        // Whole-chain bypass disables both WASM and macro inserts.
        created.length = 0;
        store.preload.mockClear();
        await render(recording, [
          track({
            fxSlots: slots,
            pluginIds: ["smuve.saturation.v2"],
            insertsBypassed: true,
          }),
        ]);
        expect(created).toHaveLength(0);
        expect(store.preload).not.toHaveBeenCalled();
      } finally {
        delete manager.effectLimit;
        create.mockRestore();
        store.restore();
        worklet.restore();
      }
    });

    it("renders live sidechain routing offline", async () => {
      const recording = recordingContext();
      const worklet = installWorklet(recording);
      const previous = audioEngineMock.getSidechainRouting;
      audioEngineMock.getSidechainRouting = jest.fn(() => [
        { triggerTrackId: "kick", targetTrackIds: ["bass"] },
      ]);
      audioEngineMock.scheduleOfflineNote.mockClear();
      try {
        await render(recording, [
          track({
            id: "kick",
            name: "Kick",
            notes: [{ id: "k", step: 0, midi: 36, length: 1, velocity: 0.8 }],
          }),
          track({
            id: "bass",
            name: "Bass",
            notes: [{ id: "b", step: 0, midi: 36, length: 1, velocity: 0.8 }],
          }),
        ]);
        expect(recording.offline.audioWorklet.addModule).toHaveBeenCalledWith(
          "assets/worklets/sidechain-processor.worklet.js",
        );
        expect(worklet.nodes).toHaveLength(1);
        const node = worklet.nodes[0];
        expect(node.name).toBe("sidechain-processor");
        expect(node.options.numberOfInputs).toBe(2);
        expect(node.options.channelCount).toBe(2);
        const calls = audioEngineMock.scheduleOfflineNote.mock.calls;
        expect(calls).toHaveLength(2);
        expect(calls[0][1]).not.toBe(node);
        expect(calls[1][1]).toBe(node);
        const trigger = recording.gains.find((gain) =>
          gain.connect.mock.calls.some(
            (args: any[]) => args[0] === node && args[2] === 1,
          ),
        );
        expect(trigger).toBeTruthy();
      } finally {
        if (previous === undefined) delete audioEngineMock.getSidechainRouting;
        else audioEngineMock.getSidechainRouting = previous;
        audioEngineMock.scheduleOfflineNote.mockClear();
        worklet.restore();
      }
    });

    it("applies plugin parameter lanes to an offline WASM chain", async () => {
      const recording = recordingContext();
      recording.offline.suspend = jest.fn().mockResolvedValue(undefined);
      recording.offline.resume = jest.fn().mockResolvedValue(undefined);
      const worklet = installWorklet(recording);
      const store = installPluginStore();
      const automation = (service as any).automation;
      const previous = automation.lanes();
      automation.lanes.set([
        {
          id: "sat-amount",
          target: {
            trackId: "lead",
            parameter: "plugin:smuve.saturation.v2:amount",
          },
          points: [
            { time: 0, value: 0.9 },
            { time: 1, value: 0.2 },
          ],
          enabled: true,
          interpolation: "linear",
          modulationDepth: 0,
        },
      ]);
      try {
        await render(recording, [
          track({ pluginIds: ["smuve.saturation.v2"] }),
        ]);
        await Promise.resolve();
        const node = worklet.nodes[0];
        const messages = node.port.postMessage.mock.calls
          .map(([message]: any[]) => message)
          .filter((message: any) => message?.type === "chain");
        expect(messages.length).toBeGreaterThanOrEqual(2);
        expect(messages[0].slots[0].params[0]).toBeCloseTo(0.9, 6);
        expect(messages[messages.length - 1].slots[0].params[0]).toBeCloseTo(
          0.2,
          6,
        );
        expect(recording.offline.suspend).toHaveBeenCalledWith(1);
        expect(recording.offline.resume).toHaveBeenCalled();
      } finally {
        automation.lanes.set(previous);
        store.restore();
        worklet.restore();
      }
    });

    it("groups macro, track WASM and master WASM lanes into one suspend per time", async () => {
      const recording = recordingContext();
      recording.offline.suspend = jest.fn().mockResolvedValue(undefined);
      recording.offline.resume = jest.fn().mockResolvedValue(undefined);
      const worklet = installWorklet(recording);
      const store = installPluginStore();
      const automation = (service as any).automation;
      const previousLanes = automation.lanes();
      const previousMasterIds = audioEngineMock.masterPluginIds;
      audioEngineMock.masterPluginIds = jest.fn(() => ["smuve.master.v2"]);
      const macroPlugin = {
        id: "smuve.reverb.v1",
        input: { connect: jest.fn() },
        output: { connect: jest.fn() },
        setParam: jest.fn(),
      };
      const create = jest
        .spyOn(PluginRegistry, "create")
        .mockReturnValue(macroPlugin as any);
      const lane = (id: string, trackId: string, parameter: string, from: number, to: number) => ({
        id,
        target: { trackId, parameter },
        points: [
          { time: 0, value: from },
          { time: 1, value: to },
        ],
        enabled: true,
        interpolation: "linear",
        modulationDepth: 0,
      });
      automation.lanes.set([
        lane("macro-wet", "lead", "plugin:smuve.reverb.v1:wet", 10, 80),
        lane("sat-amount", "lead", "plugin:smuve.saturation.v2:amount", 0.9, 0.2),
        lane("master-threshold", "master", "plugin:smuve.master.v2:thresholdDb", -20, -6),
      ]);
      try {
        await render(recording, [
          track({
            pluginIds: ["smuve.saturation.v2"],
            fxSlots: [{ id: "rev", type: "Reverb", params: {}, enabled: true }],
          }),
        ]);
        await Promise.resolve();
        const trackNode = worklet.nodes.find(
          (node) => node.options.channelCount === 1,
        );
        const masterNode = worklet.nodes.find(
          (node) => node.options.channelCount === 2,
        );
        const lastChain = (node: any) => {
          const messages = node.port.postMessage.mock.calls
            .map(([message]: any[]) => message)
            .filter((message: any) => message?.type === "chain");
          return messages[messages.length - 1];
        };
        expect(recording.offline.suspend).toHaveBeenCalledTimes(1);
        expect(recording.offline.suspend).toHaveBeenCalledWith(1);
        expect(recording.offline.resume).toHaveBeenCalledTimes(1);
        expect(macroPlugin.setParam).toHaveBeenLastCalledWith("wet", 80);
        expect(lastChain(trackNode).slots[0].params[0]).toBeCloseTo(0.2, 6);
        expect(lastChain(masterNode).slots[0].params[0]).toBeCloseTo(-6, 6);
      } finally {
        create.mockRestore();
        automation.lanes.set(previousLanes);
        if (previousMasterIds === undefined) {
          delete audioEngineMock.masterPluginIds;
        } else {
          audioEngineMock.masterPluginIds = previousMasterIds;
        }
        store.restore();
        worklet.restore();
      }
    });
  });

  describe("offline master bus", () => {
    const bands = [
      { id: 1, threshold: -24, ratio: 3 },
      { id: 2, threshold: -20, ratio: 2.5 },
      { id: 3, threshold: -14, ratio: 2 },
      { id: 4, threshold: -10, ratio: 2.2 },
      { id: 5, threshold: -6, ratio: 1.8 },
    ];

    function masterContext() {
      const compressors: any[] = [];
      const filters: any[] = [];
      const gains: any[] = [];
      // Master lanes are written as scheduled curves, so every param needs the
      // scheduling methods the renderer uses.
      const param = (value = 0) => ({
        value,
        setValueAtTime: jest.fn(),
        linearRampToValueAtTime: jest.fn(),
        setTargetAtTime: jest.fn(),
      });
      const offline: any = {
        destination: {},
        audioWorklet: { addModule: jest.fn().mockResolvedValue(undefined) },
        createGain: jest.fn(() => {
          const node = {
            gain: param(),
            connect: jest.fn(),
          };
          gains.push(node);
          return node;
        }),
        createBiquadFilter: jest.fn(() => {
          const node = {
            type: "lowpass",
            frequency: param(),
            Q: param(),
            gain: param(),
            connect: jest.fn(),
          };
          filters.push(node);
          return node;
        }),
        createDynamicsCompressor: jest.fn(() => {
          const node = {
            threshold: param(-24),
            ratio: param(12),
            attack: param(0.003),
            release: param(0.25),
            knee: param(30),
            connect: jest.fn(),
          };
          compressors.push(node);
          return node;
        }),
        createWaveShaper: jest.fn(() => ({
          curve: null,
          oversample: "none",
          connect: jest.fn(),
        })),
        startRendering: jest.fn().mockResolvedValue({}),
      };
      return { offline, compressors, filters, gains };
    }

    async function renderMaster(
      onlyTrackIds?: ReadonlySet<string>,
      lanes: any[] = [],
    ) {
      const recording = masterContext();
      const original = (globalThis as any).OfflineAudioContext;
      (globalThis as any).OfflineAudioContext = jest.fn(() => recording.offline);
      Object.assign(audioEngineMock, {
        masterGain: { gain: { value: 0.8 } },
        limiter: {
          ratio: { value: 20 },
          attack: { value: 0.001 },
          release: { value: 0.05 },
          knee: { value: 0 },
        },
        masterEQ: { frequency: { value: 20000 } },
        masterShelf: { frequency: { value: 5000 } },
        saturationNode: { curve: null, oversample: "none" },
        quantumSaturation: { curve: null, oversample: "none" },
        spectralExciter: {
          type: "highshelf",
          gain: { value: 0 },
          frequency: { value: 8000 },
        },
        subAtomicEnhancer: { gain: { value: 1 } },
        getMasteringBands: jest.fn(() => bands),
        getMasteringTargets: jest.fn(() => ({ lufs: -14, truePeak: -0.7 })),
        getMasterToneEq: jest.fn(() => ({
          lowShelfDb: 2,
          lowMidDb: -1,
          highShelfDb: 1.5,
        })),
        getMasterMakeupDb: jest.fn(() => 2),
        getCompressorSettings: jest.fn(() => ({ threshold: -20, ratio: 3 })),
      });
      (service as any).musicManager.tracks = jest.fn(() => []);
      (service as any).musicManager.activeLoopBars = jest.fn(() => 1);
      (service as any).automation.lanes.set(lanes);
      try {
        await service.renderProjectOffline(
          onlyTrackIds ? { onlyTrackIds } : {},
        );
      } finally {
        if (original === undefined) {
          delete (globalThis as any).OfflineAudioContext;
        } else {
          (globalThis as any).OfflineAudioContext = original;
        }
      }
      return recording;
    }

    it("uses the five live bands and the true-peak ceiling in a full mix", async () => {
      const { compressors, filters } = await renderMaster();

      expect(compressors).toHaveLength(6);
      expect(compressors.slice(0, 5).map((node) => node.threshold.value)).toEqual(
        bands.map((band) => band.threshold),
      );
      expect(compressors.slice(0, 5).map((node) => node.ratio.value)).toEqual(
        bands.map((band) => band.ratio),
      );
      // The sixth compressor is the safety limiter, not another band.
      expect(compressors[5].threshold.value).toBe(-0.7);
      expect(compressors[5].knee.value).toBe(0);
      const highShelf = filters.find((node) => node.type === "highshelf");
      expect(highShelf?.gain.value).toBe(1.5);
    });

    it("renders the live master WASM chain before the master bus processing", async () => {
      const nodes: any[] = [];
      const original = (globalThis as any).AudioWorkletNode;
      class FakeWorkletNode {
        port = { postMessage: jest.fn(), onmessage: null };
        connect = jest.fn();
        disconnect = jest.fn();
        constructor(
          public context: any,
          public name: string,
          public options: any,
        ) {
          nodes.push(this);
        }
      }
      (globalThis as any).AudioWorkletNode = FakeWorkletNode;
      audioEngineMock.masterPluginIds = jest.fn(() => ["smuve.master.v2"]);
      const store = (service as any).pluginStore;
      const preload = jest.spyOn(store, "preload").mockResolvedValue(undefined);
      const liveInsertSlot = jest
        .spyOn(store, "liveInsertSlot")
        .mockImplementation((id: string) => ({
          id,
          kernel: "process",
          params: new Float32Array([7, 8]),
        }));
      try {
        const recording = await renderMaster();
        expect(preload).toHaveBeenCalledWith(["smuve.master.v2"]);
        expect(recording.offline.audioWorklet.addModule).toHaveBeenCalledWith(
          "assets/worklets/plugin-chain-processor.worklet.js",
        );
        expect(nodes).toHaveLength(1);
        expect(nodes[0].name).toBe("plugin-chain-processor");
        expect(nodes[0].options.channelCount).toBe(2);
        expect(nodes[0].options.processorOptions.channels).toBe(2);
        expect(nodes[0].options.processorOptions.chain).toEqual([
          { id: "smuve.master.v2", kernel: "process", params: [7, 8] },
        ]);
        // Master fader → live master chain → offline master bus processing.
        expect(recording.gains[0].connect).toHaveBeenCalledWith(nodes[0]);
        expect(nodes[0].connect).toHaveBeenCalledWith(recording.gains[1]);
      } finally {
        liveInsertSlot.mockRestore();
        preload.mockRestore();
        if (original === undefined) {
          delete (globalThis as any).AudioWorkletNode;
        } else {
          (globalThis as any).AudioWorkletNode = original;
        }
      }
    });

    it("keeps the master WASM chain out of a stem render", async () => {
      audioEngineMock.masterPluginIds = jest.fn(() => ["smuve.master.v2"]);
      const store = (service as any).pluginStore;
      const preload = jest.spyOn(store, "preload").mockResolvedValue(undefined);
      try {
        const recording = await renderMaster(new Set(["lead"]));
        expect(preload).not.toHaveBeenCalled();
        expect(recording.offline.audioWorklet.addModule).not.toHaveBeenCalled();
      } finally {
        preload.mockRestore();
      }
    });

    it("matches live master lanes in the rendered chain", async () => {
      const automation = (service as any).automation;
      audioEngineMock.applyProductionParameter = jest.fn();
      const masterLane = (parameter: string) => ({
        id: `master-${parameter}`,
        target: { trackId: "master", parameter },
        points: [
          { time: 0, value: 0 },
          { time: 2, value: 12 },
        ],
        enabled: true,
        interpolation: "linear" as const,
        modulationDepth: 0,
      });

      try {
        const { filters, gains } = await renderMaster(undefined, [
          masterLane("makeup"),
          masterLane("lowShelf"),
        ]);

        automation.applyAutomation(2, 0.5);
        const live = (parameter: string) =>
          audioEngineMock.applyProductionParameter.mock.calls.find(
            ([trackId, name]: [string, string]) =>
              trackId === "master" && name === parameter,
          )![2];
        expect(live("makeup")).toBeCloseTo(12, 5);
        expect(live("lowShelf")).toBeCloseTo(12, 5);

        // Makeup is rendered as the linear gain of the live dB value…
        const makeup = gains.find(
          (node) => Math.abs(node.gain.value - Math.pow(10, 2 / 20)) < 1e-9,
        );
        expect(makeup).toBeTruthy();
        const makeupAtTwo =
          makeup!.gain.linearRampToValueAtTime.mock.calls.find(
            ([, time]: [number, number]) => Math.abs(time - 2) < 1e-6,
          );
        expect(makeupAtTwo).toBeTruthy();
        expect(20 * Math.log10(makeupAtTwo![0])).toBeCloseTo(
          live("makeup"),
          5,
        );

        // …and the tone shelf carries the same dB value on its own gain.
        const lowShelf = filters.find((node) => node.type === "lowshelf");
        expect(lowShelf).toBeTruthy();
        const shelfAtTwo = lowShelf!.gain.linearRampToValueAtTime.mock.calls.find(
          ([, time]: [number, number]) => Math.abs(time - 2) < 1e-6,
        );
        expect(shelfAtTwo).toBeTruthy();
        expect(shelfAtTwo![0]).toBeCloseTo(live("lowShelf"), 5);
      } finally {
        automation.lanes.set([]);
      }
    });

    it("leaves stems pre-master so a stem set still sums to the mix", async () => {
      const { compressors, offline } = await renderMaster(
        new Set(["not-rendered"]),
      );

      expect(compressors).toHaveLength(0);
      expect(offline.createDynamicsCompressor).not.toHaveBeenCalled();
    });
  });

});
