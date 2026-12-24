import { openCompressedAudioSource } from '../services/compressed-audio-source';

/**
 * Peak data for a waveform strip.
 *
 * A waveform is a *peak* drawing, not an average: averaging a take flattens its
 * transients until every pass looks like the same rounded cloud, which is worse
 * than no waveform at all when the artist is choosing a comp. Each bucket
 * reports the loudest absolute sample in its span, so a plosive still reads as
 * a spike at 48 bars.
 *
 * Channels are folded by max rather than mixed: a take with signal on one side
 * only (a mis-wired interface, a single-sided performance) must still show its
 * shape instead of half-height bars.
 *
 * Pure and sample-accurate so the buckets can be pinned in a test without an
 * AudioContext.
 */
/**
 * Fold every channel into one strip without losing a one-sided take.
 *
 * Per frame the loudest absolute sample wins and keeps its sign, so a file
 * whose signal sits only in the right channel draws at full height instead of
 * a flat line — `getChannelData(0)` alone is the bug this replaces.
 */
export function foldChannelsToPeak(
  channels: readonly Float32Array[],
): Float32Array {
  const usable = channels.filter((channel) => channel.length > 0);
  if (usable.length === 0) return new Float32Array(0);
  if (usable.length === 1) return usable[0];

  const frames = usable.reduce(
    (max, channel) => Math.max(max, channel.length),
    0,
  );
  const folded = new Float32Array(frames);
  for (const channel of usable) {
    for (let frame = 0; frame < channel.length; frame++) {
      const sample = channel[frame];
      if (!Number.isFinite(sample)) continue;
      if (Math.abs(sample) > Math.abs(folded[frame])) folded[frame] = sample;
    }
  }
  return folded;
}

export function computeWaveformPeaks(
  channels: readonly Float32Array[],
  buckets: number,
): number[] {
  const bucketCount = Math.floor(buckets);
  const usable = channels.filter((channel) => channel.length > 0);
  if (bucketCount <= 0 || usable.length === 0) return [];

  const frames = usable.reduce((max, channel) => Math.max(max, channel.length), 0);
  const peaks: number[] = new Array(bucketCount).fill(0);

  for (let bucket = 0; bucket < bucketCount; bucket++) {
    // Every bucket covers at least one frame, even when there are fewer samples
    // than bars, so a very short take still produces a readable strip.
    const start = Math.floor((bucket * frames) / bucketCount);
    const end = Math.max(
      start + 1,
      Math.floor(((bucket + 1) * frames) / bucketCount),
    );

    let peak = 0;
    for (let frame = start; frame < end; frame++) {
      for (const channel of usable) {
        const sample = channel[frame];
        if (sample === undefined || !Number.isFinite(sample)) continue;
        const amplitude = Math.abs(sample);
        if (amplitude > peak) peak = amplitude;
      }
    }
    peaks[bucket] = Math.min(1, peak);
  }

  return peaks;
}

interface WavPeakLayout {
  dataOffset: number;
  dataLength: number;
  channels: number;
  sampleRate: number;
  blockAlign: number;
  bitsPerSample: number;
  format: number;
}

function readWavTag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function parseWavPeakLayout(
  head: Uint8Array,
  blobSize: number,
): WavPeakLayout | null {
  if (head.byteLength < 12) return null;
  if (readWavTag(head, 0) !== "RIFF" || readWavTag(head, 8) !== "WAVE") {
    return null;
  }
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= head.byteLength) {
    const tag = readWavTag(head, offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (tag === "fmt ") {
      if (size < 16 || body + 16 > head.byteLength) return null;
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      blockAlign = view.getUint16(body + 12, true);
      bitsPerSample = view.getUint16(body + 14, true);
      offset = body + size + (size & 1);
      continue;
    }
    if (tag === "data") {
      if (body > head.byteLength) return null;
      dataOffset = body;
      // The header slice is bounded, so a long data chunk is clamped to the
      // bytes the Blob actually owns instead of requiring it all in the head.
      dataLength = Math.min(size, Math.max(0, blobSize - body));
      break;
    }
    if (body + size > head.byteLength) return null;
    offset = body + size + (size & 1);
  }

  const supportedBits = [8, 16, 24, 32].includes(bitsPerSample);
  if (
    ![1, 3].includes(format) ||
    !channels ||
    !sampleRate ||
    !blockAlign ||
    dataOffset < 0 ||
    !supportedBits ||
    (format === 3 && bitsPerSample !== 32) ||
    blockAlign < (channels * bitsPerSample) / 8
  ) {
    return null;
  }

  return {
    dataOffset,
    dataLength,
    channels,
    sampleRate,
    blockAlign,
    bitsPerSample,
    format,
  };
}

