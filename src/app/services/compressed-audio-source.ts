/**
 * Lazy reader for compressed audio containers (MP3, Ogg/Vorbis/Opus, FLAC,
 * M4A/AAC). It keeps the Blob as the source and decodes only the requested
 * time range with MediaBunny, so importing a long compressed file does not
 * allocate its full decoded PCM.
 */

export interface CompressedAudioBufferWindow {
  /**
   * Timestamp in seconds on the track's presentation timeline. Audio decoded
   * for encoder priming may keep a negative timestamp; callers trim it.
   */
  timestamp: number;
  duration: number;
  buffer: AudioBuffer;
}

/** LAME stores the decoder delay inside the trailing padding field. */
const MP3_DECODER_DELAY = 529;
const MP3_HEAD_BYTES = 262_144;
const OGG_HEAD_BYTES = 4_096;
const OGG_TAIL_BYTES = 131_072;
const OPUS_SAMPLE_RATE = 48_000;

/**
 * Read the LAME/Lavf encoder delay and padding from a Xing/Info header.
 * Returns the number of trailing padding samples to trim, not counting the
 * decoder delay that LAME includes in the padding field.
 */
export function mp3TrailingTrimSamples(head: Uint8Array): number {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  for (let i = 0; i + 4 <= head.length; i += 1) {
    const id =
      ((head[i] << 24) |
        (head[i + 1] << 16) |
        (head[i + 2] << 8) |
        head[i + 3]) >>>
      0;
    if (id !== 0x58696e67 && id !== 0x496e666f) continue;
    let pos = i + 4;
    if (pos + 4 > head.length) break;
    const flags = view.getUint32(pos, false);
    pos += 4;
    if (flags & 0x1) pos += 4;
    if (flags & 0x2) pos += 4;
    if (flags & 0x4) pos += 100;
    if (flags & 0x8) pos += 4;
    if (pos + 24 > head.length) continue;
    const encoder = String.fromCharCode(
      head[pos],
      head[pos + 1],
      head[pos + 2],
      head[pos + 3],
    );
    if (encoder !== 'LAME' && encoder !== 'Lavf' && encoder !== 'Lavc') {
      continue;
    }
    const padding = ((head[pos + 22] & 0x0f) << 8) | head[pos + 23];
    return Math.max(0, padding - MP3_DECODER_DELAY);
  }
  return 0;
}

/**
 * Read the pre-skip sample count from an OpusHead identification header.
 * Opus granule positions include these samples; playback discards them.
 */
export function oggOpusPreSkip(head: Uint8Array): number | null {
  for (let i = 0; i + 12 <= head.length; i += 1) {
    if (
      head[i] !== 0x4f ||
      head[i + 1] !== 0x70 ||
      head[i + 2] !== 0x75 ||
      head[i + 3] !== 0x73 ||
      head[i + 4] !== 0x48 ||
      head[i + 5] !== 0x65 ||
      head[i + 6] !== 0x61 ||
      head[i + 7] !== 0x64
    ) {
      continue;
    }
    return head[i + 10] | (head[i + 11] << 8);
  }
  return null;
}

/**
 * Read the granule position of the final complete Ogg page. For Ogg Vorbis
 * this is the exact PCM end sample, which can be lower than the last packet's
 * decoded block end. For Ogg Opus it counts 48 kHz samples including pre-skip.
 */
export function oggLastGranule(tail: Uint8Array): number | null {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let i = tail.length - 27; i >= 0; i -= 1) {
    if (
      tail[i] !== 0x4f ||
      tail[i + 1] !== 0x67 ||
      tail[i + 2] !== 0x67 ||
      tail[i + 3] !== 0x53 ||
      tail[i + 4] !== 0
    ) {
      continue;
    }
    const segments = tail[i + 26];
    const headerEnd = i + 27 + segments;
    if (headerEnd > tail.length) continue;
    let bodySize = 0;
    for (let j = 0; j < segments; j += 1) bodySize += tail[i + 27 + j];
    if (headerEnd + bodySize !== tail.length) continue;
    const lo = view.getUint32(i + 6, true);
    const hi = view.getInt32(i + 10, true);
    if (hi < 0 || hi > 0x1fffff) continue;
    return hi * 0x100000000 + lo;
  }
  return null;
}

