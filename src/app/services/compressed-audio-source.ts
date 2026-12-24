/**
 * Lazy reader for compressed audio containers (MP3, Ogg/Vorbis/Opus, FLAC,
 * M4A/AAC). It keeps the Blob as the source and decodes only the requested
 * time range with MediaBunny, so importing a long compressed file does not
 * allocate its full decoded PCM.
 */

export interface CompressedAudioBufferWindow {
  /** Timestamp in seconds relative to the first audio sample. */
  timestamp: number;
  duration: number;
  buffer: AudioBuffer;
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
    const duration = Math.max(0, endTimestamp - firstTimestamp);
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
          firstTimestamp + Math.max(0, startSeconds),
          firstTimestamp + Math.max(0, endSeconds),
          { skipLiveWait: true },
        )) {
          yield {
            timestamp: wrapped.timestamp - firstTimestamp,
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
