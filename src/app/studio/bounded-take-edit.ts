/**
 * Bounded Vocal Suite take editing.
 *
 * The take editor used to call `decodeAudioData` on the whole take before
 * Normalize, Trim Silence, voice-shift or Reset could run, which put a full
 * multi-minute PCM buffer in memory on a phone. These helpers read the take
 * through the existing bounded readers (WAV, AIFF/AIFF-C and compressed
 * windows) and write an edited 16-bit WAV in blocks with
 * {@link WavStreamWriter}, so the live memory is one chunk plus the encoded
 * Blob. A format none of the readers can open returns `null` so the caller
 * keeps its full-decode fallback.
 */
import {
  openCompressedAudioSource,
  type CompressedAudioSource,
} from "../services/compressed-audio-source";
import { openAiffPcmReader } from "../services/aiff-format.util";
import { openWavPcmReader } from "./waveform-peaks";
import { WavStreamWriter } from "./wav-stream-encoder.util";

/** Frames read and encoded per group; bounds the live working set. */
const EDIT_CHUNK_FRAMES = 16_384;

export interface BoundedTakeSource {
  sampleRate: number;
  channels: number;
  totalFrames: number;
  /** Read a frame range, returning one fresh array per channel. */
  readFrames(
    startFrame: number,
    frameCount: number,
  ): Promise<Float32Array[] | null>;
  /** Release any decoder or cache the source owns. */
  dispose(): void;
}

export interface BoundedEditResult {
  /** Rendered 16-bit PCM WAV blob. */
  blob: Blob;
  sampleRate: number;
  channels: number;
  frames: number;
  durationSeconds: number;
}

export interface BoundedNormalizeResult extends BoundedEditResult {
  /** Gain applied; 1 when the take is silent or already unusable. */
  gain: number;
  /** False when no render happened (silent take); `blob` is the input then. */
  changed: boolean;
}

export interface BoundedTrimResult extends BoundedEditResult {
  /** False when there were no silent edges; `blob` is the input then. */
  trimmed: boolean;
  headTrimSeconds: number;
  tailTrimSeconds: number;
  /** Length of the take before the trim, for the removed-seconds readout. */
  sourceDurationSeconds: number;
}

export interface BoundedRegionBuffer {
  buffer: AudioBuffer;
  /** Start of the kept region in seconds from the start of the take. */
  startSeconds: number;
  /** Length of the built region in seconds. */
  durationSeconds: number;
}

/** Compressed takes are never tiny; this keeps fallback probes off MediaBunny. */
const MIN_BOUNDED_BLOB_BYTES = 64;

/**
 * Open a take Blob for bounded reads. Tries the WAV reader, the AIFF/AIFF-C
 * reader and the compressed window reader in turn; returns null when none can
 * open the data so callers fall back to a full decode.
 */
export async function openBoundedTakeSource(
  blob: Blob | null | undefined,
): Promise<BoundedTakeSource | null> {
  if (
    !blob ||
    !(blob.size >= MIN_BOUNDED_BLOB_BYTES) ||
    typeof (blob as { slice?: unknown }).slice !== "function"
  ) {
    return null;
  }

  const wav = await openWavPcmReader(blob);
  if (wav) {
    if (wav.channels < 1 || wav.channels > 2) return null;
    return {
      sampleRate: wav.sampleRate,
      channels: wav.channels,
      totalFrames: wav.totalFrames,
      readFrames: async (startFrame, frameCount) => {
        const frames = await wav.readFrames(startFrame, frameCount);
        if (!frames) return null;
        return wav.channels > 1
          ? [frames.left, frames.right]
          : [frames.left];
      },
      dispose: () => undefined,
    };
  }

  const aiff = await openAiffPcmReader(blob);
  if (aiff) {
    if (aiff.channels < 1 || aiff.channels > 2) return null;
    return {
      sampleRate: aiff.sampleRate,
      channels: aiff.channels,
      totalFrames: aiff.totalFrames,
      readFrames: async (startFrame, frameCount) => {
        const frames = await aiff.readFrames(startFrame, frameCount);
        if (!frames) return null;
        return aiff.channels > 1
          ? [frames.left, frames.right]
          : [frames.left];
      },
      dispose: () => undefined,
    };
  }

  let compressed: CompressedAudioSource | null = null;
  try {
    compressed = await openCompressedAudioSource(blob);
  } catch {
    compressed = null;
  }
  if (!compressed) return null;
  if (
    !(compressed.sampleRate > 0) ||
    !(compressed.duration > 0) ||
    !(compressed.channels > 0)
  ) {
    compressed.dispose?.();
    return null;
  }
  return createCompressedTakeSource(compressed);
}

