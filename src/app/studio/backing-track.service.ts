import { Injectable, OnDestroy, computed, inject, signal } from "@angular/core";
import { AudioEngineService } from "../services/audio-engine.service";
import { LoggingService } from "../services/logging.service";
import { MusicManagerService } from "../services/music-manager.service";
import { LocalStorageService } from "../services/local-storage.service";
import {
  createSampleStreamer,
  type SampleStreamer,
} from "../services/sample-streamer.service";
import { AuxAudioContextService } from "../services/aux-audio-context.service";
import type { ProjectBackingTrackPort } from "./project-backing-track.token";
import { WavEncoder } from "./wav-encoder.util";

/** Where uploaded set media lives; the project bundle never carries audio. */
const PROJECT_MEDIA_STORE = "project_media";
const BACKING_ID_PREFIX = "backing_";

interface PreparedTrackMedia {
  buffer: AudioBuffer;
  duration: number;
  streamer: SampleStreamer | null;
  url: string | null;
}

export interface BackingTrack {
  /** File name without its extension. */
  name: string;
  /** Resident preview window, or the full buffer for a guide from the song. */
  buffer: AudioBuffer;
  /** Full guide length in seconds (the resident window can be shorter). */
  durationSeconds?: number;
  /** Bounded reader for uploaded guides; null/undefined for full buffers. */
  streamer?: SampleStreamer | null;
  /** The uploaded file, kept so the guide can be stored with the set. */
  blob?: Blob;
  /**
   * Arrangement track this guide came from, when it was picked out of the song
   * rather than uploaded. Adding it back would duplicate the track.
   */
  sourceTrackId?: string;
  /** Clips that went into a guide composed from the song. */
  sourceClipCount?: number;
}

function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  const rest = Math.floor(safe % 60);
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

/**
 * Monitor-only playback of an artist-uploaded backing track, so a vocal can be
 * sung against a custom instrumental inside the Vocal Suite.
 *
 * The graph is deliberately separate from the engine's master bus: the vocal
 * capture taps the microphone chain, and a backing routed through the master
 * would sit one mixer move away from being bounced into the vocal stem. Here it
 * can only ever be heard, never recorded.
 */
