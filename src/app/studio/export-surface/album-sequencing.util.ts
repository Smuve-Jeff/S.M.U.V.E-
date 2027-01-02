import {
  openBoundedTakeSource,
  type BoundedTakeSource,
} from "../bounded-take-edit";
import { WavStreamWriter } from "../wav-stream-encoder.util";

/** One master in an album sequence. Readable files keep only their source. */
export interface AlbumTrack {
  id: string;
  title: string;
  fileName: string;
  durationSec: number;
  /** Legacy/fallback full decode for formats the bounded readers cannot open. */
  buffer?: AudioBuffer;
  /** Original file handle for bounded streaming; holds no decoded PCM. */
  source?: Blob;
}

/** Where one master lands inside the continuous album WAV. */
export interface AlbumPlacement {
  id: string;
  index: number;
  title: string;
  fileName: string;
  startSec: number;
  durationSec: number;
  endSec: number;
}

export const ALBUM_MIN_GAP_SEC = 0;
export const ALBUM_MAX_GAP_SEC = 30;
export const ALBUM_DEFAULT_GAP_SEC = 2;

/** Frames read and encoded per group; bounds the live album working set. */
const ALBUM_EXPORT_CHUNK_FRAMES = 16_384;

/** Clamp a gap to a usable value; bad input falls back to the default. */
export function clampAlbumGap(seconds: number): number {
  if (!Number.isFinite(seconds)) return ALBUM_DEFAULT_GAP_SEC;
  const clamped = Math.max(
    ALBUM_MIN_GAP_SEC,
    Math.min(ALBUM_MAX_GAP_SEC, seconds),
  );
  return Math.round(clamped * 10) / 10;
}

/** Cumulative start times for the ordered masters, without a trailing gap. */
export function albumPlacements(
  tracks: ReadonlyArray<Pick<AlbumTrack, "id" | "title" | "fileName" | "durationSec">>,
  gapSec: number,
): AlbumPlacement[] {
  const gap = clampAlbumGap(gapSec);
  let cursor = 0;
  return tracks.map((track, index) => {
    const duration = Math.max(0, Number(track.durationSec) || 0);
    const placement: AlbumPlacement = {
      id: track.id,
      index: index + 1,
      title: track.title,
      fileName: track.fileName,
      startSec: cursor,
      durationSec: duration,
      endSec: cursor + duration,
    };
    cursor = placement.endSec + gap;
    return placement;
  });
}

/** Total album length; the gap after the last track is not included. */
export function albumTotalDuration(
  tracks: ReadonlyArray<Pick<AlbumTrack, "durationSec">>,
  gapSec: number,
): number {
  if (tracks.length === 0) return 0;
  const placements = albumPlacements(
    tracks as ReadonlyArray<
      Pick<AlbumTrack, "id" | "title" | "fileName" | "durationSec">
    >,
    gapSec,
  );
  return placements[placements.length - 1]?.endSec ?? 0;
}

