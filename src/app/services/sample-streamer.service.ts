import { Injectable } from '@angular/core';
import type { CompressedAudioSource } from './compressed-audio-source';
import {
  openAiffPcmReader,
  parseAiffHeader,
  readAiffSample,
  type AiffFormatInfo,
} from './aiff-format.util';
import { openWavPcmReader } from '../studio/waveform-peaks';
import type {
  AuxAudioContextService,
  AuxContextLease,
} from './aux-audio-context.service';

export interface SampleStreamerOptions {
  maxResidentSeconds?: number;
  /** Short-sample threshold: files shorter than this are fully decoded and cached (worklet sampler path). */
  shortSampleThresholdSeconds?: number;
  /** Called when the resident window changes; the new buffer may be used by the worklet. */
  onResidentChange?: (buffer: AudioBuffer | null, duration: number) => void;
  /** Injectable opener for tests; defaults to the MediaBunny reader. */
  compressedSourceLoader?: (blob: Blob) => Promise<CompressedAudioSource>;
  /** Shared context policy; falls back to one owned playback context when absent. */
  auxAudio?: Pick<AuxAudioContextService, 'acquireContext' | 'releaseContext'>;
}

interface CompressedStreamState {
  source: CompressedAudioSource;
  totalFrames: number;
  windowFrames: number;
  /** Bounded decoded-window cache: window 0 stays pinned plus the latest window. */
  cache: Map<number, AudioBuffer>;
  pending: Map<number, Promise<AudioBuffer | null>>;
}

interface PcmBlobReader {
  sampleRate: number;
  channels: number;
  totalFrames: number;
  readFrames(
    startFrame: number,
    frameCount: number,
  ): Promise<{ left: Float32Array; right: Float32Array } | null>;
}

interface PcmBlobStreamState {
  reader: PcmBlobReader;
  totalFrames: number;
  windowFrames: number;
  /** Bounded decoded-window cache: window 0 stays pinned plus the latest window. */
  cache: Map<number, AudioBuffer>;
  pending: Map<number, Promise<AudioBuffer | null>>;
}

/** A slice of decoded PCM, always resident in the preview buffer. */
export interface ResidentSlice {
  left: Float32Array;
  right: Float32Array;
  startFrame: number;
  endFrame: number;
  duration: number;
}

/** Set of ids of slices that are no longer needed and can be garbage‑collected. */
export type SliceId = string;

/** The current playback position, in frames within the source audio. */
export type PlayheadFrame = number;

/** Token so we can re‑decode from the original source after a tab discard. */
export type SourceToken = number;

/**
 * SampleStreamer for long imports.
 *
 * Why this exists: a 5-minute 48 kHz stereo stem decodes to ~115 MB of PCM, and a 12-track arrangement of imported stems is ~1.4 GB — far past what a mobile WebView heap survives.
 *
 * Strategy: keep the raw ArrayBuffer/Blob URL (never decode to AudioBuffer upfront). When playback is needed, use an AudioBufferSourceNode with .start and .duration to serve windowed slices. Cache a bounded amount of decoded AudioBuffer (the "preview window") so the playhead always has audio ready. For short one-shots below the threshold, decode fully and use the worklet sampler as before.
 *
 * Invariants: the resident window is always bounded by MAX_RESIDENT_SECONDS of decoded PCM (≈ 115 MB / 5 min at 48 kHz stereo). The source buffer is the original file; we never hold two copies of the full take. When the playhead moves, we unlink the oldest cached slice and decode the next one. If the store is cleared (e.g. tab discard), we re‑decode from the original Blob URL — this is safe because the URL points to the original file on disk.
 */
@Injectable({ providedIn: 'root' })
export class SampleStreamer {
  private readonly maxResidentSeconds: number;
  private readonly shortSampleThresholdSeconds: number;

  private readonly onResidentChange?: ((buffer: AudioBuffer | null, duration: number) => void) | null;
  private readonly compressedSourceLoader?: (blob: Blob) => Promise<CompressedAudioSource>;
  private readonly auxAudio?: Pick<AuxAudioContextService, 'acquireContext' | 'releaseContext'>;

  /** Raw source — never decoded to AudioBuffer upfront. */
  private sourceUrl: string | null = null;
  private sourceArrayBuffer: ArrayBuffer | null = null;
  private compressed: CompressedStreamState | null = null;
  private pcmBlob: PcmBlobStreamState | null = null;
  private sourceSampleRate = 48000;
  private sourceChannels = 2;
  private wavPcm: {
    dataOffset: number;
    dataLength: number;
    blockAlign: number;
    bitsPerSample: number;
    format: number;
  } | null = null;
  private aiffPcm: AiffFormatInfo | null = null;
  private residentStartFrame = 0;

  /** Playback-hinted context for the rare fallback chunk decode. */
  private decodeContext: AudioContext | null = null;
  /** Borrowed lease from AuxAudioContextService; only owned leases are closed. */
  private decodeLease: AuxContextLease | null = null;

  /** Cached decoded AudioBuffer — the current preview window. */
  private residentBuffer: AudioBuffer | null = null;
  private residentDuration = 0;
  /** One bounded decoded window reused across block reads during a save. */
  private captureWindow: {
    token: number;
    startFrame: number;
    channels: Float32Array[];
  } | null = null;

  /** Position of the playhead in frames within the source. */
  private playheadFrame = 0;

  /** Token so we can re-decode from the original source after a tab discard. */
  private sourceToken = 0;

  /** Set of ids of slices that are no longer needed and can be garbage‑collected. */
  private expiredSliceIds: Set<string> = new Set();

  constructor(options: SampleStreamerOptions = {}) {
    this.maxResidentSeconds = options.maxResidentSeconds ?? 30;
    this.shortSampleThresholdSeconds = options.shortSampleThresholdSeconds ?? 10;
    this.onResidentChange = options.onResidentChange ?? null;
    this.compressedSourceLoader = options.compressedSourceLoader;
    this.auxAudio = options.auxAudio;
  }

