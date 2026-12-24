import { TestBed } from "@angular/core/testing";
import { signal } from "@angular/core";
import { VocalBackingTrackService } from "./backing-track.service";
import { AudioEngineService } from "../services/audio-engine.service";
import { LoggingService } from "../services/logging.service";
import { MusicManagerService } from "../services/music-manager.service";
import { LocalStorageService } from "../services/local-storage.service";
import { openCompressedAudioSource } from "../services/compressed-audio-source";

jest.mock("../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

function makeBuffer(durationSeconds: number): AudioBuffer {
  return {
    duration: durationSeconds,
    numberOfChannels: 1,
    length: Math.round(durationSeconds * 48000),
    sampleRate: 48000,
  } as unknown as AudioBuffer;
}

function makeWavFile(
  name: string,
  seconds: number,
  sampleRate: number,
  channels = 1,
): File {
  const frames = Math.round(seconds * sampleRate);
  const dataBytes = frames * channels * 2;
  const bytes = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(bytes);
  const tag = (at: number, value: string) =>
    [...value].forEach((char, index) =>
      view.setUint8(at + index, char.charCodeAt(0)),
    );
  tag(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, dataBytes, true);
  return new File([bytes], name, { type: "audio/wav" });
}

function mockCompressedSource(options: {
  duration?: number;
  sampleRate?: number;
  channels?: number;
} = {}) {
  const duration = options.duration ?? 40;
  const sampleRate = options.sampleRate ?? 8000;
  const channels = options.channels ?? 1;
  openCompressedMock.mockImplementation(async () => ({
    duration,
    sampleRate,
    channels,
    async *buffers(startSeconds: number, endSeconds: number) {
      const start = Math.max(0, startSeconds);
      const end = Math.min(duration, endSeconds);
      const frames = Math.max(1, Math.round((end - start) * sampleRate));
      const data = Array.from({ length: channels }, () =>
        new Float32Array(frames).fill(0.25),
      );
      yield {
        timestamp: start,
        duration: frames / sampleRate,
        buffer: {
          numberOfChannels: channels,
          sampleRate,
          length: frames,
          duration: frames / sampleRate,
          getChannelData: (channel: number) =>
            data[Math.min(channel, channels - 1)],
          copyFromChannel: () => {},
          copyToChannel: () => {},
        },
      };
    },
    dispose: jest.fn(),
  }));
}

describe("VocalBackingTrackService", () => {
  let service: VocalBackingTrackService;
  let ctx: any;
  let source: any;
  let gain: any;
  const addAudioTrack = jest.fn();
  const tracks = signal<Array<{ id: string }>>([]);
  // Keyed like IndexedDB, so a different project id finds nothing.
  const records = new Map<string, any>();
  const storageMock = {
    saveItem: jest.fn(async (_store: string, item: any) => {
      records.set(item.id, item);
    }),
    getItem: jest.fn(async (_store: string, id: string) => records.get(id) ?? null),
    deleteItem: jest.fn(async (_store: string, id: string) => {
      records.delete(id);
    }),
  };

  beforeEach(() => {
    addAudioTrack.mockClear();
    openCompressedMock.mockReset();
    tracks.set([]);
    records.clear();
    storageMock.saveItem.mockClear();
    storageMock.getItem.mockClear();
    storageMock.deleteItem.mockClear();
    source = {
      buffer: null,
      loop: false,
      onended: null,
      connect: jest.fn(),
      disconnect: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
    };
    gain = {
      gain: { value: 1, setTargetAtTime: jest.fn() },
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
    ctx = {
      currentTime: 5,
      state: "running",
      destination: {},
      decodeAudioData: jest.fn().mockResolvedValue(makeBuffer(30)),
      createBufferSource: jest.fn(() => source),
      createGain: jest.fn(() => gain),
      resume: jest.fn().mockResolvedValue(undefined),
    };

    TestBed.configureTestingModule({
      providers: [
        VocalBackingTrackService,
        { provide: AudioEngineService, useValue: { ctx, tempo: signal(120) } },
        { provide: MusicManagerService, useValue: { addAudioTrack, tracks } },
        { provide: LocalStorageService, useValue: storageMock },
        {
          provide: LoggingService,
          useValue: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
        },
      ],
    });
    service = TestBed.inject(VocalBackingTrackService);
  });

  afterEach(() => {
    service.clear();
  });

  it("decodes an uploaded file as the backing track", async () => {
    const loaded = await service.loadFile(
      new File([new Uint8Array([1])], "Beat 01.mp3"),
    );

    expect(loaded).toBe(true);
    expect(service.track()?.name).toBe("Beat 01");
    expect(service.hasTrack()).toBe(true);
    expect(service.durationLabel()).toBe("0:30");
  });

  it("stores the uploaded file with the project and restores it", async () => {
    await service.loadFile(new File([new Uint8Array([1, 2, 3])], "Bed.wav"));

    await service.persistProject("project-1");

    expect(storageMock.saveItem).toHaveBeenCalledWith(
      "project_media",
      expect.objectContaining({ id: "backing_project-1", name: "Bed" }),
    );

    service.clear();
    expect(service.hasTrack()).toBe(false);

    expect(await service.restoreProject("project-1")).toBe(true);
    expect(service.track()?.name).toBe("Bed");
  });

  it("writes the file once instead of on every autosave", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "Bed.wav"));

    await service.persistProject("project-1");
    await service.persistProject("project-1");

    expect(storageMock.saveItem).toHaveBeenCalledTimes(1);
  });

  it("removes the stored guide once the track is cleared", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "Bed.wav"));
    await service.persistProject("project-1");

    service.clear();
    await service.persistProject("project-1");

    expect(storageMock.deleteItem).toHaveBeenCalledWith(
      "project_media",
      "backing_project-1",
    );
  });

  it("does not inherit the previous set's guide track", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "Bed.wav"));
    await service.persistProject("project-1");

    expect(await service.restoreProject("project-2")).toBe(false);
    expect(service.hasTrack()).toBe(false);
  });

  it("will not add a guide that is already in the song", async () => {
    const buffer = new (globalThis as any).AudioBuffer({
      length: 480,
      sampleRate: 48000,
      numberOfChannels: 1,
    });
    tracks.set([{ id: "audio_1" }]);

    service.useBuffer(buffer, "Beat", "audio_1");

    expect(await service.addToArrangement()).toBeNull();
    expect(addAudioTrack).not.toHaveBeenCalled();
  });

  it("uses a song track as the guide with storable WAV bytes", () => {
    const buffer = new (globalThis as any).AudioBuffer({
      length: 480,
      sampleRate: 48000,
      numberOfChannels: 1,
    });
    buffer.getChannelData(0).fill(0.25);

    expect(service.useBuffer(buffer, "Beat")).toBe(true);

    const file = service.archiveFile()!;
    expect(file.name).toBe("Beat");
    expect(file.mimeType).toBe("audio/wav");
    expect(new TextDecoder().decode(file.data.subarray(0, 4))).toBe("RIFF");
    expect(service.track()?.buffer).toBe(buffer);
  });

  it("hands the uploaded file to the project archive", async () => {
    await service.loadFile(
      new File([new Uint8Array([1, 2, 3])], "Bed.wav", { type: "audio/wav" }),
    );

    const file = service.archiveFile();

    expect(file?.name).toBe("Bed");
    expect(file?.mimeType).toBe("audio/wav");
    expect(Array.from(file!.data)).toEqual([1, 2, 3]);
  });

  it("adopts the guide track an imported archive carried", async () => {
    const blob = new Blob([new Uint8Array([4, 5])], { type: "audio/wav" });

    expect(
      await service.adoptProject("project-9", { name: "Imported Bed", blob }),
    ).toBe(true);

    expect(service.track()?.name).toBe("Imported Bed");
    expect(storageMock.saveItem).toHaveBeenCalledWith(
      "project_media",
      expect.objectContaining({ id: "backing_project-9", name: "Imported Bed" }),
    );
    expect(Array.from(service.archiveFile()!.data)).toEqual([4, 5]);
  });

  it("reports a file it cannot decode instead of pretending it loaded", async () => {
    ctx.decodeAudioData.mockRejectedValue(new Error("unsupported container"));

    const loaded = await service.loadFile(
      new File([new Uint8Array([1])], "broken.mp3"),
    );

    expect(loaded).toBe(false);
    expect(service.hasTrack()).toBe(false);
    expect(service.lastError()).toMatch(/could not read/i);
  });

  it("plays from the requested offset at the scheduled time", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "beat.wav"));

    expect(service.play(4, 6)).toBe(true);

    expect(source.start).toHaveBeenCalledWith(6, 4);
    expect(source.connect).toHaveBeenCalledWith(gain);
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination);
    expect(service.isPlaying()).toBe(true);
    expect(service.positionSeconds()).toBe(4);
  });

  it("starts a play press at the end of the track from the top", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "beat.wav"));

    service.play(29.999, 6);

    expect(source.start).toHaveBeenCalledWith(6, 0);
    expect(service.positionSeconds()).toBe(0);
  });

  it("stops the source and clears the playing state", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "beat.wav"));
    service.play(0);

    service.stop();

    expect(source.stop).toHaveBeenCalled();
    expect(source.disconnect).toHaveBeenCalled();
    expect(service.isPlaying()).toBe(false);
  });

  it("keeps the monitor level in sync with the control", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "beat.wav"));
    service.play(0);

    service.setLevel(25);

    expect(service.level()).toBeCloseTo(0.25, 6);
    expect(gain.gain.setTargetAtTime).toHaveBeenCalledWith(0.25, 5, 0.02);
  });

  it("applies loop changes to the playing source", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "beat.wav"));
    service.play(0);

    service.toggleLoop();

    expect(service.loop()).toBe(true);
    expect(source.loop).toBe(true);
  });

  it("adds the loaded track to the arrangement at bar 1", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "beat.wav"));

    expect(await service.addToArrangement()).toBe("beat");
    expect(addAudioTrack).toHaveBeenCalledWith(
      expect.objectContaining({ name: "beat", offset: 0 }),
    );
  });

  it("adds nothing when no track is loaded", async () => {
    expect(await service.addToArrangement()).toBeNull();
    expect(addAudioTrack).not.toHaveBeenCalled();
  });

  it("loads an uploaded WAV guide as a bounded streamer without full decode", async () => {
    const loaded = await service.loadFile(makeWavFile("long.wav", 32, 8000));

    expect(loaded).toBe(true);
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    const track = service.track()!;
    expect(track.streamer).toBeTruthy();
    expect(track.streamer!.isAsyncWindowed()).toBe(false);
    expect(track.durationSeconds).toBeCloseTo(32, 2);
    expect(track.buffer.duration).toBeCloseTo(30, 2);
    expect(service.durationLabel()).toBe("0:32");
  });

  it("plays a streamed WAV guide from the requested offset", async () => {
    await service.loadFile(makeWavFile("long.wav", 32, 8000));

    expect(service.play(4, 6)).toBe(true);

    expect(source.start).toHaveBeenCalledWith(6, 4, 26);
    expect(source.connect).toHaveBeenCalledWith(gain);
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination);
    expect(service.isPlaying()).toBe(true);
    expect(service.positionSeconds()).toBe(4);
    service.stop();
  });

  it("schedules the next WAV window near the end of the first window", async () => {
    await service.loadFile(makeWavFile("long.wav", 32, 8000));
    const timers: Array<{ cb: () => void; ms: number }> = [];
    const timerSpy = jest
      .spyOn(global, "setTimeout")
      .mockImplementation(((cb: () => void, ms?: number) => {
        timers.push({ cb, ms: ms ?? 0 });
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout);

    try {
      expect(service.play(0, 5)).toBe(true);
      expect(source.start).toHaveBeenLastCalledWith(5, 0, 30);
      expect(timers.length).toBeGreaterThan(0);
      expect(timers[0].ms).toBeGreaterThan(20000);

      timers[0].cb();
      for (let i = 0; i < 6; i++) await Promise.resolve();

      // The 30 s window ends at 35 s; the 2 s tail comes from the recentred
      // 17 s resident window that begins at 15 s.
      expect(source.start).toHaveBeenLastCalledWith(35, 15, 2);
      expect(service.track()?.buffer.duration).toBeLessThanOrEqual(30.01);
    } finally {
      timerSpy.mockRestore();
      service.stop();
    }
  });

  it("streams a compressed guide and seeks into the next bounded window", async () => {
    mockCompressedSource({ duration: 40, sampleRate: 8000, channels: 1 });
    const loaded = await service.loadFile(
      new File([new Uint8Array(300_000)], "long.mp3", { type: "audio/mpeg" }),
    );

    expect(loaded).toBe(true);
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    const track = service.track()!;
    expect(track.streamer?.isAsyncWindowed()).toBe(true);
    expect(track.durationSeconds).toBeCloseTo(40, 2);
    expect(track.buffer.duration).toBeCloseTo(30, 2);

    expect(service.play(31, 5)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(source.start).toHaveBeenCalledWith(5, 1, 9);
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    service.stop();
  });

  it("adds a streamed guide to the arrangement as a separate streamed clip", async () => {
    await service.loadFile(makeWavFile("guide.wav", 32, 8000, 2));
    ctx.decodeAudioData.mockClear();
    addAudioTrack.mockClear();

    expect(await service.addToArrangement()).toBe("guide");

    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    const call = addAudioTrack.mock.calls[0][0];
    expect(call.offset).toBe(0);
    expect(call.clipStreamer).toBeTruthy();
    expect(call.clipStreamer).not.toBe(service.track()?.streamer);
    expect(call.clipStreamer.isAsyncWindowed()).toBe(false);
    expect(call.clipOriginSeconds).toBe(0);
    expect(call.clipLengthSeconds).toBeCloseTo(32, 2);
    expect(call.clipSampleRate).toBe(8000);
    expect(call.clipChannels).toBe(2);
    expect(call.buffer.duration).toBeCloseTo(30, 2);
  });

  it("restores a stored guide through the streamer without full decode", async () => {
    await service.loadFile(makeWavFile("long.wav", 32, 8000));
    await service.persistProject("project-wav");
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();

    service.clear();
    ctx.decodeAudioData.mockClear();

    expect(await service.restoreProject("project-wav")).toBe(true);
    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    expect(service.track()?.streamer).toBeTruthy();
    expect(service.durationLabel()).toBe("0:32");
  });

  it("clears the loaded track", async () => {
    await service.loadFile(new File([new Uint8Array([1])], "beat.wav"));

    service.clear();

    expect(service.track()).toBeNull();
    expect(service.hasTrack()).toBe(false);
  });
});
