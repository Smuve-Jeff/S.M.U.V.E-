import { ComponentFixture, TestBed } from "@angular/core/testing";
import { NO_ERRORS_SCHEMA, signal } from "@angular/core";
import { AudioRecorderViewComponent } from "./audio-recorder-view.component";
import { AudioRecorderService } from "../audio-recorder.service";
import { HapticService } from "../../services/haptic.service";
import { SnackbarService } from "../../services/snackbar.service";
import { LoggingService } from "../../services/logging.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { AudioEngineLatencyService } from "../../services/audio-engine-latency.service";
import { MusicManagerService } from "../../services/music-manager.service";
import { InteractionDialogService } from "../../services/interaction-dialog.service";
import { SmartRecordingService } from "../smart-recording.service";
import { RecordingStatusService } from "../recording-status.service";
import { VocalBackingTrackService } from "../backing-track.service";
import {
  makeWavBlob,
  makeWavBlobFromChannels,
} from "../../testing/mocks/wav-fixture";
import { openCompressedAudioSource } from "../../services/compressed-audio-source";

jest.mock("../../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

describe("AudioRecorderViewComponent", () => {
  let component: AudioRecorderViewComponent;
  let fixture: ComponentFixture<AudioRecorderViewComponent>;

  const mockRecorder = {

    isRecording: signal(false),
    recordingFinished$: { subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })) },
    createRecordingUrl: jest.fn(() => "blob:restored"),
    getOfflineRecordings: jest.fn().mockResolvedValue([]),
    startRecording: jest.fn().mockResolvedValue(undefined),
    stopRecording: jest.fn(),
    deleteOfflineRecording: jest.fn().mockResolvedValue(undefined),
    renameOfflineRecording: jest.fn().mockResolvedValue(undefined),
    revokeRecordingUrl: jest.fn(),
    setRecordingLevel: jest.fn(),
  };

  const punchInBar = signal<number | null>(null);
  const punchOutBar = signal<number | null>(null);
  const punchArmed = signal(false);
  const recordingMode = signal<"normal" | "punch" | "comp">("normal");
  const punchStatusLabel = signal("");
  const mockSmartRecording = {
    addTakeFromRecording: jest.fn().mockResolvedValue(null),
    punchInBar,
    punchOutBar,
    punchArmed,
    recordingMode,
    punchStatusLabel,
    setPunchIn: jest.fn((bar: number) => punchInBar.set(bar)),
    setPunchOut: jest.fn((bar: number) => punchOutBar.set(bar)),
    setRecordingMode: jest.fn((mode: "normal" | "punch" | "comp") =>
      recordingMode.set(mode),
    ),
    armPunch: jest.fn(() => punchArmed.set(true)),
    clearPunchRegion: jest.fn(() => {
      punchInBar.set(null);
      punchOutBar.set(null);
      punchArmed.set(false);
    }),
  };

  const mockHaptic = { light: jest.fn(), medium: jest.fn(), heavy: jest.fn() };
  const mockSnackbar = {
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  };
  const mockLogger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    system: jest.fn(),
  };
  const mockAudioEngine = {
    resume: jest.fn(),
    tempo: signal(120),
    tempoAtStep: jest.fn(() => 120),
    timeSignature: signal({ beats: 4, unit: 4 }),
    meterAtStep: jest.fn(() => ({ beats: 4, unit: 4 })),
    ctx: new (window as any).AudioContext(),
  };

  const mockDialog = {
    confirm: jest.fn().mockResolvedValue(true),
  };
  const mockMusicManager = {
    ensureTrack: jest.fn(),
    addAudioTrack: jest.fn(),
    selectedTrackId: signal<string | null>(null),
    tracks: signal<any[]>([]),
    placeRecordedTake: jest.fn(),
    setInstrument: jest.fn(),
    importAudio: jest.fn(),
    addTrack: jest.fn(() => "midi_track_1"),
    addNoteToTrack: jest.fn(),
  };

  const latencyCompensation = signal(0);
  const mockLatency = {
    trimAudioBuffer: jest.fn((buffer: AudioBuffer) => buffer),
    compensationSeconds: jest.fn(() => 0),
    appliedCompensationMs: latencyCompensation.asReadonly(),
    calibrateAndApply: jest.fn(),
    calibrateWithLoopback: jest.fn(),
    lastLoopback: signal<any>(null),
  };

  const mockRecordingStatus = {
    beginRecording: jest.fn(),
    endRecording: jest.fn(),
  };

  const mockBacking = {
    track: signal<any>(null),
    isPlaying: signal(false),
    loop: signal(false),
    levelPercent: signal(80),
    positionSeconds: signal(0),
    positionLabel: signal("0:00"),
    durationLabel: signal("0:00"),
    lastError: signal<string | null>(null),
    loadFile: jest.fn().mockResolvedValue(true),
    play: jest.fn().mockReturnValue(true),
    restart: jest.fn().mockReturnValue(true),
    stop: jest.fn(),
    clear: jest.fn(),
    setLevel: jest.fn(),
    toggleLoop: jest.fn(),
    addToArrangement: jest.fn(() => "beat"),
    hasTrack: jest.fn(() => mockBacking.track() !== null),
  };

  const rec = (over: Partial<Record<string, unknown>> = {}) => ({
    id: "rec_1",
    name: "Take One",
    timestamp: 1000,
    durationSec: 5,
    url: "blob:rec_1",
    ...over,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    latencyCompensation.set(0);
    punchInBar.set(null);
    punchOutBar.set(null);
    punchArmed.set(false);
    recordingMode.set("normal");
    punchStatusLabel.set("");
    mockLatency.lastLoopback.set(null);
    mockMusicManager.tracks.set([]);
    await TestBed.configureTestingModule({
      imports: [AudioRecorderViewComponent],
      providers: [
        { provide: AudioRecorderService, useValue: mockRecorder },
        { provide: HapticService, useValue: mockHaptic },
        { provide: SnackbarService, useValue: mockSnackbar },
        { provide: LoggingService, useValue: mockLogger },
        { provide: AudioEngineService, useValue: mockAudioEngine },
        { provide: AudioEngineLatencyService, useValue: mockLatency },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: InteractionDialogService, useValue: mockDialog },
        { provide: SmartRecordingService, useValue: mockSmartRecording },
        { provide: RecordingStatusService, useValue: mockRecordingStatus },
        { provide: VocalBackingTrackService, useValue: mockBacking },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioRecorderViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("clicks one bar of count-in before the take is armed", async () => {
    jest.useFakeTimers();
    (component as any).audioContext = mockAudioEngine.ctx;

    const run = (component as any).runCountIn();

    expect(component.captureState()).toBe("counting");
    // 4/4 at the default 120 BPM: one accent plus three clicks.
    expect(mockAudioEngine.ctx.createOscillator).toHaveBeenCalledTimes(4);

    jest.advanceTimersByTime(2100);
    await expect(run).resolves.toBe(true);
    expect(component.countInRemaining()).toBeNull();
    jest.useRealTimers();
  });

  it("clicks the opening 3/4 meter at the mapped tempo", async () => {
    jest.useFakeTimers();
    try {
      (component as any).audioContext = mockAudioEngine.ctx;
      mockAudioEngine.tempoAtStep.mockReturnValueOnce(60);
      mockAudioEngine.meterAtStep.mockReturnValueOnce({ beats: 3, unit: 4 });

      const run = (component as any).runCountIn();

      expect(component.captureState()).toBe("counting");
      expect(component.countInRemaining()).toBe(3);
      expect(mockAudioEngine.ctx.createOscillator).toHaveBeenCalledTimes(3);

      // Three beats at 60 BPM take 3 s, not the 2 s a 4/4 count at the
      // session tempo would take.
      jest.advanceTimersByTime(2100);
      expect(component.countInRemaining()).toBe(3);

      jest.advanceTimersByTime(1000);
      await expect(run).resolves.toBe(true);
      expect(component.countInRemaining()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("cancels a running count-in instead of arming over the click", async () => {
    (component as any).audioContext = mockAudioEngine.ctx;
    component.captureState.set("counting");

    await component.toggleRecord();

    expect(component.captureState()).toBe("idle");
    expect(mockRecorder.startRecording).not.toHaveBeenCalled();
    expect(mockBacking.stop).toHaveBeenCalled();
  });

  it("skips the count-in when it is switched off", async () => {
    component.toggleCountIn();
    (component as any).audioContext = mockAudioEngine.ctx;

    await expect((component as any).runCountIn()).resolves.toBe(true);

    expect(component.captureState()).toBe("idle");
    expect(mockAudioEngine.ctx.createOscillator).not.toHaveBeenCalled();
  });

  it("adds a loaded backing track to the arrangement", async () => {
    mockBacking.track.set({ name: "beat", buffer: { duration: 10 } });

    await component.addBackingToArrangement();

    expect(mockBacking.addToArrangement).toHaveBeenCalled();
    expect(mockSnackbar.success).toHaveBeenCalledWith(
      '"beat" added to the arrangement',
    );
  });

  it("surfaces latency calibration next to the record control", () => {
    expect(component.latencyLabel()).toContain("not calibrated");
    latencyCompensation.set(18);
    expect(component.latencyLabel()).toContain("18 ms");
  });

  it("sets punch handles and arms transport punch from the recorder", () => {
    component.setPunchInBar(3);
    component.setPunchOutBar(8);

    expect(punchInBar()).toBe(3);
    expect(punchOutBar()).toBe(8);

    component.armPunchFromRecorder();

    expect(mockSmartRecording.setRecordingMode).toHaveBeenCalledWith("punch");
    expect(mockSmartRecording.armPunch).toHaveBeenCalled();
    expect(punchArmed()).toBe(true);
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Transport punch armed · bars 3–8",
    );
  });

  it("keeps the punch out bar after the in bar", () => {
    component.setPunchInBar(6);
    expect(punchOutBar()).toBe(7);

    component.setPunchOutBar(2);
    expect(punchOutBar()).toBe(7);
  });

  it("runs the guided loopback test and shows the measured result", async () => {
    const measurement = {
      roundTripMs: 24,
      confidence: "high",
      clicks: [
        { roundTripMs: 23, quality: "good" },
        { roundTripMs: 24, quality: "good" },
        { roundTripMs: 25, quality: "good" },
      ],
    };
    mockLatency.calibrateWithLoopback.mockImplementation(async () => {
      latencyCompensation.set(24);
      return measurement;
    });

    component.openLatencyWizard();
    expect(component.latencyWizardOpen()).toBe(true);
    expect(component.latencyWizardStep()).toBe(1);

    await component.runLatencyWizard();

    expect(mockLatency.calibrateWithLoopback).toHaveBeenCalled();
    expect(component.latencyWizardStep()).toBe(3);
    expect(component.latencyWizardResult()?.roundTripMs).toBe(24);
    expect(component.latencyWizardGoodClicks()).toBe(3);
    expect(mockSnackbar.success).toHaveBeenCalledWith(
      "Latency measured · 24 ms compensation active",
    );
  });

  it("clears a stale loopback result when the quick estimate runs", async () => {
    mockLatency.lastLoopback.set({
      roundTripMs: 24,
      confidence: "high",
      clicks: [{ roundTripMs: 24, quality: "good" }],
    });
    mockLatency.calibrateAndApply.mockResolvedValue({
      recommendedCompensationMs: 12,
    });

    component.openLatencyWizard();
    expect(component.latencyWizardResult()?.roundTripMs).toBe(24);

    await component.runLatencyEstimate();

    expect(component.latencyWizardResult()).toBeNull();
    expect(component.latencyWizardEstimateMs()).toBe(12);
    expect(component.latencyWizardStep()).toBe(3);
  });

  it("shows the loopback error in the wizard instead of closing it", async () => {
    mockLatency.calibrateWithLoopback.mockRejectedValue(
      new Error("No calibration clicks were captured"),
    );

    component.openLatencyWizard();
    await component.runLatencyWizard();

    expect(component.latencyWizardStep()).toBe(3);
    expect(component.latencyWizardError()).toContain("No calibration clicks");
    expect(component.latencyWizardOpen()).toBe(true);
  });

  it("maps dBFS input levels to a 0-100 percentage", () => {
    expect(component.levelToPct(-60)).toBe(0);
    expect(component.levelToPct(-30)).toBe(50);
    expect(component.levelToPct(0)).toBe(100);
    expect(component.levelToPct(-999)).toBe(0);
    expect(component.levelToPct(NaN)).toBe(0);
  });

  it("formats elapsed seconds as mm:ss", () => {
    expect(component.formatTime(0)).toBe("00:00");
    expect(component.formatTime(65)).toBe("01:05");
    expect(component.formatTime(125)).toBe("02:05");
  });

  it("formats take ages as relative time", () => {
    expect(component.formatTakeAge(Date.now() - 30_000)).toBe("30s ago");
    expect(component.formatTakeAge(Date.now() - 120_000)).toBe("2m ago");
  });

  it("loads offline recordings from the recorder service", async () => {
    mockRecorder.getOfflineRecordings.mockResolvedValue([
      { id: "r1", blob: new Blob(["audio"]), name: "Rough", timestamp: 42, settings: {} },
    ]);
    component.ngOnInit();
    await fixture.whenStable();
    expect(component.recordings()).toHaveLength(1);
    expect(component.recordings()[0].name).toBe("Rough");
    expect(component.recordingCount()).toBe(1);
  });

  it("restores the take duration persisted with the blob", async () => {
    mockRecorder.getOfflineRecordings.mockResolvedValue([
      {
        id: "r2",
        blob: new Blob(["audio"]),
        name: "Kept take",
        timestamp: 7,
        settings: { durationSec: 42 },
      },
    ]);
    component.ngOnInit();
    await fixture.whenStable();
    // The bank row must show the real take length, not 0:00.
    expect(component.recordings()[0].durationSec).toBe(42);
  });

  it("lists a transport take with the length stored at the top level", async () => {
    // Transport takes (including one whose clip placement was refused) are
    // written to the same bank but keep their duration outside `settings`.
    mockRecorder.getOfflineRecordings.mockResolvedValue([
      {
        id: "studio_rec_1",
        blob: new Blob(["audio"]),
        name: "Studio Session 10:00:00",
        timestamp: 9,
        duration: 31,
      },
    ]);
    component.ngOnInit();
    await fixture.whenStable();

    expect(component.recordings()).toHaveLength(1);
    expect(component.recordings()[0].durationSec).toBe(31);
    expect(component.recordings()[0].savedOffline).toBe(true);
  });

  it("adds a recovered transport take from the bank to the arrangement", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    const originalFetch = (globalThis as any).fetch;
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    (globalThis as any).fetch = fetchMock;
    (mockAudioEngine.ctx as any).decodeAudioData = jest
      .fn()
      .mockResolvedValue({ duration: 2 });
    try {
      component.recordings.set([
        rec({
          id: "studio_rec_1",
          name: "Studio Session 10:00:00",
          url: "blob:studio_rec_1",
        }),
      ]);

      await component.exportToArrangement(component.recordings()[0]);

      expect(fetchMock).toHaveBeenCalledWith("blob:studio_rec_1");
      expect(mockMusicManager.addAudioTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Studio Session 10:00:00",
          offset: 0,
        }),
      );
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        '"Studio Session 10:00:00" added to arrangement',
      );
    } finally {
      (globalThis as any).fetch = originalFetch;
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("exports a WAV recording blob without fetch, full read, or full decode", async () => {
    const wav = makeWavBlob(4, 8000, 1);
    const fullRead = jest.spyOn(wav, "arrayBuffer");
    const fetchMock = jest.fn();
    const originalFetch = (globalThis as any).fetch;
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    (globalThis as any).fetch = fetchMock;
    (mockAudioEngine.ctx as any).decodeAudioData = jest.fn();
    mockLatency.compensationSeconds.mockReturnValueOnce(0.25);
    try {
      const take = rec({
        id: "studio_rec_blob_wav",
        name: "Blob Take",
        url: "blob:studio_rec_blob_wav",
        blob: wav,
      });
      component.recordings.set([take]);

      await component.exportToArrangement(take);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(fullRead).not.toHaveBeenCalled();
      expect((mockAudioEngine.ctx as any).decodeAudioData).not.toHaveBeenCalled();
      const opts = mockMusicManager.addAudioTrack.mock.calls.at(-1)?.[0];
      expect(opts.clipStreamer).toBeTruthy();
      expect(opts.clipStreamer.isAsyncWindowed()).toBe(true);
      expect(opts.clipOriginSeconds).toBeCloseTo(0.25, 5);
      expect(opts.clipLengthSeconds).toBeCloseTo(3.75, 3);
    } finally {
      (globalThis as any).fetch = originalFetch;
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("exports a compressed recording blob as a bounded streamed clip without full decode", async () => {
    const sampleRate = 8000;
    const frames = 32000;
    const dispose = jest.fn();
    const buffers = jest.fn(async function* (
      startSeconds: number,
      endSeconds: number,
    ) {
      const start = Math.round(startSeconds * sampleRate);
      const end = Math.min(frames, Math.round(endSeconds * sampleRate));
      if (end <= start) return;
      const part = new Float32Array(end - start).fill(0.25);
      yield {
        timestamp: start / sampleRate,
        duration: part.length / sampleRate,
        buffer: {
          numberOfChannels: 2,
          sampleRate,
          length: part.length,
          duration: part.length / sampleRate,
          getChannelData: () => part,
        } as unknown as AudioBuffer,
      };
    });
    openCompressedMock.mockResolvedValue({
      duration: frames / sampleRate,
      sampleRate,
      channels: 2,
      buffers,
      dispose,
    });
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const decodeAudioData = jest
      .fn()
      .mockRejectedValue(new Error("compressed export should not decode"));
    (mockAudioEngine.ctx as any).decodeAudioData = decodeAudioData;
    mockLatency.compensationSeconds.mockReturnValueOnce(0);
    try {
      const take = rec({
        id: "studio_rec_blob_mp3",
        name: "MP3 Take",
        url: "blob:studio_rec_blob_mp3",
        blob: new Blob(["compressed-recording"]),
      });
      component.recordings.set([take]);

      await component.exportToArrangement(take);

      expect(decodeAudioData).not.toHaveBeenCalled();
      expect(buffers).toHaveBeenCalled();
      const opts = mockMusicManager.addAudioTrack.mock.calls.at(-1)?.[0];
      expect(opts.clipStreamer).toBeTruthy();
      expect(opts.clipStreamer.isAsyncWindowed()).toBe(true);
      expect(opts.clipSampleRate).toBe(sampleRate);
      expect(opts.clipChannels).toBe(2);
      expect(opts.clipLengthSeconds).toBeCloseTo(4, 3);
      expect(opts.buffer.duration).toBeCloseTo(4, 3);
      opts.clipStreamer.destroy();
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      openCompressedMock.mockReset();
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("adds a WAV recorder take through a bounded streamer without full decode", async () => {
    const wav = makeWavBlob(4, 8000, 1);
    const wavBytes = await wav.arrayBuffer();
    const originalFetch = (globalThis as any).fetch;
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    (globalThis as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => wavBytes.slice(0),
    });
    (mockAudioEngine.ctx as any).decodeAudioData = jest.fn();
    mockLatency.compensationSeconds.mockReturnValueOnce(0.25);
    try {
      component.recordings.set([
        rec({
          id: "studio_rec_wav",
          name: "Long Take",
          url: "blob:studio_rec_wav",
        }),
      ]);

      await component.exportToArrangement(component.recordings()[0]);

      expect((mockAudioEngine.ctx as any).decodeAudioData).not.toHaveBeenCalled();
      expect(mockMusicManager.addAudioTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Long Take",
          offset: 0,
          clipSampleRate: 8000,
          clipChannels: 1,
        }),
      );
      const opts = mockMusicManager.addAudioTrack.mock.calls.at(-1)?.[0];
      expect(opts.clipStreamer).toBeTruthy();
      expect(opts.clipOriginSeconds).toBeCloseTo(0.25, 5);
      expect(opts.clipLengthSeconds).toBeCloseTo(3.75, 3);
      expect(opts.buffer.duration).toBeCloseTo(4, 3);
    } finally {
      (globalThis as any).fetch = originalFetch;
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("places a refused transport take on the chosen track at its stored punch", async () => {
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    (mockAudioEngine.ctx as any).decodeAudioData = jest
      .fn()
      .mockResolvedValue({ duration: 2 });
    mockMusicManager.tracks.set([{ id: "track-2", name: "Bass" }]);
    mockMusicManager.placeRecordedTake.mockReturnValue({
      trackId: "track-2",
      trackName: "Bass",
      clipId: "clip_recovered",
      startBar: 0,
      lengthBars: 1,
    });
    try {
      const take = rec({
        id: "studio_rec_refused",
        name: "Studio Session 10:00:00",
        blob: new Blob(["audio"]),
        // Punched just before bar 1 and captured 4 ms late: re-running the
        // anchor trims the pre-roll instead of trusting the current playhead.
        placement: {
          trackId: "track-gone",
          trackName: "Lead",
          punchStep: -0.36,
          punchTime: 10,
          captureStartedAt: 10.004,
          tempo: 120,
          stepsPerBeat: 4,
          inputLatencySeconds: 0,
          startedAt: 1,
        },
      });
      component.recordings.set([take]);
      component.startPlacingTake(take);

      expect(component.placingTakeId()).toBe("studio_rec_refused");

      await component.placeTakeOnTrack(take, {
        id: "track-2",
        name: "Bass",
      });

      expect(mockMusicManager.placeRecordedTake).toHaveBeenCalledWith(
        expect.objectContaining({
          trackId: "track-2",
          name: "Studio Session 10:00:00",
          startStep: 0,
          trimSeconds: expect.closeTo(0.041, 6),
          tempo: 120,
        }),
      );
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        "Take placed on Bass at bar 1",
      );
      expect(component.placingTakeId()).toBeNull();
    } finally {
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("places a WAV transport take through a bounded streamer without full decode", async () => {
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    (mockAudioEngine.ctx as any).decodeAudioData = jest.fn();
    mockMusicManager.tracks.set([{ id: "track-2", name: "Bass" }]);
    mockMusicManager.placeRecordedTake.mockReturnValue({
      trackId: "track-2",
      trackName: "Bass",
      clipId: "clip_recovered_wav",
      startBar: 2,
      lengthBars: 2,
    });
    try {
      const take = rec({
        id: "studio_rec_wav",
        name: "Long Take",
        blob: makeWavBlob(4, 8000, 1),
        placement: {
          trackId: "track-gone",
          trackName: "Lead",
          punchStep: 32,
          punchTime: 10,
          captureStartedAt: null,
          tempo: 120,
          stepsPerBeat: 4,
          inputLatencySeconds: 0,
          startedAt: 1,
        },
      });
      component.recordings.set([take]);

      await component.placeTakeOnTrack(take, { id: "track-2", name: "Bass" });

      expect((mockAudioEngine.ctx as any).decodeAudioData).not.toHaveBeenCalled();
      const call = mockMusicManager.placeRecordedTake.mock.calls.at(-1)?.[0];
      expect(call.streamer).toBeTruthy();
      expect(call.buffer.duration).toBeCloseTo(4, 3);
    } finally {
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("transcribes a WAV take from bounded slices without full decode", async () => {
    const sampleRate = 48000;
    const frames = Math.round(0.6 * sampleRate);
    const samples = Array.from(
      { length: frames },
      (_, index) => Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.4,
    );
    const wav = makeWavBlobFromChannels([samples], sampleRate);
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const decode = jest
      .fn()
      .mockRejectedValue(new Error("WAV transcription should not decode"));
    (mockAudioEngine.ctx as any).decodeAudioData = decode;
    mockMusicManager.addTrack.mockReturnValueOnce("midi_wav");
    try {
      component.recordings.set([
        rec({
          id: "rec_wav_midi",
          name: "Vocal Take",
          blob: wav,
          url: "blob:rec_wav_midi",
        }),
      ]);

      await component.latestTakeToMidi();

      expect(decode).not.toHaveBeenCalled();
      expect(mockMusicManager.addTrack).toHaveBeenCalledWith(
        "MIDI · Vocal Take",
        "grand-piano",
      );
      expect(mockMusicManager.addNoteToTrack).toHaveBeenCalledWith(
        "midi_wav",
        expect.objectContaining({ midi: 69 }),
      );
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        expect.stringContaining("Transcribed"),
      );
    } finally {
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("transcribes a compressed take from bounded windows without full decode", async () => {
    const sampleRate = 48000;
    const frames = Math.round(0.6 * sampleRate);
    const samples = Float32Array.from(
      { length: frames },
      (_, index) =>
        Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.4,
    );
    const dispose = jest.fn();
    const buffers = jest.fn(async function* (
      startSeconds: number,
      endSeconds: number,
    ) {
      const start = Math.round(startSeconds * sampleRate);
      const end = Math.min(frames, Math.round(endSeconds * sampleRate));
      if (end <= start) return;
      const part = samples.slice(start, end);
      yield {
        timestamp: start / sampleRate,
        duration: part.length / sampleRate,
        buffer: {
          numberOfChannels: 1,
          sampleRate,
          length: part.length,
          duration: part.length / sampleRate,
          getChannelData: () => part,
        } as unknown as AudioBuffer,
      };
    });
    openCompressedMock.mockResolvedValue({
      duration: frames / sampleRate,
      sampleRate,
      channels: 1,
      buffers,
      dispose,
    });
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const decode = jest
      .fn()
      .mockRejectedValue(new Error("compressed transcription should not decode"));
    (mockAudioEngine.ctx as any).decodeAudioData = decode;
    mockMusicManager.addTrack.mockReturnValueOnce("midi_mp3");
    try {
      component.recordings.set([
        rec({
          id: "rec_mp3_midi",
          name: "Compressed Take",
          blob: new Blob(["compressed-midi"]),
          url: "blob:rec_mp3_midi",
        }),
      ]);

      await component.latestTakeToMidi();

      expect(decode).not.toHaveBeenCalled();
      expect(buffers).toHaveBeenCalledWith(0, frames / sampleRate);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(mockMusicManager.addTrack).toHaveBeenCalledWith(
        "MIDI · Compressed Take",
        "grand-piano",
      );
      expect(mockMusicManager.addNoteToTrack).toHaveBeenCalledWith(
        "midi_mp3",
        expect.objectContaining({ midi: 69 }),
      );
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        expect.stringContaining("Transcribed"),
      );
    } finally {
      openCompressedMock.mockReset();
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("keeps the decode fallback for a non-WAV take when transcribing", async () => {
    const sampleRate = 48000;
    const frames = Math.round(0.6 * sampleRate);
    const samples = new Float32Array(frames);
    for (let index = 0; index < frames; index++) {
      samples[index] =
        Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.4;
    }
    const bytes = new Uint8Array(64).fill(0x44);
    const blob = {
      size: bytes.byteLength,
      slice(start = 0, end = bytes.byteLength) {
        const part = bytes.slice(start, end);
        return {
          arrayBuffer: async () =>
            part.buffer.slice(
              part.byteOffset,
              part.byteOffset + part.byteLength,
            ) as ArrayBuffer,
        };
      },
      arrayBuffer: async () => bytes.slice().buffer,
    } as unknown as Blob;
    const decoded = {
      numberOfChannels: 1,
      length: frames,
      sampleRate,
      duration: frames / sampleRate,
      getChannelData: () => samples,
    } as unknown as AudioBuffer;
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const decode = jest.fn().mockResolvedValue(decoded);
    (mockAudioEngine.ctx as any).decodeAudioData = decode;
    try {
      component.recordings.set([
        rec({ id: "rec_mp3", name: "Compressed Take", blob }),
      ]);

      await component.latestTakeToMidi();

      expect(decode).toHaveBeenCalledTimes(1);
      expect(mockMusicManager.addTrack).toHaveBeenCalledWith(
        "MIDI · Compressed Take",
        "grand-piano",
      );
      expect(mockMusicManager.addNoteToTrack).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ midi: 69 }),
      );
    } finally {
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("does not decode a silent WAV take with no notes to write", async () => {
    const wav = makeWavBlobFromChannels(
      [new Array(12000).fill(0)],
      48000,
    );
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const decode = jest
      .fn()
      .mockRejectedValue(new Error("silent WAV should not decode"));
    (mockAudioEngine.ctx as any).decodeAudioData = decode;
    try {
      component.recordings.set([
        rec({ id: "rec_silent", name: "Silent", blob: wav }),
      ]);

      await component.latestTakeToMidi();

      expect(decode).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        "No clear pitch found in this take",
      );
    } finally {
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("keeps takes without a stored punch on the add-to-arrangement path", () => {
    const take = rec();

    expect(component.canPlaceTake(take)).toBe(false);
    component.startPlacingTake(take);

    expect(component.placingTakeId()).toBeNull();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      expect.stringContaining("Add to arrangement"),
    );
  });

  it("opens the place picker with focus and closes it on Escape", () => {
    jest.useFakeTimers();
    try {
      const take = rec({
        id: "studio_rec_refused",
        name: "Studio Session 10:00:00",
        blob: new Blob(["audio"]),
        placement: {
          trackId: "track-2",
          trackName: "Bass",
          punchStep: 32,
          punchTime: 10,
          captureStartedAt: 10.004,
          tempo: 120,
          stepsPerBeat: 4,
          inputLatencySeconds: 0,
          startedAt: 1,
        },
      });
      mockMusicManager.tracks.set([{ id: "track-2", name: "Bass" }]);
      component.recordings.set([take]);
      fixture.detectChanges();

      const trigger = fixture.nativeElement.querySelector(
        ".arv-row-place",
      ) as HTMLButtonElement;
      expect(trigger).not.toBeNull();
      expect(trigger.getAttribute("aria-label")).toBe(
        "Place Studio Session 10:00:00 on a track",
      );

      trigger.click();
      fixture.detectChanges();
      jest.advanceTimersByTime(0);

      expect(component.placingTakeId()).toBe("studio_rec_refused");
      const tracks = fixture.nativeElement.querySelectorAll(
        ".arv-place-track",
      ) as NodeListOf<HTMLButtonElement>;
      expect(tracks).toHaveLength(1);
      expect(tracks[0].textContent).toContain("Bass");
      expect(tracks[0].textContent).toContain("original");
      expect(document.activeElement).toBe(tracks[0]);

      const picker = fixture.nativeElement.querySelector(
        ".arv-place-picker",
      ) as HTMLElement;
      picker.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      fixture.detectChanges();
      jest.advanceTimersByTime(0);

      expect(component.placingTakeId()).toBeNull();
      expect(fixture.nativeElement.querySelector(".arv-place-picker")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps the picker open when the chosen track no longer exists", async () => {
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    (mockAudioEngine.ctx as any).decodeAudioData = jest
      .fn()
      .mockResolvedValue({ duration: 2 });
    try {
      mockMusicManager.placeRecordedTake.mockReturnValue(null);
      const take = rec({
        id: "studio_rec_orphan",
        blob: new Blob(["audio"]),
        placement: {
          trackId: "track-gone",
          trackName: "Lead",
          punchStep: 32,
          punchTime: 10,
          captureStartedAt: null,
          tempo: 120,
          stepsPerBeat: 4,
          inputLatencySeconds: 0,
          startedAt: 1,
        },
      });
      component.recordings.set([take]);
      component.startPlacingTake(take);

      await component.placeTakeOnTrack(take, {
        id: "track-2",
        name: "Bass",
      });

      expect(mockSnackbar.error).toHaveBeenCalledWith(
        expect.stringContaining("no longer exists"),
      );
      expect(component.placingTakeId()).toBe("studio_rec_orphan");
    } finally {
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("re-reads offline takes when the app regains focus", async () => {
    mockRecorder.getOfflineRecordings.mockResolvedValue([
      {
        id: "r_focus",
        blob: new Blob(["audio"]),
        name: "Saved elsewhere",
        timestamp: 5,
        settings: { durationSec: 3 },
      },
    ]);
    component.onAppFocus();
    await fixture.whenStable();
    expect(component.recordings().map(({ id }) => id)).toContain("r_focus");
  });

  it("does not refresh takes while a capture is armed", () => {
    mockRecorder.isRecording.set(true);
    mockRecorder.getOfflineRecordings.mockClear();
    component.onAppFocus();
    expect(mockRecorder.getOfflineRecordings).not.toHaveBeenCalled();
    mockRecorder.isRecording.set(false);
  });

  it("banks the duration measured by the recorder service", () => {
    (component as any).handleRecordingFinished({
      id: "rec_9",
      blob: new Blob(),
      url: "blob:rec_9",
      name: "Recorded chorus",
      durationSec: 12,
    });
    expect(component.recordings()[0].durationSec).toBe(12);
    expect(component.recordings()[0].name).toBe("Recorded chorus");
    expect(mockRecordingStatus.endRecording).toHaveBeenCalledWith(
      "audio-recorder",
    );
  });

  it("measures a WAV take level from bounded slices without full decode", async () => {
    const wav = makeWavBlob(2, 8000, 1);
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const decodeAudioData = jest
      .fn()
      .mockRejectedValue(new Error("WAV level should not decode"));
    (mockAudioEngine.ctx as any).decodeAudioData = decodeAudioData;
    try {
      (component as any).handleRecordingFinished({
        id: "rec_wav_level",
        blob: wav,
        url: "blob:rec_wav_level",
        name: "WAV Take",
        durationSec: 2,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(decodeAudioData).not.toHaveBeenCalled();
      expect(component.takeLevels()["rec_wav_level"]).toBe("ok");
      expect(mockRecorder.setRecordingLevel).toHaveBeenCalledWith(
        "rec_wav_level",
        "ok",
        expect.any(Number),
      );
    } finally {
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("measures a compressed take level from bounded packets without full decode", async () => {
    const sampleRate = 48000;
    const frames = 48000;
    const samples = new Float32Array(frames).fill(0.7);
    const dispose = jest.fn();
    openCompressedMock.mockResolvedValue({
      duration: 1,
      sampleRate,
      channels: 1,
      buffers: async function* () {
        yield {
          timestamp: 0,
          duration: 1,
          buffer: {
            numberOfChannels: 1,
            sampleRate,
            length: frames,
            duration: 1,
            getChannelData: () => samples,
          } as unknown as AudioBuffer,
        };
      },
      dispose,
    });
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const decodeAudioData = jest
      .fn()
      .mockRejectedValue(new Error("compressed level should not decode"));
    (mockAudioEngine.ctx as any).decodeAudioData = decodeAudioData;
    try {
      (component as any).handleRecordingFinished({
        id: "rec_mp3_level",
        blob: new Blob(["compressed-take"]),
        url: "blob:rec_mp3_level",
        name: "Compressed Take",
        durationSec: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(decodeAudioData).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(component.takeLevels()["rec_mp3_level"]).toBe("ok");
      expect(mockRecorder.setRecordingLevel).toHaveBeenCalledWith(
        "rec_mp3_level",
        "ok",
        expect.any(Number),
      );
    } finally {
      openCompressedMock.mockReset();
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
    }
  });

  it("feeds the banked take into the active comp group", () => {
    const blob = new Blob(["take"], { type: "audio/wav" });
    (component as any).handleRecordingFinished({
      id: "rec_comp",
      blob,
      url: "blob:rec_comp",
      name: "Chorus pass",
      durationSec: 8,
    });

    expect(mockSmartRecording.addTakeFromRecording).toHaveBeenCalledWith(
      expect.objectContaining({
        blob,
        label: "Chorus pass",
        durationMs: 8000,
        trackName: "Audio Recorder",
      }),
    );
  });

  it("releases the microphone once a take is banked", () => {
    const stop = jest.fn();
    component.currentStream.set({
      getTracks: () => [{ stop }],
      getAudioTracks: () => [{ stop }],
    } as unknown as MediaStream);
    (component as any).handleRecordingFinished({
      id: "rec_10",
      blob: new Blob(),
      url: "blob:rec_10",
      durationSec: 3,
    });
    expect(stop).toHaveBeenCalled();
    expect(component.currentStream()).toBeNull();
  });

  it("promotes the latest recording even when the offline list is newest-first", () => {
    component.recordings.set([
      rec({ id: "rec_latest", name: "Latest", durationSec: 7 }),
      rec({ id: "rec_old", name: "Older", durationSec: 3 }),
    ]);
    component.promoteToTake();
    expect(component.takes()[0].durationSec).toBe(7);
  });

  it("deletes a recording from persistence before revoking its object URL", async () => {
    component.recordings.set([rec()]);
    await component.deleteRecording("rec_1");
    expect(mockRecorder.deleteOfflineRecording).toHaveBeenCalledWith("rec_1");
    expect(mockRecorder.revokeRecordingUrl).toHaveBeenCalledWith("blob:rec_1");
    expect(component.recordings()).toHaveLength(0);
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Recording removed from list",
    );
  });

  it("keeps the recording and URL when persistent deletion fails", async () => {
    mockRecorder.deleteOfflineRecording.mockRejectedValueOnce(new Error("disk full"));
    component.recordings.set([rec()]);
    await component.deleteRecording("rec_1");
    expect(component.recordings()).toHaveLength(1);
    expect(mockRecorder.revokeRecordingUrl).not.toHaveBeenCalled();
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      "Could not delete recording — try again",
    );
  });

  it("persists a renamed take and ignores whitespace-only names", async () => {
    component.recordings.set([rec()]);
    component.startRename(component.recordings()[0]);
    component.renameValue.set("  Verse comp  ");
    await component.confirmRename();
    expect(mockRecorder.renameOfflineRecording).toHaveBeenCalledWith("rec_1", "Verse comp");
    expect(component.recordings()[0].name).toBe("Verse comp");
    expect(component.renamingId()).toBeNull();

    component.startRename(component.recordings()[0]);
    component.renameValue.set("  ");
    await component.confirmRename();
    expect(component.recordings()[0].name).toBe("Verse comp");
    expect(component.renamingId()).toBe("rec_1");
  });

  it("rolls back an in-memory rename if persistence fails", async () => {
    mockRecorder.renameOfflineRecording.mockRejectedValueOnce(new Error("disk full"));
    component.recordings.set([rec()]);
    component.startRename(component.recordings()[0]);
    component.renameValue.set("New name");
    await component.confirmRename();
    expect(component.recordings()[0].name).toBe("Take One");
    expect(component.renamingId()).toBe("rec_1");
  });

  it("does not allow concurrent microphone acquisition from repeated taps", async () => {
    let finishRequest!: (stream: MediaStream) => void;
    const getUserMedia = jest.fn(() => new Promise<MediaStream>((resolve) => {
      finishRequest = resolve;
    }));
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });

    const firstTap = component.toggleRecord();
    await component.toggleRecord();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    finishRequest({ getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream);
    await firstTap;
    expect(mockRecorder.startRecording).toHaveBeenCalledTimes(1);
    component.ngOnDestroy();
  });

  it("preserves an in-memory take if offline persistence fails", () => {
    (component as any).handleRecordingFinished({
      id: "rec_ephemeral",
      blob: new Blob(["audio"]),
      url: "blob:ephemeral",
      name: "Ephemeral take",
      durationSec: 6,
      persisted: false,
    });
    expect(component.recordings()[0]).toEqual(expect.objectContaining({
      id: "rec_ephemeral",
      savedOffline: false,
    }));
    expect((component as any).pendingRecordingSaves.get("rec_ephemeral").blob).toBeInstanceOf(Blob);
    expect(mockSnackbar.warning).toHaveBeenCalledWith(expect.stringContaining("could not be saved offline"));
  });

  it("saves an ephemeral take when storage becomes available", async () => {
    const item = { id: "rec_ephemeral", blob: new Blob(["audio"]), name: "Take", timestamp: 1, settings: {} };
    (component as any).pendingRecordingSaves.set(item.id, item);
    (mockRecorder as any).saveOfflineRecording = jest.fn().mockResolvedValue(undefined);
    component.recordings.set([rec({ id: item.id, name: "New name", savedOffline: false })]);
    await component.saveRecordingOffline(item.id);
    expect((mockRecorder as any).saveOfflineRecording).toHaveBeenCalledWith({ ...item, name: "New name" });
    expect(component.recordings()[0].savedOffline).toBe(true);
  });

  it("shows recorder format based on the active MediaRecorder codec", () => {
    (mockRecorder as any).mediaRecorder = { mimeType: "audio/mp4;codecs=mp4a.40.2" };
    expect(component.recordingFormatLabel()).toBe("MP4 / MP4A.40.2");
  });

  it("does not replace fresh recordings with a late storage refresh", async () => {
    let finishLoad!: (items: any[]) => void;
    mockRecorder.getOfflineRecordings.mockReturnValueOnce(new Promise((resolve) => {
      finishLoad = resolve;
    }));
    const pendingLoad = (component as any).loadOfflineRecordings();
    (component as any).handleRecordingFinished({
      id: "rec_live",
      blob: new Blob(),
      url: "blob:rec_live",
      name: "Live take",
      durationSec: 8,
      persisted: false,
    });
    finishLoad([]);
    await pendingLoad;
    expect(component.recordings().map(({ id }) => id)).toContain("rec_live");
  });

  it("renames a recording in place", async () => {
    component.recordings.set([rec()]);
    component.startRename(component.recordings()[0]);
    expect(component.renamingId()).toBe("rec_1");
    component.renameValue.set("Final Take");
    await component.confirmRename();
    expect(component.recordings()[0].name).toBe("Final Take");
    expect(component.renamingId()).toBeNull();
  });

  it("toggles the noise gate and notifies via snackbar", () => {
    component.toggleNoiseGate();
    expect(component.noiseGateEnabled()).toBe(true);
    expect(mockSnackbar.warning).toHaveBeenCalledWith(
      "Arm the microphone first to use the noise gate",
    );
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Noise gate ON (threshold: -50 dB)",
    );
    component.toggleNoiseGate();
    expect(component.noiseGateEnabled()).toBe(false);
  });

  it("clamps the noise gate threshold to the -80..-20 range", () => {
    component.setNoiseGateThreshold(-90);
    expect(component.noiseGateThreshold()).toBe(-80);
    component.setNoiseGateThreshold(-10);
    expect(component.noiseGateThreshold()).toBe(-20);
    component.setNoiseGateThreshold(-40);
    expect(component.noiseGateThreshold()).toBe(-40);
  });

  it("clamps input trim and labels the applied gain", () => {
    component.setInputTrim(99);
    expect(component.inputTrimDb()).toBe(24);
    expect(component.inputTrimLabel()).toBe("+24 dB");
    component.setInputTrim(-99);
    expect(component.inputTrimDb()).toBe(-24);
    expect(component.inputTrimLabel()).toBe("-24 dB");
    component.setInputTrim(12);
    expect(component.inputTrimDb()).toBe(12);
    expect(component.inputTrimLabel()).toBe("+12 dB");
  });

  it("latches and clears the input clip indicator", () => {
    component.inputClipping.set(true);
    component.clearClip();
    expect(component.inputClipping()).toBe(false);
  });

  it("restores a separate trim for each selected input", () => {
    localStorage.clear();
    component.selectedInputId.set("mic-a");
    component.setInputTrim(7);
    component.selectedInputId.set("mic-b");
    component.setInputTrim(-3);

    component.selectedInputId.set("mic-a");
    (component as any).restoreInputTrimForDevice("mic-a");
    expect(component.inputTrimDb()).toBe(7);

    component.selectedInputId.set("mic-b");
    (component as any).restoreInputTrimForDevice("mic-b");
    expect(component.inputTrimDb()).toBe(-3);

    component.selectedInputId.set(null);
    component.setInputTrim(-5);
    (component as any).restoreInputTrimForDevice(null);
    expect(component.inputTrimDb()).toBe(-5);
  });

  it("mutes monitoring immediately from the feedback guard", () => {
    component.monitoringEnabled.set(true);
    component.muteMonitoring();
    expect(component.monitoringEnabled()).toBe(false);
    expect(mockSnackbar.warning).toHaveBeenCalledWith(
      "Monitoring muted — feedback guard",
    );
  });

  it("shows the feedback guard while monitoring is live", () => {
    component.monitoringEnabled.set(true);
    component.monitorRisk.set("speakers");
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Speakers detected");
    expect(text).toContain("MUTE NOW");
  });

  it("renders the pre-capture trim control", () => {
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("INPUT TRIM");
    expect(text).toContain("0 dB");
    expect(text).toContain("CLIP");
  });

  it("promotes the most recent recording into an active take", () => {
    component.recordings.set([rec({ durationSec: 7 })]);
    component.promoteToTake();
    expect(component.takes()).toHaveLength(1);
    expect(component.takes()[0].isActive).toBe(true);
    expect(component.takes()[0].name).toBe("Take 1");
    expect(component.takes()[0].durationSec).toBe(7);
  });

  it("refuses to promote a take when nothing is recorded", () => {
    component.recordings.set([]);
    component.promoteToTake();
    expect(component.takes()).toHaveLength(0);
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      "Record something first to promote a take",
    );
  });

  it("selects a single take as active for comping", () => {
    component.recordings.set([rec()]);
    component.promoteToTake();
    component.promoteToTake();
    component.selectTake(component.takes()[0].id);
    expect(component.takes()[0].isActive).toBe(true);
    expect(component.takes()[1].isActive).toBe(false);
  });

  it("toggles per-take mute state", () => {
    component.recordings.set([rec()]);
    component.promoteToTake();
    const takeId = component.takes()[0].id;
    component.toggleTakeMute(takeId);
    expect(component.takeMuted()[takeId]).toBe(true);
    component.toggleTakeMute(takeId);
    expect(component.takeMuted()[takeId]).toBe(false);
  });

  it("removes a take and its mute entry", () => {
    component.recordings.set([rec()]);
    component.promoteToTake();
    const takeId = component.takes()[0].id;
    component.toggleTakeMute(takeId);
    component.removeTake(takeId);
    expect(component.takes()).toHaveLength(0);
    expect(component.takeMuted()[takeId]).toBeUndefined();
  });

  it("clears all takes after a confirmed dialog", async () => {
    component.recordings.set([rec()]);
    component.promoteToTake();
    await component.clearAllTakes();
    expect(mockDialog.confirm).toHaveBeenCalled();
    expect(component.takes()).toHaveLength(0);
    expect(mockSnackbar.info).toHaveBeenCalledWith("All takes cleared");
  });

  it("keeps takes intact when the clear dialog is cancelled", async () => {
    mockDialog.confirm.mockResolvedValueOnce(false);
    component.recordings.set([rec()]);
    component.promoteToTake();
    await component.clearAllTakes();
    expect(component.takes()).toHaveLength(1);
    expect(mockSnackbar.info).not.toHaveBeenCalledWith("All takes cleared");
  });

  it("arms recording from the idle REC state", async () => {
    const getUserMedia = jest.fn().mockResolvedValue({
      getAudioTracks: () => [],
      getTracks: () => [],
    });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });
    await component.toggleRecord();
    expect(getUserMedia).toHaveBeenCalled();
    expect(mockRecorder.startRecording).toHaveBeenCalled();
    expect(mockRecordingStatus.beginRecording).toHaveBeenCalledWith(
      "audio-recorder",
      expect.objectContaining({
        type: "audio-recorder",
        inputLabel: "Default microphone",
        takeNumber: expect.any(Number),
      }),
    );
    expect(mockSnackbar.success).toHaveBeenCalledWith(
      "Recording armed — capture live input",
    );
    component.ngOnDestroy(); // clear intervals / contexts
  });

  it("records through the noise gate and closes it when armed", async () => {
    const gateGain = { value: 1, setTargetAtTime: jest.fn() };
    const captureStream = { id: "gated-stream" };
    const analyser = {
      fftSize: 0,
      frequencyBinCount: 128,
      getByteFrequencyData: jest.fn(),
    };
    const FakeAudioContext = jest.fn().mockImplementation(() => ({
      currentTime: 0,
      destination: {},
      createAnalyser: jest.fn(() => analyser),
      createGain: jest.fn(() => ({
        gain: gateGain,
        connect: jest.fn(),
        disconnect: jest.fn(),
      })),
      createMediaStreamSource: jest.fn(() => ({ connect: jest.fn() })),
      createMediaStreamDestination: jest.fn(() => ({ stream: captureStream })),
      close: jest.fn().mockResolvedValue(undefined),
    }));
    const OriginalCtx = (globalThis as any).AudioContext;
    (globalThis as any).AudioContext = FakeAudioContext;

    const getUserMedia = jest.fn().mockResolvedValue({
      getAudioTracks: () => [],
      getTracks: () => [],
    });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia },
      configurable: true,
    });

    try {
      await component.toggleRecord();

      // The recorder receives the gated bus, not the raw microphone stream.
      expect(mockRecorder.startRecording).toHaveBeenCalledWith(captureStream);

      component.toggleNoiseGate();
      expect(gateGain.setTargetAtTime).toHaveBeenCalledWith(0, 0, 0.01);
    } finally {
      (globalThis as any).AudioContext = OriginalCtx;
      component.ngOnDestroy();
    }
  });

  it("uses the engine audio graph for input capture and leaves it open", async () => {
    const captureStream = { id: "engine-gated-stream" };
    const makeNode = () => ({
      gain: { value: 1, setTargetAtTime: jest.fn() },
      connect: jest.fn(),
      disconnect: jest.fn(),
    });
    const engineCtx: any = {
      currentTime: 0,
      state: "running",
      destination: {},
      createMediaStreamSource: jest.fn(() => ({
        connect: jest.fn(),
        disconnect: jest.fn(),
      })),
      createAnalyser: jest.fn(() => ({
        fftSize: 0,
        frequencyBinCount: 128,
        getByteTimeDomainData: jest.fn(),
        getByteFrequencyData: jest.fn(),
      })),
      createGain: jest.fn(() => makeNode()),
      createMediaStreamDestination: jest.fn(() => ({ stream: captureStream })),
      resume: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const originalCtx = mockAudioEngine.ctx;
    mockAudioEngine.ctx = engineCtx;
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: jest.fn().mockResolvedValue({
          getAudioTracks: () => [],
          getTracks: () => [],
        }),
      },
      configurable: true,
    });

    try {
      await component.toggleRecord();

      expect(engineCtx.createMediaStreamSource).toHaveBeenCalled();
      expect(mockRecorder.startRecording).toHaveBeenCalledWith(captureStream);

      component.ngOnDestroy();
      expect(engineCtx.close).not.toHaveBeenCalled();
    } finally {
      mockAudioEngine.ctx = originalCtx;
    }
  });

  it("stops recording when already armed", () => {
    mockRecorder.isRecording.set(true);
    component.toggleRecord();
    expect(mockRecorder.stopRecording).toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith("Recording stopped");
    component.ngOnDestroy();
  });

  it("rejects exporting a recording that has no audio data", () => {
    component.recordings.set([rec({ url: "" })]);
    component.exportToArrangement(component.recordings()[0]);
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      "Recording has no audio data to export",
    );
    expect(mockMusicManager.addAudioTrack).not.toHaveBeenCalled();
  });
  it('stops the take when the capture input disappears', () => {
    component.captureState.set('recording');
    const stopRecording = component.recorder.stopRecording as jest.Mock;
    stopRecording.mockClear();

    (component as any).handleCaptureInputLost();

    expect(stopRecording).toHaveBeenCalled();
    expect(component.captureState()).toBe('idle');
    expect(component.captureError()).toContain(
      'microphone disconnected mid-take',
    );
    expect(mockRecordingStatus.endRecording).toHaveBeenCalled();
  });

  it('detaches the input watch before its own teardown', () => {
    const track: any = { onended: null, stop: jest.fn() };
    component.currentStream.set({
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as any);

    (component as any).watchCaptureInput();
    expect(track.onended).toBeInstanceOf(Function);

    (component as any).releaseInputStream();

    // Closing our own stream must not look like the device vanishing.
    expect(track.onended).toBeNull();
    expect(track.stop).toHaveBeenCalled();
  });

  it('stops the take when the browser mutes the input instead of ending it', () => {
    const track: any = { onended: null, onmute: null, stop: jest.fn() };
    component.currentStream.set({
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as any);
    component.captureState.set('recording');

    (component as any).watchCaptureInput();
    expect(track.onmute).toBeInstanceOf(Function);

    track.onmute();

    expect(component.captureState()).toBe('idle');
    expect(component.captureError()).toContain('stopped delivering audio');
  });

});