  /** Attach a source — the raw file URL or ArrayBuffer. This does NOT decode the full file; it just stores the reference. */
  attachSource(url: string, arrayBuffer: ArrayBuffer, sampleRate: number, channels: number): void {
    this.disposeCompressed();
    this.sourceUrl = url;
    this.sourceArrayBuffer = arrayBuffer;
    this.sourceSampleRate = sampleRate;
    this.sourceChannels = channels;
    this.wavPcm = null;
    this.aiffPcm = null;
    this.residentStartFrame = 0;
    this.sourceToken++;
    // Invalidate any stale resident window.
    this.residentBuffer = null;
    this.residentDuration = 0;
    this.playheadFrame = 0;
    this.expiredSliceIds.clear();
    if (this.onResidentChange) {
      this.onResidentChange(null, 0);
    }
  }

  /**
   * Attach an uncompressed WAV from its Blob and decode only the first bounded
   * window. Header and PCM reads use Blob slices, so the full file bytes never
   * have to be copied into an ArrayBuffer. Returns false for non-WAV,
   * unsupported layouts, or Blobs without slice readers.
   */
  attachWavBlobSource(url: string, blob: Blob): Promise<boolean> {
    return this.attachPcmBlobSource(url, blob, (source) =>
      openWavPcmReader(source),
    );
  }

  /**
   * Attach an uncompressed AIFF/AIFF-C Blob and decode only bounded windows.
   * Compressed AIFF-C codecs, malformed files and >2-channel layouts return
   * false so the caller can keep its full-byte attach fallback.
   */
  attachAiffBlobSource(url: string, blob: Blob): Promise<boolean> {
    return this.attachPcmBlobSource(url, blob, (source) =>
      openAiffPcmReader(source),
    );
  }

  private async attachPcmBlobSource(
    url: string,
    blob: Blob,
    openReader: (blob: Blob) => Promise<PcmBlobReader | null>,
  ): Promise<boolean> {
    this.disposeCompressed();
    this.sourceArrayBuffer = null;
    this.sourceUrl = null;
    this.wavPcm = null;
    this.aiffPcm = null;
    this.residentBuffer = null;
    this.residentDuration = 0;
    this.residentStartFrame = 0;
    this.playheadFrame = 0;
    this.expiredSliceIds.clear();
    this.onResidentChange?.(null, 0);
    this.sourceToken++;
    const token = this.sourceToken;
    try {
      const reader = await openReader(blob);
      if (!reader || reader.channels > 2) return false;
      if (token !== this.sourceToken) return false;
      const totalFrames = reader.totalFrames;
      const windowFrames = Math.max(
        1,
        Math.floor(this.maxResidentSeconds * reader.sampleRate),
      );
      this.sourceUrl = url;
      this.sourceSampleRate = reader.sampleRate;
      this.sourceChannels = reader.channels;
      this.pcmBlob = {
        reader,
        totalFrames,
        windowFrames,
        cache: new Map(),
        pending: new Map(),
      };
      const initial = await this.prepareWindowAt(0);
      if (!initial || token !== this.sourceToken) {
        if (token === this.sourceToken) this.disposeCompressed();
        return false;
      }
      this.onResidentChange?.(initial, this.getDuration());
      return true;
    } catch {
      if (token === this.sourceToken) this.disposeCompressed();
      return false;
    }
  }

  /** Attach an uncompressed PCM/IEEE-float WAV without decoding the whole file. */
  attachWavSource(url: string, arrayBuffer: ArrayBuffer): boolean {
    if (arrayBuffer.byteLength < 12) return false;
    const view = new DataView(arrayBuffer);
    const readTag = (offset: number) => String.fromCharCode(
      view.getUint8(offset), view.getUint8(offset + 1),
      view.getUint8(offset + 2), view.getUint8(offset + 3),
    );
    if (readTag(0) !== 'RIFF' || readTag(8) !== 'WAVE') return false;

    let format = 0;
    let channels = 0;
    let sampleRate = 0;
    let blockAlign = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataLength = 0;
    for (let offset = 12; offset + 8 <= arrayBuffer.byteLength;) {
      const tag = readTag(offset);
      const size = view.getUint32(offset + 4, true);
      const body = offset + 8;
      if (body + size > arrayBuffer.byteLength) return false;
      if (tag === 'fmt ' && size >= 16) {
        format = view.getUint16(body, true);
        channels = view.getUint16(body + 2, true);
        sampleRate = view.getUint32(body + 4, true);
        blockAlign = view.getUint16(body + 12, true);
        bitsPerSample = view.getUint16(body + 14, true);
      } else if (tag === 'data') {
        dataOffset = body;
        dataLength = size;
      }
      offset = body + size + (size & 1);
    }

    const supportedBits = [8, 16, 24, 32].includes(bitsPerSample);
    if (
      ![1, 3].includes(format) || !channels || !sampleRate || !blockAlign ||
      dataOffset < 0 || !supportedBits || (format === 3 && bitsPerSample !== 32) ||
      blockAlign < channels * bitsPerSample / 8
    ) return false;

    this.disposeCompressed();
    this.sourceUrl = url;
    this.sourceArrayBuffer = arrayBuffer;
    this.sourceSampleRate = sampleRate;
    this.sourceChannels = channels;
    this.wavPcm = { dataOffset, dataLength, blockAlign, bitsPerSample, format };
    this.aiffPcm = null;
    this.sourceToken++;
    this.residentBuffer = null;
    this.residentDuration = 0;
    this.residentStartFrame = 0;
    this.playheadFrame = 0;
    this.expiredSliceIds.clear();
    this.onResidentChange?.(null, 0);
    return true;
  }

  /** Attach an uncompressed AIFF/AIFF-C file without decoding its PCM. */
  attachAiffSource(url: string, arrayBuffer: ArrayBuffer): boolean {
    const info = parseAiffHeader(arrayBuffer);
    if (!info) return false;
    this.disposeCompressed();
    this.sourceUrl = url;
    this.sourceArrayBuffer = arrayBuffer;
    this.sourceSampleRate = info.sampleRate;
    this.sourceChannels = info.channels;
    this.wavPcm = null;
    this.aiffPcm = info;
    this.sourceToken++;
    this.residentBuffer = null;
    this.residentDuration = 0;
    this.residentStartFrame = 0;
    this.playheadFrame = 0;
    this.expiredSliceIds.clear();
    this.onResidentChange?.(null, 0);
    return true;
  }

