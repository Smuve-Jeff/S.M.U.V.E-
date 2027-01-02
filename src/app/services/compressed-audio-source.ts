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
    const duration = Math.max(0, endTimestamp - timelineStart);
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
