import { makeWavBlob } from "../../testing/mocks/wav-fixture";
import {
  albumPlacements,
  albumTotalDuration,
  buildCueSheet,
  clampAlbumGap,
  decodeAlbumFiles,
  formatAlbumDuration,
  formatCueTime,
  renderAlbumBuffer,
  renderAlbumWav,
  type AlbumTrack,
} from "./album-sequencing.util";

function wavFile(name: string, seconds: number, sampleRate = 8000): File {
  const blob = makeWavBlob(seconds, sampleRate, 2) as any;
  return {
    name,
    size: blob.size,
    slice: blob.slice.bind(blob),
    arrayBuffer: blob.arrayBuffer.bind(blob),
  } as unknown as File;
}

function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let i = 0; i < length; i++) {
    text += String.fromCharCode(bytes[offset + i]);
  }
  return text;
}

describe("album sequencing utilities", () => {
  const tracks = [
    { id: "a", title: "Intro", fileName: "01 Intro.wav", durationSec: 180 },
    { id: "b", title: "Single", fileName: "02 Single.wav", durationSec: 240 },
  ];

  it("places tracks in order with the gap and excludes a trailing gap", () => {
    const placements = albumPlacements(tracks, 2);
    expect(placements[0]).toMatchObject({ startSec: 0, endSec: 180 });
    expect(placements[1]).toMatchObject({ startSec: 182, endSec: 422 });
    expect(albumTotalDuration(tracks, 2)).toBe(422);
  });

  it("formats CUE times at 75 frames per second", () => {
    expect(formatCueTime(0)).toBe("00:00:00");
    expect(formatCueTime(182)).toBe("03:02:00");
    expect(formatCueTime(1.5)).toBe("00:01:38");
    expect(formatAlbumDuration(422)).toBe("7:02");
  });

  it("builds a CUE sheet whose index times match the gaps", () => {
    const cue = buildCueSheet("album.wav", tracks, 2.5, "My Album");
    expect(cue).toContain('TITLE "My Album"');
    expect(cue).toContain('FILE "album.wav" WAVE');
    expect(cue).toContain("  TRACK 01 AUDIO");
    expect(cue).toContain('    TITLE "Intro"');
    expect(cue).toContain("    INDEX 01 00:00:00");
    expect(cue).toContain("  TRACK 02 AUDIO");
    expect(cue).toContain("    INDEX 01 03:02:38");
  });

  it("clamps the gap and falls back for bad values", () => {
    expect(clampAlbumGap(-5)).toBe(0);
    expect(clampAlbumGap(99)).toBe(30);
    expect(clampAlbumGap(Number.NaN)).toBe(2);
  });

  it("decodes unsupported picked masters on the caller context and leaves it open", async () => {
    const decodeAudioData = jest.fn().mockResolvedValue({ duration: 3.5 });
    const sharedContext: any = {
      state: "running",
      decodeAudioData,
      close: jest.fn(),
    };
    const file = {
      name: "01 Intro.mp3",
      arrayBuffer: async () => new ArrayBuffer(8),
    } as unknown as File;

    const decoded = await decodeAlbumFiles([file], sharedContext);

    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    expect(decoded).toHaveLength(1);
    expect(decoded[0].title).toBe("01 Intro");
    expect(decoded[0].buffer).toBeDefined();
    expect(decoded[0].source).toBeUndefined();
    expect(sharedContext.close).not.toHaveBeenCalled();
  });

  it("imports readable WAV masters with their source and zero decode calls", async () => {
    const decodeAudioData = jest.fn();
    const sharedContext: any = {
      state: "running",
      decodeAudioData,
      close: jest.fn(),
    };
    const file = wavFile("01 Intro.wav", 0.5, 8000);

    const imported = await decodeAlbumFiles([file], sharedContext);

    expect(decodeAudioData).not.toHaveBeenCalled();
    expect(imported).toHaveLength(1);
    expect(imported[0].title).toBe("01 Intro");
    expect(imported[0].durationSec).toBeCloseTo(0.5, 3);
    expect(imported[0].source).toBe(file);
    expect(imported[0].buffer).toBeUndefined();
    expect(sharedContext.close).not.toHaveBeenCalled();
  });

  it("renders source-backed tracks sequentially as one valid WAV with gaps", async () => {
    const first = await decodeAlbumFiles([wavFile("One.wav", 1, 8000)]);
    const second = await decodeAlbumFiles([wavFile("Two.wav", 0.5, 8000)]);

    const wav = await renderAlbumWav([...first, ...second], 1, 8000);
    const bytes = await readBlobBytes(wav);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    expect(ascii(bytes, 0, 4)).toBe("RIFF");
    expect(ascii(bytes, 8, 4)).toBe("WAVE");
    expect(ascii(bytes, 12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(bytes, 36, 4)).toBe("data");
    // 1 s + 1 s gap + 0.5 s at 8 kHz stereo 16-bit.
    const dataBytes = (8000 + 8000 + 4000) * 4;
    expect(view.getUint32(40, true)).toBe(dataBytes);
    expect(bytes.byteLength).toBe(44 + dataBytes);
    // The gap between tracks is silent.
    const gapStart = 44 + 8000 * 4;
    expect(view.getInt16(gapStart, true)).toBe(0);
    expect(view.getInt16(gapStart + 2, true)).toBe(0);
  });

  it("resamples a source-backed album track in bounded windows", async () => {
    const first = await decodeAlbumFiles([wavFile("One.wav", 1, 8000)]);

    const wav = await renderAlbumWav(first, 0, 16000);
    const bytes = await readBlobBytes(wav);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(40, true)).toBe(16000 * 4);
    expect(bytes.byteLength).toBe(44 + 16000 * 4);
  });

  it("renders legacy buffer tracks into one buffer with the chosen gap", async () => {
    const created: Array<{ buffer: any; connect: jest.Mock; start: jest.Mock }> = [];
    const render = jest.fn(async () => ({ duration: 422 }));
    const offlineCtor = jest.fn().mockImplementation(() => ({
      destination: {},
      createBufferSource: jest.fn(() => {
        const source = { buffer: null, connect: jest.fn(), start: jest.fn() };
        created.push(source);
        return source;
      }),
      startRendering: render,
    }));
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = offlineCtor;
    try {
      const buffers = tracks.map((track, index) => ({
        ...track,
        buffer: { duration: track.durationSec, index } as any,
      })) as AlbumTrack[];
      const result = await renderAlbumBuffer(buffers, 2, 48000);
      expect(offlineCtor).toHaveBeenCalledWith(2, 422 * 48000, 48000);
      expect(created).toHaveLength(2);
      expect(created[0].start).toHaveBeenCalledWith(0);
      expect(created[1].start).toHaveBeenCalledWith(182);
      expect(result).toEqual({ duration: 422 });
    } finally {
      (globalThis as any).OfflineAudioContext = original;
    }
  });
});
