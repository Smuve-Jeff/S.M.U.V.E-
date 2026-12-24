import { TestBed } from "@angular/core/testing";
import { AudioImportService } from "./audio-import.service";
import { FileLoaderService } from "../services/file-loader.service";
import { AudioEngineService } from "../services/audio-engine.service";
import { MusicManagerService } from "../services/music-manager.service";
import { LoggingService } from "../services/logging.service";
import { SnackbarService } from "../services/snackbar.service";
import { createSampleStreamer } from "../services/sample-streamer.service";
import { openCompressedAudioSource } from "../services/compressed-audio-source";

jest.mock("../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

describe("AudioImportService (stretch engine)", () => {
  let service: AudioImportService;
  let addAudioTrackMock: jest.Mock;
  let addTrackMock: jest.Mock;
  let replaceTrackNotesMock: jest.Mock;
  let decodeToAudioBufferMock: jest.Mock;
  let snackbarMock: {
    warning: jest.Mock;
    error: jest.Mock;
    success: jest.Mock;
    info: jest.Mock;
  };

  function makeBuffer(
    ctx: any,
    samples: number,
    freq = 440,
    sampleRate = 44100,
  ): AudioBuffer {
    const buf = ctx.createBuffer(1, samples, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < samples; i++) {
      data[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate);
    }
    return buf;
  }

  function extended80(value: number): Uint8Array {
    const out = new Uint8Array(10);
    const exponent = Math.floor(Math.log2(value));
    const exp = exponent + 16383;
    let mantissa = BigInt(value) << BigInt(63 - exponent);
    out[0] = (exp >> 8) & 0x7f;
    out[1] = exp & 0xff;
    for (let i = 9; i >= 2; i--) {
      out[i] = Number(mantissa & 0xffn);
      mantissa >>= 8n;
    }
    return out;
  }

  /** A valid PCM16 AIFF or AIFF-C file with zeroed audio frames. */
  function makeAiffFile(
    name: string,
    seconds: number,
    sampleRate: number,
    channels: number,
    options: { aifcCompression?: string } = {},
  ): File {
    const frames = Math.round(seconds * sampleRate);
    const blockAlign = channels * 2;
    const dataBytes = frames * blockAlign;
    const isAifc = options.aifcCompression !== undefined;
    const commBodySize = isAifc ? 23 : 18;
    const ssndAt = 12 + 8 + commBodySize + (commBodySize & 1);
    const dataAt = ssndAt + 16;
    const total = dataAt + dataBytes;
    const bytes = new ArrayBuffer(total);
    const view = new DataView(bytes);
    const tag = (at: number, value: string) =>
      [...value].forEach((char, index) =>
        view.setUint8(at + index, char.charCodeAt(0)),
      );
    tag(0, "FORM");
    view.setUint32(4, total - 8, false);
    tag(8, isAifc ? "AIFC" : "AIFF");
    tag(12, "COMM");
    view.setUint32(16, commBodySize, false);
    view.setUint16(20, channels, false);
    view.setUint32(22, frames, false);
    view.setUint16(26, 16, false);
    new Uint8Array(bytes, 28, 10).set(extended80(sampleRate));
    if (isAifc) {
      tag(38, options.aifcCompression!);
      view.setUint8(42, 0);
    }
    tag(ssndAt, "SSND");
    view.setUint32(ssndAt + 4, 8 + dataBytes, false);
    view.setUint32(ssndAt + 8, 0, false);
    view.setUint32(ssndAt + 12, 0, false);
    return new File([bytes], name, {
      type: isAifc ? "audio/aifc" : "audio/aiff",
    });
  }

  /**
   * A valid PCM16 WAV whose header declares the supplied format. Optional
   * `extraChunks` bytes are inserted between WAVE and the fmt chunk.
   */
  function makeWavFile(
    name: string,
    seconds: number,
    sampleRate: number,
    channels: number,
    extraChunks = new Uint8Array(0),
  ): File {
    const bytesPerSample = 2 * channels;
    const dataBytes = Math.round(seconds * sampleRate) * bytesPerSample;
    const fmtOffset = 12 + extraChunks.byteLength;
    const dataOffset = fmtOffset + 24;
    const bytes = new ArrayBuffer(dataOffset + 8 + dataBytes);
    const view = new DataView(bytes);
    const tag = (at: number, value: string) =>
      [...value].forEach((char, index) =>
        view.setUint8(at + index, char.charCodeAt(0)),
      );

    tag(0, "RIFF");
    view.setUint32(4, bytes.byteLength - 8, true);
    tag(8, "WAVE");
    new Uint8Array(bytes).set(extraChunks, 12);
    tag(fmtOffset, "fmt ");
    view.setUint32(fmtOffset + 4, 16, true);
    view.setUint16(fmtOffset + 8, 1, true);
    view.setUint16(fmtOffset + 10, channels, true);
    view.setUint32(fmtOffset + 12, sampleRate, true);
    view.setUint32(fmtOffset + 16, sampleRate * bytesPerSample, true);
    view.setUint16(fmtOffset + 20, bytesPerSample, true);
    view.setUint16(fmtOffset + 22, 16, true);
    tag(dataOffset, "data");
    view.setUint32(dataOffset + 4, dataBytes, true);

    return new File([bytes], name, { type: "audio/wav" });
  }

  function makeSineWavBlob(
    sampleRate: number,
    segments: Array<{ frequency: number; seconds: number }>,
  ): Blob {
    const totalFrames = segments.reduce(
      (sum, segment) => sum + Math.round(segment.seconds * sampleRate),
      0,
    );
    const bytes = new Uint8Array(44 + totalFrames * 2);
    const view = new DataView(bytes.buffer);
    const tag = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) {
        view.setUint8(offset + i, text.charCodeAt(i));
      }
    };
    tag(0, "RIFF");
    view.setUint32(4, 36 + totalFrames * 2, true);
    tag(8, "WAVE");
    tag(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, "data");
    view.setUint32(40, totalFrames * 2, true);
    let frame = 0;
    for (const segment of segments) {
      const frames = Math.round(segment.seconds * sampleRate);
      for (let i = 0; i < frames; i++) {
        const sample =
          Math.sin((2 * Math.PI * segment.frequency * i) / sampleRate) * 0.4;
        const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        view.setInt16(44 + frame * 2, value, true);
        frame++;
      }
    }
    return {
      size: bytes.byteLength,
      slice(start = 0, end = bytes.byteLength) {
        const from = Math.max(0, Math.min(bytes.byteLength, start));
        const to = Math.max(from, Math.min(bytes.byteLength, end));
        const part = bytes.slice(from, to);
        return {
          size: part.byteLength,
          arrayBuffer: async () =>
            part.buffer.slice(
              part.byteOffset,
              part.byteOffset + part.byteLength,
            ),
        };
      },
      arrayBuffer: async () => bytes.slice().buffer,
    } as unknown as Blob;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    (globalThis.URL as any).createObjectURL ??= jest.fn(() => "blob:mock");
    (globalThis.URL as any).revokeObjectURL ??= jest.fn();
    const ctx = {
      sampleRate: 44100,
      currentTime: 0,
      createBuffer: jest.fn((channels: number, length: number, sr: number) => {
        const channelData: Float32Array[] = [];
        for (let c = 0; c < channels; c++) {
          channelData.push(new Float32Array(length));
        }
        return {
          numberOfChannels: channels,
          length,
          sampleRate: sr,
          duration: length / sr,
          getChannelData: (c: number) => channelData[c],
          copyToChannel: (data: Float32Array, c: number, offset = 0) => {
            channelData[c].set(data, offset);
          },
        };
      }),
    } as any;

    const audioEngineMock = {
      ctx,
    } as any;

    TestBed.configureTestingModule({
      providers: [
        AudioImportService,
        {
          provide: FileLoaderService,
          useValue: {
            pickLocalFiles: jest.fn(),
            decodeToAudioBuffer: (decodeToAudioBufferMock = jest.fn()),
          },
        },
        { provide: AudioEngineService, useValue: audioEngineMock },
        {
          provide: MusicManagerService,
          useValue: {
            addAudioTrack: (addAudioTrackMock = jest.fn()),
            addTrack: (addTrackMock = jest.fn(() => "track-midi")),
            replaceTrackNotes: (replaceTrackNotesMock = jest.fn()),
          },
        },
        {
          provide: LoggingService,
          useValue: { warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: SnackbarService,
          useValue: (snackbarMock = {
            warning: jest.fn(),
            error: jest.fn(),
            success: jest.fn(),
            info: jest.fn(),
          }),
        },
      ],
    });
    service = TestBed.inject(AudioImportService);
  });

  it("should create", () => {
    expect(service).toBeTruthy();
  });

  it("reads a long mono WAV's duration from its header", async () => {
    const file = makeWavFile("mono-12s.wav", 12, 8_000, 1);

    const seconds = await (service as any).estimateDurationFromFile(file);

    expect(seconds).toBeCloseTo(12, 3);
    expect(seconds).toBeGreaterThan(10);
  });

  it("reads a long stereo WAV's duration from its header", async () => {
    const file = makeWavFile("stereo-12s.wav", 12, 8_000, 2);

    const seconds = await (service as any).estimateDurationFromFile(file);

    expect(seconds).toBeCloseTo(12, 3);
    expect(seconds).toBeGreaterThan(10);
  });

  it("falls back to the size estimate when a WAV header is malformed", async () => {
    // No RIFF/WAVE tags or byte rate: this must not be mistaken for a valid
    // header, and the conservative stereo PCM assumption keeps the import.
    const file = new File([new Uint8Array(384_000)], "broken.wav", {
      type: "audio/wav",
    });

    const seconds = await (service as any).estimateDurationFromFile(file);

    expect(seconds).toBeCloseTo(file.size / 192_000, 5);
    expect(seconds).toBeCloseTo(2, 3);
  });

  it("finds the fmt chunk after a leading JUNK chunk", async () => {
    // An odd 7-byte JUNK body plus its word-alignment pad pushes fmt from 12
    // to 28, so a fixed-offset read lands five bytes into the JUNK payload.
    const junk = new Uint8Array(16);
    [..."JUNK"].forEach((char, index) =>
      junk[index] = char.charCodeAt(0),
    );
    new DataView(junk.buffer).setUint32(4, 7, true);
    const file = makeWavFile("junk-before-fmt.wav", 12, 8_000, 1, junk);

    const seconds = await (service as any).estimateDurationFromFile(file);

    expect(seconds).toBeCloseTo(12, 3);
    expect(seconds).toBeGreaterThan(10);
  });

  it("falls back when a WAV header is truncated below 44 bytes", async () => {
    // Reading the byte rate at offset 28 throws for this fixture; the catch
    // must keep the import instead of failing the whole file.
    const file = new File([new Uint8Array(8)], "truncated.wav", {
      type: "audio/wav",
    });

    const seconds = await (service as any).estimateDurationFromFile(file);

    expect(seconds).toBe(1);
  });

  it("adds a long dropped WAV as a streamed clip without decoding or copying the whole file", async () => {
    const file = makeWavFile("long-drop.wav", 12, 8_000, 1);
    const fullRead = jest.spyOn(file, "arrayBuffer");
    addAudioTrackMock.mockClear();
    decodeToAudioBufferMock.mockClear();

    const added = await service.addDroppedFilesToArrangement([file], 3);

    expect(added).toBe(1);
    expect(fullRead).not.toHaveBeenCalled();
    expect(decodeToAudioBufferMock).not.toHaveBeenCalled();
    expect(addAudioTrackMock).toHaveBeenCalledTimes(1);
    const call = addAudioTrackMock.mock.calls[0][0];
    expect(call.name).toBe("long-drop");
    expect(call.offset).toBe(3);
    expect(call.buffer).toBeTruthy();
    expect(call.clipStreamer).toBeTruthy();
    expect(call.clipStreamer.isAsyncWindowed()).toBe(true);
    expect(call.clipOriginSeconds).toBe(0);
    expect(call.clipLengthSeconds).toBeCloseTo(12, 2);
    expect(call.clipSampleRate).toBe(8_000);
    expect(call.clipChannels).toBe(1);
  });

  it("reads a long AIFF's duration from its COMM chunk", async () => {
    const file = makeAiffFile("mono-12s.aiff", 12, 8_000, 1);

    const seconds = await (service as any).estimateDurationFromFile(file);

    expect(seconds).toBeCloseTo(12, 3);
    expect(seconds).toBeGreaterThan(10);
  });

  it("adds a long dropped AIFF as a streamed clip without decoding or copying the whole file", async () => {
    const file = makeAiffFile("long-drop.aiff", 12, 8_000, 1);
    const fullRead = jest.spyOn(file, "arrayBuffer");
    addAudioTrackMock.mockClear();
    decodeToAudioBufferMock.mockClear();
    openCompressedMock.mockClear();

    const added = await service.addDroppedFilesToArrangement([file], 2);

    expect(added).toBe(1);
    expect(fullRead).not.toHaveBeenCalled();
    expect(decodeToAudioBufferMock).not.toHaveBeenCalled();
    expect(openCompressedMock).not.toHaveBeenCalled();
    expect(addAudioTrackMock).toHaveBeenCalledTimes(1);
    const call = addAudioTrackMock.mock.calls[0][0];
    expect(call.name).toBe("long-drop");
    expect(call.offset).toBe(2);
    expect(call.buffer?.duration).toBeCloseTo(12, 2);
    expect(call.clipStreamer).toBeTruthy();
    expect(call.clipStreamer.isAsyncWindowed()).toBe(true);
    expect(call.clipOriginSeconds).toBe(0);
    expect(call.clipLengthSeconds).toBeCloseTo(12, 2);
    expect(call.clipSampleRate).toBe(8_000);
    expect(call.clipChannels).toBe(1);
  });

  it.each([
    { name: "guide.aifc", type: "", label: "extension" },
    { name: "guide.upload", type: "audio/aifc", label: "MIME type" },
  ])("streams a long AIFF-C file by $label", async ({ name, type }) => {
    const source = makeAiffFile(name, 12, 8_000, 1, {
      aifcCompression: "sowt",
    });
    const file = new File([await source.arrayBuffer()], name, { type });
    const fullRead = jest.spyOn(file, "arrayBuffer");
    addAudioTrackMock.mockClear();
    decodeToAudioBufferMock.mockClear();
    openCompressedMock.mockClear();

    const seconds = await (service as any).estimateDurationFromFile(file);
    const added = await service.addDroppedFilesToArrangement([file], 1);

    expect(seconds).toBeCloseTo(12, 3);
    expect(added).toBe(1);
    expect(fullRead).not.toHaveBeenCalled();
    expect(decodeToAudioBufferMock).not.toHaveBeenCalled();
    expect(openCompressedMock).not.toHaveBeenCalled();
    const call = addAudioTrackMock.mock.calls[0][0];
    expect(call.clipStreamer).toBeTruthy();
    expect(call.clipStreamer.isAsyncWindowed()).toBe(true);
    expect(call.clipLengthSeconds).toBeCloseTo(12, 2);
  });

  it("keeps a short AIFF on the full decode path", async () => {
    const file = makeAiffFile("short.aiff", 2, 8_000, 1);
    decodeToAudioBufferMock.mockResolvedValue(
      makeBuffer(service.audioEngine.ctx, 8_000),
    );
    decodeToAudioBufferMock.mockClear();

    const imported = await (service as any).prepareImportedAudio(file);

    expect(decodeToAudioBufferMock).toHaveBeenCalledTimes(1);
    expect(imported.sampleStreamer).toBeNull();
  });

  it("should time-stretch a buffer by 2x (slower)", () => {
    const buf = makeBuffer(service.audioEngine.ctx, 44100);
    const out = service.stretchBuffer(buf, 2);
    expect(out.length).toBeGreaterThan(buf.length * 1.85);
    expect(out.numberOfChannels).toBe(1);
    expect(out.sampleRate).toBe(44100);
  });

  it("should time-stretch a buffer by 0.5x (faster)", () => {
    const buf = makeBuffer(service.audioEngine.ctx, 44100);
    const out = service.stretchBuffer(buf, 0.5);
    expect(out.length).toBeLessThan(buf.length * 0.6);
    expect(out.length).toBeGreaterThan(buf.length * 0.4);
  });

  it("should pitch-shift by semitones preserving duration", () => {
    const buf = makeBuffer(service.audioEngine.ctx, 44100);
    const out = service.pitchShiftBuffer(buf, 12);
    expect(out.length).toBeGreaterThan(buf.length * 0.8);
    expect(out.length).toBeLessThan(buf.length * 1.2);
  });

  it("should tempo-match a faster source to a slower target (lengthen)", () => {
    const buf = makeBuffer(service.audioEngine.ctx, 44100);
    const out = service.tempoMatchBuffer(buf, 140, 70);
    expect(out.length).toBeGreaterThan(buf.length * 1.85);
  });

  it("should tempo-match a slower source to a faster target (shorten)", () => {
    const buf = makeBuffer(service.audioEngine.ctx, 44100);
    const out = service.tempoMatchBuffer(buf, 60, 120);
    expect(out.length).toBeLessThan(buf.length * 0.6);
  });

  it("tempo-matches the selected import to the project tempo and reports the ratio", () => {
    const imported: any = {
      id: "bpm1",
      name: "loop",
      stretchRatio: 1,
      buffer: makeBuffer(service.audioEngine.ctx, 4096),
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);

    // Mock engine reports no tempo → the 120 BPM default is used.
    const ratio = service.matchSelectedToProjectTempo(140);
    expect(ratio).toBeCloseTo(140 / 120, 3);
    expect(service.selectedAudio()?.stretchRatio).toBeCloseTo(1.167, 3);

    // Invalid source BPM or no selection → no-op.
    expect(service.matchSelectedToProjectTempo(0)).toBeNull();
    service.selectedAudio.set(null);
    expect(service.matchSelectedToProjectTempo(120)).toBeNull();
  });

  it("transcribes the selected import into one batched MIDI track", async () => {
    const buf = makeBuffer(service.audioEngine.ctx, 35280, 440, 44100);
    const imported: any = {
      id: "midi-1",
      name: "hummed hook",
      buffer: buf,
      blob: new Blob(),
      url: "blob:hum",
      duration: buf.duration,
      sampleRate: buf.sampleRate,
      channels: 1,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
      sampleStreamer: null,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);

    await expect(service.transcribeSelectedToMidi()).resolves.toBe(1);

    expect(addTrackMock).toHaveBeenCalledWith(
      "MIDI · hummed hook",
      "grand-piano",
      "midi",
    );
    expect(replaceTrackNotesMock).toHaveBeenCalledTimes(1);
    const [trackId, notes] = replaceTrackNotesMock.mock.calls[0];
    expect(trackId).toBe("track-midi");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ midi: 69, step: 0 });
    expect(notes[0].length).toBeGreaterThanOrEqual(1);
    expect(notes[0].velocity).toBeGreaterThan(0);
    expect(snackbarMock.success).toHaveBeenCalledWith(
      expect.stringContaining("Transcribed 1 note to MIDI"),
    );
    expect(service.isTranscribing()).toBe(false);
  });

  it("transcribes a streamed trim region from bounded WAV slices without a decoded buffer", async () => {
    const sampleRate = 48000;
    const blob = makeSineWavBlob(sampleRate, [
      { frequency: 440, seconds: 0.4 },
      { frequency: 523.25, seconds: 0.4 },
    ]);
    const imported: any = {
      id: "midi-long",
      name: "streamed hook",
      buffer: null,
      blob,
      url: "blob:streamed",
      duration: 0.8,
      sampleRate,
      channels: 1,
      trimStart: 0.5,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
      sampleStreamer: null,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);
    addTrackMock.mockClear();
    replaceTrackNotesMock.mockClear();

    await expect(service.transcribeSelectedToMidi()).resolves.toBe(1);

    expect(decodeToAudioBufferMock).not.toHaveBeenCalled();
    expect(addTrackMock).toHaveBeenCalledWith(
      "MIDI · streamed hook",
      "grand-piano",
      "midi",
    );
    const [, notes] = replaceTrackNotesMock.mock.calls[0];
    expect(notes).toHaveLength(1);
    expect(notes[0].midi).toBe(72);
    expect(snackbarMock.success).toHaveBeenCalledWith(
      expect.stringContaining("Transcribed 1 note to MIDI"),
    );
  });

  it("does not create a MIDI track when the import has no clear pitch", async () => {
    const buf = makeBuffer(service.audioEngine.ctx, 17640, 440, 44100);
    buf.getChannelData(0).fill(0);
    const imported: any = {
      id: "midi-2",
      name: "silence",
      buffer: buf,
      blob: new Blob(),
      url: "blob:silence",
      duration: buf.duration,
      sampleRate: buf.sampleRate,
      channels: 1,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
      sampleStreamer: null,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);

    await expect(service.transcribeSelectedToMidi()).resolves.toBe(0);
    expect(addTrackMock).not.toHaveBeenCalled();
    expect(replaceTrackNotesMock).not.toHaveBeenCalled();
    expect(snackbarMock.info).toHaveBeenCalledWith(
      "No clear pitch found in this audio",
    );
  });

  it("requires a selected import before transcribing", async () => {
    service.selectedAudio.set(null);

    await expect(service.transcribeSelectedToMidi()).resolves.toBe(0);
    expect(addTrackMock).not.toHaveBeenCalled();
    expect(snackbarMock.warning).toHaveBeenCalledWith(
      "Select an imported audio file first",
    );
  });

  it("should keep imported-audio state empty by default", () => {
    expect(service.importedAudio().length).toBe(0);
    expect(service.totalDuration()).toBe(0);
    expect(service.isLoading()).toBe(false);
  });

  it("applies stretch/pitch/fade metadata when rendering edits", async () => {
    const buf = makeBuffer(service.audioEngine.ctx, 22050);
    const imported: any = {
      id: "a1",
      name: "clip",
      buffer: buf,
      blob: new Blob(),
      url: "blob:raw",
      duration: buf.duration,
      sampleRate: buf.sampleRate,
      channels: buf.numberOfChannels,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1.25,
      pitchSemitones: 2,
      fadeIn: 0.05,
      fadeOut: 0.05,
      loopStart: 0,
      loopEnd: 1,
      normalize: true,
      editedBlob: null,
      editedUrl: null,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);
    const blob = await service.applyEdits();
    expect(blob).toBeTruthy();
    expect(service.selectedAudio()?.editedBlob).toBeTruthy();
  });

  it("cancelEdits restores the last applied settings", async () => {
    const buf = makeBuffer(service.audioEngine.ctx, 4096);
    const imported: any = {
      id: "a2",
      name: "clip",
      buffer: buf,
      blob: new Blob(),
      url: "blob:raw2",
      duration: buf.duration,
      sampleRate: buf.sampleRate,
      channels: buf.numberOfChannels,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);
    await service.applyEdits();
    service.setGain(1.8);
    expect(service.selectedAudio()?.gain).toBeCloseTo(1.8);
    service.cancelEdits();
    expect(service.selectedAudio()?.gain).toBeCloseTo(1);
  });

  it("removeAudio revokes urls for cleanup", () => {
    const revokeSpy = jest.spyOn(URL, "revokeObjectURL");
    const imported: any = {
      id: "a3",
      name: "clip",
      buffer: makeBuffer(service.audioEngine.ctx, 1024),
      blob: new Blob(),
      url: "blob:raw3",
      duration: 1,
      sampleRate: 44100,
      channels: 1,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: "blob:edited3",
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);
    service.removeAudio("a3");
    expect(revokeSpy).toHaveBeenCalledWith("blob:raw3");
    expect(revokeSpy).toHaveBeenCalledWith("blob:edited3");
  });

  it("exposes a validated catalogue of enhancement presets", () => {
    const ids = service.enhancePresets.map((preset) => preset.id);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
    expect(service.enhancePreset()).toBe("clean");

    service.setEnhancePreset("master");
    expect(service.enhancePreset()).toBe("master");

    service.setEnhancePreset("not-a-preset" as any);
    expect(service.enhancePreset()).toBe("master");
  });

  it("enhances an imported file non-destructively and restores the original", async () => {
    const buf = makeBuffer(service.audioEngine.ctx, 4096);
    const imported: any = {
      id: "enh1",
      name: "instrumental",
      buffer: buf,
      blob: new Blob(),
      url: "blob:instrumental",
      duration: buf.duration,
      sampleRate: buf.sampleRate,
      channels: buf.numberOfChannels,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);

    const blob = await service.enhanceQuality("vocal");

    expect(blob).toBeInstanceOf(Blob);
    const enhanced = service.selectedAudio()!;
    expect(enhanced.enhancedPreset).toBe("vocal");
    expect(enhanced.enhancedBuffer).toBeTruthy();
    expect(enhanced.editedBlob).toBeInstanceOf(Blob);
    expect(enhanced.editedUrl).toBeTruthy();
    // The decoded import is preserved so the enhancement stays reversible.
    expect(enhanced.buffer).toBe(buf);
    expect(service.isEnhancing()).toBe(false);

    // Edits render from the enhanced source, never the raw decode.
    const edited = await service.applyEdits();
    expect(edited).toBeInstanceOf(Blob);

    service.clearEnhancement();
    const restored = service.selectedAudio()!;
    expect(restored.enhancedBuffer).toBeNull();
    expect(restored.enhancedPreset).toBeNull();
    expect(restored.editedUrl).toBeNull();
    expect(restored.buffer).toBe(buf);
  });

  it("does not enhance without a selected import", async () => {
    service.selectedAudio.set(null);
    await expect(service.enhanceQuality("clean")).resolves.toBeNull();
  });

  it("forwards SampleStreamer clip admission fields when adding a long import to the project", () => {
    const buf = makeBuffer(service.audioEngine.ctx, 48000 * 40, 440, 48000);
    const streamer = createSampleStreamer({ maxResidentSeconds: 30 });
    const pcm = new Float32Array(48000 * 40);
    pcm.set(buf.getChannelData(0));
    streamer.attachSource("blob:long", pcm.buffer, 48000, 1);
    streamer.setPlayhead(0);

    const imported: any = {
      id: "long-1",
      name: "qa-long-loop",
      buffer: streamer.getResidentBuffer(),
      blob: new Blob(),
      url: "blob:long",
      duration: 40,
      sampleRate: 48000,
      channels: 1,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
      sampleStreamer: streamer,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);

    service.addToProject(imported);

    expect(addAudioTrackMock).toHaveBeenCalledTimes(1);
    const call = addAudioTrackMock.mock.calls[0][0];
    expect(call.clipStreamer).toBe(streamer);
    expect(call.clipOriginSeconds).toBe(0);
    expect(call.clipLengthSeconds).toBeCloseTo(40, 3);
    expect(call.buffer.duration).toBeLessThan(call.clipLengthSeconds);
    expect(call.clipSampleRate).toBe(48000);
    expect(call.clipChannels).toBe(1);
  });
  it("adds edited audio through a bounded streamer without re-decoding the edited WAV", async () => {
    const buf = makeBuffer(service.audioEngine.ctx, 35280, 440, 44100);
    const decode = jest
      .fn()
      .mockRejectedValue(new Error("edited add should not decode"));
    (service.audioEngine.ctx as any).decodeAudioData = decode;
    const imported: any = {
      id: "edit-stream",
      name: "trimmed synth",
      buffer: buf,
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" }),
      url: "blob:trimmed",
      duration: buf.duration,
      sampleRate: buf.sampleRate,
      channels: 1,
      trimStart: 0.5,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
      sampleStreamer: null,
    };
    service.importedAudio.set([imported]);
    service.selectedAudio.set(imported);
    addAudioTrackMock.mockClear();

    service.addToProject(imported);
    for (let i = 0; i < 50 && addAudioTrackMock.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(decode).not.toHaveBeenCalled();
    expect(addAudioTrackMock).toHaveBeenCalledTimes(1);
    const call = addAudioTrackMock.mock.calls[0][0];
    expect(call.clipStreamer).toBeTruthy();
    expect(call.clipStreamer.isAsyncWindowed()).toBe(true);
    expect(call.clipOriginSeconds).toBe(0);
    expect(call.clipLengthSeconds).toBeCloseTo(0.4, 2);
    expect(call.clipSampleRate).toBe(44100);
    expect(call.clipChannels).toBe(1);
    expect(call.buffer.duration).toBeCloseTo(0.4, 2);
    call.clipStreamer.destroy();
  });

  function mockCompressedSource(duration = 12, sampleRate = 8000, channels = 2) {
    const frames = Math.round(duration * sampleRate);
    const data = Array.from({ length: channels }, (_, channel) =>
      Float32Array.from({ length: frames }, (_, i) =>
        Math.sin((i / sampleRate) * Math.PI * 2 * (220 + channel * 110)),
      ),
    );
    const buffer = {
      numberOfChannels: channels,
      sampleRate,
      length: frames,
      duration,
      getChannelData: (channel: number) => data[channel],
      copyFromChannel: () => {},
      copyToChannel: () => {},
    } as unknown as AudioBuffer;
    const dispose = jest.fn();
    openCompressedMock.mockResolvedValue({
      duration,
      sampleRate,
      channels,
      async *buffers() {
        yield { timestamp: 0, duration, buffer };
      },
      dispose,
    });
    return { dispose };
  }

  it("streams a long compressed import without decoding the whole file", async () => {
    mockCompressedSource();
    const file = new File([new Uint8Array(300_000)], "long.mp3", {
      type: "audio/mpeg",
    });
    decodeToAudioBufferMock.mockClear();

    const imported = await (service as any).prepareImportedAudio(file);

    expect(decodeToAudioBufferMock).not.toHaveBeenCalled();
    expect(imported.sampleStreamer).toBeTruthy();
    expect(imported.sampleStreamer.isAsyncWindowed()).toBe(true);
    expect(imported.duration).toBe(12);
    expect(imported.sampleRate).toBe(8000);
    expect(imported.channels).toBe(2);
    expect(imported.buffer?.duration).toBe(12);
  });

  it("streams a low-bitrate compressed file even when the size estimate is under 10 seconds", async () => {
    mockCompressedSource(19.2);
    // 120 KB of Ogg estimates 5 s at the nominal 192 kbps, but the real file
    // is 19.2 s and must still use the streaming reader.
    const file = new File([new Uint8Array(120_000)], "low-bitrate.ogg", {
      type: "audio/ogg",
    });
    decodeToAudioBufferMock.mockClear();

    const imported = await (service as any).prepareImportedAudio(file);

    expect(decodeToAudioBufferMock).not.toHaveBeenCalled();
    expect(openCompressedMock).toHaveBeenCalledTimes(1);
    expect(imported.sampleStreamer).toBeTruthy();
    expect(imported.sampleStreamer.isAsyncWindowed()).toBe(true);
    expect(imported.duration).toBeCloseTo(19.2, 2);
  });

  it("drops a long compressed file as a streamed clip without full decode", async () => {
    mockCompressedSource();
    const file = new File([new Uint8Array(300_000)], "long-drop.ogg", {
      type: "audio/ogg",
    });
    addAudioTrackMock.mockClear();
    decodeToAudioBufferMock.mockClear();

    const added = await service.addDroppedFilesToArrangement([file], 2);

    expect(added).toBe(1);
    expect(decodeToAudioBufferMock).not.toHaveBeenCalled();
    const call = addAudioTrackMock.mock.calls[0][0];
    expect(call.clipStreamer).toBeTruthy();
    expect(call.clipLengthSeconds).toBeCloseTo(12, 3);
    expect(call.buffer.duration).toBe(12);
  });

  it("falls back to full decode when the compressed reader rejects a file", async () => {
    openCompressedMock.mockRejectedValue(new Error("unsupported codec"));
    const file = new File([new Uint8Array(300_000)], "long.m4a", {
      type: "audio/mp4",
    });
    decodeToAudioBufferMock.mockResolvedValue(
      makeBuffer(service.audioEngine.ctx, 48000),
    );
    decodeToAudioBufferMock.mockClear();

    const imported = await (service as any).prepareImportedAudio(file);

    expect(decodeToAudioBufferMock).toHaveBeenCalledTimes(1);
    expect(imported.sampleStreamer).toBeNull();
    expect(imported.buffer).toBeTruthy();
  });

  it('streams PCM WAV windows and converts samples using the WAV header', () => {
    const frames = 8;
    const bytes = new ArrayBuffer(44 + frames * 4);
    const view = new DataView(bytes);
    const tag = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    tag(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); tag(8, 'WAVE');
    tag(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, 2, true); view.setUint32(24, 4, true); view.setUint32(28, 16, true);
    view.setUint16(32, 4, true); view.setUint16(34, 16, true); tag(36, 'data');
    view.setUint32(40, frames * 4, true);
    for (let frame = 0; frame < frames; frame++) {
      view.setInt16(44 + frame * 4, frame * 1000, true);
      view.setInt16(46 + frame * 4, -frame * 1000, true);
    }
    const streamer = createSampleStreamer({ maxResidentSeconds: 1 });
    expect(streamer.attachWavSource('blob:test', bytes)).toBe(true);
    expect(streamer.getDuration()).toBe(2);
    streamer.setPlayhead(4);
    const window = streamer.getResidentBuffer()!;
    expect(window.numberOfChannels).toBe(2);
    expect(window.sampleRate).toBe(4);
    expect(window.duration).toBe(1);
    expect(window.getChannelData(0)[0]).toBeCloseTo(0.061035, 4);
    expect(window.getChannelData(1)[0]).toBeCloseTo(-0.061035, 4);
    expect(streamer.getResidentOffsetSeconds()).toBe(0.5);
  });

});
