import type { TrackModel } from "../services/music-manager.service";

/**
 * Everything needed to thaw a frozen track again. Stored on the track itself so
 * it survives save/load and undo/redo (it is plain JSON — the rendered audio
 * lives in `MusicManagerService.stemAudioCache`, keyed by `clipId`).
 */
export interface FrozenTrackBackup {
  notes: TrackModel["notes"];
  steps: TrackModel["steps"];
  clips: TrackModel["clips"];
  activePatternSlotId: TrackModel["activePatternSlotId"];
  /**
   * Macro insert rack before the freeze. Its processing is baked into the
   * frozen clip, so the frozen track runs an empty rack until it is thawed.
   */
  fxSlots?: TrackModel["fxSlots"];
  /**
   * Live WASM plugin chain before the freeze. Its processing is baked into the
   * frozen clip too, so the frozen track runs without the chain until thawed.
   */
  pluginIds?: TrackModel["pluginIds"];
  /** Bypass choices for the frozen plugin chain, restored on thaw. */
  bypassedPluginIds?: TrackModel["bypassedPluginIds"];
  /** Epoch ms the bake was made, shown in the UI. */
  bakedAt: number;
  /** Length of the rendered clip, in bars. */
  bars: number;
  /** Cache key of the rendered AudioBuffer. */
  clipId: string;
}

export interface FreezeMeter {
  beats: number;
  /** Beat unit: 4 for a quarter note, 8 for an eighth. */
  unit: number;
}

export interface FreezeOptions {
  clipId: string;
  /** Rendered audio length in seconds (the bounce already includes its tail). */
  durationSeconds: number;
  /** Tempo at bake time — the clip is placed on that tempo's bar grid. */
  tempo: number;
  /** Meter at the clip start. Defaults to 4/4. */
  meter?: FreezeMeter;
  now: number;
  /** Name to show on the rendered clip. */
  clipName?: string;
}

/**
 * Bars for a rendered clip, rounded UP to a quarter bar because arrangement
 * clips snap to quarter bars — a 3.02-bar render must not be truncated.
 *
 * The bar length follows the song meter: a 3/4 or 6/8 render is not four
 * quarter notes long.
 */
export function frozenClipBars(
  durationSeconds: number,
  tempo: number,
  meter: FreezeMeter = { beats: 4, unit: 4 },
): number {
  const safeTempo = Number.isFinite(tempo) && tempo > 0 ? tempo : 120;
  const beats =
    Number.isFinite(meter?.beats) && meter.beats > 0 ? meter.beats : 4;
  const roundedUnit = Math.round(meter?.unit ?? 4);
  const unit = [2, 4, 8, 16].includes(roundedUnit) ? roundedUnit : 4;
  const secondsPerBar = (60 / safeTempo) * beats * (4 / unit);
  const rawBars = Math.max(0, durationSeconds) / secondsPerBar;
  return Math.max(0.25, Math.ceil(rawBars * 4) / 4);
}

export function isTrackFrozen(
  track: Pick<TrackModel, "id"> & { frozenBackup?: FrozenTrackBackup },
): boolean {
  return !!track.frozenBackup;
}

/**
 * Replace a MIDI/drum track's pattern with one rendered audio clip.
 *
 * The notes and clips are moved into `frozenBackup` rather than deleted, so
 * thawing is a restore, not a re-generation. `steps` is zeroed so the Channel
 * Rack and drum pads visibly stop showing live pattern data for a baked track.
 */
export function buildFrozenTrack(
  track: TrackModel,
  options: FreezeOptions,
): TrackModel {
  if (track.frozenBackup) return track;
  const bars = frozenClipBars(
    options.durationSeconds,
    options.tempo,
    options.meter,
  );
  const backup: FrozenTrackBackup = {
    notes: track.notes ?? [],
    steps: track.steps ?? [],
    clips: track.clips ?? [],
    activePatternSlotId: track.activePatternSlotId,
    fxSlots: track.fxSlots ?? [],
    pluginIds: track.pluginIds ?? [],
    bypassedPluginIds: track.bypassedPluginIds ?? [],
    bakedAt: options.now,
    bars,
    clipId: options.clipId,
  };

  const clip = {
    id: options.clipId,
    name: options.clipName ?? `${track.name} (frozen)`,
    start: 0,
    length: bars,
    type: "audio" as const,
    audioRefId: options.clipId,
    // Freeze renders before the live channel: phase, cutoff, sends, VCA,
    // pan/law and the fader are not baked, so they run once at playback.
    clipGain: 1,
  } as TrackModel["clips"][number];

  return {
    ...track,
    notes: [],
    steps: new Array(Math.max(1, track.steps?.length ?? 64)).fill(false),
    clips: [clip],
    // The macro insert rack and live WASM plugin chain are baked into the
    // clip. Keeping them live would process the same inserts twice on every
    // frozen playback.
    fxSlots: [],
    pluginIds: [],
    bypassedPluginIds: [],
    frozenBackup: backup,
  } as TrackModel;
}

/** Put the original pattern, notes and clips back. */
export function restoreFrozenTrack(track: TrackModel): TrackModel {
  const backup = track.frozenBackup;
  if (!backup) return track;
  const { frozenBackup: _dropped, ...rest } = track;
  return {
    ...(rest as TrackModel),
    notes: backup.notes,
    steps: backup.steps,
    clips: backup.clips,
    activePatternSlotId: backup.activePatternSlotId,
    fxSlots: backup.fxSlots ?? rest.fxSlots ?? [],
    pluginIds: backup.pluginIds ?? rest.pluginIds ?? [],
    bypassedPluginIds: backup.bypassedPluginIds ?? rest.bypassedPluginIds ?? [],
  };
}
