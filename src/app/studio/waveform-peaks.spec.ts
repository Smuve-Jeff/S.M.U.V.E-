import {
  computeCompressedPeaksFromBlob,
  computeWaveformPeaks,
  computeWavPeaksFromBlob,
  foldChannelsToPeak,
  measureCompressedSignalFromBlob,
  measureWavSignalFromBlob,
  openWavPcmReader,
} from "./waveform-peaks";
import { openCompressedAudioSource } from "../services/compressed-audio-source";

jest.mock("../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

/** Blob stand-in with the slice/arrayBuffer reads the WAV path uses. */
function bytesBlob(bytes: Uint8Array): Blob {
  return {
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
    arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer,
  } as unknown as Blob;
}

/** 16-bit PCM WAV bytes with interleaved channels. */
function wav16(channels: number[][]): Uint8Array {
  const frames = channels[0]?.length ?? 0;
  const channelCount = channels.length;
  const dataBytes = frames * channelCount * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  tag(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 48000 * channelCount * 2, true);
  view.setUint16(32, channelCount * 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channelCount; channel++) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame]));
      const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, value, true);
      offset += 2;
    }
  }
  return bytes;
}

/**
 * The comp view draws one strip per take, so the buckets have to describe the
 * audio: peaks (not averages), folded across channels, and never NaN from an
 * empty decode.
 */
describe("computeWaveformPeaks", () => {
  it("reports the loudest sample in each bucket", () => {
    const samples = Float32Array.from([0, 0.2, -0.9, 0.1, 0.4, -0.3, 0.05, 0]);

    const peaks = computeWaveformPeaks([samples], 4);

    expect(peaks).toHaveLength(4);
    expect(peaks[0]).toBeCloseTo(0.2);
    expect(peaks[1]).toBeCloseTo(0.9);
    expect(peaks[2]).toBeCloseTo(0.4);
    expect(peaks[3]).toBeCloseTo(0.05);
  });

  it("keeps a one-sided take at full height", () => {
    const left = Float32Array.from([0, 0, 0, 0]);
    const right = Float32Array.from([0.5, -0.75, 0.2, 0.1]);

    const peaks = computeWaveformPeaks([left, right], 2);

    expect(peaks[0]).toBeCloseTo(0.75);
    expect(peaks[1]).toBeCloseTo(0.2);
  });

  it("folds a one-sided file into a strip instead of channel zero", () => {
    const left = Float32Array.from([0, 0.2, 0, 0]);
    const right = Float32Array.from([0.6, -0.9, 0, 0.3]);

    const folded = foldChannelsToPeak([left, right]);

    // Loudest absolute sample wins per frame and keeps its sign.
    [0.6, -0.9, 0, 0.3].forEach((sample, index) => {
      expect(folded[index]).toBeCloseTo(sample);
    });
  });

  it("never truncates the longer channel while folding", () => {
    const short = Float32Array.from([0.1, -0.2]);
    const long = Float32Array.from([0, 0, 0.8, -0.4]);

    const folded = foldChannelsToPeak([short, long]);

    expect(folded).toHaveLength(4);
    // Float32Array storage rounds the values, so compare per frame.
    [0.1, -0.2, 0.8, -0.4].forEach((sample, index) => {
      expect(folded[index]).toBeCloseTo(sample);
    });
  });

  it("clamps overshoot and ignores non-finite samples", () => {
    const samples = Float32Array.from([2, Number.NaN, -1]);

    const peaks = computeWaveformPeaks([samples], 1);

    expect(peaks).toEqual([1]);
  });

  it("gives buckets to very short takes", () => {
    const peaks = computeWaveformPeaks([Float32Array.from([0.4])], 3);

    expect(peaks).toHaveLength(3);
    for (const peak of peaks) expect(peak).toBeCloseTo(0.4);
  });

  it("returns nothing for empty input or no bars", () => {
    expect(computeWaveformPeaks([], 48)).toEqual([]);
    expect(computeWaveformPeaks([new Float32Array(0)], 48)).toEqual([]);
    expect(computeWaveformPeaks([Float32Array.from([0.5])], 0)).toEqual([]);
  });
});