  /**
   * Attach a compressed file (MP3/Ogg/FLAC/M4A) and decode its first bounded
   * window. The rest of the file stays in the Blob and is decoded per window.
   * Returns false when the browser cannot decode the container or codec.
   */
  async attachCompressedSource(url: string, blob: Blob): Promise<boolean> {
    this.disposeCompressed();
    this.sourceArrayBuffer = null;
    this.wavPcm = null;
    this.aiffPcm = null;
    this.sourceUrl = url;
    this.sourceToken++;
    const token = this.sourceToken;
    try {
      const loader =
        this.compressedSourceLoader ??
        (await import('./compressed-audio-source')).openCompressedAudioSource;
      const source = await loader(blob);
      if (token !== this.sourceToken) {
        source.dispose();
        return false;
      }
      const totalFrames = Math.max(
        1,
        Math.round(source.duration * source.sampleRate),
      );
      const windowFrames = Math.max(
        1,
        Math.floor(this.maxResidentSeconds * source.sampleRate),
      );
      this.sourceSampleRate = source.sampleRate;
      this.sourceChannels = source.channels;
      this.compressed = {
        source,
        totalFrames,
        windowFrames,
        cache: new Map(),
        pending: new Map(),
      };
      this.residentBuffer = null;
      this.residentDuration = 0;
      this.residentStartFrame = 0;
      this.playheadFrame = 0;
      this.expiredSliceIds.clear();
      const initial = await this.prepareWindowAt(0);
      if (!initial || token !== this.sourceToken) {
        this.disposeCompressed();
        return false;
      }
      this.onResidentChange?.(initial, this.getDuration());
      return true;
    } catch {
      if (token === this.sourceToken) this.disposeCompressed();
      return false;
    }
  }

  /** True when windows decode asynchronously (compressed or Blob-backed WAV). */
  isAsyncWindowed(): boolean {
    return this.compressed !== null || this.pcmBlob !== null;
  }

  /**
   * Decode and make resident the window containing `frame`. Compressed and
   * Blob-backed WAV/AIFF sources decode only that bounded window; in-memory
   * WAV/raw sources stay synchronous.
   */
  async prepareWindowAt(frame: number): Promise<AudioBuffer | null> {
    const pcmState = this.pcmBlob;
    if (pcmState) {
      const clamped = Math.max(
        0,
        Math.min(Math.round(frame), pcmState.totalFrames),
      );
      const startFrame =
        Math.floor(clamped / pcmState.windowFrames) * pcmState.windowFrames;
      let buffer = pcmState.cache.get(startFrame) ?? null;
      if (!buffer) buffer = await this.decodePcmBlobWindow(startFrame);
      if (!buffer || this.pcmBlob !== pcmState) return null;
      this.playheadFrame = clamped;
      this.residentBuffer = buffer;
      this.residentStartFrame = startFrame;
      this.residentDuration = buffer.duration;
      return buffer;
    }
    const state = this.compressed;
    if (!state) return null;
    const clamped = Math.max(
      0,
      Math.min(Math.round(frame), state.totalFrames),
    );
    const startFrame =
      Math.floor(clamped / state.windowFrames) * state.windowFrames;
    let buffer = state.cache.get(startFrame) ?? null;
    if (!buffer) buffer = await this.decodeCompressedWindow(startFrame);
    if (!buffer || this.compressed !== state) return null;
    this.playheadFrame = clamped;
    this.residentBuffer = buffer;
    this.residentStartFrame = startFrame;
    this.residentDuration = buffer.duration;
    return buffer;
  }

  private async decodeCompressedWindow(
    startFrame: number,
  ): Promise<AudioBuffer | null> {
    const state = this.compressed;
    if (!state) return null;
    const pending = state.pending.get(startFrame);
    if (pending) return pending;
    const token = this.sourceToken;
    const endFrame = Math.min(state.totalFrames, startFrame + state.windowFrames);
    const frameCount = Math.max(0, endFrame - startFrame);
    if (!frameCount) return null;
    const decode = (async () => {
      const channels = Math.max(1, state.source.channels);
      const data = Array.from({ length: channels }, () => new Float32Array(frameCount));
      const sampleRate = state.source.sampleRate;
      const startSeconds = startFrame / sampleRate;
      const endSeconds = endFrame / sampleRate;
      let received = false;
      for await (const item of state.source.buffers(startSeconds, endSeconds)) {
        if (token !== this.sourceToken || this.compressed !== state) return null;
        const itemBuffer = item.buffer;
        const itemRate = itemBuffer.sampleRate || sampleRate;
        const offset = Math.round((item.timestamp - startSeconds) * itemRate);
        const itemChannels = Math.max(1, itemBuffer.numberOfChannels);
        let copied = false;
        for (let ch = 0; ch < channels; ch++) {
          const sourceChannel = itemBuffer.getChannelData(Math.min(ch, itemChannels - 1));
          const outStart = Math.max(0, offset);
          const sourceStart = Math.max(0, -offset);
          const count = Math.min(
            sourceChannel.length - sourceStart,
            frameCount - outStart,
          );
          if (count > 0) {
            data[ch].set(
              sourceChannel.subarray(sourceStart, sourceStart + count),
              outStart,
            );
            copied = true;
          }
        }
        if (copied) received = true;
      }
      if (!received || token !== this.sourceToken || this.compressed !== state) {
        return null;
      }
      const built = this.createAudioBuffer(data, sampleRate);
      if (!built) return null;
      state.cache.set(startFrame, built);
      // Keep at most two bounded windows: the initial window stays pinned so a
      // transport restart at bar 1 starts immediately; the latest window serves
      // the current playhead.
      while (state.cache.size > 2) {
        let removed = false;
        for (const key of state.cache.keys()) {
          if (key !== startFrame && key !== 0) {
            state.cache.delete(key);
            removed = true;
            break;
          }
        }
        if (!removed) break;
      }
      return built;
    })();
    state.pending.set(startFrame, decode);
    try {
      return await decode;
    } finally {
      if (state.pending.get(startFrame) === decode) {
        state.pending.delete(startFrame);
      }
    }
  }

