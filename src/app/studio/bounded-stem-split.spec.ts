import { splitBlobToEncodedStems } from "./bounded-stem-split";
import { readWavInfo } from "./stem-cache.wav";
import { separateIntoStems } from "../services/stem-separation.dsp";

const SAMPLE_RATE = 8000;
const FRAMES = 70_000; // crosses two 32,768-frame chunks

const writeAscii = (view: DataView, offset: number, text: string) => {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
};

/** 16-bit mono WAV whose samples are quantized exactly as the reader sees them. */
function makeWav(channels: Float32Array[], sampleRate = SAMPLE_RATE): Blob {
  const frames = channels[0].length;
  const channelCount = channels.length;
  const dataBytes = frames * channelCount * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * 2, true);
  view.setUint16(32, channelCount * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channelCount; channel += 1) {
      const value = channels[channel][frame];
      const sample = Math.max(-1, Math.min(1, value));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([bytes], { type: "audio/wav" });
}

const mixSignal = (frames: number): Float32Array => {
  const data = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    const t = i / SAMPLE_RATE;
    data[i] =
      0.22 * Math.sin(2 * Math.PI * 100 * t) +
      0.28 * Math.sin(2 * Math.PI * 1000 * t) +
      0.18 * Math.sin(2 * Math.PI * 3000 * t);
  }
  return data;
};

function quantizedFloat32(bytes: ArrayBuffer): Float32Array {
  const info = readWavInfo(bytes);
  const view = new DataView(bytes);
  const data = new Float32Array(info.frames);
  for (let i = 0; i < info.frames; i += 1) {
    data[i] =
      view.getInt16(info.dataStart + i * 2, true) / 0x8000;
  }
  return data;
}

describe("splitBlobToEncodedStems", () => {
  it("matches full-buffer separation across chunk boundaries and writes readable WAVs", async () => {
    const source = mixSignal(FRAMES);
    const blob = makeWav([source]);
    const progress: number[] = [];
    const encoded = await splitBlobToEncodedStems(blob, (update) => {
      progress.push(update.progress);
    });

    expect(encoded).not.toBeNull();
    expect(progress.length).toBeGreaterThan(2);
    expect(progress.at(-1)).toBe(100);
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
    }

    // Reader output is the quantized input; use it as the reference mix.
    const quantizedInput = quantizedFloat32(await blob.arrayBuffer());
    const reference = await separateIntoStems([quantizedInput], SAMPLE_RATE);

    for (const key of [
      "vocals",
      "drums",
      "bass",
      "instrumental",
      "other",
    ] as const) {
      const stem = encoded![key];
      expect(stem.wav).toBeInstanceOf(ArrayBuffer);
      expect((stem as any).getChannelData).toBeUndefined();
      expect(stem.duration).toBeCloseTo(FRAMES / SAMPLE_RATE, 6);
      expect(stem.sampleRate).toBe(SAMPLE_RATE);
      expect(stem.channels).toBe(1);
      const info = readWavInfo(stem.wav);
      expect(info.frames).toBe(FRAMES);
      const actual = quantizedFloat32(stem.wav);
      let worst = 0;
      for (let i = 0; i < FRAMES; i += 1) {
        worst = Math.max(worst, Math.abs(actual[i] - reference[key][0][i]));
      }
      expect(worst).toBeLessThanOrEqual(2 / 32768);
    }
  }, 30_000);

  it("keeps stereo channels separate and reports the source format", async () => {
    const frames = 4000;
    const left = mixSignal(frames);
    const right = new Float32Array(frames);
    for (let i = 0; i < frames; i += 1) {
      right[i] = 0.3 * Math.sin((2 * Math.PI * 500 * i) / SAMPLE_RATE);
    }
    const encoded = await splitBlobToEncodedStems(makeWav([left, right]));
    expect(encoded).not.toBeNull();
    expect(encoded!.vocals.channels).toBe(2);
    expect(encoded!.vocals.wav).toBeInstanceOf(ArrayBuffer);
    const info = readWavInfo(encoded!.vocals.wav);
    expect(info.channels).toBe(2);
    expect(info.frames).toBe(frames);
  });

  it("returns null for a blob no bounded reader can open", async () => {
    const encoded = await splitBlobToEncodedStems(
      new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])]),
    );
    expect(encoded).toBeNull();
  });

  it("stops with AbortError when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      splitBlobToEncodedStems(
        makeWav([mixSignal(4000)]),
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
