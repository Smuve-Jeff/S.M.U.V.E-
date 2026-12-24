import {
  analyzeAiffTrackFromBlob,
  analyzeCompressedTrackFromBlob,
  analyzeTrackFromBlob,
  analyzeWavTrackFromBlob,
  estimateBpmFromChannel,
} from './track-study.util';
import { makeWavBlobFromChannels } from '../testing/mocks/wav-fixture';
import { makeAiffBlobFromChannels } from '../testing/mocks/aiff-fixture';
import { openCompressedAudioSource } from './compressed-audio-source';

jest.mock('./compressed-audio-source', () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

function clickTrack(sampleRate: number, seconds: number, bpm: number): number[] {
  const length = Math.round(seconds * sampleRate);
  const samples = new Array<number>(length).fill(0);
  const period = Math.max(1, Math.round((60 / bpm) * sampleRate));
  const burst = Math.max(1, Math.round(sampleRate * 0.01));
  for (let start = 0; start < length; start += period) {
    for (let i = 0; i < burst && start + i < length; i++) {
      samples[start + i] = i === 0 ? 0.5 : -0.5;
    }
  }
  return samples;
}

describe('track-study.util', () => {
  it('measures a WAV track from bounded slices', async () => {
    const samples = [0, 0, 0.5, -1, 0.25, 0, 0, 0];
    const analysis = await analyzeWavTrackFromBlob(
      makeWavBlobFromChannels([samples], 8000),
    );

    expect(analysis).not.toBeNull();
    expect(analysis!.durationSeconds).toBeCloseTo(samples.length / 8000, 2);
    expect(analysis!.channels).toBe(1);
    expect(analysis!.sampleRate).toBe(8000);
    expect(analysis!.peak).toBeCloseTo(1, 3);
    expect(analysis!.peakDb).toBe(0);
    expect(analysis!.silenceRatio).toBeCloseTo(5 / 8, 3);
    expect(analysis!.clippedSamples).toBe(1);
  });

  it('reads a BPM estimate matching the decoded channel across chunk boundaries', async () => {
    const sampleRate = 48000;
    const samples = clickTrack(sampleRate, 2, 120);
    const analysis = await analyzeWavTrackFromBlob(
      makeWavBlobFromChannels([samples], sampleRate),
    );

    expect(analysis).not.toBeNull();
    expect(analysis!.durationSeconds).toBeCloseTo(2, 2);
    expect(analysis!.estimatedBpm).toBe(
      estimateBpmFromChannel(Float32Array.from(samples), sampleRate),
    );
    expect(analysis!.estimatedBpm).toBeGreaterThan(0);
  });

  it('measures an AIFF track from bounded slices', async () => {
    const samples = [0, 0, 0.5, -1, 0.25, 0, 0, 0];
    const analysis = await analyzeTrackFromBlob(
      makeAiffBlobFromChannels([samples], 8000),
    );

    expect(analysis).not.toBeNull();
    expect(analysis!.durationSeconds).toBeCloseTo(samples.length / 8000, 2);
    expect(analysis!.channels).toBe(1);
    expect(analysis!.sampleRate).toBe(8000);
    expect(analysis!.peak).toBeCloseTo(1, 3);
    expect(analysis!.clippedSamples).toBe(1);
    await expect(
      analyzeAiffTrackFromBlob(makeWavBlobFromChannels([samples], 8000)),
    ).resolves.toBeNull();
  });

  it('studies a compressed track packet by packet without full PCM', async () => {
    const sampleRate = 48000;
    const samples = clickTrack(sampleRate, 2, 120);
    const total = samples.length;
    const packetFrames = 4096;
    const chunks: Array<{ timestamp: number; buffer: AudioBuffer }> = [];
    for (let start = 0; start < total; start += packetFrames) {
      const part = Float32Array.from(samples.slice(start, start + packetFrames));
      chunks.push({
        timestamp: start / sampleRate,
        buffer: {
          numberOfChannels: 1,
          sampleRate,
          length: part.length,
          duration: part.length / sampleRate,
          getChannelData: () => part,
        } as unknown as AudioBuffer,
      });
    }
    const dispose = jest.fn();
    const buffers = jest.fn(async function* () {
      for (const chunk of chunks) {
        yield {
          timestamp: chunk.timestamp,
          duration: chunk.buffer.duration,
          buffer: chunk.buffer,
        };
      }
    });
    openCompressedMock.mockResolvedValue({
      duration: 2,
      sampleRate,
      channels: 1,
      buffers,
      dispose,
    });

    const analysis = await analyzeCompressedTrackFromBlob(new Blob(['mp3']));

    expect(analysis).not.toBeNull();
    expect(analysis!.durationSeconds).toBeCloseTo(2, 2);
    expect(analysis!.sampleRate).toBe(sampleRate);
    expect(analysis!.peak).toBeCloseTo(0.5, 3);
    expect(analysis!.estimatedBpm).toBe(
      estimateBpmFromChannel(Float32Array.from(samples), sampleRate),
    );
    expect(analysis!.estimatedBpm).toBeGreaterThan(0);
    expect(buffers).toHaveBeenCalledWith(0, 2);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('returns null for non-WAV data so the caller can decode', async () => {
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

    await expect(analyzeWavTrackFromBlob(blob)).resolves.toBeNull();
    await expect(analyzeWavTrackFromBlob(null)).resolves.toBeNull();
  });
});