describe("computeWavPeaksFromBlob", () => {
  const left = [0, 0.2, -0.9, 0.1, 0.4, -0.3, 0.05, 0, 0.6, -0.1, 0.0, 0.25];
  const right = [0.1, -0.75, 0, 0.2, 0, 0, 0, 0.5, 0, 0, 0.3, 0];
  const stereo = [left, right];

  it("matches the full-buffer peaks for a stereo WAV take", async () => {
    const expected = computeWaveformPeaks(
      [Float32Array.from(left), Float32Array.from(right)],
      4,
    );

    const peaks = await computeWavPeaksFromBlob(
      bytesBlob(wav16(stereo)),
      4,
    );

    expect(peaks).toHaveLength(4);
    peaks!.forEach((peak, index) => {
      expect(peak).toBeCloseTo(expected[index], 3);
    });
    expect(Math.max(...peaks!)).toBeCloseTo(0.9, 3);
  });

  it("reads long takes in bounded chunks across frame boundaries", async () => {
    const expected = computeWaveformPeaks(
      [Float32Array.from(left), Float32Array.from(right)],
      3,
    );

    // 8 bytes = two stereo 16-bit frames per slice, so every slice boundary
    // lands on a frame and the bucket roll happens mid-take.
    const peaks = await computeWavPeaksFromBlob(
      bytesBlob(wav16(stereo)),
      3,
      { chunkBytes: 8 },
    );

    expect(peaks).toHaveLength(3);
    peaks!.forEach((peak, index) => {
      expect(peak).toBeCloseTo(expected[index], 3);
    });
  });

  it("gives every bar the take's peak when frames are fewer than bars", async () => {
    const peaks = await computeWavPeaksFromBlob(
      bytesBlob(wav16([[0.4]])),
      4,
    );

    expect(peaks).toEqual([
      expect.closeTo(0.4, 3),
      expect.closeTo(0.4, 3),
      expect.closeTo(0.4, 3),
      expect.closeTo(0.4, 3),
    ]);
  });

  it("returns null for non-WAV data so the caller can full-decode it", async () => {
    const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0]);
    await expect(computeWavPeaksFromBlob(bytesBlob(mp3), 48)).resolves.toBeNull();
    expect(await computeWavPeaksFromBlob(null, 48)).toBeNull();
  });

  it("returns null for malformed WAV headers instead of throwing", async () => {
    const broken = wav16([[0.5]]);
    broken[22] = 0;
    broken[23] = 0;
    await expect(
      computeWavPeaksFromBlob(bytesBlob(broken), 48),
    ).resolves.toBeNull();
  });

  it("returns an empty strip for a valid header with no samples", async () => {
    await expect(
      computeWavPeaksFromBlob(bytesBlob(wav16([[0]]).slice(0, 44)), 48),
    ).resolves.toEqual([]);
  });
});

describe("measureWavSignalFromBlob", () => {
  const left = [0, 0.5, -1, 0.1, -0.25, 0.75];
  const right = [0.25, 0, -0.5, 0.2, -0.1, 0.3];

  it("reads duration, channel peaks and RMS across bounded slices", async () => {
    const samples = [...left, ...right];
    const expectedRms = Math.sqrt(
      samples.reduce((sum, value) => sum + value * value, 0) / samples.length,
    );

    const summary = await measureWavSignalFromBlob(
      bytesBlob(wav16([left, right])),
      { chunkBytes: 8 },
    );

    expect(summary).toBeTruthy();
    expect(summary!.durationSeconds).toBeCloseTo(left.length / 48000, 6);
    expect(summary!.sampleRate).toBe(48000);
    expect(summary!.channels).toBe(2);
    expect(summary!.peak).toBeCloseTo(1, 3);
    expect(summary!.peakLeft).toBeCloseTo(1, 3);
    expect(summary!.peakRight).toBeCloseTo(0.5, 3);
    expect(summary!.rms).toBeCloseTo(expectedRms, 3);
  });

  it("mirrors a mono peak to both channels and rejects non-WAV data", async () => {
    const mono = await measureWavSignalFromBlob(
      bytesBlob(wav16([[0.25, -0.5, 0.1]])),
    );

    expect(mono).toBeTruthy();
    expect(mono!.channels).toBe(1);
    expect(mono!.peakLeft).toBeCloseTo(0.5, 3);
    expect(mono!.peakRight).toBeCloseTo(0.5, 3);

    const mp3 = new Uint8Array(64).fill(0x44);
    await expect(measureWavSignalFromBlob(bytesBlob(mp3))).resolves.toBeNull();
    expect(await measureWavSignalFromBlob(null)).toBeNull();
  });
});

