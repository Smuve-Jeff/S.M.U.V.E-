/**
 * Bounded analysis of a Mastering Suite reference track.
 *
 * A reference is a full commercial song, so decoding it into one AudioBuffer
 * just to read six numbers holds tens of megabytes of PCM for the whole
 * session. This helper streams the file through the existing bounded readers
 * (WAV/AIFF slices or compressed windows) and keeps only a chunk plus the
 * loudness meter's hop history in memory. Formats no bounded reader opens
 * return null so the component keeps its full-decode fallback.
 */
import {
  ABSOLUTE_GATE_LUFS,
  LoudnessMeter,
  toDecibels,
  truePeakDb,
} from "../../services/loudness-meter";
import { openBoundedTakeSource } from "../bounded-take-edit";
import { spectralProfileFromBuffer } from "./spectral-delta.util";

export interface BoundedReferenceStats {
  peakDb: number;
  truePeakDb: number;
  rmsDb: number;
  lufs: number;
  lra: number;
  durationSec: number;
}

export interface BoundedReferenceAnalysis {
  stats: BoundedReferenceStats;
  spectrum: number[] | null;
}

/** Frames read per step; the live working set stays inside one chunk. */
const ANALYSIS_CHUNK_FRAMES = 32_768;
/** Extra frames on each side so true-peak interpolation sees across seams. */
const TRUE_PEAK_OVERLAP_FRAMES = 8;
/** `spectralProfileFromBuffer` measures this centered window. */
const MAX_SPECTRUM_FRAMES = 32_768;

function round1(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : value;
}

export async function analyzeBoundedReference(
  blob: Blob | null | undefined,
): Promise<BoundedReferenceAnalysis | null> {
  if (!blob || blob.size === 0) return null;
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;
  try {
    const { sampleRate, channels, totalFrames } = source;
    if (
      !(sampleRate > 0) ||
      !(channels > 0) ||
      !(totalFrames > 0) ||
      channels > 2
    ) {
      return null;
    }

    const meter = new LoudnessMeter(sampleRate, channels);
    let peak = 0;
    let energy = 0;
    let samples = 0;
    let measuredTruePeak = toDecibels(0);
    let received = false;

    for (
      let start = 0;
      start < totalFrames;
      start += ANALYSIS_CHUNK_FRAMES
    ) {
      const count = Math.min(ANALYSIS_CHUNK_FRAMES, totalFrames - start);
      const readStart = Math.max(0, start - TRUE_PEAK_OVERLAP_FRAMES);
      const readEnd = Math.min(
        totalFrames,
        start + count + TRUE_PEAK_OVERLAP_FRAMES,
      );
      const readCount = readEnd - readStart;
      const frames = await source.readFrames(readStart, readCount);
      if (!frames || frames.length < channels) return null;
      for (let channel = 0; channel < channels; channel++) {
        if (!frames[channel] || frames[channel].length < readCount) return null;
      }

      const offset = start - readStart;
      const inner: Float32Array[] = [];
      for (let channel = 0; channel < channels; channel++) {
        inner.push(frames[channel].subarray(offset, offset + count));
      }
      meter.push(inner, count);

      for (let channel = 0; channel < channels; channel++) {
        const data = inner[channel];
        for (let i = 0; i < data.length; i++) {
          const sample = data[i];
          const magnitude = Math.abs(sample);
          if (magnitude > peak) peak = magnitude;
          energy += sample * sample;
        }
        samples += data.length;
      }

      const chunkTruePeak = truePeakDb(frames.slice(0, channels));
      if (chunkTruePeak > measuredTruePeak) measuredTruePeak = chunkTruePeak;
      received = true;
    }

    if (!received || samples === 0) return null;

    const rms = Math.sqrt(energy / samples);
    const stats: BoundedReferenceStats = {
      peakDb: round1(toDecibels(peak)),
      truePeakDb: round1(measuredTruePeak),
      rmsDb: round1(toDecibels(rms)),
      lufs: round1(
        Math.max(meter.integratedLufs(), ABSOLUTE_GATE_LUFS),
      ),
      lra: round1(meter.loudnessRangeLu()),
      durationSec: Math.round((totalFrames / sampleRate) * 100) / 100,
    };

    let spectrum: number[] | null = null;
    try {
      const length = Math.max(1, Math.min(MAX_SPECTRUM_FRAMES, totalFrames));
      const centerStart = Math.max(
        0,
        Math.floor((totalFrames - length) / 2),
      );
      const frames = await source.readFrames(centerStart, length);
      if (frames && frames.length >= channels) {
        const actualLength = Math.max(
          1,
          Math.min(length, frames[0]?.length ?? 0),
        );
        const channelData: Float32Array[] = [];
        for (let channel = 0; channel < channels; channel++) {
          channelData.push(
            (frames[channel] ?? frames[0]).subarray(0, actualLength),
          );
        }
        spectrum = spectralProfileFromBuffer({
          sampleRate,
          length: actualLength,
          numberOfChannels: channels,
          getChannelData: (index: number) =>
            channelData[
              Math.min(index, channelData.length - 1)
            ] as Float32Array<ArrayBuffer>,
        });
      }
    } catch {
      // The loudness measurement still stands if the centered window fails.
      spectrum = null;
    }

    return { stats, spectrum };
  } catch {
    return null;
  } finally {
    source.dispose();
  }
}