  private async decodePcmBlobWindow(
    startFrame: number,
  ): Promise<AudioBuffer | null> {
    const state = this.pcmBlob;
    if (!state) return null;
    const pending = state.pending.get(startFrame);
    if (pending) return pending;
    const token = this.sourceToken;
    const endFrame = Math.min(state.totalFrames, startFrame + state.windowFrames);
    const frameCount = Math.max(0, endFrame - startFrame);
    if (!frameCount) return null;
    const decode = (async () => {
      const frames = await state.reader.readFrames(startFrame, frameCount);
      if (!frames || token !== this.sourceToken || this.pcmBlob !== state) {
        return null;
      }
      const data = this.sourceChannels > 1
        ? [frames.left, frames.right]
        : [frames.left];
      const built = this.createAudioBuffer(data, this.sourceSampleRate);
      if (!built) return null;
      state.cache.set(startFrame, built);
      while (state.cache.size > 2) {
        let removed = false;
        for (const key of state.cache.keys()) {
          if (key !== startFrame && key !== 0) {
            state.cache.delete(key);
            removed = true;
            break;
          }
        }
        if (!removed) break;
      }
      return built;
    })();
    state.pending.set(startFrame, decode);
    try {
      return await decode;
    } finally {
      if (state.pending.get(startFrame) === decode) {
        state.pending.delete(startFrame);
      }
    }
  }

  private disposeCompressed(): void {
    if (this.compressed) {
      this.compressed.source.dispose();
      this.compressed = null;
    }
    this.pcmBlob = null;
    this.captureWindow = null;
    this.sourceToken++;
  }

  /** Detach the current source (e.g. tab discard, new import). */
  detachSource(): void {
    this.disposeCompressed();
    this.sourceUrl = null;
    this.sourceArrayBuffer = null;
    this.wavPcm = null;
    this.aiffPcm = null;
    this.residentBuffer = null;
    this.residentDuration = 0;
    this.residentStartFrame = 0;
    this.playheadFrame = 0;
    this.expiredSliceIds.clear();
    if (this.onResidentChange) {
      this.onResidentChange(null, 0);
    }
  }

  /** Get the current resident AudioBuffer (the preview window centred on the playhead), or null if no source is attached or the window is empty. */
  getResidentBuffer(): AudioBuffer | null {
    return this.residentBuffer;
  }

  /**
   * Read the whole source as one AudioBuffer for project persistence. Short
   * files return the resident window without decoding; longer compressed
   * files decode every packet once. Returns null when no source is attached.
   */
  async captureFullBuffer(): Promise<AudioBuffer | null> {
    const resident = this.residentBuffer;
    const fullDuration = this.getDuration();
    if (
      resident &&
      fullDuration > 0 &&
      this.residentStartFrame === 0 &&
      Math.abs(resident.duration - fullDuration) <= 0.02
    ) {
      return resident;
    }
    const pcmBlobState = this.pcmBlob;
    if (pcmBlobState) {
      const token = this.sourceToken;
      const frames = await pcmBlobState.reader.readFrames(
        0,
        pcmBlobState.totalFrames,
      );
      if (!frames || token !== this.sourceToken || this.pcmBlob !== pcmBlobState) {
        return null;
      }
      const data = this.sourceChannels > 1
        ? [frames.left, frames.right]
        : [frames.left];
      return this.createAudioBuffer(data, this.sourceSampleRate);
    }
    const state = this.compressed;
    if (state) {
      const token = this.sourceToken;
      const sampleRate = state.source.sampleRate;
      const frameCount = state.totalFrames;
      const channels = Math.max(1, state.source.channels);
      const data = Array.from({ length: channels }, () => new Float32Array(frameCount));
      let received = false;
      for await (const item of state.source.buffers(0, frameCount / sampleRate)) {
        if (token !== this.sourceToken || this.compressed !== state) return null;
        const itemBuffer = item.buffer;
        const itemRate = itemBuffer.sampleRate || sampleRate;
        const offset = Math.round(item.timestamp * itemRate);
        const itemChannels = Math.max(1, itemBuffer.numberOfChannels);
        let copied = false;
        for (let ch = 0; ch < channels; ch++) {
          const sourceChannel = itemBuffer.getChannelData(Math.min(ch, itemChannels - 1));
          const outStart = Math.max(0, offset);
          const sourceStart = Math.max(0, -offset);
          const count = Math.min(
            sourceChannel.length - sourceStart,
            frameCount - outStart,
          );
          if (count > 0) {
            data[ch].set(
              sourceChannel.subarray(sourceStart, sourceStart + count),
              outStart,
            );
            copied = true;
          }
        }
        if (copied) received = true;
      }
      if (!received || token !== this.sourceToken) return null;
      return this.createAudioBuffer(data, sampleRate);
    }
    const totalFrames = this.getTotalFrames();
    if (this.sourceArrayBuffer && totalFrames > 0) {
      if (this.wavPcm) return this.buildWavWindowBuffer(0, totalFrames);
      if (this.aiffPcm) return this.buildAiffWindowBuffer(0, totalFrames);
      const pcm = this.buildPcmWindowBuffer(0, totalFrames);
      if (pcm) return pcm;
      const ctx = this.chunkDecodeContext();
      if (ctx) {
        try {
          return await ctx.decodeAudioData(this.sourceArrayBuffer.slice(0));
        } catch {
          // Fall back to the resident window below.
        }
      }
    }
    return resident ?? null;
  }

  /** Exact number of frames in the attached source. */
  getFrameCount(): number {
    return this.getTotalFrames();
  }

