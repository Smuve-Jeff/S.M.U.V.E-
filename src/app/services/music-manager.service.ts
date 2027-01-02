import {
  Injectable,
  inject,
  signal,
  computed,
  effect,
  Injector,
} from '@angular/core';
import { AudioEngineService } from './audio-engine.service';
import {
  SampleStreamer,
  createBlobSampleStreamer,
  isLiveSampleStreamer,
  normalizeRestoredClipStreamer,
} from './sample-streamer.service';
import { ProjectService } from './project.service';
import { HistoryService } from './history.service';
import { PluginStoreService } from './plugin-store.service';
import {
  InstrumentsService,
  synthParamsForPreset,
} from './instruments.service';
import { StemSeparationService } from './stem-separation.service';
import { IdeaRecipe, IdeaTrack } from './ideas-generator.service';
import { StudioRecordingEngineService } from '../studio/studio-recording-engine.service';
import { LoggingService } from './logging.service';
import { NotificationService } from './notification.service';
import {
  isTrackAudibleUnderSolo,
  isTrackIsolatedBySolo,
} from './mix-routing.util';
import { StudioDeviceProfileService } from './studio-device-profile.service';
import {
  copyPatternName,
  isSamePattern,
  planPatternDelete,
} from '../studio/pattern-slots.util';
import { TakeManagerService } from './take-manager.service';
import { AutomationService } from '../studio/automation.service';
import type { LivePerformanceState } from './live-engine.service';
import { OfflineBounceService } from '../studio/offline-bounce.service';
import { AudioImportService } from '../studio/audio-import.service';
import { buildFrozenTrack, restoreFrozenTrack } from '../studio/track-freeze.util';
import { takePlacementFor } from '../studio/recorded-take-placement.util';
import { isAuxBusId, type AuxBusId } from '../utils/aux-bus-effects.util';
import { Project, StudioTrack, StudioClip, TrackType } from '../types/studio.types';
import {
  TICKS_PER_STEP,
  ratchetOffsetTicks,
  stepTiming,
  stepsToTicks,
  swingDelayTicks,
  type StepTiming,
} from '../studio/timing/ppq';

export interface TrackNote {
  id: string;
  midi: number;
  step: number;
  length: number;
  velocity: number;
  params?: any;
  probability?: number;
  isSlide?: boolean;
  /** Pro Precision: micro-timing offset in steps (±0.5 = half-step swing) */
  microOffset?: number;
  /** Pro Precision: pitch bend in semitones (±12 = one octave) */
  pitchBend?: number;
  /** CC 1 — modulation wheel (0..1) */
  modulation?: number;
  /** CC 11 — expression (0..1) */
  expression?: number;
  /** Channel aftertouch per-note (0..1) */
  aftertouch?: number;
  /** MPE CC74 per-note timbre (0..1). Perceived as spectral brightness. */
  timbre?: number;
  /** Pro Precision: articulation style */
  articulation?:
    | 'normal'
    | 'staccato'
    | 'legato'
    | 'portamento'
    | 'pizzicato'
    | 'accent';
  /** Pro Precision: note pan override (-1..1) */
  notePan?: number;
  /** Stamped chord that owns this note; absent on free notes. */
  chordId?: string;
}

/** A non-destructive chord stamped in the piano roll. */
export interface ChordStamp {
  id: string;
  rootMidi: number;
  step: number;
  length: number;
  quality: string;
  velocity: number;
  /** Optional chord-editor voicing; changing quality keeps the voicing. */
  voicing?: 'close' | 'open' | 'wide';
}

