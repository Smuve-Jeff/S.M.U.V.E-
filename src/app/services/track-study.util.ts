import { openWavPcmReader } from '../studio/waveform-peaks';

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
  const hop = TRACK_STUDY_HOP;
  const maxBpmSamples = Math.min(reader.totalFrames, reader.sampleRate * 60);
  const bpmFrames = Math.floor(maxBpmSamples / hop);
  const bpmSampleLimit = bpmFrames * hop;
  const energy = new Float32Array(bpmFrames);
  const chunkFrames = Math.max(hop, Math.floor(65536 / hop) * hop);
  let framesRead = 0;
  let peak = 0;
  let sumSquares = 0;
  let silent = 0;
  let clipped = 0;
  let energyFrame = 0;
  let energySum = 0;
  let energyCount = 0;

  while (framesRead < reader.totalFrames) {
    const count = Math.min(chunkFrames, reader.totalFrames - framesRead);
    const pcm = await reader.readFrames(framesRead, count);
    if (!pcm || pcm.left.length <= 0) return null;
    const framesHere = pcm.left.length;
    for (let i = 0; i < framesHere; i++) {
      const sample = pcm.left[i];
      const magnitude = Math.abs(sample);
      if (magnitude > peak) peak = magnitude;
      sumSquares += sample * sample;
      if (magnitude < 1e-4) silent += 1;
      if (magnitude >= 0.999) clipped += 1;
      if (framesRead + i < bpmSampleLimit) {
        energySum += sample * sample;
        energyCount += 1;
        if (energyCount === hop) {
          energy[energyFrame++] = Math.sqrt(energySum / hop);
          energySum = 0;
          energyCount = 0;
        }
      }
    }
    framesRead += framesHere;
  }

  if (!(reader.totalFrames > 0)) return null;
  return formatTrackStudyAnalysis({
    durationSeconds: reader.totalFrames / reader.sampleRate,
    channels: reader.channels,
    sampleRate: reader.sampleRate,
    peak,
    rms: Math.sqrt(sumSquares / reader.totalFrames),
    silenceRatio: silent / reader.totalFrames,
    clippedSamples: clipped,
    estimatedBpm: estimateBpmFromEnergy(energy, reader.sampleRate, hop),
  });
}
