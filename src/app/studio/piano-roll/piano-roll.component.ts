import {
  Component,
  inject,
  signal,
  computed,
  ElementRef,
  ViewChild,
  AfterViewInit,
  HostListener,
  Output,
  EventEmitter,
  OnInit,
  effect,
  OnDestroy,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import {
  MusicManagerService,
  TrackNote,
  VelocityCurve,
} from "../../services/music-manager.service";
import { TICKS_PER_STEP, quantizeMicroOffset, stepsToTicks } from "../timing/ppq";
import { AudioSessionService } from "../audio-session.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { EnhancedTouchGestureService } from "../../services/enhanced-touch-gesture.service";
import { HapticService } from "../../services/haptic.service";
import { claimKeyEvent } from "../shared/keyboard-claim";
import { StudioFocusService } from "../shared/studio-focus.service";
import { DjMidiService } from "../../services/dj-midi.service";
import { HardwareService } from "../../services/hardware.service";
import { HistoryService } from "../../services/history.service";
import {
  commitTempoMarkerEdit,
  recordTempoChange,
} from "../../services/tempo-history";
import { TempoMapService } from "../tempo-map.service";
import { MeterMapService } from "../meter-map.service";
import { AutomationService } from "../automation.service";
import { MidiImportService } from "../midi-import.service";
import { SnackbarService } from "../../services/snackbar.service";
import { ScaleDetectionService } from "../../services/scale-detection.service";
import { QuantizationService } from "../quantization.service";
import { WebGLRenderer } from "../webgl/webgl-renderer";
import { PianoRollRenderer, PianoRollNote } from "../webgl/piano-roll-renderer";
import { StudioVisualSchedulerService } from "../shared/studio-visual-scheduler.service";
import { saveString } from '../../services/guarded-storage';

const VELOCITY_LANE_HEIGHT = 80;
const MAX_MIDI = 96;
/** 16 sixteenth-note steps per bar, matching the editor's 4/4 grid. */
const STEPS_PER_BAR = 16;
/** Movement (px) before a touch on a note becomes a drag instead of a tap. */
const TOUCH_DRAG_SLOP_PX = 6;
/**
 * Resize grab zone. A mouse can hit an 8px edge, but a fingertip is ~9mm
 * (~34px). Touch gets a wider band so the right edge of a note is actually
 * grabbable on a phone instead of only selectable.
 */
const TOUCH_RESIZE_SLOP_PX = 20;

/** Explicit editor tools; gestures refine a tool but never define it. */
export type PianoTool = "draw" | "select" | "erase" | "velocity" | "chord";

const PIANO_ROLL_ROWS_KEY = "smuve_piano_roll_rows";
const PIANO_ROLL_FRETBOARD_KEY = "smuve_piano_roll_fretboard";

export interface FretboardCell {
  fret: number;
  midi: number;
  noteName: string;
  active: boolean;
  selected: boolean;
  inScale: boolean;
}

export interface FretboardRow {
  label: string;
  midi: number;
  cells: FretboardCell[];
}

/** A dropped file that the MIDI importer should accept. */
function isMidiFile(file: File): boolean {
  return (
    /\.(mid|midi)$/i.test(file.name) ||
    /^audio\/(x-)?midi$/i.test(file.type)
  );
}

@Component({
  selector: "app-piano-roll",
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: "./piano-roll.component.html",
  styleUrls: ["./piano-roll.component.css", "../shared/platform-ux.css"],
})
export class PianoRollComponent implements OnInit, AfterViewInit, OnDestroy {
  public readonly musicManager = inject(MusicManagerService);
  public readonly audioSession = inject(AudioSessionService);
  public readonly audioEngine = inject(AudioEngineService);
  /** Song tempo map — the tempo chip follows what the song actually plays. */
  readonly tempoMap = inject(TempoMapService);
  /** Song meter map — bar and beat lines follow its changes. */
  private readonly meterMap = inject(MeterMapService);
  public readonly touchGestures = inject(EnhancedTouchGestureService);
  private readonly haptic = inject(HapticService);
  private readonly studioFocus = inject(StudioFocusService);
  public readonly djMidi = inject(DjMidiService);
  private readonly hardware = inject(HardwareService);
  private readonly history = inject(HistoryService);
  private readonly automation = inject(AutomationService);
  private readonly snackbar = inject(SnackbarService);
  private readonly midiImport = inject(MidiImportService);
  private readonly quantization = inject(QuantizationService);
  /** Phase F3 — one-tap auto key/scale detection (Krumhansl–Kessler). */
  private readonly scaleDetection = inject(ScaleDetectionService);
  private readonly visualScheduler = inject(StudioVisualSchedulerService);

  /** Sustain pedal state (CC64) surfaced from the hardware layer. */
  readonly sustainActive = this.hardware.sustainActive;
  /** Half-pedal state (CC68 < 64 while held) surfaced from the hardware layer. */
  readonly sustainHalfPedal = this.hardware.sustainHalfPedal;
  /** Continuous pedal position 0-127 (CC68) surfaced from the hardware layer. */
  readonly sustainAmount = this.hardware.sustainAmount;
  /** Notes released by the last pedal lift — for the release-count chip. */
  readonly sustainReleaseCount = this.hardware.lastSustainReleaseCount;

  // ── WebGL renderers ──────────────────────────────────────
  private glRenderer!: WebGLRenderer;
  private prRenderer!: PianoRollRenderer;
  private glVelRenderer!: WebGLRenderer;
  private stopVisualTask: (() => void) | null = null;
  private isGlInitialized = false;

  @ViewChild("scrollContainer") scrollContainer!: ElementRef<HTMLDivElement>;
  @ViewChild("keysSidebar") keysSidebar!: ElementRef<HTMLDivElement>;
  @ViewChild("velocityViewport") velocityViewport!: ElementRef<HTMLDivElement>;
  @ViewChild("prHeader") prHeaderRef?: ElementRef<HTMLElement>;
  /** Live header height, so the key/scale bar can pin directly beneath it. */
  readonly headerHeight = signal(0);
  private headerResizeObserver: ResizeObserver | null = null;
  @ViewChild("glCanvas") glCanvas!: ElementRef<HTMLCanvasElement>;
  @ViewChild("glVelocityCanvas")
  glVelocityCanvas!: ElementRef<HTMLCanvasElement>;

  @Output() close = new EventEmitter<void>();
  @Output() openBezierEditor = new EventEmitter<string>();

  editMode = signal<PianoTool>("draw");

  // ── Chord Stamp Tool ──────────────────────────────────────
  selectedChordType = signal<
    "major" | "minor" | "min7" | "maj7" | "dom7" | "sus4" | "dim"
  >("minor");
  chordTypes = [
    { label: "Maj", value: "major" as const, intervals: [0, 4, 7] },
    { label: "Min", value: "minor" as const, intervals: [0, 3, 7] },
    { label: "m7", value: "min7" as const, intervals: [0, 3, 7, 10] },
    { label: "M7", value: "maj7" as const, intervals: [0, 4, 7, 11] },
    { label: "7", value: "dom7" as const, intervals: [0, 4, 7, 10] },
    { label: "sus4", value: "sus4" as const, intervals: [0, 5, 7] },
    { label: "dim", value: "dim" as const, intervals: [0, 3, 6] },
  ];
  getChordIntervals(): number[] {
    return (
      this.chordTypes.find((c) => c.value === this.selectedChordType())
        ?.intervals ?? [0, 3, 7]
    );
  }

  // ── Ghost Notes ───────────────────────────────────────────
  ghostNotes = computed(() => {
    const selectedId = this.selectedTrack()?.id;
    return this.musicManager
      .tracks()
      .filter((t) => t.id !== selectedId)
      .flatMap((t) => t.notes);
  });

  ghostNoteSet = computed(() => new Set(this.ghostNotes().map((n) => n.id)));
  isGhost(note: TrackNote): boolean {
    return this.ghostNoteSet().has(note.id);
  }

  snap = signal<"1/4" | "1/8" | "1/8T" | "1/16" | "1/32" | "off">("1/16");
  /**
   * "snap" means "quantize to the grid the Snap row already picked". The list
   * used to repeat every straight division ("Straight 1/16 Note" beside a 1/16
   * snap chip), so grid size was chosen twice and could disagree; now only the
   * presets that add something — swing, triplets, humanize — are offered here.
   */
  quantizePresetId = signal<string>("snap");
  readonly quantizeChoices = computed(() => [
    { id: "snap", name: `Match grid · ${this.snapLabel()}` },
    ...this.quantization.presets
      .filter((preset) => preset.category !== "straight")
      .map((preset) => ({ id: preset.id, name: preset.name })),
  ]);
  private readonly snapLabel = computed(
    () => this.snapOptions.find((option) => option.value === this.snap())?.label ?? "1/16",
  );
  zoomLevel = signal(1.0);
  gridSteps = signal(64);
  selectedKey = signal("C");
  selectedScale = signal("major");
  scaleLockEnabled = signal(false);
  /** True while a file is dragged over the grid. */
  midiDropActive = signal(false);
  /** Phone-only: secondary tool rails (snap, quantize, tempo, key/scale). */
  phoneToolsOpen = signal(false);
  /**
   * Phone-only: the velocity lane as a bottom drawer.
   *
   * At phone widths the lane is hidden (it does not fit under a 60vh grid, and
   * every in-flow slot after the grid — automation, CC lanes — pushed it past
   * the fold), which left the Velocity tool selected with nothing to edit. The
   * lane now slides up over the bottom of the grid whenever that tool is
   * active, so the bars and the notes they belong to stay on screen together.
   * Desktop ignores the flag: the wrapper is `display: contents` there and the
   * lane keeps its normal 80px row.
   */
  velocityDrawerOpen = signal(false);
  snapOptions = [
    { label: "1/4", value: "1/4" as const },
    { label: "1/8", value: "1/8" as const },
    // 1/8T = eighth-note triplet (12th notes): the swing/latin grid every
    // DAW ships. A 16-bar window fits exactly 48 of them.
    { label: "1/8T", value: "1/8T" as const },
    { label: "1/16", value: "1/16" as const },
    { label: "1/32", value: "1/32" as const },
    { label: "Off", value: "off" as const },
  ];


  /** Musical intervals for the Repeat selection processor, in 16th-note steps. */
  readonly noteRepeatRates = [
    { label: "1/4", steps: 4 },
    { label: "1/8", steps: 2 },
    { label: "1/8T", steps: 4 / 3 },
    { label: "1/16", steps: 1 },
  ] as const;
  private noteRepeatRateIndex = signal(3);
  readonly noteRepeatRate = computed(
    () => this.noteRepeatRates[this.noteRepeatRateIndex()],
  );
  readonly noteRepeatRateLabel = computed(
    () => this.noteRepeatRate().label,
  );

  selectedNoteIds = signal<Set<string>>(new Set());
  focusedStep = signal(0);
  focusedMidi = signal(60);
  gridHasFocus = signal(false);
  /** Marquee (lasso) drag state — selection rectangle in grid coords. */
  marquee = signal<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  private marqueeBaseSelection = new Set<string>();

  /** Notes fully covered by the active marquee rectangle. */
  marqueePreviewIds = computed(() => {
    const rect = this.marquee();
    const track = this.selectedTrack();
    if (!rect || !track) return new Set<string>();
    const x0 = Math.min(rect.x0, rect.x1);
    const x1 = Math.max(rect.x0, rect.x1);
    const y0 = Math.min(rect.y0, rect.y1);
    const y1 = Math.max(rect.y0, rect.y1);
    const ids = new Set(this.marqueeBaseSelection);
    track.notes.forEach((note) => {
      const nx = note.step * this.cellWidth();
      const nw = Math.max(0.125, note.length) * this.cellWidth();
      const ny = this.noteTopPx(note.midi);
      const nh = this.rowHeight();
      // The note must sit ENTIRELY inside the lasso (DAW convention) so
      // grazing a row edge does not silently capture whole runs.
      if (nx >= x0 && nx + nw <= x1 && ny >= y0 && ny + nh <= y1) {
        ids.add(note.id);
      }
    });
    return ids;
  });

  /** CSS style for the lasso overlay rectangle. */
  marqueeStyle = computed(() => {
    const rect = this.marquee();
    if (!rect) return null;
    const left = Math.min(rect.x0, rect.x1);
    const top = Math.min(rect.y0, rect.y1);
    return {
      left: `${left}px`,
      top: `${top}px`,
      width: `${Math.abs(rect.x1 - rect.x0)}px`,
      height: `${Math.abs(rect.y1 - rect.y0)}px`,
    };
  });

  /** Live preview of the resize edge's new length (steps). */
  resizePreview = signal<{ id: string; length: number } | null>(null);
  /** Active right-edge resize drag state. */
  private resizingNote: {
    id: string;
    startClientX: number;
    originalLength: number;
    originalStep: number;
  } | null = null;

  /**
   * True when an x-offset (px) lands within the resize slop of a note's
   * right edge. Only selected notes expose the edge, so a plain click on an
   * unselected note still selects/moves instead of resizing.
   *
   * The touch slop is capped to a share of the note width. A flat 20px band
   * made every one-step note at normal zoom entirely resize zone, so a phone
   * user could no longer pick the note up and move it; short notes keep a
   * centre move target while still exposing their right edge.
   */
  isNoteResizeEdge(note: TrackNote, offsetX: number, px = 8): boolean {
    if (!this.selectedNoteIds().has(note.id)) return false;
    const width = Math.max(0.125, note.length) * this.cellWidth();
    const edge = Math.min(px, Math.max(2, width * 0.45));
    return width - offsetX <= edge && offsetX <= width + 4;
  }

  onNoteResizePointerDown(event: PointerEvent, note: TrackNote): void {
    if (event.pointerType === "touch") return;
    event.stopPropagation();
    event.preventDefault();
    this.resizingNote = {
      id: note.id,
      startClientX: event.clientX,
      originalLength: Math.max(0.125, note.length),
      originalStep: note.step,
    };
    this.resizePreview.set({ id: note.id, length: note.length });
  }

  private draggingNotes: {
    startX: number;
    startY: number;
    /** Step of the note the drag started on — the snap reference. */
    anchorStep: number;
    originalPositions: Map<string, { step: number; midi: number }>;
  } | null = null;

  selectedTrack = this.musicManager.selectedTrack;

  /**
   * Row height in px — the single source for key heights, note positions and
   * the canvas height, so the key column and the grid cannot drift apart.
   *
   * Touch-first devices read a 44px floor: the keys are stacked touch targets
   * and a 22px row is half the Material floor, which is why the key rail had to
   * be left out of the hit-band pass. `matchMedia` is read here instead of
   * cached in a signal because pointer type is a device property; a hybrid
   * device picks up the change on the next edit that invalidates this computed.
   */
  rowHeight = computed(() =>
    Math.max(
      this.rowSize() === "tall" ? 44 : 18,
      22 * this.touchGestures.verticalZoomLevel(),
    ),
  );

  /**
   * Artist-chosen row density. `tall` floors rows at 44px so the stacked keys
   * and the grid rows are touch-sized; `compact` keeps the old 22px density for
   * long melodic edits. Stored per device, and the touch-aware default is only
   * a starting point — the toggle is what decides.
   */
  rowSize = signal<"compact" | "tall">(this.initialRowSize());

  private initialRowSize(): "compact" | "tall" {
    try {
      if (typeof localStorage !== "undefined") {
        const stored = localStorage.getItem(PIANO_ROLL_ROWS_KEY);
        if (stored === "compact" || stored === "tall") return stored;
      }
    } catch {
      /* storage unavailable — fall through to the device default */
    }
    return this.isCoarsePointer() ? "tall" : "compact";
  }

  /** Flip row density; keys, notes and canvas all follow the same computed. */
  toggleRowSize(): void {
    this.rowSize.update((size) => (size === "tall" ? "compact" : "tall"));
    try {
      if (typeof localStorage !== "undefined") {
        saveString(PIANO_ROLL_ROWS_KEY, this.rowSize(), 'localStorage');
      }
    } catch {
      /* private mode / WebView — the choice still applies for this session */
    }
  }

  /** Guitar fretboard view: 13 frets across the six standard-tuning strings. */
  readonly fretboardFrets = Array.from({ length: 13 }, (_, fret) => fret);
  private readonly fretboardTuning = [
    { label: "E2", midi: 40 },
    { label: "A2", midi: 45 },
    { label: "D3", midi: 50 },
    { label: "G3", midi: 55 },
    { label: "B3", midi: 59 },
    { label: "E4", midi: 64 },
  ];
  fretboardOpen = signal<boolean>(this.initialFretboardOpen());

  private initialFretboardOpen(): boolean {
    try {
      return (
        typeof localStorage !== "undefined" &&
        localStorage.getItem(PIANO_ROLL_FRETBOARD_KEY) === "true"
      );
    } catch {
      return false;
    }
  }

  toggleFretboardView(): void {
    this.fretboardOpen.update((open) => !open);
    try {
      if (typeof localStorage !== "undefined") {
        saveString(
          PIANO_ROLL_FRETBOARD_KEY,
          String(this.fretboardOpen()),
          "localStorage",
        );
      }
    } catch {
      /* private mode / WebView — the view still toggles for this session */
    }
    this.haptic.light();
    this.markDirty();
    // The panel changes the canvas height, so redraw on the next frame.
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => this.markDirty());
    }
  }

  /** Step the fretboard edits: the grid's snapped focus step. */
  readonly fretboardStep = computed(() => this.applySnap(this.focusedStep()));

  readonly fretboardRows = computed<FretboardRow[]>(() => {
    const track = this.selectedTrack();
    const step = this.fretboardStep();
    const selected = this.selectedNoteIds();
    const notesAtStep = (track?.notes ?? []).filter(
      (note) => Math.abs(note.step - step) < 1e-6,
    );
    return this.fretboardTuning.map((string) => ({
      label: string.label,
      midi: string.midi,
      cells: this.fretboardFrets.map((fret) => {
        const midi = string.midi + fret;
        const matches = notesAtStep.filter((note) => note.midi === midi);
        return {
          fret,
          midi,
          noteName: this.getKeyName(midi) + this.getOctaveLabel(midi),
          active: matches.length > 0,
          selected: matches.some((note) => selected.has(note.id)),
          inScale: this.isInScale(midi),
        };
      }),
    }));
  });

  /**
   * Tap a fret: select the note already sounding at this step and pitch, or
   * create one there (honouring snap and Scale Lock like the grid).
   */
  onFretboardCellClick(midi: number): void {
    const track = this.selectedTrack();
    if (!track) return;
    const step = this.fretboardStep();
    const existing = (track.notes ?? []).filter(
      (note) => note.midi === midi && Math.abs(note.step - step) < 1e-6,
    );
    if (existing.length > 0) {
      this.selectedNoteIds.set(new Set(existing.map((note) => note.id)));
      this.previewNoteOn(midi, existing[0].velocity ?? 0.8);
      this.haptic.light();
      this.markDirty();
      return;
    }
    const constrainedMidi = this.scaleLockEnabled()
      ? this.constrainMidiToScale(midi)
      : midi;
    if (constrainedMidi !== midi) {
      const scaledExisting = (track.notes ?? []).filter(
        (note) =>
          note.midi === constrainedMidi && Math.abs(note.step - step) < 1e-6,
      );
      if (scaledExisting.length > 0) {
        this.selectedNoteIds.set(
          new Set(scaledExisting.map((note) => note.id)),
        );
        this.previewNoteOn(constrainedMidi, scaledExisting[0].velocity ?? 0.8);
        this.haptic.light();
        this.markDirty();
        return;
      }
    }
    const id = "fret-" + Date.now() + "-" + Math.floor(Math.random() * 1000);
    this.musicManager.addNoteToTrack(track.id, {
      id,
      midi: constrainedMidi,
      step,
      length: this.lengthFromSnap(),
      velocity: 0.8,
    });
    this.selectedNoteIds.set(new Set([id]));
    this.previewNoteOn(constrainedMidi, 0.8);
    this.haptic.light();
    this.markDirty();
  }

  /** True when the primary pointer is a finger (Android phone/tablet). */
  private isCoarsePointer(): boolean {
    try {
      return (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches
      );
    } catch {
      return false;
    }
  }
  cellWidth = computed(() => Math.max(20, 32 * this.touchGestures.zoomLevel()));
  columns = computed(() => Array.from({ length: 64 }, (_, i) => i));

  viewportNotes = computed(() => this.selectedTrack()?.notes || []);

  displayKeys = computed(() => {
    return Array.from({ length: 96 }, (_, i) => 24 + i);
  });

  selectionCount = computed(() => this.selectedNoteIds().size);
  selectionAnnouncement = computed(() => {
    const count = this.selectionCount();
    if (count === 0) return "No notes selected";
    return `${count} note${count === 1 ? "" : "s"} selected`;
  });
  selectedNoteVelocity = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return 0.8;
    const first = track.notes.find((n) => ids.has(n.id));
    return Number((first?.velocity ?? 0.8).toFixed(2));
  });
  selectedNoteProbability = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return 1.0;
    const first = track.notes.find((n) => ids.has(n.id));
    return Number((first?.probability ?? 1.0).toFixed(2));
  });
  selectedNoteAftertouch = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return 0;
    const first = track.notes.find((n) => ids.has(n.id));
    return Number((first?.aftertouch ?? 0).toFixed(2));
  });
  selectedNoteTimbre = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return 0;
    const first = track.notes.find((n) => ids.has(n.id));
    return Number((first?.timbre ?? 0).toFixed(2));
  });
  selectedNoteMicroOffset = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return 0;
    const first = track.notes.find((n) => ids.has(n.id));
    return Number((first?.microOffset ?? 0).toFixed(3));
  });
  /** Exact PPQ ticks represented by the selected note's micro-offset. */
  readonly selectedNoteMicroOffsetTicks = computed(() =>
    stepsToTicks(this.selectedNoteMicroOffset()),
  );
  readonly ticksPerStep = TICKS_PER_STEP;
  selectedNotePitchBend = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return 0;
    const first = track.notes.find((n) => ids.has(n.id));
    return Number((first?.pitchBend ?? 0).toFixed(2));
  });
  selectedNoteArticulation = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return "normal";
    const first = track.notes.find((n) => ids.has(n.id));
    return first?.articulation ?? "normal";
  });
  selectedNoteLength = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return 1;
    const first = track.notes.find((n) => ids.has(n.id));
    return first?.length ?? 1;
  });
  /** True when every selected note is a slide note. */
  selectedNoteIsSlide = computed(() => {
    const track = this.selectedTrack();
    const ids = this.selectedNoteIds();
    if (!track || ids.size === 0) return false;
    return Array.from(ids).every((id) => {
      const n = track.notes.find((x) => x.id === id);
      return n?.isSlide === true;
    });
  });

  /** FL-style slide toggle: marks/unmarks the selection as a pitch-glide note. */
  toggleSlideOnSelection(): void {
    const track = this.selectedTrack();
    if (!track) return;
    const ids = this.selectedNoteIds();
    if (ids.size === 0) return;
    const next = !this.selectedNoteIsSlide();
    Array.from(ids).forEach((id) => {
      const note = track.notes.find((n) => n.id === id);
      this.musicManager.updateNote(track.id, id, {
        isSlide: next,
        // Give a sensible default glide target (+2 semitones) unless already set
        ...(next && note?.pitchBend === undefined ? { pitchBend: 2 } : {}),
      });
    });
    this.haptic.medium();
    this.snackbar.info(
      next
        ? `Slide on — ${ids.size} note${ids.size > 1 ? "s" : ""} will glide pitch`
        : `Slide off — ${ids.size} note${ids.size > 1 ? "s" : ""}`,
    );
  }
  articulationOptions = [
    { label: "Normal", value: "normal" as const },
    { label: "Staccato", value: "staccato" as const },
    { label: "Legato", value: "legato" as const },
    { label: "Portamento", value: "portamento" as const },
    { label: "Pizzicato", value: "pizzicato" as const },
    { label: "Accent", value: "accent" as const },
  ];

  showPrecisionPanel = signal(false);
  showTempoMenu = signal(false);
  /** Absolute playhead step; tempo markers are keyed to song steps. */
  readonly playheadStep = computed(() =>
    Math.max(0, Math.floor(this.audioEngine.visualStep())),
  );
  readonly effectiveTempo = computed(() =>
    this.tempoMap.bpmAtStep(this.playheadStep()),
  );
  readonly tempoFromMap = computed(
    () => this.tempoMap.markerAtStep(this.playheadStep()) !== null,
  );
  readonly tempoLabel = computed(() => {
    const bpm = this.effectiveTempo();
    return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
  });
  readonly tempoSourceLabel = computed(() =>
    this.tempoFromMap() ? "Tempo map" : "Session tempo",
  );
  /** One-press label, clamped and trimmed like the readout. */
  tempoWithDelta(delta: number): string {
    const bpm = Math.max(20, Math.min(300, this.effectiveTempo() + delta));
    return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
  }
  readonly metronomeEnabled = this.audioEngine.metronomeEnabled;
  readonly tempoPresets = [80, 90, 100, 110, 120, 124, 128, 140, 150, 160];
  private readonly tapTempoBuffer = signal<number[]>([]);
  readonly tapBpmGuess = computed(() => {
    const taps = this.tapTempoBuffer();
    if (taps.length < 2) return null;
    const intervals = taps.slice(1).map((tap, index) => tap - taps[index]);
    const average =
      intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
    return Math.max(20, Math.min(300, Math.round(60000 / average)));
  });

  // ── Bezier / Automation ──────────────────────────────────
  showAutomationMenu = signal(false);
  automationParam = signal<"velocity" | "cutoff" | "pan" | "volume">(
    "velocity",
  );

  openBezierForCurrentLane(): void {
    const trackId = this.selectedTrack()?.id || "main";
    const laneId = `${trackId}_${this.automationParam()}`;
    this.openBezierEditor.emit(laneId);
    this.showAutomationMenu.set(false);
  }

  toggleAutomationMenu(): void {
    this.showAutomationMenu.update((v) => !v);
  }

  setAutomationParam(param: string): void {
    this.automationParam.set(param as any);
    this.openBezierForCurrentLane();
  }

  // ── CC Lane Strip (Mod, Expression, Pan, Cutoff + Pitch Bend) ──
  ccLanes = [
    {
      id: "mod",
      label: "Mod",
      cc: 1,
      color: "#A855F7",
      param: "modulation",
      type: "cc",
    },
    {
      id: "expr",
      label: "Expr",
      cc: 11,
      color: "#EC4899",
      param: "expression",
      type: "cc",
    },
    {
      id: "pan",
      label: "Pan",
      cc: 10,
      color: "#2BA09C",
      param: "pan",
      type: "cc",
    },
    {
      id: "cut",
      label: "Cut",
      cc: 74,
      color: "#D97706",
      param: "cutoff",
      type: "cc",
    },
    {
      id: "bend",
      label: "PB",
      cc: 0,
      color: "#38BDF8",
      param: "pitchbend",
      type: "pitchbend",
    },
  ] as const;

  showCcLane = signal(false);
  activeCcLane = signal<string | null>(null);

  /** Per-lane MIDI controller number — defaults to the lane's stock CC. */
  ccLaneController = signal<Record<string, number>>({
    mod: 1,
    expr: 11,
    pan: 10,
    cut: 74,
    bend: 0,
  });

  /** Per-lane MIDI channel (0-15) for both send and learn-matching. */
  ccLaneChannel = signal<Record<string, number>>({
    mod: 0,
    expr: 0,
    pan: 0,
    cut: 0,
    bend: 0,
  });

  /** Lane currently waiting for a MIDI Learn capture, or null. */
  ccLaneLearnTarget = signal<string | null>(null);

  /** Start MIDI Learn for a lane — next incoming CC (on its channel) assigns it. */
  startCcLaneLearn(laneId: string): void {
    this.djMidi.startPerformerLearn("cc_lane_" + laneId);
    this.ccLaneLearnTarget.set(laneId);
    this.haptic.medium();
  }

  cancelCcLaneLearn(): void {
    this.djMidi.cancelPerformerLearn();
    this.ccLaneLearnTarget.set(null);
    this.haptic.light();
  }

  /** True while this lane is the active learn target. */
  isCcLaneLearning(laneId: string): boolean {
    return this.ccLaneLearnTarget() === laneId;
  }

  /** Set the MIDI channel a lane sends / matches on (0-15). */
  setCcLaneChannel(laneId: string, channel: number): void {
    const ch = Math.max(0, Math.min(15, Math.round(channel)));
    this.ccLaneChannel.update((v) => ({ ...v, [laneId]: ch }));
    this.haptic.light();
  }

  /** Arm CC automation recording — writes keyframes at the playhead while playing. */
  ccRecordArmed = signal(false);
  private ccSubscription: { unsubscribe: () => void } | null = null;
  private pbSubscription: { unsubscribe: () => void } | null = null;
  private noteOnSubscription: { unsubscribe: () => void } | null = null;
  private noteOffSubscription: { unsubscribe: () => void } | null = null;

  /** Notes still ringing because the sustain pedal is held. */
  private sustainedNotes = new Set<number>();

  /** Track the current value (0-127) for each CC lane for draw interaction */
  ccLaneValues = signal<Record<string, number>>({
    mod: 0,
    expr: 64,
    pan: 64,
    cut: 127,
    bend: 64,
  });

  /**
   * Readout of recorded keyframes per CC lane, mapped to % positions on the
   * lane track (x = step / totalSteps, y = value / 127).
   */
  ccLaneReadouts = computed(() => {
    const trackId = this.selectedTrack()?.id || "main";
    const steps = Math.max(1, this.gridSteps());
    const out: Record<string, { x: number; y: number }[]> = {};
    for (const lane of this.ccLanes) {
      const autoLane = this.automation
        .lanes()
        .find(
          (l) =>
            l.target.trackId === trackId &&
            l.target.parameter === `cc_${lane.param}`,
        );
      out[lane.id] = (autoLane?.points ?? []).map((p) => ({
        x: Math.max(0, Math.min(100, (p.time / steps) * 100)),
        y: Math.max(0, Math.min(100, (p.value / 127) * 100)),
      }));
    }
    return out;
  });

  /** Snapshot of every CC lane's recorded points, keyed by lane id. */
  private snapshotCcLanes(): Record<string, { time: number; value: number }[]> {
    const trackId = this.selectedTrack()?.id || "main";
    const snap: Record<string, { time: number; value: number }[]> = {};
    for (const lane of this.ccLanes) {
      const autoLane = this.automation
        .lanes()
        .find(
          (l) =>
            l.target.trackId === trackId &&
            l.target.parameter === `cc_${lane.param}`,
        );
      snap[lane.id] = (autoLane?.points ?? []).map((p) => ({
        time: p.time,
        value: p.value,
      }));
    }
    return snap;
  }

  /** Apply a CC lane snapshot back onto the automation lanes. */
  private restoreCcLanes(
    snap: Record<string, { time: number; value: number }[]>,
  ): void {
    const trackId = this.selectedTrack()?.id || "main";
    for (const lane of this.ccLanes) {
      const autoLane = this.automation.ensureLane(trackId, `cc_${lane.param}`, {
        min: 0,
        max: 127,
      });
      this.automation.setPoints(
        autoLane.id,
        (snap[lane.id] ?? []).map((p) => ({ time: p.time, value: p.value })),
      );
    }
  }

  toggleCcRecord(): void {
    const wasArmed = this.ccRecordArmed();
    this.ccRecordArmed.update((v) => !v);
    this.haptic.medium();

    if (!wasArmed) return;
    // Disarming: commit a single undoable step for the whole recording pass
    const recorded = this.snapshotCcLanes();
    this.history.execute({
      name: "Record CC automation",
      execute: () => this.restoreCcLanes(recorded),
      undo: () => this.restoreCcLanes(this.recordSnapshot ?? {}),
    });
    this.recordSnapshot = null;
    // Bezier readout sync: auto-open the editor for the most-recently drawn lane
    if (this.lastRecordedLaneId) {
      const laneId = this.lastRecordedLaneId;
      this.lastRecordedLaneId = null;
      this.openBezierEditor.emit(laneId);
    }
  }

  /** Real automation lane id most recently written by CC recording. */
  private lastRecordedLaneId: string | null = null;

  private learnEffect: { destroy: () => void } | null = null;

  private recordSnapshot: Record<
    string,
    { time: number; value: number }[]
  > | null = null;

  /**
   * Live note preview — plays a note through the engine; when the sustain
   * pedal is held the note rings much longer.
   */
  private previewNoteOn(note: number, velocity: number): void {
    const freq = 440 * Math.pow(2, (note - 69) / 12);
    const duration = this.sustainActive() ? 3.0 : 0.6;
    // Sustained or bend-tuned previews glide the pitch over the note
    const glideTo =
      this.sustainActive() && this.previewGlideSemitones !== 0
        ? freq * Math.pow(2, this.previewGlideSemitones / 12)
        : undefined;
    const previewTime = this.musicManager.engine?.ctx?.currentTime ?? 0;
    this.musicManager.engine?.playSynth?.(
      previewTime,
      freq,
      duration,
      Math.max(0.05, velocity),
      0,
      glideTo !== undefined ? { type: "sine", glideTo } : { type: "sine" },
    );
  }

  /** Semitone glide amount for live preview (0 = none). */
  private previewGlideSemitones = 0;

  private previewNoteOff(note: number): void {
    if (this.sustainActive()) {
      this.sustainedNotes.add(note);
    } else {
      this.sustainedNotes.delete(note);
    }
  }

  /**
   * Tap-to-audition for the key sidebar — the same zero-latency pointer feel
   * as the drum pads. Pointer pressure maps to strike velocity (neutral
   * pressure from a plain mouse/touch is a full strike; force-touch scales
   * down toward a soft tap).
   */
  auditionKey(midi: number, event: PointerEvent): void {
    const pressure = event.pressure;
    const velocity =
      !pressure || pressure <= 0
        ? 1
        : Math.max(0.25, Math.min(1, pressure / 0.5));
    this.previewNoteOn(midi, velocity);
    this.haptic.drumHit(velocity);
  }

  /**
   * Write a CC keyframe for a lane at the current playhead step.
   * Target parameter uses the lane's stable param key (e.g. `cc_pan`).
   */
  private recordCcKeyframe(laneId: string, value: number): void {
    const lane = this.ccLanes.find((l) => l.id === laneId);
    if (!lane) return;
    const trackId = this.selectedTrack()?.id || "main";
    const autoLane = this.automation.ensureLane(trackId, `cc_${lane.param}`, {
      interpolation: "linear",
      min: 0,
      max: 127,
    });
    const playhead = Math.floor(
      (this.musicManager.engine?.visualStep?.() ?? 0) % this.gridSteps(),
    );
    this.automation.addPoint(autoLane.id, playhead, Math.round(value));
    this.lastRecordedLaneId = autoLane.id;
    this.haptic.light();
  }

  /** Record a drawn CC value if recording is armed and transport is playing. */
  private recordCcIfArmed(laneId: string, value: number): void {
    if (!this.ccRecordArmed()) return;
    if (!this.audioSession.isPlaying()) return;
    this.recordCcKeyframe(laneId, value);
  }

  /** Called with incoming MIDI CC (0-127) from an external controller. */
  private handleIncomingCc(
    controller: number,
    value: number,
    channel = 0,
  ): void {
    // Match by learned/stock controller AND per-lane channel
    const lane = this.ccLanes.find((l) => {
      const ctrl = this.ccLaneController()[l.id] ?? l.cc;
      const ch = this.ccLaneChannel()[l.id] ?? 0;
      return ctrl === controller && ch === channel;
    });
    if (!lane) return;
    const clamped = Math.max(0, Math.min(127, Math.round(value)));
    this.ccLaneValues.update((v) => ({ ...v, [lane.id]: clamped }));
    this.recordCcIfArmed(lane.id, clamped);
  }

  /** Called with incoming MIDI pitch bend (-1..1) → bend lane value 0..127. */
  private handleIncomingPitchBend(value: number): void {
    const clamped = Math.max(-1, Math.min(1, value));
    const mapped = Math.round((clamped + 1) * 63.5); // -1..1 → 0..127
    this.ccLaneValues.update((v) => ({ ...v, bend: mapped }));
    this.recordCcIfArmed("bend", mapped);
  }

  /** CC lane draw interaction — same pattern as velocity lane */
  onCcPointerDown(event: PointerEvent, laneId: string): void {
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const height = rect.height || 24;
    const value = Math.max(
      0,
      Math.min(127, Math.round((1 - y / height) * 127)),
    );
    this.updateCcLaneValue(laneId, value);
  }

  onCcPointerMove(event: PointerEvent, laneId: string): void {
    if (event.buttons !== 1) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const height = rect.height || 24;
    const value = Math.max(
      0,
      Math.min(127, Math.round((1 - y / height) * 127)),
    );
    this.updateCcLaneValue(laneId, value);
  }

  private updateCcLaneValue(laneId: string, value: number): void {
    this.ccLaneValues.update((v) => ({ ...v, [laneId]: value }));
    this.haptic.light();
    const lane = this.ccLanes.find((l) => l.id === laneId);
    if (lane) {
      const channel = this.ccLaneChannel()[laneId] ?? 0;
      const controller = this.ccLaneController()[laneId] ?? lane.cc;
      if (lane.type === "pitchbend") {
        // Bend lane stores 0..127 → normalize to -1..1 for the 14-bit MIDI PB message
        this.djMidi.sendPitchBend((value / 127) * 2 - 1, channel);
      } else {
        this.djMidi.sendCC(controller, value, channel);
      }
      this.recordCcIfArmed(laneId, value);
    }
  }

  toggleCcLane(laneId: string): void {
    if (this.activeCcLane() === laneId) {
      this.activeCcLane.set(null);
      this.showCcLane.set(false);
    } else {
      this.activeCcLane.set(laneId);
      this.showCcLane.set(true);
    }
    this.haptic.light();
  }

  openBezierForCcLane(laneId: string): void {
    const trackId = this.selectedTrack()?.id || "main";
    const lane = this.ccLanes.find((l) => l.id === laneId);
    if (!lane) return;
    // Resolve the REAL automation lane id so the bezier editor finds it
    const autoLane = this.automation.ensureLane(trackId, `cc_${lane.param}`, {
      interpolation: "linear",
      min: 0,
      max: 127,
    });
    this.openBezierEditor.emit(autoLane.id);
    this.haptic.light();
  }

  highlightedRange = computed(
    () => this.musicManager.crossLinkRequest()?.noteRange ?? null,
  );
  highlightedNoteIds = computed(() => {
    const r = this.highlightedRange();
    if (!r) return new Set<string>();
    const ids = new Set<string>();
    (this.selectedTrack()?.notes ?? []).forEach((n) => {
      if (n.step >= r.startStep && n.step <= r.endStep) ids.add(n.id);
    });
    return ids;
  });
  isHighlighted(note: TrackNote): boolean {
    return this.highlightedNoteIds().has(note.id);
  }

  private lastHandledTimestamp = 0;

  constructor() {
    // The chord stamp is part of the live rig saved with the set, so a reopened
    // piano roll stamps the chord the artist last chose.
    const storedChord = this.musicManager.livePerformance().chordType;
    if (this.chordTypes.some((entry) => entry.value === storedChord)) {
      this.selectedChordType.set(storedChord as any);
    }
    effect(() => {
      this.musicManager.setLivePerformance({
        chordType: this.selectedChordType(),
      });
    });

    // The grid's bar and beat lines come from the song meter. Without this
    // dependency a meter change redrew the labels but left the WebGL bars at
    // the previous 16-step spacing until the next edit dirtied the canvas.
    effect(() => {
      this.audioEngine.timeSignature?.();
      this.meterMap.markers();
      this.markDirty();
    });

    effect(() => {
      const req = this.musicManager.crossLinkRequest?.();
      if (!req || !req.noteRange) return;
      if (req.timestamp === this.lastHandledTimestamp) return;
      if (req.timestamp <= this.lastHandledTimestamp) return;
      this.lastHandledTimestamp = req.timestamp;
      if (this.scrollContainer) {
        this.scrollToHighlight(req.noteRange);
      }
    });

    // MIDI Learn capture: when the DJ service records a mapping for a lane we
    // are waiting on, adopt the learned controller + channel immediately.
    // (Created in the constructor so it runs inside an injection context.)
    this.learnEffect = effect(() => {
      const map = this.djMidi.performerCCMap?.() ?? [];
      const target = this.ccLaneLearnTarget();
      if (!target) return;
      const mapping = map.find((m) => m.target === "cc_lane_" + target);
      if (mapping) {
        this.ccLaneController.update((v) => ({
          ...v,
          [target]: mapping.controller,
        }));
        this.ccLaneChannel.update((v) => ({ ...v, [target]: mapping.channel }));
        this.ccLaneLearnTarget.set(null);
        this.haptic.medium();
      }
    });
  }

  // ── Lifecycle ────────────────────────────────────────────

  ngOnInit() {
    // Listen for external MIDI CC controllers (CC1/10/11/74) → live lane value + record
    this.ccSubscription = this.djMidi.performerCC.subscribe((event) => {
      this.handleIncomingCc(
        event.controller,
        event.value * 127,
        event.channel ?? 0,
      );
    });
    // Pitch bend wheel (0xE0) → bend lane live value + record
    this.pbSubscription = this.djMidi.performerPitchBend.subscribe((event) => {
      this.handleIncomingPitchBend(event.value);
    });
    // External keyboard note preview (sustain-aware)
    this.noteOnSubscription = this.djMidi.performerNoteOn.subscribe((event) => {
      this.previewNoteOn(event.note, event.velocity ?? 0.8);
    });
    this.noteOffSubscription = this.djMidi.performerNoteOff.subscribe(
      (event) => {
        this.previewNoteOff(event.note);
      },
    );
  }

  ngAfterViewInit() {
    this.observeHeaderHeight();
    this.initWebGL();
    this.stopVisualTask = this.visualScheduler.register(
      () => this.renderPianoRollIfNeeded(),
      { fps: 30 },
    );
  }

  ngOnDestroy() {
    this.headerResizeObserver?.disconnect();
    this.headerResizeObserver = null;
    this.ccSubscription?.unsubscribe();
    this.pbSubscription?.unsubscribe();
    this.noteOnSubscription?.unsubscribe();
    this.noteOffSubscription?.unsubscribe();
    this.learnEffect?.destroy();
    this.stopVisualTask?.();
    this.stopVisualTask = null;
    this.glRenderer?.destroy();
    this.glVelRenderer?.destroy();
  }

  /**
   * The key/scale toolbar sits sticky *below* the header, so it needs the
   * header's live height — which changes with wrapping, the phone's Tools
   * disclosure and landscape. Measured rather than hard-coded: a guessed
   * offset either leaves a gap or hides the toolbar under the header.
   */
  private observeHeaderHeight(): void {
    const element = this.prHeaderRef?.nativeElement;
    if (!element) return;
    this.measureHeaderHeight();
    if (typeof ResizeObserver === "undefined") return;
    this.headerResizeObserver = new ResizeObserver(() =>
      this.measureHeaderHeight(),
    );
    this.headerResizeObserver.observe(element);
  }

  private measureHeaderHeight(): void {
    const element = this.prHeaderRef?.nativeElement;
    if (!element) return;
    const height = Math.round(element.getBoundingClientRect().height ?? 0);
    if (height > 0 && height !== this.headerHeight()) {
      this.headerHeight.set(height);
    }
  }

  /** Offset the sticky key/scale bar keeps below the sticky header. */
  readonly headerHeightCss = computed(() => `${this.headerHeight()}px`);

  private initWebGL(): void {
    try {
      this.glRenderer = new WebGLRenderer();
      this.glRenderer.initialize(this.glCanvas.nativeElement);
      this.prRenderer = new PianoRollRenderer(this.glRenderer);

      this.glVelRenderer = new WebGLRenderer();
      this.glVelRenderer.initialize(this.glVelocityCanvas.nativeElement);

      this.isGlInitialized = true;
      this.markDirty();
    } catch (e) {
      console.warn("WebGL init failed for piano roll", e);
    }
  }

  // ── Shared render loop ───────────────────────────────────

  private renderPianoRollIfNeeded(): void {
    if (!this.isGlInitialized) return;
    const isPlaying = this.audioSession.isPlaying();
    if (isPlaying || this.glRenderer.isDirty) {
      this.renderPianoRoll();
    }
  }

  private markDirty(): void {
    this.glRenderer?.markDirty();
    this.glVelRenderer?.markDirty();
  }

  private renderPianoRoll(): void {
    const gridCanvas = this.glCanvas?.nativeElement;
    const container = this.scrollContainer?.nativeElement;
    if (!gridCanvas || !container || !this.isGlInitialized) return;

    const dpr = window.devicePixelRatio || 1;
    const cw = container.clientWidth;
    const ch = container.clientHeight;

    // Resize
    if (
      gridCanvas.width !== Math.round(cw * dpr) ||
      gridCanvas.height !== Math.round(ch * dpr)
    ) {
      this.glRenderer.resize();
    }

    const pps = this.cellWidth();
    const rh = this.rowHeight();
    this.prRenderer.setPixelsPerStep(pps);
    this.prRenderer.setRowHeight(rh);
    this.prRenderer.setMidiRange(24, 24 + MAX_MIDI - 1);

    // The canvas is CSS-width gridWidth()/canvasHeight() and lives INSIDE this
    // scroll container, so native scrolling already positions it — the scroll
    // container owns the pan. On top of that, every hit test
    // (getGridPosition) converts a touch/click with `clientX - rect.left +
    // container.scrollLeft`, i.e. straight content coordinates. Panning the
    // renderer camera by the scroll offset as well double-counted the scroll:
    // the WebGL notes were drawn at ~2x the scroll distance, so scrolled past
    // the first screen the notes you saw were not the notes you tapped.
    // The camera offset must therefore stay at zero; only zoom belongs here.
    const camera = {
      scrollX: 0,
      scrollY: 0,
      zoom: 1.0,
    };

    // Build note data
    const prNotes: PianoRollNote[] = [];
    const mainNotes = this.selectedTrack()?.notes ?? [];
    const ghostNotes = this.ghostNotes();
    const selIds = this.selectedNoteIds();
    const hlIds = this.highlightedNoteIds();

    for (const note of ghostNotes) {
      prNotes.push({
        id: note.id,
        midi: note.midi,
        step: note.step,
        length: note.length,
        velocity: note.velocity,
        selected: false,
        isGhost: true,
        isHighlighted: false,
      });
    }

    for (const note of mainNotes) {
      prNotes.push({
        id: note.id,
        midi: note.midi,
        step: note.step,
        length: note.length,
        velocity: note.velocity,
        selected: selIds.has(note.id),
        isGhost: false,
        isHighlighted: hlIds.has(note.id),
        isSlide: note.isSlide === true,
        slideTarget: note.midi + (note.pitchBend ?? 0),
      });
    }

    const playheadStep = this.musicManager.engine?.visualStep?.() ?? 0;
    const totalSteps = this.gridSteps();

    this.glRenderer.clear(0.03, 0.05, 0.1, 1.0);
    this.prRenderer.render(
      prNotes,
      playheadStep,
      totalSteps,
      camera,
      MAX_MIDI,
      this.gridMeter(),
    );

    // Velocity lane
    const velCanvas = this.glVelocityCanvas?.nativeElement;
    const velViewport = this.velocityViewport?.nativeElement;
    if (velCanvas && velViewport) {
      const vw = velViewport.clientWidth;
      // The lane height is responsive (80px desktop / 90px phone / 58px
      // landscape), so the canvas reports its own height rather than a
      // constant. Using clientHeight keeps the GL projection, the rendered
      // bars and the drag mapping (which reads rect.height) in agreement on
      // every breakpoint.
      const vh = velCanvas.clientHeight || VELOCITY_LANE_HEIGHT;
      if (
        velCanvas.width !== Math.round(vw * dpr) ||
        velCanvas.height !== Math.round(vh * dpr)
      ) {
        this.glVelRenderer.resize();
      }

      // Velocity bars are in-flow content of the lane's own scroll viewport,
      // so native scrolling owns the pan here too (same double-count as the
      // grid above).
      const velCamera = {
        scrollX: 0,
        scrollY: 0,
        zoom: 1.0,
      };

      const selVelMap = new Map<string, number>();
      selIds.forEach((id) => {
        const n = mainNotes.find((nn) => nn.id === id);
        if (n) selVelMap.set(id, n.velocity);
      });

      this.glVelRenderer.clear(0.04, 0.06, 0.11, 1.0);
      this.prRenderer.renderVelocityLane(
        this.glVelRenderer,
        prNotes.filter((n) => !n.isGhost),
        selVelMap,
        playheadStep,
        totalSteps,
        velCamera,
        vh,
        0,
      );
    }
  }

  // ── Scroll helpers ───────────────────────────────────────

  scrollToHighlight(range: { startStep: number; endStep: number }) {
    setTimeout(() => {
      if (!this.scrollContainer) return;
      const target = Math.max(0, range.startStep - 4) * this.cellWidth();
      this.scrollContainer.nativeElement.scrollTo({
        left: target,
        behavior: "smooth",
      });
    }, 60);
  }

  dismissCrossLink() {
    if (this.musicManager.crossLinkRequest()) {
      this.musicManager.clearCrossLink();
    }
  }

  // ── Wheel zoom ───────────────────────────────────────────

  onGridWheel(e: WheelEvent): void {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.2 : 0.2;
    this.applyZoom(this.touchGestures.zoomLevel() + delta);
  }

  // ── MIDI file drop ───────────────────────────────────────

  onGridDragOver(event: DragEvent): void {
    const hasFiles = Array.from(event.dataTransfer?.types ?? []).includes(
      "Files",
    );
    if (!hasFiles) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    this.midiDropActive.set(true);
  }

  onGridDragLeave(event: DragEvent): void {
    const grid = event.currentTarget as HTMLElement | null;
    const next = event.relatedTarget as Node | null;
    if (grid && next && grid.contains(next)) return;
    this.midiDropActive.set(false);
  }

  /**
   * Merge a dropped Standard MIDI File into the selected track at the playhead.
   * Notes already in the track stay put, the imported notes become the
   * selection, and `replaceTrackNotes` records the whole merge as one undo step.
   */
  async onGridDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.midiDropActive.set(false);
    const file = Array.from(event.dataTransfer?.files ?? []).find(isMidiFile);
    if (!file) {
      this.snackbar.info("Drop a .mid or .midi file");
      return;
    }
    const track = this.selectedTrack();
    if (!track) {
      this.snackbar.info("Select a track before importing MIDI");
      return;
    }

    const atStep = Math.max(
      0,
      Math.round(this.musicManager.currentStep()),
    );
    try {
      const summary = await this.midiImport.importFileToTrack(
        file,
        track.id,
        atStep,
      );
      if (summary.noteCount === 0) {
        this.snackbar.info("That MIDI file has no notes to import");
        return;
      }
      const barSteps = this.stepsPerBarAt(summary.lastStep);
      const needed = Math.ceil((summary.lastStep + 1) / barSteps) * barSteps;
      if (needed > this.gridSteps()) {
        this.gridSteps.update((steps) =>
          Math.min(256, Math.max(steps, needed)),
        );
      }
      this.selectedNoteIds.set(new Set(summary.noteIds));
      this.haptic.medium();
      this.markDirty();
      this.snackbar.success(
        `Imported ${summary.noteCount} note${
          summary.noteCount === 1 ? "" : "s"
        } at step ${atStep + 1}`,
      );
    } catch {
      this.snackbar.info("Could not import that MIDI file");
    }
  }

  // ── Touch interactions ───────────────────────────────────
  private touchStartTime = 0;
  private touchStartX = 0;
  private touchStartY = 0;
  private isSwiping = false;
  private lastPinchZoom = 1;
  private drawFromTouch = false;
  /** True from the moment a second finger lands until the last one lifts. */
  private pinchActive = false;

  onGridTouchStart(event: TouchEvent) {
    this.touchStartTime = Date.now();
    if (event.touches.length === 1) {
      const touch = event.touches[0];
      this.touchStartX = touch.clientX;
      this.touchStartY = touch.clientY;
      this.isSwiping = false;
      this.drawFromTouch = false;
      this.pinchActive = false;
      this.armTouchNoteGesture(touch);
    }
    if (event.touches.length === 2) {
      // A second finger turns the gesture into a pinch — drop any note drag
      // armed by the first so the two paths never fight.
      this.pinchActive = true;
      this.draggingNotes = null;
      this.resizingNote = null;
      this.resizePreview.set(null);
      this.lastPinchZoom = this.touchGestures.zoomLevel();
      try {
        this.touchGestures.handlePinch(event);
        this.syncZoomFromGesture();
      } catch { /* ignore */ }
    }
  }

  /**
   * Touch screens cannot use the pointer path (it deliberately yields to the
   * touch handlers), so a press that lands on a note arms the same drag /
   * resize state the mouse path uses. A tap that never moves still falls
   * through to the touchend selection/create logic.
   */
  private armTouchNoteGesture(touch: Touch): void {
    const container = this.scrollContainer?.nativeElement;
    if (!container) return;
    const { step, midi } = this.getGridPosition(
      container,
      touch.clientX,
      touch.clientY,
    );
    const hit = this.findNoteAt(step, midi);
    if (!hit || this.editMode() === "erase") return;
    const offsetPx = (step - hit.step) * this.cellWidth();
    if (this.isNoteResizeEdge(hit, offsetPx, TOUCH_RESIZE_SLOP_PX)) {
      this.resizingNote = {
        id: hit.id,
        startClientX: touch.clientX,
        originalLength: Math.max(0.125, hit.length),
        originalStep: hit.step,
      };
      this.resizePreview.set({ id: hit.id, length: hit.length });
      return;
    }
    if (this.editMode() === "select") {
      if (!this.selectedNoteIds().has(hit.id)) {
        this.selectedNoteIds.set(new Set([hit.id]));
      }
      this.startDraggingSelection(touch.clientX, touch.clientY);
    }
  }

  onGridTouchMove(event: TouchEvent) {
    if (event.touches.length === 2) {
      event.preventDefault();
      try {
        this.touchGestures.handlePinch(event);
        this.syncZoomFromGesture();
        const newZoom = this.touchGestures.zoomLevel();
        if (Math.abs(newZoom - this.lastPinchZoom) > 0.15) {
          this.haptic.preset("tick");
          this.lastPinchZoom = newZoom;
        }
      } catch { /* ignore */ }
      return;
    }
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];

    if (this.resizingNote) {
      event.preventDefault();
      this.applyNoteResize(touch.clientX);
      this.isSwiping = true;
      return;
    }
    if (this.draggingNotes) {
      const dx = touch.clientX - this.draggingNotes.startX;
      const dy = touch.clientY - this.draggingNotes.startY;
      if (!this.isSwiping && Math.hypot(dx, dy) < TOUCH_DRAG_SLOP_PX) return;
      event.preventDefault();
      this.applyNoteDrag(touch.clientX, touch.clientY);
      this.isSwiping = true;
      return;
    }

    if (this.editMode() === "draw") {
      const dx = touch.clientX - this.touchStartX;
      const dy = touch.clientY - this.touchStartY;
      if (Math.hypot(dx, dy) > 15 && !this.drawFromTouch) {
        this.isSwiping = true;
      }
    }
  }

  onGridTouchEnd(event: TouchEvent) {
    // A pinch stays active until the LAST finger lifts. The previous code only
    // noticed a pinch when both fingers were lifted in the same frame, so a
    // finger-by-finger release fell through to the tap path and created a
    // stray note after every zoom gesture.
    if (this.pinchActive) {
      if (event.touches.length === 0) {
        this.pinchActive = false;
        this.touchGestures.resetPinch();
      }
      this.isSwiping = false;
      return;
    }
    // Two-finger gesture finished: drop the pinch reference span so the next
    // pinch measures from scratch instead of against the previous span.
    if (event.changedTouches.length === 2) {
      this.touchGestures.resetPinch();
      return;
    }
    if (this.resizingNote) {
      const resized = this.isSwiping;
      this.resizingNote = null;
      this.resizePreview.set(null);
      this.isSwiping = false;
      if (resized) {
        this.haptic.light();
        return;
      }
      // A finger that pressed the note's resize band and never moved meant to
      // tap the note. Returning here made that tap do nothing at all, which
      // read as a dead button on a phone. Fall through to the tap path so the
      // note is selected and previewed like any other tap.
    }
    if (this.draggingNotes) {
      const dragged = this.isSwiping;
      this.draggingNotes = null;
      this.isSwiping = false;
      if (dragged) {
        this.haptic.light();
        return;
      }
      // No movement — fall through so a plain tap still selects/previews.
    }
    if (event.changedTouches.length === 1 && !this.isSwiping) {
      const touch = event.changedTouches[0];
      const container = this.scrollContainer?.nativeElement;
      if (!container) return;
      const { step, midi, rowFraction } = this.getGridPosition(
        container,
        touch.clientX,
        touch.clientY,
      );
      this.handleGridInteraction(step, midi, {
        rowFraction,
        previewExisting: true,
      });
      this.drawFromTouch = true;
    }
    this.isSwiping = false;
  }

  // ── Pointer interaction on grid canvas ───────────────────

  onGridPointerDown(event: PointerEvent) {
    // Touch screens also dispatch compatibility pointer events. Drawing here
    // and again in touchend creates duplicate notes, so let the touch path own
    // touch editing and reserve pointer handling for mouse/pen input.
    if (event.pointerType === "touch") return;
    this.dismissCrossLink();
    const container = event.currentTarget as HTMLElement;
    const { step, midi, rowFraction } = this.getGridPosition(
      container,
      event.clientX,
      event.clientY,
    );
    // Resize affordance: a press within 8px of a note's right edge drags its
    // length instead of moving it (notes render in WebGL, so this is a
    // coordinate hit test, not a DOM target).
    const hit = this.findNoteAt(step, midi);
    const offsetPx = hit ? (step - hit.step) * this.cellWidth() : Infinity;
    const resizeEdge =
      !!hit &&
      this.editMode() !== "erase" &&
      this.isNoteResizeEdge(hit, offsetPx);

    this.handleGridInteraction(step, midi, {
      shiftKey: event.shiftKey,
      rowFraction,
      dragStart: { x: event.clientX, y: event.clientY },
      clientPoint: { x: event.clientX, y: event.clientY },
      previewExisting: true,
      resizeEdge,
    });
  }

  onNotePointerDown(event: PointerEvent, note: TrackNote) {
    // Touch taps are owned by the touch gesture path. Letting a compatibility
    // pointer event also select/drag here makes mobile note editing race the
    // grid touchend handler.
    if (event.pointerType === "touch") return;
    event.stopPropagation();
    this.dismissCrossLink();
    const track = this.selectedTrack();
    if (!track) return;
    if (!event.shiftKey && !this.selectedNoteIds().has(note.id)) {
      this.selectedNoteIds.set(new Set([note.id]));
    } else if (event.shiftKey) {
      const next = new Set(this.selectedNoteIds());
      if (next.has(note.id)) next.delete(note.id);
      else next.add(note.id);
      this.selectedNoteIds.set(next);
    }
    this.markDirty();

    if (this.editMode() === "erase") {
      this.musicManager.removeNotes(track.id, [note.id]);
      this.markDirty();
      return;
    }

    this.startDraggingSelection(event.clientX, event.clientY);
  }

  @HostListener("pointermove", ["$event"])
  onPointerMove(e: PointerEvent) {
    // Touch screens dispatch compatibility pointer events for the same
    // gesture. The touch handlers own touch editing, so acting here too would
    // move notes twice and fight the pinch.
    if (e.pointerType === "touch") return;
    if (this.resizingNote) {
      this.applyNoteResize(e.clientX);
      return;
    }

    if (this.marquee()) {
      const container = this.scrollContainer?.nativeElement;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left + container.scrollLeft;
      const y = e.clientY - rect.top + container.scrollTop;
      this.marquee.update((m) => (m ? { ...m, x1: x, y1: y } : m));
      return;
    }

    if (this.draggingNotes) {
      this.applyNoteDrag(e.clientX, e.clientY);
    }
  }

  /**
   * Live resize of the note's right edge, snapped to the grid. Shared by the
   * mouse pointer path and the touch path.
   */
  private applyNoteResize(clientX: number): void {
    if (!this.resizingNote) return;
    const track = this.musicManager.selectedTrack();
    if (!track) return;
    const dSteps =
      (clientX - this.resizingNote.startClientX) / this.cellWidth();
    // Snap the dragged edge so resize lands on the current grid — unsnapped
    // resize fights the quantize button and produces unusable micro-lengths.
    const snapped = Math.max(
      0.125,
      this.applySnap(this.resizingNote.originalLength + dSteps),
    );
    this.resizePreview.set({ id: this.resizingNote.id, length: snapped });
    this.musicManager.updateNote(track.id, this.resizingNote.id, {
      length: snapped,
    });
    this.markDirty();
  }

  /**
   * Move the dragged note selection. The drag DELTA is snapped against the
   * anchor note's original step, so the anchor lands on the active grid while
   * relative timing inside a multi-note selection is preserved. (The old code
   * ignored the grid entirely and dropped notes on fractional steps.)
   */
  private applyNoteDrag(clientX: number, clientY: number): void {
    const drag = this.draggingNotes;
    if (!drag) return;
    const track = this.musicManager.selectedTrack();
    if (!track) return;
    const rawDSteps = (clientX - drag.startX) / this.cellWidth();
    const dMidi = -Math.round((clientY - drag.startY) / this.rowHeight());
    const dSteps =
      this.applySnap(drag.anchorStep + rawDSteps) - drag.anchorStep;
    drag.originalPositions.forEach((pos, id) => {
      this.musicManager.updateNote(track.id, id, {
        step: Math.max(0, pos.step + dSteps),
        midi: Math.max(0, Math.min(127, pos.midi + dMidi)),
      });
    });
    this.markDirty();
  }

  @HostListener("pointerup", ["$event"])
  onPointerUp(e?: PointerEvent) {
    // Touch gestures finalize in onGridTouchEnd — pointerup also fires for
    // touch and would clear the drag state before the touch path reads it.
    if (e && e.pointerType === "touch") return;
    if (this.resizingNote) {
      this.resizingNote = null;
      this.resizePreview.set(null);
      this.haptic.light();
      return;
    }
    if (this.marquee()) {
      const preview = this.marqueePreviewIds();
      this.selectedNoteIds.set(preview);
      this.marquee.set(null);
      this.markDirty();
      return;
    }
    this.draggingNotes = null;
  }

  // ── Velocity lane interaction ────────────────────────────

  onVelocityPointerDown(event: PointerEvent) {
    this.dismissCrossLink();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x =
      event.clientX -
      rect.left +
      (event.currentTarget as HTMLElement).scrollLeft;
    const y = event.clientY - rect.top;
    const step = Math.max(0, Math.floor(x / this.cellWidth()));
    // Use the lane's measured height: it is 80px on desktop, 90px on phones
    // and 58px on landscape phones. The old hardcoded 60px made the top of the
    // lane unreachable on mobile and overshot on desktop, so the velocity you
    // dragged was not the velocity you got.
    const laneHeight = rect.height > 0 ? rect.height : VELOCITY_LANE_HEIGHT;
    const velocity = Math.max(0.1, Math.min(1.5, 1 - y / laneHeight));
    const track = this.selectedTrack();
    if (!track) return;
    let note = track.notes.find((n) => Math.floor(n.step) === step);
    if (!note) {
      // Velocity bars are only a few pixels wide at normal zoom. On touch,
      // accept the nearest bar within a finger-sized radius instead of
      // requiring the exact step cell; mouse editing keeps the tighter band.
      const touch =
        event.pointerType === "touch" || event.pointerType === "pen";
      const slopSteps = (touch ? 22 : 8) / Math.max(1, this.cellWidth());
      let nearest = slopSteps;
      for (const candidate of track.notes) {
        const distance = Math.abs(candidate.step - x / Math.max(1, this.cellWidth()));
        if (distance <= nearest) {
          nearest = distance;
          note = candidate;
        }
      }
    }
    if (note) {
      // One merge key per note, so dragging a bar across the lane is one step.
      this.musicManager.updateNotes(
        track.id,
        [{ id: note.id, patch: { velocity } }],
        "Set Velocity",
        `velocity:${track.id}:${note.id}`,
      );
      this.haptic.velocity(velocity);
      this.markDirty();
    }
  }

  onVelocityPointerMove(event: PointerEvent) {
    if (event.buttons !== 1) return;
    this.onVelocityPointerDown(event);
  }

  // ── Note creation ────────────────────────────────────────

  private getGridPosition(
    container: HTMLElement,
    clientX: number,
    clientY: number,
  ): { step: number; midi: number; rowFraction: number } {
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left + container.scrollLeft;
    const y = clientY - rect.top + container.scrollTop;
    const step = Math.max(0, x / this.cellWidth());
    const rowHeight = this.rowHeight();
    const rowIndex = Math.floor(y / rowHeight);
    const midi = Math.max(24, Math.min(119, 24 + (MAX_MIDI - 1 - rowIndex)));
    const rowFraction = (y % rowHeight) / rowHeight;
    return { step, midi, rowFraction };
  }

  /**
   * The note covering a grid position. Half-open at the END (`step >= start
   * && step < start + length`), so adjacent 1-step notes never both match at
   * the shared boundary — the closed interval here made every second note of
   * a repeated run unselectable (the click always resolved to its neighbor).
   */
  private findNoteAt(step: number, midi: number): TrackNote | undefined {
    return this.selectedTrack()?.notes.find(
      (note) =>
        note.midi === midi &&
        step >= note.step &&
        step < note.step + Math.max(0.125, note.length),
    );
  }

  private startDraggingSelection(clientX: number, clientY: number): void {
    const originalPositions = new Map<string, { step: number; midi: number }>();
    this.selectedNoteIds().forEach((id) => {
      const note = this.selectedTrack()?.notes.find(
        (candidate) => candidate.id === id,
      );
      if (note) originalPositions.set(id, { step: note.step, midi: note.midi });
    });
    const anchor = this.selectedTrack()?.notes.find((candidate) =>
      originalPositions.has(candidate.id),
    );
    this.draggingNotes = {
      startX: clientX,
      startY: clientY,
      anchorStep: anchor?.step ?? 0,
      originalPositions,
    };
  }

  private updateSelectionForNote(note: TrackNote, append = false): void {
    if (!append) {
      this.selectedNoteIds.set(new Set([note.id]));
      return;
    }
    const next = new Set(this.selectedNoteIds());
    if (next.has(note.id)) next.delete(note.id);
    else next.add(note.id);
    this.selectedNoteIds.set(next);
  }

  private handleGridInteraction(
    step: number,
    midi: number,
    options: {
      shiftKey?: boolean;
      rowFraction?: number;
      dragStart?: { x: number; y: number };
      previewExisting?: boolean;
      /** Client point that started this interaction (for lasso drags). */
      clientPoint?: { x: number; y: number };
      /** Press landed on a selected note's resize edge. */
      resizeEdge?: boolean;
    } = {},
  ): void {
    const track = this.selectedTrack();
    if (!track) return;
    const normalizedStep = Math.max(0, step);
    const normalizedMidi = Math.max(24, Math.min(119, midi));
    this.focusedStep.set(
      Math.max(0, Math.min(this.gridSteps() - 1, Math.round(normalizedStep))),
    );
    this.focusedMidi.set(normalizedMidi);

    const existing = this.findNoteAt(normalizedStep, normalizedMidi);
    if (existing) {
      if (this.editMode() === "erase") {
        this.musicManager.removeNotes(track.id, [existing.id]);
      } else if (options.resizeEdge) {
        // Edge press selects (if needed) then resizes. Touch screens arm the
        // same state from onGridTouchStart, so length is draggable there too.
        if (!this.selectedNoteIds().has(existing.id)) {
          this.selectedNoteIds.set(new Set([existing.id]));
        }
        this.resizingNote = {
          id: existing.id,
          startClientX: options.clientPoint?.x ?? 0,
          originalLength: Math.max(0.125, existing.length),
          originalStep: existing.step,
        };
      } else {
        this.updateSelectionForNote(existing, !!options.shiftKey);
        if (options.previewExisting) {
          this.previewNoteOn(existing.midi, existing.velocity ?? 0.8);
        }
        if (this.editMode() === "select" && options.dragStart) {
          this.startDraggingSelection(options.dragStart.x, options.dragStart.y);
        }
      }
      this.haptic.light();
      this.markDirty();
      return;
    }

    if (this.editMode() === "velocity") {
      // Velocity is edited in the lower lane; selecting here keeps the grid
      // from creating a note when the user is adjusting dynamics.
      if (existing) this.updateSelectionForNote(existing, !!options.shiftKey);
      return;
    }

    if (this.editMode() === "select") {
      if (!options.shiftKey) {
        this.selectedNoteIds.set(new Set());
        this.markDirty();
      }
      // Empty-space press in select mode begins a lasso drag. The base
      // selection survives so shift-lasso ADDS to it.
      if (options.clientPoint && this.scrollContainer) {
        const container = this.scrollContainer.nativeElement;
        const rect = container.getBoundingClientRect();
        this.marqueeBaseSelection = options.shiftKey
          ? new Set(this.selectedNoteIds())
          : new Set();
        this.marquee.set({
          x0: options.clientPoint.x - rect.left + container.scrollLeft,
          y0: options.clientPoint.y - rect.top + container.scrollTop,
          x1: options.clientPoint.x - rect.left + container.scrollLeft,
          y1: options.clientPoint.y - rect.top + container.scrollTop,
        });
      }
      return;
    }

    if (this.editMode() === "erase") {
      this.haptic.light();
      return;
    }

    const velocity = Math.max(
      0.15,
      Math.min(1, 1 - (options.rowFraction ?? 0.35) * 0.6),
    );
    this.createNoteAt(normalizedStep, normalizedMidi);
    if (this.editMode() !== "chord") {
      const created = this.findNoteAt(
        this.applySnap(normalizedStep),
        normalizedMidi,
      );
      if (created) {
        this.musicManager.updateNote(track.id, created.id, {
          velocity: Number(velocity.toFixed(2)),
        });
        this.selectedNoteIds.set(new Set([created.id]));
      }
    }
    this.markDirty();
  }

  private createNoteAt(step: number, midi: number) {
    const track = this.selectedTrack();
    if (!track) return;
    const snappedStep = this.applySnap(step);
    const constrainedMidi = this.scaleLockEnabled()
      ? this.constrainMidiToScale(midi)
      : midi;
    if (this.editMode() === "chord") {
      const existing = track.notes.find(
        (n) =>
          !!n.chordId &&
          Math.abs(n.step - snappedStep) < 0.01 &&
          n.midi === constrainedMidi,
      );
      if (existing?.chordId) {
        this.musicManager.updateChordStampQuality(
          track.id,
          existing.chordId,
          this.selectedChordType(),
        );
      } else {
        const chordId = this.musicManager.applyChordStamp(
          track.id,
          constrainedMidi,
          snappedStep,
          this.selectedChordType(),
          this.lengthFromSnap(),
          0.9,
        );
        if (chordId) {
          const intervals = this.getChordIntervals();
          intervals.forEach((interval, idx) => {
            const noteMidi = constrainedMidi + interval;
            if (noteMidi >= 0 && noteMidi <= 127) {
              this.previewNoteOn(noteMidi, idx === 0 ? 0.9 : 0.76);
            }
          });
        }
      }
      this.haptic.medium();
    } else {
      this.musicManager.addNoteToTrack(track.id, {
        id: "note-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
        midi: constrainedMidi,
        step: snappedStep,
        length: this.lengthFromSnap(),
        velocity: 0.8,
      });
      this.previewNoteOn(constrainedMidi, 0.8);
      this.haptic.light();
    }
    this.markDirty();
  }

  private applySnap(step: number): number {
    switch (this.snap()) {
      case "1/4":
        return Math.round(step / 4) * 4;
      case "1/8":
        return Math.round(step / 2) * 2;
      // 12th-note grid (eighth-note triplet).
      case "1/8T":
        return Math.round(step / (4 / 3)) * (4 / 3);
      case "1/16":
        return Math.round(step);
      case "1/32":
        return Math.round(step * 2) / 2;
      default:
        return step;
    }
  }

  private lengthFromSnap(): number {
    switch (this.snap()) {
      case "1/4":
        return 4;
      case "1/8":
        return 2;
      // Eighth-triplet notes span a 12th of a bar (4/3 steps).
      case "1/8T":
        return 4 / 3;
      case "1/16":
        return 1;
      case "1/32":
        return 0.5;
      default:
        return 1;
    }
  }

  // ── Existing utility methods ─────────────────────────────

  setEditMode(mode: PianoTool) {
    this.editMode.set(mode);
    this.velocityDrawerOpen.set(mode === "velocity");
    this.haptic.light();
    this.remeasureVelocityLane();
  }

  /** Velocity tool button: selects the tool, and on a phone toggles its drawer. */
  toggleVelocityTool() {
    if (this.editMode() === "velocity" && this.velocityDrawerOpen()) {
      this.closeVelocityDrawer();
      return;
    }
    this.setEditMode("velocity");
  }

  /**
   * The drawer's own close button. It deliberately leaves the Velocity tool
   * selected: the artist lowered the panel, they did not switch tools, so the
   * next tap on the grid still edits velocities.
   */
  closeVelocityDrawer() {
    this.velocityDrawerOpen.set(false);
    this.remeasureVelocityLane();
  }

  /** Re-measure the lane's GL viewport on the next frame.
   *
   * The lane's height is owned by the drawer CSS, and the render loop only
   * redraws a dirty renderer — without these two nudges the canvas kept its
   * previous (zero-height, hidden) framebuffer and the drawer came up blank.
   * `requestAnimationFrame` is feature-checked because the unit tests run in
   * jsdom, which renders no frames. */
  private remeasureVelocityLane() {
    this.markDirty();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => this.markDirty());
    }
  }

  setKey(key: string) {
    this.selectedKey.set(key);
    this.haptic.light();
  }
  setScale(scale: string) {
    this.selectedScale.set(scale);
    this.haptic.light();
  }
  toggleScaleLock() {
    this.scaleLockEnabled.update((v) => !v);
    this.haptic.light();
  }

  // ── Phase F3: Auto Key/Scale Detection ─────────────────────
  /**
   * Analyze the selected track's notes and apply the detected key + scale
   * to the editor. Beats FL Mobile's manual scale picker — one tap guesses
   * the key from the actual melody (Krumhansl–Kessler weighted histogram).
   */
  autoDetectScale(): void {
    const track = this.selectedTrack();
    const notes = track?.notes ?? [];
    if (notes.length === 0) {
      this.snackbar.info("Add some notes first — detection reads the melody");
      return;
    }
    const result = this.scaleDetection.detectKeyAndScale(notes);
    if (!result) return;
    this.selectedKey.set(result.key);
    this.selectedScale.set(result.scale);
    this.haptic.medium();
    this.markDirty();
    this.snackbar.success(
      `✨ ${result.key} ${this.detectedScaleLabel(
        result.scale,
      )} · ${Math.round(result.confidence * 100)}% match`,
    );
  }

  /** Friendly label for a detected scale value (mirrors scaleOptions). */
  private detectedScaleLabel(scale: string): string {
    return (
      this.scaleOptions.find((s) => s.value === scale)?.label ??
      scale.charAt(0).toUpperCase() + scale.slice(1)
    );
  }

  zoomPercent = computed(() => Math.round(this.zoomLevel() * 100));

  /**
   * Single writer for the grid zoom. `cellWidth()` (and therefore the WebGL
   * grid, the hit tests and the canvas size) reads the gesture service's
   * `zoomLevel`, while the toolbar buttons, wheel and Fit used to write a
   * *separate* component signal — so every button-driven zoom changed the
   * readout but not the grid. Route all of them through here so the buttons,
   * the wheel, Fit and pinch all move the same value.
   */
  private applyZoom(level: number): void {
    const clamped = Math.max(0.25, Math.min(3.0, level));
    this.touchGestures.setZoom(clamped);
    this.zoomLevel.set(clamped);
    this.markDirty();
  }

  /** Adopt a pinch-driven zoom (the gesture service owns that accumulation). */
  private syncZoomFromGesture(): void {
    const level = Math.max(0.25, Math.min(3.0, this.touchGestures.zoomLevel()));
    if (level !== this.zoomLevel()) this.zoomLevel.set(level);
  }

  zoomIn() {
    this.applyZoom(this.touchGestures.zoomLevel() + 0.25);
    this.haptic.light();
  }
  zoomOut() {
    this.applyZoom(this.touchGestures.zoomLevel() - 0.25);
    this.haptic.light();
  }

  fitToPage(): void {
    const contentSteps = this.musicManager.tracks().reduce(
      (max, track: any) => {
        const length = (track.notes ?? []).reduce(
          (m: number, n: any) => Math.max(m, (n.step ?? 0) + (n.length ?? 0)),
          0,
        );
        const clipLength = (track.clips ?? []).reduce(
          (m: number, c: any) =>
            Math.max(m, this.stepAtBarPosition((c.start ?? 0) + (c.length ?? 0))),
          0,
        );
        return Math.max(max, length, clipLength);
      },
      0,
    );
    const totalSteps = contentSteps + this.stepsPerBarAt(contentSteps);
    const targetZoom = Math.max(
      0.25,
      Math.min(3, 96 / Math.max(1, totalSteps)),
    );
    this.applyZoom(targetZoom);
  }

  expandGrid() {
    const barSteps = this.stepsPerBarAt(this.gridSteps());
    this.gridSteps.update((v) => Math.min(256, v + barSteps));
    this.markDirty();
  }

  togglePlay(): void {
    this.audioEngine.resume();
    this.audioSession.togglePlay();
  }

  toggleMetronome(): void {
    this.audioEngine.resume();
    this.audioEngine.toggleMetronome();
  }

  nudgeTempo(delta: number): void {
    // Nudge the number the artist can see, not a session value a tempo map
    // overrides at the playhead.
    const next = Math.max(20, Math.min(300, this.effectiveTempo() + delta));
    this.commitTempo(next);
  }

  setTempo(bpm: number): void {
    this.commitTempo(bpm);
    this.showTempoMenu.set(false);
  }

  /**
   * Tempo lives on the shared engine signal, not in a track, so it needs an
   * explicit history command: undo puts the previous BPM back on the transport
   * and redo restores the new one. No merge key — each nudge, preset or tap is
   * a discrete edit here rather than a keystroke stream.
   */
  private commitTempo(next: number): void {
    // A marker governs this step → retune it; before the first marker the
    // session tempo is the one in force.
    const fromMap = commitTempoMarkerEdit(
      { tempoMap: this.tempoMap, history: this.history },
      this.playheadStep(),
      next,
    );
    if (fromMap !== null) return;
    const before = this.audioEngine.tempo();
    if (!Number.isFinite(next) || next === before) return;
    this.audioEngine.tempo.set(next);
    recordTempoChange(
      this.history,
      before,
      next,
      (value) => this.audioEngine.tempo.set(value),
    );
  }

  tapTempo(): void {
    const now = performance.now();
    this.tapTempoBuffer.update((buffer) => {
      const fresh = buffer.filter((tap) => tap > now - 2500);
      fresh.push(now);
      return fresh.slice(-8);
    });
    const guess = this.tapBpmGuess();
    if (guess !== null) {
      this.commitTempo(guess);
      this.haptic.light();
    } else {
      this.haptic.medium();
    }
  }

  onGridKeydown(event: KeyboardEvent): void {
    if (event.target instanceof HTMLInputElement) return;
    if (event.target instanceof HTMLSelectElement) return;
    if (event.target instanceof HTMLTextAreaElement) return;

    // Tool shortcuts advertised on the toolbar buttons (Draw/Select/Erase).
    // Only bare keys — no modifier combos — so browser shortcuts survive.
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.key === "d" || event.key === "D")
    ) {
      event.preventDefault();
      this.setEditMode("draw");
      return;
    }
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.key === "s" || event.key === "S")
    ) {
      event.preventDefault();
      this.setEditMode("select");
      return;
    }
    if (
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.key === "e" || event.key === "E")
    ) {
      event.preventDefault();
      this.setEditMode("erase");
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      const track = this.selectedTrack();
      if (!track) return;
      this.selectedNoteIds.set(new Set(track.notes.map((note) => note.id)));
      this.markDirty();
      return;
    }

    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      this.deleteSelection();
      return;
    }

    if (event.key === "Escape") {
      this.selectedNoteIds.set(new Set());
      this.markDirty();
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      this.handleGridInteraction(this.focusedStep(), this.focusedMidi(), {
        rowFraction: 0.35,
        previewExisting: true,
      });
      return;
    }

    const keyMap: Record<string, { step: number; midi: number }> = {
      ArrowLeft: { step: -1, midi: 0 },
      ArrowRight: { step: 1, midi: 0 },
      ArrowUp: { step: 0, midi: 1 },
      ArrowDown: { step: 0, midi: -1 },
    };
    const move = keyMap[event.key];
    if (!move) return;

    event.preventDefault();
    if (event.shiftKey && this.selectionCount() > 0) {
      const track = this.selectedTrack();
      if (!track) return;
      const moves = Array.from(this.selectedNoteIds())
        .map((id) => track.notes.find((candidate) => candidate.id === id))
        .filter((note): note is NonNullable<typeof note> => !!note)
        .map((note) => ({
          id: note.id,
          patch: {
            step: Math.max(0, note.step + move.step),
            midi: Math.max(0, Math.min(127, note.midi + move.midi)),
          },
        }));
      if (moves.length > 0) {
        this.musicManager.updateNotes(track.id, moves, "Nudge Notes");
      }
      this.markDirty();
      return;
    }

    this.focusedStep.update((value) =>
      Math.max(0, Math.min(this.gridSteps() - 1, value + move.step)),
    );
    this.focusedMidi.update((value) =>
      Math.max(24, Math.min(119, value + move.midi)),
    );
  }

  beatLabels = computed(() => {
    const cw = this.cellWidth();
    const steps = this.gridSteps();
    const labels: { label: string; pos: number }[] = [];
    let bar = 1;
    let step = 0;
    while (step < steps) {
      const barSteps = Math.max(1, this.stepsPerBarAt(step));
      const beatSteps = Math.max(1, this.stepsPerNotatedBeatAt(step));
      for (
        let offset = 0, beat = 1;
        offset < barSteps && step + offset < steps;
        offset += beatSteps, beat++
      ) {
        labels.push({ label: `${bar}.${beat}`, pos: (step + offset) * cw });
      }
      step += barSteps;
      bar++;
    }
    return labels;
  });

  /** Step positions for the bar and beat lines the renderer draws. */
  private gridMeter(): { barStarts: number[]; beatStarts: number[] } {
    const total = Math.max(1, this.gridSteps());
    const barStarts: number[] = [];
    const beatStarts: number[] = [];
    let step = 0;
    while (step < total) {
      barStarts.push(step);
      const barSteps = Math.max(1, this.stepsPerBarAt(step));
      const beatSteps = Math.max(1, this.stepsPerNotatedBeatAt(step));
      for (
        let offset = 0;
        offset < barSteps && step + offset < total;
        offset += beatSteps
      ) {
        beatStarts.push(step + offset);
      }
      step += barSteps;
    }
    return { barStarts, beatStarts };
  }

  keyOptions = [
    "C",
    "C#",
    "D",
    "D#",
    "E",
    "F",
    "F#",
    "G",
    "G#",
    "A",
    "A#",
    "B",
  ];
  scaleOptions = [
    { label: "Major", value: "major" },
    { label: "Minor", value: "minor" },
    { label: "Blues", value: "blues" },
    { label: "Penta", value: "pentatonic" },
    { label: "Chromatic", value: "chromatic" },
  ];

  setSnap(snap: "1/4" | "1/8" | "1/8T" | "1/16" | "1/32" | "off") {
    this.snap.set(snap);
    this.haptic.light();
  }
  setQuantizePreset(presetId: string): void {
    this.quantizePresetId.set(presetId);
    // The shared service only understands real preset ids — "snap" is this
    // toolbar's local alias for "whatever the grid is set to".
    this.quantization.selectedPresetId.set(
      presetId === "snap" ? this.quantizePresetForRun() : presetId,
    );
    this.haptic.light();
  }

  quantizeSelection(): void {
    this.quantizeByIds(Array.from(this.selectedNoteIds()));
  }

  quantizeTrack(): void {
    const track = this.selectedTrack();
    if (!track) return;
    this.quantizeByIds(track.notes.map((n) => n.id));
  }

  duplicateSelection(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    this.musicManager.duplicateNotes(track.id, ids, this.lengthFromSnap());
    this.haptic.light();
    this.markDirty();
  }

  /**
   * Copy the selection one bar later in a single gesture. The copies become
   * the selection, so tapping again extends the phrase instead of stacking
   * every copy on the same bar. If the copy lands past the visible grid, grow
   * the grid to cover it rather than putting notes where the artist cannot
   * reach them.
   */
  duplicateSelectionToNextBar(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    const selected = track.notes.filter((n) => ids.includes(n.id));
    if (selected.length === 0) return;

    // "One bar" is meter-dependent: 12 steps in 3/4 or 6/8, 16 in 4/4.
    const anchorStep = Math.min(...selected.map((n) => n.step));
    const barSteps = this.stepsPerBarAt(anchorStep);
    const lastEnd = Math.max(
      ...selected.map((n) => n.step + Math.max(0.125, n.length)),
    );
    const needed = Math.ceil((lastEnd + barSteps) / barSteps) * barSteps;
    if (needed > this.gridSteps()) {
      this.gridSteps.update((steps) => Math.min(256, Math.max(steps, needed)));
    }

    const copies = this.musicManager.duplicateNotes(track.id, ids, barSteps);
    if (copies.length === 0) return;
    this.selectedNoteIds.set(new Set(copies));
    this.haptic.medium();
    this.markDirty();
  }

  /**
   * Steps in the bar that contains `step`.
   *
   * The editor's grid is 16th-note steps, but a bar is only 16 steps in 4/4:
   * 3/4 and 6/8 are 12, 2/2 is 32. Reading the engine's meter keeps "one bar
   * later" on the same beat the metronome accents.
   */
  /** Absolute step for a fractional bar, following the meter map. */
  private stepAtBarPosition(bar: number): number {
    const safeBar = Math.max(0, Number.isFinite(bar) ? bar : 0);
    const whole = Math.floor(safeBar);
    const engine = this.audioEngine as {
      stepAtBar?: (bar: number) => number;
    };
    const start = engine.stepAtBar?.(whole);
    const next = engine.stepAtBar?.(whole + 1);
    if (
      typeof start === "number" &&
      typeof next === "number" &&
      Number.isFinite(start) &&
      Number.isFinite(next)
    ) {
      return start + (safeBar - whole) * Math.max(1, next - start);
    }
    return safeBar * STEPS_PER_BAR;
  }

  private stepsPerBarAt(step: number): number {
    const engine = this.audioEngine as {
      stepsPerBarAt?: (step: number) => number;
    };
    const steps =
      typeof engine.stepsPerBarAt === "function"
        ? engine.stepsPerBarAt(step)
        : NaN;
    return Number.isFinite(steps) && steps > 0 ? steps : STEPS_PER_BAR;
  }

  /** Steps in one notated beat at a song position (4 in 4/4, 2 in 6/8). */
  private stepsPerNotatedBeatAt(step: number): number {
    const engine = this.audioEngine as {
      stepsPerNotatedBeatAt?: (step: number) => number;
    };
    const steps =
      typeof engine.stepsPerNotatedBeatAt === "function"
        ? engine.stepsPerNotatedBeatAt(step)
        : NaN;
    return Number.isFinite(steps) && steps > 0 ? steps : 4;
  }

  legatoSelection(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length < 2) return;
    if (!this.musicManager.legatoNotes(track.id, ids)) {
      this.snackbar.info("Select notes on at least two beats");
      return;
    }
    this.haptic.medium();
    this.markDirty();
  }

  transposeSelection(semitones: number): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    if (!this.musicManager.transposeNotes(track.id, ids, semitones)) {
      this.snackbar.info("That octave would leave the MIDI range");
      return;
    }
    this.haptic.medium();
    this.markDirty();
  }

  mirrorSelection(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    if (!this.musicManager.mirrorNotes(track.id, ids)) {
      this.snackbar.info("Selection is already symmetrical");
      return;
    }
    this.haptic.medium();
    this.markDirty();
  }

  invertSelection(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    if (!this.musicManager.invertNotes(track.id, ids)) {
      this.snackbar.info("Select notes across at least two pitches");
      return;
    }
    this.haptic.medium();
    this.markDirty();
  }

  clipSelectionToScale(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    const pitchClasses = Array.from({ length: 12 }, (_, pc) => pc).filter(
      (pc) => this.isInScale(pc),
    );
    if (!this.musicManager.clipNotesToScale(track.id, ids, pitchClasses)) {
      this.snackbar.info("Selection already fits the scale");
      return;
    }
    this.haptic.medium();
    this.markDirty();
    this.snackbar.success(
      `Clipped to ${this.selectedKey()} ${this.detectedScaleLabel(
        this.selectedScale(),
      )}`,
    );
  }

  copySelection(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    this.musicManager.copyNotes(track.id, ids);
    this.haptic.light();
  }

  canPasteNotes(): boolean {
    return this.musicManager.hasNoteClipboard();
  }

  /**
   * Paste lands at the playhead — the position the artist is looking at — and
   * the phrase keeps the spacing it had when it was copied.
   */
  pasteNotes(): void {
    const track = this.selectedTrack();
    if (!track || !this.musicManager.hasNoteClipboard()) return;
    const pasted = this.musicManager.pasteNotes(
      track.id,
      Math.max(0, Math.round(this.musicManager.currentStep())),
    );
    if (pasted.length === 0) return;
    // Leave the paste selected: the next thing an artist does is move or nudge
    // it, and keeping the old selection would make that first drag a no-op on
    // notes that are no longer there.
    this.selectedNoteIds.set(new Set(pasted));
    this.haptic.light();
    this.markDirty();
  }

  deleteSelection(): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    this.musicManager.removeNotes(track.id, ids);
    this.selectedNoteIds.set(new Set());
    this.haptic.medium();
    this.markDirty();
  }

  /**
   * Apply one patch to the whole selection as a single undo step.
   *
   * Every setter used to call `updateNote` per note, so moving a velocity
   * slider with eight notes selected wrote eight history entries. `mergeKey`
   * folds a continuous drag into one step; a different control or selection
   * starts a new one.
   */
  private applyToSelection(
    patch: Parameters<MusicManagerService["updateNote"]>[2],
    name: string,
    mergeKey?: string,
  ): void {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    this.musicManager.updateNotes(
      track.id,
      ids.map((id) => ({ id, patch })),
      name,
      mergeKey
        ? `${mergeKey}:${track.id}:${[...ids].sort().join(",")}`
        : undefined,
    );
  }

  setSelectedVelocity(value: number) {
    this.applyToSelection({ velocity: value }, "Set Velocity", "velocity");
    this.markDirty();
  }
  /** Curve used by the selection velocity ramp; linear preserves the old ramp. */
  velocityCurve = signal<VelocityCurve>("linear");
  readonly velocityCurveOptions: { value: VelocityCurve; label: string }[] = [
    { value: "linear", label: "Linear" },
    { value: "ease-in", label: "Ease In" },
    { value: "ease-out", label: "Ease Out" },
    { value: "s-curve", label: "S-Curve" },
  ];

  setVelocityCurve(curve: string): void {
    const option = this.velocityCurveOptions.find((item) => item.value === curve);
    if (!option) return;
    this.velocityCurve.set(option.value);
    this.haptic.light();
  }

  rampSelectedVelocity(direction: "up" | "down") {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length < 2) return;
    if (
      !this.musicManager.rampNoteVelocity(
        track.id,
        ids,
        direction,
        this.velocityCurve(),
      )
    )
      return;
    this.haptic.medium();
    this.markDirty();
  }

  setSelectedProbability(value: number) {
    this.applyToSelection({ probability: value }, "Set Probability", "probability");
  }
  setSelectedMicroOffset(value: number) {
    const track = this.selectedTrack();
    if (!track) return;
    // One tick at 960 PPQ = 1/240 of a 16th step. Snapping here means the
    // value the inspector shows is exactly what the scheduler plays.
    const microOffset = quantizeMicroOffset(value);
    this.applyToSelection({ microOffset }, "Set Micro Offset", "micro-offset");
  }
  setSelectedAftertouch(value: number) {
    this.applyToSelection(
      { aftertouch: Math.max(0, Math.min(1, value)) },
      "Set Aftertouch",
      "aftertouch",
    );
  }
  setSelectedTimbre(value: number) {
    this.applyToSelection(
      { timbre: Math.max(0, Math.min(1, value)) },
      "Set Timbre",
      "timbre",
    );
  }
  setSelectedPitchBend(value: number) {
    this.applyToSelection(
      { pitchBend: Number(value.toFixed(2)) },
      "Set Pitch Bend",
      "pitch-bend",
    );
  }
  setSelectedArticulation(value: string) {
    this.applyToSelection(
      { articulation: value as any },
      "Set Articulation",
      "articulation",
    );
    this.haptic.light();
  }
  setSelectedLength(value: number) {
    this.applyToSelection({ length: Math.max(0.125, value) }, "Set Length", "length");
  }
  togglePrecisionPanel() {
    this.showPrecisionPanel.update((v) => !v);
    this.haptic.light();
  }

  gridWidth = computed(() => this.gridSteps() * this.cellWidth());
  canvasHeight = computed(() => MAX_MIDI * this.rowHeight());
  rowTopPx(midi: number): number {
    return (MAX_MIDI - 1 - (midi - 24)) * this.rowHeight();
  }
  noteTopPx(midi: number): number {
    return (MAX_MIDI - 1 - (midi - 24)) * this.rowHeight();
  }

  playheadPx(): number {
    const step = this.musicManager.engine?.visualStep?.() ?? 0;
    return (step % this.gridSteps()) * this.cellWidth();
  }

  syncKeyScroll() {
    if (this.scrollContainer && this.keysSidebar) {
      this.keysSidebar.nativeElement.scrollTop =
        this.scrollContainer.nativeElement.scrollTop;
    }
    if (this.scrollContainer && this.velocityViewport) {
      this.velocityViewport.nativeElement.scrollLeft =
        this.scrollContainer.nativeElement.scrollLeft;
    }
  }

  onVelocityScroll(event: Event) {
    if (this.scrollContainer) {
      this.scrollContainer.nativeElement.scrollLeft = (
        event.target as HTMLElement
      ).scrollLeft;
    }
  }

  /** Pointing at this view makes it the owner of the shared shortcuts. */
  @HostListener("pointerdown")
  onPointerActivity(): void {
    this.studioFocus.noteActivity("piano-roll");
  }

  /**
   * Focus counts as pointing: a keyboard-only pass never fires pointerdown, so
   * without this the other view would keep the shortcut after tabbing in here.
   */
  @HostListener("focusin")
  onFocusActivity(): void {
    this.studioFocus.noteActivity("piano-roll");
  }

  /**
   * One window `keydown` listener for the whole view. Two `@HostListener`
   * decorators for the same event in one component register a single listener,
   * so the edit-mode shortcuts and the selection keys could never both work.
   */
  @HostListener("window:keydown", ["$event"])
  onWindowKeydown(ev: KeyboardEvent) {
    this.onKey(ev);
    this.onSelectionKeydown(ev);
  }

  onKey(ev: KeyboardEvent) {
    if (
      ev.target instanceof HTMLInputElement ||
      ev.target instanceof HTMLTextAreaElement ||
      ev.target instanceof HTMLSelectElement
    ) {
      return;
    }
    // Tool letters are unmodified keys only; Ctrl/Cmd+D belongs to the
    // selection handler, which duplicates and must not also switch tools.
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === "d" || ev.key === "D") this.setEditMode("draw");
    if (ev.key === "s" || ev.key === "S") this.setEditMode("select");
    if (ev.key === "e" || ev.key === "E") this.setEditMode("erase");
    if (ev.key === "c" || ev.key === "C") this.setEditMode("chord");
  }

  humanizeNotes() {
    const track = this.selectedTrack();
    if (!track) return;
    const ids = Array.from(this.selectedNoteIds());
    this.haptic.medium();
    this.musicManager.humanizeTrack(track.id, ids.length ? ids : undefined);
    this.markDirty();
  }

  /** Strum the selection by spreading its notes in pitch order. */
  strumNotes() {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    this.haptic.medium();
    this.musicManager.strumTrack(track.id, ids);
    this.markDirty();
  }

  /** Turn the selection into a four-note arpeggio at its existing position. */
  arpeggiateNotes() {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    this.haptic.medium();
    this.musicManager.arpeggiateTrack(track.id, ids);
    this.markDirty();
  }

  /** Repeat the selected notes over their own span at the chosen rate. */
  repeatNotes() {
    const track = this.selectedTrack();
    const ids = Array.from(this.selectedNoteIds());
    if (!track || ids.length === 0) return;
    this.haptic.medium();
    this.musicManager.repeatTrack(
      track.id,
      ids,
      this.noteRepeatRate().steps,
    );
    this.markDirty();
  }

  cycleNoteRepeatRate() {
    this.noteRepeatRateIndex.update(
      (index) => (index + 1) % this.noteRepeatRates.length,
    );
    this.haptic.light();
  }

  /** Generate a random scale-locked pattern in the current bar. */
  randomizeNotes() {
    const track = this.selectedTrack();
    if (!track) return;
    const playhead = Math.max(0, Math.round(this.musicManager.currentStep()));
    const engine = this.audioEngine as {
      barAtStep?: (step: number) => number;
    };
    const bar =
      typeof engine.barAtStep === "function"
        ? engine.barAtStep(playhead)
        : Math.floor(playhead / this.stepsPerBarAt(playhead));
    const startStep = this.stepAtBarPosition(bar);
    const steps = Math.max(
      1,
      Math.round(this.stepAtBarPosition(bar + 1) - startStep),
    );
    const pitchClasses = Array.from({ length: 12 }, (_, pc) => pc).filter(
      (pc) => this.isInScale(pc),
    );
    if (
      !this.musicManager.randomizeTrack(track.id, {
        startStep,
        steps,
        grid: this.snapStepSize(),
        pitchClasses,
        baseMidi: this.focusedMidi(),
      })
    ) {
      this.snackbar.info("Could not generate a pattern on this track");
      return;
    }
    this.selectedNoteIds.set(new Set());
    this.haptic.medium();
    this.markDirty();
    this.snackbar.info("Random pattern generated · Undo to restore");
  }

  /** Grid size in steps for the active Snap setting. */
  private snapStepSize(): number {
    switch (this.snap()) {
      case "1/4":
        return 4;
      case "1/8":
        return 2;
      case "1/8T":
        return 4 / 3;
      case "1/16":
        return 1;
      case "1/32":
        return 0.5;
      case "off":
        return 1;
      default:
        return 1;
    }
  }

  isBlackKey(midi: number): boolean {
    return [1, 3, 6, 8, 10].includes(midi % 12);
  }
  /** True when the key is a member of the selected key + scale (F3 upgrade:
   *  previously hardcoded to C major; now follows the key/scale selector). */
  isInScale(midi: number): boolean {
    return this.scaleDetection.isInScale(
      midi,
      this.selectedKey(),
      this.selectedScale(),
    );
  }
  getKeyName(midi: number): string {
    return ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][
      midi % 12
    ];
  }
  getOctaveLabel(midi: number): string {
    return Math.floor(midi / 12 - 1).toString();
  }

  private constrainMidiToScale(midi: number): number {
    if (
      this.scaleDetection.isInScale(
        midi,
        this.selectedKey(),
        this.selectedScale(),
      )
    ) {
      return midi;
    }
    for (let distance = 1; distance <= 6; distance++) {
      const up = midi + distance;
      if (
        up <= 127 &&
        this.scaleDetection.isInScale(
          up,
          this.selectedKey(),
          this.selectedScale(),
        )
      ) {
        return up;
      }
      const down = midi - distance;
      if (
        down >= 0 &&
        this.scaleDetection.isInScale(
          down,
          this.selectedKey(),
          this.selectedScale(),
        )
      ) {
        return down;
      }
    }
    return midi;
  }

  /** The preset id a quantize run uses; "Match grid" follows the Snap row. */
  private quantizePresetForRun(): string {
    const selected = this.quantizePresetId();
    if (selected !== "snap") return selected;
    switch (this.snap()) {
      case "1/4":
        return "straight_1_4";
      case "1/8":
        return "straight_1_8";
      case "1/8T":
        return "triplet_1_8";
      case "1/32":
        return "straight_1_32";
      default:
        return "straight_1_16";
    }
  }

  private quantizeByIds(noteIds: string[]): void {
    const track = this.selectedTrack();
    if (!track || noteIds.length === 0) return;
    const selectedSet = new Set(noteIds);
    const targetNotes = track.notes.filter((n) => selectedSet.has(n.id));
    const result = this.quantization.quantizeNotes(
      targetNotes,
      this.quantizePresetForRun(),
    );
    if (result.changedCount === 0) {
      this.snackbar.info("Notes already on grid");
      return;
    }
    const before = track.notes.map((n) => ({ ...n }));
    const quantizedById = new Map(result.quantized.map((n) => [n.id, n]));
    const after = track.notes.map((note) => {
      const q = quantizedById.get(note.id);
      return q ? { ...note, step: q.step } : note;
    });

    this.history.execute({
      name: `Quantize · ${targetNotes.length} note${targetNotes.length === 1 ? "" : "s"}`,
      execute: () =>
        this.musicManager.tracks.update((tracks) =>
          tracks.map((t) => (t.id === track.id ? { ...t, notes: after } : t)),
        ),
      undo: () =>
        this.musicManager.tracks.update((tracks) =>
          tracks.map((t) => (t.id === track.id ? { ...t, notes: before } : t)),
        ),
    });
    this.haptic.medium();
    this.markDirty();
    this.snackbar.success(
      `Quantized ${result.changedCount}/${targetNotes.length} note${targetNotes.length === 1 ? "" : "s"}`,
    );
  }

  /**
   * Selection editing from the keyboard.
   *
   * `Ctrl/Cmd+C` / `Ctrl/Cmd+V` carry the selection to the clipboard and back,
   * and `Ctrl/Cmd+D` duplicates it through the same
   * `duplicateSelection()` the toolbar calls, so the new notes land in history
   * as one undoable command and carry the current snap length. It is a
   * separate listener from the tool-mode handler because that one owns
   * unmodified letters (d/s/e/c) and would swallow Ctrl+D.
   */
  onSelectionKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.altKey) return;
    const key = event.key.toLowerCase();

    // Shortcuts belong to the view the artist last touched; see
    // StudioFocusService for why listener order is not enough.
    if (!this.studioFocus.ownsShortcuts("piano-roll")) return;

    if (key === "c") {
      if (this.selectedNoteIds().size === 0) return;
      if (!claimKeyEvent(event)) return;
      event.preventDefault();
      this.copySelection();
      return;
    }
    if (key === "v") {
      if (!this.canPasteNotes()) return;
      if (!claimKeyEvent(event)) return;
      event.preventDefault();
      this.pasteNotes();
      return;
    }
    if (key === "d") {
      if (this.selectedNoteIds().size === 0) return;
      if (!claimKeyEvent(event)) return;
      event.preventDefault();
      this.duplicateSelection();
    }
  }

}