async function readWavBlobLayout(
  blob: Blob | null | undefined,
): Promise<WavPeakLayout | null> {
  if (
    !blob ||
    !(blob.size >= 44) ||
    typeof (blob as { slice?: unknown }).slice !== "function"
  ) {
    return null;
  }

  try {
    const headSize = Math.min(blob.size, 1024 * 1024);
    const head = new Uint8Array(await blob.slice(0, headSize).arrayBuffer());
    return parseWavPeakLayout(head, blob.size);
  } catch {
    return null;
  }
}

/**
 * Read a PCM/IEEE-float WAV take in bounded Blob slices and fold it into the
 * same peak buckets as {@link computeWaveformPeaks}, without decoding the whole
 * file into an AudioBuffer. Returns null for non-WAV or unsupported layouts so
 * the caller can fall back to a full decode.
 */
export async function computeWavPeaksFromBlob(
  blob: Blob | null | undefined,
  buckets: number,
  options?: { chunkBytes?: number },
): Promise<number[] | null> {
  const bucketCount = Math.floor(buckets);
  if (bucketCount <= 0) return null;
  const layout = await readWavBlobLayout(blob);
  if (!layout) return null;

  const totalFrames = Math.floor(layout.dataLength / layout.blockAlign);
  if (!(totalFrames > 0)) return [];

  const peaks = new Array<number>(bucketCount).fill(0);
  const bytesPerSample = layout.bitsPerSample / 8;
  const shortTake = totalFrames < bucketCount;
  const bucketRanges = shortTake
    ? Array.from({ length: bucketCount }, (_, bucket) => {
        const start = Math.floor((bucket * totalFrames) / bucketCount);
        const end = Math.max(
          start + 1,
          Math.floor(((bucket + 1) * totalFrames) / bucketCount),
        );
        return { start, end };
      })
    : null;
  const bucketEnds = shortTake
    ? null
    : Array.from({ length: bucketCount }, (_, bucket) =>
        Math.floor(((bucket + 1) * totalFrames) / bucketCount),
      );

  const requested = Math.max(1, Math.floor(options?.chunkBytes ?? 1024 * 1024));
  const chunkBytes = Math.max(
    layout.blockAlign,
    requested - (requested % layout.blockAlign),
  );
  const totalDataBytes = totalFrames * layout.blockAlign;
  let bytePosition = 0;
  let framePosition = 0;
  let currentBucket = 0;

  try {
    while (bytePosition < totalDataBytes) {
      const readBytes = Math.min(
        chunkBytes,
        totalDataBytes - bytePosition,
      );
      const part = new Uint8Array(
        await blob
          .slice(
            layout.dataOffset + bytePosition,
            layout.dataOffset + bytePosition + readBytes,
          )
          .arrayBuffer(),
      );
      const framesInChunk = Math.floor(part.byteLength / layout.blockAlign);
      if (framesInChunk <= 0) return null;
      const partView = new DataView(
        part.buffer,
        part.byteOffset,
        framesInChunk * layout.blockAlign,
      );

      for (let frame = 0; frame < framesInChunk; frame++) {
        const globalFrame = framePosition + frame;
        if (!shortTake) {
          while (
            currentBucket < bucketCount - 1 &&
            globalFrame >= (bucketEnds as number[])[currentBucket]
          ) {
            currentBucket++;
          }
        }
        const frameBase = frame * layout.blockAlign;
        for (let channel = 0; channel < layout.channels; channel++) {
          const offset = frameBase + channel * bytesPerSample;
          let amplitude: number;
          if (layout.format === 3) {
            amplitude = Math.abs(partView.getFloat32(offset, true));
            if (!Number.isFinite(amplitude)) continue;
          } else if (layout.bitsPerSample === 8) {
            amplitude = Math.abs((partView.getUint8(offset) - 128) / 128);
          } else if (layout.bitsPerSample === 16) {
            amplitude = Math.abs(partView.getInt16(offset, true) / 32768);
          } else if (layout.bitsPerSample === 24) {
            let value =
              partView.getUint8(offset) |
              (partView.getUint8(offset + 1) << 8) |
              (partView.getUint8(offset + 2) << 16);
            if (value & 0x800000) value |= 0xff000000;
            amplitude = Math.abs(value / 8388608);
          } else {
            amplitude = Math.abs(partView.getInt32(offset, true) / 2147483648);
          }

          if (shortTake) {
            const ranges = bucketRanges as Array<{ start: number; end: number }>;
            for (let bucket = 0; bucket < bucketCount; bucket++) {
              const range = ranges[bucket];
              if (globalFrame < range.start || globalFrame >= range.end) continue;
              if (amplitude > peaks[bucket]) peaks[bucket] = amplitude;
            }
          } else if (amplitude > peaks[currentBucket]) {
            peaks[currentBucket] = amplitude;
          }
        }
      }

      framePosition += framesInChunk;
      bytePosition += framesInChunk * layout.blockAlign;
    }
  } catch {
    return null;
  }

  for (let bucket = 0; bucket < bucketCount; bucket++) {
    peaks[bucket] = Math.min(1, peaks[bucket]);
  }
  return peaks;
}