/** Wrap a compressed source with a two-window bounded frame cache. */
function createCompressedTakeSource(
  source: CompressedAudioSource,
): BoundedTakeSource {
  const sampleRate = source.sampleRate;
  const channels = Math.floor(source.channels);
  const totalFrames = Math.max(1, Math.round(source.duration * sampleRate));
  const windowFrames = Math.max(1, Math.floor(10 * sampleRate));
  const cache = new Map<number, Float32Array[] | null>();
  const pending = new Map<number, Promise<Float32Array[] | null>>();

  const loadWindow = async (
    windowStart: number,
  ): Promise<Float32Array[] | null> => {
    const windowEnd = Math.min(totalFrames, windowStart + windowFrames);
    const frameCount = Math.max(0, windowEnd - windowStart);
    if (!frameCount) return null;
    const out = Array.from(
      { length: channels },
      () => new Float32Array(frameCount),
    );
    const startSeconds = windowStart / sampleRate;
    const endSeconds = windowEnd / sampleRate;
    let received = false;
    for await (const item of source.buffers(startSeconds, endSeconds)) {
      const buffer = item.buffer;
      if (!buffer || buffer.numberOfChannels <= 0) continue;
      const itemRate = buffer.sampleRate || sampleRate;
      const offset = Math.round((item.timestamp - startSeconds) * itemRate);
      const itemChannels = Math.max(
        1,
        Math.min(channels, buffer.numberOfChannels),
      );
      for (let channel = 0; channel < itemChannels; channel++) {
        const data = buffer.getChannelData(channel);
        const sourceStart = Math.max(0, -offset);
        const outStart = Math.max(0, offset);
        const count = Math.min(
          data.length - sourceStart,
          frameCount - outStart,
        );
        if (count <= 0) continue;
        out[channel].set(data.subarray(sourceStart, sourceStart + count), outStart);
      }
      received = true;
    }
    return received ? out : null;
  };

  return {
    sampleRate,
    channels,
    totalFrames,
    readFrames: async (startFrame, frameCount) => {
      const from = Math.max(0, Math.floor(startFrame));
      const to = Math.min(totalFrames, from + Math.max(0, Math.floor(frameCount)));
      if (to <= from) {
        return Array.from({ length: channels }, () => new Float32Array(0));
      }
      const out = Array.from(
        { length: channels },
        () => new Float32Array(to - from),
      );
      let position = from;
      while (position < to) {
        const windowStart = Math.floor(position / windowFrames) * windowFrames;
        let windowData = cache.get(windowStart);
        if (windowData === undefined) {
          const promise = pending.get(windowStart) ?? loadWindow(windowStart);
          pending.set(windowStart, promise);
          windowData = await promise;
          pending.delete(windowStart);
          cache.set(windowStart, windowData);
          if (cache.size > 2) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
        }
        if (!windowData) return null;
        const copyStart = position - windowStart;
        const available = Math.min(...windowData.map((ch) => ch.length));
        const count = Math.min(to - position, available - copyStart);
        if (count <= 0) return null;
        for (let channel = 0; channel < channels; channel++) {
          out[channel].set(
            windowData[channel].subarray(copyStart, copyStart + count),
            position - from,
          );
        }
        position += count;
      }
      return out;
    },
    dispose: () => {
      cache.clear();
      pending.clear();
      source.dispose?.();
    },
  };
}

/**
 * Read `[startFrame, endFrame)` in bounded chunks, optionally transform each
 * chunk, and encode the result as a 16-bit WAV blob.
 */
async function writeRangeToWav(
  source: BoundedTakeSource,
  startFrame: number,
  endFrame: number,
  transform?: (channels: Float32Array[]) => void,
): Promise<{ blob: Blob; frames: number } | null> {
  const writer = new WavStreamWriter({
    channelCount: source.channels,
    sampleRate: source.sampleRate,
  });
  let position = startFrame;
  while (position < endFrame) {
    const count = Math.min(EDIT_CHUNK_FRAMES, endFrame - position);
    const channels = await source.readFrames(position, count);
    if (!channels || channels.length !== source.channels) return null;
    transform?.(channels);
    writer.push(channels.map((channel) => [channel]));
    position += count;
  }
  const result = writer.end();
  return { blob: result.blob, frames: result.stats.frames };
}