/** Semitone offsets for every chord quality used by the three stamp tools. */
export const CHORD_STAMP_INTERVALS: Record<string, number[]> = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  maj: [0, 4, 7],
  min: [0, 3, 7],
  min7: [0, 3, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  dom7: [0, 4, 7, 10],
  '7': [0, 4, 7, 10],
  sus4: [0, 5, 7],
  sus2: [0, 2, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  m11: [0, 3, 7, 10, 14, 17],
  '7sus4': [0, 5, 7, 10],
  '7alt': [0, 4, 7, 10, 14],
  '13': [0, 4, 7, 10, 14, 17],
};

export interface RandomizeTrackOptions {
  /** First step of the window to regenerate. */
  startStep?: number;
  /** Number of steps in the generated window. */
  steps?: number;
  /** Onset grid inside the window, in steps. */
  grid?: number;
  /** Chance of a note on each grid slot (0.05..1). */
  density?: number;
  /** Register centre for the generated melody. */
  baseMidi?: number;
  /** Allowed pitch classes; empty or absent means chromatic. */
  pitchClasses?: number[];
  /** Optional random source for deterministic tests. */
  rng?: () => number;
}

/** Last note handed to the scheduler, for the live PPQ diagnostics panel. */
export interface ScheduledNoteTiming {
  trackId: string;
  trackName: string;
  step: number;
  offsetTicks: number;
  absoluteTick: number;
  durationTicks: number;
  bpm: number;
  scheduledTime: number;
}

/** Shape applied to a velocity ramp's first-to-last progression. */
export type VelocityCurve = 'linear' | 'ease-in' | 'ease-out' | 's-curve';

/**
 * Map a 0..1 ramp position through one of the supported velocity curves.
 *
 * The ramp still spans the same low/high velocity range; the curve only decides
 * how quickly it moves through that range. Unknown values fall back to linear
 * so persisted or older callers cannot produce NaN velocities.
 */
export function shapeVelocityPosition(
  position: number,
  curve: VelocityCurve
): number {
  const t = Math.max(0, Math.min(1, position));
  switch (curve) {
    case 'ease-in':
      return t * t;
    case 'ease-out':
      return 1 - (1 - t) * (1 - t);
    case 's-curve':
      return t * t * (3 - 2 * t);
    default:
      return t;
  }
}

/** Number of evenly spaced retriggers within one drum step. */
export function drumRatchetCount(params: any): number {
  const value = Number(params?.ratchet);
  return Number.isFinite(value) ? Math.max(1, Math.min(4, Math.round(value))) : 1;
}

export interface FxSlot {
  id: string;
  type: string;
  params: any;
  enabled: boolean;
}

/**
 * Macro FX slot type → native DSP plugin id (see the plugin registry in
 * `studio/effects/plugin-interface`).
 *
 * Only types with a real implementation are listed. `Filter` and `Limiter` are
 * offered by the rack's Add Effect menu but have no plugin behind them, so they
 * stay data-only instead of pretending to process audio.
 */
import { bindFxSlotParams } from "../studio/effects/fx-param-specs";

export const FX_TYPE_TO_PLUGIN_ID: Record<string, string> = {
  Reverb: 'smuve.reverb.v1',
  Delay: 'smuve.delay.v1',
  Compressor: 'smuve.compressor.v1',
  EQ: 'smuve.eq.v1',
  Saturation: 'smuve.distortion.v1',
  Chorus: 'smuve.chorus.v1',
};

export interface PatternVersion {
  id: string;
  name: string;
  steps: boolean[];
  notes: TrackNote[];
  chordStamps?: ChordStamp[];
}

/** What a cell waits for before it starts. `null`/missing means grid default. */
export type LaunchQuantize = "none" | "1bar" | "2bar" | "4bar";

/**
 * How a clip reacts to a second tap while it is already playing.
 * `repeat` loops until replaced (the default), `toggle` stops that channel on
 * the second tap, and `trigger` plays one pattern cycle then stops it.
 */
export type ClipLaunchMode = "trigger" | "toggle" | "repeat";

/**
 * Per-scene follow behaviour. A scene with a rule ignores the global Follow
 * toggle: `loop` holds that scene until the artist launches another, while
 * `advance` moves on after its own bar count. Scenes without a rule inherit the
 * global toggle and interval.
 */
export type SceneFollowMode = "loop" | "advance";

export interface SceneFollowRule {
  mode: SceneFollowMode;
  /** Bars before advancing; only meaningful for `advance` (1–32). */
  bars?: number;
}

export interface PatternSlot {
  id: string;
  name: string;
  activeVersionId: string;
  versions: PatternVersion[];
  /**
   * Per-cell launch quantization, stored on the pattern itself so it travels
   * with the project and every Scene cell referencing this slot inherits it.
   */
  launchQuantize?: LaunchQuantize | null;
  /**
   * Pattern loop length in bars for this slot; null/absent lets the pattern
   * run for the track or transport span. One bar lets a short clip repeat
   * inside a longer scene or arrangement window.
   */
  loopBars?: number | null;
  /** Per-clip launch mode; null/absent means `repeat`. */
  launchMode?: ClipLaunchMode | null;
}

export interface SongSection {
  id: string;
  name: string;
  start: number;
  length: number;
  color?: string;
}

export interface PerformerScene {
  id: string;
  name: string;
  color: string;
}

export interface GlobalChord {
  root: string;
  quality: string;
  steps?: number[];
}

/**
 * Sentinel clip used while a live scene is launched: scene playback follows the
 * channel's live pattern instead of the arrangement's clip windows, so what was
 * launched is what is heard (an audio channel keeps its arrangement clips).
 */
const LIVE_SCENE_CLIP: StudioClip = {
  start: 0,
  length: Number.POSITIVE_INFINITY,
  type: "midi",
} as StudioClip;

/**
 * One entry on the clip clipboard: the clip material plus the track it came
 * from, so a paste onto a different track knows whether its pattern slot id
 * still means anything there.
 */
export interface ClipClipboardEntry {
  clip: Omit<StudioClip, "id">;
  sourceTrackId: string;
}

/**
 * One extra timbre layered on a track's main instrument. Every note on the
 * track plays through the main preset and through each enabled layer, with
 * its own transpose, key range and optional synth patch.
 */
export interface InstrumentLayer {
  id: string;
  instrumentId: string;
  /** Linear level multiplier applied to note velocity (0..1). */
  gain: number;
  /** Semitone offset added to every note (-24..24). */
  transpose: number;
  /** Inclusive MIDI key range this layer responds to. */
  lowNote: number;
  highNote: number;
  enabled?: boolean;
  /** Captured patch for synth presets; sample presets keep their sample maps. */
  synthParams?: any;
}

export interface TrackModel extends StudioTrack {
  id: string;
  instrumentId: string;
  /** Extra instrument layers played with the main preset; absent on old projects. */
  instrumentLayers?: InstrumentLayer[];
  notes: TrackNote[];
  /** Chord objects stamped in the piano roll; notes reference them by chordId. */
  chordStamps?: ChordStamp[];
  steps: boolean[];
  fxSlots: FxSlot[];
  /** Sprint B1 Phase 2 — WASM plugin inserts on this track's live chain. */
  pluginIds?: string[];
  /**
   * Live plugin ids that stay in the chain but are removed from the audio
   * graph. Kept separate from `pluginIds` so bypass is reversible and does
   * not look like an uninstall.
   */
  bypassedPluginIds?: string[];
  /**
   * A/B override: true while every insert is temporarily bypassed. Individual
   * slot/plugin bypass choices are preserved so disengaging A/B restores the
   * exact previous chain without writing a second set of edits.
   */
  insertsBypassed?: boolean;
  synthParams?: any;
  gain: number;
  sendA: number;
  sendB: number;
  /** Aux C (chorus) and Aux D (room) sends; older saved tracks omit them. */
  sendC?: number;
  sendD?: number;
  /** Aux E-H sends; older saved tracks omit them and default to 0. */
  sendE?: number;
  sendF?: number;
  sendG?: number;
  sendH?: number;
  /** Pro: Phase inversion state */
  phaseInvert?: boolean;
  /**
   * Solo-safe: this channel stays audible while other channels are soloed.
   * Used for talkback, a click/guide track, or a return that must not vanish
   * under a solo.
   */
  soloSafe?: boolean;
  /** Pro: Stereo Width amount (-1..1); 0 is neutral, -1 is mono. */
  stereoWidth?: number;
  /** Pro: Map of auxBusId -> level (0..1) */
  auxSends?: Record<string, number>;
  /** VCA bus assignment. null = unassigned. Set via mixer.component onAssignTrackToVca. */
  vcaId?: string | null;
  activePatternSlotId?: string | null;
  patternSlots?: PatternSlot[];
  swingAmount?: number;
  /** Per-channel swing as a fraction of a sixteenth note (0..0.75). */
  drumSwing?: number;
  /** Optional per-channel cycle in sixteenth-note steps; absent uses the transport length. */
  drumPatternLength?: number;
  collapsed?: boolean;
  /**
   * Present while the track is frozen: its pattern/notes were replaced by one
   * rendered audio clip, and this backup is what un-freezing restores.
   */
  frozenBackup?: import("../studio/track-freeze.util").FrozenTrackBackup;
}

const clampPan = (value: number): number => Math.max(-1, Math.min(1, value));

/**
 * Clamp `pan` and `stereoWidth` independently. They are separate controls:
 * pan places the channel, width changes the mid/side stereo image. Absent
 * fields stay absent for minimal legacy records.
 */
export function normalizeTrackPanWidth<
  T extends { pan?: number; stereoWidth?: number },
>(track: T): T {
  const hasPan = typeof track.pan === 'number' && Number.isFinite(track.pan);
  const hasWidth =
    typeof track.stereoWidth === 'number' && Number.isFinite(track.stereoWidth);
  if (!hasPan && !hasWidth) return track;
  const next: any = { ...track };
  if (hasPan) next.pan = clampPan(track.pan as number);
  if (hasWidth) next.stereoWidth = clampPan(track.stereoWidth as number);
  return next as T;
}

@Injectable({
  providedIn: 'root',
})
export class MusicManagerService {
  public static readonly DRUM_TRACK_ID = 'track_drums_100';

  public engine = inject(AudioEngineService);
  public activePatternSlotId = signal('slot-0');
  public patternSlots = signal([{ id: 'slot-0', name: 'Pattern 1' }]);

  private projectService = inject(ProjectService);
  private history = inject(HistoryService);
  private instruments = inject(InstrumentsService);
  private pluginStore = inject(PluginStoreService);
  private deviceProfile = inject(StudioDeviceProfileService, { optional: true });
  private recordingEngine = inject(StudioRecordingEngineService);
  private stemSplitter = inject(StemSeparationService);
  private logger = inject(LoggingService);
  private notify = inject(NotificationService, { optional: true });
  /** Sprint A3 Phase 4 — comp/take source for active-take playback. */
  private takeManager = inject(TakeManagerService);
  private automation = inject(AutomationService);
  /**
   * Lazy-resolved services that (transitively) depend on MusicManagerService
   * (OfflineBounceService and AudioImportService both inject it). Resolving
   * via the Injector at call time avoids the Angular circular-DI deadlock.
   */
  private readonly injector = inject(Injector);
  private get offlineBounce(): OfflineBounceService {
    return this.injector.get(OfflineBounceService);
  }
  private get audioImporter(): AudioImportService {
    return this.injector.get(AudioImportService);
  }

  /**
   * AudioBuffer cache for stem-derived audio clips.
   *
   * `clone()` (used by HistoryService via JSON.parse/stringify) destroys
   * AudioBuffers because they're not JSON-serializable. Storing the raw
   * buffers here — keyed by clip id — keeps them alive across undo/redo.
   */
  public stemAudioCache = new Map<string, AudioBuffer>();

  tracks = signal<TrackModel[]>([]);
  selectedTrackId = signal<string | null>(null);
  /** Keeps chord ids unique when several chords are stamped in one tick. */
  private chordStampNonce = 0;

  /**
   * Device ceilings are enforced at the authoring boundary. Restored projects
   * are allowed to load above budget so opening a session never deletes work;
   * the live rack simply instantiates the permitted number of inserts.
   */
  readonly trackLimit = computed(
    () => this.deviceProfile?.budget().maxTracks ?? Number.POSITIVE_INFINITY,
  );
  readonly effectLimit = computed(
    () =>
      this.deviceProfile?.budget().maxActiveEffects ?? Number.POSITIVE_INFINITY,
  );
  readonly atTrackLimit = computed(
    () => this.tracks().length >= this.trackLimit(),
  );

  /** True when another track can be authored on this device class. */
  canAddTrack(additional = 1): boolean {
    return this.tracks().length + Math.max(0, additional) <= this.trackLimit();
  }

  /** Latched global A/B state for every track insert chain. */
  readonly globalInsertsBypassed = signal(false);
  /** Momentary global A/B state, held only while the control is pressed. */
  readonly momentaryGlobalInsertsBypassed = signal(false);
  /** A temporary wet/dry override used while Match A/B measures both sides. */
  private readonly abMeasurementState = signal<'wet' | 'dry' | null>(null);
  /** Effective global A/B state: latch, momentary hold, or calibration override. */
  readonly isGlobalInsertsBypassed = computed(() => {
    const measured = this.abMeasurementState();
    if (measured !== null) return measured === 'dry';
    return this.globalInsertsBypassed() || this.momentaryGlobalInsertsBypassed();
  });

  /** True when the bypassed path is trimmed to the processed path's level. */
  readonly abLevelMatchEnabled = signal(false);
  /** Trim applied to the bypassed path; zero while processed inserts are active. */
  readonly abLevelMatchGainDb = signal(0);
  readonly abLevelMatchBusy = signal(false);
  readonly abLevelMatchError = signal<string | null>(null);

  /** Per-strip A/B match state, keyed by track id. */
  readonly trackAbLevelMatchEnabled = signal<Record<string, boolean>>({});
  readonly trackAbLevelMatchGainDb = signal<Record<string, number>>({});
  readonly trackAbLevelMatchBusy = signal<string | null>(null);
  readonly trackAbLevelMatchError = signal<Record<string, string>>({});
  private readonly trackAbMeasurementState = signal<{
    trackId: string;
    state: 'wet' | 'dry';
  } | null>(null);

  /** True when this track is silent because either A/B layer is engaged. */
  isTrackInsertsBypassed(track: {
    id?: string;
    insertsBypassed?: boolean;
  }): boolean {
    const measured = this.trackAbMeasurementState();
    if (measured && track.id && measured.trackId === track.id) {
      return measured.state === 'dry';
    }
    return this.isGlobalInsertsBypassed() || track.insertsBypassed === true;
  }

  isTrackAbLevelMatchEnabled(trackId: string): boolean {
    return this.trackAbLevelMatchEnabled()[trackId] === true;
  }

  getTrackAbLevelMatchGainDb(trackId: string): number {
    return this.trackAbLevelMatchGainDb()[trackId] ?? 0;
  }

  isTrackAbLevelMatchBusy(trackId: string): boolean {
    return this.trackAbLevelMatchBusy() === trackId;
  }

  /** Enabled macro slots + enabled live plugin inserts on this track. */
  activeEffectCount(trackId: string): number {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    if (!track || this.isTrackInsertsBypassed(track)) return 0;
    return (
      (track.fxSlots ?? []).filter((slot) => slot.enabled !== false).length +
      this.activePluginIds(track).length
    );
  }

  /** Live plugins that are installed (i.e. not individually bypassed). */
  private installedPluginIds(track: TrackModel): string[] {
    const bypassed = new Set(track.bypassedPluginIds ?? []);
    return (track.pluginIds ?? []).filter((id) => !bypassed.has(id));
  }

  /** Live plugins currently processing audio; either A/B layer can mute. */
  private activePluginIds(track: TrackModel): string[] {
    return this.isTrackInsertsBypassed(track)
      ? []
      : this.installedPluginIds(track);
  }

  canAddEffect(trackId: string, additional = 1): boolean {
    return (
      this.activeEffectCount(trackId) + Math.max(0, additional) <=
      this.effectLimit()
    );
  }
  /**
   * Default launch boundary for Session cells without their own override.
   * Project state, not a component preference: it is captured in the project
   * bundle so reopening a set keeps the same launch feel.
   */
  launchQuantize = signal<LaunchQuantize>("none");
  /**
   * Solo-in-place isolation (default on). With it on, solo also cuts every
   * non-soloed source channel at its engine fader, so ringing notes, audio
   * clips and sends stop immediately while the soloed channel keeps its full
   * inserts, fader, pan, sends and bus path. Saved with the mix state.
   */
  soloInPlace = signal(true);
  /** Source channels currently muted at the engine fader only because of solo. */
  private soloIsolatedTrackIds = new Set<string>();
  currentStep = signal(0);
  activeSceneId = signal<string | null>(null);
  takesExpanded = signal<Record<string, boolean>>({});

  /**
   * Cross-link request: one component (Arrangement, DrumMachine) asks the
   * Studio shell to jump into another view (typically piano-roll) with a
   * specific track selected and an optional note range to spotlight.
   *
   * The `timestamp` lets observers dedupe / detect newly emitted
   * requests without comparing deep object identity.
   */
  /** Public accessor for the current project name — used by AiService */
  get projectName(): string {
    return this.projectService.currentProject()?.name || 'Untitled';
  }

  crossLinkRequest = signal<{
    view: 'piano-roll';
    trackId: string;
    noteRange?: { startStep: number; endStep: number };
    label?: string;
    timestamp: number;
  } | null>(null);

  requestCrossLink(req: {
    view: 'piano-roll';
    trackId: string;
    noteRange?: { startStep: number; endStep: number };
    label?: string;
  }) {
    this.crossLinkRequest.set({ ...req, timestamp: Date.now() });
  }

  clearCrossLink() {
    this.crossLinkRequest.set(null);
  }

  /**
   * Sprint A4 — reactive bridge from the arrangement's `structure` (the
   * SongSection list edited in arrangement-view) to the audio engine's
   * `songLengthSteps` signal. Recomputes on every structure change and
   * pushes the larger of structure total / activeLoopBars / arrangement end
   * so the song-stop boundary always follows the arrangement. Result is
   * clamped to a minimum of 4 bars so pattern-mode fallback below never
   * produces a 0-length song.
   */
  /**
   * Last occupied bar in the arrangement (clips and notes), rounded up.
   * Song length must follow the content, not the 64-bar default loop, or a
   * clip dragged past bar 64 would play but never be reachable by the loop
   * markers and playback would stop before it.
   */
  readonly arrangementEndBar = computed(() => {
    let end = 0;
    for (const track of this.tracks()) {
      for (const clip of track.clips ?? []) {
        end = Math.max(end, (clip.start ?? 0) + Math.max(0.001, clip.length ?? 4));
      }
      for (const note of track.notes ?? []) {
        end = Math.max(
          end,
          this.barsForEndStep((note.step ?? 0) + (note.length ?? 0)),
        );
      }
    }
    return Math.ceil(end);
  });

  /** End of the SongSection structure in bars (0 when no sections exist). */
  readonly songStructureEnd = computed(() =>
    (this.structure() ?? []).reduce(
      (sum, s) => sum + Math.max(0, s?.length ?? 0),
      0
    ),
  );

  private structureSongLengthEffect = effect(() => {
    const fromStructure = this.songStructureEnd();
    // +1 bar so the final bar's tail is inside the song, not clipped by it.
    const bars = Math.max(
      4,
      fromStructure,
      this.activeLoopBars(),
      this.arrangementEndBar() + 1
    );
    this.engine.setSongLengthSteps(
      this.engine.stepsForBars?.(0, bars) ?? bars * 16,
    );
  });
  /** Explicit loop/export floor. 0 means the song length follows content. */
  activeLoopBars = signal(0);
  structure = signal<SongSection[]>([
    { id: 'intro', name: 'Intro', start: 0, length: 4 },
    { id: 'verse', name: 'Verse', start: 4, length: 8 },
    { id: 'chorus', name: 'Chorus', start: 12, length: 8 },
    { id: 'outro', name: 'Outro', start: 20, length: 4 },
  ]);
  chords = signal<GlobalChord[]>([]);
  performerScenes = signal<PerformerScene[]>([]);
  /**
   * The live rig that is not per-track. The engine is authoritative for chord
   * mode, scale and repeat; this mirrors it for saves and holds the values the
   * engine does not own (octave, chord-stamp type).
   */
  livePerformance = signal<LivePerformanceState>({
    smartChords: false,
    chordLatch: false,
    scaleLock: false,
    scaleMode: 'major',
    scaleRoot: 0,
    arpEnabled: false,
    arpRate: '8n',
    arpPattern: 'up',
    arpLatch: false,
    arpSwing: 0,
    arpHumanize: 0,
    octave: 0,
    chordType: 'minor',
  });

  setLivePerformance(state: Partial<LivePerformanceState>): void {
    this.livePerformance.update((current) => ({ ...current, ...state }));
  }

  // ── Live scene launching (pattern grid performance) ─────────────────
  /** Column most recently launched from the pattern/scene grid. */
  activeSceneColumn = signal<number | null>(null);
  /**
   * True while playback follows the launched scene rather than the arrangement
   * clip windows. Song mode always wins: switching to Song clears it.
   */
  scenePlaybackActive = signal(false);
  /**
   * Follow actions: launch the next scene after `sceneFollowBars` bars.
   * Persisted with the project so a live set reopens with its scene-advance
   * behavior intact.
   */
  sceneFollowEnabled = signal(false);
  sceneFollowBars = signal(4);
  /**
   * Per-scene overrides keyed by scene identity (see `sceneIdentity`), not by
   * column, so inserting or deleting a scene never moves a rule onto its
   * neighbour. Kept beside the global follow settings because both describe how
   * the launched scene ends.
   */
  sceneFollowRules = signal<Record<string, SceneFollowRule>>({});
  /**
   * Per-scene tempo overrides keyed by scene identity (the scene's leftmost
   * pattern slot), so an override stays with its scene through column edits.
   */
  sceneTempoOverrides = signal<Record<string, number>>({});
  /** Song tempo the set returns to after an overridden scene stops. */
  sceneBaseTempo = signal(120);
  /** Live stopped channels (toggle mode / finished one-shot trigger). */
  private liveStoppedSlots = signal<Record<string, string>>({});
  /** Steps left for a `trigger` clip before its channel stops. */
  private oneShotStates = new Map<string, { slotId: string; remaining: number }>();
  /** Bars elapsed since the current scene was launched. */
  private sceneBarsElapsed = 0;
  projectLoaded = signal(true);
  /** Latest scheduled note, read by the timing diagnostics overlay. */
  readonly lastScheduledNote = signal<ScheduledNoteTiming | null>(null);

  selectedTrack = computed(
    () => this.tracks().find((t) => t.id === this.selectedTrackId()) || null
  );

  constructor() {
    this.automation.registerTrackFallbackHandler((trackId, parameter) =>
      this.restoreTrackLaneFallback(trackId, parameter),
    );
    this.setupProjectSync();
    this.engine.onPreparePlayback = () => this.preparePlaybackSamples();
    this.engine.onScheduleStep = (
      step,
      time,
      duration,
      patternStep,
      resumeAudio,
      timing,
    ) => {
      this.currentStep.set(step);
      this.playStep(step, time, duration, patternStep, resumeAudio, timing);
    };

    // Song mode is the arrangement: entering it leaves the live scene behind so
    // the timeline is what plays.
    effect(() => {
      const mode = (this.engine as any).playMode;
      if (typeof mode !== "function") return;
      if (mode() !== "song") return;
      if (this.scenePlaybackActive()) this.stopScenePlayback();
    });
  }

  /**
   * Extra per-step renderers — the AI session musicians (and anything else that
   * needs to read the transport without owning it). MusicManagerService stays
   * the single scheduler; observers run *after* the arranged parts, so a
   * generated note can never mute or delay the arrangement.
   */
  private stepObservers = new Set<
    (step: number, time: number, duration: number) => void
  >();

  /** Register a per-step observer. Returns an unsubscribe function. */
  onStep(
    observer: (step: number, time: number, duration: number) => void
  ): () => void {
    this.stepObservers.add(observer);
    return () => this.stepObservers.delete(observer);
  }

  private notifyStepObservers(
    step: number,
    time: number,
    duration: number
  ): void {
    for (const observer of this.stepObservers) {
      try {
        observer(step, time, duration);
      } catch (error) {
        // A jam must never break the transport.
        this.logger.warn('MusicManager: step observer failed', error);
      }
    }
  }

  private setupProjectSync() {
    effect(
      () => {
        const project = this.projectService.currentProject();
        if (project && this.tracks().length === 0) {
          this.tracks.set(
            ((project.tracks || []) as any[]).map(normalizeTrackPanWidth) as any,
          );
          this.engine.tempo.set(project.bpm || 120);
          this.sceneBaseTempo.set(project.bpm || 120);
          if (Array.isArray(project.timeSignature)) {
            this.engine.setTimeSignature(
              project.timeSignature[0],
              project.timeSignature[1],
            );
          }
          this.history.clear();
        }
      }
    );
  }

  // ── History-aware mutation primitives ──────────────────────────────

  /** Run a regular (non-coalesced) reversible command. */
  private runCommand(name: string, execute: () => void, undo: () => void) {
    this.history.execute({ name, execute, undo });
  }

  /** Run a coalesced command — merges with previous on matching mergeKey. */
  private runMerge(
    mergeKey: string,
    name: string,
    execute: () => void,
    undo: () => void
  ) {
    this.history.coalesce({ name, execute, undo, mergeKey });
  }

  /**
   * Deep-clone plain-object arrays (notes, clips, tracks).
   *
   * Optional track fields (eqData, fxSlots, ...) can be absent, and
   * JSON.stringify(undefined) yields undefined — parsing that throws. Undo
   * capture in applyTrackPatch clones whatever keys a patch touches, so an
   * absent key must clone to itself rather than crash the edit.
   */
  private clone<T>(v: T): T {
    if (v === undefined) return v;
    return JSON.parse(JSON.stringify(v));
  }

  /** Default one-slot pattern rack attached to a fresh track. */
  private createDefaultSlots(): PatternSlot[] {
    return [
      {
        id: 'slot-0',
        name: 'Pattern 1',
        activeVersionId: 'v1',
        versions: [
          {
            id: 'v1',
            name: 'v1',
            steps: new Array(64).fill(false),
            notes: [],
          },
        ],
      },
    ];
  }

  // ── Project lifecycle ──────────────────────────────────────────────

  newProject(skipDefaults = false) {
    const oldTracks = this.clone(this.tracks());
    const oldSelected = this.selectedTrackId();
    const oldLaunchQuantize = this.launchQuantize();
    const oldSoloInPlace = this.soloInPlace();
    const oldFollowEnabled = this.sceneFollowEnabled();
    const oldFollowBars = this.sceneFollowBars();
    const oldFollowRules = { ...this.sceneFollowRules() };
    const oldTempoOverrides = { ...this.sceneTempoOverrides() };
    const oldBaseTempo = this.sceneBaseTempo();
    this.runCommand(
      'New Project',
      () => {
        this.tracks.set([]);
        this.selectedTrackId.set(null);
        this.launchQuantize.set("none");
        this.soloInPlace.set(true);
        this.sceneFollowEnabled.set(false);
        this.sceneFollowBars.set(4);
        this.sceneFollowRules.set({});
        this.sceneTempoOverrides.set({});
        this.sceneBaseTempo.set(this.engine.tempo());
        this.liveStoppedSlots.set({});
        this.oneShotStates.clear();
        this.engine.stop();
        if (!skipDefaults) {
          this.addTrack('Piano', 'grand-piano');
          this.addTrack('Drums', 'trap-808-elite', 'drum');
        }
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.set(this.clone(oldTracks));
        this.selectedTrackId.set(oldSelected);
        this.launchQuantize.set(oldLaunchQuantize);
        this.soloInPlace.set(oldSoloInPlace);
        this.sceneFollowEnabled.set(oldFollowEnabled);
        this.sceneFollowBars.set(oldFollowBars);
        this.sceneFollowRules.set(oldFollowRules);
        this.sceneTempoOverrides.set(oldTempoOverrides);
        this.sceneBaseTempo.set(oldBaseTempo);
        this.liveStoppedSlots.set({});
        this.oneShotStates.clear();
        this.syncSoloIsolation();
      }
    );
    this.history.clear();
  }

  /** Set the Session grid's default launch boundary. */
  setLaunchQuantize(value: LaunchQuantize): LaunchQuantize {
    const next: LaunchQuantize =
      value === "1bar" || value === "2bar" || value === "4bar"
        ? value
        : "none";
    this.launchQuantize.set(next);
    return next;
  }

  setSceneFollowEnabled(enabled: boolean): boolean {
    this.sceneFollowEnabled.set(!!enabled);
    return this.sceneFollowEnabled();
  }

  /** Follow interval is 1–32 bars; anything else is clamped, not stored raw. */
  setSceneFollowBars(bars: number): number {
    const next = Math.min(32, Math.max(1, Math.floor(Number(bars) || 1)));
    this.sceneFollowBars.set(next);
    return next;
  }

  /**
   * Stable identity for a scene column: the leftmost pattern slot that owns it.
   * Slot ids never change when columns shift, so a rule stored against this key
   * follows its scene through inserts and deletes. A column with no pattern
   * slot on any channel is not a scene and has no identity.
   */
  sceneIdentity(column: number): string | null {
    if (!Number.isInteger(column) || column < 0) return null;
    for (const track of this.tracks()) {
      if (track.type === "audio") continue;
      const slot = track.patternSlots?.[column];
      if (slot) return slot.id;
    }
    return null;
  }

  /** The rule saved for a scene column, or null when it inherits the global. */
  sceneFollowRule(column: number): SceneFollowRule | null {
    const key = this.sceneIdentity(column);
    if (!key) return null;
    const rule = this.sceneFollowRules()[key];
    return rule ? { ...rule } : null;
  }

  /**
   * Save or clear one scene's follow rule. `null` returns the scene to the
   * global toggle. Advance bars are clamped like the global interval.
   */
  setSceneFollowRule(
    column: number,
    rule: SceneFollowRule | null,
  ): SceneFollowRule | null {
    const key = this.sceneIdentity(column);
    if (!key) return null;
    const next = { ...this.sceneFollowRules() };
    if (!rule) {
      delete next[key];
      this.sceneFollowRules.set(next);
      return null;
    }
    const mode: SceneFollowMode = rule.mode === "loop" ? "loop" : "advance";
    const saved: SceneFollowRule =
      mode === "advance"
        ? {
            mode,
            bars: Math.min(
              32,
              Math.max(1, Math.floor(Number(rule.bars) || this.sceneFollowBars())),
            ),
          }
        : { mode };
    next[key] = saved;
    this.sceneFollowRules.set(next);
    return { ...saved };
  }

  /**
   * Replace every rule at once (project restore). Malformed entries are dropped
   * rather than trusted, so an old or hand-edited bundle cannot arm a scene.
   *
   * Bundles saved before scene identity existed keyed rules by column, so a
   * numeric key is resolved through the current scene order; anything that no
   * longer maps is dropped instead of landing on the wrong scene.
   */
  setSceneFollowRules(rules: unknown): Record<string, SceneFollowRule> {
    const next: Record<string, SceneFollowRule> = {};
    if (rules && typeof rules === "object" && !Array.isArray(rules)) {
      const live = new Set<string>();
      const columns = this.sceneColumnCount();
      for (let column = 0; column < columns; column++) {
        const identity = this.sceneIdentity(column);
        if (identity) live.add(identity);
      }
      for (const [rawKey, value] of Object.entries(
        rules as Record<string, unknown>,
      )) {
        const key = /^\d+$/.test(rawKey)
          ? this.sceneIdentity(Number(rawKey))
          : rawKey;
        if (!key || !live.has(key)) continue;
        const raw = value as { mode?: unknown; bars?: unknown } | null;
        if (!raw || (raw.mode !== "loop" && raw.mode !== "advance")) continue;
        next[key] =
          raw.mode === "advance"
            ? {
                mode: "advance",
                bars: Math.min(
                  32,
                  Math.max(1, Math.floor(Number(raw.bars) || 1)),
                ),
              }
            : { mode: "loop" };
      }
    }
    this.sceneFollowRules.set(next);
    return next;
  }

  /** Drop rules whose scene no longer exists (a scene column was deleted). */
  pruneSceneFollowRules(): Record<string, SceneFollowRule> {
    const rules = this.sceneFollowRules();
    const live = new Set<string>();
    const columns = this.sceneColumnCount();
    for (let column = 0; column < columns; column++) {
      const key = this.sceneIdentity(column);
      if (key) live.add(key);
    }
    const next: Record<string, SceneFollowRule> = {};
    for (const [key, rule] of Object.entries(rules)) {
      if (live.has(key)) next[key] = rule;
    }
    this.sceneFollowRules.set(next);
    return next;
  }

  clearSceneFollowRules(): void {
    this.sceneFollowRules.set({});
  }

  /** Per-scene tempo override in BPM, or null when the scene uses song tempo. */
  sceneTempoOverride(column: number): number | null {
    const key = this.sceneIdentity(column);
    if (!key) return null;
    const bpm = this.sceneTempoOverrides()[key];
    return typeof bpm === "number" && Number.isFinite(bpm) ? bpm : null;
  }

  /**
   * Save or clear one scene's tempo override. Clamped to the engine's 20–300
   * BPM range and applied at once when that scene is playing.
   */
  setSceneTempoOverride(column: number, bpm: number | null): number | null {
    const key = this.sceneIdentity(column);
    if (!key) return null;
    const next = { ...this.sceneTempoOverrides() };
    let saved: number | null = null;
    if (bpm !== null && Number.isFinite(bpm)) {
      saved = Math.min(300, Math.max(20, Math.round(bpm * 10) / 10));
      next[key] = saved;
    } else {
      delete next[key];
    }
    this.sceneTempoOverrides.set(next);
    if (this.scenePlaybackActive() && this.activeSceneColumn() === column) {
      this.applyEngineTempo(saved ?? this.sceneBaseTempo());
    }
    return saved;
  }

  /** Restore per-scene tempo overrides from a project (malformed entries dropped). */
  setSceneTempoOverrides(overrides: unknown): Record<string, number> {
    const next: Record<string, number> = {};
    if (overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
      const live = new Set<string>();
      const columns = this.sceneColumnCount();
      for (let column = 0; column < columns; column++) {
        const identity = this.sceneIdentity(column);
        if (identity) live.add(identity);
      }
      for (const [rawKey, value] of Object.entries(
        overrides as Record<string, unknown>,
      )) {
        const key = /^\d+$/.test(rawKey)
          ? this.sceneIdentity(Number(rawKey))
          : rawKey;
        if (!key || !live.has(key)) continue;
        const bpm = Number(value);
        if (!Number.isFinite(bpm)) continue;
        next[key] = Math.min(300, Math.max(20, Math.round(bpm * 10) / 10));
      }
    }
    this.sceneTempoOverrides.set(next);
    return next;
  }

  /** Drop tempo overrides whose scene no longer exists. */
  pruneSceneTempoOverrides(): Record<string, number> {
    const overrides = this.sceneTempoOverrides();
    const live = new Set<string>();
    const columns = this.sceneColumnCount();
    for (let column = 0; column < columns; column++) {
      const key = this.sceneIdentity(column);
      if (key) live.add(key);
    }
    const next: Record<string, number> = {};
    for (const [key, bpm] of Object.entries(overrides)) {
      if (live.has(key)) next[key] = bpm;
    }
    this.sceneTempoOverrides.set(next);
    return next;
  }

  clearSceneTempoOverrides(): void {
    const active = this.activeSceneColumn();
    const wasOverridden =
      this.scenePlaybackActive() &&
      active !== null &&
      this.sceneTempoOverride(active) !== null;
    this.sceneTempoOverrides.set({});
    if (wasOverridden) this.applyEngineTempo(this.sceneBaseTempo());
  }

  private applyEngineTempo(bpm: number): number {
    const next = Math.min(300, Math.max(20, Math.round(bpm * 10) / 10));
    const engine: any = this.engine;
    if (typeof engine.setTempo === "function") engine.setTempo(next);
    else engine.tempo?.set?.(next);
    return next;
  }

  loadProject(snapshot: any) {
    if (!snapshot) return;
    this.logger.info('Loading project snapshot...');
    this.history.clear();
    // Sprint B2 Phase 1 — restore tracks + tempo first so the take-lane
    // restore lands on top of the correct arrangement.
    if (snapshot.tracks && Array.isArray(snapshot.tracks)) {
      this.tracks.set(
        this.clone(snapshot.tracks)
          .map(normalizeTrackPanWidth)
          .map((track: any) =>
            Array.isArray(track?.clips)
              ? {
                  ...track,
                  clips: track.clips.map((clip: any) =>
                    normalizeRestoredClipStreamer(clip),
                  ),
                }
              : track,
          ) as any,
      );
    }
    if (snapshot.bpm && typeof snapshot.bpm === 'number') {
      this.engine.tempo.set(snapshot.bpm);
      this.sceneBaseTempo.set(snapshot.bpm);
    }
    if (Array.isArray(snapshot.timeSignature)) {
      this.engine.setTimeSignature(
        snapshot.timeSignature[0],
        snapshot.timeSignature[1],
      );
    }
    // Sprint A3 Phase 5 — restore take-lane state saved in the snapshot.
    this.takeManager.restore(snapshot.takeState);
  }

  // ── Tracks ─────────────────────────────────────────────────────────

  addTrack(
    name: string,
    instrumentId: string,
    type: TrackType = 'midi',
  ): string | null {
    if (!this.canAddTrack()) {
      this.logger.warn(
        `Track budget reached (${this.trackLimit()}); "${name}" was not created.`,
      );
      this.notify?.show(
        `Track limit reached (${this.trackLimit()}). Remove a track before adding another.`,
        'warning',
      );
      return null;
    }
    // The drum kit is addressed by a well-known id (drum-machine kit state,
    // pad routing, swing). Derive it from the track TYPE as well as the
    // instrument id — no shipped preset id contains "drum" — but only for the
    // first drum channel, otherwise a second kit would collide on the id.
    const wantsDrumKit = type === 'drum' || instrumentId.includes('drum');
    const drumIdTaken = this.tracks().some(
      (t) => t.id === MusicManagerService.DRUM_TRACK_ID
    );
    const id =
      wantsDrumKit && !drumIdTaken
        ? MusicManagerService.DRUM_TRACK_ID
        : 'track_' + Date.now() + Math.random();
    const preset = this.instruments
      .getPresets()
      .find((p) => p.id === instrumentId);

    const newTrack: TrackModel = {
      id,
      name,
      type,
      instrumentId,
      muted: false,
      soloed: false,
      volume: 0.8,
      gain: 0.8,
      pan: 0,
      clips: [],
      notes: [],
      steps: new Array(64).fill(false),
      fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
      pluginIds: [],
      sendA: 0,
      sendB: 0,
      sendC: 0,
      sendD: 0,
      sendE: 0,
      sendF: 0,
      sendG: 0,
      sendH: 0,
      color: '#af25f4',
      synthParams: preset?.synth || { type: 'sine' },
      effects: [],
      patternSlots: this.createDefaultSlots(),
      activePatternSlotId: 'slot-0',
    };

    this.tracks.update((ts) => [...ts, newTrack]);
    this.selectedTrackId.set(id);
    this.syncSoloIsolation();
    return id;
  }

  /**
   * Sprint B1 Phase 2 — set a track's WASM plugin insert chain. Persists on
   * the model and installs the live insert in the audio graph, where the
   * plugin-chain worklet runs the kernels on the audio thread.
   */
  setTrackPlugins(trackId: string, pluginIds: string[]): void {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return;
    const prev = [...(t.pluginIds ?? [])];
    const next = [...pluginIds];
    const prevBypassed = [...(t.bypassedPluginIds ?? [])];
    const nextBypassed = prevBypassed.filter((id) => next.includes(id));
    const prevActive = this.activePluginIds(t);
    const nextInstalled = next.filter((id) => !nextBypassed.includes(id));
    const nextActive = this.isTrackInsertsBypassed(t) ? [] : nextInstalled;
    if (
      nextActive.length > prevActive.length &&
      !this.canAddEffect(trackId, nextActive.length - prevActive.length)
    ) {
      this.logger.warn(
        `Effect budget reached (${this.effectLimit()}); plugin insert was not added.`,
      );
      this.notify?.show(
        `Effect limit reached (${this.effectLimit()}). Bypass an insert first.`,
        'warning',
      );
      return;
    }
    this.runCommand(
      'Edit WASM Chain · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  pluginIds: next,
                  bypassedPluginIds: nextBypassed,
                }
              : x
          )
        );
        this.engine.installTrackPluginInsert(
          trackId,
          nextActive,
          this.liveChainFor,
        );
        this.pluginStore.preload(next);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  pluginIds: prev,
                  bypassedPluginIds: prevBypassed,
                }
              : x
          )
        );
        this.engine.installTrackPluginInsert(
          trackId,
          prevActive,
          this.liveChainFor,
        );
      }
    );
  }

  /**
   * Bypass (or re-enable) one live WASM insert without removing it from the
   * channel's chain. The bypass list is persisted with the track, and the
   * engine receives only the active subset so a bypassed plugin stops
   * processing immediately and frees effect budget.
   */
  toggleTrackPluginBypass(trackId: string, pluginId: string): void {
    const t = this.tracks().find((x) => x.id === trackId);
    if (
      !t ||
      this.isTrackInsertsBypassed(t) ||
      !(t.pluginIds ?? []).includes(pluginId)
    ) {
      return;
    }
    const prevBypassed = [...(t.bypassedPluginIds ?? [])];
    const current = new Set(prevBypassed);
    const wasBypassed = current.has(pluginId);
    if (wasBypassed && !this.canAddEffect(trackId)) {
      this.logger.warn(
        `Effect budget reached (${this.effectLimit()}); enable failed.`,
      );
      this.notify?.show(
        `Effect limit reached (${this.effectLimit()}). Bypass an insert first.`,
        'warning',
      );
      return;
    }
    const nextBypassed = wasBypassed
      ? prevBypassed.filter((id) => id !== pluginId)
      : [...prevBypassed, pluginId];
    const prevActive = this.activePluginIds(t);
    const nextActive = (t.pluginIds ?? []).filter(
      (id) => !nextBypassed.includes(id),
    );
    this.runCommand(
      `Toggle WASM Bypass · ${t.name}`,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, bypassedPluginIds: nextBypassed } : x,
          ),
        );
        this.engine.installTrackPluginInsert(
          trackId,
          nextActive,
          this.liveChainFor,
        );
        if (wasBypassed) void this.pluginStore.preload([pluginId]);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, bypassedPluginIds: prevBypassed } : x,
          ),
        );
        this.engine.installTrackPluginInsert(
          trackId,
          prevActive,
          this.liveChainFor,
        );
        this.applyTrackAbMatchTrim(trackId);
      },
    );
  }

  /**
   * Resolve a plugin chain to live insert slots for the audio engine. Read by
   * the engine's chain poller (never from an audio callback), so a plugin whose
   * module is still loading resolves to null — the worklet then passes audio
   * through until the next poll picks the kernel up.
   */
  private liveChainFor = (ids: string[]) =>
    ids.map((id) => this.pluginStore.liveInsertSlot(id));

  // ── Master-bus plugin chain (project state) ───────────────────────

  /**
   * Snapshot the live master insert chain and the effective values of every
   * plugin on it. The chain itself is session state today, so without this a
   * reopened project lost its master inserts even though the tracks kept
   * theirs.
   */
  captureMasterPluginState(): {
    pluginIds: string[];
    params: Record<string, Record<string, number>>;
  } {
    const pluginIds = [...this.engine.masterPluginIds()];
    const params: Record<string, Record<string, number>> = {};
    for (const id of pluginIds) {
      params[id] = { ...this.pluginStore.valuesFor(id) };
    }
    return { pluginIds, params };
  }

  /**
   * Restore a saved master insert chain. Re-installing with an empty chain
   * first is deliberate: the engine ignores a second install while one is
   * live, and the open project may have a different chain than the saved one.
   */
  applyMasterPluginState(
    pluginIds: readonly string[],
    params: Record<string, Record<string, number>> = {},
  ): void {
    const ids = Array.isArray(pluginIds)
      ? pluginIds.filter((id): id is string => typeof id === 'string' && !!id)
      : [];
    for (const id of ids) {
      const values = params?.[id];
      if (!values || typeof values !== 'object') continue;
      for (const [paramId, value] of Object.entries(values)) {
        if (typeof value === 'number' && Number.isFinite(value)) {
          this.pluginStore.setParam(id, paramId, value);
        }
      }
    }
    this.engine.installMasterPluginInsertAfterWidth([], undefined);
    if (ids.length > 0) {
      this.engine.installMasterPluginInsertAfterWidth(ids, this.liveChainFor);
    }
    void this.pluginStore.preload(ids);
  }


  // ── Macro FX slots ────────────────────────────────────────────────

  /**
   * Append a macro FX slot to a track's chain. History-aware, so "Add Effect"
   * in the rack is undoable like every other arrangement mutation.
   * Returns the new slot id (or null when the track is gone).
   */
  addFxSlot(trackId: string, type: string): string | null {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return null;
    if (!this.canAddEffect(trackId)) {
      this.logger.warn(
        `Effect budget reached (${this.effectLimit()}) on ${t.name}; ${type} was not added.`,
      );
      this.notify?.show(
        `Effect limit reached (${this.effectLimit()}) on ${t.name}. Bypass an insert first.`,
        'warning',
      );
      return null;
    }
    const before = this.clone(t.fxSlots ?? []);
    const slot: FxSlot = {
      id: `fx_${type.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`,
      type,
      params: {},
      enabled: true,
    };
    const after = [...before, slot];
    this.runCommand(
      `Add ${type} · ` + t.name,
      () => this.writeFxSlots(trackId, after),
      () => this.writeFxSlots(trackId, before)
    );
    return slot.id;
  }

  /** Remove a macro FX slot from a track's chain (undoable). */
  removeFxSlot(trackId: string, slotId: string): void {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return;
    const before = this.clone(t.fxSlots ?? []);
    const after = before.filter((s) => s.id !== slotId);
    if (after.length === before.length) return;
    this.runCommand(
      'Remove FX Slot · ' + t.name,
      () => this.writeFxSlots(trackId, after),
      () => this.writeFxSlots(trackId, before)
    );
  }

  /**
   * Write one parameter of a macro FX slot. Coalesced on the slot+param pair
   * so dragging a knob does not flood the history stack with one entry per
   * frame — the whole gesture undoes as a single step.
   */
  setFxSlotParam(
    trackId: string,
    slotId: string,
    paramId: string,
    value: number
  ): void {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return;
    const before = this.clone(t.fxSlots ?? []);
    const next = value;
    const after = before.map((s) =>
      s.id === slotId
        ? { ...s, params: { ...(s.params ?? {}), [paramId]: next } }
        : s
    );
    this.runMerge(
      `fx:${trackId}:${slotId}:${paramId}`,
      `Edit ${paramId}`,
      () => this.writeFxSlots(trackId, after),
      () => this.writeFxSlots(trackId, before)
    );
  }

  /**
   * Recall a saved insert preset onto one slot as a single undoable edit.
   * Presets are additive: keys the preset does not mention keep their value.
   */
  applyFxSlotPreset(
    trackId: string,
    slotId: string,
    params: Record<string, number>,
  ): void {
    const t = this.tracks().find((x) => x.id === trackId);
    const slot = t?.fxSlots?.find((candidate) => candidate.id === slotId);
    if (!t || !slot || !params) return;
    const before = this.clone(t.fxSlots ?? []);
    const clean: Record<string, number> = {};
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === 'number' && Number.isFinite(value)) clean[key] = value;
    }
    if (Object.keys(clean).length === 0) return;
    const after = before.map((candidate) =>
      candidate.id === slotId
        ? { ...candidate, params: { ...(candidate.params ?? {}), ...clean } }
        : candidate,
    );
    this.runCommand(
      `Apply ${slot.type} Preset · ${t.name}`,
      () => this.writeFxSlots(trackId, after),
      () => this.writeFxSlots(trackId, before),
    );
  }

  /** Toggle a macro FX slot's bypass state (undoable). */
  toggleFxSlot(trackId: string, slotId: string): void {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t || this.isTrackInsertsBypassed(t)) return;
    const target = (t.fxSlots ?? []).find((slot) => slot.id === slotId);
    if (target && target.enabled === false && !this.canAddEffect(trackId)) {
      this.logger.warn(
        `Effect budget reached (${this.effectLimit()}); enable failed.`,
      );
      this.notify?.show(
        `Effect limit reached (${this.effectLimit()}). Bypass an insert first.`,
        'warning',
      );
      return;
    }
    const before = this.clone(t.fxSlots ?? []);
    const after = before.map((s) =>
      s.id === slotId ? { ...s, enabled: !s.enabled } : s
    );
    this.runCommand(
      'Toggle FX Slot · ' + t.name,
      () => this.writeFxSlots(trackId, after),
      () => this.writeFxSlots(trackId, before)
    );
  }

  /**
   * A/B compare: bypass or restore the whole insert chain as one undoable
   * command. The override is separate from each slot's `enabled` flag and each
   * plugin's bypass list, so A/B never destroys the mix the producer built.
   */
  toggleAllInsertsBypass(trackId: string): void {
    const t = this.tracks().find((x) => x.id === trackId);
    if (
      !t ||
      this.abLevelMatchBusy() ||
      this.trackAbLevelMatchBusy() !== null ||
      this.isGlobalInsertsBypassed() ||
      (!(t.fxSlots?.length ?? 0) && !(t.pluginIds?.length ?? 0))
    ) {
      return;
    }
    const before = t.insertsBypassed === true;
    const next = !before;
    const installed = this.installedPluginIds(t);
    const prevActive = before ? [] : installed;
    const nextActive = next ? [] : installed;
    const slots = t.fxSlots ?? [];
    this.runCommand(
      `${next ? 'Bypass' : 'Restore'} All Inserts · ${t.name}`,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, insertsBypassed: next } : x,
          ),
        );
        this.syncFxSlotsToRack(trackId, slots);
        this.engine.installTrackPluginInsert(
          trackId,
          nextActive,
          this.liveChainFor,
        );
        this.applyTrackAbMatchTrim(trackId);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, insertsBypassed: before } : x,
          ),
        );
        this.syncFxSlotsToRack(trackId, slots);
        this.engine.installTrackPluginInsert(
          trackId,
          prevActive,
          this.liveChainFor,
        );
      },
    );
  }

  /**
   * Global A/B: mute or restore every track's insert chain in one action.
   * This is a session comparison state, not a project edit, so it is not
   * written into history or the project. Each track's own A/B flag survives.
   */
  toggleGlobalInsertsBypass(): void {
    if (this.abLevelMatchBusy() || this.trackAbLevelMatchBusy() !== null) return;
    this.globalInsertsBypassed.update((value) => !value);
    this.applyGlobalInsertsBypass();
  }

  /**
   * Measure the processed and bypassed master loudness, then trim the bypassed
   * path to match. The measurement temporarily overrides the user's A/B state;
   * the latch, momentary hold and per-track choices are restored afterward.
   *
   * Returns a user-facing outcome instead of throwing so the mixer can report
   * "play a section" or "no signal" honestly.
   */
  async toggleAbLevelMatch(): Promise<{
    enabled: boolean;
    message: string;
    error?: boolean;
  }> {
    if (this.abLevelMatchBusy()) {
      return { enabled: this.abLevelMatchEnabled(), message: 'A/B match is already measuring' };
    }
    if (this.trackAbLevelMatchBusy() !== null) {
      return {
        enabled: false,
        message: 'Finish the strip A/B match before measuring the global mix',
        error: true,
      };
    }
    if (this.abLevelMatchEnabled()) {
      this.abLevelMatchEnabled.set(false);
      this.abLevelMatchGainDb.set(0);
      this.engine.setAbMatchGainDb(0);
      this.abLevelMatchError.set(null);
      this.applyGlobalInsertsBypass();
      return { enabled: false, message: 'A/B level match off · trim 0 dB' };
    }
    if (!this.engine.isPlaying()) {
      return {
        enabled: false,
        message: 'Play a section first so Match A/B can measure both sides',
        error: true,
      };
    }

    this.abLevelMatchBusy.set(true);
    this.abLevelMatchError.set(null);
    this.engine.setAbMatchGainDb(0);
    try {
      this.abMeasurementState.set('wet');
      this.applyGlobalInsertsBypass();
      await this.waitForAbMeasurement();

      const wet = this.engine.outputMomentaryLufs();
      this.abMeasurementState.set('dry');
      this.applyGlobalInsertsBypass();
      await this.waitForAbMeasurement();

      const dry = this.engine.outputMomentaryLufs();
      if (!this.isMeasuredAbLevel(wet) || !this.isMeasuredAbLevel(dry)) {
        this.abLevelMatchGainDb.set(0);
        this.abLevelMatchError.set('No usable signal · roll a loud section and try again');
        return {
          enabled: false,
          message: 'Match A/B needs a measured signal · roll a louder section',
          error: true,
        };
      }

      const delta = Math.round((wet - dry) * 10) / 10;
      const trim = Math.max(-12, Math.min(12, delta));
      this.abLevelMatchGainDb.set(trim);
      this.abLevelMatchEnabled.set(true);
      return {
        enabled: true,
        message: `A/B matched · bypass trimmed ${trim > 0 ? '+' : ''}${trim.toFixed(1)} dB to the processed path`,
      };
    } finally {
      this.abMeasurementState.set(null);
      this.abLevelMatchBusy.set(false);
      this.applyGlobalInsertsBypass();
    }
  }

  /** Measure and level-match one strip's bypassed insert path. */
  async toggleTrackAbLevelMatch(trackId: string): Promise<{
    enabled: boolean;
    message: string;
    error?: boolean;
  }> {
    if (this.abLevelMatchBusy()) {
      return { enabled: false, message: 'Finish the global A/B match first', error: true };
    }
    if (this.trackAbLevelMatchBusy() !== null) {
      return { enabled: false, message: 'A strip A/B match is already measuring', error: true };
    }
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    if (!track) {
      return { enabled: false, message: 'That channel is no longer in the mix', error: true };
    }
    if (this.isTrackAbLevelMatchEnabled(trackId)) {
      this.trackAbLevelMatchEnabled.update((state) => ({ ...state, [trackId]: false }));
      this.trackAbLevelMatchGainDb.update((state) => ({ ...state, [trackId]: 0 }));
      this.trackAbLevelMatchError.update((state) => {
        const next = { ...state };
        delete next[trackId];
        return next;
      });
      this.engine.setTrackAbMatchGainDb(trackId, 0);
      this.applyTrackInsertsBypass(trackId);
      return { enabled: false, message: `Strip A/B match off for ${track.name}` };
    }
    if (this.isGlobalInsertsBypassed()) {
      return {
        enabled: false,
        message: 'Turn off Global A/B before matching one strip',
        error: true,
      };
    }
    if (!this.engine.isPlaying()) {
      return { enabled: false, message: 'Play a section first so the strip can be measured', error: true };
    }
    const hasInserts =
      (track.fxSlots ?? []).some((slot) => slot.enabled !== false) ||
      (track.pluginIds?.length ?? 0) > 0;
    if (!hasInserts) {
      return { enabled: false, message: `${track.name} has no inserts to compare`, error: true };
    }

    this.trackAbLevelMatchBusy.set(trackId);
    this.trackAbLevelMatchError.update((state) => {
      const next = { ...state };
      delete next[trackId];
      return next;
    });
    this.engine.setTrackAbMatchGainDb(trackId, 0);
    try {
      this.engine.beginTrackAbMeasurement(trackId);
      this.trackAbMeasurementState.set({ trackId, state: 'wet' });
      this.applyTrackInsertsBypass(trackId);
      await this.waitForAbMeasurement();
      const wet = this.engine.getTrackMomentaryLevelDb(trackId);

      this.trackAbMeasurementState.set({ trackId, state: 'dry' });
      this.applyTrackInsertsBypass(trackId);
      await this.waitForAbMeasurement();
      const dry = this.engine.getTrackMomentaryLevelDb(trackId);

      if (!this.isMeasuredTrackAbLevel(wet) || !this.isMeasuredTrackAbLevel(dry)) {
        this.trackAbLevelMatchError.update((state) => ({
          ...state,
          [trackId]: 'No usable signal · play a louder section',
        }));
        return {
          enabled: false,
          message: `Strip A/B match needs a measured signal on ${track.name}`,
          error: true,
        };
      }

      const trim = Math.max(-12, Math.min(12, Math.round((wet - dry) * 10) / 10));
      this.trackAbLevelMatchEnabled.update((state) => ({ ...state, [trackId]: true }));
      this.trackAbLevelMatchGainDb.update((state) => ({ ...state, [trackId]: trim }));
      return {
        enabled: true,
        message: `${track.name} A/B matched · bypass trimmed ${trim > 0 ? '+' : ''}${trim.toFixed(1)} dB`,
      };
    } finally {
      this.engine.endTrackAbMeasurement(trackId);
      this.trackAbMeasurementState.set(null);
      this.trackAbLevelMatchBusy.set(null);
      this.applyTrackInsertsBypass(trackId);
    }
  }

  private isMeasuredAbLevel(value: number): boolean {
    return Number.isFinite(value) && value > -70;
  }

  private isMeasuredTrackAbLevel(value: number): boolean {
    return Number.isFinite(value) && value > -90;
  }

  private waitForAbMeasurement(): Promise<void> {
    // The momentary meter is a 400 ms window; wait past it plus a safety margin
    // so the reading is entirely from the state just selected.
    return new Promise((resolve) => setTimeout(resolve, 650));
  }

  /** Engage or release the momentary global A/B without changing the latch. */
  setGlobalInsertsBypassMomentary(active: boolean): void {
    if (this.abLevelMatchBusy() || this.trackAbLevelMatchBusy() !== null) return;
    if (this.momentaryGlobalInsertsBypassed() === active) return;
    this.momentaryGlobalInsertsBypassed.set(active);
    this.applyGlobalInsertsBypass();
  }

  private applyGlobalInsertsBypass(): void {
    const trim =
      this.abLevelMatchEnabled() &&
      this.abMeasurementState() === null &&
      this.isGlobalInsertsBypassed()
        ? this.abLevelMatchGainDb()
        : 0;
    this.engine.setAbMatchGainDb(trim);
    for (const track of this.tracks()) {
      this.syncFxSlotsToRack(track.id, track.fxSlots ?? []);
      this.engine.installTrackPluginInsert(
        track.id,
        this.activePluginIds(track),
        this.liveChainFor,
      );
      this.engine.setTrackAbMatchGainDb(track.id, this.trackAbMatchTrim(track));
    }
  }

  private applyTrackInsertsBypass(trackId: string): void {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    if (!track) return;
    this.syncFxSlotsToRack(trackId, track.fxSlots ?? []);
    this.engine.installTrackPluginInsert(
      trackId,
      this.activePluginIds(track),
      this.liveChainFor,
    );
    this.applyTrackAbMatchTrim(trackId);
  }

  private applyTrackAbMatchTrim(trackId: string): void {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    if (!track) return;
    this.engine.setTrackAbMatchGainDb(trackId, this.trackAbMatchTrim(track));
  }

  private trackAbMatchTrim(track: {
    id: string;
    insertsBypassed?: boolean;
  }): number {
    if (
      this.isGlobalInsertsBypassed() ||
      this.trackAbMeasurementState()?.trackId === track.id ||
      !this.isTrackAbLevelMatchEnabled(track.id) ||
      track.insertsBypassed !== true
    ) {
      return 0;
    }
    return this.getTrackAbLevelMatchGainDb(track.id);
  }

  /**
   * trackId → (macro fx slot id → live insert). Lets `syncFxSlotsToRack` diff the
   * data-only macro chain against the rack's inserts instead of tearing the whole
   * rack down and rebuilding it on every edit.
   */
  private fxInsertSlots = new Map<
    string,
    Map<string, { insertId: string; pluginId: string }>
  >();

  /**
   * Mirror a track's macro FX chain onto its live DynamicEffectsRack.
   *
   * Before this existed, the Add Effect menu only wrote a data record: `fxSlots`
   * was counted by the AI mixer and rendered as chips, but never reached an
   * AudioNode — so every effect the menu offered was inaudible. The inserts now
   * follow the slot order the user sees, and a slot's bypass toggle is mirrored
   * onto its plugin.
   *
   * `slot.params` stays data-only on purpose: the macro slots carry free-form
   * keys (`wet`, `decay`, ...) with no schema in common with the plugin's own
   * parameter ids, so guessing a mapping here would move the wrong control.
   */
  private syncFxSlotsToRack(trackId: string, slots: FxSlot[]): void {
    const getRack = (this.engine as Partial<AudioEngineService>)
      ?.getTrackEffectsRack;
    if (typeof getRack !== 'function') return;
    const rack = getRack.call(this.engine, trackId);
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    const pluginCount = track ? this.activePluginIds(track).length : 0;
    const macroRoom = Math.max(0, this.effectLimit() - pluginCount);
    const allBypassed = track ? this.isTrackInsertsBypassed(track) : false;
    const pluginSlots = slots.filter(
      (slot) => !!FX_TYPE_TO_PLUGIN_ID[slot.type],
    );
    // Bypassed slots still occupy a position in the rack and must survive a
    // toggle; only *enabled* slots consume the active-effect budget.
    const activeIds = new Set(
      pluginSlots
        .filter((slot) => !allBypassed && slot.enabled !== false)
        .slice(0, macroRoom)
        .map((slot) => slot.id),
    );
    const liveSlots = pluginSlots.filter(
      (slot) => allBypassed || slot.enabled === false || activeIds.has(slot.id),
    );
    const allowed = new Set(liveSlots.map((slot) => slot.id));

    const assigned = new Map(this.fxInsertSlots.get(trackId) ?? []);

    // Release inserts whose slot was removed, bypassed away, had its type
    // swapped, or fell outside this device's active-effect budget.
    for (const [fxSlotId, entry] of assigned) {
      const slot = slots.find((s) => s.id === fxSlotId);
      if (
        slot &&
        allowed.has(slot.id) &&
        FX_TYPE_TO_PLUGIN_ID[slot.type] === entry.pluginId
      ) {
        continue;
      }
      rack.removeInsert(entry.insertId);
      assigned.delete(fxSlotId);
    }

    // Instantiate the plugins for any new slot that fits the budget.
    for (const slot of liveSlots) {
      const pluginId = FX_TYPE_TO_PLUGIN_ID[slot.type];
      if (!pluginId || assigned.has(slot.id)) continue;
      const insert = rack.addInsert(pluginId);
      if (insert) assigned.set(slot.id, { insertId: insert.id, pluginId });
    }

    // Inserts append on creation, so re-seat them in the displayed chain order.
    let index = 0;
    for (const slot of liveSlots) {
      const entry = assigned.get(slot.id);
      if (!entry) continue;
      rack.moveInsert(entry.insertId, index);
      index += 1;
    }

    // Mirror each allowed slot's bypass state onto its plugin.
    for (const [fxSlotId, entry] of assigned) {
      const slot = slots.find((s) => s.id === fxSlotId);
      if (!slot || !allowed.has(slot.id)) continue;
      const rackSlot = rack.inserts.find((s) => s.id === entry.insertId);
      if (!rackSlot) continue;
      const shouldEnable = !allBypassed && slot.enabled !== false;
      if (rackSlot.plugin.enabled !== shouldEnable) {
        rack.toggleInsert(entry.insertId);
      }
    }

    // Push each allowed slot's knob values into its plugin. `slot.params` used
    // to be written by the panel and read by nothing, so Decay or Threshold
    // moved a number while the audio stayed at the plugin's defaults.
    for (const slot of liveSlots) {
      const entry = assigned.get(slot.id);
      if (!entry) continue;
      const rackSlot = rack.inserts.find((s) => s.id === entry.insertId);
      if (!rackSlot) continue;
      bindFxSlotParams(rackSlot.plugin, slot.params);
    }

    this.fxInsertSlots.set(trackId, assigned);
  }

  /**
   * Re-mirror a track's FX chain onto its rack after a write that bypassed
   * `writeFxSlots` — the AI mixer and the neural mixer patch track state
   * directly, and their effects have to be audible too.
   */
  syncTrackFxChain(trackId: string): void {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track) return;
    this.syncFxSlotsToRack(trackId, track.fxSlots ?? []);
  }

  /**
   * Re-mirror both insert stages after a patch that replaced the whole track:
   * the macro rack and the live WASM plugin chain. Freeze and thaw clear or
   * restore both baked stages, so the live graph must follow them.
   */
  private syncTrackInsertChains(trackId: string): void {
    this.syncTrackFxChain(trackId);
    const track = this.tracks().find((t) => t.id === trackId);
    this.engine.installTrackPluginInsert(
      trackId,
      track ? this.activePluginIds(track) : [],
      this.liveChainFor,
    );
  }

  /** Single writer for a track's macro FX chain. */
  private writeFxSlots(trackId: string, slots: FxSlot[]): void {
    this.tracks.update((ts) =>
      ts.map((x) => (x.id === trackId ? { ...x, fxSlots: slots } : x))
    );
    this.syncFxSlotsToRack(trackId, slots);
  }

  /**
   * Duplicate a track — name, mixer state, notes and clips — directly below its
   * source, and select the copy. Live plugin inserts are deliberately not
   * cloned: an insert owns one live chain instance, so pointing a second track
   * at it would leave both fighting over the same processor. The copy starts
   * clean and can be re-loaded from the plugin rack if wanted.
   */
  duplicateTrack(trackId: string): string | null {
    if (!this.canAddTrack()) {
      this.logger.warn(
        `Track budget reached (${this.trackLimit()}); duplicate was not created.`,
      );
      this.notify?.show(
        `Track limit reached (${this.trackLimit()}). Remove a track before duplicating.`,
        'warning',
      );
      return null;
    }
    const list = this.tracks();
    const idx = list.findIndex((t) => t.id === trackId);
    if (idx < 0) return null;
    const source = list[idx];
    const copy = this.clone(source) as TrackModel;
    copy.id = 'track_' + Date.now() + Math.random();
    copy.name = source.name + ' copy';
    copy.notes = (copy.notes ?? []).map((n) => ({
      ...n,
      id: 'note-' + Date.now() + '-' + Math.random(),
    }));
    copy.clips = (copy.clips ?? []).map((c) => ({
      ...c,
      id: 'clip_' + Date.now() + '-' + Math.random(),
    }));
    delete copy.pluginIds;
    delete copy.bypassedPluginIds;
    delete copy.insertsBypassed;

    this.runCommand(
      'Duplicate Track · ' + source.name,
      () => {
        this.tracks.update((ts) => {
          const next = [...ts];
          next.splice(idx + 1, 0, copy);
          return next;
        });
        this.selectedTrackId.set(copy.id);
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.update((ts) => ts.filter((t) => t.id !== copy.id));
        this.selectedTrackId.set(source.id);
        this.syncSoloIsolation();
      }
    );
    return copy.id;
  }

  removeTrack(id: string) {
    const list = this.tracks();
    const idx = list.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const snapshot = this.clone(list[idx]);
    const prevSelected = this.selectedTrackId();
    const busMembers = list
      .filter((track) => track.busId === id)
      .map((track) => track.id);
    this.runCommand(
      'Remove Track · ' + snapshot.name,
      () => {
        // Drop the live insert (and its chain poller) with the track: the mixer
        // nodes stay behind, so rewiring the rack here would be wrong.
        this.engine.releaseTrackPluginInsert(id);
        this.engine.removeTrackRouting(id);
        this.tracks.update((ts) =>
          ts
            .filter((t) => t.id !== id)
            .map((t) =>
              busMembers.includes(t.id) ? { ...t, busId: undefined } : t,
            ),
        );
        if (this.selectedTrackId() === id) this.selectedTrackId.set(null);
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.update((ts) => {
          const next = [...ts];
          next.splice(idx, 0, snapshot);
          return next.map((t) =>
            busMembers.includes(t.id) ? { ...t, busId: id } : t,
          );
        });
        this.selectedTrackId.set(prevSelected);
        const activePlugins = this.activePluginIds(snapshot);
        if (activePlugins.length) {
          this.engine.installTrackPluginInsert(
            id,
            activePlugins,
            this.liveChainFor
          );
        }
        if (snapshot.busId) this.engine.setTrackBus(id, snapshot.busId);
        for (const memberId of busMembers) this.engine.setTrackBus(memberId, id);
        this.syncSoloIsolation();
      }
    );
  }

  /**
   * Apply a batch of track fields as ONE undoable edit (AI mix suggestions,
   * insert settings). A direct `tracks.update` from a helper service looked
   * applied but could not be undone, did not re-sync the FX chain, and left the
   * engine and the model free to disagree.
   */
  applyTrackPatch(
    trackId: string,
    patch: Partial<TrackModel>,
    label = 'Apply Track Change'
  ): boolean {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    if (!track) return false;
    const before: Partial<TrackModel> = {};
    for (const key of Object.keys(patch)) {
      (before as any)[key] = this.clone((track as any)[key]);
    }
    // A batch patch still updates the stored fallback, but an active lane
    // owns the live pan/width/level until it is cleared or disabled. Check
    // the lane state when the edit or its undo actually runs.
    const livePatch = (source: Partial<TrackModel>): Partial<TrackModel> => {
      const next = { ...source };
      if (this.hasActivePanLane(trackId)) delete next.pan;
      if (this.hasActiveStereoWidthLane(trackId)) delete next.stereoWidth;
      if (this.hasActiveLevelLane(trackId)) {
        delete next.gain;
        delete next.volume;
      }
      if (this.hasActiveSendLane(trackId, 'sendA')) delete next.sendA;
      if (this.hasActiveSendLane(trackId, 'sendB')) delete next.sendB;
      if (this.hasActiveSendLane(trackId, 'sendC')) delete next.sendC;
      if (this.hasActiveSendLane(trackId, 'sendD')) delete next.sendD;
      if (this.hasActiveSendLane(trackId, 'sendE')) delete next.sendE;
      if (this.hasActiveSendLane(trackId, 'sendF')) delete next.sendF;
      if (this.hasActiveSendLane(trackId, 'sendG')) delete next.sendG;
      if (this.hasActiveSendLane(trackId, 'sendH')) delete next.sendH;
      return next;
    };
    this.runCommand(
      label,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === trackId ? { ...x, ...patch } : x))
        );
        this.engine.updateTrack(trackId, livePatch(patch));
        if (patch.fxSlots) this.syncTrackFxChain(trackId);
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === trackId ? { ...x, ...before } : x))
        );
        this.engine.updateTrack(trackId, livePatch(before));
        if (patch.fxSlots) this.syncTrackFxChain(trackId);
        this.syncSoloIsolation();
      }
    );
    return true;
  }

  setInstrument(trackId: string, instId: string) {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t || t.instrumentId === instId) return;
    const oldInstrument = t.instrumentId;
    const oldSynth = this.clone(t.synthParams);
    const preset = this.instruments.getPresets().find((p) => p.id === instId);
    this.runCommand(
      'Switch Instrument · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  instrumentId: instId,
                  // Swapping to a preset that has no `synth` block (every
                  // sample-based piano, kit, guitar…) used to keep the OLD
                  // channel patch, so the track went on sounding like the
                  // previous instrument. Give it a patch of its own instead.
                  synthParams: preset
                    ? preset.synth
                      ? {
                          ...preset.synth,
                          oscillator: preset.synth.type,
                          type: preset.synth.type,
                        }
                      : synthParamsForPreset(preset)
                    : x.synthParams,
                }
              : x
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? { ...x, instrumentId: oldInstrument, synthParams: oldSynth }
              : x
          )
        );
      }
    );
  }

  /** Maximum layers per track; the UI and save format keep this bounded. */
  static readonly MAX_INSTRUMENT_LAYERS = 4;

  private synthParamsForInstrument(preset: any): any {
    if (!preset) return { type: 'sine', oscillator: 'sine' };
    if (preset.synth) {
      return {
        ...preset.synth,
        oscillator: preset.synth.type,
        type: preset.synth.type,
      };
    }
    return synthParamsForPreset(preset);
  }

  /**
   * Layer another preset onto a track's existing instrument. The main preset
   * keeps its own patch; notes now play through both timbres.
   */
  addInstrumentLayer(trackId: string, instrumentId: string): InstrumentLayer | null {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t || t.type === 'audio' || t.type === 'bus') return null;
    const existing = t.instrumentLayers ?? [];
    if (existing.length >= MusicManagerService.MAX_INSTRUMENT_LAYERS) {
      this.notify?.show(
        `Layer limit reached (${MusicManagerService.MAX_INSTRUMENT_LAYERS}). Remove a layer before adding another.`,
        'warning',
      );
      return null;
    }
    const preset = this.instruments.getPresets().find((p) => p.id === instrumentId);
    const layer: InstrumentLayer = {
      id: `layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      instrumentId,
      gain: 0.7,
      transpose: 0,
      lowNote: 0,
      highNote: 127,
      enabled: true,
      synthParams: this.synthParamsForInstrument(preset),
    };
    const before = this.clone(existing);
    this.runCommand(
      'Add Layer · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? { ...x, instrumentLayers: [...(x.instrumentLayers ?? []), layer] }
              : x,
          ),
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, instrumentLayers: before } : x,
          ),
        );
      },
    );
    return layer;
  }

  updateInstrumentLayer(
    trackId: string,
    layerId: string,
    patch: Partial<Pick<InstrumentLayer, 'gain' | 'transpose' | 'lowNote' | 'highNote' | 'enabled'>>,
  ): boolean {
    const t = this.tracks().find((x) => x.id === trackId);
    const layer = t?.instrumentLayers?.find((l) => l.id === layerId);
    if (!t || !layer) return false;
    const next: InstrumentLayer = { ...layer };
    if (patch.gain !== undefined && Number.isFinite(patch.gain)) {
      next.gain = Math.max(0, Math.min(1, patch.gain));
    }
    if (patch.transpose !== undefined && Number.isFinite(patch.transpose)) {
      next.transpose = Math.max(-24, Math.min(24, Math.round(patch.transpose)));
    }
    if (patch.lowNote !== undefined && Number.isFinite(patch.lowNote)) {
      next.lowNote = Math.max(0, Math.min(127, Math.round(patch.lowNote)));
    }
    if (patch.highNote !== undefined && Number.isFinite(patch.highNote)) {
      next.highNote = Math.max(0, Math.min(127, Math.round(patch.highNote)));
    }
    if (next.lowNote > next.highNote) {
      if (patch.lowNote !== undefined) next.highNote = next.lowNote;
      else next.lowNote = next.highNote;
    }
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled;
    const before = this.clone(layer);
    this.runCommand(
      'Edit Layer · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  instrumentLayers: (x.instrumentLayers ?? []).map((l) =>
                    l.id === layerId ? next : l,
                  ),
                }
              : x,
          ),
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  instrumentLayers: (x.instrumentLayers ?? []).map((l) =>
                    l.id === layerId ? before : l,
                  ),
                }
              : x,
          ),
        );
      },
    );
    return true;
  }

  removeInstrumentLayer(trackId: string, layerId: string): boolean {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t?.instrumentLayers?.some((l) => l.id === layerId)) return false;
    const before = this.clone(t.instrumentLayers);
    const after = before.filter((l) => l.id !== layerId);
    this.runCommand(
      'Remove Layer · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, instrumentLayers: after } : x,
          ),
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, instrumentLayers: before } : x,
          ),
        );
      },
    );
    return true;
  }

  /** Enabled layers in key range for one note, with their resolved timbre. */
  private activeLayersForNote(track: TrackModel, midi: number): Array<{
    layer: InstrumentLayer;
    params: any;
  }> {
    const layers = track.instrumentLayers ?? [];
    if (!layers.length) return [];
    const out: Array<{ layer: InstrumentLayer; params: any }> = [];
    for (const layer of layers) {
      if (layer.enabled === false || layer.gain <= 0) continue;
      const note = midi + layer.transpose;
      if (note < layer.lowNote || note > layer.highNote) continue;
      const preset = this.instruments.getPresets().find((p) => p.id === layer.instrumentId);
      out.push({
        layer,
        params: layer.synthParams ?? this.synthParamsForInstrument(preset),
      });
    }
    return out;
  }

  // ── Notes ──────────────────────────────────────────────────────────

  /**
   * Sprint A3 Phase 4 — write a comp-merged note list back to a track. Used
   * by the take-lane APPLY COMP / BAKE SECTIONS actions, MIDI import and the
   * chord stamper; replaces the working notes wholesale so the comp becomes the
   * new arrangement content.
   *
   * Wholesale note replacement is the most destructive edit in the Studio, so
   * it goes through the history stack like every other edit — it used to write
   * the track directly, leaving comping, section baking and MIDI import
   * impossible to undo.
   */
  replaceTrackNotes(
    trackId: string,
    notes: TrackNote[],
    actionName = "Replace Notes"
  ): void {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track) return;

    const before = (track.notes ?? []).map((n) => this.clone(n));
    const beforeStamps = (track.chordStamps ?? []).map((s) => this.clone(s));
    const after = notes.map((n) => this.clone(n));
    const pruned = this.pruneChordStamps(after, track.chordStamps);
    if (before.length === 0 && after.length === 0 && beforeStamps.length === 0 && pruned.chordStamps.length === 0) return;

    this.runCommand(
      `${actionName} · ${track.name}`,
      () => this.applyTrackNotes(trackId, pruned.notes, pruned.chordStamps),
      () => this.applyTrackNotes(trackId, before, beforeStamps)
    );
  }

  /** Low-level note write used by `replaceTrackNotes` execute/undo. */
  private applyTrackNotes(
    trackId: string,
    notes: TrackNote[],
    chordStamps?: ChordStamp[]
  ): void {
    this.tracks.update((ts) =>
      ts.map((t) => {
        if (t.id !== trackId) return t;
        const pruned = this.pruneChordStamps(notes, chordStamps ?? t.chordStamps);
        return {
          ...t,
          notes: pruned.notes.map((n) => this.clone(n)),
          chordStamps: pruned.chordStamps.map((s) => this.clone(s)),
        };
      })
    );
  }

  /**
   * Drop chord objects with no notes left and strip stale chordId tags from
   * notes whose chord object was deleted. Called on every note removal path.
   */
  private pruneChordStamps(
    notes: TrackNote[],
    stamps: ChordStamp[] | undefined
  ): { notes: TrackNote[]; chordStamps: ChordStamp[] } {
    const stampList = stamps ?? [];
    const known = new Map(stampList.map((s) => [s.id, s]));
    const used = new Set<string>();
    const nextNotes = notes.map((note) => {
      if (!note.chordId) return note;
      if (known.has(note.chordId)) {
        used.add(note.chordId);
        return note;
      }
      const { chordId: _stale, ...rest } = note;
      return rest as TrackNote;
    });
    return {
      notes: nextNotes,
      chordStamps: stampList.filter((s) => used.has(s.id)),
    };
  }

  addNoteToTrack(trackId: string, note: TrackNote) {
    const noteClone = this.clone(note);
    this.runCommand(
      'Add Note · ' + note.midi,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === trackId ? { ...t, notes: [...t.notes, noteClone] } : t
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === trackId
              ? { ...t, notes: t.notes.filter((n) => n.id !== noteClone.id) }
              : t
          )
        );
      }
    );
  }

  removeNotes(trackId: string, noteIds: string[]) {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track || noteIds.length === 0) return;
    const beforeNotes = track.notes.map((n) => this.clone(n));
    const beforeStamps = (track.chordStamps ?? []).map((s) => this.clone(s));
    const remaining = track.notes.filter((n) => !noteIds.includes(n.id));
    const pruned = this.pruneChordStamps(remaining, track.chordStamps);
    this.runCommand(
      'Delete ' + noteIds.length + ' Note' + (noteIds.length === 1 ? '' : 's'),
      () => this.applyChordState(trackId, pruned.notes, pruned.chordStamps),
      () => this.applyChordState(trackId, beforeNotes, beforeStamps)
    );
  }

  updateNote(trackId: string, noteId: string, patch: Partial<TrackNote>) {
    const t = this.tracks().find((x) => x.id === trackId);
    const note = t?.notes.find((n) => n.id === noteId);
    if (!note) return;
    const prev = this.clone(note);
    const next = { ...note, ...patch };
    this.runCommand(
      'Edit Note · ' + next.midi,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  notes: x.notes.map((n) =>
                    n.id === noteId ? { ...n, ...patch } : n
                  ),
                }
              : x
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  notes: x.notes.map((n) => (n.id === noteId ? prev : n)),
                }
              : x
          )
        );
      }
    );
  }

  /**
   * Apply one patch to many notes as a single undoable step.
   *
   * The piano roll's inspector writes the same value to every selected note;
   * routing that through `updateNote` per note made one slider move a stack of
   * history entries (and one undo put back a single note). `mergeKey` folds a
   * whole drag into one command, the way the fader and pan gestures do.
   */
  updateNotes(
    trackId: string,
    updates: { id: string; patch: Partial<TrackNote> }[],
    name = 'Edit Notes',
    mergeKey?: string
  ) {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t || updates.length === 0) return;
    const byId = new Map(updates.map((u) => [u.id, u.patch]));
    const targets = t.notes.filter((n) => byId.has(n.id));
    if (targets.length === 0) return;
    const before = targets.map((n) => this.clone(n));
    const apply = () => {
      this.tracks.update((ts) =>
        ts.map((x) =>
          x.id === trackId
            ? {
                ...x,
                notes: x.notes.map((n) => {
                  const patch = byId.get(n.id);
                  return patch ? { ...n, ...patch } : n;
                }),
              }
            : x
        )
      );
    };
    const undo = () => {
      const priorById = new Map(before.map((n) => [n.id, n]));
      this.tracks.update((ts) =>
        ts.map((x) =>
          x.id === trackId
            ? { ...x, notes: x.notes.map((n) => priorById.get(n.id) ?? n) }
            : x
        )
      );
    };
    const label = `${name} · ${t.name}`;
    if (mergeKey) this.runMerge(mergeKey, label, apply, undo);
    else this.runCommand(label, apply, undo);
  }

  duplicateNotes(trackId: string, ids: string[], offset: number): string[] {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return [];
    const sources = t.notes.filter((n) => ids.includes(n.id));
    if (sources.length === 0) return [];
    const dupes = sources.map((n) => ({
      ...this.clone(n),
      id: 'note-' + Date.now() + '-' + Math.random(),
      step: n.step + offset,
    }));
    this.runCommand(
      'Duplicate ' + dupes.length + ' Note' + (dupes.length === 1 ? '' : 's'),
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, notes: [...x.notes, ...dupes] } : x
          )
        );
      },
      () => {
        const dupeIds = new Set(dupes.map((d) => d.id));
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? { ...x, notes: x.notes.filter((n) => !dupeIds.has(n.id)) }
              : x
          )
        );
      }
    );
    return dupes.map((d) => d.id);
  }

  /**
   * The note clipboard. It lives here rather than on the piano roll so a copy
   * survives the editor being torn down — switching to another Studio view and
   * back must not silently empty what the artist just lifted.
   */
  readonly noteClipboard = signal<Array<Omit<TrackNote, "id">>>([]);

  hasNoteClipboard(): boolean {
    return this.noteClipboard().length > 0;
  }

  /**
   * Snapshot notes into the clipboard. Ids are dropped so a paste always mints
   * fresh ones — pasting the same phrase twice must never collide.
   */
  copyNotes(trackId: string, ids: string[]): number {
    const track = this.tracks().find((x) => x.id === trackId);
    if (!track) return 0;
    const wanted = new Set(ids);
    const snapshots = track.notes
      .filter((n) => wanted.has(n.id))
      .map((n) => {
        const snapshot: Omit<TrackNote, "id"> & { id?: string } =
          this.clone(n);
        delete snapshot.id;
        return snapshot;
      });
    if (snapshots.length > 0) this.noteClipboard.set(snapshots);
    return snapshots.length;
  }

  /**
   * Paste the clipboard so its earliest note lands on `atStep`; the phrase
   * keeps its internal spacing from the copy point, and the whole paste is one
   * undoable command so a misplaced paste costs a single Ctrl+Z. Returns the
   * new ids so the caller can leave the paste selected.
   */
  pasteNotes(trackId: string, atStep: number): string[] {
    const track = this.tracks().find((x) => x.id === trackId);
    const notes = this.noteClipboard();
    if (!track || notes.length === 0) return [];
    const base = Math.min(...notes.map((n) => n.step));
    const pasted: TrackNote[] = notes.map((n) => ({
      ...this.clone(n),
      id: "note-" + Date.now() + "-" + Math.random(),
      step: Math.max(0, Math.round(atStep + (n.step - base))),
    }));
    this.runCommand(
      "Paste " + pasted.length + " Note" + (pasted.length === 1 ? "" : "s"),
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, notes: [...x.notes, ...pasted] } : x
          )
        );
      },
      () => {
        const pastedIds = new Set(pasted.map((p) => p.id));
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? { ...x, notes: x.notes.filter((n) => !pastedIds.has(n.id)) }
              : x
          )
        );
      }
    );
    return pasted.map((p) => p.id);
  }


  /**
   * Stamp a chord as a non-destructive chord object plus its played notes.
   * The notes carry `chordId`; changing the quality later re-voices this same
   * object without losing the root, step or undo history.
   */
  applyChordStamp(
    trackId: string,
    baseMidi: number,
    step: number,
    chordType: string,
    length = 1,
    velocity = 0.8,
    voicing?: ChordStamp['voicing']
  ): string | null {
    const track = this.tracks().find((t) => t.id === trackId);
    const intervals = CHORD_STAMP_INTERVALS[chordType];
    if (!track || !intervals) return null;
    const id = `chord-${Date.now()}-${this.chordStampNonce++}`;
    const stamp: ChordStamp = {
      id,
      rootMidi: baseMidi,
      step,
      length: Math.max(0.01, length),
      quality: chordType,
      velocity: Math.max(0.05, Math.min(1, velocity)),
      ...(voicing ? { voicing } : {}),
    };
    const notes = this.notesForChordStamp(stamp, intervals);
    const beforeNotes = track.notes.map((n) => this.clone(n));
    const beforeStamps = (track.chordStamps ?? []).map((s) => this.clone(s));
    const afterNotes = [...beforeNotes, ...notes];
    const afterStamps = [...beforeStamps, this.clone(stamp)];
    this.runCommand(
      'Stamp Chord · ' + chordType,
      () => this.applyChordState(trackId, afterNotes, afterStamps),
      () => this.applyChordState(trackId, beforeNotes, beforeStamps)
    );
    return id;
  }

  /** Change a stamped chord's quality and re-voice its notes in place. */
  updateChordStampQuality(
    trackId: string,
    chordId: string,
    chordType: string
  ): boolean {
    const track = this.tracks().find((t) => t.id === trackId);
    const stamp = track?.chordStamps?.find((s) => s.id === chordId);
    const intervals = CHORD_STAMP_INTERVALS[chordType];
    if (!track || !stamp || !intervals || stamp.quality === chordType) return false;
    const previousStamps = (track.chordStamps ?? []).map((s) => this.clone(s));
    const previousNotes = track.notes.map((n) => this.clone(n));
    const nextStamp: ChordStamp = { ...stamp, quality: chordType };
    const nextNotes = this.notesForChordStamp(nextStamp, intervals);
    const afterNotes = [
      ...previousNotes.filter((n) => n.chordId !== chordId),
      ...nextNotes,
    ];
    const afterStamps = previousStamps.map((s) =>
      s.id === chordId ? this.clone(nextStamp) : s
    );
    this.runCommand(
      'Change Chord · ' + chordType,
      () => this.applyChordState(trackId, afterNotes, afterStamps),
      () => this.applyChordState(trackId, previousNotes, previousStamps)
    );
    return true;
  }

  private notesForChordStamp(stamp: ChordStamp, intervals: number[]): TrackNote[] {
    const rootVelocity = Math.max(0.05, Math.min(1, stamp.velocity));
    const toneVelocity = Math.round(rootVelocity * 0.84 * 100) / 100;
    return this.applyChordVoicing(intervals, stamp.voicing)
      .map((interval, index) => ({ interval, index }))
      .filter(({ interval }) => {
        const midi = stamp.rootMidi + interval;
        return midi >= 0 && midi <= 127;
      })
      .map(({ interval, index }) => ({
        id: `${stamp.id}_${index}`,
        midi: stamp.rootMidi + interval,
        step: stamp.step,
        length: stamp.length,
        velocity: index === 0 ? rootVelocity : toneVelocity,
        chordId: stamp.id,
      }));
  }

  /** Same close/open/wide transform the Chord Editor preview uses. */
  private applyChordVoicing(
    intervals: number[],
    voicing: ChordStamp['voicing']
  ): number[] {
    if (!voicing || voicing === 'close' || intervals.length < 3) return intervals;
    if (voicing === 'open') {
      return [
        intervals[0],
        ...intervals.slice(1, -1).map((n) => n + 12),
        intervals[intervals.length - 1],
      ];
    }
    return [
      intervals[0],
      intervals[2] - 12,
      ...intervals
        .slice(1)
        .filter((_, i) => i !== 1)
        .map((n) => n + 12),
    ];
  }

  private applyChordState(
    trackId: string,
    notes: TrackNote[],
    chordStamps: ChordStamp[]
  ): void {
    this.tracks.update((ts) =>
      ts.map((t) =>
        t.id === trackId
          ? {
              ...t,
              notes: notes.map((n) => this.clone(n)),
              chordStamps: chordStamps.map((s) => this.clone(s)),
            }
          : t
      )
    );
  }

  recordLiveNote(midi: number, velocity: number) {
    // Reads selection-time state — wraps a single addNoteToTrack as history step
    const trackId = this.selectedTrackId();
    if (!trackId) return;
    this.addNoteToTrack(trackId, {
      id: 'rec_' + Date.now(),
      midi,
      step: this.engine.visualStep() % 64,
      length: 1,
      velocity,
    });
  }

  // ── Mixer (mute / solo / volume / pan / sends) ──────────────────────

  toggleMute(id: string) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const wasMuted = !!t.muted;
    this.runCommand(
      (wasMuted ? 'Unmute · ' : 'Mute · ') + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, muted: !x.muted } : x))
        );
        this.engine.updateTrack(id, { muted: !wasMuted });
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, muted: wasMuted } : x))
        );
        this.engine.updateTrack(id, { muted: wasMuted });
        this.syncSoloIsolation();
      }
    );
  }

  toggleSolo(id: string) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const wasSoloed = !!t.soloed;
    this.runCommand(
      (wasSoloed ? 'Unsolo · ' : 'Solo · ') + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, soloed: !x.soloed } : x))
        );
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, soloed: wasSoloed } : x))
        );
        this.syncSoloIsolation();
      }
    );
  }

  /**
   * Solo-safe: a channel that ignores *other* channels' solos. Its own solo
   * button still behaves normally, and mute still wins over solo-safe.
   */
  toggleSoloSafe(id: string) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const wasSafe = !!t.soloSafe;
    this.runCommand(
      (wasSafe ? 'Clear solo-safe · ' : 'Solo-safe · ') + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, soloSafe: !x.soloSafe } : x))
        );
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, soloSafe: wasSafe } : x))
        );
        this.syncSoloIsolation();
      }
    );
  }

  /** Toggle solo-in-place isolation; returns the new state. */
  setSoloInPlace(enabled: boolean): boolean {
    const next = enabled === true;
    if (this.soloInPlace() !== next) this.soloInPlace.set(next);
    this.syncSoloIsolation();
    return next;
  }

  toggleSoloInPlace(): boolean {
    return this.setSoloInPlace(!this.soloInPlace());
  }

  /**
   * Apply solo isolation to the engine faders. Called whenever solo state,
   * solo-safe, routing, the track list or the mode changes. Only channels
   * whose isolation changed are written, so a channel's own mute stays under
   * the user's control.
   */
  syncSoloIsolation(): void {
    const tracks = this.tracks();
    const nextIsolated = new Set<string>();
    for (const track of tracks) {
      if (isTrackIsolatedBySolo(track, tracks, this.soloInPlace())) {
        nextIsolated.add(track.id);
      }
    }
    const byId = new Map(tracks.map((track) => [track.id, track]));
    for (const id of this.soloIsolatedTrackIds) {
      if (nextIsolated.has(id)) continue;
      const track = byId.get(id);
      if (!track) continue;
      this.engine.updateTrack(id, { muted: !!track.muted });
    }
    for (const id of nextIsolated) {
      if (this.soloIsolatedTrackIds.has(id)) continue;
      this.engine.updateTrack(id, { muted: true });
    }
    this.soloIsolatedTrackIds = nextIsolated;
  }

  updateVolume(id: string, vol: number) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const oldGain = t.gain;
    const newGain = Math.max(0, Math.min(1.5, vol));
    const syncEngine = (value: number) => {
      // An active level lane owns the live fader; the stored gain is only
      // the fallback for when the lane is cleared or disabled.
      if (!this.hasActiveLevelLane(id)) {
        this.engine.updateTrack(id, { gain: value });
      }
    };
    // Coalesce: consecutive fader moves on the same track collapse to one
    // undo step that rewinds to the original pre-drag volume.
    this.runMerge(
      'volume:' + id,
      'Set Volume · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === id ? { ...x, gain: newGain, volume: newGain } : x
          )
        );
        syncEngine(newGain);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === id ? { ...x, gain: oldGain, volume: oldGain } : x
          )
        );
        syncEngine(oldGain);
      }
    );
    // Automation write: an armed AUTO pass captures the fader move.
    this.automation.captureWrite(id, "gain", newGain);
  }

  /**
   * Move an aux send from a performance surface (the FX macro pad).
   *
   * Engine and model move together and a whole gesture collapses into one undo
   * step — the same contract `updateVolume` gives the fader — so a reverb
   * throw on the pad is neither a silent audio-only write nor a hundred
   * separate history entries.
   */
  setChannelSend(
    trackId: string,
    send:
      | 'sendA'
      | 'sendB'
      | 'sendC'
      | 'sendD'
      | 'sendE'
      | 'sendF'
      | 'sendG'
      | 'sendH',
    level: number,
  ) {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return;
    const before = t[send] ?? 0;
    const next = Math.max(
      0,
      Math.min(1, Number.isFinite(level) ? level : before)
    );
    if (before === next) return;
    const syncEngine = (value: number) => {
      // An active send lane owns the live aux gain; the stored value is only
      // the fallback for when the lane is cleared or disabled.
      if (!this.hasActiveSendLane(trackId, send)) {
        this.engine.updateTrack(trackId, { [send]: value });
      }
    };
    const label =
      `Set Send ${{ sendA: 'A', sendB: 'B', sendC: 'C', sendD: 'D', sendE: 'E', sendF: 'F', sendG: 'G', sendH: 'H' }[send]} · ` +
      t.name;
    this.runMerge(
      `send:${send}:${trackId}`,
      label,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === trackId ? { ...x, [send]: next } : x))
        );
        syncEngine(next);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === trackId ? { ...x, [send]: before } : x))
        );
        syncEngine(before);
      }
    );
    this.automation.captureWrite(trackId, send, next);
  }

  updateTrackPan(id: string, val: number) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const oldPan = t.pan;
    const newPan = Math.max(-1, Math.min(1, val / 100));
    const syncEngine = (value: number) => {
      // With an active lane the stored value is only a fallback for when the
      // lane is cleared or disabled; pushing it live would bump the pan until
      // the next automation step restores the curve.
      if (!this.hasActivePanLane(id)) {
        this.engine.updateTrack(id, { pan: value });
      }
    };
    this.runMerge(
      'pan:' + id,
      'Set Pan · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, pan: newPan } : x))
        );
        syncEngine(newPan);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, pan: oldPan } : x))
        );
        syncEngine(oldPan);
      }
    );
    this.automation.captureWrite(id, "pan", newPan);
  }

  togglePhase(id: string) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const inverted = !t.phaseInvert;
    this.tracks.update((ts) =>
      ts.map((x) => (x.id === id ? { ...x, phaseInvert: inverted } : x))
    );
    this.engine.updateTrack(id, { phaseInvert: inverted });
  }

  /** True when an enabled lane with keyframes owns this track parameter. */
  private hasActiveLane(id: string, parameter: string): boolean {
    return (this.automation?.lanes?.() ?? []).some(
      (lane) =>
        lane.enabled &&
        lane.points.length > 0 &&
        lane.target.trackId === id &&
        lane.target.parameter === parameter,
    );
  }

  /** True when an enabled width lane with keyframes owns this track's width. */
  private hasActiveStereoWidthLane(id: string): boolean {
    return this.hasActiveLane(id, 'stereoWidth');
  }

  /** True when an enabled pan lane with keyframes owns this track's pan. */
  private hasActivePanLane(id: string): boolean {
    return this.hasActiveLane(id, 'pan');
  }

  /** True when an enabled level lane (volume or gain) owns this track's fader. */
  private hasActiveLevelLane(id: string): boolean {
    return this.hasActiveLane(id, 'volume') || this.hasActiveLane(id, 'gain');
  }

  /** True when an enabled lane owns this track's aux send. `reverb` maps to send A. */
  private hasActiveSendLane(id: string, send: string): boolean {
    if (this.hasActiveLane(id, send)) return true;
    return send === 'sendA' && this.hasActiveLane(id, 'reverb');
  }

  /** Public check for callers that write channel parameters outside this store. */
  hasActiveAutomationLane(trackId: string, parameter: string): boolean {
    return this.hasActiveLane(trackId, parameter);
  }

  /**
   * Push the stored fallback back to the engine when a track lane stops owning
   * its parameter. While the lane was active, static edits updated the stored
   * value but skipped this live write.
   */
  private restoreTrackLaneFallback(trackId: string, parameter: string): void {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return;
    switch (parameter) {
      case 'volume':
      case 'gain': {
        const raw = t.gain ?? t.volume ?? 0.8;
        const gain = Number.isFinite(raw)
          ? Math.max(0, Math.min(1.5, raw))
          : 0.8;
        this.engine.updateTrack(trackId, { gain });
        break;
      }
      case 'pan':
        this.engine.updateTrack(trackId, { pan: t.pan ?? 0 });
        break;
      case 'stereoWidth':
        this.engine.updateTrack(trackId, { stereoWidth: t.stereoWidth ?? 0 });
        break;
      case 'sendA':
      case 'reverb':
        this.engine.updateTrack(trackId, { sendA: t.sendA ?? 0 });
        break;
      case 'sendB':
        this.engine.updateTrack(trackId, { sendB: t.sendB ?? 0 });
        break;
      case 'sendC':
        this.engine.updateTrack(trackId, { sendC: t.sendC ?? 0 });
        break;
      case 'sendD':
        this.engine.updateTrack(trackId, { sendD: t.sendD ?? 0 });
        break;
      case 'sendE':
        this.engine.updateTrack(trackId, { sendE: t.sendE ?? 0 });
        break;
      case 'sendF':
        this.engine.updateTrack(trackId, { sendF: t.sendF ?? 0 });
        break;
      case 'sendG':
        this.engine.updateTrack(trackId, { sendG: t.sendG ?? 0 });
        break;
      case 'sendH':
        this.engine.updateTrack(trackId, { sendH: t.sendH ?? 0 });
        break;
      default: {
        const match = /^send([I-P])$/.exec(parameter);
        if (match) {
          const bus = match[1];
          this.engine.updateTrack(trackId, {
            auxSends: { ...(t.auxSends ?? {}), [bus]: t.auxSends?.[bus] ?? 0 },
          });
        }
        break;
      }
    }
  }

  updateStereoWidth(id: string, val: number) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const oldWidth = t.stereoWidth;
    const width = Math.max(-1, Math.min(1, val / 100));
    if (t.stereoWidth === width) return;
    const syncEngine = (value: number) => {
      // With an active lane the stored value is only a fallback for when the
      // lane is cleared or disabled; pushing it live would bump the width
      // until the next automation step restores the curve.
      if (!this.hasActiveStereoWidthLane(id)) {
        this.engine.updateTrack(id, { stereoWidth: value });
      }
    };
    this.runMerge(
      'stereoWidth:' + id,
      'Set Stereo Width · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, stereoWidth: width } : x))
        );
        syncEngine(width);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => {
            if (x.id !== id) return x;
            const restored: TrackModel = { ...x };
            if (oldWidth === undefined) delete restored.stereoWidth;
            else restored.stereoWidth = oldWidth;
            return restored;
          })
        );
        syncEngine(oldWidth ?? 0);
      }
    );
    this.automation.captureWrite(id, 'stereoWidth', width);
  }

  updateSend(id: string, send: AuxBusId, value: number) {
    if (!isAuxBusId(send)) return;
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const parameter = 'send' + send;
    const fixedFields: Partial<
      Record<AuxBusId, 'sendA' | 'sendB' | 'sendC' | 'sendD' | 'sendE' | 'sendF' | 'sendG' | 'sendH'>
    > = {
      A: 'sendA',
      B: 'sendB',
      C: 'sendC',
      D: 'sendD',
      E: 'sendE',
      F: 'sendF',
      G: 'sendG',
      H: 'sendH',
    };
    const fixedField = fixedFields[send];
    const oldSend = fixedField
      ? (t[fixedField] ?? 0)
      : Math.max(0, Math.min(1, Number(t.auxSends?.[send]) || 0));
    const newSend = Math.max(0, Math.min(1, value));
    const patchTrack = (level: number) =>
      this.tracks.update((ts) =>
        ts.map((x) => {
          if (x.id !== id) return x;
          if (fixedField) return { ...x, [fixedField]: level };
          return {
            ...x,
            auxSends: { ...(x.auxSends ?? {}), [send]: level },
          };
        })
      );
    const syncEngine = (level: number) => {
      // An active send lane owns the live aux gain; the stored value is only
      // the fallback for when the lane is cleared or disabled.
      if (this.hasActiveSendLane(id, parameter)) return;
      if (fixedField) {
        this.engine.updateTrack(id, { [fixedField]: level });
      } else {
        this.engine.updateTrack(id, {
          auxSends: { ...(t.auxSends ?? {}), [send]: level },
        });
      }
    };
    this.runMerge(
      'send' + send + ':' + id,
      'Set Send ' + send + ' · ' + t.name,
      () => {
        patchTrack(newSend);
        syncEngine(newSend);
      },
      () => {
        patchTrack(oldSend);
        syncEngine(oldSend);
      }
    );
    // Automation write: an armed pass captures send moves, not only faders.
    this.automation.captureWrite(id, parameter, newSend);
  }

  /**
   * Write synth-patch params for a track.
   *
   * Coalesced on the changed key set, exactly like `setFxSlotParam`: the Synth
   * view fires this on every `input` event of a slider, and one history entry
   * per animation frame made a single drag flood undo (and made "undo" look
   * broken, since each step moved the knob back by one pixel). One gesture is
   * now one undoable step; editing a different control starts a new step.
   */
  updateSynthParams(trackId: string, params: any) {
    const t = this.tracks().find((x) => x.id === trackId);
    if (!t) return;
    const oldParams = this.clone(t.synthParams);
    const newParams = { ...t.synthParams, ...params };
    const mergeKey = `synth:${trackId}:${Object.keys(params ?? {})
      .sort()
      .join(',')}`;
    this.runMerge(
      mergeKey,
      'Edit Synth · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, synthParams: newParams } : x
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, synthParams: oldParams } : x
          )
        );
      }
    );
  }

  // ── Clips ──────────────────────────────────────────────────────────

  /**
   * New arrangement clips are stamped with the track's active pattern so a
   * clip is a real pattern instance: it keeps playing the material it was
   * drawn with even after the live pattern moves on, and it can be re-pointed
   * at another pattern (FL's "select pattern for this clip").
   */
  activePatternSlotFor(trackId: string): string | null {
    const track = this.tracks().find((t) => t.id === trackId);
    return track?.activePatternSlotId ?? track?.patternSlots?.[0]?.id ?? null;
  }

  /** Resolve the notes a clip should play, per its pattern reference. */
  private notesForClip(
    track: TrackModel,
    clip: StudioClip,
    liveNotes: TrackNote[]
  ): TrackNote[] {
    const slotId = clip.patternSlotId;
    // No reference (legacy clip) or a reference to the live working pattern:
    // the track's current notes (incl. any comp take) ARE that pattern.
    if (!slotId || slotId === track.activePatternSlotId) return liveNotes;
    const slot = track.patternSlots?.find((s) => s.id === slotId);
    if (!slot || slot.versions.length === 0) return liveNotes;
    return slot.versions[slot.versions.length - 1].notes ?? [];
  }

  /**
   * Point a clip at another pattern slot. Selecting such a clip also makes the
   * slot active so the Channel Rack / Piano Roll edit the pattern you hear.
   */
  setClipPattern(trackId: string, clipId: string, slotId: string | null) {
    const track = this.tracks().find((t) => t.id === trackId);
    const clip = track?.clips.find((c) => c.id === clipId);
    if (!track || !clip) return;
    const prev = clip.patternSlotId ?? null;
    const prevActive = track.activePatternSlotId ?? null;
    if (prev === slotId) return;
    this.runCommand(
      'Set Clip Pattern · ' + (clip.name || track.name),
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : {
                  ...t,
                  activePatternSlotId: slotId ?? t.activePatternSlotId,
                  clips: t.clips.map((c) =>
                    c.id === clipId ? { ...c, patternSlotId: slotId } : c
                  ),
                }
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : {
                  ...t,
                  activePatternSlotId: prevActive,
                  clips: t.clips.map((c) =>
                    c.id === clipId ? { ...c, patternSlotId: prev } : c
                  ),
                }
          )
        );
      }
    );
  }

  /**
   * Capture the live pattern into a NEW slot and return its id, so the
   * arrangement can hold more than one pattern per track.
   */
  createPatternSlot(trackId: string, name?: string): string | null {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track) return null;
    const slotId = 'slot-' + Date.now();
    const label = name || `Pattern ${(track.patternSlots?.length ?? 0) + 1}`;
    const notesBefore = this.clone(track.notes || []);
    const slotsBefore = this.clone(track.patternSlots || []);
    const previousActive = track.activePatternSlotId ?? null;
    const slotCount = track.patternSlots?.length ?? 0;

    this.runCommand(
      'New Pattern · ' + label,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => {
            if (t.id !== trackId) return t;
            const version: PatternVersion = {
              id: 'v-' + Date.now(),
              name: 'auto ' + (slotCount + 1),
              steps: [...(t.steps || [])],
              notes: this.clone(t.notes || []),
              chordStamps: this.clone(t.chordStamps || []),
            };
            // Snapshot the pattern being LEFT before switching the active
            // slot. Without this, a clip still pointing at the old slot would
            // resolve to that slot's stale (often empty) first version and
            // fall silent the moment a second pattern is created.
            const carried = (t.patternSlots || []).map((slot) =>
              slot.id === previousActive
                ? { ...slot, versions: [...slot.versions, version] }
                : slot,
            );
            return {
              ...t,
              activePatternSlotId: slotId,
              // The new pattern starts as a copy of the live pattern, like
              // FL's "clone pattern", so the artist keeps their material.
              patternSlots: [
                ...carried,
                {
                  id: slotId,
                  name: label,
                  activeVersionId: 'v1',
                  versions: [
                    {
                      id: 'v1',
                      name: 'v1',
                      steps: [...(t.steps || [])],
                      notes: this.clone(t.notes || []),
                      chordStamps: this.clone(t.chordStamps || []),
                    },
                  ],
                },
              ],
            };
          })
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : {
                  ...t,
                  activePatternSlotId: previousActive,
                  patternSlots: this.clone(slotsBefore),
                  notes: this.clone(notesBefore),
                }
          )
        );
      }
    );
    return slotId;
  }

  /**
   * Deep-copy a channel: notes, steps, pattern slots and arrangement clips all
   * come along, so "clone" means clone rather than "add an empty channel".
   */
  cloneTrack(trackId: string, name?: string): string | null {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track) return null;
    const newId = 'track_' + Date.now() + Math.random();
    const now = Date.now();
    const copy: TrackModel = {
      ...this.clone(track),
      id: newId,
      name: name || `${track.name} (Copy)`,
      muted: false,
      soloed: false,
      notes: this.clone(track.notes || []).map((n, i) => ({
        ...n,
        id: `note-${now}-${i}-${Math.floor(Math.random() * 1000)}`,
      })),
      clips: (track.clips || []).map((c, i) => ({
        ...this.clone(c),
        id: `clip_${now}_${i}_${Math.floor(Math.random() * 1000)}`,
      })),
    };
    this.runCommand(
      'Clone Track · ' + track.name,
      () => {
        this.tracks.update((ts) => [...ts, copy]);
        this.selectedTrackId.set(newId);
      },
      () => {
        this.tracks.update((ts) => ts.filter((t) => t.id !== newId));
        this.selectedTrackId.set(trackId);
      }
    );
    return newId;
  }

  /**
   * The clip clipboard. Held on the service, not the arrangement view, so a
   * copy survives switching views — and so the same copy can be pasted onto a
   * different track, which is the point of copying a clip at all.
   */
  readonly clipClipboard = signal<ClipClipboardEntry[]>([]);

  hasClipClipboard(): boolean {
    return this.clipClipboard().length > 0;
  }

  /** Replace the clipboard with id-less snapshots gathered by the caller. */
  copyClips(entries: ClipClipboardEntry[]): number {
    if (entries.length === 0) return 0;
    this.clipClipboard.set(entries.map((e) => ({ ...e, clip: { ...e.clip } })));
    return entries.length;
  }

  /**
   * Paste the clipboard onto `trackId` so its earliest clip lands on `atBar`,
   * keeping the selection's internal spacing. One command for the whole paste,
   * so a bad paste costs a single undo.
   *
   * A clip pasted onto a *different* track is re-pointed at that track's active
   * pattern slot: the source's slot id names material the destination does not
   * have, so keeping it would leave the clip playing nothing.
   */
  pasteClips(trackId: string, atBar: number): string[] {
    const track = this.tracks().find((t) => t.id === trackId);
    const entries = this.clipClipboard();
    if (!track || entries.length === 0) return [];
    const base = Math.min(...entries.map((e) => e.clip.start ?? 0));
    const pasted: StudioClip[] = entries.map((entry) => {
      const sameTrack = entry.sourceTrackId === trackId;
      return {
        ...this.clone(entry.clip),
        id: 'clip_' + Date.now() + Math.random(),
        start: Math.max(0, Math.round(atBar + ((entry.clip.start ?? 0) - base))),
        patternSlotId: sameTrack
          ? (entry.clip.patternSlotId ?? null)
          : this.activePatternSlotFor(trackId),
      } as StudioClip;
    });
    this.runCommand(
      'Paste ' + pasted.length + ' Clip' + (pasted.length === 1 ? '' : 's'),
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === trackId ? { ...t, clips: [...t.clips, ...pasted] } : t
          )
        );
      },
      () => {
        const pastedIds = new Set(pasted.map((c) => c.id));
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === trackId
              ? { ...t, clips: t.clips.filter((c) => !pastedIds.has(c.id)) }
              : t
          )
        );
      }
    );
    return pasted.map((c) => c.id);
  }

  addClipToTrack(trackId: string, clip: Partial<StudioClip>) {
    const newClip: StudioClip = {
      id: 'clip_' + Date.now(),
      start: 0,
      length: 4,
      name: 'Clip',
      type: 'midi',
      // Only stamp a pattern when the caller (e.g. an AI/stem path) has not
      // already decided, and only for MIDI/drum material.
      patternSlotId:
        clip.type === 'audio' ? null : this.activePatternSlotFor(trackId),
      ...clip,
    };
    const clipClone = this.clone(newClip);
    this.runCommand(
      'Add Clip · ' + clipClone.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === trackId ? { ...t, clips: [...t.clips, clipClone] } : t
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === trackId
              ? { ...t, clips: t.clips.filter((c) => c.id !== clipClone.id) }
              : t
          )
        );
      }
    );
  }

  updateClip(trackId: string, clipId: string, patch: Partial<StudioClip>) {
    const t = this.tracks().find((x) => x.id === trackId);
    const clip = t?.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const prev = this.clone(clip);
    this.runCommand(
      'Edit Clip · ' + (patch.name || clip.name),
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  clips: x.clips.map((c) =>
                    c.id === clipId ? { ...c, ...patch } : c
                  ),
                }
              : x
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  clips: x.clips.map((c) => (c.id === clipId ? prev : c)),
                }
              : x
          )
        );
      }
    );
  }

  removeClip(trackId: string, clipId: string) {
    const t = this.tracks().find((x) => x.id === trackId);
    const clip = t?.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const snapshot = this.clone(clip);
    this.runCommand(
      'Remove Clip · ' + clip.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? { ...x, clips: x.clips.filter((c) => c.id !== clipId) }
              : x
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, clips: [...x.clips, snapshot] } : x
          )
        );
      }
    );
  }

  /**
   * Insert blank time across the whole arrangement as one undoable edit.
   * Clips starting at or after `insertAt` move right by `width`; a clip that
   * crosses `insertAt` is split so its tail moves with the gap. Returns the
   * number of clips changed (0 when the range or arrangement has no target).
   */
  insertTimeRange(insertAt: number, width: number): number {
    const at = Number(insertAt);
    const gap = Number(width);
    if (!Number.isFinite(at) || !Number.isFinite(gap) || at < 0 || gap <= 0) {
      return 0;
    }
    const before = this.clone(this.tracks());
    let changed = 0;
    const after = before.map((track) => {
      const clips = track.clips ?? [];
      if (clips.length === 0) return track;
      let trackChanged = false;
      const nextClips: StudioClip[] = [];
      clips.forEach((clip) => {
        const start = Number(clip.start ?? 0);
        const end = start + Math.max(0, Number(clip.length ?? 0));
        if (start >= at) {
          nextClips.push({ ...clip, start: start + gap });
          changed++;
          trackChanged = true;
        } else if (end > at) {
          const left = at - start;
          const right = end - at;
          const split: StudioClip = {
            ...clip,
            id: `${clip.id}_ins`,
            start: at + gap,
            length: right,
          };
          if (clip.type === "audio") {
            const advance = this.audioSourceAdvance(clip, start, at);
            if (
              isLiveSampleStreamer((clip as any).clipStreamer) ||
              typeof (clip as any).clipOriginSeconds === "number"
            ) {
              split.clipOriginSeconds = Math.max(
                0,
                Number((clip as any).clipOriginSeconds ?? 0) + advance,
              );
            } else {
              split.offset = Math.max(0, Number(clip.offset ?? 0) + advance);
            }
            if (typeof clip.clipLengthSeconds === "number" && Number.isFinite(clip.clipLengthSeconds)) {
              split.clipLengthSeconds = Math.max(0, clip.clipLengthSeconds - advance);
            }
          }
          nextClips.push({ ...clip, length: left });
          nextClips.push(split);
          changed++;
          trackChanged = true;
        } else {
          nextClips.push(clip);
        }
      });
      return trackChanged ? { ...track, clips: nextClips } : track;
    });
    if (changed === 0) return 0;
    this.runCommand(
      `Insert Time · ${Number(gap.toFixed(2))} bars`,
      () => this.tracks.set(after),
      () => this.tracks.set(before)
    );
    return changed;
  }

  splitClip(trackId: string, clipId: string, bar: number) {
    const t = this.tracks().find((x) => x.id === trackId);
    const clip = t?.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const original = this.clone(clip);
    const first = this.clone({
      ...clip,
      length: bar - clip.start,
    });
    const secondId = 'clip_' + Date.now() + '_b';
    const second = this.clone({
      ...clip,
      id: secondId,
      start: bar,
      length: clip.length - (bar - clip.start),
    });
    if (clip.type === "audio") {
      const advance = this.audioSourceAdvance(
        clip,
        Number(clip.start ?? 0),
        bar,
      );
      if (
        isLiveSampleStreamer((clip as any).clipStreamer) ||
        typeof (clip as any).clipOriginSeconds === "number"
      ) {
        second.clipOriginSeconds = Math.max(
          0,
          Number((clip as any).clipOriginSeconds ?? 0) + advance,
        );
      } else {
        second.offset = Math.max(0, Number(clip.offset ?? 0) + advance);
      }
      if (
        typeof clip.clipLengthSeconds === "number" &&
        Number.isFinite(clip.clipLengthSeconds)
      ) {
        second.clipLengthSeconds = Math.max(0, clip.clipLengthSeconds - advance);
      }
    }
    this.runCommand(
      'Split Clip · ' + clip.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => {
            if (x.id !== trackId) return x;
            return {
              ...x,
              clips: [...x.clips.filter((c) => c.id !== clipId), first, second],
            };
          })
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId
              ? {
                  ...x,
                  clips: [
                    ...x.clips.filter(
                      (c) => c.id !== clipId && c.id !== secondId,
                    ),
                    original,
                  ],
                }
              : x
          )
        );
      }
    );
  }

  glueClips(trackId: string, clipIds: string[]): string | null {
    const uniqueIds = Array.from(new Set(clipIds)).filter(Boolean);
    if (uniqueIds.length < 2) return null;

    const track = this.tracks().find((x) => x.id === trackId);
    if (!track) return null;

    const selected = uniqueIds
      .map((id) => track.clips.find((clip) => clip.id === id) ?? null)
      .filter((clip): clip is StudioClip => clip !== null);
    if (selected.length !== uniqueIds.length) return null;

    const sorted = this.sortClipsByStart(selected);
    if (!this.areClipsGlueCompatible(sorted)) return null;

    const start = sorted[0].start || 0;
    const end = sorted.reduce(
      (max, clip) => Math.max(max, this.clipEnd(clip)),
      start
    );
    const mergedClip: StudioClip = {
      ...sorted[0],
      id: `clip_${Date.now()}_glue`,
      start,
      length: Math.max(0.25, end - start),
      name: this.buildGluedClipName(track.name, sorted),
    };
    const mergedClipId = mergedClip.id;
    const idSet = new Set(uniqueIds);
    const before = this.copyClipList(track.clips);
    const after = this.sortClipsByStart([
      ...track.clips.filter((clip) => !idSet.has(clip.id)),
      mergedClip,
    ]);

    this.runCommand(
      `Glue ${sorted.length} Clips · ${track.name}`,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, clips: this.copyClipList(after) } : x
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) =>
            x.id === trackId ? { ...x, clips: this.copyClipList(before) } : x
          )
        );
      }
    );

    return mergedClipId;
  }

  private clipEnd(clip: Pick<StudioClip, 'start' | 'length'>): number {
    return (clip.start || 0) + (clip.length || 0);
  }

  /**
   * Source seconds to advance an audio clip split at `toBar`, following the
   * tempo map and the clip's own original BPM (the same rate playback uses).
   */
  private audioSourceAdvance(
    clip: StudioClip,
    fromBar: number,
    toBar: number,
  ): number {
    if (!(toBar > fromBar)) return 0;
    const engine = this.engine as Partial<AudioEngineService>;
    const fromStep =
      typeof engine.stepAtBar === "function"
        ? engine.stepAtBar(fromBar)
        : fromBar * 16;
    const toStep =
      typeof engine.stepAtBar === "function"
        ? engine.stepAtBar(toBar)
        : toBar * 16;
    let seconds = 0;
    if (typeof engine.secondsBetweenSteps === "function") {
      const span = engine.secondsBetweenSteps(fromStep, toStep);
      if (Number.isFinite(span) && span > 0) seconds = span;
    }
    if (seconds <= 0) {
      const tempo = Math.max(
        1,
        typeof engine.tempo === "function" ? engine.tempo() : 120,
      );
      seconds = ((toBar - fromBar) * 4 * 60) / tempo;
    }
    const rateFn = engine.calculatePlaybackRate;
    if (typeof rateFn === "function") {
      const originalBpm = Number((clip as any).originalBpm);
      const rate = rateFn.call(
        this.engine,
        Number.isFinite(originalBpm) && originalBpm > 0
          ? originalBpm
          : engine.tempo(),
      );
      if (Number.isFinite(rate) && rate > 0) seconds *= rate;
    }
    return seconds;
  }

  private sortClipsByStart(clips: StudioClip[]): StudioClip[] {
    return [...clips].sort((a, b) => {
      const startDelta = (a.start || 0) - (b.start || 0);
      if (Math.abs(startDelta) > 0.001) return startDelta;
      return this.clipEnd(a) - this.clipEnd(b);
    });
  }

  private copyClipList(clips: StudioClip[]): StudioClip[] {
    return clips.map((clip) => ({ ...clip }));
  }

  private resolveClipAudioSource(clip: StudioClip): unknown {
    const refId = (clip as any).audioRefId;
    if (typeof refId === 'string' && refId.trim().length > 0) return refId;
    return (clip as any).audioData ?? null;
  }

  private areClipsGlueCompatible(clips: StudioClip[]): boolean {
    if (clips.length < 2) return false;
    const baseType = clips[0].type;
    const baseAudioSource =
      baseType === 'audio' ? this.resolveClipAudioSource(clips[0]) : null;
    const epsilon = 0.001;
    let lastEnd = this.clipEnd(clips[0]);

    for (let index = 1; index < clips.length; index++) {
      const clip = clips[index];
      if (clip.type !== baseType) return false;
      if ((clip.start || 0) - lastEnd > epsilon) return false;
      if (
        baseType === 'audio' &&
        this.resolveClipAudioSource(clip) !== baseAudioSource
      ) {
        return false;
      }
      lastEnd = Math.max(lastEnd, this.clipEnd(clip));
    }

    return true;
  }

  private buildGluedClipName(trackName: string, clips: StudioClip[]): string {
    const uniqueNames = Array.from(
      new Set(clips.map((clip) => (clip.name || '').trim()).filter(Boolean))
    );
    if (uniqueNames.length === 1) return uniqueNames[0];
    if (uniqueNames.length === 0) return `${trackName} Clip`;
    return `${trackName} Consolidated`;
  }

  // ── Bulk-mutate current notes (array wholesale replace for clean undo) ─

  quantizeTrack(id: string, noteIds?: string[]) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const before = this.clone(t.notes);
    const after = t.notes.map((n) =>
      noteIds && !noteIds.includes(n.id)
        ? n
        : { ...n, step: Math.round(n.step) }
    );
    this.runCommand(
      'Quantize · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
  }

  humanizeTrack(id: string, noteIds?: string[]) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const before = this.clone(t.notes);
    const after = t.notes.map((n) =>
      noteIds && !noteIds.includes(n.id)
        ? n
        : {
            ...n,
            step: n.step + (Math.random() - 0.5) * 0.1,
            velocity: Math.max(
              0.1,
              Math.min(1, n.velocity + (Math.random() - 0.5) * 0.2)
            ),
          }
    );
    this.runCommand(
      'Humanize · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
  }

  /**
   * Shape the selected velocities into a linear ramp.
   *
   * Notes are ordered by start step and then pitch, so a chord ramps evenly
   * instead of following the order the artist happened to select its notes.
   * `curve` changes how the ramp travels through the same velocity range.
   * Returns false when there are fewer than two targets, since a ramp needs a
   * span.
   */
  rampNoteVelocity(
    id: string,
    noteIds: string[],
    direction: 'up' | 'down' = 'up',
    curve: VelocityCurve = 'linear'
  ): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return false;
    const targetIds = new Set(noteIds);
    const targets = t.notes
      .filter((n) => targetIds.has(n.id))
      .sort((a, b) => a.step - b.step || a.midi - b.midi);
    if (targets.length < 2) return false;

    const before = this.clone(t.notes);
    const low = 0.3;
    const high = 1.2;
    const positionById = new Map(
      targets.map((n, i) => [n.id, i / (targets.length - 1)])
    );
    const after = t.notes.map((n) => {
      const position = positionById.get(n.id);
      if (position === undefined) return n;
      const shaped = shapeVelocityPosition(position, curve);
      const velocity =
        direction === 'up'
          ? low + (high - low) * shaped
          : high - (high - low) * shaped;
      return { ...n, velocity: Math.round(velocity * 100) / 100 };
    });
    this.runCommand(
      'Velocity ramp · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
    return true;
  }

  /**
   * Transpose selected notes by a semitone offset.
   *
   * Returns false when any selected note would leave the MIDI 0–127 range, so
   * an octave move never clamps several notes into a unison. The successful
   * move records one history command.
   */
  transposeNotes(id: string, noteIds: string[], semitones: number): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return false;
    const shift = Math.round(semitones);
    if (shift === 0) return false;
    const targetIds = new Set(noteIds);
    const targets = t.notes.filter((n) => targetIds.has(n.id));
    if (targets.length === 0) return false;
    if (targets.some((n) => n.midi + shift < 0 || n.midi + shift > 127)) {
      return false;
    }

    const before = this.clone(t.notes);
    const after = t.notes.map((n) =>
      targetIds.has(n.id) ? { ...n, midi: n.midi + shift } : n
    );
    this.runCommand(
      'Transpose · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
    return true;
  }

  /**
   * Mirror selected note timing across the selection's span.
   *
   * Each note's start is reflected as `spanStart + spanEnd - (start + length)`
   * while its duration is kept, so the phrase plays backwards without changing
   * pitch or any other property. Unselected notes are untouched. A symmetrical
   * selection (or one note that already fills the span) would produce no
   * change, so it returns false instead of recording a no-op.
   */
  mirrorNotes(id: string, noteIds: string[]): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return false;
    const targetIds = new Set(noteIds);
    const targets = t.notes.filter((n) => targetIds.has(n.id));
    if (targets.length === 0) return false;

    const spanStart = Math.min(...targets.map((n) => n.step));
    const spanEnd = Math.max(
      ...targets.map((n) => n.step + Math.max(0.125, n.length))
    );
    let changed = false;
    const after = t.notes.map((n) => {
      if (!targetIds.has(n.id)) return n;
      const start =
        spanStart + spanEnd - (n.step + Math.max(0.125, n.length));
      if (start !== n.step) changed = true;
      return { ...n, step: start };
    });
    if (!changed) return false;

    const before = this.clone(t.notes);
    this.runCommand(
      'Mirror · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
    return true;
  }

  /**
   * Invert selected pitches around the selection's own pitch centre.
   *
   * Reflecting inside [min, max] keeps every resulting note in the MIDI range
   * without clamping, so a wide chord or phrase keeps its shape. Timing,
   * velocity and every other note property are untouched, and the whole
   * transform is one undoable command. A single pitch has no axis to invert
   * around, so it returns false instead of recording a no-op.
   */
  invertNotes(id: string, noteIds: string[]): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return false;
    const targetIds = new Set(noteIds);
    const targets = t.notes.filter((n) => targetIds.has(n.id));
    if (targets.length === 0) return false;

    const pitches = targets.map((n) => n.midi);
    const minMidi = Math.min(...pitches);
    const maxMidi = Math.max(...pitches);
    if (minMidi === maxMidi) return false;

    const before = this.clone(t.notes);
    const after = t.notes.map((n) =>
      targetIds.has(n.id) ? { ...n, midi: minMidi + maxMidi - n.midi } : n
    );
    this.runCommand(
      'Invert · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
    return true;
  }

  /**
   * Clip the selected notes to a scale.
   *
   * The nearest allowed pitch wins, preferring the upward candidate when two
   * candidates are equally close. Notes that already belong to the scale are
   * left byte-for-byte untouched, and the whole edit is one history command.
   */
  clipNotesToScale(
    id: string,
    noteIds: string[],
    pitchClasses: number[]
  ): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return false;
    const allowed = new Set(
      pitchClasses.map((pc) => ((Math.round(pc) % 12) + 12) % 12)
    );
    if (allowed.size === 0) return false;
    const targetIds = new Set(noteIds);
    const before = this.clone(t.notes);
    let changed = false;
    const after = t.notes.map((n) => {
      if (!targetIds.has(n.id)) return n;
      const midi = Math.round(n.midi);
      if (allowed.has(((midi % 12) + 12) % 12)) return n;
      for (let distance = 1; distance <= 6; distance++) {
        const up = midi + distance;
        if (up <= 127 && allowed.has(up % 12)) {
          changed = true;
          return { ...n, midi: up };
        }
        const down = midi - distance;
        if (down >= 0 && allowed.has(down % 12)) {
          changed = true;
          return { ...n, midi: down };
        }
      }
      return n;
    });
    if (!changed) return false;
    this.runCommand(
      'Clip to scale · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
    return true;
  }

  /**
   * Join the selected notes legato-style.
   *
   * Each selected note extends to the next selected onset. Notes that start
   * together form a chord and share that onset, and the final onset keeps its
   * existing length because there is nothing after it to join. One history
   * command covers the whole edit.
   */
  legatoNotes(id: string, noteIds: string[]): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return false;
    const targetIds = new Set(noteIds);
    const targets = t.notes.filter((n) => targetIds.has(n.id));
    const onsets = Array.from(new Set(targets.map((n) => n.step))).sort(
      (a, b) => a - b
    );
    if (onsets.length < 2) return false;

    const nextOnset = new Map<number, number>();
    onsets.forEach((step, i) => {
      if (i < onsets.length - 1) nextOnset.set(step, onsets[i + 1]);
    });
    const before = this.clone(t.notes);
    const after = t.notes.map((n) => {
      if (!targetIds.has(n.id)) return n;
      const next = nextOnset.get(n.step);
      if (next === undefined) return n;
      return { ...n, length: Math.max(0.05, next - n.step) };
    });
    this.runCommand(
      'Legato · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
    return true;
  }

  strumTrack(id: string, noteIds?: string[]) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const before = this.clone(t.notes);
    const sortedAsc = [...t.notes].sort((a, b) => a.midi - b.midi);
    const targetIds = noteIds ?? sortedAsc.map((n) => n.id);
    const targets = sortedAsc.filter((n) => targetIds.includes(n.id));
    const { step: _ignored, ..._rest } = targets[0] ?? { step: 0 };
    const after = t.notes.map((n) => {
      if (!targetIds.includes(n.id)) return n;
      const idx = targets.indexOf(n);
      return { ...n, step: n.step + idx * 0.02 };
    });
    this.runCommand(
      'Strum · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
  }

  arpeggiateTrack(id: string, noteIds?: string[]) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const before = this.clone(t.notes);
    const targetIds = new Set(noteIds ?? t.notes.map((n) => n.id));
    const targets = t.notes.filter((n) => targetIds.has(n.id));
    const others = t.notes.filter((n) => !targetIds.has(n.id));
    if (targets.length === 0) return;
    const arpNotes: TrackNote[] = [];
    targets.forEach((base) => {
      [0, 4, 7, 12].forEach((v, i) => {
        arpNotes.push({
          ...this.clone(base),
          id: `arp_${base.id}_${i}_${Date.now()}`,
          midi: base.midi + v,
          step: base.step + i * 0.25,
          length: 0.25,
        });
      });
    });
    const _arpIds = new Set(arpNotes.map((n) => n.id));
    const after = [...others, ...arpNotes];
    this.runCommand(
      'Arpeggiate · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
  }

  /**
   * Repeat the selected notes across their own span at a fixed rate.
   * Each repeat is a fresh note with the original pitch, velocity and
   * per-note fields, gated at 90% of the interval so retriggers stay
   * distinct. The whole edit is one undoable command.
   */
  repeatTrack(id: string, noteIds?: string[], rateSteps = 1) {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return;
    const step = Math.min(4, Math.max(0.0625, Number(rateSteps) || 1));
    const before = this.clone(t.notes);
    const targetIds = new Set(noteIds ?? t.notes.map((n) => n.id));
    const targets = t.notes.filter((n) => targetIds.has(n.id));
    const others = t.notes.filter((n) => !targetIds.has(n.id));
    if (targets.length === 0) return;
    const stamp = Date.now();
    const repeated: TrackNote[] = [];
    targets.forEach((base) => {
      const span = Math.max(0, base.length || 0);
      const count = Math.max(1, Math.ceil((span - 1e-9) / step));
      const gate = Math.min(
        step * 0.9,
        Math.max(0.0625, span || step * 0.9),
      );
      for (let i = 0; i < count; i++) {
        repeated.push({
          ...this.clone(base),
          id: `rep_${base.id}_${i}_${stamp}`,
          step: base.step + i * step,
          length: gate,
        });
      }
    });
    const after = [...others, ...repeated];
    this.runCommand(
      'Note Repeat · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
  }

  /**
   * Replace the notes in one window with a generated pattern in the given
   * scale/pitch classes. Notes outside the window stay untouched. The whole
   * edit is one undoable command.
   */
  randomizeTrack(id: string, options: RandomizeTrackOptions = {}): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return false;
    const startStep = Math.max(0, Math.round(Number(options.startStep) || 0));
    const totalSteps = Math.max(1, Math.round(Number(options.steps) || 16));
    const endStep = startStep + totalSteps;
    const grid = Math.max(
      0.25,
      Math.min(totalSteps, Number(options.grid) || 1),
    );
    const density = Math.max(0.05, Math.min(1, options.density ?? 0.5));
    const rng = options.rng ?? Math.random;
    const baseMidi = Math.max(
      0,
      Math.min(127, Math.round(options.baseMidi ?? 60)),
    );
    const classes = new Set(
      (options.pitchClasses?.length
        ? options.pitchClasses
        : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      ).map((pc) => ((Math.round(pc) % 12) + 12) % 12),
    );
    const pitchesInRange = (range: number): number[] => {
      const list: number[] = [];
      for (
        let midi = Math.max(0, baseMidi - range);
        midi <= Math.min(127, baseMidi + range);
        midi++
      ) {
        if (classes.has(((midi % 12) + 12) % 12)) list.push(midi);
      }
      return list;
    };
    let pitches = pitchesInRange(7);
    if (pitches.length < 2) pitches = pitchesInRange(12);
    if (pitches.length === 0) pitches = [baseMidi];
    const pick = <T>(list: T[]): T => {
      const roll = Math.min(0.999999, Math.max(0, rng()));
      return list[Math.floor(roll * list.length)];
    };
    const slotCount = Math.max(1, Math.floor(totalSteps / grid + 1e-9));
    const stamp = Date.now();
    const generated: TrackNote[] = [];
    for (let i = 0; i < slotCount; i++) {
      if (rng() >= density) continue;
      const offset = Math.round(i * grid * 1000) / 1000;
      const lengthGrid = rng() > 0.75 ? grid * 2 : grid * 0.9;
      const length = Math.max(
        0.0625,
        Math.min(
          totalSteps - offset,
          Math.round(lengthGrid * 1000) / 1000,
        ),
      );
      generated.push({
        id: `rnd_${stamp}_${i}_${generated.length}`,
        midi: pick(pitches),
        step: Math.round((startStep + offset) * 1000) / 1000,
        length,
        velocity: Math.round((0.55 + rng() * 0.4) * 100) / 100,
      });
    }
    if (generated.length === 0) {
      generated.push({
        id: `rnd_${stamp}_fallback`,
        midi: pick(pitches),
        step: startStep,
        length: Math.min(
          totalSteps,
          Math.max(0.25, Math.round(grid * 0.9 * 1000) / 1000),
        ),
        velocity: 0.8,
      });
    }
    const before = this.clone(t.notes);
    const kept = t.notes.filter(
      (n) => n.step < startStep || n.step >= endStep,
    );
    const after = [...kept, ...generated];
    this.runCommand(
      'Randomise · ' + t.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: after } : x))
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((x) => (x.id === id ? { ...x, notes: before } : x))
        );
      }
    );
    return true;
  }

  // ── Pattern slots / scenes / takes (kept lightweight) ─────────────

  toggleStep(id: string, stepIndex: number) {
    this.tracks.update((ts) =>
      ts.map((t) => {
        if (t.id !== id) return t;
        const steps = [...t.steps];
        steps[stepIndex] = !steps[stepIndex];
        return { ...t, steps };
      })
    );
  }

  setActivePatternSlotId(id: string) {
    this.activePatternSlotId.set(id);
  }

  addPatternSlot() {
    const id = 'slot-' + Date.now();
    this.patternSlots.update((ps) => [
      ...ps,
      { id, name: 'Pattern ' + (ps.length + 1) },
    ]);
  }

  /**
   * Switch the pattern the editors work on.
   *
   * `activePatternSlotId` is not just a label: the track's live `notes`/`steps`
   * ARE the active pattern. So switching is a two-sided move — the material
   * being left is captured back into its slot (otherwise an edit made between
   * captures would be lost the moment you looked at another pattern), then the
   * target slot's latest version is loaded into the live pattern. Before this,
   * the setter only flipped the id, so returning to a pattern showed the other
   * pattern's notes while every clip still resolved by slot id — the editor and
   * the mix disagreed. One history step for both halves.
   */
  setActivePatternSlot(trackId: string, slotId: string) {
    const track = this.tracks().find((t) => t.id === trackId);
    const target = track?.patternSlots?.find((s) => s.id === slotId);
    if (!track || !target) return;
    const previousSlotId = track.activePatternSlotId ?? null;
    if (previousSlotId === slotId) return;

    const notesBefore = this.clone(track.notes || []);
    const stepsBefore = [...(track.steps || [])];
    const slotsBefore = this.clone(track.patternSlots || []);

    this.runCommand(
      'Switch Pattern · ' + target.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => {
            if (t.id !== trackId) return t;
            const latest = t.patternSlots?.find((s) => s.id === slotId)
              ?.versions.at(-1);
            const carried = (t.patternSlots || []).map((slot) => {
              if (slot.id !== previousSlotId) return slot;
              const last = slot.versions.at(-1);
              if (isSamePattern(last, { steps: t.steps, notes: t.notes })) {
                return slot;
              }
              return {
                ...slot,
                versions: [
                  ...slot.versions,
                  {
                    id: 'v-' + Date.now(),
                    name: 'auto',
                    steps: [...t.steps],
                    notes: this.clone(t.notes || []),
                    chordStamps: this.clone(t.chordStamps || []),
                  },
                ],
              };
            });
            return {
              ...t,
              activePatternSlotId: slotId,
              patternSlots: carried,
              notes: this.clone(latest?.notes ?? []),
              chordStamps: this.clone(latest?.chordStamps ?? t.chordStamps ?? []),
              steps: [...(latest?.steps ?? t.steps)],
            };
          })
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : {
                  ...t,
                  activePatternSlotId: previousSlotId,
                  notes: this.clone(notesBefore),
                  steps: [...stepsBefore],
                  patternSlots: this.clone(slotsBefore),
                }
          )
        );
      }
    );
  }

  /** Rename a pattern. Undoable; trims and refuses empty names. */
  /**
   * Set (or clear) a pattern slot's own launch boundary. Stored on the slot,
   * not in a side table, so project save/load and undo already carry it.
   */
  setPatternSlotLaunchQuantize(
    trackId: string,
    slotId: string,
    value: LaunchQuantize | null,
  ): boolean {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    const slot = track?.patternSlots?.find((candidate) => candidate.id === slotId);
    if (!track || !slot) return false;
    const previous = slot.launchQuantize ?? null;
    const next = value ?? null;
    if (previous === next) return true;
    this.runCommand(
      "Set Launch Quantize · " + track.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId
              ? {
                  ...candidate,
                  patternSlots: (candidate.patternSlots ?? []).map((entry) =>
                    entry.id === slotId
                      ? { ...entry, launchQuantize: next }
                      : entry,
                  ),
                }
              : candidate,
          ),
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId
              ? {
                  ...candidate,
                  patternSlots: (candidate.patternSlots ?? []).map((entry) =>
                    entry.id === slotId
                      ? { ...entry, launchQuantize: previous }
                      : entry,
                  ),
                }
              : candidate,
          ),
        );
      },
    );
    return true;
  }

  /**
   * Set (or clear) the pattern slot's loop length in bars. Stored with the
   * slot so project save/load and undo carry it with the pattern.
   */
  setPatternSlotLoopBars(
    trackId: string,
    slotId: string,
    value: number | null,
  ): boolean {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    const slot = track?.patternSlots?.find((candidate) => candidate.id === slotId);
    if (!track || !slot) return false;
    const normalize = (bars: unknown): number | null => {
      if (bars === null || bars === undefined) return null;
      const rounded = Math.round(Number(bars));
      return Number.isFinite(rounded) && rounded >= 1 && rounded <= 32
        ? rounded
        : null;
    };
    const previous = normalize(slot.loopBars);
    const next = normalize(value);
    if (previous === next) return true;
    this.runCommand(
      "Set Loop Length · " + track.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId
              ? {
                  ...candidate,
                  patternSlots: (candidate.patternSlots ?? []).map((entry) =>
                    entry.id === slotId
                      ? { ...entry, loopBars: next }
                      : entry,
                  ),
                }
              : candidate,
          ),
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId
              ? {
                  ...candidate,
                  patternSlots: (candidate.patternSlots ?? []).map((entry) =>
                    entry.id === slotId
                      ? { ...entry, loopBars: previous }
                      : entry,
                  ),
                }
              : candidate,
          ),
        );
      },
    );
    return true;
  }

  /** Effective launch mode for a slot; missing means `repeat`. */
  patternSlotLaunchMode(
    track: TrackModel,
    slotId: string | null | undefined,
  ): ClipLaunchMode {
    if (!slotId) return "repeat";
    const mode = track.patternSlots?.find((slot) => slot.id === slotId)?.launchMode;
    return mode === "trigger" || mode === "toggle" ? mode : "repeat";
  }

  /**
   * Set (or clear) a pattern slot's launch mode. Stored on the slot with undo,
   * so project save/load and duplicate carry it.
   */
  setPatternSlotLaunchMode(
    trackId: string,
    slotId: string,
    value: ClipLaunchMode | null,
  ): boolean {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    const slot = track?.patternSlots?.find((candidate) => candidate.id === slotId);
    if (!track || !slot) return false;
    const previous = slot.launchMode ?? null;
    const next: ClipLaunchMode | null =
      value === "trigger" || value === "toggle" || value === "repeat"
        ? value
        : null;
    if (previous === next) return true;
    this.runCommand(
      "Set Launch Mode · " + track.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId
              ? {
                  ...candidate,
                  patternSlots: (candidate.patternSlots ?? []).map((entry) =>
                    entry.id === slotId
                      ? { ...entry, launchMode: next }
                      : entry,
                  ),
                }
              : candidate,
          ),
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId
              ? {
                  ...candidate,
                  patternSlots: (candidate.patternSlots ?? []).map((entry) =>
                    entry.id === slotId
                      ? { ...entry, launchMode: previous }
                      : entry,
                  ),
                }
              : candidate,
          ),
        );
      },
    );
    return true;
  }

  renamePatternSlot(trackId: string, slotId: string, name: string): boolean {
    const track = this.tracks().find((t) => t.id === trackId);
    const slot = track?.patternSlots?.find((s) => s.id === slotId);
    const next = (name || '').trim().slice(0, 40);
    if (!track || !slot || !next || next === slot.name) return false;
    const before = slot.name;
    this.runCommand(
      'Rename Pattern · ' + before,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : {
                  ...t,
                  patternSlots: (t.patternSlots || []).map((s) =>
                    s.id === slotId ? { ...s, name: next } : s
                  ),
                }
          )
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : {
                  ...t,
                  patternSlots: (t.patternSlots || []).map((s) =>
                    s.id === slotId ? { ...s, name: before } : s
                  ),
                }
          )
        );
      }
    );
    return true;
  }

  /**
   * Copy a pattern (all its versions) into a new slot and return its id.
   * Unlike `createPatternSlot`, this does not touch the live pattern or the
   * active slot — it duplicates a stored pattern, so "make a variation of the
   * chorus" does not disturb what is playing.
   */
  duplicatePatternSlot(trackId: string, slotId: string): string | null {
    const track = this.tracks().find((t) => t.id === trackId);
    const slot = track?.patternSlots?.find((s) => s.id === slotId);
    if (!track || !slot) return null;
    const newSlotId = 'slot-' + Date.now();
    const name = copyPatternName(slot.name, track.patternSlots || []);
    const slotsBefore = this.clone(track.patternSlots || []);
    this.runCommand(
      'Duplicate Pattern · ' + slot.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => {
            if (t.id !== trackId) return t;
            const source = t.patternSlots?.find((s) => s.id === slotId);
            if (!source) return t;
            const versions = source.versions.map((version, index) => ({
              ...version,
              id: `${newSlotId}-v${index}`,
              steps: [...version.steps],
              notes: this.clone(version.notes || []),
            }));
            return {
              ...t,
              patternSlots: [
                ...(t.patternSlots || []),
                {
                  id: newSlotId,
                  name,
                  activeVersionId: versions.at(-1)?.id ?? `${newSlotId}-v0`,
                  versions,
                  ...(source.loopBars !== undefined
                    ? { loopBars: source.loopBars }
                    : {}),
                  ...(source.launchQuantize !== undefined
                    ? { launchQuantize: source.launchQuantize }
                    : {}),
                  ...(source.launchMode !== undefined
                    ? { launchMode: source.launchMode }
                    : {}),
                },
              ],
            };
          })
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : { ...t, patternSlots: this.clone(slotsBefore) }
          )
        );
      }
    );
    return newSlotId;
  }

  /**
   * Delete a pattern slot. Clips that played it are re-pointed at the slot that
   * takes over (never left dangling — a clip pointing at a missing slot goes
   * silent with no visible reason), and if the deleted slot was the active one
   * the fallback's material is loaded so the editors keep matching the mix.
   * Returns an error string when the delete is refused.
   */
  deletePatternSlot(trackId: string, slotId: string): string | null {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track) return 'Track not found.';
    const plan = planPatternDelete(
      track.patternSlots || [],
      track.clips,
      track.activePatternSlotId,
      slotId
    );
    if (plan.error) return plan.error;
    const fallbackId = plan.fallbackSlotId as string;
    const notices =
      plan.repointedClips > 0
        ? ` · ${plan.repointedClips} clip${plan.repointedClips === 1 ? '' : 's'} moved`
        : '';
    const notesBefore = this.clone(track.notes || []);
    const stepsBefore = [...(track.steps || [])];
    const slotsBefore = this.clone(track.patternSlots || []);
    const clipsBefore = this.clone(track.clips || []);
    const activeBefore = track.activePatternSlotId ?? null;

    this.runCommand(
      'Delete Pattern · ' + (track.patternSlots?.find((s) => s.id === slotId)?.name ?? '') + notices,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => {
            if (t.id !== trackId) return t;
            const fallback = t.patternSlots?.find((s) => s.id === fallbackId);
            const latest = fallback?.versions.at(-1);
            const leavingActive = t.activePatternSlotId === slotId;
            return {
              ...t,
              activePatternSlotId: leavingActive
                ? fallbackId
                : (t.activePatternSlotId ?? fallbackId),
              patternSlots: (t.patternSlots || []).filter((s) => s.id !== slotId),
              clips: (t.clips || []).map((clip) =>
                clip.patternSlotId === slotId
                  ? { ...clip, patternSlotId: fallbackId }
                  : clip
              ),
              ...(leavingActive
                ? {
                    notes: this.clone(latest?.notes ?? []),
                    steps: [...(latest?.steps ?? t.steps)],
                  }
                : {}),
            };
          })
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id !== trackId
              ? t
              : {
                  ...t,
                  activePatternSlotId: activeBefore,
                  notes: this.clone(notesBefore),
                  steps: [...stepsBefore],
                  patternSlots: this.clone(slotsBefore),
                  clips: this.clone(clipsBefore),
                }
          )
        );
      }
    );
    return null;
  }

  // ── Routing / bus (not history-tracked; they're a UX affordance) ──

  setTrackBus(trackId: string, busId: string | undefined) {
    this.tracks.update((ts) =>
      ts.map((t) => (t.id === trackId ? { ...t, busId } : t))
    );
    this.engine.updateTrack(trackId, { busId });
    this.syncSoloIsolation();
  }

  /**
   * Route a channel into a real audio bus with a single undo step.
   *
   * `setTrackBus` is the low-level writer used by project hydration; this is
   * the mixer command. The target must be an existing `bus` track and cannot
   * be the channel itself. Routing the last member away leaves the bus as an
   * empty summing channel rather than deleting it.
   */
  assignTrackToBus(trackId: string, busId: string | undefined): boolean {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    if (!track) return false;
    const requested = busId?.trim() || undefined;
    const target =
      requested &&
      requested !== trackId &&
      this.tracks().some(
        (candidate) => candidate.id === requested && candidate.type === 'bus',
      )
        ? requested
        : undefined;
    if (target === track.busId) return true;
    const before = track.busId;
    const targetName = target
      ? this.tracks().find((candidate) => candidate.id === target)?.name ?? 'Bus'
      : 'Master';
    this.runCommand(
      `Route ${track.name} → ${targetName}`,
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId ? { ...candidate, busId: target } : candidate,
          ),
        );
        this.engine.setTrackBus(trackId, target);
        this.syncSoloIsolation();
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === trackId ? { ...candidate, busId: before } : candidate,
          ),
        );
        this.engine.setTrackBus(trackId, before);
        this.syncSoloIsolation();
      },
    );
    return true;
  }

  setPadRouting(padId: string, busId: string) {
    this.tracks.update((ts) =>
      ts.map((t) => {
        if (t.id === MusicManagerService.DRUM_TRACK_ID) {
          const newPads =
            (t as any).pads?.map((p: any) =>
              p.id === padId ? { ...p, busId } : p
            ) || [];
          return { ...t, pads: newPads };
        }
        return t;
      })
    );
  }

  updateDrumSwing(amount: number) {
    this.tracks.update((ts) =>
      ts.map((t) => {
        if (t.id === MusicManagerService.DRUM_TRACK_ID) {
          return { ...t, swingAmount: amount };
        }
        return t;
      })
    );
  }

  // ── Misc helpers (non-history) ────────────────────────────────────

  ensureTrack(instrumentId: string) {
    const existing = this.tracks().find((t) => t.instrumentId === instrumentId);
    if (!existing) {
      return this.addTrack('New ' + instrumentId, instrumentId);
    }
    return existing.id;
  }

  setTrackColor(id: string, color: string) {
    this.tracks.update((ts) =>
      ts.map((t) => (t.id === id ? { ...t, color } : t))
    );
  }

  reorderTrack(fromIndex: number, toIndex: number) {
    this.tracks.update((ts) => {
      const next = [...ts];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }

  setTrackQualityMode(id: string, mode: 'performance' | 'quality') {
    this.tracks.update((ts) =>
      ts.map((t) => (t.id === id ? { ...t, qualityMode: mode } : t))
    );
  }

  /**
   * Set the velocity of every note starting on one pattern step. Notes are
   * the source of truth for playback and export, so this edits them directly
   * as one undoable step.
   */
  setStepVelocity(id: string, stepIndex: number, velocity: number): boolean {
    const t = this.tracks().find((x) => x.id === id);
    if (!t || !Number.isFinite(stepIndex) || !Number.isFinite(velocity)) {
      return false;
    }
    const targets = t.notes.filter((n) => Math.floor(n.step) === stepIndex);
    if (targets.length === 0) return false;
    const value = Math.max(0.05, Math.min(1, Math.round(velocity * 100) / 100));
    this.updateNotes(
      id,
      targets.map((n) => ({ id: n.id, patch: { velocity: value } })),
      'Set Step Velocity',
      `step-velocity:${id}:${stepIndex}`,
    );
    return true;
  }

  snapshotPatternVersion(trackId: string, slotId: string, versionName: string) {
    this.tracks.update((ts) =>
      ts.map((t) => {
        if (t.id !== trackId) return t;
        const slot = t.patternSlots?.find((s) => s.id === slotId);
        if (!slot) return t;
        const versionId = 'v-' + Date.now();
        const newVersion: PatternVersion = {
          id: versionId,
          name: versionName,
          steps: [...t.steps],
          notes: this.clone(t.notes),
          chordStamps: this.clone(t.chordStamps || []),
        };
        return {
          ...t,
          patternSlots: t.patternSlots?.map((s) =>
            s.id === slotId
              ? { ...s, versions: [...s.versions, newVersion] }
              : s
          ),
        };
      })
    );
  }

  clearPatternLane(id: string) {
    this.tracks.update((ts) =>
      ts.map((t) =>
        t.id === id
          ? {
              ...t,
              steps: new Array(t.steps.length).fill(false),
              notes: [],
              chordStamps: [],
            }
          : t
      )
    );
  }
  recallPatternSlot(id: string, slotId: string) {
    const before = this.tracks().find((t) => t.id === id);
    const slot = before?.patternSlots?.find((s) => s.id === slotId);
    // Nothing captured for this scene yet — nothing to recall.
    if (!before || !slot || slot.versions.length === 0) return;
    const notesBefore = this.clone(before.notes);
    const stampsBefore = this.clone(before.chordStamps ?? []);
    const stepsBefore = [...before.steps];
    const activeBefore = before.activePatternSlotId;
    this.runCommand(
      'Recall Pattern',
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => {
            if (t.id !== id) return t;
            const current = t.patternSlots?.find((s) => s.id === slotId);
            if (!current) return t;
            // Restore the most recently saved version so new snapshots are recalled.
            const version = current.versions[current.versions.length - 1];
            const restored = this.pruneChordStamps(
              version?.notes || t.notes,
              version?.chordStamps ?? t.chordStamps
            );
            return {
              ...t,
              steps: [...(version?.steps || t.steps)],
              notes: restored.notes.map((n) => this.clone(n)),
              chordStamps: restored.chordStamps.map((s) => this.clone(s)),
              activePatternSlotId: slotId,
            };
          })
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === id
              ? {
                  ...t,
                  notes: this.clone(notesBefore),
                  chordStamps: this.clone(stampsBefore),
                  steps: [...stepsBefore],
                  activePatternSlotId: activeBefore,
                }
              : t
          )
        );
      }
    );
  }

  /**
   * Capture the track's CURRENT pattern (notes + steps) into a fixed-id
   * pattern slot (e.g. the performance grid's `slot-<row>` scenes). History-
   * wrapped so capture is undoable. Creates the slot when missing.
   */
  capturePatternSlot(trackId: string, slotId: string, name: string) {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track) return;
    const notesBefore = this.clone(track.notes);
    const stepsBefore = [...track.steps];
    const activeBefore = track.activePatternSlotId;
    const slotsBefore = this.clone(track.patternSlots || []);
    this.runCommand(
      'Capture Pattern',
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => {
            if (t.id !== trackId) return t;
            const version: PatternVersion = {
              id: 'v-' + Date.now(),
              name,
              steps: [...t.steps],
              notes: this.clone(t.notes),
              chordStamps: this.clone(t.chordStamps || []),
            };
            const slots = [...(t.patternSlots || [])];
            const existingIdx = slots.findIndex((s) => s.id === slotId);
            if (existingIdx >= 0) {
              slots[existingIdx] = {
                id: slotId,
                name,
                activeVersionId: version.id,
                versions: [...slots[existingIdx].versions, version],
              };
            } else {
              slots.push({
                id: slotId,
                name,
                activeVersionId: version.id,
                versions: [version],
              });
            }
            return { ...t, patternSlots: slots, activePatternSlotId: slotId };
          })
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) =>
            t.id === trackId
              ? {
                  ...t,
                  notes: this.clone(notesBefore),
                  steps: [...stepsBefore],
                  patternSlots: this.clone(slotsBefore),
                  activePatternSlotId: activeBefore,
                }
              : t
          )
        );
      }
    );
  }

  snapshotProject(): Project | null {
    const current = this.projectService.currentProject();
    if (!current) return null;
    return {
      ...current,
      tracks: this.tracks() as any,
      bpm: this.engine.tempo(),
      updatedAt: Date.now(),
      // Sprint A3 Phase 5 — persist take-lane state (takes, active, punch-in,
      // comp stacks, sections) alongside the arrangement.
      takeState: this.takeManager.serialize(),
    } as Project & { takeState: ReturnType<TakeManagerService['serialize']> };
  }

  importProject(file: File) {
    if (!file) return;
    const oldTracks = this.clone(this.tracks());
    const oldBpm = this.engine.tempo();
    const reader = new FileReader();
    reader.onload = (e: any) => {
      try {
        const data = JSON.parse(e.target.result);
        this.runCommand(
          'Import Project',
          () => {
            if (data.tracks) this.tracks.set(data.tracks);
            if (data.bpm) this.engine.tempo.set(data.bpm);
          },
          () => {
            this.tracks.set(this.clone(oldTracks));
            this.engine.tempo.set(oldBpm);
          }
        );
      } catch (err) {
        console.error('Import failed', err);
      }
    };
    reader.readAsText(file);
  }

  launchScene(id: string) {
    this.activeSceneId.set(id);
  }

  /**
   * Promote a take region into the arrangement as a comp section. The take
   * assigned to the region (explicit, or the track's active take) now plays
   * that step span during transport — the "bake region to timeline" action.
   */
  promoteTakeRegion(trackId: string, clipId: string, region: any) {
    const takeId =
      region?.takeId ?? this.takeManager.getActiveTake(trackId)()?.id ?? null;
    const startStep = Number(region?.startStep ?? region?.start ?? 0);
    const endStep = Number(
      region?.endStep ?? region?.end ?? startStep + 16
    );
    if (
      !trackId ||
      !takeId ||
      !Number.isFinite(startStep) ||
      !Number.isFinite(endStep) ||
      endStep <= startStep
    ) {
      this.logger.warn('promoteTakeRegion: invalid region/take', {
        trackId,
        clipId,
        region,
      });
      return null;
    }
    const section = this.takeManager.setSection(
      trackId,
      Math.floor(startStep),
      Math.ceil(endStep),
      takeId
    );
    this.logger.info(
      `Promoted take ${takeId} to section ${section.startStep}-${section.endStep}`
    );
    return section;
  }

  /**
   * Bounce a single track to a WAV file through the offline render engine
   * (synth notes + audio clips, respecting mute and clip fades). Returns the
   * bounce result (blob/url/peak/RMS) or null when the track is unknown.
   */
  async bounceTrack(
    id: string,
    format: 'wav-16' | 'wav-32' | 'wav-32-float' = 'wav-32-float'
  ) {
    const track = this.tracks().find((t) => t.id === id);
    if (!track) {
      this.logger.warn('bounceTrack: unknown track', id);
      return null;
    }
    this.logger.info(`Bouncing track: ${track.name}`);
    return this.offlineBounce.bounceTrack(id, format);
  }

  /** Import audio files into the project (delegates to the import editor). */
  importAudio(): Promise<void> {
    return this.audioImporter.importFiles();
  }
  startRecording() {
    this.recordingEngine.startRecording();
  }
  /**
   * Stop the current audio pass and resolve once the take is durable.
   *
   * `StudioRecordingEngineService.stopRecording()` is asynchronous end to end:
   * worklet FLUSH handshake → WAV encode → IndexedDB commit. This call used to
   * drop that promise and resolve immediately, so the background / pagehide
   * safety stop had no way to know the artist's audio was actually saved — a
   * WebView frozen mid-flush lost the performance while every caller reported
   * success. Guarded so the empty engine mocks in tests stay valid.
   */
  async stopRecording(_id: string): Promise<null> {
    if (typeof this.recordingEngine?.stopRecording === "function") {
      await this.recordingEngine.stopRecording();
    }
    return null;
  }

  /**
   * Place a finished transport pass on the track it was armed for.
   *
   * The recorded WAV used to persist only in the recorder's own store, so the
   * transport's audio never became arrangement material. This turns it into a
   * real audio clip at the punched-in bar — the buffer is cached by the clip's
   * `audioRefId` so playback, save/restore, undo and stem export all resolve
   * the same PCM (see project-workspace's audio asset path).
   *
   * Returns the placement (bars) so the caller can tell the artist where the
   * take landed, or null when the destination track no longer exists.
   */
  placeRecordedTake(opts: {
    trackId: string;
    name: string;
    /** Decoded pass audio, or the resident window when a streamer is supplied. */
    buffer: AudioBuffer;
    /** Live bounded WAV streamer for the recorded pass, when available. */
    streamer?: SampleStreamer | null;
    /** Arrangement step where capture began (punch-in / loop position). */
    startStep: number;
    /** Tempo the pass was played at; defaults to the current tempo. */
    tempo?: number;
    /**
     * Seconds of pre-roll to discard from the WAV head before caching. The
     * recording path uses this when capture started before the punch (the
     * transport's start lookahead), so the clip begins on the performance and
     * not on a silent gap.
     */
    trimSeconds?: number;
    /** Clip gain relative to the track fader (defaults to unity). */
    clipGain?: number;
  }): {
    trackId: string;
    trackName: string;
    clipId: string;
    startBar: number;
    lengthBars: number;
  } | null {
    const track = this.tracks().find((candidate) => candidate.id === opts.trackId);
    if (!track) {
      this.logger.warn(
        `Recorded take: destination track ${opts.trackId} no longer exists`,
      );
      return null;
    }

    const streamer =
      opts.streamer && isLiveSampleStreamer(opts.streamer)
        ? opts.streamer
        : null;
    const streamDuration = streamer?.getDuration?.() ?? 0;
    const requestedTrim = Number(opts.trimSeconds) || 0;
    const originSeconds =
      streamer && requestedTrim > 0 && requestedTrim < streamDuration
        ? requestedTrim
        : 0;
    if (streamer && streamDuration > 0) {
      streamer.setPlayhead(originSeconds);
    }
    const resident = streamer?.getResidentBuffer?.() ?? null;
    const placeBuffer = streamer
      ? resident ?? opts.buffer
      : requestedTrim > 0
        ? this.trimRecordedBufferHead(opts.buffer, requestedTrim)
        : opts.buffer;
    const placedDuration =
      streamer && streamDuration > 0
        ? Math.max(0, streamDuration - originSeconds)
        : placeBuffer?.duration ?? 0;
    const placement = takePlacementFor({
      startStep: opts.startStep,
      durationSeconds: placedDuration,
      tempo: opts.tempo ?? this.engine.tempo(),
      // The engine maps a step to a fractional bar through the meter map, so
      // a take that crosses a meter change is placed on the right bar.
      barPositionAtStep:
        typeof this.engine.barPositionAtStep === 'function'
          ? (step: number) => this.engine.barPositionAtStep(step)
          : undefined,
    });
    const clipId = `clip_rec_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const clip: StudioClip = {
      id: clipId,
      name: opts.name,
      start: placement.startBar,
      length: placement.lengthBars,
      type: 'audio',
      audioRefId: clipId,
      offset: 0,
      clipGain: opts.clipGain ?? 1,
      fadeIn: 0,
      fadeOut: 0,
      ...(streamer
        ? {
            clipStreamer: streamer,
            clipOriginSeconds: originSeconds,
            clipLengthSeconds: placedDuration,
            clipSampleRate:
              streamer.getSampleRate?.() ||
              placeBuffer?.sampleRate ||
              this.engine.ctx?.sampleRate ||
              48000,
            clipChannels:
              streamer.getChannelCount?.() ||
              placeBuffer?.numberOfChannels ||
              2,
          }
        : {}),
    };
    // The reference cache, not the clip, owns the PCM: JSON snapshots (history,
    // autosave, portable bundles) must never try to serialise the buffer.
    this.stemAudioCache.set(clipId, placeBuffer);

    this.runCommand(
      'Record Take · ' + track.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === track.id
              ? { ...candidate, clips: [...(candidate.clips ?? []), clip] }
              : candidate,
          ),
        );
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((candidate) =>
            candidate.id === track.id
              ? {
                  ...candidate,
                  clips: (candidate.clips ?? []).filter(
                    (existing) => existing.id !== clipId,
                  ),
                }
              : candidate,
          ),
        );
      },
    );

    this.logger.info(
      `Recorded take placed on ${track.name} at bar ${placement.startBar} ` +
        `(${placement.lengthBars} bars)`,
    );
    return {
      trackId: track.id,
      trackName: track.name,
      clipId,
      startBar: placement.startBar,
      lengthBars: placement.lengthBars,
    };
  }

  /**
   * Drop leading frames from a captured take. Used to remove the transport
   * lookahead pre-roll so the clip starts on the first performed sample at the
   * punch position rather than a silent gap.
   */
  private trimRecordedBufferHead(
    buffer: AudioBuffer,
    seconds: number,
  ): AudioBuffer {
    const sampleRate =
      buffer.sampleRate || this.engine.ctx.sampleRate || 48000;
    const length = Number.isFinite(buffer.length) ? buffer.length : 0;
    const frames = Math.min(length, Math.round(seconds * sampleRate));
    if (!(frames > 0) || frames >= length) return buffer;
    const channels = Math.max(1, buffer.numberOfChannels || 1);
    const trimmed = this.engine.ctx.createBuffer(
      channels,
      length - frames,
      sampleRate,
    );
    for (let channel = 0; channel < channels; channel++) {
      trimmed.copyToChannel(
        buffer.getChannelData(channel).subarray(frames),
        channel,
      );
    }
    return trimmed;
  }

  /** Create (or re-use) an automation lane for a track parameter. */
  addAutomationLane(trackId: string, param: string) {
    const lane = this.automation.ensureLane(trackId, param);
    this.logger.info(`Added automation lane for ${param} on ${trackId}`);
    return lane;
  }

  // ── Live scenes ───────────────────────────────────────────────────

  /** Whether a slot carries audible material (live pattern or last capture). */
  patternSlotHasContent(track: TrackModel, slot: PatternSlot): boolean {
    if (track.activePatternSlotId === slot.id) {
      return (
        (track.notes?.length ?? 0) > 0 || (track.steps ?? []).some(Boolean)
      );
    }
    const latest = slot.versions.at(-1);
    return (
      (latest?.notes?.length ?? 0) > 0 || (latest?.steps ?? []).some(Boolean)
    );
  }

  /** Pattern columns across the pattern-bearing channels. */
  sceneColumnCount(): number {
    return this.tracks()
      .filter((t) => t.type !== "audio")
      .reduce((widest, t) => Math.max(widest, t.patternSlots?.length ?? 0), 0);
  }

  sceneColumnHasContent(column: number): boolean {
    return this.tracks()
      .filter((t) => t.type !== "audio")
      .some((t) => {
        const slot = t.patternSlots?.[column];
        return !!slot && this.patternSlotHasContent(t, slot);
      });
  }

  /**
   * Commit one scene column to the arrangement.
   *
   * Every channel with material in the column gets a clip referencing the
   * scene's existing pattern slot, so capture copies no notes and later edits
   * to that pattern still flow into the arrangement. The block is appended at
   * the current song end and recorded as one history step.
   */
  appendSceneToArrangement(column: number, bars = 4): number {
    const length = Math.max(1, Math.min(32, Math.round(Number(bars) || 4)));
    const start = this.arrangementEndBar();
    const stamp = Date.now();
    const captures: Array<{ trackId: string; clip: StudioClip }> = [];
    for (const track of this.tracks()) {
      if (track.type === "audio") continue;
      const slot = track.patternSlots?.[column];
      if (!slot || !this.patternSlotHasContent(track, slot)) continue;
      captures.push({
        trackId: track.id,
        clip: {
          id: `clip_${stamp}_${captures.length}`,
          start,
          length,
          name: slot.name,
          type: "midi",
          patternSlotId: slot.id,
        },
      });
    }
    if (captures.length === 0) return 0;

    const byTrack = new Map(
      captures.map((entry) => [entry.trackId, entry.clip]),
    );
    const ids = new Set(captures.map((entry) => entry.clip.id));
    this.runCommand(
      `Capture Scene · ${column + 1}`,
      () => {
        this.tracks.update((tracks) =>
          tracks.map((track) => {
            const clip = byTrack.get(track.id);
            return clip
              ? { ...track, clips: [...track.clips, this.clone(clip)] }
              : track;
          }),
        );
      },
      () => {
        this.tracks.update((tracks) =>
          tracks.map((track) =>
            track.clips.some((clip) => ids.has(clip.id))
              ? {
                  ...track,
                  clips: track.clips.filter((clip) => !ids.has(clip.id)),
                }
              : track,
          ),
        );
      },
    );
    return captures.length;
  }

  /**
   * Launch a scene column: channels that have material in it switch to that
   * pattern and playback follows the live patterns (not the arrangement's clip
   * windows). Channels without the scene keep what they are playing, exactly
   * like a clip launch that has no clip on that track.
   *
   * Returns how many channels switched.
   */
  launchSceneColumn(column: number): number {
    let switched = 0;
    for (const track of this.tracks()) {
      if (track.type === "audio") continue;
      const slot = track.patternSlots?.[column];
      if (!slot || !this.patternSlotHasContent(track, slot)) continue;
      if (track.activePatternSlotId !== slot.id) {
        this.setActivePatternSlot(track.id, slot.id);
      }
      this.clearLiveStop(track.id);
      this.prepareClipLaunchState(track.id, slot.id, slot);
      switched++;
    }
    const currentColumn = this.activeSceneColumn();
    const currentOverridden =
      this.scenePlaybackActive() &&
      currentColumn !== null &&
      this.sceneTempoOverride(currentColumn) !== null;
    if (!currentOverridden) this.sceneBaseTempo.set(this.engine.tempo());
    this.applyEngineTempo(
      this.sceneTempoOverride(column) ?? this.sceneBaseTempo(),
    );
    this.activeSceneColumn.set(column);
    this.sceneBarsElapsed = 0;
    this.scenePlaybackActive.set(true);
    const setMode = (this.engine as any).setPlayMode;
    if (typeof setMode === "function") setMode.call(this.engine, "pattern");
    return switched;
  }

  /**
   * Launch a single clip: that channel switches to the pattern and playback
   * follows the live patterns (the other channels keep what they play).
   */
  launchClipPattern(trackId: string, slotId: string): boolean {
    const track = this.tracks().find((t) => t.id === trackId);
    const slot = track?.patternSlots?.find((s) => s.id === slotId);
    if (!track || !slot) return false;
    if (track.activePatternSlotId !== slotId) {
      this.setActivePatternSlot(trackId, slotId);
    }
    this.clearLiveStop(trackId);
    this.prepareClipLaunchState(trackId, slotId, slot);
    this.scenePlaybackActive.set(true);
    const setMode = (this.engine as any).setPlayMode;
    if (typeof setMode === "function") setMode.call(this.engine, "pattern");
    return true;
  }

  /** Stop one playing channel without stopping the rest of the scene. */
  stopClipPattern(trackId: string, slotId: string): boolean {
    const track = this.tracks().find((t) => t.id === trackId);
    const slot = track?.patternSlots?.find((s) => s.id === slotId);
    if (!track || !slot) return false;
    this.oneShotStates.delete(trackId);
    this.liveStoppedSlots.update((stopped) => ({
      ...stopped,
      [trackId]: slotId,
    }));
    return true;
  }

  /** True while this channel is stopped by toggle or a finished one-shot clip. */
  isClipLaunchStopped(trackId: string, slotId: string): boolean {
    return this.liveStoppedSlots()[trackId] === slotId;
  }

  private clearLiveStop(trackId: string): void {
    if (!(trackId in this.liveStoppedSlots())) return;
    this.liveStoppedSlots.update((stopped) => {
      const next = { ...stopped };
      delete next[trackId];
      return next;
    });
  }

  private prepareClipLaunchState(
    trackId: string,
    slotId: string,
    slot: PatternSlot,
  ): void {
    const mode = slot.launchMode;
    if (mode === "trigger") {
      const track = this.tracks().find((candidate) => candidate.id === trackId);
      const span = track ? this.patternSpanForSlot(track, slotId) : 16;
      this.oneShotStates.set(trackId, {
        slotId,
        remaining: Math.max(1, span) + 1,
      });
    } else {
      this.oneShotStates.delete(trackId);
    }
  }

  /** Count down trigger clips; stop the channel after one pattern cycle. */
  private tickClipLaunchStates(): void {
    if (!this.scenePlaybackActive() || this.oneShotStates.size === 0) return;
    const tracks = this.tracks();
    for (const [trackId, state] of [...this.oneShotStates.entries()]) {
      const track = tracks.find((candidate) => candidate.id === trackId);
      if (!track || track.activePatternSlotId !== state.slotId) {
        this.oneShotStates.delete(trackId);
        continue;
      }
      state.remaining -= 1;
      if (state.remaining <= 0) {
        this.oneShotStates.delete(trackId);
        this.liveStoppedSlots.update((stopped) => ({
          ...stopped,
          [trackId]: state.slotId,
        }));
      }
    }
  }

  /** Leave live scene playback (playback returns to the arrangement clips). */
  stopScenePlayback(): void {
    const column = this.activeSceneColumn();
    const overridden =
      this.scenePlaybackActive() &&
      column !== null &&
      this.sceneTempoOverride(column) !== null;
    this.scenePlaybackActive.set(false);
    this.activeSceneColumn.set(null);
    this.sceneBarsElapsed = 0;
    this.liveStoppedSlots.set({});
    this.oneShotStates.clear();
    if (overridden) this.applyEngineTempo(this.sceneBaseTempo());
  }

  /** "Back to arrangement": stop the live scene and play the timeline. */
  backToArrangement(): void {
    this.stopScenePlayback();
    const setMode = (this.engine as any).setPlayMode;
    if (typeof setMode === "function") setMode.call(this.engine, "song");
  }

  /** Next scene with material, wrapping; null when the launched one is the only one. */
  nextSceneColumn(): number | null {
    const columns = this.sceneColumnCount();
    if (columns <= 1) return null;
    const current = this.activeSceneColumn();
    const start = current === null ? 0 : current + 1;
    for (let offset = 0; offset < columns; offset++) {
      const column = (start + offset) % columns;
      if (column === current) continue;
      if (this.sceneColumnHasContent(column)) return column;
    }
    return null;
  }

  /** Previous scene with material, wrapping (gamepad / hardware control). */
  previousSceneColumn(): number | null {
    const columns = this.sceneColumnCount();
    if (columns <= 1) return null;
    const current = this.activeSceneColumn();
    const start = current === null ? columns - 1 : current - 1;
    for (let offset = 0; offset < columns; offset++) {
      const column = ((start - offset) % columns + columns) % columns;
      if (column === current) continue;
      if (this.sceneColumnHasContent(column)) return column;
    }
    return null;
  }

  /**
   * Follow actions. Called once per transport step; advancing happens on a bar
   * line so a scene change never lands mid-beat.
   */
  private advanceSceneFollow(step: number): void {
    if (!this.scenePlaybackActive()) return;
    const column = this.activeSceneColumn();
    if (column === null) return;
    const rule = this.sceneFollowRule(column);
    // A scene rule owns its own ending: `loop` holds even when global Follow is
    // armed, and `advance` moves on even when it is off.
    if (!rule && !this.sceneFollowEnabled()) return;
    if (rule?.mode === "loop") return;
    if (step % 16 !== 0) return;
    this.sceneBarsElapsed += 1;
    const bars = Math.max(1, Math.floor(rule?.bars ?? this.sceneFollowBars()));
    if (this.sceneBarsElapsed < bars) return;
    this.sceneBarsElapsed = 0;
    const next = this.nextSceneColumn();
    if (next === null) {
      // Nothing else to follow. An explicit scene rule holds its scene rather
      // than silently deleting itself; the global toggle disarms as before.
      if (rule) return;
      this.sceneFollowEnabled.set(false);
      return;
    }
    this.launchSceneColumn(next);
    this.logger.info(`Follow action → scene ${next + 1}`);
  }

  // ── Generated recipes (blank-canvas killer) ───────────────────────

  /**
   * One-tap setup: snapshot current state, wipe, populate with the recipe's
   * curated tracks + drum steps + bpm. Single reversible history step.
   */
  applyGeneratedRecipe(recipe: IdeaRecipe): void {
    const beforeTracks = this.clone(this.tracks());
    const beforeBpm = this.engine.tempo();
    const beforeSel = this.selectedTrackId();

    // Build all new tracks in memory first.
    const newTracks: TrackModel[] = [];
    const stepsByTrack = new Map<string, boolean[]>();
    recipe.tracks.forEach((rt) => {
      const built = this.buildRecipeTrack(rt, newTracks.some((track) => track.type === 'drum'));
      newTracks.push(built);
      if (rt.drum) {
        stepsByTrack.set(
          built.id,
          this.expandDrumPattern(rt.drum.kick, rt.drum.snare, rt.drum.hat)
        );
      }
    });
    // Apply drum steps for tracks that have a drum pattern.
    if (stepsByTrack.size) {
      newTracks.forEach((t) => {
        const steps = stepsByTrack.get(t.id);
        if (steps) t.steps = steps;
      });
    }

    const setTempo = (bpm: number) => this.engine.tempo.set(bpm);
    const restore = () => {
      this.stemAudioCache.clear();
      this.tracks.set(this.clone(beforeTracks));
      this.selectedTrackId.set(beforeSel);
      setTempo(beforeBpm);
      this.syncSoloIsolation();
    };

    this.history.execute({
      name: 'Generate · ' + recipe.name,
      execute: () => {
        this.tracks.set(newTracks);
        this.selectedTrackId.set(newTracks[0]?.id ?? null);
        setTempo(recipe.bpm);
        this.syncSoloIsolation();
      },
      undo: restore,
    });
  }

  /** Build a `TrackModel` matching addTrack()'s shape, from a recipe track. */
  private buildRecipeTrack(rt: IdeaTrack, hasDrumTrack: boolean): TrackModel {
    const isDrum = !!rt.drum;
    const id = isDrum && !hasDrumTrack
      ? MusicManagerService.DRUM_TRACK_ID
      : 'track_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    // Older starter data names the melodic 808 bass for its drum lane. Use the
    // actual kit for drum lanes only; an 808 bass part must remain melodic.
    const instrumentId = isDrum && rt.instrumentId === 'trap-808-elite'
      ? 'trap-kit-elite'
      : rt.instrumentId;
    const preset = this.instruments
      .getPresets()
      .find((p) => p.id === instrumentId);
    const drumNotes: TrackNote[] = rt.drum
      ? ([
          [36, rt.drum.kick],
          [38, rt.drum.snare],
          [42, rt.drum.hat],
        ] as const).flatMap(([midi, steps]) =>
          steps.filter((step) => Number.isInteger(step) && step >= 0 && step < 64)
            .map((step) => ({
              id: `recipe_${id}_${midi}_${step}`,
              midi,
              step,
              length: 1,
              velocity: 0.8,
            }))
        )
      : [];
    return {
      id,
      name: rt.name,
      type: isDrum ? 'drum' : 'midi',
      instrumentId,
      ...(isDrum ? { drumSwing: rt.drum?.swing ?? 0 } : {}),
      muted: false,
      soloed: false,
      volume: 0.8,
      gain: 0.8,
      pan: 0,
      clips: [],
      notes: [
        ...rt.notes.map((n, i) => ({
          id: `recipe_${id}_${i}`,
          midi: n.midi,
          step: n.step,
          length: n.length,
          velocity: n.velocity,
        })),
        ...drumNotes,
      ],
      steps: new Array(64).fill(false),
      fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
      sendA: 0,
      sendB: 0,
      sendC: 0,
      sendD: 0,
      sendE: 0,
      sendF: 0,
      sendG: 0,
      sendH: 0,
      color: '#af25f4',
      synthParams: preset?.synth || { type: 'sine' },
      effects: [],
      patternSlots: this.createDefaultSlots(),
      activePatternSlotId: 'slot-0',
    };
  }

  /** Expand 3 lane-arrays (kick/snare/hat) → single 64-step boolean array. */
  private expandDrumPattern(
    kick: number[],
    snare: number[],
    hat: number[]
  ): boolean[] {
    const steps = new Array(64).fill(false);
    [...kick, ...snare, ...hat].forEach((i) => {
      if (i >= 0 && i < 64) steps[i] = true;
    });
    return steps;
  }

  /**
   * Create audio tracks from a stem split kept as WAV blobs. The five clips
   * stream from bounded resident windows, so applying a cached split never
   * decodes all stems into AudioBuffers. Hosts that cannot open a blob keep the
   * decode fallback for that stem only.
   */
  async addStreamedStemsAsAudioTracks(stems: Partial<Record<
    'vocals' | 'drums' | 'bass' | 'instrumental' | 'other',
    {
      wav: ArrayBuffer;
      duration: number;
      sampleRate?: number;
      channels?: number;
    }
  >>): Promise<void> {
    const beforeTracks = this.clone(this.tracks());
    const beforeSel = this.selectedTrackId();
    const order = ['vocals', 'drums', 'bass', 'instrumental', 'other'] as const;
    const labels: Record<(typeof order)[number], string> = {
      vocals: '🎤 Vocals',
      drums: '🥁 Drums',
      bass: '🎸 Bass',
      instrumental: '🎹 Instrumental',
      other: '🎺 Other',
    };

    const builtRefs: Array<{
      trackId: string;
      clipId: string;
      name: string;
      lengthBars: number;
      duration: number;
      sampleRate: number;
      channels: number;
      streamer: SampleStreamer | null;
      buffer: AudioBuffer | null;
    }> = [];
    const newTracks: TrackModel[] = [];

    for (const key of order) {
      const asset = stems[key];
      if (!asset || !asset.wav || !(asset.duration > 0)) continue;
      let streamer: SampleStreamer | null = null;
      let buffer: AudioBuffer | null = null;
      try {
        if (typeof Blob !== 'undefined') {
          streamer = await createBlobSampleStreamer(
            new Blob([asset.wav], { type: 'audio/wav' }),
            { maxResidentSeconds: 30, shortSampleThresholdSeconds: 10 },
          );
        }
      } catch {
        streamer = null;
      }
      if (!streamer) {
        try {
          const ctx = this.engine?.ctx;
          if (ctx?.decodeAudioData) {
            buffer = await ctx.decodeAudioData(asset.wav.slice(0));
          }
        } catch {
          buffer = null;
        }
      }
      if (!streamer && !buffer) continue;

      const duration =
        streamer?.getDuration?.() || buffer?.duration || asset.duration;
      const sampleRate =
        streamer?.getSampleRate?.() ||
        buffer?.sampleRate ||
        asset.sampleRate ||
        48000;
      const channels =
        streamer?.getChannelCount?.() ||
        buffer?.numberOfChannels ||
        asset.channels ||
        2;
      const trackId =
        'track_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      const clipId = 'stem_' + Date.now() + '_' + key;
      const track = this.buildRecipeTrack(
        {
          name: labels[key],
          instrumentId: 'sampler-elite',
          notes: [],
        },
        false,
      );
      track.id = trackId;
      track.type = 'audio';
      newTracks.push(track);
      builtRefs.push({
        trackId,
        clipId,
        name: labels[key],
        lengthBars: Math.max(1, Math.ceil(duration / (60 / 124 / 4))),
        duration,
        sampleRate,
        channels,
        streamer,
        buffer,
      });
    }
    if (builtRefs.length === 0) return;

    const withClips = newTracks.map((track) => {
      const ref = builtRefs.find((candidate) => candidate.trackId === track.id);
      if (!ref) return track;
      return {
        ...track,
        clips: [
          {
            id: ref.clipId,
            name: ref.name,
            start: 0,
            length: ref.lengthBars,
            type: 'audio',
            audioRefId: ref.clipId,
            clipGain: 1.0,
            ...(ref.streamer
              ? {
                  clipStreamer: ref.streamer,
                  clipOriginSeconds: 0,
                  clipLengthSeconds: ref.duration,
                  clipSampleRate: ref.sampleRate,
                  clipChannels: ref.channels,
                }
              : { reversed: false }),
          } as any,
        ],
      };
    });

    const restore = () => {
      builtRefs.forEach((ref) => {
        if (ref.buffer) this.stemAudioCache.delete(ref.clipId);
      });
      this.tracks.set(this.clone(beforeTracks));
      this.selectedTrackId.set(beforeSel);
      this.syncSoloIsolation();
    };

    this.history.execute({
      name: 'Add Stems (Split)',
      execute: () => {
        builtRefs.forEach((ref) => {
          if (ref.buffer) this.stemAudioCache.set(ref.clipId, ref.buffer);
          if (ref.streamer) ref.streamer.setPlayhead?.(0);
        });
        this.tracks.set(withClips);
        this.syncSoloIsolation();
      },
      undo: restore,
    });
  }

  /**
   * Create 4 audio tracks from a stem split — caches audio buffers in
   * `stemAudioCache` keyed by clip id, so audio survives undo/redo
   * (which would otherwise JSON-strip the AudioBuffer reference).
   */
  addStemsAsAudioTracks(stems: {
    vocals: AudioBuffer;
    drums: AudioBuffer;
    bass: AudioBuffer;
    instrumental: AudioBuffer;
    other?: AudioBuffer;
  }): void {
    const beforeTracks = this.clone(this.tracks());
    const beforeSel = this.selectedTrackId();

    const labels: Record<keyof typeof stems, string> = {
      vocals: '🎤 Vocals',
      drums: '🥁 Drums',
      bass: '🎸 Bass',
      instrumental: '🎹 Instrumental',
      other: '🎺 Other',
    };

    // Build tracks + clip refs (no buffer refs on the tracks signal itself).
    const builtRefs: Array<{
      trackId: string;
      clipId: string;
      name: string;
      buffer: AudioBuffer;
    }> = [];
    const newTracks: TrackModel[] = [];
    (Object.keys(stems) as (keyof typeof stems)[]).forEach((key) => {
      const buf = stems[key];
      if (!buf) return;
      const trackId =
        'track_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      const clipId = 'stem_' + Date.now() + '_' + key;
      const _barsAt124 = Math.ceil(buf.duration / (60 / 124 / 4));
      const track = this.buildRecipeTrack({
        name: labels[key] ?? key,
        instrumentId: 'sampler-elite',
        notes: [],
      }, false);
      track.id = trackId;
      track.type = 'audio';
      newTracks.push(track);
      builtRefs.push({
        trackId,
        clipId,
        name: labels[key] ?? key,
        buffer: buf,
      });
    });

    const restore = () => {
      builtRefs.forEach((r) => this.stemAudioCache.delete(r.clipId));
      this.tracks.set(this.clone(beforeTracks));
      this.selectedTrackId.set(beforeSel);
      this.syncSoloIsolation();
    };

    this.history.execute({
      name: 'Add Stems (Split)',
      execute: () => {
        builtRefs.forEach((r) => {
          this.stemAudioCache.set(r.clipId, r.buffer);
          // Add the audio clip referencing the cache by id.
          this.addClipToTrack(r.trackId, {
            id: r.clipId,
            name: r.name,
            start: 0,
            length: Math.max(
              1,
              builtRefs[0]
                ? Math.ceil(builtRefs[0].buffer.duration / (60 / 124 / 4))
                : 4
            ),
            type: 'audio',
            audioRefId: r.clipId,
            reversed: false,
            clipGain: 1.0,
          } as any);
        });
        this.tracks.set(newTracks);
        this.syncSoloIsolation();
      },
      undo: restore,
    });
  }

  /**
   * Add a single recorded audio take as a new track in the arrangement.
   * Called by the Audio Recorder's "Export to Arrangement" button.
   */
  addAudioTrack(opts: {
    id: string;
    name: string;
    color: string;
    buffer: AudioBuffer;
    offset: number;
    clipStreamer?: SampleStreamer | null;
    clipOriginSeconds?: number;
    clipLengthSeconds?: number;
    clipSampleRate?: number;
    clipChannels?: number;
    reversed?: boolean;
    clipGain?: number;
    importReversedFlag?: boolean;
  }): void {
    const trackId = opts.id || 'audio_' + Date.now();
    const clipId = 'clip_' + Date.now();
    const durationSec =
      opts.clipLengthSeconds && opts.clipLengthSeconds > 0
        ? opts.clipLengthSeconds
        : opts.buffer.duration;
    const barsAtBpm = Math.ceil(
      durationSec / (60 / this.engine.tempo() / 4)
    );

    const track: TrackModel = {
      id: trackId,
      name: opts.name || 'Audio Take',
      type: 'audio',
      instrumentId: 'sampler-elite',
      muted: false,
      soloed: false,
      volume: 0.8,
      gain: 0.8,
      pan: 0,
      clips: [
        {
          id: clipId,
          name: opts.name,
          start: opts.offset || 0,
          length: Math.max(1, barsAtBpm),
          type: 'audio',
          // `playStep` resolves the clip's audio via audioRefId -> stemAudioCache;
          // without this the dispatch block is skipped entirely.
          audioRefId: clipId,
          ...(opts.clipStreamer
            ? {
                clipStreamer: opts.clipStreamer,
                clipOriginSeconds: opts.clipOriginSeconds ?? 0,
                clipLengthSeconds: durationSec,
                clipSampleRate:
                  opts.clipSampleRate ?? opts.buffer.sampleRate ?? 48000,
                clipChannels:
                  opts.clipChannels ?? opts.buffer.numberOfChannels ?? 2,
              }
            : {}),
          ...(opts.clipStreamer
            ? {
                // A streamed clip carries clip gain but not reversal (its
                // resident window plays un-reversed live and in the bounce),
                // so both paths must still agree on the level.
                clipGain: (opts as any).clipGain ?? 1.0,
              }
            : {
                reversed: (opts as any).reversed ?? false,
                clipGain: (opts as any).clipGain ?? 1.0,
                importReversedFlag: false,
              }),
        } as any,
      ],
      notes: [],
      steps: new Array(64).fill(false),
      fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
      sendA: 0,
      sendB: 0,
      sendC: 0,
      sendD: 0,
      sendE: 0,
      sendF: 0,
      sendG: 0,
      sendH: 0,
      color: opts.color || '#E11D48',
      synthParams: { type: 'sine' },
      effects: [],
      patternSlots: this.createDefaultSlots(),
      activePatternSlotId: 'slot-0',
    };

    // Cache the AudioBuffer so it survives undo/redo (JSON strips buffers)
    this.stemAudioCache.set(clipId, opts.buffer);
    this.tracks.update((ts) => [...ts, track]);
    this.selectedTrackId.set(trackId);
    this.syncSoloIsolation();
  }

  // ── Track freeze / bounce-in-place ────────────────────────────────

  /** True while this track plays a baked render instead of its synth. */
  isTrackFrozen(trackId: string): boolean {
    return !!this.tracks().find((t) => t.id === trackId)?.frozenBackup;
  }

  /**
   * Render a MIDI/drum track offline, then swap its pattern for that render.
   *
   * This is the CPU escape hatch long MIDI projects need: a heavy synth track
   * costs the same as one audio clip once it is baked. The original notes and
   * clips are kept in `frozenBackup`, so thawing is a restore — no pattern is
   * ever lost by freezing.
   *
   * Returns false (and changes nothing) when the track cannot be baked
   * meaningfully: audio tracks are already audio, and a muted track (or a
   * non-soloed track while something else is soloed) would bake silence.
   */
  async freezeTrack(trackId: string): Promise<boolean> {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track || track.frozenBackup) return false;
    if (track.type === "audio") return false;
    if (track.type === 'bus' || !isTrackAudibleUnderSolo(track, this.tracks())) {
      return false;
    }
    if (this.offlineBounce.isBouncing()) return false;

    this.logger.info(`Freezing track ${track.name}…`);
    // Bake the inserts only. Phase, cutoff, pan/law, VCA, fader and sends stay
    // live on the frozen channel and are applied once during playback.
    const result = await this.offlineBounce.bounceTrack(
      trackId,
      "wav-32-float",
      1.0,
      { preChannel: true },
    );
    if (!result) return false;

    let buffer: AudioBuffer;
    try {
      buffer = await this.engine.ctx.decodeAudioData(
        await result.blob.arrayBuffer(),
      );
    } catch (err) {
      this.logger.error("Freeze: rendered audio could not be decoded", err);
      return false;
    }

    const clipId = `frozen_${trackId}_${Date.now()}`;
    this.stemAudioCache.set(clipId, buffer);
    const frozen = buildFrozenTrack(track, {
      clipId,
      durationSeconds: buffer.duration,
      tempo: this.engine.tempo(),
      meter: this.engine.meterAtStep(0),
      now: Date.now(),
    });
    const snapshot = this.clone(track);

    this.runCommand(
      "Freeze Track · " + track.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => (t.id === trackId ? frozen : t)),
        );
        this.syncTrackInsertChains(trackId);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => (t.id === trackId ? snapshot : t)),
        );
        this.syncTrackInsertChains(trackId);
      },
    );
    this.logger.info(
      `Froze ${track.name}: ${frozen.clips?.[0]?.length ?? 0} bars baked`,
    );
    return true;
  }

  /** Restore a frozen track's pattern, notes and clips. */
  unfreezeTrack(trackId: string): boolean {
    const track = this.tracks().find((t) => t.id === trackId);
    if (!track?.frozenBackup) return false;
    const thawed = restoreFrozenTrack(track);
    const snapshot = this.clone(track);

    this.runCommand(
      "Unfreeze Track · " + track.name,
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => (t.id === trackId ? thawed : t)),
        );
        this.syncTrackInsertChains(trackId);
      },
      () => {
        this.tracks.update((ts) =>
          ts.map((t) => (t.id === trackId ? snapshot : t)),
        );
        this.syncTrackInsertChains(trackId);
      },
    );
    return true;
  }

  // ── Playback engine stepper ───────────────────────────────────────

  /** Apply per-channel swing before moving a pattern note to song time. */
  private noteWithTrackSwing(track: TrackModel, note: TrackNote): TrackNote {
    if (!Number.isFinite(track.drumSwing) || Math.floor(note.step) % 2 === 0) return note;
    const swing = Math.max(0, Math.min(0.75, track.drumSwing!));
    return { ...note, microOffset: (note.microOffset ?? 0) + swing };
  }

  /** Invalid or absent saved values retain the legacy transport-length cycle. */
  drumPatternSpan(track: TrackModel): number {
    const length = track.drumPatternLength;
    return Number.isInteger(length) && length! >= 1 && length! <= 64
      ? length! : Math.max(1, this.engine.loopLengthSteps?.() ?? 64);
  }

  /** Clip-level loop length in bars, or null when the slot inherits its track span. */
  patternSlotLoopBars(track: TrackModel, slotId: string | null | undefined): number | null {
    if (!slotId) return null;
    const bars = track.patternSlots?.find((slot) => slot.id === slotId)?.loopBars;
    return Number.isInteger(bars) && bars! >= 1 && bars! <= 32 ? bars! : null;
  }

  /** Pattern cycle in steps for a clip or slot, including its optional loop bars. */
  patternSpanForSlot(track: TrackModel, slotId?: string | null): number {
    const bars = this.patternSlotLoopBars(track, slotId);
    if (bars) {
      const steps = this.engine.stepsForBars?.(0, bars) ?? bars * 16;
      return Math.max(1, Math.round(steps));
    }
    return this.drumPatternSpan(track);
  }

  /** Convert a clip's bar-based start/length through the meter-aware clock. */
  private clipStartStep(clip: StudioClip): number {
    const bar = Math.max(0, clip.start || 0);
    return Math.max(0, Math.round(this.engine.stepAtBar?.(bar) ?? bar * 16));
  }

  private clipStepLength(clip: StudioClip): number {
    const bar = Math.max(0, clip.start || 0);
    const bars = Math.max(0, clip.length || 0);
    if (!Number.isFinite(bars)) return Number.POSITIVE_INFINITY;
    return Math.max(1, Math.round(this.engine.stepsForBars?.(bar, bars) ?? bars * 16));
  }

  private barsForEndStep(step: number): number {
    return Math.max(1, this.engine.barCountForStep?.(step) ?? Math.ceil(step / 16));
  }

  /** Local drum step currently playing, or null outside a MIDI clip. */
  drumStepAt(track: TrackModel, step: number, patternStep = step): number | null {
    const clips = track.clips ?? [];
    const freeRunning = this.scenePlaybackActive() || !clips.length;
    const clip = freeRunning ? null : clips.find((c) => {
      const start = this.clipStartStep(c);
      return c.type !== 'audio' && step >= start && step < start + this.clipStepLength(c);
    });
    if (!freeRunning && !clip) return null;
    const start = clip ? this.clipStartStep(clip) : 0;
    const end = clip ? start + this.clipStepLength(clip) : Infinity;
    const position = freeRunning || (start === 0 && end >= (this.engine.loopLengthSteps?.() ?? 64))
      ? patternStep : step - start;
    const span = this.patternSpanForSlot(
      track,
      clip?.patternSlotId ?? (freeRunning ? track.activePatternSlotId : null),
    );
    return ((position % span) + span) % span;
  }

  /** Expand pattern clips to absolute note positions for offline rendering. */
  arrangementNotes(track: TrackModel, endStep?: number): TrackNote[] {
    const clips = track.clips ?? [];
    // Existing projects with no explicit channel cycle keep their old export behavior.
    if (!clips.length && !(track.drumPatternLength && endStep !== undefined))
      return (track.notes ?? []).map((note) => this.noteWithTrackSwing(track, note));
    const windows = clips.length ? clips : [{ start: 0, length: this.barsForEndStep(endStep!), type: 'midi' } as StudioClip];
    const result: TrackNote[] = [];
    for (const clip of windows) {
      if (clip.type === 'audio') continue;
      const start = this.clipStartStep(clip);
      const end = Math.min(endStep ?? Infinity, start + this.clipStepLength(clip));
      const span = this.patternSpanForSlot(
        track,
        clip.patternSlotId ?? (clips.length ? null : track.activePatternSlotId),
      );
      const notes = this.notesForClip(track, clip, track.notes ?? []);
      for (let base = start; base < end; base += span) {
        for (const note of notes) {
          if (note.step < 0 || note.step >= span || base + Math.floor(note.step) >= end) continue;
          result.push({ ...this.noteWithTrackSwing(track, note), step: base + note.step });
        }
      }
    }
    return result;
  }

  /** Preload the working notes and pattern clips before transport or export. */
  async prepareTrackSamples(track: TrackModel, strict = false): Promise<void> {
    const sampleInstruments: Array<{ instrumentId: string; transpose: number }> = [];
    if (this.instruments.isSamplePreset?.(track.instrumentId)) {
      sampleInstruments.push({ instrumentId: track.instrumentId, transpose: 0 });
    }
    for (const layer of track.instrumentLayers ?? []) {
      if (layer.enabled === false || layer.gain <= 0) continue;
      if (this.instruments.isSamplePreset?.(layer.instrumentId)) {
        sampleInstruments.push({ instrumentId: layer.instrumentId, transpose: layer.transpose });
      }
    }
    if (!sampleInstruments.length) return;
    const notes = strict ? this.arrangementNotes(track, track.clips?.length ? undefined : this.drumPatternSpan(track)) : [
      ...(track.notes ?? []), ...this.arrangementNotes(track),
    ];
    const unique = new Map<string, { instrumentId: string; midi: number; velocity: number }>();
    for (const note of notes) {
      if (note.params?.sampleBuffer?.duration > 0 ||
          (note.params?.sampleRefId && this.stemAudioCache.has(note.params.sampleRefId))) continue;
      for (const inst of sampleInstruments) {
        const midi = note.midi + inst.transpose;
        if (midi < 0 || midi > 127) continue;
        const velocity = note.velocity ?? 0.8;
        unique.set(`${inst.instrumentId}:${midi}:${velocity}`, {
          instrumentId: inst.instrumentId,
          midi,
          velocity,
        });
      }
    }
    await Promise.all([...unique.values()].map(async ({ instrumentId, midi, velocity }) => {
      try {
        await this.instruments.loadPresetSample(instrumentId, midi, velocity);
      } catch (error) {
        if (strict) throw error;
        this.logger.warn(`Studio: sample unavailable on “${track.name}”; using synth fallback.`, error);
      }
    }));
  }

  private preparePlaybackSamples(): Promise<void> | void {
    const allTracks = this.tracks();
    const tracks = allTracks.filter((track) => {
      if (!isTrackAudibleUnderSolo(track, allTracks) || track.type === 'audio') return false;
      if (this.instruments.isSamplePreset?.(track.instrumentId)) return true;
      return (track.instrumentLayers ?? []).some(
        (layer) =>
          layer.enabled !== false &&
          layer.gain > 0 &&
          this.instruments.isSamplePreset?.(layer.instrumentId),
      );
    });
    if (!tracks.length) return;
    return Promise.all(tracks.map((track) => this.prepareTrackSamples(track))).then(() => undefined);
  }

  playStep(
    step: number,
    time: number,
    duration: number,
    patternStep = step,
    resumeAudio = false,
    timing?: StepTiming,
  ) {
    this.advanceSceneFollow(step);
    this.tickClipLaunchStates();
    // Swing delays the second half of each notated beat. The engine owns the
    // meter (4 steps per beat in 4/4, 2 in 6/8, 8 in 2/2), so no fixed
    // 16-step bar is assumed here.
    const stepsPerBeat = Math.max(
      1,
      this.engine.stepsPerNotatedBeatAt?.(step) ?? 4,
    );
    const stepInBeat = step % stepsPerBeat;
    const isOffbeat = stepInBeat % 2 !== 0;
    const drumTrack = this.tracks().find(
      (t) => t.id === MusicManagerService.DRUM_TRACK_ID
    );
    const swingOffset = isOffbeat ? (drumTrack as any)?.swingAmount || 0 : 0;
    const timingContext = timing ?? stepTiming(step, duration);
    const tickSeconds = (offsetTicks: number) =>
      timingContext.secondsAtOffset(offsetTicks);
    // Global swing is half a step at 100%; channel swing is applied per note.
    const swungTicks = swingDelayTicks(swingOffset, 0.5);
    const swungTime = time + tickSeconds(swungTicks);

    const allTracks = this.tracks();
    allTracks
      .filter(
        (t) =>
          isTrackAudibleUnderSolo(t, allTracks) &&
          !(
            this.scenePlaybackActive() &&
            t.type !== "audio" &&
            this.isClipLaunchStopped(t.id, t.activePatternSlotId ?? "")
          ),
      )
      .forEach((t) => {

      // Track gain is one fader stage, exactly like the offline bounce's
      // per-track channel gain. It used to be folded into every voice's peak as
      // well, so once the artist moved the fader the live level became gain²
      // while the bounce stayed at gain. Prime the fader (base × VCA) here and
      // let voice peaks carry only velocity / clip gain. An active level lane
      // owns the live fader instead.
      if (!this.hasActiveLevelLane(t.id)) {
        this.engine.setBaseFaderGain(t.id, t.gain);
      }
      const normalizedTrack = normalizeTrackPanWidth(t);
      const trackPan = normalizedTrack.pan ?? 0;
      // Keep the live channel's M/S width stage in sync with the saved track,
      // unless an enabled stereoWidth automation lane already drives it.
      if (!this.hasActiveStereoWidthLane(t.id)) {
        this.engine.updateTrack?.(t.id, {
          stereoWidth: normalizedTrack.stereoWidth ?? 0,
        });
      }
      // Track pan belongs on the channel panner, after the width stage. A
      // pan lane owns that panner while it is active.
      if (!this.hasActivePanLane(t.id)) {
        this.engine.updateTrack?.(t.id, { pan: trackPan });
      }

      // Sprint A3 Phase 4/5 — comp playback: a section-assigned take wins for
      // this step (sectional comp), else the active take snapshot, else the
      // working copy.
      const takeNotes = this.takeManager.getCompNotesForStepNow(t.id, step);
      const playNotes = takeNotes.length > 0 ? takeNotes : t.notes;

      const clips = t.clips ?? [];
      // Seeded MIDI tracks often have notes before they have arrangement
      // clips. Treat that as an active pattern instead of silently producing
      // no sound; explicit clips still gate playback as before.
      const playableClips =
        this.scenePlaybackActive() && t.type !== "audio"
          ? [LIVE_SCENE_CLIP]
          : clips.length > 0
          ? clips
          : [
              {
                start: 0,
                length: Number.POSITIVE_INFINITY,
                type: 'midi',
              } as StudioClip,
            ];

      playableClips.forEach((clip) => {
        // Gate in STEPS, never whole bars: clips snap to quarter bars, so a
        // clip drawn at bar 8.5 starts on step 136. The old bar-based test
        // delayed such a MIDI clip by up to a bar, and `bar === clip.start`
        // could never be true for it, so a fractional-start audio clip was
        // simply silent.
        const startStep = this.clipStartStep(clip);
        const endStep = startStep + this.clipStepLength(clip);
        if (step < startStep || step >= endStep) return;

        // Pattern instance: a clip plays the pattern it references rather than
        // whatever the track's live working pattern has become since.
        const clipNotes =
          clip.type === 'audio' ? [] : this.notesForClip(t, clip, playNotes);

        if (clip.type !== 'audio') {
          // Pattern position is CLIP-RELATIVE: a clip is a window onto its
          // pattern, so it must start the pattern where it starts. The old
          // global `step % 64` phase made a clip drawn at bar 8.5 begin on
          // pattern step 8 — i.e. play the wrong bar of its own pattern.
          const sceneLive = this.scenePlaybackActive() && t.type !== "audio";
          const patternSpan = this.patternSpanForSlot(
            t,
            sceneLive ? t.activePatternSlotId : clip.patternSlotId,
          );
          const continuousClip = startStep === 0 && endStep >= (this.engine.loopLengthSteps?.() ?? 64);
          const followsPatternClock = t.type === 'drum' || !!t.drumPatternLength;
          const position = followsPatternClock && (this.scenePlaybackActive() || !clips.length || continuousClip)
            ? patternStep : step - startStep;
          const localStep = ((position % patternSpan) + patternSpan) % patternSpan;
          clipNotes
            .filter((n) => Math.floor(n.step) === localStep)
            .forEach((n) => {
              if (n.probability !== undefined && Math.random() >= n.probability)
                return; // Skip based on probability

              // Sub-grid placement: the 1/32 and 1/8T snaps store a
              // FRACTIONAL `step` (x.5 / x.333). The step gate above floors
              // that to the surrounding step, so without carrying the
              // fraction into the schedule time every sub-grid note played a
              // half/third of a step early — the on-screen grid and what you
              // heard disagreed. microOffset stays additive on top.
              const stepFraction = n.step - Math.floor(n.step);
              const swungNote = this.noteWithTrackSwing(t, n);
              // Both the sub-step position and the artist's micro-offset are
              // quantized onto the PPQ grid once, then converted with the
              // step's exact seconds-per-tick. No per-tempo re-rounding.
              const startOffsetTicks =
                stepsToTicks(stepFraction) +
                stepsToTicks(swungNote.microOffset ?? 0);
              const microTime = time + tickSeconds(swungTicks + startOffsetTicks);
              const baseFreq = 440 * Math.pow(2, (n.midi - 69) / 12);
              // Per-pad tune rides in the drum note params (semitones); it
              // shifts both ends of a glide so a tuned 808 still slides.
              const tuneRaw = Number((n as any).params?.tune ?? 0);
              const tune = Number.isFinite(tuneRaw)
                ? Math.max(-24, Math.min(24, tuneRaw))
                : 0;
              const freq = baseFreq * Math.pow(2, ((n.pitchBend ?? 0) + tune) / 12);
              // Slide notes: glide from the base pitch to the pitch-bend target
              const glideTo =
                n.isSlide && (n.pitchBend ?? 0) !== 0
                  ? freq
                  : undefined;
              // The voice must START at the un-bent pitch: starting at the
              // bent frequency made every slide a no-op (start == target).
              const startFreq =
                glideTo !== undefined
                  ? baseFreq * Math.pow(2, tune / 12)
                  : freq;
              const synthParams = glideTo !== undefined
                ? { ...t.synthParams, glideTo: baseFreq * Math.pow(2, ((n.pitchBend ?? 0) + tune) / 12) }
                : t.synthParams;

              // Articulation-driven length multiplier
              let lengthMul = 1.0;
              switch (n.articulation) {
                case 'staccato':
                  lengthMul = 0.25;
                  break;
                case 'legato':
                  lengthMul = 1.1;
                  break;
                case 'portamento':
                  lengthMul = 1.0;
                  break;
                case 'pizzicato':
                  lengthMul = 0.15;
                  break;
                case 'accent':
                  lengthMul = 0.5;
                  break;
              }

              // Track pan is applied after the width stage, not per voice.
              const notePan =
                n.notePan ??
                (t.type === 'drum'
                  ? Number((n as any).params?.pan ?? 0)
                  : 0);
              const ratchet = t.type === 'drum' ? drumRatchetCount(n.params) : 1;
              const noteTicks = Math.max(1, stepsToTicks(n.length * lengthMul));
              const ratchetTicks = ratchet > 1
                ? Math.max(1, Math.min(noteTicks, Math.round(TICKS_PER_STEP / ratchet)))
                : noteTicks;
              const ratchetDuration =
                time + tickSeconds(swungTicks + startOffsetTicks + ratchetTicks) -
                microTime;
              this.lastScheduledNote.set({
                trackId: t.id,
                trackName: t.name,
                step,
                offsetTicks: swungTicks + startOffsetTicks,
                absoluteTick:
                  stepsToTicks(step) + swungTicks + startOffsetTicks,
                durationTicks: noteTicks,
                bpm: timingContext.bpmStart,
                scheduledTime: microTime,
              });
              // CC1/10/11/74 and pitch bend are automation lanes in the piano
              // roll. Sample them across this note so the shared voice builder
              // can schedule the curve; before this, the lanes were silent.
              const noteStartStep = step + stepFraction;
              let ccCurve = this.automation.sampleCcCurve(
                t.id,
                noteStartStep,
                noteStartStep + Math.max(0.01, n.length),
                duration,
              );
              // Per-note aftertouch is held for the note. Multiplying the
              // curve preserves any CC11 ride instead of replacing it.
              const pressure = Number(n.aftertouch);
              if (Number.isFinite(pressure) && pressure > 0) {
                const touchGain = 0.5 + 0.5 * Math.max(0, Math.min(1, pressure));
                if (ccCurve.length > 0) {
                  for (const point of ccCurve) {
                    point.expression = (point.expression ?? 1) * touchGain;
                  }
                } else {
                  ccCurve = [{ at: 0, expression: touchGain }];
                }
              }
              // MPE timbre (CC74) is authored per note. Map it onto the
              // engine's existing cutoff CC curve, preserving any drawn CC74
              // automation by only filling the lane when it is empty.
              const timbre = Number(n.timbre);
              if (n.timbre !== undefined && Number.isFinite(timbre)) {
                const cutoff = 200 * Math.pow(60, Math.max(0, Math.min(1, timbre)));
                if (ccCurve.length > 0) {
                  for (const point of ccCurve) {
                    if (point.cutoff === undefined) point.cutoff = cutoff;
                  }
                } else {
                  ccCurve = [{ at: 0, cutoff }];
                }
              }
              const ccStart = ccCurve[0];
              const noteParams = (n as any).params;
              const noteChokeGroup = noteParams?.chokeGroup;
              const noteVoiceKey = noteParams?.voiceKey;
              const noteMaxVoices = Number(noteParams?.maxVoices);
              let baseVoiceParams = ccCurve.length
                ? { ...synthParams, midiCc: ccCurve }
                : synthParams;
              if (
                t.type === 'drum' &&
                noteParams &&
                typeof noteParams === 'object'
              ) {
                baseVoiceParams = { ...(baseVoiceParams ?? {}), ...noteParams };
              }
              // Carried into the voice so the engine can choke the group before
              // this hit sounds (open/closed hats on a kit). Kept out of the
              // object entirely when there is no group, so an un-choked drum
              // note still passes the track patch through untouched.
              const voiceExtras = {
                ...(noteChokeGroup !== undefined
                  ? { chokeGroup: noteChokeGroup }
                  : {}),
                ...(typeof noteVoiceKey === 'string' && noteVoiceKey
                  ? { voiceKey: noteVoiceKey }
                  : {}),
                ...(Number.isFinite(noteMaxVoices) && noteMaxVoices > 0
                  ? { maxVoices: noteMaxVoices }
                  : {}),
              };
              const voiceParams = Object.keys(voiceExtras).length
                ? { ...(baseVoiceParams ?? {}), ...voiceExtras }
                : baseVoiceParams;
              const ccPan = ccStart?.pan ?? notePan;

              // Imported drum/percussion one-shots are attached to the pad
              // note by reference. Play the PCM the artist loaded; falling
              // through to the synth voice made an imported kick sound like a
              // sine beep. Plain `sampleBuffer: {}` objects from an older JSON
              // save are ignored in favour of the restored cache entry.
              const inlineOneShot = noteParams?.sampleBuffer as
                | AudioBuffer
                | undefined;
              const oneShot =
                inlineOneShot &&
                Number.isFinite(inlineOneShot.duration) &&
                inlineOneShot.duration > 0
                  ? inlineOneShot
                  : noteParams?.sampleRefId
                    ? this.stemAudioCache.get(noteParams.sampleRefId)
                    : undefined;
              if (
                oneShot &&
                Number.isFinite(oneShot.duration) &&
                oneShot.duration > 0 &&
                typeof (this.engine as any).triggerSampler === 'function'
              ) {
                for (let hit = 0; hit < ratchet; hit++) {
                  // The choke group is appended only when the note has one, so
                  // an un-choked drum keeps the exact call shape it always had.
                  const args: any[] = [
                    t.id,
                    oneShot,
                    time + tickSeconds(swungTicks + startOffsetTicks + ratchetOffsetTicks(hit, ratchet)),
                    n.velocity ?? 0.8,
                    ccPan,
                    Math.max(0.01, oneShot.duration),
                    1, 0, 0, 0, 0, 48000, 2, true, 0, ccCurve,
                  ];
                  if (noteParams?.chokeGroup !== undefined) {
                    args.push(noteParams.chokeGroup);
                  }
                  (this.engine.triggerSampler as any)(...args);
                }
                return;
              }

              const glideBase = (voiceParams as any)?.glideTo as number | undefined;
              const voicePlans: Array<{
                instrumentId: string;
                midi: number;
                gain: number;
                freq: number;
                params: any;
              }> = [
                {
                  instrumentId: t.instrumentId,
                  midi: n.midi,
                  gain: 1,
                  freq: startFreq,
                  params: voiceParams,
                },
              ];
              for (const { layer, params: layerParams } of this.activeLayersForNote(t, n.midi)) {
                const ratio = Math.pow(2, layer.transpose / 12);
                const transposedParams: any = {
                  ...layerParams,
                  ...(ccCurve.length ? { midiCc: ccCurve } : {}),
                };
                if (glideBase !== undefined) {
                  transposedParams.glideTo = glideBase * ratio;
                }
                voicePlans.push({
                  instrumentId: layer.instrumentId,
                  midi: n.midi + layer.transpose,
                  gain: layer.gain,
                  freq: startFreq * ratio,
                  params: transposedParams,
                });
              }

              for (const plan of voicePlans) {
                const effectiveVelocity =
                  plan.gain === 1
                    ? (n.velocity ?? 0.8)
                    : Math.max(0, Math.min(1, (n.velocity ?? 0.8) * plan.gain));
                if (this.instruments.isSamplePreset?.(plan.instrumentId)) {
                  const sample = this.instruments.getPresetSample(
                    plan.instrumentId, plan.midi, effectiveVelocity, n.pitchBend ?? 0,
                  );
                  if (sample) {
                    const noteDuration = Math.max(0.01, ratchetDuration);
                    const sampleDuration = Math.min(
                      sample.buffer.duration / sample.rate,
                      sample.oneShot ? Infinity : noteDuration + sample.release,
                    );
                    for (let hit = 0; hit < ratchet; hit++) {
                      const args: any[] = [
                        t.id, sample.buffer, time + tickSeconds(swungTicks + startOffsetTicks + ratchetOffsetTicks(hit, ratchet)), effectiveVelocity, ccPan,
                        sampleDuration, sample.rate, 0,
                        sample.oneShot ? 0 : Math.min(sample.release, sampleDuration),
                        0, 0, 48000, 2, true, 0, ccCurve,
                      ];
                      args.push(
                        noteParams?.chokeGroup ?? null,
                        noteParams?.voiceKey ?? null,
                        noteParams?.maxVoices ?? 0,
                      );
                      (this.engine.triggerSampler as any)(...args);
                    }
                    continue;
                  }
                  // Notes added while playing are loaded for subsequent steps/loops.
                  void this.instruments.loadPresetSample(plan.instrumentId, plan.midi, effectiveVelocity)
                    .catch((error) => this.logger.warn(`Studio: sample unavailable on “${t.name}”; using synth fallback.`, error));
                }

                for (let hit = 0; hit < ratchet; hit++) {
                  this.engine.triggerAttack(
                    t.id,
                    plan.freq,
                    time + tickSeconds(swungTicks + startOffsetTicks + ratchetOffsetTicks(hit, ratchet)),
                    effectiveVelocity,
                    ratchetDuration,
                    // Track gain lives on the fader, not in the voice peak.
                    1.0,
                    ccPan,
                    0,
                    0,
                    plan.params
                  );
                }
              }
            });
        }

        if (clip.type === 'audio' && (step === startStep || resumeAudio)) {
          // Audio can be either inline (legacy) or cached by id (stem splits).
          const audioData =
            (clip as any).audioData ||
            ((clip as any).audioRefId &&
              this.stemAudioCache.get((clip as any).audioRefId));
          const liveStreamer = isLiveSampleStreamer((clip as any).clipStreamer)
            ? ((clip as any).clipStreamer as SampleStreamer)
            : null;
          if (audioData || liveStreamer) {
            const rate = this.engine.calculatePlaybackRate(
              (clip as any).originalBpm || this.engine.tempo()
            );
            const elapsed = this.engine.secondsBetweenSteps?.(startStep, step) ?? (step - startStep) * duration;
            const fullClipDur = Math.min(
              this.engine.secondsBetweenSteps?.(startStep, endStep) ?? clip.length * 4 * (60 / this.engine.tempo()),
              clip.clipLengthSeconds ?? Infinity,
            );
            const clipDur = fullClipDur - elapsed;
            if (clipDur <= 0) return;
            const restoredOrigin =
              typeof (clip as any).clipOriginSeconds === "number"
                ? Math.max(0, Number((clip as any).clipOriginSeconds))
                : 0;
            const sourceOrigin =
              (liveStreamer
                ? (clip.clipOriginSeconds ?? 0)
                : (clip.offset ?? restoredOrigin)) + elapsed * rate;
            // Phase F2 — clip fade envelope. Fades are stored in bars on
            // the clip (matching start/length units); convert to seconds.
            const fadeInBars = Math.min(clip.fadeIn || 0, clip.length);
            const fadeOutBars = Math.min(clip.fadeOut || 0, clip.length);
            const fadeInSteps =
              this.engine.stepsForBars?.(clip.start || 0, fadeInBars) ??
              fadeInBars * 16;
            const fadeOutStartBar = Math.max(
              0,
              (clip.start || 0) + (clip.length || 4) - fadeOutBars,
            );
            const fadeOutSteps =
              this.engine.stepsForBars?.(fadeOutStartBar, fadeOutBars) ??
              fadeOutBars * 16;
            const fallbackStepSeconds = 60 / this.engine.tempo() / 4;
            const fadeInSec =
              this.engine.secondsBetweenSteps?.(
                startStep,
                startStep + fadeInSteps,
              ) ?? fadeInSteps * fallbackStepSeconds;
            const fadeOutSec =
              this.engine.secondsBetweenSteps?.(
                endStep - fadeOutSteps,
                endStep,
              ) ?? fadeOutSteps * fallbackStepSeconds;
            // Phase H: when a clip carries a SampleStreamer, play from the
            // bounded resident window instead of one full decoded AudioBuffer;
            // the engine advances the clip playhead per invocation.
            if (liveStreamer) {
              liveStreamer.setPlayhead(
                sourceOrigin * ((clip as any).clipSampleRate || 48000)
              );
              this.engine.triggerSampler(
                t.id,
                liveStreamer,
                swungTime,
                // Clip gain only: track gain is the fader primed above, the
                // same split the offline bounce uses (channel gain × clip
                // gain). Streamed clips used to skip clip gain entirely.
                (clip as any).clipGain ?? 1.0,
                0,
                clipDur,
                rate,
                fadeInSec,
                fadeOutSec,
                sourceOrigin,
                (clip as any).clipLengthSeconds ?? clipDur,
                (clip as any).clipSampleRate ?? 48000,
                (clip as any).clipChannels ?? 2,
                true,
                elapsed,
                [],
                clip.fadeCurve ?? 'linear',
              );
            } else {
              const reversedClip = (clip as any).reversed && !liveStreamer;
              const playbackBuffer = reversedClip
                ? this.engine.reverseBuffer(
                    audioData as AudioBuffer,
                    (channelIndex, src) =>
                      src.getChannelData(channelIndex).slice().reverse(),
                  )
                : audioData;
              this.engine.triggerSampler(
                t.id,
                playbackBuffer,
                swungTime,
                (clip as any).clipGain ?? 1.0,
                0,
                clipDur,
                rate,
                fadeInSec,
                fadeOutSec,
                sourceOrigin,
                clipDur,
                (clip as any).clipSampleRate ?? 48000,
                (clip as any).clipChannels ?? 2,
                true,
                elapsed,
                [],
                clip.fadeCurve ?? 'linear',
              );
            }
          }
        }
      });
    });

    // Observers last: the AI session musicians improvise on top of whatever the
    // arrangement just rendered.
    this.notifyStepObservers(step, swungTime, duration);
  }

  isStepActive(track: TrackModel, stepIdx: number): boolean {
    return track.notes.some((n) => Math.floor(n.step) === stepIdx);
  }

  /**
   * Sprint A2 — slide-note data path helper. Returns the semitone ramp the
   * engine should glide to while playing the note. Returns 0 for non-slide
   * notes (so callers can treat it as "no glide"). The piano-roll toggle
   * defaults `pitchBend` to 2 (~whole-step) when slide mode turns ON, but
   * designers can dial it to ±12 semitones (±1 octave).
   */
  getNoteSlideSemitones(note: TrackNote): number {
    if (!note?.isSlide) return 0;
    const bend = Number(note.pitchBend ?? 0);
    if (!Number.isFinite(bend)) return 0;
    return Math.max(-12, Math.min(12, bend));
  }

  createBus(name: string) {
    return this.addTrack(name, 'bus', 'bus');
  }
}