/** Compact clock readout for the sequencer list (`m:ss` or `h:mm:ss`). */
export function formatAlbumDuration(seconds: number): string {
  const safe = Math.max(0, Number(seconds) || 0);
  const whole = Math.floor(safe);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

/** CUE sheet time: mm:ss:ff at the standard 75 frames per second. */
export function formatCueTime(seconds: number): string {
  const safe = Math.max(0, Number(seconds) || 0);
  const totalFrames = Math.round(safe * 75);
  const frames = totalFrames % 75;
  const totalSeconds = Math.floor(totalFrames / 75);
  const minutes = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}

function cueText(value: string): string {
  return String(value || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/"/g, "'");
}

/** CUE sheet for the continuous album WAV and its track start times. */
export function buildCueSheet(
  albumFileName: string,
  tracks: ReadonlyArray<Pick<AlbumTrack, "id" | "title" | "fileName" | "durationSec">>,
  gapSec: number,
  albumTitle?: string,
): string {
  const lines: string[] = [];
  if (albumTitle) lines.push(`TITLE "${cueText(albumTitle)}"`);
  lines.push(`FILE "${cueText(albumFileName)}" WAVE`);
  for (const placement of albumPlacements(tracks, gapSec)) {
    lines.push(`  TRACK ${String(placement.index).padStart(2, "0")} AUDIO`);
    lines.push(`    TITLE "${cueText(placement.title)}"`);
    lines.push(`    INDEX 01 ${formatCueTime(placement.startSec)}`);
  }
  return `${lines.join("\r\n")}\r\n`;
}

function stripExtension(fileName: string): string {
  return String(fileName || "Track").replace(/\.[^.]+$/, "") || "Track";
}

function createDecodeContext(): BaseAudioContext | null {
  const ctor =
    (globalThis as any).AudioContext ||
    (globalThis as any).webkitAudioContext;
  return typeof ctor === "function"
    ? new ctor({ latencyHint: "playback" })
    : null;
}

/** A caller context, or a factory resolved only when a fallback decode runs. */
export type AlbumDecodeContext =
  | BaseAudioContext
  | (() => BaseAudioContext)
  | null;

function resolveContext(
  context: AlbumDecodeContext | undefined,
): { ctx: BaseAudioContext | null; ownsContext: boolean } {
  const provided = typeof context === "function" ? context() : context;
  if (provided) return { ctx: provided, ownsContext: false };
  return { ctx: createDecodeContext(), ownsContext: true };
}

async function openBoundedAlbumTrack(blob: Blob): Promise<BoundedTakeSource | null> {
  try {
    return await openBoundedTakeSource(blob);
  } catch {
    return null;
  }
}

/**
 * Import picked master files in order. Formats the bounded readers can open
 * keep only the file handle and duration; unsupported blobs fall back to a
 * decode on the caller's context, which is left open.
 */
export async function decodeAlbumFiles(
  files: ReadonlyArray<File>,
  context?: AlbumDecodeContext,
): Promise<AlbumTrack[]> {
  let ctx: BaseAudioContext | null = null;
  let ownsContext = false;
  const tracks: AlbumTrack[] = [];
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      const bounded = await openBoundedAlbumTrack(file as unknown as Blob);
      if (
        bounded &&
        bounded.sampleRate > 0 &&
        bounded.totalFrames > 0 &&
        bounded.channels > 0
      ) {
        const durationSec = bounded.totalFrames / bounded.sampleRate;
        bounded.dispose();
        tracks.push({
          id: `album-${Date.now()}-${index}`,
          title: stripExtension(file.name),
          fileName: file.name,
          durationSec,
          source: file,
        });
        continue;
      }
      bounded?.dispose();

      if (!ctx) {
        const resolved = resolveContext(context);
        ctx = resolved.ctx;
        ownsContext = resolved.ownsContext;
      }
      if (!ctx || typeof (ctx as any).decodeAudioData !== "function") {
        throw new Error("Album import needs Web Audio");
      }
      if (typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== "function") {
        throw new Error(`Could not decode ${file.name || "audio file"}`);
      }
      const bytes = await file.arrayBuffer();
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      if (!buffer || !Number.isFinite(buffer.duration) || buffer.duration <= 0) {
        throw new Error(`Could not decode ${file.name || "audio file"}`);
      }
      tracks.push({
        id: `album-${Date.now()}-${index}`,
        title: stripExtension(file.name),
        fileName: file.name,
        durationSec: buffer.duration,
        buffer,
      });
    }
  } finally {
    if (ownsContext && ctx) {
      try {
        await (ctx as AudioContext).close?.();
      } catch {
        /* closing the decode context is best-effort */
      }
    }
  }
  return tracks;
}

/** Join decoded masters in order, separated by the chosen silence gap. */
export async function renderAlbumBuffer(
  tracks: ReadonlyArray<AlbumTrack>,
  gapSec: number,
  sampleRate: number,
): Promise<AudioBuffer> {
  if (tracks.length === 0) throw new Error("Add at least one audio track");
  const total = albumTotalDuration(tracks, gapSec);
  if (total <= 0) throw new Error("Album tracks have no audio");

  const OfflineCtor =
    (globalThis as any).OfflineAudioContext ||
    (globalThis as any).webkitOfflineAudioContext;
  if (typeof OfflineCtor !== "function") {
    throw new Error("Album render needs OfflineAudioContext");
  }

  const rate =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const frames = Math.max(1, Math.ceil(total * rate));
  const offline = new OfflineCtor(2, frames, rate);
  const placements = albumPlacements(tracks, gapSec);
  tracks.forEach((track, index) => {
    if (!track.buffer) {
      throw new Error(
        `Track "${track.title}" needs renderAlbumWav() for bounded export`,
      );
    }
    const source = offline.createBufferSource();
    source.buffer = track.buffer;
    source.connect(offline.destination);
    source.start(placements[index].startSec);
  });
  return offline.startRendering();
}

function albumTrackLabel(track: AlbumTrack): string {
  return track.fileName || track.title || "audio track";
}

function bufferTakeSource(buffer: AudioBuffer, fileName: string): BoundedTakeSource {
  const channels = Math.max(1, Math.floor(buffer.numberOfChannels || 0));
  const totalFrames = Math.max(0, Math.floor(buffer.length || 0));
  if (
    typeof buffer.getChannelData !== "function" ||
    !(buffer.sampleRate > 0) ||
    totalFrames < 1
  ) {
    throw new Error(`Could not read ${fileName}`);
  }
  const data = Array.from({ length: channels }, (_, channel) =>
    buffer.getChannelData(channel),
  );
  return {
    sampleRate: buffer.sampleRate,
    channels,
    totalFrames,
    readFrames: async (startFrame, frameCount) => {
      const from = Math.max(0, Math.floor(startFrame));
      const to = Math.min(totalFrames, from + Math.max(0, Math.floor(frameCount)));
      if (to <= from) {
        return Array.from({ length: channels }, () => new Float32Array(0));
      }
      return data.map((channel) => channel.subarray(from, to));
    },
    dispose: () => undefined,
  };
}