/**
 * Peak-normalize a take to `targetPeakDb` through bounded reads: one pass
 * measures the peak, the second writes the gained WAV in chunks.
 */
export async function renderNormalizedTake(
  blob: Blob,
  targetPeakDb = -1,
): Promise<BoundedNormalizeResult | null> {
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;
  try {
    let peak = 0;
    for (let position = 0; position < source.totalFrames; position += EDIT_CHUNK_FRAMES) {
      const count = Math.min(EDIT_CHUNK_FRAMES, source.totalFrames - position);
      const channels = await source.readFrames(position, count);
      if (!channels) return null;
      for (const channel of channels) {
        for (let i = 0; i < channel.length; i++) {
          const abs = Math.abs(channel[i]);
          if (abs > peak) peak = abs;
        }
      }
    }
    const durationSeconds = source.totalFrames / source.sampleRate;
    const base = {
      sampleRate: source.sampleRate,
      channels: source.channels,
      frames: source.totalFrames,
      durationSeconds,
    };
    if (!(peak > 1e-6)) {
      return { ...base, blob, gain: 1, changed: false };
    }
    const gain = Math.pow(10, targetPeakDb / 20) / peak;
    if (!Number.isFinite(gain) || gain <= 0) {
      return { ...base, blob, gain: 1, changed: false };
    }
    const rendered = await writeRangeToWav(
      source,
      0,
      source.totalFrames,
      (channels) => {
        for (const channel of channels) {
          for (let i = 0; i < channel.length; i++) channel[i] *= gain;
        }
      },
    );
    if (!rendered) return null;
    return {
      blob: rendered.blob,
      sampleRate: source.sampleRate,
      channels: source.channels,
      frames: rendered.frames,
      durationSeconds: rendered.frames / source.sampleRate,
      gain,
      changed: true,
    };
  } finally {
    source.dispose();
  }
}

/**
 * Trim silent edges through bounded reads, keeping `paddingMs` of room tone.
 * Mirrors `trimSilenceEdgesWithRange` in take-edit.util.ts: a frame is audible
 * when any channel reaches `thresholdDb`.
 */
export async function renderTrimmedTake(
  blob: Blob,
  thresholdDb = -50,
  paddingMs = 20,
): Promise<BoundedTrimResult | null> {
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;
  try {
    const threshold = Math.pow(10, thresholdDb / 20);
    const totalFrames = source.totalFrames;
    const sourceDurationSeconds = totalFrames / source.sampleRate;
    let first = -1;
    let last = -1;
    for (let position = 0; position < totalFrames; position += EDIT_CHUNK_FRAMES) {
      const count = Math.min(EDIT_CHUNK_FRAMES, totalFrames - position);
      const channels = await source.readFrames(position, count);
      if (!channels) return null;
      for (let i = 0; i < count; i++) {
        let audible = false;
        for (const channel of channels) {
          if (Math.abs(channel[i]) >= threshold) {
            audible = true;
            break;
          }
        }
        if (audible) {
          if (first < 0) first = position + i;
          last = position + i;
        }
      }
    }
    const untouched = {
      blob,
      sampleRate: source.sampleRate,
      channels: source.channels,
      frames: totalFrames,
      durationSeconds: sourceDurationSeconds,
      sourceDurationSeconds,
      trimmed: false,
      headTrimSeconds: 0,
      tailTrimSeconds: 0,
    };
    if (first < 0) return untouched;

    const pad = Math.floor((paddingMs / 1000) * source.sampleRate);
    const start = Math.max(0, first - pad);
    const end = Math.min(totalFrames, last + pad + 1);
    const outFrames = Math.max(1, end - start);
    if (start === 0 && outFrames === totalFrames) return untouched;

    const rendered = await writeRangeToWav(source, start, end);
    if (!rendered) return null;
    return {
      blob: rendered.blob,
      sampleRate: source.sampleRate,
      channels: source.channels,
      frames: rendered.frames,
      durationSeconds: rendered.frames / source.sampleRate,
      sourceDurationSeconds,
      trimmed: true,
      headTrimSeconds: start / source.sampleRate,
      tailTrimSeconds: (totalFrames - end) / source.sampleRate,
    };
  } finally {
    source.dispose();
  }
}