/**
 * Draw peak buckets for a compressed take by consuming MediaBunny packets one
 * at a time. Channel peaks fold by max, matching {@link computeWaveformPeaks};
 * only the bucket array (and a tiny frame array for very short takes) stays in
 * memory. Returns null for non-compressed or unreadable data so the caller can
 * keep its decode fallback.
 */
export async function computeCompressedPeaksFromBlob(
  blob: Blob | null | undefined,
  buckets: number,
): Promise<number[] | null> {
  const bucketCount = Math.floor(buckets);
  if (!blob || bucketCount <= 0) return null;
  let source: Awaited<ReturnType<typeof openCompressedAudioSource>>;
  try {
    source = await openCompressedAudioSource(blob);
  } catch {
    return null;
  }
  if (!source) return null;
  if (!(source.duration > 0) || !(source.sampleRate > 0)) {
    source.dispose?.();
    return null;
  }

  try {
    const sampleRate = source.sampleRate;
    const totalFrames = Math.max(1, Math.round(source.duration * sampleRate));
    const peaks = new Array<number>(bucketCount).fill(0);
    const shortTake = totalFrames < bucketCount;
    const framePeaks = shortTake ? new Float32Array(totalFrames) : null;
    let received = false;

    for await (const item of source.buffers(0, source.duration)) {
      const buffer = item.buffer;
      if (!buffer || buffer.numberOfChannels <= 0) continue;
      const channels = Array.from(
        { length: buffer.numberOfChannels },
        (_, channel) => buffer.getChannelData(channel),
      );
      const frames = Math.min(
        buffer.length || channels[0]?.length || 0,
        ...channels.map((channel) => channel.length),
      );
      if (frames <= 0) continue;
      const startFrame = Math.max(
        0,
        Math.round((item.timestamp || 0) * sampleRate),
      );
      for (let i = 0; i < frames; i++) {
        const globalFrame = startFrame + i;
        if (globalFrame >= totalFrames) break;
        let amplitude = 0;
        for (const channel of channels) {
          const value = Math.abs(channel[i]);
          if (Number.isFinite(value) && value > amplitude) amplitude = value;
        }
        if (amplitude <= 0) continue;
        if (shortTake && framePeaks) {
          if (amplitude > framePeaks[globalFrame]) framePeaks[globalFrame] = amplitude;
        } else {
          const bucket = Math.min(
            bucketCount - 1,
            Math.max(
              0,
              Math.ceil(((globalFrame + 1) * bucketCount) / totalFrames) - 1,
            ),
          );
          if (amplitude > peaks[bucket]) peaks[bucket] = amplitude;
        }
      }
      received = true;
    }

    if (!received) return null;
    if (shortTake && framePeaks) {
      for (let bucket = 0; bucket < bucketCount; bucket++) {
        const frame = Math.min(
          totalFrames - 1,
          Math.floor((bucket * totalFrames) / bucketCount),
        );
        peaks[bucket] = framePeaks[frame] ?? 0;
      }
    }
    for (let bucket = 0; bucket < bucketCount; bucket++) {
      peaks[bucket] = Math.min(1, peaks[bucket]);
    }
    return peaks;
  } catch {
    return null;
  } finally {
    source.dispose?.();
  }
}

export interface WavSignalSummary {
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  peak: number;
  peakLeft: number;
  peakRight: number;
  rms: number;
}

