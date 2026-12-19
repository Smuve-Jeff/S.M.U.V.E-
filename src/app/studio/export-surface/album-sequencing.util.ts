/** One decoded master in an album sequence. */
export interface AlbumTrack {
  id: string;
  title: string;
  fileName: string;
  durationSec: number;
  buffer: AudioBuffer;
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

/** Decode picked master files in order; the caller's context is left open. */
export async function decodeAlbumFiles(
  files: ReadonlyArray<File>,
  context?: BaseAudioContext | null,
): Promise<AlbumTrack[]> {
  const ctx = context ?? createDecodeContext();
  if (!ctx || typeof (ctx as any).decodeAudioData !== "function") {
    throw new Error("Album import needs Web Audio");
  }
  const ownsContext = !context;
  const tracks: AlbumTrack[] = [];
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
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
    if (ownsContext) {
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
    const source = offline.createBufferSource();
    source.buffer = track.buffer;
    source.connect(offline.destination);
    source.start(placements[index].startSec);
  });
  return offline.startRendering();
}
