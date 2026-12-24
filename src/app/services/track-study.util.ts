import { openWavPcmReader } from '../studio/waveform-peaks';
import { openAiffPcmReader } from './aiff-format.util';
import { openCompressedAudioSource } from './compressed-audio-source';

export interface TrackStudyAnalysis {
  durationSeconds: number;
  channels: number;
  sampleRate: number;
  peak: number;
  peakDb: number;
  rmsDb: number;
  silenceRatio: number;
  estimatedBpm: number;
  clippedSamples: number;
}

const TRACK_STUDY_HOP = 1024;

/** Tempo estimate from an onset energy envelope, scored over 60-180 BPM. */
export function estimateBpmFromEnergy(
  energy: Float32Array,
  sampleRate: number,
  hop = TRACK_STUDY_HOP,
): number {
  const frames = energy.length;
  if (frames < 8) return 0;
  const onset = new Float32Array(frames);
  for (let f = 1; f < frames; f++) {
    onset[f] = Math.max(0, energy[f] - energy[f - 1]);
  }
  const framesPerSecond = sampleRate / hop;
  let bestBpm = 0;
  let bestScore = 0;
  for (let bpm = 60; bpm <= 180; bpm += 1) {
    const lag = Math.round((60 / bpm) * framesPerSecond);
    if (lag < 1 || lag >= frames) continue;
    let score = 0;
    for (let f = lag; f < frames; f++) score += onset[f] * onset[f - lag];
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }
  return bestBpm;
}

/** Tempo estimate from a decoded channel, bounded to the first 60 seconds. */
export function estimateBpmFromChannel(
  channel: Float32Array,
  sampleRate: number,
): number {
  const hop = TRACK_STUDY_HOP;
  const maxSamples = Math.min(channel.length, sampleRate * 60);
  const frames = Math.floor(maxSamples / hop);
  if (frames < 8) return 0;
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const start = f * hop;
    for (let i = start; i < start + hop; i++) sum += channel[i] * channel[i];
    energy[f] = Math.sqrt(sum / hop);
  }
  return estimateBpmFromEnergy(energy, sampleRate, hop);
}

export function formatTrackStudyAnalysis(input: {
  durationSeconds: number;
  channels: number;
  sampleRate: number;
  peak: number;
  rms: number;
  silenceRatio: number;
  clippedSamples: number;
  estimatedBpm: number;
}): TrackStudyAnalysis {
  return {
    durationSeconds: Number((input.durationSeconds || 0).toFixed(2)),
    channels: input.channels,
    sampleRate: input.sampleRate,
    peak: Number(input.peak.toFixed(4)),
    peakDb: Number((20 * Math.log10(Math.max(input.peak, 1e-6))).toFixed(2)),
    rmsDb: Number((20 * Math.log10(Math.max(input.rms, 1e-6))).toFixed(2)),
    silenceRatio: Number(input.silenceRatio.toFixed(4)),
    estimatedBpm: input.estimatedBpm,
    clippedSamples: input.clippedSamples,
  };
}

interface PcmFrameReader {
  sampleRate: number;
  channels: number;
  totalFrames: number;
  readFrames(
    startFrame: number,
    frameCount: number,
  ): Promise<{ left: Float32Array; right: Float32Array } | null>;
}

/**
 * Fold channel-0 samples into peak, RMS, silence, clipping and a first-60s
 * onset envelope. Chunk boundaries do not break energy frames because the
 * accumulator carries its hop sum between pushes.
 */
function createTrackStudyAccumulator(sampleRate: number) {
  const hop = TRACK_STUDY_HOP;
  const maxBpmFrames = Math.floor((sampleRate * 60) / hop);
  const bpmSampleLimit = maxBpmFrames * hop;
  const energy = new Float32Array(maxBpmFrames);
  let framesRead = 0;
  let peak = 0;
  let sumSquares = 0;
  let silent = 0;
  let clipped = 0;
  let energyFrame = 0;
  let energySum = 0;
  let energyCount = 0;

  return {
    push(samples: Float32Array): void {
      for (let i = 0; i < samples.length; i++) {
        const sample = samples[i];
        const magnitude = Math.abs(sample);
        if (magnitude > peak) peak = magnitude;
        sumSquares += sample * sample;
        if (magnitude < 1e-4) silent += 1;
        if (magnitude >= 0.999) clipped += 1;
        if (framesRead < bpmSampleLimit) {
          energySum += sample * sample;
          energyCount += 1;
          if (energyCount === hop) {
            energy[energyFrame++] = Math.sqrt(energySum / hop);
            energySum = 0;
            energyCount = 0;
          }
        }
        framesRead += 1;
      }
    },
    finish(
      durationSeconds: number,
      channels: number,
    ): TrackStudyAnalysis | null {
      if (!(framesRead > 0)) return null;
      return formatTrackStudyAnalysis({
        durationSeconds,
        channels,
        sampleRate,
        peak,
        rms: Math.sqrt(sumSquares / framesRead),
        silenceRatio: silent / framesRead,
        clippedSamples: clipped,
        estimatedBpm: estimateBpmFromEnergy(
          energy.subarray(0, energyFrame),
          sampleRate,
          hop,
        ),
      });
    },
  };
}