@Injectable({ providedIn: "root" })
export class VocalBackingTrackService
  implements OnDestroy, ProjectBackingTrackPort
{
  private readonly engine = inject(AudioEngineService);
  private readonly logger = inject(LoggingService);
  private readonly musicManager = inject(MusicManagerService);
  private readonly storage = inject(LocalStorageService);
  private readonly auxAudio = inject(AuxAudioContextService, { optional: true });
  /** Object URL owned by the current guide streamer, revoked on replace. */
  private streamerUrl: string | null = null;
  /** Set this backing was last saved with, so it reopens with the project. */
  private projectId: string | null = null;
  /** Name/size of the stored file; unchanged means no write is needed. */
  private persistedSignature: string | null = null;
  /**
   * The uploaded file's own bytes, kept so an exported archive can carry the
   * guide without re-reading IndexedDB. Compressed source is small next to the
   * decoded AudioBuffer this service already holds.
   */
  private fileBytes: Uint8Array<ArrayBuffer> | null = null;

  track = signal<BackingTrack | null>(null);
  isPlaying = signal(false);
  loop = signal(false);
  /** Monitor level, 0 (muted) – 1 (unity). */
  level = signal(0.8);
  /** Read-out position inside the track, in seconds. */
  positionSeconds = signal(0);
  /** Last load/playback failure, surfaced instead of a silent no-op. */
  lastError = signal<string | null>(null);

  readonly hasTrack = computed(() => this.track() !== null);
  readonly durationSeconds = computed(() =>
    this.trackDuration(this.track()),
  );
  readonly levelPercent = computed(() => Math.round(this.level() * 100));
  readonly positionLabel = computed(() => formatClock(this.positionSeconds()));
  readonly durationLabel = computed(() => formatClock(this.durationSeconds()));

  private source: AudioBufferSourceNode | null = null;
  /** All window sources scheduled by the current streamed playback. */
  private streamSources = new Set<AudioBufferSourceNode>();
  private playbackToken = 0;
  private streamWait: {
    timer: ReturnType<typeof setTimeout>;
    resolve: () => void;
  } | null = null;
  private gain: GainNode | null = null;
  private startedAtCtxTime = 0;
  private startedFromSeconds = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;

  ngOnDestroy(): void {
    this.clear();
  }

  /** Load a user-selected audio file as a bounded backing track. */
  async loadFile(file: File): Promise<boolean> {
    this.clear();
    this.lastError.set(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const media = await this.prepareTrackMedia(file, bytes);
      if (!media) {
        this.lastError.set("Could not read that audio file");
        return false;
      }
      this.persistedSignature = null;
      this.fileBytes = bytes;
      this.streamerUrl = media.url;
      this.track.set({
        name: file.name.replace(/\.[^/.]+$/, "") || "Backing track",
        buffer: media.buffer,
        durationSeconds: media.duration,
        streamer: media.streamer,
        blob: file,
      });
      this.positionSeconds.set(0);
      // Store the upload now so reopening the set keeps its guide even before
      // the next autosave.
      if (this.projectId) void this.persistProject(this.projectId);
      return true;
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not load the backing track",
        error,
      );
      this.lastError.set("Could not read that audio file");
      return false;
    }
  }

  /**
   * Put the loaded guide track in the arrangement at bar 1 — the same downbeat
   * routed vocal takes are placed against. Returns the track name on success so
   * the caller can report what landed.
   */
  async addToArrangement(): Promise<string | null> {
    const track = this.track();
    if (!track) return null;
    // A guide picked out of the song is already there. Adding it again would
    // put the same beat on two tracks and double it on playback.
    if (
      track.sourceTrackId &&
      this.musicManager
        .tracks()
        .some((existing: { id?: string }) => existing?.id === track.sourceTrackId)
    ) {
      return null;
    }
    if (track.streamer && track.blob) {
      // The arrangement gets its own streamer so seeking the monitor playback
      // or clearing the guide cannot move the clip's window or destroy it.
      const clone = await this.openStreamer(track.blob, this.fileBytes);
      if (!clone) {
        this.lastError.set("Could not stream that backing track");
        return null;
      }
      const duration = this.trackDuration(track) || clone.duration;
      this.musicManager.addAudioTrack({
        id: `backing_${Date.now()}`,
        name: track.name,
        color: "#0E7C7B",
        buffer: clone.buffer,
        offset: 0,
        clipStreamer: clone.streamer,
        clipOriginSeconds: 0,
        clipLengthSeconds: duration,
        clipSampleRate:
          clone.streamer.getSampleRate() ||
          clone.buffer.sampleRate ||
          48000,
        clipChannels:
          clone.streamer.getChannelCount() ||
          clone.buffer.numberOfChannels ||
          2,
      });
      return track.name;
    }
    this.musicManager.addAudioTrack({
      id: `backing_${Date.now()}`,
      name: track.name,
      color: "#0E7C7B",
      buffer: track.buffer,
      offset: 0,
    });
    return track.name;
  }

  /** Drop the loaded track (and stop it, so nothing keeps playing). */
  clear(): void {
    this.stop();
    this.releaseCurrentStreamer();
    this.track.set(null);
    this.positionSeconds.set(0);
    this.lastError.set(null);
    this.fileBytes = null;
    // The stored copy is removed on the next save, not here: `loadFile` clears
    // first, and deleting the set's guide mid-replace would lose it.
    this.persistedSignature = null;
  }

  /**
   * Store the loaded file with the project so reopening the set restores the
   * guide track instead of asking the artist to find it again. Bytes go to
   * IndexedDB beside the project; the JSON bundle only ever holds the song.
   */
  async persistProject(projectId?: string | null): Promise<void> {
    const id = projectId ?? this.projectId;
    if (!id) return;
    this.projectId = id;
    const track = this.track();
    if (!track?.blob) {
      // A cleared track has to take its stored bytes with it, or the next open
      // would resurrect a guide the artist removed.
      if (!track) await this.forgetProject(id);
      return;
    }
    const signature = `${track.name}:${track.blob.size}:${track.blob.type}`;
    // Autosave runs every 30 s; the file only needs writing when it changed.
    if (signature === this.persistedSignature) return;
    try {
      await this.storage.saveItem(PROJECT_MEDIA_STORE, {
        id: `${BACKING_ID_PREFIX}${id}`,
        name: track.name,
        blob: track.blob,
        savedAt: Date.now(),
      });
      this.persistedSignature = signature;
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not store the backing track with the project",
        error,
      );
    }
  }

  /** Reopen the guide stored with `projectId` (false when the set has none). */
  async restoreProject(projectId: string): Promise<boolean> {
    this.projectId = projectId;
    this.persistedSignature = null;
    try {
      const record = await this.storage.getItem(
        PROJECT_MEDIA_STORE,
        `${BACKING_ID_PREFIX}${projectId}`,
      );
      if (!record?.blob) {
        // A set without a guide must not inherit the previous set's track.
        this.stop();
        this.releaseCurrentStreamer();
        this.track.set(null);
        this.positionSeconds.set(0);
        return false;
      }
      const bytes = new Uint8Array(await record.blob.arrayBuffer());
      const media = await this.prepareTrackMedia(record.blob, bytes);
      if (!media) return false;
      this.stop();
      this.releaseCurrentStreamer();
      this.fileBytes = bytes;
      this.streamerUrl = media.url;
      this.track.set({
        name: record.name || "Backing track",
        buffer: media.buffer,
        durationSeconds: media.duration,
        streamer: media.streamer,
        blob: record.blob,
      });
      this.positionSeconds.set(0);
      this.persistedSignature = `${record.name}:${record.blob.size}:${record.blob.type}`;
      return true;
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not restore the backing track",
        error,
      );
      return false;
    }
  }

  /**
   * Use a track that is already in the song as the guide, so the artist does
   * not have to find the file again. It is encoded to 16-bit WAV on the spot,
   * which gives it the same bytes-everywhere treatment as an upload: saving,
   * archive export and restore all work without the original file.
   */
  useBuffer(
    buffer: AudioBuffer,
    name: string,
    sourceTrackId?: string,
    sourceClipCount?: number,
  ): boolean {
    if (!buffer || !(buffer.duration > 0)) return false;
    try {
      const channels: Float32Array[] = [];
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        channels.push(buffer.getChannelData(channel));
      }
      const bytes = WavEncoder.encodeMultiChannelBytes(
        channels,
        "wav-16",
        buffer.sampleRate,
      );
      this.stop();
      this.releaseCurrentStreamer();
      this.lastError.set(null);
      this.persistedSignature = null;
      this.fileBytes = bytes;
      this.track.set({
        name: name?.trim() || "Backing track",
        buffer,
        durationSeconds: buffer.duration,
        streamer: null,
        blob: new Blob([bytes], { type: "audio/wav" }),
        sourceTrackId: sourceTrackId || undefined,
        sourceClipCount: sourceClipCount ?? undefined,
      });
      this.positionSeconds.set(0);
      if (this.projectId) void this.persistProject(this.projectId);
      return true;
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not use an arrangement track as the backing",
        error,
      );
      this.lastError.set("Could not use that track as the backing");
      return false;
    }
  }

  /** The uploaded file as an exported archive should carry it. */
  archiveFile(): { name: string; data: Uint8Array; mimeType: string } | null {
    const track = this.track();
    if (!track || !this.fileBytes?.byteLength) return null;
    return {
      name: track.name,
      data: this.fileBytes,
      mimeType: track.blob?.type || "application/octet-stream",
    };
  }

  /**
   * Take the guide out of an imported archive: store it with the new project
   * and make it the loaded track, so the set opens with its backing on a
   * device that never had the file.
   */
  async adoptProject(
    projectId: string,
    file: { name: string; blob: Blob },
    options?: { persist?: boolean },
  ): Promise<boolean> {
    this.projectId = projectId;
    let media: PreparedTrackMedia | null = null;
    try {
      const bytes = new Uint8Array(await file.blob.arrayBuffer());
      media = await this.prepareTrackMedia(file.blob, bytes);
      if (!media) return false;
      if (options?.persist !== false) {
        await this.storage.saveItem(PROJECT_MEDIA_STORE, {
          id: `${BACKING_ID_PREFIX}${projectId}`,
          name: file.name,
          blob: file.blob,
          savedAt: Date.now(),
        });
        this.persistedSignature = `${file.name}:${file.blob.size}:${file.blob.type}`;
      }
      this.stop();
      this.releaseCurrentStreamer();
      this.fileBytes = bytes;
      this.streamerUrl = media.url;
      this.track.set({
        name: file.name || "Backing track",
        buffer: media.buffer,
        durationSeconds: media.duration,
        streamer: media.streamer,
        blob: file.blob,
      });
      media = null;
      this.positionSeconds.set(0);
      return true;
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not adopt the imported backing track",
        error,
      );
      return false;
    } finally {
      if (media) this.disposeStreamer(media.streamer, media.url);
    }
  }

  /** Drop the stored guide for a set that is being deleted. */
  async forgetProject(projectId?: string | null): Promise<void> {
    const id = projectId ?? this.projectId;
    if (!id) return;
    this.persistedSignature = null;
    try {
      await this.storage.deleteItem(
        PROJECT_MEDIA_STORE,
        `${BACKING_ID_PREFIX}${id}`,
      );
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not remove the stored backing track",
        error,
      );
    }
  }

  /**
   * Play from `fromSeconds`, optionally scheduled at an exact AudioContext time
   * so an audition can start the take and the backing on the same sample.
   */
  play(fromSeconds = 0, whenSeconds?: number): boolean {
    const track = this.track();
    if (!track) return false;

    const ctx = this.engine.ctx;
    const duration = this.trackDuration(track);
    let from = Number.isFinite(fromSeconds) ? Math.max(0, fromSeconds) : 0;
    // A play press at the very end restarts the track rather than starting a
    // source that ends immediately.
    if (from >= duration - 0.01) from = 0;

    this.stopSource();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }

    try {
      const gain = ctx.createGain();
      gain.gain.value = this.level();
      gain.connect(ctx.destination);
      this.gain = gain;

      const when =
        typeof whenSeconds === "number" && Number.isFinite(whenSeconds)
          ? Math.max(ctx.currentTime, whenSeconds)
          : ctx.currentTime;

      if (track.streamer) {
        this.playbackToken++;
        const token = this.playbackToken;
        this.startedAtCtxTime = when;
        this.startedFromSeconds = from;
        this.positionSeconds.set(from);
        this.isPlaying.set(true);
        this.startTicker();
        void this.runStreamPlayback(track, from, when, token).catch(
          (error) => {
            if (token !== this.playbackToken) return;
            this.logger.warn(
              "VocalBackingTrack: could not play the streamed backing track",
              error,
            );
            this.lastError.set("Could not play that backing track");
            this.stop();
          },
        );
        return true;
      }

      const source = ctx.createBufferSource();
      source.buffer = track.buffer;
      source.loop = this.loop();
      source.connect(gain);

      source.onended = () => {
        // A looped source only ends on stop() (handled there); a natural end
        // parks the read-out instead of leaving a moving playhead behind.
        if (this.source !== source) return;
        this.source = null;
        this.stopTicker();
        this.isPlaying.set(false);
        this.positionSeconds.set(duration);
        try {
          gain.disconnect();
        } catch {
          /* already disconnected */
        }
      };
      source.start(when, from);

      this.source = source;
      this.startedAtCtxTime = when;
      this.startedFromSeconds = from;
      this.positionSeconds.set(from);
      this.isPlaying.set(true);
      this.startTicker();
      return true;
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not start the backing track",
        error,
      );
      this.lastError.set("Could not start the backing track");
      this.stop();
      return false;
    }
  }

  /**
   * Schedule one bounded streamer window at a time. The next window is read
   * only near the end of the current one, so a long guide never holds more
   * than the streamer's two-window cache in decoded PCM.
   */
  private async runStreamPlayback(
    track: BackingTrack,
    startFrom: number,
    when: number,
    token: number,
  ): Promise<void> {
    const streamer = track.streamer;
    const gain = this.gain;
    if (!streamer || !gain) return;
    const ctx = this.engine.ctx;
    const duration = this.trackDuration(track);
    const sampleRate = streamer.getSampleRate() || 48000;
    if (!(duration > 0)) return;

    let sourcePosition = startFrom;
    let elapsed = 0;
    while (token === this.playbackToken && this.isPlaying()) {
      const frame = Math.round(sourcePosition * sampleRate);
      streamer.setPlayhead(frame);
      let buffer = streamer.getResidentBuffer();
      if (!buffer) buffer = await streamer.prepareWindowAt(frame);
      if (token !== this.playbackToken || !this.isPlaying()) return;
      if (!buffer) throw new Error("Stream window unavailable");

      const residentStart = streamer.getResidentStartSeconds();
      const offset = Math.max(0, sourcePosition - residentStart);
      const available = Math.max(0, buffer.duration - offset);
      const consumed = Math.min(duration - sourcePosition, available);
      if (!(consumed > 0.000001)) throw new Error("Stream window empty");

      let sourceWhen = when + elapsed;
      let sourceOffset = offset;
      let sourceDuration = consumed;
      const now = ctx.currentTime ?? 0;
      if (sourceWhen < now) {
        const late = now - sourceWhen;
        if (late >= consumed * 0.999) {
          sourcePosition += consumed;
          elapsed += consumed;
          continue;
        }
        sourceOffset += late;
        sourceDuration -= late;
        sourceWhen = now;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      this.streamSources.add(source);
      const reachesEnd = sourcePosition + consumed >= duration - 0.000001;
      const wraps = reachesEnd && this.loop();
      source.onended = () => {
        this.streamSources.delete(source);
        try {
          source.disconnect();
        } catch {
          /* already disconnected */
        }
        if (
          reachesEnd &&
          !wraps &&
          token === this.playbackToken &&
          this.isPlaying()
        ) {
          this.finishStreamPlayback(duration);
        }
      };
      source.start(sourceWhen, sourceOffset, sourceDuration);
      sourcePosition += consumed;
      elapsed += consumed;

      if (reachesEnd) {
        if (wraps) sourcePosition = 0;
        else return;
      }

      const lookahead = Math.min(5, Math.max(0.5, consumed / 4));
      const waitMs = Math.max(
        0,
        (when + elapsed - (ctx.currentTime ?? 0) - lookahead) * 1000,
      );
      await this.waitStreamDelay(waitMs);
      if (token !== this.playbackToken || !this.isPlaying()) return;
    }
  }

  private finishStreamPlayback(duration: number): void {
    this.stopSource();
    this.stopTicker();
    this.isPlaying.set(false);
    this.positionSeconds.set(duration);
  }

  private waitStreamDelay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => {
          if (this.streamWait?.timer === timer) this.streamWait = null;
          resolve();
        },
        Math.max(0, ms),
      );
      this.streamWait = { timer, resolve };
    });
  }

  private cancelStreamDelay(): void {
    const wait = this.streamWait;
    this.streamWait = null;
    if (!wait) return;
    clearTimeout(wait.timer);
    wait.resolve();
  }

  /** Start again from the top — used when REC is armed. */
  restart(whenSeconds?: number): boolean {
    return this.play(0, whenSeconds);
  }

  toggle(): void {
    if (this.isPlaying()) {
      this.stop();
    } else {
      this.play(this.positionSeconds());
    }
  }

  stop(): void {
    this.stopSource();
    this.stopTicker();
    this.isPlaying.set(false);
  }

  /** Set the monitor level from a 0–100 control. */
  setLevel(percent: number): void {
    const next = Math.max(0, Math.min(1, (Number(percent) || 0) / 100));
    this.level.set(next);
    if (!this.gain) return;
    try {
      this.gain.gain.setTargetAtTime(next, this.engine.ctx.currentTime, 0.02);
    } catch {
      try {
        this.gain.gain.value = next;
      } catch {
        /* gain node was disposed with its context */
      }
    }
  }

  toggleLoop(): void {
    this.loop.update((value) => !value);
    if (this.source) this.source.loop = this.loop();
  }

  private startTicker(): void {
    this.stopTicker();
    if (typeof setInterval !== "function") return;
    this.ticker = setInterval(() => this.updatePosition(), 120);
  }

  private stopTicker(): void {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  private updatePosition(): void {
    const track = this.track();
    if (!track) return;
    const duration = this.trackDuration(track);
    if (!(duration > 0)) return;
    const ctx = this.engine.ctx;
    const elapsed =
      this.startedFromSeconds + Math.max(0, ctx.currentTime - this.startedAtCtxTime);
    const position =
      this.loop() ? elapsed % duration : Math.min(duration, elapsed);
    this.positionSeconds.set(Math.max(0, position));
  }

  private stopSource(): void {
    this.playbackToken++;
    this.cancelStreamDelay();
    const source = this.source;
    this.source = null;
    if (source) {
      try {
        source.onended = null;
        source.stop();
      } catch {
        /* never started or already stopped */
      }
      try {
        source.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    for (const streamSource of this.streamSources) {
      try {
        streamSource.onended = null;
        streamSource.stop();
      } catch {
        /* never started or already stopped */
      }
      try {
        streamSource.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.streamSources.clear();
    if (this.gain) {
      try {
        this.gain.disconnect();
      } catch {
        /* already disconnected */
      }
      this.gain = null;
    }
  }

  private trackDuration(track: BackingTrack | null): number {
    if (!track) return 0;
    if (
      typeof track.durationSeconds === "number" &&
      Number.isFinite(track.durationSeconds) &&
      track.durationSeconds > 0
    ) {
      return track.durationSeconds;
    }
    return track.buffer?.duration ?? 0;
  }

  private createSourceUrl(blob: Blob): string {
    if (
      typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function"
    ) {
      return URL.createObjectURL(blob);
    }
    return `blob:backing-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  }

  private revokeSourceUrl(url: string | null): void {
    if (
      url &&
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* already revoked or unsupported */
      }
    }
  }

  private releaseCurrentStreamer(): void {
    this.disposeStreamer(this.track()?.streamer, this.streamerUrl);
    this.streamerUrl = null;
  }

  private disposeStreamer(
    streamer: SampleStreamer | null | undefined,
    url: string | null | undefined,
  ): void {
    if (streamer) {
      try {
        streamer.destroy();
      } catch {
        /* already disposed */
      }
    }
    this.revokeSourceUrl(url ?? null);
  }

  /** Open the bounded streamer first; use full decode only for unsupported files. */
  private async prepareTrackMedia(
    blob: Blob,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<PreparedTrackMedia | null> {
    const opened = await this.openStreamer(blob, bytes);
    if (opened) return opened;
    try {
      const buffer = await this.engine.ctx.decodeAudioData(bytes.slice().buffer);
      if (!buffer || !(buffer.duration > 0)) return null;
      return {
        buffer,
        duration: buffer.duration,
        streamer: null,
        url: null,
      };
    } catch (error) {
      this.logger.warn(
        "VocalBackingTrack: could not decode the backing track",
        error,
      );
      return null;
    }
  }

  private async detectBackingKind(
    blob: Blob,
    bytes?: Uint8Array | null,
  ): Promise<"wav" | "aiff" | "compressed"> {
    let head: Uint8Array;
    if (bytes) {
      head = bytes.subarray(0, 12);
    } else {
      try {
        head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
      } catch {
        return "compressed";
      }
    }
    if (head.byteLength >= 12) {
      const tag = (offset: number) =>
        String.fromCharCode(
          head[offset],
          head[offset + 1],
          head[offset + 2],
          head[offset + 3],
        );
      const riff = tag(0);
      const form = tag(8);
      if (riff === "RIFF" && form === "WAVE") return "wav";
      if (riff === "FORM" && (form === "AIFF" || form === "AIFC")) {
        return "aiff";
      }
    }
    return "compressed";
  }

  private async openStreamer(
    blob: Blob,
    bytes?: Uint8Array | null,
  ): Promise<PreparedTrackMedia | null> {
    const url = this.createSourceUrl(blob);
    const streamer = createSampleStreamer({
      maxResidentSeconds: 30,
      shortSampleThresholdSeconds: 10,
      auxAudio: this.auxAudio ?? undefined,
    });
    try {
      const kind = await this.detectBackingKind(blob, bytes);
      let attached = false;
      if (kind === "compressed") {
        attached = await streamer.attachCompressedSource(url, blob);
      } else {
        const sourceBytes = bytes
          ? this.arrayBufferOf(bytes)
          : await blob.arrayBuffer();
        attached =
          kind === "wav"
            ? streamer.attachWavSource(url, sourceBytes)
            : streamer.attachAiffSource(url, sourceBytes);
        if (attached) streamer.setPlayhead(0);
      }
      if (attached) {
        if (!streamer.getResidentBuffer()) streamer.setPlayhead(0);
        const buffer = streamer.getResidentBuffer();
        const duration = streamer.getDuration();
        if (buffer && duration > 0) {
          return { streamer, buffer, duration, url };
        }
      }
    } catch {
      /* Use the full decode fallback below. */
    }
    this.disposeStreamer(streamer, url);
    return null;
  }

  private arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
    if (
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
    ) {
      return bytes.buffer as ArrayBuffer;
    }
    return bytes.slice().buffer as ArrayBuffer;
  }
}