/** Normalized cross-correlation of two equal-length slices. */
function correlateSlices(
  data: Float32Array,
  dataStart: number,
  dataOffset: number,
  reference: Float32Array,
  length: number,
): number {
  let sum = 0;
  let aEnergy = 0;
  let bEnergy = 0;
  const start = dataOffset - dataStart;
  for (let i = 0; i < length; i++) {
    const av = data[start + i];
    const bv = reference[i];
    sum += av * bv;
    aEnergy += av * av;
    bEnergy += bv * bv;
  }
  const norm = Math.sqrt(aEnergy * bEnergy);
  return norm > 1e-9 ? sum / norm : 0;
}

const PITCH_WINDOW = 2048;
const PITCH_OVERLAP = 0.25;
const PITCH_SEARCH_RADIUS = 256;
const PITCH_RESAMPLE_CACHE_FRAMES = 131_072;

interface PitchChannelState {
  analysisPos: number;
  synthesisPos: number;
  firstFrame: boolean;
  /** Raw (unnormalised) overlap-add tail for [synthesisPos, synthesisPos + W). */
  tail: Float32Array;
  /** Accumulated window weight for the same tail. */
  sumTail: Float32Array;
  /** Raw output of the previous completed hop, read by the next search. */
  lastRaw: Float32Array;
}

/**
 * Pitch-shift a take by `semitones` while keeping its length, through bounded
 * reads. This is the same resample-then-WSOLA algorithm as
 * `AudioImportService.pitchShiftBuffer`, run frame by frame so the take is
 * never held as decoded PCM: resampled input is cached in bounded windows and
 * completed output hops go straight to the WAV writer.
 */