describe("openWavPcmReader", () => {
  const left = [0.25, -0.5, 0.75, 0.1, 0.2];
  const right = [-0.25, 0.5, 0, 0.4, -0.2];

  it("reads a requested frame range across bounded slices", async () => {
    const reader = await openWavPcmReader(
      bytesBlob(wav16([left, right])),
      { chunkBytes: 4 },
    );

    expect(reader).toBeTruthy();
    expect(reader!.sampleRate).toBe(48000);
    expect(reader!.channels).toBe(2);
    expect(reader!.totalFrames).toBe(left.length);

    const range = await reader!.readFrames(1, 3);
    expect(range).toBeTruthy();
    left.slice(1, 4).forEach((sample, index) => {
      expect(range!.left[index]).toBeCloseTo(sample, 3);
    });
    right.slice(1, 4).forEach((sample, index) => {
      expect(range!.right[index]).toBeCloseTo(sample, 3);
    });
  });

  it("mirrors mono frames and clamps reads to the file bounds", async () => {
    const reader = await openWavPcmReader(bytesBlob(wav16([left])));

    const start = await reader!.readFrames(0, 2);
    expect(start!.left[0]).toBeCloseTo(left[0], 3);
    expect(start!.right[0]).toBeCloseTo(left[0], 3);
    expect(start!.right[1]).toBeCloseTo(left[1], 3);

    const tail = await reader!.readFrames(3, 10);
    expect(tail!.left).toHaveLength(2);
    expect(tail!.right).toHaveLength(2);

    const pastEnd = await reader!.readFrames(99, 5);
    expect(pastEnd!.left).toHaveLength(0);

    const mp3 = new Uint8Array(64).fill(0x44);
    await expect(openWavPcmReader(bytesBlob(mp3))).resolves.toBeNull();
    expect(await openWavPcmReader(null)).toBeNull();
  });
});