function pushSilence(writer: WavStreamWriter, frameCount: number): void {
  let remaining = Math.max(0, Math.floor(frameCount));
  while (remaining > 0) {
    const count = Math.min(ALBUM_EXPORT_CHUNK_FRAMES, remaining);
    writer.push([[new Float32Array(count)], [new Float32Array(count)]]);
    remaining -= count;
  }
}

async function writeSourceToAlbum(
  writer: WavStreamWriter,
  source: BoundedTakeSource,
  targetRate: number,
  label: string,
): Promise<void> {
  if (source.sampleRate === targetRate) {
    let position = 0;
    while (position < source.totalFrames) {
      const count = Math.min(
        ALBUM_EXPORT_CHUNK_FRAMES,
        source.totalFrames - position,
      );
      const channels = await source.readFrames(position, count);
      const left = channels?.[0];
      const right = channels && channels.length > 1 ? channels[1] : left;
      if (
        !left ||
        left.length < count ||
        !right ||
        right.length < count
      ) {
        throw new Error(`Could not read ${label}`);
      }
      writer.push([
        [left.subarray(0, count)],
        [right.subarray(0, count)],
      ]);
      position += count;
    }
    return;
  }

  // Bounded linear resample: each output block reads only the source frames
  // its target positions need, so a long track never becomes one buffer.
  const ratio = source.sampleRate / targetRate;
  const outputFrames = Math.max(
    1,
    Math.round((source.totalFrames * targetRate) / source.sampleRate),
  );
  let outPosition = 0;
  while (outPosition < outputFrames) {
    const count = Math.min(
      ALBUM_EXPORT_CHUNK_FRAMES,
      outputFrames - outPosition,
    );
    const firstSource = Math.min(
      source.totalFrames - 1,
      Math.floor(outPosition * ratio),
    );
    const lastSource = Math.min(
      source.totalFrames - 1,
      Math.floor((outPosition + count - 1) * ratio) + 1,
    );
    const needed = Math.max(1, lastSource - firstSource + 1);
    const channels = await source.readFrames(firstSource, needed);
    const leftSource = channels?.[0];
    const rightSource = channels && channels.length > 1 ? channels[1] : leftSource;
    if (
      !leftSource ||
      leftSource.length < needed ||
      !rightSource ||
      rightSource.length < needed
    ) {
      throw new Error(`Could not read ${label}`);
    }
    const left = new Float32Array(count);
    const right = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const position = (outPosition + i) * ratio - firstSource;
      const lower = Math.max(
        0,
        Math.min(needed - 1, Math.floor(position)),
      );
      const upper = Math.min(needed - 1, lower + 1);
      const fraction = Math.max(0, Math.min(1, position - lower));
      const l0 = leftSource[lower] ?? 0;
      const l1 = leftSource[upper] ?? l0;
      left[i] = l0 + (l1 - l0) * fraction;
      const r0 = rightSource[lower] ?? 0;
      const r1 = rightSource[upper] ?? r0;
      right[i] = r0 + (r1 - r0) * fraction;
    }
    writer.push([[left], [right]]);
    outPosition += count;
  }
}

/**
 * Render the album as one 16-bit stereo WAV Blob, one master at a time.
 * Peak memory stays near one chunk plus the encoded output, not one
 * AudioBuffer per master plus a full-album mix buffer.
 */
export async function renderAlbumWav(
  tracks: ReadonlyArray<AlbumTrack>,
  gapSec: number,
  sampleRate: number,
): Promise<Blob> {
  if (tracks.length === 0) throw new Error("Add at least one audio track");
  const total = albumTotalDuration(tracks, gapSec);
  if (total <= 0) throw new Error("Album tracks have no audio");
  const rate =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const placements = albumPlacements(tracks, gapSec);
  const writer = new WavStreamWriter({ channelCount: 2, sampleRate: rate });

  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index];
    const desiredStart = Math.round(placements[index].startSec * rate);
    pushSilence(writer, desiredStart - writer.frameCount);

    let source: BoundedTakeSource | null = null;
    try {
      if (track.buffer) {
        source = bufferTakeSource(track.buffer, albumTrackLabel(track));
      } else if (track.source) {
        source = await openBoundedAlbumTrack(track.source);
        if (!source) throw new Error(`Could not read ${albumTrackLabel(track)}`);
      } else {
        throw new Error(`Could not read ${albumTrackLabel(track)}`);
      }
      if (
        !(source.sampleRate > 0) ||
        !(source.totalFrames > 0) ||
        !(source.channels > 0)
      ) {
        throw new Error(`Could not read ${albumTrackLabel(track)}`);
      }
      await writeSourceToAlbum(writer, source, rate, albumTrackLabel(track));
    } finally {
      source?.dispose();
    }
  }
  return writer.end().blob;
}
