import { AudioStretchService } from "./audio-stretch.service";
import {
  computeBoundedTakeEnvelope,
  openBoundedTakeSource,
  readTakeRegionBuffer,
  renderNormalizedTake,
  renderPitchShiftedTake,
  renderTakeRegion,
  renderTrimmedTake,
} from "./bounded-take-edit";
import { openWavPcmReader } from "./waveform-peaks";
import { openAiffPcmReader } from "../services/aiff-format.util";
import { makeWavBlobFromChannels } from "../testing/mocks/wav-fixture";
import { makeAiffBlobFromChannels } from "../testing/mocks/aiff-fixture";
import { openCompressedAudioSource } from "../services/compressed-audio-source";

jest.mock("../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

/** In-memory AudioBuffer stand-in for the analysis context. */
function makeContext(): Pick<BaseAudioContext, "createBuffer"> {
  return {
    createBuffer: (channels: number, length: number, sampleRate: number) =>
      new (globalThis as any).AudioBuffer({
        length,
        sampleRate,
        numberOfChannels: channels,
      }),
  };
}

async function readWavChannels(blob: Blob): Promise<Float32Array[]> {
  const reader = await openWavPcmReader(blob);
  expect(reader).not.toBeNull();
  const frames = await reader!.readFrames(0, reader!.totalFrames);
  expect(frames).not.toBeNull();
  return reader!.channels > 1 ? [frames!.left, frames!.right] : [frames!.left];
}

describe("bounded take editing", () => {
  afterEach(() => openCompressedMock.mockReset());

  it("normalizes a WAV take in bounded slices and writes a gained WAV", async () => {
    const frames = 20000;
    const samples = Array.from(
      { length: frames },
      (_, i) => Math.sin((i / 8000) * Math.PI * 2 * 220) * 0.2,
    );
    const blob = makeWavBlobFromChannels([samples], 8000);

    const result = await renderNormalizedTake(blob, -1);

    expect(result).not.toBeNull();
    expect(result!.changed).toBe(true);
    expect(result!.frames).toBe(frames);
    expect(result!.sampleRate).toBe(8000);
    expect(result!.durationSeconds).toBeCloseTo(frames / 8000, 5);
    // The WAV input quantised the 0.2 peak to 16 bits.
    const sourcePeak = 0.2;
    expect(result!.gain).toBeCloseTo(Math.pow(10, -1 / 20) / sourcePeak, 2);
    const output = await readWavChannels(result!.blob);
    let peak = 0;
    for (const value of output[0]) peak = Math.max(peak, Math.abs(value));
    expect(peak).toBeCloseTo(Math.pow(10, -1 / 20), 3);
    expect(output[0]).toHaveLength(frames);
  });

  it("leaves a silent WAV take unchanged and reports gain 1", async () => {
    const blob = makeWavBlobFromChannels(
      [new Array(400).fill(0)],
      8000,
    );

    const result = await renderNormalizedTake(blob, -1);

    expect(result).not.toBeNull();
    expect(result!.changed).toBe(false);
    expect(result!.gain).toBe(1);
    expect(result!.blob).toBe(blob);
  });

  it("trims silent WAV edges with 20 ms padding and reports the removed time", async () => {
    const frames = 8000;
    const sampleRate = 8000;
    const data = new Array(frames).fill(0);
    // A flat tone keeps every frame from 2400 to 5600 above the -50 dB gate
    // (a sine crosses zero and moves the exact first audible frame).
    for (let i = 2400; i <= 5600; i++) data[i] = 0.4;
    const blob = makeWavBlobFromChannels([data], sampleRate);

    const result = await renderTrimmedTake(blob, -50, 20);

    expect(result).not.toBeNull();
    expect(result!.trimmed).toBe(true);
    // 20 ms of room tone at 8 kHz is 160 frames.
    expect(result!.headTrimSeconds).toBeCloseTo((2400 - 160) / sampleRate, 5);
    const end = Math.min(frames, 5600 + 160 + 1);
    expect(result!.tailTrimSeconds).toBeCloseTo((frames - end) / sampleRate, 5);
    expect(result!.frames).toBe(end - (2400 - 160));
    expect(result!.sourceDurationSeconds).toBeCloseTo(frames / sampleRate, 5);

    const output = await readWavChannels(result!.blob);
    expect(output[0]).toHaveLength(end - (2400 - 160));
    // The kept head is the padded first audible sample.
    expect(Math.abs(output[0][0])).toBeLessThan(1e-4);
    expect(output[0][160]).toBeCloseTo(0.4, 2);
  });

  it("leaves a take with no silent edges untouched", async () => {
    const data = Array.from(
      { length: 1000 },
      (_, i) => Math.sin((i / 8000) * Math.PI * 2 * 220) * 0.3,
    );
    const blob = makeWavBlobFromChannels([data], 8000);

    const result = await renderTrimmedTake(blob, -50, 20);

    expect(result).not.toBeNull();
    expect(result!.trimmed).toBe(false);
    expect(result!.blob).toBe(blob);
    expect(result!.headTrimSeconds).toBe(0);
    expect(result!.tailTrimSeconds).toBe(0);
  });

  it("returns null for a blob no bounded reader can open", async () => {
    const blob = new Blob([new Uint8Array(16)]);
    await expect(openBoundedTakeSource(blob)).resolves.toBeNull();
    await expect(renderNormalizedTake(blob, -1)).resolves.toBeNull();
    await expect(renderTrimmedTake(blob, -50, 20)).resolves.toBeNull();
    await expect(renderPitchShiftedTake(blob, 7)).resolves.toBeNull();
    await expect(computeBoundedTakeEnvelope(blob)).resolves.toBeNull();
    await expect(renderTakeRegion(blob, 0, 1)).resolves.toBeNull();
    await expect(
      readTakeRegionBuffer(blob, makeContext(), 0, 1),
    ).resolves.toBeNull();
  });

  it("voice-shifts stereo WAV channels like the buffer stretcher, keeping the length", async () => {
    const frames = 8000;
    const sampleRate = 8000;
    const left = Array.from(
      { length: frames },
      (_, i) => Math.sin((i / sampleRate) * Math.PI * 2 * 220) * 0.3,
    );
    const right = Array.from(
      { length: frames },
      (_, i) => Math.sin((i / sampleRate) * Math.PI * 2 * 330) * 0.15,
    );
    const blob = makeWavBlobFromChannels([left, right], sampleRate);
    const input = await readWavChannels(blob);

    const stretch = new AudioStretchService();
    const expectedLeft = stretch
      .pitchShift(input[0], 7)
      .subarray(0, frames);
    const expectedRight = stretch
      .pitchShift(input[1], 7)
      .subarray(0, frames);

    const result = await renderPitchShiftedTake(blob, 7);

    expect(result).not.toBeNull();
    expect(result!.frames).toBe(frames);
    expect(result!.channels).toBe(2);
    expect(result!.sampleRate).toBe(sampleRate);
    expect(result!.durationSeconds).toBeCloseTo(frames / sampleRate, 5);

    const output = await readWavChannels(result!.blob);
    expect(output).toHaveLength(2);
    let maxDiffLeft = 0;
    let maxDiffRight = 0;
    let rmsLeft = 0;
    for (let i = 0; i < frames; i++) {
      maxDiffLeft = Math.max(maxDiffLeft, Math.abs(output[0][i] - expectedLeft[i]));
      maxDiffRight = Math.max(
        maxDiffRight,
        Math.abs(output[1][i] - expectedRight[i]),
      );
      rmsLeft += output[0][i] * output[0][i];
    }
    expect(maxDiffLeft).toBeLessThan(1e-3);
    expect(maxDiffRight).toBeLessThan(1e-3);
    expect(Math.sqrt(rmsLeft / frames)).toBeGreaterThan(0.05);
  });

  it("computes the waveform envelope in bounded slices", async () => {
    const frames = 400;
    const data = new Array(frames).fill(0);
    for (let i = 0; i < frames; i++) {
      const bucket = Math.floor((i * 4) / frames);
      data[i] = [0.5, 0.1, 0.25, 0.05][bucket];
    }
    const blob = makeWavBlobFromChannels([data], 8000);

    const envelope = await computeBoundedTakeEnvelope(blob, 4);

    expect(envelope).not.toBeNull();
    expect(envelope).toHaveLength(4);
    expect(envelope![0]).toBeCloseTo(0.5, 3);
    expect(envelope![1]).toBeCloseTo(0.1, 3);
    expect(envelope![2]).toBeCloseTo(0.25, 3);
    expect(envelope![3]).toBeCloseTo(0.05, 3);
  });

  it("renders the kept percentage region and builds it as a playback buffer", async () => {
    const frames = 800;
    const sampleRate = 8000;
    const left = Array.from({ length: frames }, (_, i) => (i < 800 ? 0.4 : 0));
    const right = Array.from({ length: frames }, (_, i) => (i < 800 ? -0.2 : 0));
    const blob = makeWavBlobFromChannels([left, right], sampleRate);

    const rendered = await renderTakeRegion(blob, 0.25, 0.75);

    expect(rendered).not.toBeNull();
    expect(rendered!.frames).toBe(400);
    expect(rendered!.durationSeconds).toBeCloseTo(400 / sampleRate, 5);
    const renderedChannels = await readWavChannels(rendered!.blob);
    expect(renderedChannels[0]).toHaveLength(400);
    expect(renderedChannels[1][0]).toBeCloseTo(-0.2, 2);

    const built = await readTakeRegionBuffer(blob, makeContext(), 0.25, 0.75);

    expect(built).not.toBeNull();
    expect(built!.startSeconds).toBeCloseTo(200 / sampleRate, 5);
    expect(built!.durationSeconds).toBeCloseTo(400 / sampleRate, 5);
    expect(built!.buffer.length).toBe(400);
    expect(built!.buffer.numberOfChannels).toBe(2);
    expect(built!.buffer.getChannelData(0)[10]).toBeCloseTo(0.4, 2);
    expect(built!.buffer.getChannelData(1)[10]).toBeCloseTo(-0.2, 2);
  });

  it("edits AIFF takes through the AIFF bounded reader", async () => {
    const frames = 1200;
    const data = Array.from(
      { length: frames },
      (_, i) => Math.sin((i / 8000) * Math.PI * 2 * 220) * 0.25,
    );
    const blob = makeAiffBlobFromChannels([data], 8000);

    const result = await renderNormalizedTake(blob, -1);

    expect(result).not.toBeNull();
    expect(result!.changed).toBe(true);
    expect(result!.frames).toBe(frames);
    const reader = await openAiffPcmReader(result!.blob);
    // The render is a WAV; the AIFF reader must reject it.
    expect(reader).toBeNull();
    const output = await readWavChannels(result!.blob);
    let peak = 0;
    for (const value of output[0]) peak = Math.max(peak, Math.abs(value));
    expect(peak).toBeCloseTo(Math.pow(10, -1 / 20), 3);
  });

  it("reads compressed takes in bounded windows and disposes the source", async () => {
    const sampleRate = 8;
    const frames = 96;
    const left = Float32Array.from(
      { length: frames },
      (_, i) => Math.sin((i / sampleRate) * Math.PI * 2 * 1) * 0.2,
    );
    const right = Float32Array.from(
      { length: frames },
      (_, i) => Math.sin((i / sampleRate) * Math.PI * 2 * 1) * 0.1,
    );
    const ranges: Array<[number, number]> = [
      [0, 40],
      [40, 96],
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
    const blob = new Blob([new Uint8Array(128)]);

    const result = await renderNormalizedTake(blob, -1);

    expect(result).not.toBeNull();
    expect(result!.changed).toBe(true);
    expect(result!.frames).toBe(frames);
    expect(result!.channels).toBe(2);
    expect(result!.sampleRate).toBe(sampleRate);
    expect(dispose).toHaveBeenCalledTimes(1);
    const output = await readWavChannels(result!.blob);
    let peak = 0;
    for (const value of output[0]) peak = Math.max(peak, Math.abs(value));
    expect(peak).toBeCloseTo(Math.pow(10, -1 / 20), 2);
  });
});