export interface CompressedAudioSource {
  duration: number;
  sampleRate: number;
  channels: number;
  /** Decode audio samples for [startSeconds, endSeconds) relative to source start. */
  buffers(
    startSeconds: number,
    endSeconds: number,
  ): AsyncIterable<CompressedAudioBufferWindow>;
  dispose(): void;
}

/**
 * Open a compressed audio Blob without reading the whole file. Throws when the
 * container or codec is not supported by MediaBunny in this browser, so the
 * caller can fall back to the existing full decode path.
 */
export async function openCompressedAudioSource(
  blob: Blob,
): Promise<CompressedAudioSource> {
  const { ALL_FORMATS, AudioBufferSink, BlobSource, Input } = await import(
    'mediabunny'
  );
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(blob, { maxCacheSize: 4 * 1024 * 1024 }),
  });
  try {
    if (!(await input.canRead())) {
      throw new Error('Unsupported compressed audio container');
    }
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('No audio track found');
    if (!(await track.canDecode())) {
      throw new Error('Compressed audio codec cannot be decoded');
    }
    const sampleRate = await track.getSampleRate();
    const channels = await track.getNumberOfChannels();
    if (
      !Number.isFinite(sampleRate) ||
      sampleRate <= 0 ||
      !Number.isFinite(channels) ||
      channels <= 0
    ) {
      throw new Error('Invalid audio metadata');
    }
    const firstTimestamp = await input.getFirstTimestamp([track]);
    const endTimestamp =
      (await input.getDurationFromMetadata([track])) ??
      (await input.computeDuration([track]));
    // A negative first timestamp is encoder priming (for example MP3 delay or
    // Vorbis pre-skip). Samples before timestamp 0 are not presented, so the
    // source starts at 0 and callers trim the negative overlap instead of
    // shifting the priming into the first audible samples.
    const timelineStart = Math.max(0, firstTimestamp);
    let trailingTrimSeconds = 0;
    try {
      const codec = await track.getCodec();
      if (codec === 'mp3') {
        const head = new Uint8Array(
          await blob
            .slice(0, Math.min(blob.size, MP3_HEAD_BYTES))
            .arrayBuffer(),
        );
        trailingTrimSeconds =
          mp3TrailingTrimSamples(head) / sampleRate;
      } else if (codec === 'vorbis' || codec === 'opus') {
        const tailSize = Math.min(blob.size, OGG_TAIL_BYTES);
        const tail = new Uint8Array(
          await blob.slice(blob.size - tailSize).arrayBuffer(),
        );
        const granule = oggLastGranule(tail);
        if (granule !== null) {
          let endSeconds: number;
          if (codec === 'opus') {
            const head = new Uint8Array(
              await blob
                .slice(0, Math.min(blob.size, OGG_HEAD_BYTES))
                .arrayBuffer(),
            );
            const preSkip = oggOpusPreSkip(head) ?? 0;
            endSeconds =
              Math.max(0, granule - preSkip) / OPUS_SAMPLE_RATE;
          } else {
            endSeconds = granule / sampleRate;
          }
          trailingTrimSeconds = Math.max(
            0,
            endTimestamp - timelineStart - endSeconds,
          );
        }
      }
    } catch {
      trailingTrimSeconds = 0;
    }
    const duration = Math.max(
      0,
      endTimestamp - timelineStart - trailingTrimSeconds,
    );
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error('Compressed audio has no duration');
    }
    const sink = new AudioBufferSink(track);
    return {
      duration,
      sampleRate,
      channels,
      async *buffers(startSeconds, endSeconds) {
        for await (const wrapped of sink.buffers(
          timelineStart + Math.max(0, startSeconds),
          timelineStart + Math.max(0, endSeconds),
          { skipLiveWait: true },
        )) {
          yield {
            timestamp: wrapped.timestamp - timelineStart,
            duration: wrapped.duration,
            buffer: wrapped.buffer,
          };
        }
      },
      dispose() {
        input.dispose();
      },
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}