  /**
   * Read one bounded frame range directly as Float32 channels, without
   * building an AudioBuffer. Durable saves call this block by block so a long
   * streamed take is never copied into one full PCM buffer first.
   */
  async readPcmBlock(
    startFrame: number,
    frameCount: number,
  ): Promise<Float32Array[] | null> {
    const totalFrames = this.getTotalFrames();
    const requested = Math.floor(Number(frameCount));
    if (!(totalFrames > 0) || !(requested > 0)) return null;
    const start = Math.max(0, Math.min(totalFrames, Math.floor(Number(startFrame) || 0)));
    const end = Math.min(totalFrames, start + requested);
    const count = end - start;
    if (count <= 0) return null;
    const channels = Math.max(1, this.sourceChannels || 1);

    const pcmState = this.pcmBlob;
    if (pcmState) {
      const token = this.sourceToken;
      const frames = await pcmState.reader.readFrames(start, count);
      if (!frames || token !== this.sourceToken || this.pcmBlob !== pcmState) {
        return null;
      }
      return channels > 1 ? [frames.left, frames.right] : [frames.left];
    }

    const state = this.compressed;
    if (state) {
      const token = this.sourceToken;
      const outChannels = Math.max(1, this.sourceChannels || 1);
      const data = Array.from(
        { length: outChannels },
        () => new Float32Array(count),
      );
      const windowFrames = Math.max(1, state.windowFrames);
      let position = start;
      let received = false;
      while (position < end) {
        if (token !== this.sourceToken || this.compressed !== state) return null;
        const windowStart = Math.floor(position / windowFrames) * windowFrames;
        let window = this.captureWindow;
        if (
          !window ||
          window.token !== token ||
          window.startFrame !== windowStart
        ) {
          const decoded = await this.decodeCompressedCaptureWindow(
            state,
            windowStart,
          );
          if (!decoded) return null;
          if (token !== this.sourceToken || this.compressed !== state) {
            return null;
          }
          window = { token, startFrame: windowStart, channels: decoded };
          this.captureWindow = window;
        }
        const localStart = position - windowStart;
        const available = Math.min(
          window.channels[0].length - localStart,
          end - position,
        );
        if (!(available > 0)) return null;
        for (let ch = 0; ch < outChannels; ch++) {
          data[ch].set(
            window.channels[ch].subarray(localStart, localStart + available),
            position - start,
          );
        }
        position += available;
        received = true;
      }
      return received ? data : null;
    }

    if (!this.sourceArrayBuffer) return null;
    if (this.wavPcm) return this.readWavWindow(start, end);
    if (this.aiffPcm) return this.readAiffWindow(start, end);
    const pcm = new Float32Array(this.sourceArrayBuffer);
    const channelsInPcm = Math.floor(pcm.length / Math.max(1, totalFrames));
    if (channelsInPcm <= 0) return null;
    const out = Array.from({ length: channels }, () => new Float32Array(count));
    for (let ch = 0; ch < channels; ch++) {
      const sourceChannel = Math.min(ch, channelsInPcm - 1);
      out[ch].set(
        pcm.subarray(sourceChannel * totalFrames + start, sourceChannel * totalFrames + end),
      );
    }
    return out;
  }

  /** Decode one bounded compressed window and keep it as Float32 channels. */
  private async decodeCompressedCaptureWindow(
    state: CompressedStreamState,
    startFrame: number,
  ): Promise<Float32Array[] | null> {
    const token = this.sourceToken;
    const sampleRate = state.source.sampleRate || this.sourceSampleRate;
    const endFrame = Math.min(
      state.totalFrames,
      startFrame + state.windowFrames,
    );
    const frameCount = endFrame - startFrame;
    if (!(frameCount > 0)) return null;
    const channels = Math.max(1, this.sourceChannels || 1);
    const data = Array.from(
      { length: channels },
      () => new Float32Array(frameCount),
    );
    const startSeconds = startFrame / sampleRate;
    const endSeconds = endFrame / sampleRate;
    let received = false;
    for await (const item of state.source.buffers(startSeconds, endSeconds)) {
      if (token !== this.sourceToken || this.compressed !== state) return null;
      const itemBuffer = item.buffer;
      const itemRate = itemBuffer.sampleRate || sampleRate;
      const offset = Math.round((item.timestamp - startSeconds) * itemRate);
      const itemChannels = Math.max(1, itemBuffer.numberOfChannels);
      let copied = false;
      for (let ch = 0; ch < channels; ch++) {
        const sourceChannel = itemBuffer.getChannelData(
          Math.min(ch, itemChannels - 1),
        );
        const outStart = Math.max(0, offset);
        const sourceStart = Math.max(0, -offset);
        const n = Math.min(
          sourceChannel.length - sourceStart,
          frameCount - outStart,
        );
        if (n > 0) {
          data[ch].set(
            sourceChannel.subarray(sourceStart, sourceStart + n),
            outStart,
          );
          copied = true;
        }
      }
      if (copied) received = true;
    }
    return received ? data : null;
  }

  /** Get the total duration of the source in seconds. Returns 0 if no source. */
  getDuration(): number {
    if (
      (!this.sourceArrayBuffer && !this.compressed && !this.pcmBlob) ||
      !this.sourceSampleRate
    ) {
      return 0;
    }
    return this.getTotalFrames() / this.sourceSampleRate;
  }

  /** Source seconds remaining from an absolute playhead position. */
  getRemainingSecondsFrom(playheadSeconds: number): number {
    return Math.max(0, this.getDuration() - Math.max(0, playheadSeconds));
  }

  /** Offset within the current resident window corresponding to the playhead. */
  getResidentOffsetSeconds(): number {
    return Math.max(0, (this.playheadFrame - this.residentStartFrame) / this.sourceSampleRate);
  }

  getResidentStartSeconds(): number {
    return this.residentStartFrame / this.sourceSampleRate;
  }

  getSampleRate(): number {
    return this.sourceSampleRate;
  }

  getChannelCount(): number {
    return this.sourceChannels;
  }

  /** Usable source seconds remaining from the playhead in the resident window. */
  getResidentRemainingSeconds(): number {
    return Math.max(0, this.residentDuration - this.getResidentOffsetSeconds());
  }

  private getTotalFrames(): number {
    if (this.pcmBlob) return this.pcmBlob.totalFrames;
    if (this.compressed) return this.compressed.totalFrames;
    if (!this.sourceArrayBuffer) return 0;
    if (this.wavPcm) return Math.floor(this.wavPcm.dataLength / this.wavPcm.blockAlign);
    if (this.aiffPcm) return this.aiffPcm.frameCount;
    const bytesPerFrame = Math.max(4, this.sourceChannels * 4);
    return Math.floor(this.sourceArrayBuffer.byteLength / bytesPerFrame);
  }