describe("computeCompressedPeaksFromBlob", () => {
  afterEach(() => openCompressedMock.mockReset());

  it("folds compressed packets into the same buckets as decoded channels", async () => {
    const sampleRate = 8;
    const frames = 96;
    const left = Float32Array.from({ length: frames }, (_, index) =>
      index % 13 === 0 ? 0.4 : 0,
    );
    const right = Float32Array.from({ length: frames }, (_, index) =>
      index === 50 ? -0.9 : index % 17 === 0 ? 0.7 : 0,
    );
    const expected = computeWaveformPeaks([left, right], 48);
    const ranges: Array<[number, number]> = [
      [0, 37],
      [37, 96],
    ];
    const dispose = jest.fn();
    const buffers = jest.fn(async function* () {
      for (const [start, end] of ranges) {
        const partL = left.slice(start, end);
        const partR = right.slice(start, end);
        yield {
          timestamp: start / sampleRate,
          duration: (end - start) / sampleRate,
          buffer: {
            numberOfChannels: 2,
            sampleRate,
            length: end - start,
            duration: (end - start) / sampleRate,
            getChannelData: (channel: number) =>
              channel === 0 ? partL : partR,
          } as unknown as AudioBuffer,
        };
      }
    });
    openCompressedMock.mockResolvedValue({
      duration: frames / sampleRate,
      sampleRate,
      channels: 2,
      buffers,
      dispose,
    });

    const peaks = await computeCompressedPeaksFromBlob(new Blob(["mp3"]), 48);

    expect(peaks).toEqual(expected);
    expect(buffers).toHaveBeenCalledWith(0, frames / sampleRate);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("maps a short compressed take to every bar", async () => {
    const sampleRate = 4;
    const samples = Float32Array.from([0.2, -0.8, 0.1, 0.5]);
    const expected = computeWaveformPeaks([samples], 8);
    const dispose = jest.fn();
    openCompressedMock.mockResolvedValue({
      duration: samples.length / sampleRate,
      sampleRate,
      channels: 1,
      buffers: async function* () {
        yield {
          timestamp: 0,
          duration: samples.length / sampleRate,
          buffer: {
            numberOfChannels: 1,
            sampleRate,
            length: samples.length,
            duration: samples.length / sampleRate,
            getChannelData: () => samples,
          } as unknown as AudioBuffer,
        };
      },
      dispose,
    });

    const peaks = await computeCompressedPeaksFromBlob(new Blob(["mp3"]), 8);

    expect(peaks).toEqual(expected);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("returns null when the compressed source cannot open", async () => {
    openCompressedMock.mockRejectedValue(new Error("unsupported"));

    await expect(
      computeCompressedPeaksFromBlob(new Blob(["bad"]), 48),
    ).resolves.toBeNull();
  });
});

describe("measureCompressedSignalFromBlob", () => {
  afterEach(() => openCompressedMock.mockReset());

  it("measures duration, L/R peaks and RMS packet by packet", async () => {
    const sampleRate = 8;
    const left = Float32Array.from([0.5, -0.5, 0.5, -0.5, 0.5, 0, 0, 0, 0, 0]);
    const right = Float32Array.from([-0.25, 0.25, 0, 0, 0.25, -0.25, 0, 0, 0, 0]);
    const ranges: Array<[number, number]> = [
      [0, 4],
      [4, 10],
    ];
    const dispose = jest.fn();
    const buffers = jest.fn(async function* () {
      for (const [start, end] of ranges) {
        const partL = left.slice(start, end);
        const partR = right.slice(start, end);
        yield {
          timestamp: start / sampleRate,
          duration: (end - start) / sampleRate,
          buffer: {
            numberOfChannels: 2,
            sampleRate,
            length: end - start,
            duration: (end - start) / sampleRate,
            getChannelData: (channel: number) =>
              channel === 0 ? partL : partR,
          } as unknown as AudioBuffer,
        };
      }
    });
    openCompressedMock.mockResolvedValue({
      duration: left.length / sampleRate,
      sampleRate,
      channels: 2,
      buffers,
      dispose,
    });

    const summary = await measureCompressedSignalFromBlob(new Blob(["mp3"]));

    expect(summary).toBeTruthy();
    expect(summary!.durationSeconds).toBeCloseTo(1.25, 5);
    expect(summary!.sampleRate).toBe(sampleRate);
    expect(summary!.channels).toBe(2);
    expect(summary!.peak).toBeCloseTo(0.5, 5);
    expect(summary!.peakLeft).toBeCloseTo(0.5, 5);
    expect(summary!.peakRight).toBeCloseTo(0.25, 5);
    const squares = [...left, ...right].reduce((sum, value) => sum + value * value, 0);
    expect(summary!.rms).toBeCloseTo(Math.sqrt(squares / 20), 5);
    expect(buffers).toHaveBeenCalledWith(0, left.length / sampleRate);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("returns null and disposes when the compressed source cannot open", async () => {
    openCompressedMock.mockRejectedValue(new Error("unsupported"));

    await expect(
      measureCompressedSignalFromBlob(new Blob(["bad"])),
    ).resolves.toBeNull();
  });

  it("returns null for an empty blob without opening a source", async () => {
    await expect(measureCompressedSignalFromBlob(new Blob([]))).resolves.toBeNull();
    expect(openCompressedMock).not.toHaveBeenCalled();
  });
});