async function analyzePcmReaderTrack(
  reader: PcmFrameReader,
): Promise<TrackStudyAnalysis | null> {
  if (!(reader.totalFrames > 0)) return null;
  const hop = TRACK_STUDY_HOP;
  const chunkFrames = Math.max(hop, Math.floor(65536 / hop) * hop);
  const accumulator = createTrackStudyAccumulator(reader.sampleRate);
  let framesRead = 0;
  while (framesRead < reader.totalFrames) {
    const count = Math.min(chunkFrames, reader.totalFrames - framesRead);
    const pcm = await reader.readFrames(framesRead, count);
    if (!pcm || pcm.left.length <= 0) return null;
    accumulator.push(pcm.left);
    framesRead += pcm.left.length;
  }
  return accumulator.finish(
    reader.totalFrames / reader.sampleRate,
    reader.channels,
  );
}

/**
 * Analyse a PCM/IEEE-float WAV track through bounded Blob slices. Channel 0
 * drives peak, RMS, silence, clipping and tempo, matching the decoded-buffer
 * study path. Returns null for non-WAV or unreadable data so the caller keeps
 * its decode fallback.
 */
export async function analyzeWavTrackFromBlob(
  blob: Blob | null | undefined,
): Promise<TrackStudyAnalysis | null> {
  const reader = await openWavPcmReader(blob);
  if (!reader) return null;
  return analyzePcmReaderTrack(reader);
}

/**
 * Analyse an uncompressed AIFF/AIFF-C track through bounded Blob slices.
 * Returns null for compressed codecs, non-AIFF data or read failures.
 */
export async function analyzeAiffTrackFromBlob(
  blob: Blob | null | undefined,
): Promise<TrackStudyAnalysis | null> {
  const reader = await openAiffPcmReader(blob);
  if (!reader) return null;
  return analyzePcmReaderTrack(reader);
}

/**
 * Analyse a compressed container (MP3/Ogg/FLAC/M4A) by reading decoded
 * packets one at a time from MediaBunny. Only the statistics counters and the
 * first-60s energy envelope stay in memory; the full PCM is never allocated.
 */
export async function analyzeCompressedTrackFromBlob(
  blob: Blob | null | undefined,
): Promise<TrackStudyAnalysis | null> {
  if (!blob) return null;
  let source: Awaited<ReturnType<typeof openCompressedAudioSource>>;
  try {
    source = await openCompressedAudioSource(blob);
  } catch {
    return null;
  }
  try {
    const accumulator = createTrackStudyAccumulator(source.sampleRate);
    let receivedFrames = 0;
    for await (const item of source.buffers(0, source.duration)) {
      const buffer = item.buffer;
      if (!buffer || buffer.numberOfChannels <= 0) continue;
      const channel = buffer.getChannelData(0);
      if (!channel || channel.length <= 0) continue;
      accumulator.push(channel);
      receivedFrames += channel.length;
    }
    if (!receivedFrames) return null;
    return accumulator.finish(source.duration, source.channels);
  } catch {
    return null;
  } finally {
    source.dispose();
  }
}

/**
 * Study any track Blob that has a bounded reader: WAV, AIFF/AIFF-C and
 * compressed containers. Returns null for unsupported or malformed data so
 * the caller can keep its full-decode fallback.
 */
export async function analyzeTrackFromBlob(
  blob: Blob | null | undefined,
): Promise<TrackStudyAnalysis | null> {
  if (!blob) return null;
  const wav = await analyzeWavTrackFromBlob(blob);
  if (wav) return wav;
  const aiff = await analyzeAiffTrackFromBlob(blob);
  if (aiff) return aiff;
  return analyzeCompressedTrackFromBlob(blob);
}