  private createAudioBuffer(channels: Float32Array[], sampleRate: number): AudioBuffer | null {
    const length = channels[0]?.length ?? 0;
    if (!length) return null;
    const AudioBufferCtor: typeof AudioBuffer | undefined = (globalThis as any).AudioBuffer;
    if (typeof AudioBufferCtor === 'function') {
      try {
        const buffer = new AudioBufferCtor({ numberOfChannels: channels.length, length, sampleRate });
        channels.forEach((data, index) => buffer.getChannelData(index).set(data));
        return buffer;
      } catch {
        // Unit tests and older hosts can use the AudioBuffer-shaped fallback.
      }
    }
    return {
      sampleRate,
      length,
      duration: length / sampleRate,
      numberOfChannels: channels.length,
      getChannelData: (channel: number) => channels[Math.max(0, Math.min(channel, channels.length - 1))],
      copyFromChannel: () => {},
      copyToChannel: () => {},
    } as unknown as AudioBuffer;
  }

  private buildWavWindowBuffer(startFrame: number, endFrame: number): AudioBuffer | null {
    const out = this.readWavWindow(startFrame, endFrame);
    return out ? this.createAudioBuffer(out, this.sourceSampleRate) : null;
  }

  private readWavWindow(startFrame: number, endFrame: number): Float32Array[] | null {
    const wav = this.wavPcm;
    const source = this.sourceArrayBuffer;
    if (!wav || !source) return null;
    const totalFrames = this.getTotalFrames();
    const start = Math.max(0, Math.min(startFrame, totalFrames));
    const end = Math.max(start, Math.min(endFrame, totalFrames));
    const frameCount = end - start;
    if (!frameCount) return null;
    const view = new DataView(source);
    const out = Array.from({ length: this.sourceChannels }, () => new Float32Array(frameCount));
    const bytesPerSample = wav.bitsPerSample / 8;
    const baseOffset = wav.dataOffset + start * wav.blockAlign;
    for (let frame = 0; frame < frameCount; frame++) {
      for (let channel = 0; channel < this.sourceChannels; channel++) {
        const offset = baseOffset + frame * wav.blockAlign + channel * bytesPerSample;
        let sample: number;
        if (wav.format === 3) {
          sample = view.getFloat32(offset, true);
        } else if (wav.bitsPerSample === 8) {
          sample = (view.getUint8(offset) - 128) / 128;
        } else if (wav.bitsPerSample === 16) {
          sample = view.getInt16(offset, true) / 32768;
        } else if (wav.bitsPerSample === 24) {
          let value = view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
          if (value & 0x800000) value |= 0xff000000;
          sample = value / 8388608;
        } else {
          sample = view.getInt32(offset, true) / 2147483648;
        }
        out[channel][frame] = Number.isFinite(sample) ? sample : 0;
      }
    }
    return out;
  }

  private buildAiffWindowBuffer(startFrame: number, endFrame: number): AudioBuffer | null {
    const out = this.readAiffWindow(startFrame, endFrame);
    return out ? this.createAudioBuffer(out, this.sourceSampleRate) : null;
  }

  private readAiffWindow(startFrame: number, endFrame: number): Float32Array[] | null {
    const aiff = this.aiffPcm;
    const source = this.sourceArrayBuffer;
    if (!aiff || !source) return null;
    const totalFrames = this.getTotalFrames();
    const start = Math.max(0, Math.min(startFrame, totalFrames));
    const end = Math.max(start, Math.min(endFrame, totalFrames));
    const frameCount = end - start;
    if (!frameCount) return null;
    const view = new DataView(source);
    const out = Array.from({ length: this.sourceChannels }, () => new Float32Array(frameCount));
    const bytesPerSample = aiff.bitsPerSample / 8;
    const baseOffset = aiff.dataOffset + start * aiff.blockAlign;
    for (let frame = 0; frame < frameCount; frame++) {
      for (let channel = 0; channel < this.sourceChannels; channel++) {
        const offset = baseOffset + frame * aiff.blockAlign + channel * bytesPerSample;
        out[channel][frame] = readAiffSample(view, offset, aiff);
      }
    }
    return out;
  }

  private buildPcmWindowBuffer(startFrame: number, endFrame: number): AudioBuffer | null {
    if (this.compressed) return null;
    if (!this.sourceArrayBuffer || this.sourceArrayBuffer.byteLength < 4) return null;
    if (this.wavPcm) return this.buildWavWindowBuffer(startFrame, endFrame);
    if (this.aiffPcm) return this.buildAiffWindowBuffer(startFrame, endFrame);
    // Detect compressed containers; these must never be treated as raw PCM.
    const magic = new Uint8Array(this.sourceArrayBuffer, 0, Math.min(4, this.sourceArrayBuffer.byteLength));
    const tag = String.fromCharCode(...magic);
    if (tag === 'RIFF' || tag === 'FORM' || tag === 'OggS' || tag === 'fLaC' || tag === 'ID3\u0003' || tag.startsWith('ID3')) {
      return null;
    }
    const totalFrames = this.getTotalFrames();
    const clampedStart = Math.max(0, Math.min(startFrame, totalFrames));
    const clampedEnd = Math.max(clampedStart, Math.min(endFrame, totalFrames));
    const frameCount = Math.max(1, clampedEnd - clampedStart);
    const channels = Math.max(1, this.sourceChannels || 1);
    const sampleRate = this.sourceSampleRate || 48000;
    const pcm = new Float32Array(this.sourceArrayBuffer);

    const AudioBufferCtor: typeof AudioBuffer | undefined = (globalThis as any).AudioBuffer;
    if (typeof AudioBufferCtor === 'function') {
      try {
        const buf = new AudioBufferCtor({
          numberOfChannels: channels,
          length: frameCount,
          sampleRate,
        });
        for (let ch = 0; ch < channels; ch++) {
          const channelOffset = Math.min(ch, Math.floor(pcm.length / Math.max(1, totalFrames)) - 1);
          const base = Math.max(0, channelOffset) * totalFrames;
          const slice = pcm.subarray(base + clampedStart, base + clampedStart + frameCount);
          buf.getChannelData(ch).set(slice);
        }
        return buf;
      } catch {
        // Fall through to lightweight AudioBuffer-compatible object for test environments.
      }
    }

    const channelData: Float32Array[] = [];
    for (let ch = 0; ch < channels; ch++) {
      const out = new Float32Array(frameCount);
      const channelsInPcm = Math.floor(pcm.length / Math.max(1, totalFrames));
      const sourceChannel = Math.min(ch, Math.max(0, channelsInPcm - 1));
      const slice = pcm.subarray(sourceChannel * totalFrames + clampedStart, sourceChannel * totalFrames + clampedStart + frameCount);
      out.set(slice);
      channelData.push(out);
    }
    return {
      sampleRate,
      length: frameCount,
      duration: frameCount / sampleRate,
      numberOfChannels: channels,
      getChannelData: (c: number) => channelData[Math.max(0, Math.min(c, channelData.length - 1))],
      copyFromChannel: () => {},
      copyToChannel: () => {},
    } as unknown as AudioBuffer;
  }