function wavSampleAt(
  view: DataView,
  offset: number,
  layout: WavPeakLayout,
): number {
  if (layout.format === 3) return view.getFloat32(offset, true);
  if (layout.bitsPerSample === 8) {
    return (view.getUint8(offset) - 128) / 128;
  }
  if (layout.bitsPerSample === 16) {
    return view.getInt16(offset, true) / 32768;
  }
  if (layout.bitsPerSample === 24) {
    let value =
      view.getUint8(offset) |
      (view.getUint8(offset + 1) << 8) |
      (view.getUint8(offset + 2) << 16);
    if (value & 0x800000) value |= 0xff000000;
    return value / 8388608;
  }
  return view.getInt32(offset, true) / 2147483648;
}

/**
 * Measure duration, channel peaks and RMS from a PCM/IEEE-float WAV through
 * bounded Blob slices. Returns null for non-WAV or unsupported layouts so the
 * caller can keep its full-decode fallback.
 */
export async function measureWavSignalFromBlob(
  blob: Blob | null | undefined,
  options?: { chunkBytes?: number },
): Promise<WavSignalSummary | null> {
  const layout = await readWavBlobLayout(blob);
  if (!layout) return null;

  const totalFrames = Math.floor(layout.dataLength / layout.blockAlign);
  if (!(totalFrames > 0)) return null;

  const bytesPerSample = layout.bitsPerSample / 8;
  const requested = Math.max(1, Math.floor(options?.chunkBytes ?? 1024 * 1024));
  const chunkBytes = Math.max(
    layout.blockAlign,
    requested - (requested % layout.blockAlign),
  );
  const totalDataBytes = totalFrames * layout.blockAlign;
  const channelPeaks = new Array<number>(layout.channels).fill(0);
  let bytePosition = 0;
  let peak = 0;
  let energy = 0;
  let count = 0;

  try {
    while (bytePosition < totalDataBytes) {
      const readBytes = Math.min(
        chunkBytes,
        totalDataBytes - bytePosition,
      );
      const part = new Uint8Array(
        await blob
          .slice(
            layout.dataOffset + bytePosition,
            layout.dataOffset + bytePosition + readBytes,
          )
          .arrayBuffer(),
      );
      const framesInChunk = Math.floor(part.byteLength / layout.blockAlign);
      if (framesInChunk <= 0) return null;
      const partView = new DataView(
        part.buffer,
        part.byteOffset,
        framesInChunk * layout.blockAlign,
      );

      for (let frame = 0; frame < framesInChunk; frame++) {
        const frameBase = frame * layout.blockAlign;
        for (let channel = 0; channel < layout.channels; channel++) {
          const sample = wavSampleAt(
            partView,
            frameBase + channel * bytesPerSample,
            layout,
          );
          if (!Number.isFinite(sample)) continue;
          const magnitude = Math.abs(sample);
          if (magnitude > channelPeaks[channel]) channelPeaks[channel] = magnitude;
          if (magnitude > peak) peak = magnitude;
          energy += sample * sample;
          count += 1;
        }
      }

      bytePosition += framesInChunk * layout.blockAlign;
    }
  } catch {
    return null;
  }

  if (!(count > 0)) return null;
  return {
    durationSeconds: totalFrames / layout.sampleRate,
    sampleRate: layout.sampleRate,
    channels: layout.channels,
    peak,
    peakLeft: channelPeaks[0] ?? 0,
    peakRight: channelPeaks[1] ?? channelPeaks[0] ?? 0,
    rms: Math.sqrt(energy / count),
  };
}

/**
 * Measure duration, channel peaks and RMS from a compressed blob by consuming
 * MediaBunny packets one at a time. Only running sums stay in memory; the
 * source is disposed in `finally`. Returns null for unreadable or unsupported
 * blobs so the caller can keep its decode fallback.
 */
