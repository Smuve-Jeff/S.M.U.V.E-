import {
  detectPitch,
  frequencyToMidi,
  transcribeBlobMonophonic,
  transcribeCompressedMonophonic,
  transcribeMonophonic,
  transcribeWavMonophonic,
} from "./audio-to-midi.util";
import { makeWavBlobFromChannels } from "../testing/mocks/wav-fixture";
import { openCompressedAudioSource } from "../services/compressed-audio-source";

jest.mock("../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

function sineBuffer(
  frequency: number,
  seconds: number,
  sampleRate = 48000,
): AudioBuffer {
  const length = Math.round(seconds * sampleRate);
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    data[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.4;
  }
  return {
    numberOfChannels: 1,
    length,
    sampleRate,
    duration: seconds,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

describe("audio-to-midi", () => {
  it("maps concert A to MIDI 69", () => {
    expect(frequencyToMidi(440)).toBe(69);
    expect(frequencyToMidi(220)).toBe(57);
  });

  it("detects a 440 Hz frame and rejects silence", () => {
    const frame = new Float32Array(2048);
    for (let i = 0; i < frame.length; i++) {
      frame[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.4;
    }
    const detected = detectPitch(frame, 48000);
    expect(detected).not.toBeNull();
    expect(frequencyToMidi(detected!)).toBe(69);

    expect(detectPitch(new Float32Array(2048), 48000)).toBeNull();
  });

  it("transcribes a held sine into one note with a real duration", () => {
    const notes = transcribeMonophonic(sineBuffer(440, 0.6));
    expect(notes.length).toBe(1);
    expect(notes[0].midi).toBe(69);
    expect(notes[0].durationSec).toBeGreaterThan(0.4);
    expect(notes[0].startSec).toBeLessThan(0.1);
    expect(notes[0].velocity).toBeGreaterThan(0);
  });

  it("segments two different pitches into two notes", () => {
    const sampleRate = 48000;
    const a = sineBuffer(440, 0.35, sampleRate);
    const b = sineBuffer(523.25, 0.35, sampleRate);
    const aData = a.getChannelData(0);
    const bData = b.getChannelData(0);
    const joined = new Float32Array(aData.length + bData.length);
    joined.set(aData, 0);
    joined.set(bData, aData.length);
    const buffer = {
      numberOfChannels: 1,
      length: joined.length,
      sampleRate,
      duration: joined.length / sampleRate,
      getChannelData: () => joined,
    } as unknown as AudioBuffer;

    const notes = transcribeMonophonic(buffer);
    expect(notes.length).toBe(2);
    expect(notes[0].midi).toBe(69);
    expect(notes[1].midi).toBe(72);
  });

  it("returns no notes for silence", () => {
    const buffer = {
      numberOfChannels: 1,
      length: 48000,
      sampleRate: 48000,
      duration: 1,
      getChannelData: () => new Float32Array(48000),
    } as unknown as AudioBuffer;
    expect(transcribeMonophonic(buffer)).toEqual([]);
  });

  it("transcribes a WAV take across bounded slices without decoding", async () => {
    const sampleRate = 48000;
    const source = sineBuffer(440, 0.6, sampleRate).getChannelData(0);
    const notes = await transcribeWavMonophonic(
      makeWavBlobFromChannels([Array.from(source)], sampleRate),
    );

    expect(notes).not.toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes![0].midi).toBe(69);
    expect(notes![0].durationSec).toBeGreaterThan(0.4);
  });

  it("transcribes only the requested seconds range from a bounded blob", async () => {
    const sampleRate = 48000;
    const first = sineBuffer(440, 0.35, sampleRate).getChannelData(0);
    const second = sineBuffer(523.25, 0.35, sampleRate).getChannelData(0);
    const joined = new Float32Array(first.length + second.length);
    joined.set(first, 0);
    joined.set(second, first.length);
    const wav = makeWavBlobFromChannels([Array.from(joined)], sampleRate);

    const notes = await transcribeBlobMonophonic(
      wav,
      {},
      { startSeconds: 0.35, endSeconds: 0.7 },
    );

    expect(notes).toHaveLength(1);
    expect(notes![0].midi).toBe(72);
  });

  it("returns null for non-WAV data so the caller can decode", async () => {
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
    } as unknown as Blob;

    await expect(transcribeWavMonophonic(blob)).resolves.toBeNull();
  });
});

describe("audio-to-midi bounded compressed reads", () => {
  afterEach(() => openCompressedMock.mockReset());

  function fakeCompressed(
    samples: Float32Array,
    sampleRate: number,
    packetSeconds?: number,
  ) {
    const duration = samples.length / sampleRate;
    const dispose = jest.fn();
    const buffers = jest.fn(async function* (
      startSeconds: number,
      endSeconds: number,
    ) {
      const start = Math.max(0, Math.round(startSeconds * sampleRate));
      const end = Math.min(samples.length, Math.round(endSeconds * sampleRate));
      if (end <= start) return;
      const packetFrames = packetSeconds
        ? Math.max(1, Math.round(packetSeconds * sampleRate))
        : end - start;
      for (let position = start; position < end; position += packetFrames) {
        const partEnd = Math.min(end, position + packetFrames);
        const part = samples.slice(position, partEnd);
        yield {
          timestamp: position / sampleRate,
          duration: part.length / sampleRate,
          buffer: {
            numberOfChannels: 1,
            sampleRate,
            length: part.length,
            duration: part.length / sampleRate,
            getChannelData: () => part,
          } as unknown as AudioBuffer,
        };
      }
    });
    openCompressedMock.mockResolvedValue({
      duration,
      sampleRate,
      channels: 1,
      buffers,
      dispose,
    });
    return { buffers, dispose };
  }

  it("transcribes a compressed sine across packets without full decode", async () => {
    const sampleRate = 48000;
    const frames = Math.round(0.6 * sampleRate);
    const samples = Float32Array.from(
      { length: frames },
      (_, index) =>
        Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.4,
    );
    const { buffers, dispose } = fakeCompressed(samples, sampleRate, 0.13);

    const notes = await transcribeCompressedMonophonic(
      new Blob(["compressed-midi"]),
    );

    expect(notes).not.toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes![0].midi).toBe(69);
    expect(notes![0].durationSec).toBeGreaterThan(0.4);
    expect(buffers).toHaveBeenCalledWith(0, frames / sampleRate);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("reads a long compressed take in bounded 10 second windows", async () => {
    const sampleRate = 48000;
    const samples = new Float32Array(12 * sampleRate);
    const { buffers, dispose } = fakeCompressed(samples, sampleRate);

    const notes = await transcribeCompressedMonophonic(
      new Blob(["compressed-long"]),
    );

    expect(notes).toEqual([]);
    expect(buffers.mock.calls).toEqual([
      [0, 10],
      [10, 12],
    ]);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("transcribes a non-WAV blob through the bounded blob helper", async () => {
    const sampleRate = 48000;
    const frames = Math.round(0.6 * sampleRate);
    const samples = Float32Array.from(
      { length: frames },
      (_, index) =>
        Math.sin((2 * Math.PI * 523.25 * index) / sampleRate) * 0.4,
    );
    const { dispose } = fakeCompressed(samples, sampleRate);

    const notes = await transcribeBlobMonophonic(
      new Blob(["compressed-midi"]),
    );

    expect(notes).toHaveLength(1);
    expect(notes![0].midi).toBe(72);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