  /** Advance the playhead by deltaFrames. Clamps to [0, duration]. After advancing, returns the new resident buffer so the caller can feed it to an AudioBufferSourceNode. */
  advancePlayhead(deltaFrames: number): AudioBuffer | null {
    if (!this.sourceArrayBuffer && !this.compressed && !this.pcmBlob) return null;

    const totalFrames = this.getTotalFrames();
    const frameStep = Math.round(deltaFrames);
    this.playheadFrame = Math.max(0, Math.min(this.playheadFrame + frameStep, totalFrames));

    const asyncState = this.pcmBlob ?? this.compressed;
    if (asyncState) {
      const startFrame =
        Math.floor(this.playheadFrame / asyncState.windowFrames) *
        asyncState.windowFrames;
      const cached = asyncState.cache.get(startFrame) ?? null;
      if (cached) {
        this.residentBuffer = cached;
        this.residentStartFrame = startFrame;
        this.residentDuration = cached.duration;
        return cached;
      }
      this.residentBuffer = null;
      this.residentDuration = 0;
      this.residentStartFrame = startFrame;
      return null;
    }

    // Build a new resident window centred on the playhead.
    // We keep exactly maxResidentSeconds of decoded audio so the worklet never starves, but we never hold more than ~115 MB at 48 kHz stereo.
    const windowSeconds = this.maxResidentSeconds;
    const startFrame = Math.max(0, this.playheadFrame - Math.floor(windowSeconds * this.sourceSampleRate / 2));
    const endFrame = Math.min(totalFrames, startFrame + windowSeconds * this.sourceSampleRate);

    // If the attached source is raw Float32 PCM (planar or mono), build a
    // windowed AudioBuffer synchronously so playback has a resident window
    // immediately without failing decodeAudioData on headerless PCM.
    const syncWindow = this.buildPcmWindowBuffer(startFrame, endFrame);
    if (syncWindow) {
      this.residentBuffer = syncWindow;
      this.residentDuration = syncWindow.duration;
      this.residentStartFrame = startFrame;
      if (this.onResidentChange) {
        this.onResidentChange(syncWindow, syncWindow.duration);
      }
      return this.residentBuffer;
    }

    // Decode the slice we need from the original ArrayBuffer.
    // We use the AudioContext.decodeAudioData path because it is the same path every other import uses, and it guarantees a proper AudioBuffer.
    const chunkArrayBuffer = this.sourceArrayBuffer.slice(
      startFrame * this.sourceChannels * 4,
      endFrame * this.sourceChannels * 4,
    );

    const ctx = this.chunkDecodeContext();

    if (!ctx) {
      // Fallback: return null so the caller can fail gracefully.
      this.residentBuffer = null;
      this.residentDuration = 0;
      if (this.onResidentChange) {
        this.onResidentChange(null, 0);
      }
      return null;
    }

    void ctx.decodeAudioData(chunkArrayBuffer).then((buffer) => {
      // If this is a very short file (below the short-sample threshold), fully decode and cache the whole thing so the worklet sampler can play it without per-slice decoding.
      const totalDurationSec = buffer.duration;
      this.residentStartFrame = startFrame;
      if (totalDurationSec <= this.shortSampleThresholdSeconds) {
        // Fully cache the short sample; keep only one resident buffer.
        this.residentBuffer = buffer;
        this.residentDuration = totalDurationSec;
        this.playheadFrame = totalFrames; // mark as consumed
        this.expiredSliceIds.clear();
        if (this.onResidentChange) {
          this.onResidentChange(buffer, totalDurationSec);
        }
        // Release the source array buffer since we now have the full decode.
        this.sourceArrayBuffer = null;
        this.sourceUrl = null;
        return;
      }

      // Long import: keep a bounded window.
      this.residentBuffer = buffer;
      this.residentDuration = totalDurationSec;
      this.residentStartFrame = startFrame;

      // Trim the left edge so we don't keep growing the resident buffer indefinitely if the playhead keeps moving right.
      if (startFrame > 0 && this.residentBuffer) {
        // We have audio from startFrame to endFrame in the source;
        // the buffer we decoded is exactly that range. No trimming needed
        // because the slice size is already bounded by windowSeconds.
      }

      if (this.onResidentChange) {
        this.onResidentChange(buffer, totalDurationSec);
      }
    }).catch((error) => {
      console.error('SampleStreamer: failed to decode audio chunk', error);
      this.residentBuffer = null;
      this.residentDuration = 0;
      if (this.onResidentChange) {
        this.onResidentChange(null, 0);
      }
    });

    return this.residentBuffer;
  }

  /** Set the playhead to an absolute frame position. Clamps to [0, totalFrames]. */
  setPlayhead(frame: number): void {
    if (!this.sourceArrayBuffer && !this.compressed && !this.pcmBlob) return;
    const totalFrames = this.getTotalFrames();
    this.playheadFrame = Math.max(0, Math.min(frame, totalFrames));
    const asyncState = this.pcmBlob ?? this.compressed;
    if (asyncState) {
      const startFrame =
        Math.floor(this.playheadFrame / asyncState.windowFrames) *
        asyncState.windowFrames;
      const cached = asyncState.cache.get(startFrame) ?? null;
      this.residentStartFrame = startFrame;
      if (cached) {
        this.residentBuffer = cached;
        this.residentDuration = cached.duration;
      } else {
        this.residentBuffer = null;
        this.residentDuration = 0;
      }
      return;
    }
    // Refill the resident window.
    this.advancePlayhead(0);
  }

  /** Get the current playhead position in seconds. */
  getPlayheadSeconds(): number {
    return this.playheadFrame / (this.sourceSampleRate || 48000);
  }