export async function measureCompressedSignalFromBlob(
  blob: Blob | null | undefined,
): Promise<WavSignalSummary | null> {
  if (!blob || blob.size === 0) return null;
  let source: Awaited<ReturnType<typeof openCompressedAudioSource>>;
  try {
    source = await openCompressedAudioSource(blob);
  } catch {
    return null;
  }
  if (!source) return null;
  const sampleRate = source.sampleRate;
  const durationSeconds = source.duration;
  if (!(durationSeconds > 0) || !(sampleRate > 0)) {
    source.dispose?.();
    return null;
  }

  const channelPeaks: number[] = [];
  let channels = 0;
  let peak = 0;
  let energy = 0;
  let count = 0;
  let received = false;
  try {
    for await (const item of source.buffers(0, durationSeconds)) {
      const buffer = item.buffer;
      if (!buffer || buffer.numberOfChannels <= 0) continue;
      const bufferChannels = buffer.numberOfChannels;
      channels = Math.max(channels, bufferChannels);
      while (channelPeaks.length < bufferChannels) channelPeaks.push(0);
      const frames = buffer.length || buffer.getChannelData(0)?.length || 0;
      if (!(frames > 0)) continue;
      for (let channel = 0; channel < bufferChannels; channel++) {
        const data = buffer.getChannelData(channel);
        const limit = Math.min(frames, data.length);
        let channelPeak = channelPeaks[channel];
        for (let i = 0; i < limit; i++) {
          const sample = data[i];
          if (!Number.isFinite(sample)) continue;
          const magnitude = sample < 0 ? -sample : sample;
          if (magnitude > channelPeak) channelPeak = magnitude;
          if (magnitude > peak) peak = magnitude;
          energy += sample * sample;
          count += 1;
        }
        channelPeaks[channel] = channelPeak;
      }
      received = true;
    }
  } catch {
    return null;
  } finally {
    source.dispose?.();
  }
  if (!received || !(count > 0)) return null;
  const peakLeft = channelPeaks[0] ?? 0;
  return {
    durationSeconds,
    sampleRate,
    channels: Math.max(1, channels),
    peak,
    peakLeft,
    peakRight: channelPeaks[1] ?? peakLeft,
    rms: Math.sqrt(energy / count),
  };
}

export interface WavPcmFrames {
  left: Float32Array;
  right: Float32Array;
}

export interface WavPcmReader {
  sampleRate: number;
  channels: number;
  totalFrames: number;
  /** Read a frame range; returns null when the Blob cannot supply it. */
  readFrames(startFrame: number, frameCount: number): Promise<WavPcmFrames | null>;
}

/**
 * Open a PCM/IEEE-float WAV for on-demand frame reads. Each read uses bounded
 * Blob slices and allocates only the requested range, so comp rendering never
 * has to hold the full decoded take in memory.
 */
export async function openWavPcmReader(
  blob: Blob | null | undefined,
  options?: { chunkBytes?: number },
): Promise<WavPcmReader | null> {
  const layout = await readWavBlobLayout(blob);
  if (!layout) return null;

  const totalFrames = Math.floor(layout.dataLength / layout.blockAlign);
  if (!(totalFrames > 0)) return null;

  const bytesPerSample = layout.bitsPerSample / 8;
  const requested = Math.max(1, Math.floor(options?.chunkBytes ?? 1024 * 1024));
  const sliceFrames = Math.max(1, Math.floor(requested / layout.blockAlign));
  const sourceBlob = blob as Blob;

  return {
    sampleRate: layout.sampleRate,
    channels: layout.channels,
    totalFrames,
    async readFrames(startFrame, frameCount) {
      const start = Math.max(0, Math.floor(startFrame));
      const frames = Math.max(
        0,
        Math.min(totalFrames, start + Math.floor(frameCount)) - start,
      );
      if (frames <= 0) {
        return { left: new Float32Array(0), right: new Float32Array(0) };
      }

      const left = new Float32Array(frames);
      const right = layout.channels > 1 ? new Float32Array(frames) : null;
      try {
        for (let read = 0; read < frames; read += sliceFrames) {
          const count = Math.min(sliceFrames, frames - read);
          const byteStart =
            layout.dataOffset + (start + read) * layout.blockAlign;
          const part = new Uint8Array(
            await sourceBlob
              .slice(byteStart, byteStart + count * layout.blockAlign)
              .arrayBuffer(),
          );
          const present = Math.floor(part.byteLength / layout.blockAlign);
          if (present <= 0) return null;
          const view = new DataView(
            part.buffer,
            part.byteOffset,
            present * layout.blockAlign,
          );
          for (let frame = 0; frame < present; frame++) {
            const base = frame * layout.blockAlign;
            left[read + frame] = wavSampleAt(view, base, layout);
            if (right) {
              right[read + frame] = wavSampleAt(
                view,
                base + bytesPerSample,
                layout,
              );
            }
          }
          if (present < count) return null;
        }
      } catch {
        return null;
      }
      return { left, right: right ?? left };
    },
  };
}