export async function renderPitchShiftedTake(
  blob: Blob,
  semitones: number,
): Promise<BoundedEditResult | null> {
  if (!Number.isFinite(semitones) || Math.abs(semitones) < 1e-6) return null;
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;
  try {
    const channels = source.channels;
    const totalFrames = source.totalFrames;
    const factor = Math.pow(2, semitones / 12);
    if (!(factor > 0) || !Number.isFinite(factor)) return null;

    const windowSize = PITCH_WINDOW;
    const synthHop = Math.max(1, Math.round(windowSize * PITCH_OVERLAP));
    const analysisHop = Math.max(1, synthHop / factor);
    const searchRadius = Math.max(4, Math.floor(windowSize / 8));
    const resampledLength = Math.max(1, Math.floor(totalFrames / factor));
    const outLength =
      Math.ceil((resampledLength / analysisHop) * synthHop) + windowSize;
    const hann = new Float32Array(windowSize);
    for (let i = 0; i < windowSize; i++) {
      hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (windowSize - 1)));
    }

    // Resampled input cache shared by every channel.
    let cacheStart = 0;
    let cache: Float32Array[] = [];
    const ensure = async (needFrom: number, needTo: number): Promise<boolean> => {
      const from = Math.max(0, Math.floor(needFrom));
      const to = Math.min(resampledLength, Math.ceil(needTo));
      if (
        cache.length > 0 &&
        from >= cacheStart &&
        to <= cacheStart + cache[0].length
      ) {
        return true;
      }
      const readEnd = Math.min(
        resampledLength,
        Math.max(to, from + PITCH_RESAMPLE_CACHE_FRAMES),
      );
      if (readEnd <= from) return false;
      const sourceStart = Math.floor(from * factor);
      const sourceEnd = Math.min(
        totalFrames,
        Math.ceil((readEnd - 1) * factor) + 2,
      );
      if (sourceEnd <= sourceStart) return false;
      const sourceData = await source.readFrames(
        sourceStart,
        sourceEnd - sourceStart,
      );
      if (!sourceData || sourceData.length !== channels) return false;
      const length = readEnd - from;
      cache = sourceData.map((data) => {
        const out = new Float32Array(length);
        for (let i = 0; i < length; i++) {
          const srcPos = (from + i) * factor;
          const i0 = Math.floor(srcPos);
          const i1 = Math.min(totalFrames - 1, i0 + 1);
          const frac = srcPos - i0;
          const a = data[Math.min(data.length - 1, Math.max(0, i0 - sourceStart))];
          const b = data[Math.min(data.length - 1, Math.max(0, i1 - sourceStart))];
          out[i] = a + (b - a) * frac;
        }
        return out;
      });
      cacheStart = from;
      return true;
    };

    const states: PitchChannelState[] = Array.from(
      { length: channels },
      () => ({
        analysisPos: 0,
        synthesisPos: 0,
        firstFrame: true,
        tail: new Float32Array(windowSize),
        sumTail: new Float32Array(windowSize),
        lastRaw: new Float32Array(synthHop),
      }),
    );
    const writer = new WavStreamWriter({
      channelCount: channels,
      sampleRate: source.sampleRate,
    });
    let written = 0;

    while (written < totalFrames) {
      const lead = states[0];
      if (
        !(
          lead.analysisPos + windowSize < resampledLength &&
          lead.synthesisPos + windowSize < outLength
        )
      ) {
        break;
      }
      const expected = Math.round(lead.analysisPos);
      const needFrom = Math.max(0, expected - searchRadius);
      const needTo = Math.min(
        resampledLength,
        expected + searchRadius + windowSize,
      );
      if (!(await ensure(needFrom, needTo))) return null;

      const hop: Float32Array[] = [];
      for (let channel = 0; channel < channels; channel++) {
        const state = states[channel];
        const data = cache[channel];
        let offset = 0;
        if (!state.firstFrame && state.synthesisPos - synthHop >= 0) {
          let bestScore = -Infinity;
          for (let d = -searchRadius; d <= searchRadius; d++) {
            const candidate = expected + d;
            if (candidate < 0 || candidate + windowSize > resampledLength) {
              continue;
            }
            const score = correlateSlices(
              data,
              cacheStart,
              candidate,
              state.lastRaw,
              synthHop,
            );
            if (score > bestScore) {
              bestScore = score;
              offset = d;
            }
          }
        }
        state.firstFrame = false;
        const start = Math.max(
          0,
          Math.min(resampledLength - windowSize, expected + offset),
        );
        if (start < cacheStart || start + windowSize > cacheStart + data.length) {
          return null;
        }
        const dataOffset = start - cacheStart;
        for (let i = 0; i < windowSize; i++) {
          const weight = hann[i];
          state.tail[i] += data[dataOffset + i] * weight;
          state.sumTail[i] += weight;
        }
        const emitted = new Float32Array(synthHop);
        for (let i = 0; i < synthHop; i++) {
          const raw = state.tail[i];
          state.lastRaw[i] = raw;
          const weightSum = state.sumTail[i];
          emitted[i] = weightSum > 1e-6 ? raw / weightSum : 0;
        }
        state.tail.copyWithin(0, synthHop);
        state.tail.fill(0, windowSize - synthHop);
        state.sumTail.copyWithin(0, synthHop);
        state.sumTail.fill(0, windowSize - synthHop);
        state.synthesisPos += synthHop;
        state.analysisPos += analysisHop;
        hop.push(emitted);
      }

      const remaining = totalFrames - written;
      const emitCount = Math.min(synthHop, remaining);
      if (emitCount < synthHop) {
        const sliced = hop.map((channel) => channel.subarray(0, emitCount));
        writer.push(sliced.map((channel) => [channel]));
        written += emitCount;
        break;
      }
      writer.push(hop.map((channel) => [channel]));
      written += synthHop;
    }

    // Flush the pending overlap-add tail, then pad with silence to the
    // original length (the buffer stretcher keeps the input length too).
    if (written < totalFrames) {
      const tailCount = Math.min(windowSize, totalFrames - written);
      const tailChunk: Float32Array[] = [];
      for (let channel = 0; channel < channels; channel++) {
        const state = states[channel];
        const out = new Float32Array(tailCount);
        for (let i = 0; i < tailCount; i++) {
          const weightSum = state.sumTail[i];
          out[i] = weightSum > 1e-6 ? state.tail[i] / weightSum : 0;
        }
        tailChunk.push(out);
      }
      writer.push(tailChunk.map((channel) => [channel]));
      written += tailCount;
    }
    if (written < totalFrames) {
      let pad = totalFrames - written;
      while (pad > 0) {
        const count = Math.min(EDIT_CHUNK_FRAMES, pad);
        const zeros = Array.from(
          { length: channels },
          () => new Float32Array(count),
        );
        writer.push(zeros.map((channel) => [channel]));
        pad -= count;
        written += count;
      }
    }
    const result = writer.end();
    return {
      blob: result.blob,
      sampleRate: source.sampleRate,
      channels: source.channels,
      frames: result.stats.frames,
      durationSeconds: result.stats.frames / source.sampleRate,
    };
  } finally {
    source.dispose();
  }
}

