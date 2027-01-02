/**
 * Bounded stem splitting for readable WAV, AIFF and compressed uploads.
 *
 * The splitter used to decode the whole upload into an AudioBuffer, copy its
 * channels into a worker, receive five full Float32Array stems back, wrap them
 * in five more AudioBuffers, and only then encode WAV blobs. This helper reads
 * the source in bounded frames through openBoundedTakeSource(), runs the same
 * spectral DSP on each chunk with enough FFT context on both sides, and writes
 * every stem through WavStreamWriter as it goes. The live working set is one
 * chunk plus the WAV output; no full source PCM, stem buffers or AudioBuffers
 * are held.
 *
 * Formats no bounded reader opens return null so the caller keeps the existing
 * decode + separation fallback.
 */
import { openBoundedTakeSource } from "./bounded-take-edit";
import {
  STEM_FFT_SIZE,
  STEM_HOP,
  separateIntoStems,
} from "../services/stem-separation.dsp";
import { WavStreamWriter } from "./wav-stream-encoder.util";
import type { CachedStems, StemKey } from "./stem-cache.service";

const STEM_KEYS: readonly StemKey[] = [
  "vocals",
  "drums",
  "bass",
  "instrumental",
  "other",
];

/**
 * A chunk boundary must land on an STFT hop so the local frame grid matches
 * the full-file pass. One chunk is ~0.7 s at 48 kHz.
 */
export const BOUNDED_STEM_CHUNK_FRAMES = Math.max(
  STEM_HOP,
  Math.floor(32768 / STEM_HOP) * STEM_HOP,
);
const STEM_CONTEXT_FRAMES = Math.ceil(STEM_FFT_SIZE / STEM_HOP) * STEM_HOP;

export interface BoundedStemProgress {
  /** 0–100 across the whole split. */
  progress: number;
  /** Short human label for the current stage. */
  label: string;
}

/**
 * Separate a readable blob into five encoded 16-bit WAV stems in chunks.
 * Returns null when no bounded reader can open the blob.
 */
export async function splitBlobToEncodedStems(
  blob: Blob,
  onProgress?: (update: BoundedStemProgress) => void,
  signal?: AbortSignal,
): Promise<CachedStems | null> {
  const throwIfAborted = () => {
    if (!signal?.aborted) return;
    const error = new Error("Stem split cancelled");
    error.name = "AbortError";
    throw error;
  };
  throwIfAborted();
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;

  try {
    throwIfAborted();
    const totalFrames = source.totalFrames;
    const channelCount = source.channels;
    if (
      !(totalFrames > 0) ||
      channelCount < 1 ||
      channelCount > 2 ||
      !(source.sampleRate > 0)
    ) {
      return null;
    }

    const writers = {} as Record<StemKey, WavStreamWriter>;
    for (const key of STEM_KEYS) {
      writers[key] = new WavStreamWriter({
        channelCount,
        sampleRate: source.sampleRate,
      });
    }

    let position = 0;
    while (position < totalFrames) {
      throwIfAborted();
      const outStart = position;
      const outEnd = Math.min(totalFrames, outStart + BOUNDED_STEM_CHUNK_FRAMES);
      const sliceStart = Math.max(0, outStart - STEM_CONTEXT_FRAMES);
      const sliceEnd = Math.min(totalFrames, outEnd + STEM_CONTEXT_FRAMES);
      const sliceFrames = sliceEnd - sliceStart;
      const read = await source.readFrames(sliceStart, sliceFrames);
      throwIfAborted();
      if (!read || read.length !== channelCount) return null;

      // Pad short reads with silence so a truncated tail cannot shift frames.
      const input = read.map((channel) => {
        if (channel.length === sliceFrames) return channel;
        const padded = new Float32Array(sliceFrames);
        padded.set(channel.subarray(0, Math.min(channel.length, sliceFrames)));
        return padded;
      });

      const separated = await separateIntoStems(input, source.sampleRate);
      throwIfAborted();
      const offset = outStart - sliceStart;
      const frames = outEnd - outStart;
      for (const key of STEM_KEYS) {
        const stemChannels = separated[key];
        if (stemChannels.length !== channelCount) return null;
        writers[key].push(
          stemChannels.map((channel) => [
            channel.subarray(offset, offset + frames),
          ]),
        );
      }

      position = outEnd;
      onProgress?.({
        progress: Math.min(100, (position / totalFrames) * 100),
        label: "Spectral decomposition",
      });
    }

    const duration = totalFrames / source.sampleRate;
    const encoded = {} as CachedStems;
    for (const key of STEM_KEYS) {
      const result = writers[key].end();
      encoded[key] = {
        wav: await result.blob.arrayBuffer(),
        duration,
        sampleRate: source.sampleRate,
        channels: channelCount,
      };
    }
    onProgress?.({ progress: 100, label: "Stems Ready" });
    return encoded;
  } finally {
    source.dispose();
  }
}