  /** Get the total duration of the source in seconds, or 0 if no source. */
  getTotalSeconds(): number {
    if (!this.sourceArrayBuffer && !this.compressed && !this.pcmBlob) return 0;
    return this.getDuration();
  }

  private chunkDecodeContext(): AudioContext | null {
    if (this.decodeLease?.context && this.decodeLease.context.state !== 'closed') {
      return this.decodeLease.context;
    }
    if (this.auxAudio) {
      const lease = this.auxAudio.acquireContext('playback');
      this.decodeLease = lease;
      return lease.context;
    }
    if (this.decodeContext) return this.decodeContext;
    const Ctor =
      (globalThis as any).AudioContext ||
      (globalThis as any).webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    try {
      this.decodeContext = new Ctor({ latencyHint: 'playback' }) as AudioContext;
      return this.decodeContext;
    } catch {
      return null;
    }
  }

  /** Dispose of any in-flight decoding and clear caches. Call on destroy. */
  destroy(): void {
    this.detachSource();
    const lease = this.decodeLease;
    this.decodeLease = null;
    if (lease) this.auxAudio?.releaseContext(lease);
    const ctx = this.decodeContext;
    this.decodeContext = null;
    if (ctx) {
      void Promise.resolve(ctx.close?.()).catch(() => undefined);
    }
  }
}

/**
 * Create a SampleStreamer instance.
 *
 * @param options.maxResidentSeconds — how many seconds of decoded PCM to keep in the resident window (default 30 ≈ 115 MB at 48 kHz stereo).
 * @param options.shortSampleThresholdSeconds — files shorter than this are fully decoded and cached so the worklet sampler can play them without per-slice decoding (default 10).
 * @returns a new SampleStreamer.
 */
export function createSampleStreamer(options?: SampleStreamerOptions): SampleStreamer {
  return new SampleStreamer(options);
}

/**
 * Build a bounded streamer for a recorded WAV blob without decoding its full
 * PCM into an AudioBuffer. Returns null for malformed or non-WAV blobs so the
 * caller can keep its decode fallback.
 */
export async function createWavSampleStreamer(
  blob: Blob,
  options?: SampleStreamerOptions,
): Promise<SampleStreamer | null> {
  if (!blob || typeof (blob as { slice?: unknown }).slice !== 'function') {
    return null;
  }
  const streamer = createSampleStreamer(options);
  try {
    if (await streamer.attachWavBlobSource('', blob)) {
      if (streamer.getResidentBuffer()) return streamer;
      streamer.destroy();
      return null;
    }
  } catch {
    // Fall back to the full-byte attach for exotic layouts below.
  }
  streamer.destroy();
  if (typeof blob.arrayBuffer !== 'function') return null;
  try {
    // Only exotic WAV layouts (for example more than two channels) need the
    // full-byte attach. Never copy a non-WAV file just to reject it.
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const tag = (offset: number) =>
      String.fromCharCode(
        head[offset],
        head[offset + 1],
        head[offset + 2],
        head[offset + 3],
      );
    if (head.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
      return null;
    }
    const bytes = await blob.arrayBuffer();
    return createWavSampleStreamerFromArrayBuffer(bytes, options);
  } catch {
    return null;
  }
}

/**
 * Build a bounded streamer for a Blob in any supported container: WAV and
 * AIFF PCM through Blob slices, compressed files through bounded MediaBunny
 * windows. Returns null for malformed or unsupported blobs so the caller can
 * keep its decode fallback.
 */
export async function createBlobSampleStreamer(
  blob: Blob,
  options?: SampleStreamerOptions,
): Promise<SampleStreamer | null> {
  if (!blob || typeof (blob as { slice?: unknown }).slice !== 'function') {
    return null;
  }
  const wav = await createWavSampleStreamer(blob, options);
  if (wav) return wav;
  const streamer = createSampleStreamer(options);
  try {
    if (await streamer.attachAiffBlobSource('', blob)) return streamer;
  } catch {
    // Keep trying other containers below.
  }
  try {
    if (await streamer.attachCompressedSource('', blob)) return streamer;
  } catch {
    // Unsupported container or codec: fall through to the decode fallback.
  }
  streamer.destroy();
  return null;
}

/** Build a bounded streamer from WAV bytes already read by the caller. */
export function createWavSampleStreamerFromArrayBuffer(
  bytes: ArrayBuffer,
  options?: SampleStreamerOptions,
): SampleStreamer | null {
  const streamer = createSampleStreamer(options);
  try {
    if (!streamer.attachWavSource('', bytes)) {
      streamer.destroy();
      return null;
    }
    streamer.setPlayhead(0);
    if (!streamer.getResidentBuffer()) {
      streamer.destroy();
      return null;
    }
    return streamer;
  } catch {
    streamer.destroy();
    return null;
  }
}

/**
 * True when `value` is a live SampleStreamer (or a working test double), not a
 * plain object left behind by JSON serialization of a saved project.
 */
export function isLiveSampleStreamer(value: unknown): value is SampleStreamer {
  if (!value || typeof value !== 'object') return false;
  if (value instanceof SampleStreamer) return true;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['getResidentBuffer'] === 'function' &&
    (typeof candidate['setPlayhead'] === 'function' ||
      typeof candidate['prepareWindowAt'] === 'function')
  );
}

/**
 * Convert a restored audio clip whose persisted `clipStreamer` is a plain
 * serialized stub (or a streamed clip without its runtime streamer) into a
 * classic clip that reads the restored PCM asset from `offset`.
 */
export function normalizeRestoredClipStreamer<T extends Record<string, any>>(
  clip: T,
): T {
  if (!clip || clip.type !== 'audio') return clip;
  if (isLiveSampleStreamer(clip.clipStreamer)) return clip;
  const hasStreamState =
    (clip.clipStreamer !== undefined && clip.clipStreamer !== null) ||
    typeof clip.clipOriginSeconds === 'number';
  if (!hasStreamState) return clip;
  const { clipStreamer: _streamer, clipOriginSeconds, ...rest } = clip;
  const origin = Number(clipOriginSeconds);
  return {
    ...(rest as T),
    ...(rest.offset === undefined && Number.isFinite(origin)
      ? { offset: Math.max(0, origin) }
      : {}),
  };
}