/**
 * Absolute peak per bucket for the Edit-step waveform, read in bounded chunks
 * from the take Blob. Matches the shape of the decoded envelope (160 bars).
 */
export async function computeBoundedTakeEnvelope(
  blob: Blob,
  buckets = 160,
): Promise<number[] | null> {
  const bucketCount = Math.floor(buckets);
  if (bucketCount <= 0) return null;
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;
  try {
    const totalFrames = source.totalFrames;
    const peaks = new Array<number>(bucketCount).fill(0);
    for (let position = 0; position < totalFrames; position += EDIT_CHUNK_FRAMES) {
      const count = Math.min(EDIT_CHUNK_FRAMES, totalFrames - position);
      const channels = await source.readFrames(position, count);
      if (!channels || channels.length === 0) return null;
      const data = channels[0];
      for (let i = 0; i < count; i++) {
        const bucket = Math.min(
          bucketCount - 1,
          Math.floor(((position + i) * bucketCount) / totalFrames),
        );
        const abs = Math.abs(data[i]);
        if (abs > peaks[bucket]) peaks[bucket] = abs;
      }
    }
    return peaks;
  } finally {
    source.dispose();
  }
}

/**
 * Render the kept percentage region of a take to a 16-bit WAV blob through
 * bounded reads, for the download/export action.
 */
export async function renderTakeRegion(
  blob: Blob,
  startRatio: number,
  endRatio: number,
): Promise<BoundedEditResult | null> {
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;
  try {
    const clamp = (value: number) =>
      Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
    const start = clamp(startRatio);
    const end = clamp(endRatio);
    if (!(end > start)) return null;
    const startFrame = Math.floor(start * source.totalFrames);
    const endFrame = Math.min(
      source.totalFrames,
      Math.max(startFrame + 1, Math.ceil(end * source.totalFrames)),
    );
    const rendered = await writeRangeToWav(source, startFrame, endFrame);
    if (!rendered) return null;
    return {
      blob: rendered.blob,
      sampleRate: source.sampleRate,
      channels: source.channels,
      frames: rendered.frames,
      durationSeconds: rendered.frames / source.sampleRate,
    };
  } finally {
    source.dispose();
  }
}

/**
 * Build the kept percentage region as one playback buffer from bounded reads
 * (audition). Never calls `decodeAudioData`; only the kept region is copied.
 */
export async function readTakeRegionBuffer(
  blob: Blob,
  ctx: Pick<BaseAudioContext, "createBuffer">,
  startRatio: number,
  endRatio: number,
): Promise<BoundedRegionBuffer | null> {
  const source = await openBoundedTakeSource(blob);
  if (!source) return null;
  try {
    const clamp = (value: number) =>
      Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
    const start = clamp(startRatio);
    const end = clamp(endRatio);
    if (!(end > start)) return null;
    const totalFrames = source.totalFrames;
    const startFrame = Math.floor(start * totalFrames);
    const endFrame = Math.min(
      totalFrames,
      Math.max(startFrame + 1, Math.ceil(end * totalFrames)),
    );
    const length = endFrame - startFrame;
    const buffer = ctx.createBuffer(source.channels, length, source.sampleRate);
    let copied = 0;
    for (
      let position = startFrame;
      position < endFrame;
      position += EDIT_CHUNK_FRAMES
    ) {
      const count = Math.min(EDIT_CHUNK_FRAMES, endFrame - position);
      const channels = await source.readFrames(position, count);
      if (!channels || channels.length !== source.channels) return null;
      for (let channel = 0; channel < source.channels; channel++) {
        buffer
          .getChannelData(channel)
          .set(channels[channel].subarray(0, count), copied);
      }
      copied += count;
    }
    return {
      buffer,
      startSeconds: startFrame / source.sampleRate,
      durationSeconds: length / source.sampleRate,
    };
  } finally {
    source.dispose();
  }
}
