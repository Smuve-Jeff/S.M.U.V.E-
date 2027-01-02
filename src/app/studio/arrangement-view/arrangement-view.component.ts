import {
  Component,
  inject,
  signal,
  computed,
  ElementRef,
  QueryList,
  ViewChild,
  ViewChildren,
  AfterViewInit,
  OnDestroy,
  Output,
  EventEmitter,
  HostListener,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import type { ClipClipboardEntry } from "../../services/music-manager.service";
import {
  MusicManagerService,
  TrackModel,
} from "../../services/music-manager.service";
import { AudioSessionService } from "../audio-session.service";
import { AudioImportService } from "../audio-import.service";
import {
  dropBarFromWorldX,
  isSupportedAudioFile,
} from "./audio-drop.util";
import { HistoryService } from "../../services/history.service";
import { HapticService } from "../../services/haptic.service";
import { claimKeyEvent } from "../shared/keyboard-claim";
import { StudioFocusService } from "../shared/studio-focus.service";
import { EnhancedTouchGestureService } from "../../services/enhanced-touch-gesture.service";
import { StudioTrack, StudioClip } from "../../types/studio.types";
import { trimClipContent } from "../clip-trim.util";
import { StemSeparationService } from "../../services/stem-separation.service";
import { SnackbarService } from "../../services/snackbar.service";
import { StemCacheService } from "../stem-cache.service";
import { splitBlobToEncodedStems } from "../bounded-stem-split";
import type {
  CachedStem,
  CachedStems,
  StemCacheEntry,
  StemCacheSummary,
  StemKey,
} from "../stem-cache.service";
import { InteractionDialogService } from "../../services/interaction-dialog.service";
import { LoggingService } from "../../services/logging.service";
import { TakeManagerService } from "../../services/take-manager.service";
import { TakeLaneComponent } from "../take-lane/take-lane.component";
import { WebGLRenderer } from "../webgl/webgl-renderer";
import {
  TimelineRenderer,
  TimelineClip,
  TimelineTrack,
  clipColorFromId,
} from "../webgl/timeline-renderer";
import { StudioVisualSchedulerService } from "../shared/studio-visual-scheduler.service";
import { StudioBottomSheetComponent } from "../shared/studio-bottom-sheet/studio-bottom-sheet.component";
import { AutomationCurveEditorComponent } from "../automation/automation-curve-editor.component";
import { VcaBusService } from "../vca-bus.service";
import { AutomationService } from "../automation.service";
import { TempoMapService, type TempoMarker } from "../tempo-map.service";
import {
  MeterMapService,
  METER_OPTIONS,
  type MeterMarker,
} from "../meter-map.service";
import { ArrangementMarkersService } from "../arrangement-markers.service";
import { RecordingStatusService } from "../recording-status.service";

export type ArrangementTool =
  | "select"
  | "draw"
  | "split"
  | "trim"
  | "slip"
  | "duplicate"
  | "glue"
  | "crossfade";

/** Sources the splitter can audition: the upload or one separated stem. */
export type StemAuditionKey =
  | "original"
  | "vocals"
  | "drums"
  | "bass"
  | "instrumental"
  | "other";


@Component({
  selector: "app-arrangement-view",
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    TakeLaneComponent,
    StudioBottomSheetComponent,
    AutomationCurveEditorComponent,
  ],
  templateUrl: "./arrangement-view.component.html",
  styleUrls: ["./arrangement-view.component.css", "../shared/platform-ux.css"],
})
export class ArrangementViewComponent implements AfterViewInit, OnDestroy {
  public readonly musicManager = inject(MusicManagerService);
  public readonly vcaBuses = inject(VcaBusService);
  public readonly audioSession = inject(AudioSessionService);
  private readonly audioImport = inject(AudioImportService);
  public readonly history = inject(HistoryService);
  private readonly haptic = inject(HapticService);
  private readonly studioFocus = inject(StudioFocusService);
  private readonly enhancedGestures = inject(EnhancedTouchGestureService);
  private readonly stemSvc = inject(StemSeparationService);
  private readonly snackbar = inject(SnackbarService);
  private readonly visualScheduler = inject(StudioVisualSchedulerService);
  private readonly dialog = inject(InteractionDialogService);
  private readonly logger = inject(LoggingService);
  /** Sprint A3 — take lane state per track (TakeManagerService, root-scoped). */
  public readonly takeManager = inject(TakeManagerService);
  /** Markers are project state, not component state. */
  private readonly markerService = inject(ArrangementMarkersService);
  readonly markers = this.markerService.markers;
  /**
   * The same recording state the transport chip reads. The arrangement uses it
   * to flag the exact track header whose take is being written, instead of a
   * generic "RECORDING" badge with no destination.
   */
  public readonly recordingStatus = inject(RecordingStatusService);
  readonly recordingDetail = this.recordingStatus.recordingDetail;

  /** True while the transport is writing this track's take. */
  isTrackReceivingTake(trackId: string): boolean {
    return this.recordingStatus.isTrackReceivingTake(trackId);
  }

  /**
   * Fired from the empty-arrangement CTA so the Studio shell can switch
   * to AI Produce (or another view) without this component knowing the
   * shell's navigation mechanics.
   */
  @Output() requestViewChange = new EventEmitter<string>();

  /** Forwarded from the automation curve editor so Studio can open the
   *  full bezier panel for the selected lane. */
  @Output() openBezierEditor = new EventEmitter<string>();

  // ── WebGL renderer ───────────────────────────────────────
  private glRenderer!: WebGLRenderer;
  private timelineRenderer!: TimelineRenderer;
  private stopVisualTask: (() => void) | null = null;

  /** A manual zoom wins over the device fit until the layout changes again. */
  private userZoomed = false;
  private phoneFitApplied = false;
  private isGlInitialized = false;
  /** Human-readable setup failure; an empty string means WebGL is healthy. */
  readonly glError = signal("");
  private activeClipGesture: {
    pointerId: number;
    clipId: string;
    trackId: string;
    mode: 'move' | 'trim-start' | 'trim-end' | 'slip' | 'crossfade';
    startClientX: number;
    initialStart: number;
    initialLength: number;
    initialOffset: number;
    changed: boolean;
    crossfadeLeftId?: string;
    crossfadeRightId?: string;
    crossfadeOverlap?: number;
    crossfadeInitialOverlap?: number;
    crossfadeRightStart?: number;
    crossfadeBarAtDown?: number;
    crossfadeFade?: number;
  } | null = null;

  /**
   * One-finger vertical pan over the lane grid. The grid itself cannot scroll
   * vertically (that would drift from the header column), so a finger pan is
   * forwarded to `.playlist-content`, the one owner of vertical movement.
   */
  private gridPan: {
    startX: number;
    startY: number;
    startTop: number;
    startLeft: number;
    vertical: boolean;
  } | null = null;

  /** Horizontal drag state for a tempo point in the timeline lane. */
  /**
   * A clip, tempo or meter drag whose capture is lost — the dragged element is
   * re-rendered, or a touch scroll drops the capture — never reaches the grid's
   * own `pointerup`, so the clip kept following the pointer afterwards. The
   * window sees the release wherever it happens; the pointer id keeps one
   * finger's release from ending another's drag.
   */
  @HostListener("window:pointerup", ["$event"])
  @HostListener("window:pointercancel", ["$event"])
  onWindowPointerRelease(event: PointerEvent) {
    const gesture = this.activeClipGesture;
    if (gesture && gesture.pointerId === event.pointerId) {
      this.activeClipGesture = null;
    }
    if (this.activeTempoDrag?.pointerId === event.pointerId) {
      this.onTempoDragEnd(event);
    }
    if (this.activeMeterDrag?.pointerId === event.pointerId) {
      this.onMeterDragEnd(event);
    }
  }

  private activeTempoDrag: {
    pointerId: number;
    markerId: string;
    startClientX: number;
    initialStep: number;
    lastStep: number;
    laneWidth: number;
    moved: boolean;
  } | null = null;

  /** A drag that moved should not also seek when its pointerup synthesizes a click. */
  private suppressTempoSeek = false;

  /** Horizontal drag state for a meter point. */
  private activeMeterDrag: {
    pointerId: number;
    markerId: string;
    startClientX: number;
    initialBar: number;
    lastBar: number;
    laneWidth: number;
    moved: boolean;
  } | null = null;

  private suppressMeterSeek = false;

  // ── Stem-Splitter UI state ───────────────────────────────
  stemOpen = signal(false);
  /** Stage label from the separator, e.g. "Bass · L". */
  stemStage = signal<string | null>(null);
  stemProgress = signal(0);
  stemStems = signal<CachedStems | null>(null);
  stemFileName = signal<string | null>(null);
  stemBusy = signal(false);
  /** Last split error shown inside the dialog. */
  stemError = signal<string | null>(null);
  /** Original upload bytes, kept so A/B never needs a decoded source buffer. */
  stemSourceBlob = signal<Blob | null>(null);
  /** Which source is sounding right now: the upload or one stem. */
  stemAudition = signal<StemAuditionKey | null>(null);
  private auditionSource: AudioBufferSourceNode | null = null;
  private auditionAudio: HTMLAudioElement | null = null;
  private auditionUrl: string | null = null;
  stemCached = signal(false);
  /** Saved splits on disk, newest first, for the cache controls. */
  stemSaved = signal<StemCacheSummary[]>([]);
  readonly stemSavedBytes = computed(() =>
    this.stemSaved().reduce((total, saved) => total + saved.bytes, 0),
  );
  /** Studio-scoped, so switching surfaces keeps the last split. */
  private readonly stemCache = inject(StemCacheService);
  readonly stemSavedBudget = this.stemCache.storageBudgetBytes;
  private stemRestoreToken = 0;
  private stemFileToken = 0;
  private stemAbort: AbortController | null = null;
  private stemActiveKey: string | null = null;

  readonly tracks = this.musicManager.tracks;
  /** The visible editing mode is explicit; the low-level renderer tool follows it. */
  editMode = signal<ArrangementTool>("select");
  activeTool = signal<"select" | "blade" | "glue">("select");
  readonly tempoMap = inject(TempoMapService);
  readonly meterMap = inject(MeterMapService);
  readonly meterOptions = METER_OPTIONS;
  selectedClipIds = signal<Set<string>>(new Set());
  snapEnabled = signal(true);
  private readonly automation = inject(AutomationService);

  /**
   * Mirrors the service, not a local flag: the AUTO button arms real keyframe
   * capture (see AutomationService.captureWrite), so its lit state has to be
   * the same state the write path reads.
   */
  readonly isRecordingAutomation = this.automation.writeEnabled;
  readonly automationMode = this.automation.writeMode;
  readonly automationSmoothing = this.automation.writeSmoothing;
  readonly automationSmoothingPercent = () =>
    Math.round(this.automationSmoothing() * 100);
  clipActionsOpen = signal(false);
  overviewZoom = signal(1);

  readonly arrangementTools: Array<{
    id: ArrangementTool;
    label: string;
    icon: string;
  }> = [
    { id: "select", label: "Select", icon: "near_me" },
    { id: "draw", label: "Draw", icon: "edit" },
    { id: "split", label: "Split", icon: "content_cut" },
    { id: "trim", label: "Trim", icon: "compare_arrows" },
    { id: "slip", label: "Slip", icon: "swap_horiz" },
    { id: "duplicate", label: "Duplicate", icon: "content_copy" },
    { id: "glue", label: "Glue", icon: "join_full" },
    { id: "crossfade", label: "X-Fade", icon: "compare_arrows" },
  ];

  setEditMode(mode: ArrangementTool): void {
    this.editMode.set(mode);
    this.activeTool.set(
      mode === "split" ? "blade" : mode === "glue" ? "glue" : "select",
    );
    this.haptic.light();
  }

  editModeLabel(): string {
    return (
      this.arrangementTools.find((tool) => tool.id === this.editMode())
        ?.label ?? "Select"
    );
  }

  openClipActions(): void {
    if (this.selectedClipIds().size > 0) this.clipActionsOpen.set(true);
  }

  closeClipActions(): void {
    this.clipActionsOpen.set(false);
  }

  setOverviewZoom(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.overviewZoom.set(Math.max(0.5, Math.min(2, value)));
    this.userZoomed = true;
    this.barWidth.set(Math.round(200 * this.overviewZoom()));
    this.markDirty();
  }

  seekFromOverview(event: MouseEvent): void {
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(
      0,
      Math.min(1, (event.clientX - rect.left) / rect.width),
    );
    this.seekToStep(this.stepAtBar(ratio * Math.max(1, this.effectiveBars())));
  }

  private seekToStep(step: number): void {
    if (this.audioSession.isRecording() || this.engine?.isRecording?.() || this.engine?.isCountIn?.()) {
      this.snackbar.info("Stop recording or count-in before seeking");
      return;
    }
    const position = this.engine?.seekToStep(step);
    if (position === null || position === undefined) return;
    this.musicManager.currentStep.set(position);
    this.markDirty();
  }

  laneHeight = signal(80);
  barWidth = signal(200);
  /** Horizontal scroll of the timeline, mirrored by the automation lanes. */
  readonly gridScrollLeft = signal(0);
  /** Trailing space that makes the lane window's scroll range match the grid's.
   *  The lane window is wider than the timeline's scrollport, so without it the
   *  last few bars of the song could never be scrolled into the lane. */
  readonly tempoLaneTail = signal(0);
  rulerHeight = 32;

  @ViewChild("gridViewport") gridViewport!: ElementRef<HTMLDivElement>;
  /** Tempo and meter lane windows; they pan with the timeline, not on their own. */
  @ViewChildren("tempoWindow") tempoWindows!: QueryList<ElementRef<HTMLDivElement>>;
  /** Mirroring scrollLeft would fire the other surface's scroll handler back at
   *  us, so the two panes sync inside this guard instead of fighting. */
  private syncingLaneScroll = false;
  @ViewChild("playlistContent") playlistContent!: ElementRef<HTMLDivElement>;
  @ViewChild("glCanvas") glCanvas!: ElementRef<HTMLCanvasElement>;

  /** Small floor only; the timeline grows with the song structure and clips. */
  private static readonly MIN_TIMELINE_BARS = 4;
  /** Empty bars kept after the last event so there is always somewhere to draw. */
  private static readonly TIMELINE_TAIL_BARS = 8;
  /** Extra bars requested from the "+ 16 BARS" timeline control. */
  extraTimelineBars = signal(0);

  /** Last bar that holds a clip or note (or the song boundary), rounded up. */
  readonly songEndBar = computed(() => {
    let end = 0;
    for (const track of this.tracks()) {
      for (const clip of track.clips ?? []) {
        end = Math.max(end, (clip.start ?? 0) + Math.max(0.001, clip.length ?? 4));
      }
      for (const note of track.notes ?? []) {
        end = Math.max(
          end,
          this.barCountForStep((note.step ?? 0) + (note.length ?? 0)),
        );
      }
    }
    return Math.ceil(end);
  });

  /** Pixel position of the end-of-song marker inside the scrolling timeline. */
  readonly songEndMarkerPx = computed(() => this.songEndBar() * this.barWidth());

  /** End of the SongSection structure, when the manager exposes it. */
  readonly structureEndBars = computed(() => {
    const fromManager = this.musicManager?.songStructureEnd?.();
    if (typeof fromManager === "number" && Number.isFinite(fromManager)) {
      return Math.max(0, fromManager);
    }
    return (this.musicManager?.structure?.() ?? []).reduce(
      (sum, section) => sum + Math.max(0, section?.length ?? 0),
      0,
    );
  });

  /** Rendered timeline length in bars: content, plus room to keep drawing. */
  readonly totalBars = computed(() =>
    Math.max(
      ArrangementViewComponent.MIN_TIMELINE_BARS,
      this.structureEndBars(),
      this.effectiveBars(),
      this.songEndBar() + ArrangementViewComponent.TIMELINE_TAIL_BARS,
      this.extraTimelineBars(),
    ),
  );

  bars = computed(() => Array.from({ length: this.totalBars() }, (_, i) => i));
  playheadPos = computed(
    () => this.barPositionAtStep(this.musicManager.currentStep()) * this.barWidth(),
  );
  readonly currentBar = computed(() =>
    this.barAtStep(this.musicManager.currentStep()),
  );
  readonly overviewPlayheadPercent = computed(() => {
    const bars = Math.max(1, this.effectiveBars());
    return Math.max(
      0,
      Math.min(100, (this.barPositionAtStep(this.musicManager.currentStep()) / bars) * 100),
    );
  });

  private barAtStep(step: number): number {
    return this.engine?.barAtStep?.(step) ?? Math.floor(step / 16);
  }

  private barPositionAtStep(step: number): number {
    return this.engine?.barPositionAtStep?.(step) ?? step / 16;
  }

  private stepAtBar(bar: number): number {
    return this.engine?.stepAtBar?.(bar) ?? Math.round(bar * 16);
  }

  private barCountForStep(step: number): number {
    return Math.max(1, this.engine?.barCountForStep?.(step) ?? Math.ceil(step / 16));
  }

  /** 1-based bar number for a step, following the meter map. */
  barLabelForStep(step: number): number {
    return this.barAtStep(step) + 1;
  }

  // Sprint A4: Song-Mode UI surface.
  // Defensive optional-chaining so tests that stub `musicManager` without
  // an `engine` field don't crash (defaulting to a 64-bar view there; the
  // live engine always reports the current song length).
  readonly engine = this.musicManager?.engine;
  readonly playMode = computed(() => this.engine?.playMode?.() ?? "song");
  readonly effectiveBars = computed(() =>
    Math.max(
      1,
      this.barCountForStep(this.engine?.effectiveLoopLength?.() ?? 1024),
    ),
  );
  readonly songEnded = computed(() => this.engine?.songEnded?.() ?? false);
  togglePlayMode(): void {
    if (!this.engine?.setPlayMode) return;
    const next = this.engine.playMode() === "song" ? "pattern" : "song";
    this.engine.setPlayMode(next);
    this.haptic?.medium?.();
  }
  acknowledgeSongEnded(): void {
    this.engine?.songEnded?.set?.(false);
  }

  showAutomation = signal(false);

  // ── Lifecycle ────────────────────────────────────────────

  ngAfterViewInit(): void {
    this.initWebGL();
    this.fitPhoneTimeline();
    // One trigger: the render tick re-measures the fit. A resize listener, an
    // orientationchange listener and a ResizeObserver all reported layout
    // changes the fit could not yet measure (a rotation before the shell
    // reflows, a replaced *ngIf grid), which is why they needed debounce and
    // settle timers on top. Measuring from the tick every third of a second
    // covers every case from one place: resize, rotation, chrome settling and
    // a take lane opening, with no event wiring to keep in sync.
    let fitTicks = 0;
    this.stopVisualTask = this.visualScheduler.register(
      () => {
        this.renderTimelineIfNeeded();
        // Unconditional: the first phone-sized moment may arrive long after
        // mount (a desktop window narrowing, a rotation), and the early return
        // off-phone is two reads.
        if (++fitTicks % 10 === 0) {
          this.fitPhoneTimeline();
          this.syncLaneTail();
        }
      },
      { fps: 30 },
    );
  }

  ngOnDestroy(): void {
    this.stopStemAudition();
    this.stopVisualTask?.();
    this.stopVisualTask = null;
    this.glRenderer?.destroy();
  }

  private initWebGL(): void {
    try {
      this.glRenderer = new WebGLRenderer();
      this.glRenderer.initialize(this.glCanvas.nativeElement);
      this.timelineRenderer = new TimelineRenderer(this.glRenderer);
      this.isGlInitialized = true;
      this.glError.set("");
      this.markDirty();
    } catch (e) {
      this.isGlInitialized = false;
      this.glError.set(
        "The timeline renderer could not start. Hardware acceleration may be disabled or unavailable on this device.",
      );
      this.logger.warn("Arrangement: WebGL initialisation failed", e);
    }
  }

  /** Retry after a transient GPU/context failure, without reloading Studio. */
  retryWebGL(): void {
    this.glRenderer?.destroy();
    this.isGlInitialized = false;
    this.glError.set("");
    this.initWebGL();
  }

  // ── Shared render loop ───────────────────────────────────

  private renderTimelineIfNeeded(): void {
    if (!this.isGlInitialized) return;
    const isPlaying = this.audioSession.isPlaying();
    if (isPlaying || this.glRenderer.isDirty) {
      this.renderTimeline();
    }
  }

  private markDirty(): void {
    this.glRenderer?.markDirty();
  }

  private renderTimeline(): void {
    const canvas = this.glCanvas?.nativeElement;
    const viewport = this.gridViewport?.nativeElement;
    if (!canvas || !viewport || !this.isGlInitialized) return;

    const dpr = window.devicePixelRatio || 1;
    const vpW = viewport.clientWidth;
    const vpH = viewport.clientHeight;

    // Resize if needed
    if (
      canvas.width !== Math.round(vpW * dpr) ||
      canvas.height !== Math.round(vpH * dpr)
    ) {
      this.glRenderer.resize();
    }

    const ppb = this.barWidth();
    this.timelineRenderer.setPixelsPerBar(ppb);

    // The canvas is CSS-width gridWidth() and lives inside this scrolling
    // viewport, so native scrolling already positions it. The renderer camera
    // must NOT pan by the scroll offset as well: doing so double-counted the
    // scroll, so scrolled timelines drew every clip/beat at ~2x the scroll
    // distance and `screenToWorld` resolved taps to the wrong bar. The offset
    // stays at zero (only zoom is meaningful here).
    const camera = {
      scrollX: 0,
      scrollY: 0,
      zoom: 1.0,
    };

    // Build timeline tracks from MusicManager tracks
    const lanes = this.visibleTracks();

    const tlTracks: TimelineTrack[] = [];
    const tlClips: TimelineClip[] = [];
    let y = this.rulerHeight;

    for (const track of lanes) {
      const th = this.laneHeight();
      tlTracks.push({
        id: track.id,
        name: track.name,
        y,
        height: th,
        muted: !!track.muted,
        soloed: !!track.soloed,
      });

      for (const clip of track.clips) {
        const color = clipColorFromId(clip.id);
        const clipLen = Math.max(0.001, clip.length || 4);
        tlClips.push({
          id: clip.id,
          x: clip.start || 0,
          y,
          width: clipLen,
          height: th,
          color,
          label: clip.name || track.name,
          selected: this.selectedClipIds().has(clip.id),
          isCrosslinked: this.isClipCrosslinked(track, clip),
          type: (clip.type as TimelineClip["type"]) || "midi",
          // Phase F2 — fade lengths as fractions of the clip width so the
          // renderer can draw wedges that scale with zoom.
          fadeIn: clip.type === "audio" ? (clip.fadeIn || 0) / clipLen : 0,
          fadeOut: clip.type === "audio" ? (clip.fadeOut || 0) / clipLen : 0,
        });
      }
      y += th;
    }

    const totalBars = this.totalBars();
    const playheadBar = this.barPositionAtStep(this.musicManager.currentStep() || 0);

    const scrollLeft = viewport.scrollLeft || 0;
    const visibleWidth = viewport.clientWidth || canvas.clientWidth || 0;
    const visibleHeight = Math.max(
      canvas.clientHeight || 0,
      viewport.clientHeight || 0,
    );
    const viewportBounds = {
      left: scrollLeft,
      right: scrollLeft + visibleWidth,
      top: 0,
      bottom: visibleHeight,
    };

    this.glRenderer.clear(0.02, 0.04, 0.09, 1.0);
    this.timelineRenderer.render(
      tlClips,
      tlTracks,
      playheadBar,
      totalBars,
      camera,
      this.rulerHeight,
      (bar) => this.beatsAtBar(bar),
      viewportBounds,
    );
  }

  /** Notated beats in a bar, so the grid subdivisions follow the meter. */
  private beatsAtBar(bar: number): number {
    const engine = this.engine as {
      stepAtBar?: (bar: number) => number;
      stepsPerBarAt?: (step: number) => number;
      stepsPerNotatedBeatAt?: (step: number) => number;
    };
    const step = engine?.stepAtBar?.(bar) ?? 0;
    const stepsPerBar = engine?.stepsPerBarAt?.(step) ?? 16;
    const stepsPerBeat = engine?.stepsPerNotatedBeatAt?.(step) ?? 4;
    return Math.max(1, Math.round(stepsPerBar / Math.max(1, stepsPerBeat)));
  }

  // ── Pointer / interaction handlers (WebGL-aware) ─────────

  // ── Audio drops ────────────────────────────────────────────────────────
  // Importing audio used to mean leaving the timeline for the sample browser
  // or the stem splitter. Dropping a file on the arrangement is how every DAW
  // takes audio in, and it lands at the bar you dropped it on.

  /** Accept the drag only for real files, so clip drags are untouched. */
  onAudioDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  async onAudioDrop(event: DragEvent): Promise<void> {
    const files = Array.from(event.dataTransfer?.files ?? []).filter(
      isSupportedAudioFile,
    );
    if (!files.length) return;
    event.preventDefault();

    const bar = this.dropBarFor(event);
    const added = await this.audioImport.addDroppedFilesToArrangement(
      files,
      bar,
    );

    if (added === 0) {
      this.snackbar.error("That file could not be read as audio.");
      return;
    }
    this.haptic.light();
    this.snackbar.success(
      added === 1
        ? `Audio added at bar ${bar + 1}`
        : `${added} audio tracks added at bar ${bar + 1}`,
    );
  }

  /** Bar under the cursor, falling back to the start when GL is not ready. */
  private dropBarFor(event: DragEvent): number {
    if (!this.isGlInitialized || !this.glCanvas?.nativeElement) return 0;
    const rect = this.glCanvas.nativeElement.getBoundingClientRect();
    const world = this.glRenderer.screenToWorld(
      event.clientX,
      event.clientY,
      rect,
    );
    return dropBarFromWorldX(world.x, this.barWidth());
  }

  /** Handle pointer down on the WebGL grid */
  onGridPointerDown(e: PointerEvent): void {
    if (!this.isGlInitialized) return;
    const canvas = this.glCanvas.nativeElement;
    const rect = canvas.getBoundingClientRect();

    const world = this.glRenderer.screenToWorld(e.clientX, e.clientY, rect);

    // Account for viewport scroll
    const barX = world.x / this.barWidth();
    const rulerH = this.rulerHeight;

    if (world.y < rulerH) {
      // Clicked on ruler area — seek playhead
      this.seekToStep(this.stepAtBar(Math.max(0, barX)));
      return;
    }

    // Determine which track lane was clicked
    const lanes = this.visibleTracks();
    let y = rulerH;
    let hitTrack: TrackModel | null = null;

    for (const track of lanes) {
      const th = this.laneHeight();
      if (world.y >= y && world.y < y + th) {
        hitTrack = track;
        break;
      }
      y += th;
    }

    if (!hitTrack) return;

    // Check if we hit a clip in the track
    const hitClip = hitTrack.clips.find((clip) => {
      const cs = clip.start || 0;
      const cl = clip.length || 4;
      return barX >= cs && barX < cs + cl;
    });

    if (hitClip) {
      this.onClipPointerDown(e, hitTrack.id, hitClip, barX);
    } else {
      this.onLanePointerDownWorld(hitTrack, barX);
    }
  }

  /**
   * Keep the automation lanes on the timeline's columns. A phone shows barely
   * one bar at the desktop 200px per bar, so the phone also starts zoomed to
   * a few bars; pinch and wheel still zoom from there.
   */
  onGridScroll(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target?.classList?.contains("grid-viewport")) return;
    this.syncLaneTail();
    this.gridScrollLeft.set(target.scrollLeft);
    this.mirrorLaneScroll(target.scrollLeft, null);
    // The canvas is viewport-culled, so a scroll exposes bars that were not
    // drawn in the last frame. Mark it dirty to repaint them on the next tick.
    this.markDirty();
  }

  /**
   * A lane window is wider than the timeline's scrollport (it has no track
   * header column), so its maximum scrollLeft is smaller by exactly that
   * difference. The window's right padding is that difference: it aligns the
   * bars the lane shows with the grid's and extends the lane's scroll range to
   * the grid's, so the last bars of the song stay reachable in both.
   */
  private syncLaneTail(): void {
    const viewport = this.gridViewport?.nativeElement;
    const lane = this.tempoWindows?.first?.nativeElement;
    if (!viewport || !lane) return;
    // Border-box width, not clientWidth: the padding this writes is part of
    // clientWidth, so measuring that would feed back and grow every pass.
    const tail = Math.max(
      0,
      Math.round(lane.getBoundingClientRect().width - viewport.clientWidth),
    );
    if (this.tempoLaneTail() !== tail) this.tempoLaneTail.set(tail);
  }

  /**
   * A phone cannot show the whole song on the timeline, so the tempo and meter
   * lanes are panes onto the same bars. Panning the timeline moves them; panning
   * either lane moves the timeline (and the other lane) by the same amount, so a
   * tempo point can never sit on a different bar than the clips below it.
   */
  onTempoWindowScroll(event: Event): void {
    const lane = event.target as HTMLElement | null;
    if (!lane?.classList?.contains("arrangement-tempo-window")) return;
    if (this.syncingLaneScroll) return;
    const left = lane.scrollLeft;
    if (this.gridScrollLeft() !== left) this.gridScrollLeft.set(left);
    const viewport = this.gridViewport?.nativeElement;
    if (viewport && viewport.scrollLeft !== left) viewport.scrollLeft = left;
    this.mirrorLaneScroll(left, lane);
  }

  private mirrorLaneScroll(left: number, source: HTMLElement | null): void {
    if (!this.tempoWindows) return;
    this.syncingLaneScroll = true;
    try {
      this.tempoWindows.forEach((ref) => {
        const lane = ref.nativeElement;
        if (lane !== source && lane.scrollLeft !== left) lane.scrollLeft = left;
      });
    } finally {
      this.syncingLaneScroll = false;
    }
  }

  /**
   * Choose the timeline's zoom and row height for the space it actually has.
   * A phone in portrait or landscape shows barely one bar at the desktop 200px
   * per bar, and 80px rows put a third of a three-track session below the fold,
   * so both are derived from the measured viewport instead. Leaving phone
   * territory restores the desktop values; a manual zoom is never overwritten.
   */
  private fitPhoneTimeline(): void {
    if (typeof window === "undefined") return;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const coarse =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    // Same breakpoints as the Arrangement CSS phone tiers: width <= 768 is
    // the phone tier, and width <= 932 in landscape on a touch pointer is
    // the phone-landscape tier. A short but wide desktop Chrome window is
    // not a phone; keying only on height <= 500 squeezed its rows like a
    // handset.
    const landscape = viewportWidth > viewportHeight;
    const phone =
      viewportWidth <= 768 ||
      (coarse && viewportWidth <= 932 && landscape);
    if (!phone) {
      if (this.rulerHeight !== 32) this.rulerHeight = 32;
      if (this.phoneFitApplied && !this.userZoomed) {
        this.barWidth.set(200);
        this.laneHeight.set(80);
      }
      this.phoneFitApplied = false;
      return;
    }

    this.phoneFitApplied = true;
    const width = this.gridViewport?.nativeElement?.clientWidth ?? 0;
    if (width > 0 && !this.userZoomed) {
      this.barWidth.set(Math.max(24, Math.min(80, Math.round(width / 4))));
    }

    const available = this.playlistContent?.nativeElement?.clientHeight ?? 0;
    // Before the lane scroller is laid out (first frame, or while the view is
    // hidden) there is nothing to measure: keep the last real fit instead of
    // writing the 48px fallback over it.
    if (available <= 0) return;
    const laneCount = Math.max(1, this.visibleTracks().length);
    // Never shrink a row below the size its header controls need to stay
    // tappable; a band that cannot give that much is allowed to scroll instead.
    // The track header takes its height from the lane, and a coarse phone
    // header holds four 44px buttons: a 2 x 2 grid under the 32px name row in
    // portrait (32 + 2 * 44 + 4 = 124px, so 126), and one 44px side-on row in
    // landscape (48 with its padding). A shorter row would clip the header.
    const touchLane = coarse ? (landscape ? 48 : 126) : 0;
    // Portrait keeps rows at 60px or taller. Below 60 the header switches to
    // the side-on compact layout and widens to 284px, which leaves a narrow
    // portrait phone with almost no timeline grid. That side-on header is for
    // short landscape bands; a portrait phone scrolls the lanes instead.
    const minLane = landscape ? Math.max(32, touchLane) : Math.max(60, touchLane);
    // 32px is the hard floor, not a target. A band that only affords 32px rows
    // (a 740x360 phone lands there) reads as a squeezed strip, so landscape
    // keeps rows at 36 and scrolls the lane canvas — the rows stay tappable and
    // the third lane is a scroll away instead of a pixel-perfect squeeze.
    const comfortLane = landscape ? Math.max(36, touchLane) : minLane;
    // A coarse landscape row cannot grow past its side-on header either: past
    // 60px the header leaves compact-lanes and stacks its controls again.
    const ceiling = coarse && landscape ? comfortLane : Math.max(64, touchLane);
    // Landscape keeps the smallest band, so the ruler gives pixels back to the
    // lanes there — and if even comfort-height rows do not quite fit, it is the
    // ruler that gives up the last few rather than the rows.
    let ruler = landscape ? 20 : 32;
    if (landscape) {
      const spare = available - laneCount * comfortLane;
      if (spare > 0 && spare < ruler) ruler = Math.max(16, spare);
    }
    if (ruler !== this.rulerHeight) this.rulerHeight = ruler;
    if (available > this.rulerHeight + minLane) {
      const fit = Math.floor((available - this.rulerHeight) / laneCount);
      this.laneHeight.set(Math.max(comfortLane, Math.min(ceiling, fit)));
    } else {
      // Even one floor-height row does not fit: hold the comfort size and let
      // the canvas scroll. A fixed fallback would either squeeze the rows or
      // pick a size that has nothing to do with the measured band.
      this.laneHeight.set(comfortLane);
    }
  }

  /**
   * The element that owns vertical scrolling right now. Portrait and taller
   * phones scroll `.playlist-content`; the short-landscape tier makes the
   * container the single column scroller and leaves the content its natural
   * height, so writing `scrollTop` to the content would move nothing.
   */
  private verticalScroller(): HTMLElement | null {
    const content = this.playlistContent?.nativeElement;
    if (!content) return null;
    const contentScrolls =
      typeof content.scrollHeight === "number" &&
      content.scrollHeight > content.clientHeight + 1;
    if (!contentScrolls && typeof content.closest === "function") {
      const container = content.closest(".playlist-container") as HTMLElement | null;
      if (
        container &&
        typeof container.scrollHeight === "number" &&
        container.scrollHeight > container.clientHeight + 1
      ) {
        return container;
      }
    }
    return content;
  }

  /** Handle scroll wheel for zoom */
  onGridWheel(e: WheelEvent): void {
    if (!e.ctrlKey && !e.metaKey) {
      // The grid cannot scroll vertically (that would drift from the header
      // column), so hand a plain wheel to the shared scroller both live in.
      const content = this.verticalScroller();
      if (content && e.deltaY) {
        content.scrollTop += e.deltaY;
        e.preventDefault();
      }
      return;
    }
    e.preventDefault();
    // Zoom via barWidth adjustment
    const delta = e.deltaY > 0 ? -20 : 20;
    this.userZoomed = true;
    this.barWidth.update((v) => Math.max(40, Math.min(600, v + delta)));
    this.markDirty();
  }

  /** Clip hit test and gesture start from the WebGL timeline. */
  onClipPointerDown(e: PointerEvent, trackId: string, clip: StudioClip, barX = clip.start) {
    e.stopPropagation();
    this.selectTrack(trackId);
    if (this.activeTool() === "glue") {
      const next = new Set(
        Array.from(this.selectedClipIds()).filter(
          (id) => this.findClipOwner(id)?.track.id === trackId,
        ),
      );
      next.add(clip.id);
      this.selectedClipIds.set(next);
      this.markDirty();
      if (next.size > 1) this.consolidateSelected();
      return;
    }
    if (!e.shiftKey) this.selectedClipIds.set(new Set([clip.id]));
    else {
      const next = new Set(this.selectedClipIds());
      if (next.has(clip.id)) next.delete(clip.id);
      else next.add(clip.id);
      this.selectedClipIds.set(next);
    }

    if (this.editMode() === 'crossfade') {
      if (e.button !== 0 || e.shiftKey) return;
      const pair = this.findCrossfadePair(trackId, clip.id);
      if (!pair) {
        this.snackbar.info(
          "X-Fade needs two touching or overlapping audio clips on the same track",
        );
        return;
      }
      this.selectedClipIds.set(
        new Set([pair.left.clip.id, pair.right.clip.id]),
      );
      const target = e.currentTarget as HTMLElement | null;
      target?.setPointerCapture?.(e.pointerId);
      this.activeClipGesture = {
        pointerId: e.pointerId,
        clipId: clip.id,
        trackId,
        mode: 'crossfade',
        startClientX: e.clientX,
        initialStart: clip.start,
        initialLength: clip.length,
        initialOffset: clip.offset ?? 0,
        changed: false,
        crossfadeLeftId: pair.left.clip.id,
        crossfadeRightId: pair.right.clip.id,
        crossfadeOverlap: pair.overlap,
        crossfadeInitialOverlap: pair.overlap,
        crossfadeRightStart: pair.right.clip.start,
        crossfadeBarAtDown: barX,
        crossfadeFade:
          pair.overlap > 0
            ? this.clampCrossfadeBars(barX - pair.right.clip.start, pair.overlap)
            : 0,
      };
      return;
    }

    if (e.button !== 0 || e.shiftKey || this.editMode() === 'split') {
      if (this.editMode() === 'split') this.musicManager.splitClip(trackId, clip.id, barX);
      this.markDirty();
      return;
    }
    if (this.editMode() === 'duplicate') {
      this.musicManager.addClipToTrack(trackId, {
        ...clip,
        id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        start: clip.start + clip.length,
      });
      this.markDirty();
      return;
    }
    if (!['select', 'draw', 'trim', 'slip'].includes(this.editMode())) return;
    // A clip edge is a trim handle at any zoom: the pointer only has to land in
    // the last 8 px of the clip, so a recorded vocal can be trimmed without
    // switching tools first.
    const clipStart = clip.start || 0;
    const clipLength = clip.length || 4;
    const edgeZone = 8 / Math.max(1, this.barWidth());
    const nearStart = barX <= clipStart + edgeZone;
    const nearEnd = barX >= clipStart + clipLength - edgeZone;
    const mode = this.editMode() === 'trim'
      ? (barX < clipStart + clipLength / 2 ? 'trim-start' : 'trim-end')
      : this.editMode() === 'slip'
        ? 'slip'
        : nearStart
          ? 'trim-start'
          : nearEnd
            ? 'trim-end'
            : 'move';
    const target = e.currentTarget as HTMLElement | null;
    target?.setPointerCapture?.(e.pointerId);
    this.activeClipGesture = {
      pointerId: e.pointerId,
      clipId: clip.id,
      trackId,
      mode,
      startClientX: e.clientX,
      initialStart: clip.start,
      initialLength: clip.length,
      initialOffset: clip.offset ?? 0,
      changed: false,
    };
  }

  onGridPointerMove(e: PointerEvent): void {
    const gesture = this.activeClipGesture;
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    const delta = (e.clientX - gesture.startClientX) / Math.max(1, this.barWidth());
    const snapped = this.snapEnabled() ? Math.round(delta * 4) / 4 : delta;

    if (gesture.mode === 'crossfade') {
      const left = gesture.crossfadeLeftId
        ? this.findClipOwner(gesture.crossfadeLeftId)
        : null;
      const right = gesture.crossfadeRightId
        ? this.findClipOwner(gesture.crossfadeRightId)
        : null;
      if (!left || !right) return;
      if ((gesture.crossfadeInitialOverlap ?? 0) <= 0.001) {
        // Touching clips: drag left from the join to pull the later clip into
        // the earlier one. The overlap is the crossfade length.
        const limit = Math.min(left.clip.length, right.clip.length);
        const pulled = Math.max(0, -snapped);
        const overlap =
          pulled <= 0 ? 0 : this.clampCrossfadeBars(pulled, limit);
        if (Math.abs(overlap - (gesture.crossfadeFade ?? 0)) < 0.001) return;
        const rightStart = Math.max(
          0,
          (gesture.crossfadeRightStart ?? right.clip.start) - overlap,
        );
        this.musicManager.updateClip(right.track.id, right.clip.id, {
          start: rightStart,
        });
        this.writeCrossfade(left, right, overlap);
        gesture.crossfadeFade = overlap;
        gesture.changed = true;
        this.markDirty();
        return;
      }
      const pointerBar = (gesture.crossfadeBarAtDown ?? 0) + snapped;
      const fade = this.clampCrossfadeBars(
        pointerBar - right.clip.start,
        gesture.crossfadeOverlap ?? 0,
      );
      if (Math.abs(fade - (gesture.crossfadeFade ?? 0)) < 0.001) return;
      this.writeCrossfade(left, right, fade);
      gesture.crossfadeFade = fade;
      gesture.changed = true;
      this.markDirty();
      return;
    }

    const clip = this.findClipOwner(gesture.clipId)?.clip;
    if (!clip) return;
    const patch: Partial<StudioClip> = {};
    if (gesture.mode === 'move') {
      patch.start = Math.max(0, gesture.initialStart + snapped);
    } else if (gesture.mode === 'trim-start' || gesture.mode === 'trim-end') {
      // Content-aware: the read position follows a left-edge trim, and neither
      // edge may promise audio the clip's buffer does not hold.
      const secondsPerBar = this.secondsPerBarAtBar(gesture.initialStart);
      const trim = trimClipContent(
        {
          type: clip.type,
          start: gesture.initialStart,
          length: gesture.initialLength,
          offset: gesture.initialOffset,
          clipOriginSeconds: clip.clipOriginSeconds ?? 0,
          streamed: !!clip.clipStreamer,
          audioDurationSeconds: this.clipAudioDuration(clip),
          secondsPerBar,
        },
        gesture.mode === 'trim-start' ? 'start' : 'end',
        snapped,
      );
      if (!trim) return;
      Object.assign(patch, trim);
    } else if (clip.type === 'audio') {
      const secondsPerBar = this.secondsPerBarAtBar(clip.start);
      if (clip.clipStreamer) {
        patch.clipOriginSeconds = Math.max(0, (clip.clipOriginSeconds ?? 0) + snapped * secondsPerBar);
      } else {
        patch.offset = Math.max(0, gesture.initialOffset + snapped * secondsPerBar);
      }
    }
    this.ensureTimelineCovers(
      (patch.start ?? clip.start) + (patch.length ?? clip.length),
    );
    const changed = Object.entries(patch).some(([key, value]) => Math.abs(Number((clip as any)[key] ?? 0) - Number(value ?? 0)) > 0.001);
    if (!changed) return;
    this.musicManager.updateClip(gesture.trackId, gesture.clipId, patch);
    gesture.changed = true;
    this.markDirty();
  }

  /** Grow the timeline by whole bars so a song can run past the classic 64. */
  extendTimeline(bars = 16): void {
    this.extraTimelineBars.update(
      (current) => Math.max(current, this.totalBars()) + Math.max(1, Math.round(bars)),
    );
  }

  /** Make sure the timeline reaches `endBar` before a clip is placed there. */
  private ensureTimelineCovers(endBar: number): void {
    const needed =
      Math.ceil(endBar) + ArrangementViewComponent.TIMELINE_TAIL_BARS;
    if (needed > this.totalBars()) this.extraTimelineBars.set(needed);
  }

  onGridPointerUp(e: PointerEvent): void {
    const gesture = this.activeClipGesture;
    if (gesture?.pointerId !== e.pointerId) return;
    if (
      gesture.mode === 'crossfade' &&
      gesture.changed &&
      (gesture.crossfadeFade ?? 0) > 0
    ) {
      const left = gesture.crossfadeLeftId
        ? this.findClipOwner(gesture.crossfadeLeftId)
        : null;
      const right = gesture.crossfadeRightId
        ? this.findClipOwner(gesture.crossfadeRightId)
        : null;
      this.haptic.medium();
      this.snackbar.show(
        `🎚 Crossfade ${this.formatFade(gesture.crossfadeFade ?? 0)} · ${
          left?.clip.name || "clip"
        } → ${right?.clip.name || "clip"}`,
      );
    } else if (gesture.changed) {
      this.haptic.light();
    }
    this.activeClipGesture = null;
  }

  /** Lane click to create clips from WebGL */
  onLanePointerDownWorld(track: TrackModel, barX: number) {
    this.selectTrack(track.id);

    if (this.editMode() === 'crossfade') {
      this.snackbar.info(
        "Drag across two touching or overlapping audio clips on this track to draw a crossfade",
      );
      return;
    }

    if (this.editMode() === 'draw') {
      const bar = this.snapEnabled() ? Math.round(barX * 4) / 4 : barX;
      this.musicManager.addClipToTrack(track.id, {
        start: Math.max(0, bar),
        length: 4,
        type: track.type === 'midi' || track.type === 'drum' ? 'midi' : 'audio',
      });
      this.ensureTimelineCovers(bar + 4);
      this.haptic.light();
      this.markDirty();
      return;
    }

    if (this.activeTool() === "select") {
      let bar = barX;
      if (this.snapEnabled()) bar = Math.floor(bar * 4) / 4;

      this.musicManager.addClipToTrack(track.id, {
        start: bar,
        length: 4,
        type: track.type === "midi" || track.type === "drum" ? "midi" : "audio",
      });
      this.haptic.light();
      this.markDirty();
    }
  }

  // Legacy DOM lane handler (kept for backwards compat)
  onLanePointerDown(e: PointerEvent, _track: TrackModel) {
    // Deprecated — canvas handles this now
    this.onGridPointerDown(e);
  }

  // ── Existing methods (unchanged behavior) ────────────────

  /**
   * Record one marker, tempo or meter edit as a single undoable step.
   *
   * These maps sit outside MusicManager, so before this a tempo or meter change
   * vanished from history while a clip drag stayed undoable. A pointer drag
   * passes the same `mergeKey` on every move, so the whole gesture collapses to
   * one step whose undo rewinds to the pre-drag state.
   */
  private commitArrangementEdit<T>(
    name: string,
    before: T,
    after: T,
    restore: (state: T) => void,
    mergeKey?: string,
  ): void {
    const command = {
      name,
      execute: () => restore(after),
      undo: () => restore(before),
      ...(mergeKey ? { mergeKey } : {}),
    };
    if (mergeKey) this.history.coalesce(command);
    else this.history.execute(command);
  }

  addMarker(name: string) {
    const time = this.barPositionAtStep(this.musicManager.currentStep());
    const before = this.markerService.snapshot();
    this.markerService.add(name, time);
    this.commitArrangementEdit(
      `Add Marker · ${name}`,
      before,
      this.markerService.snapshot(),
      (state) => this.markerService.restore(state),
    );
  }

  removeMarker(id: string) {
    const before = this.markerService.snapshot();
    this.markerService.remove(id);
    this.commitArrangementEdit(
      "Remove Marker",
      before,
      this.markerService.snapshot(),
      (state) => this.markerService.restore(state),
    );
  }

  toggleAutomationView() {
    this.showAutomation.update((v) => !v);
    // The lane windows only exist once the section renders, so measure their
    // size difference from the grid after this change lands in the DOM.
    if (this.showAutomation()) {
      requestAnimationFrame(() => this.syncLaneTail());
    }
  }

  createGroup() {
    // addTrack() selects the track it returns, so the artist's selection has
    // to be captured first — reading it afterwards adopts the new group into
    // itself, which makes the group hide and become unreachable when folded.
    const selectedId = this.musicManager.selectedTrackId();
    const groupId = this.musicManager.addTrack("New Group", "none", "bus");
    if (!groupId) return;
    // A group with no members has nothing to fold, so "+ GROUP" adopts the
    // track the artist is working on instead of leaving an empty bus row that
    // can never be collapsed. The group row goes directly above its member,
    // because addTrack appends the new group to the end of the list.
    this.musicManager.tracks.update((tracks) => {
      const group = tracks.find((t) => t.id === groupId);
      const child = tracks.find((t) => t.id === selectedId);
      if (!group || !child || child.id === groupId || child.parentId) {
        return tracks;
      }
      const withoutGroup = tracks.filter((t) => t.id !== groupId);
      const index = withoutGroup.findIndex((t) => t.id === child.id);
      const adopted = withoutGroup.map((t) =>
        t.id === child.id ? { ...t, parentId: groupId } : t,
      );
      return [...adopted.slice(0, index), group, ...adopted.slice(index)];
    });
    this.markDirty();
  }

  /**
   * Ancestor ids of a row, nearest first. The walk stops as soon as it meets an
   * id it has already seen, so a self-parented row or a longer cycle from an
   * older project ends instead of looping. This is the single cycle guard that
   * both nesting computeds below rely on.
   */
  private ancestorIds(
    track: TrackModel,
    byId: Map<string, TrackModel>,
  ): string[] {
    const chain: string[] = [];
    const visited = new Set([track.id]);
    let parentId = track.parentId;
    while (parentId && !visited.has(parentId)) {
      chain.push(parentId);
      visited.add(parentId);
      parentId = byId.get(parentId)?.parentId;
    }
    return chain;
  }

  /**
   * Tracks the timeline draws: a collapsed group hides its members and
   * everything nested below them, so a row leaves when any ancestor along its
   * chain is collapsed — not only its direct parent.
   */
  readonly visibleTracks = computed(() => {
    const tracks = this.tracks();
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const collapsed = new Set(
      tracks.filter((t) => t.collapsed).map((t) => t.id),
    );
    return tracks.filter(
      (t) => !this.ancestorIds(t, byId).some((id) => collapsed.has(id)),
    );
  });

  /** Ids of the groups holding at least one track — the only rows with a caret. */
  readonly groupIds = computed(
    () =>
      new Set(
        this.tracks()
          .map((t) => t.parentId)
          .filter((id): id is string => !!id),
      ),
  );

  /**
   * How far each row sits inside the group that holds it, in nesting levels.
   * Capped at two: the header is only as wide as four 32px controls, so a
   * deeper indent would squeeze the track name out of the 149px column. A
   * self-parented row yields no ancestors under the guard, so it reads as
   * depth 0 and is not indented by its own id.
   */
  readonly trackDepths = computed(() => {
    const tracks = this.tracks();
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const depths = new Map<string, number>();
    for (const track of tracks) {
      depths.set(track.id, Math.min(this.ancestorIds(track, byId).length, 2));
    }
    return depths;
  });

  /** Left inset for a row's name line: 10px per level, capped at 20px. */
  trackIndent(trackId: string): number {
    return (this.trackDepths().get(trackId) ?? 0) * 10;
  }

  selectTrack(id: string) {
    this.musicManager.selectedTrackId.set(id);
  }

  isTrackSelected(id: string) {
    return this.musicManager.selectedTrackId() === id;
  }

  toggleMute(id: string, e: Event) {
    e.stopPropagation();
    this.musicManager.toggleMute(id);
  }

  toggleSolo(id: string, e: Event) {
    e.stopPropagation();
    this.musicManager.toggleSolo(id);
  }

  /**
   * Duplicate a whole track below itself. No confirmation is needed: unlike
   * removing a track this destroys nothing, and one Ctrl+Z takes the copy away.
   */
  duplicateTrack(id: string, e?: Event) {
    e?.stopPropagation();
    if (!this.musicManager.duplicateTrack(id)) return;
    this.haptic.light();
  }

  async removeTrack(id: string, e: Event) {
    e.stopPropagation();
    // In-app dialog rather than `window.confirm`: a native modal freezes the
    // WebView on Android, and where the host does not implement it, it returns
    // false — so this destructive action silently did nothing on those devices.
    const track = this.tracks().find((t) => t.id === id);
    const approved = await this.dialog.confirm({
      title: "Delete track",
      message: `Delete "${track?.name ?? "this track"}" and everything on it?`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (approved) this.musicManager.removeTrack(id);
  }

  toggleTakes(id: string, e: Event) {
    e.stopPropagation();
    this.musicManager.takesExpanded.update((v) => ({ ...v, [id]: !v[id] }));
  }

  /**
   * Sprint A3 — rows this track's expanded take lane shows: the max of the
   * legacy audio-clip take count and the TakeManagerService MIDI take count.
   */
  takeLaneRows(track: TrackModel): number {
    const clipTakes = track.clips?.[0]?.takes?.length ?? 0;
    const midiTakes = this.takeManager.getTakes(track.id)().length;
    return Math.max(clipTakes, midiTakes);
  }

  toggleSnap() {
    this.snapEnabled.update((v) => !v);
  }

  addTrack() {
    if (this.musicManager.addTrack("New Track", "grand-piano")) {
      this.markDirty();
    }
  }

  /**
   * Zoom level the pinch started from, used to convert the gesture service's
   * accumulated zoom into a delta on the timeline's own barWidth.
   */
  private pinchZoomRef = 1;

  onGridTouchStart(event: TouchEvent) {
    if (event.touches.length === 1) {
      const touch = event.touches[0];
      const content = this.verticalScroller();
      this.gridPan = content
        ? {
            startX: touch.clientX,
            startY: touch.clientY,
            startTop: content.scrollTop,
            startLeft: this.gridViewport?.nativeElement.scrollLeft ?? 0,
            vertical: false,
          }
        : null;
      return;
    }

    this.gridPan = null;
    if (event.touches.length === 2) {
      this.pinchZoomRef = this.enhancedGestures.zoomLevel();
      this.enhancedGestures.handlePinch(event);
    }
  }

  onGridTouchMove(event: TouchEvent) {
    if (event.touches.length === 1) {
      const pan = this.gridPan;
      const touch = event.touches[0];
      const content = this.verticalScroller();
      if (!pan || !content) return;

      const dy = pan.startY - touch.clientY;
      const dx = touch.clientX - pan.startX;
      // Commit to the dominant axis once, so a clip drag that starts with a
      // little vertical jitter is not turned into a scroll mid-gesture.
      if (!pan.vertical && Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) {
        pan.vertical = true;
        this.activeClipGesture = null;
      }
      if (!pan.vertical) {
        // The canvas owns its gestures (`touch-action: none`), otherwise the
        // browser claims a horizontal swipe for the scroller and cancels the
        // pointer, which killed a clip drag after its first move. With a clip
        // gesture live the drag keeps the gesture; a bare swipe pans the
        // timeline here instead.
        if (!this.activeClipGesture && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) {
          const viewport = this.gridViewport?.nativeElement;
          if (viewport) {
            viewport.scrollLeft = Math.max(0, pan.startLeft - dx);
            event.preventDefault();
          }
        }
        return;
      }

      content.scrollTop = pan.startTop + dy;
      event.preventDefault();
      return;
    }

    if (event.touches.length === 2) {
      event.preventDefault();
      this.enhancedGestures.handlePinch(event);
      // The gesture service tracked the pinch, but the timeline is laid out
      // from barWidth — so a pinch used to zoom nothing at all on touch
      // devices. Fold the accumulated pinch zoom into barWidth between the
      // same 40-600px clamps the wheel zoom uses.
      const zoom = this.enhancedGestures.zoomLevel();
      const ratio = this.pinchZoomRef > 0 ? zoom / this.pinchZoomRef : 1;
      if (ratio !== 1) {
        this.userZoomed = true;
        this.barWidth.update((v) =>
          Math.max(40, Math.min(600, Math.round(v * ratio))),
        );
        this.pinchZoomRef = zoom;
        this.markDirty();
      }
    }
  }

  /**
   * Releasing the fingers must clear the pinch reference span, otherwise the
   * next two-finger gesture is measured against the previous one's distance and
   * jumps on its first frame. The one-finger pan must also forget its origin,
   * or the next drag continues from the old touch position.
   */
  onGridTouchEnd() {
    this.gridPan = null;
    this.enhancedGestures.resetPinch();
    this.pinchZoomRef = this.enhancedGestures.zoomLevel();
  }

  /** Snapshot the selected clips onto the service clipboard. */
  copyClips(): void {
    const entries: ClipClipboardEntry[] = [];
    this.selectedClipIds().forEach((id) => {
      const found = this.findClipOwner(id);
      if (!found) return;
      const snapshot: Omit<StudioClip, "id"> & { id?: string } = {
        ...found.clip,
      };
      delete snapshot.id;
      entries.push({ clip: snapshot, sourceTrackId: found.track.id });
    });
    if (!this.musicManager.copyClips(entries)) return;
    this.haptic.light();
    this.snackbar.info(
      `Copied ${entries.length} clip${entries.length === 1 ? "" : "s"}`,
    );
    this.markDirty();
  }

  canPasteClips(): boolean {
    return this.musicManager.hasClipClipboard();
  }

  /** Paste onto the selected track, at the bar under the playhead. */
  pasteClips(): void {
    const trackId = this.musicManager.selectedTrackId();
    if (!trackId || !this.musicManager.hasClipClipboard()) return;
    const atBar = Math.max(0, this.barAtStep(this.musicManager.currentStep()));
    const pasted = this.musicManager.pasteClips(trackId, atBar);
    if (pasted.length === 0) return;
    // Leave the paste selected, like the piano roll does, so it can be dragged
    // straight into place.
    this.selectedClipIds.set(new Set(pasted));
    this.haptic.medium();
    this.snackbar.success(
      `Pasted ${pasted.length} clip${pasted.length === 1 ? "" : "s"}`,
    );
    this.markDirty();
  }

  /**
   * Clip-level keyboard editing. Duplicate falls back to the whole track when
   * no clip is selected, so one key covers whichever thing is pointed at.
   *
   * Guarded against text fields and modifier combos the shell owns; note that
   * the piano roll listens for Ctrl+D too, but only acts when it has a note
   * selection, so the two do not fire together in normal use.
   */
  /** Pointing at this view makes it the owner of the shared shortcuts. */
  @HostListener("pointerdown")
  onPointerActivity(): void {
    this.studioFocus.noteActivity("arrangement");
  }

  /**
   * Focus counts as pointing: a keyboard-only pass never fires pointerdown, so
   * without this the other view would keep the shortcut after tabbing in here.
   */
  @HostListener("focusin")
  onFocusActivity(): void {
    this.studioFocus.noteActivity("arrangement");
  }

  @HostListener("window:keydown", ["$event"])
  onArrangementKeydown(event: KeyboardEvent): void {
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
    if (!this.studioFocus.ownsShortcuts("arrangement")) return;
    if (key === "c") {
      if (this.selectedClipIds().size === 0) return;
      if (!claimKeyEvent(event)) return;
      event.preventDefault();
      this.copyClips();
      return;
    }
    if (key === "v") {
      if (!this.canPasteClips()) return;
      if (!claimKeyEvent(event)) return;
      event.preventDefault();
      this.pasteClips();
      return;
    }
    if (key === "d") {
      if (this.selectedClipIds().size > 0) {
        if (!claimKeyEvent(event)) return;
        event.preventDefault();
        this.duplicateSelected();
        return;
      }
      const trackId = this.musicManager.selectedTrackId();
      if (!trackId) return;
      if (!claimKeyEvent(event)) return;
      event.preventDefault();
      this.duplicateTrack(trackId);
    }
  }

  duplicateSelected() {
    const newSelection = new Set<string>();
    this.selectedClipIds().forEach((id) => {
      const found = this.findClipOwner(id);
      if (found) {
        const newId = "clip_" + Date.now() + Math.random();
        this.musicManager.addClipToTrack(found.track.id, {
          ...found.clip,
          id: newId,
          start: found.clip.start + found.clip.length,
        });
        newSelection.add(newId);
      }
    });
    this.selectedClipIds.set(newSelection);
    this.haptic.medium();
    this.markDirty();
  }

  canConsolidateSelection(): boolean {
    return this.getConsolidateSelection() !== null;
  }

  consolidateSelected() {
    const selection = this.getConsolidateSelection();
    if (!selection) {
      this.snackbar.info("Select 2+ clips on one track to glue");
      return;
    }

    const mergedClipId =
      this.musicManager.glueClips?.(selection.track.id, selection.clipIds) ??
      null;
    if (!mergedClipId) {
      this.snackbar.info(
        "Glue works on touching clips that share the same type/source",
      );
      return;
    }

    this.selectedClipIds.set(new Set([mergedClipId]));
    this.selectTrack(selection.track.id);
    this.haptic.medium();
    this.markDirty();
    this.snackbar.info(`Glued ${selection.clipIds.length} clips into 1`);
  }

  quantizeSelected(grid: number = 0.25) {
    let moved = 0;
    this.selectedClipIds().forEach((id) => {
      const found = this.findClipOwner(id);
      if (!found) return;
      const currentStart = found.clip.start || 0;
      const snappedStart = Math.round(currentStart / grid) * grid;
      if (Math.abs(snappedStart - currentStart) < 0.001) {
        return;
      }
      this.musicManager.updateClip?.(found.track.id, id, {
        start: snappedStart,
      });
      moved++;
    });

    if (moved === 0) {
      this.snackbar.info("Selected clips are already on the grid");
      return;
    }

    this.haptic.medium();
    this.markDirty();
    this.snackbar.info(
      `Quantized ${moved} clip${moved === 1 ? "" : "s"} to the grid`,
    );
  }

  clipLabel(track: StudioTrack, clip: StudioClip): string {
    return clip.name || track.name;
  }

  private findClipOwner(
    clipId: string,
  ): { track: TrackModel; clip: StudioClip } | null {
    for (const track of this.tracks()) {
      const clip = track.clips.find((c) => c.id === clipId);
      if (clip) return { track, clip };
    }
    return null;
  }

  private getConsolidateSelection(): {
    track: TrackModel;
    clipIds: string[];
  } | null {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length < 2) return null;

    const owners = ids
      .map((id) => this.findClipOwner(id))
      .filter(
        (owner): owner is { track: TrackModel; clip: StudioClip } =>
          owner !== null,
      );
    if (owners.length !== ids.length) return null;

    const track = owners[0].track;
    if (owners.some((owner) => owner.track.id !== track.id)) return null;
    return { track, clipIds: owners.map((owner) => owner.clip.id) };
  }

  findFirstSelectedTrack(): TrackModel | null {
    const ids = this.selectedClipIds();
    if (ids.size === 0) {
      const id = this.musicManager.selectedTrackId();
      return id ? (this.tracks().find((t) => t.id === id) ?? null) : null;
    }
    return this.findClipOwner(ids.values().next().value ?? "")?.track ?? null;
  }

  findFirstSelectedClip(): StudioClip | null {
    const ids = this.selectedClipIds();
    if (ids.size === 0) return null;
    return this.findClipOwner(ids.values().next().value ?? "")?.clip ?? null;
  }

  splitAtPlayhead() {
    const bar = this.barPositionAtStep(this.musicManager.currentStep());
    this.selectedClipIds().forEach((id) => {
      const found = this.findClipOwner(id);
      if (found) this.musicManager.splitClip(found.track.id, id, bar);
    });
    this.markDirty();
  }

  async bounceSelected() {
    const tid = this.musicManager.selectedTrackId();
    if (!tid) return;
    let result: Awaited<ReturnType<MusicManagerService["bounceTrack"]>>;
    try {
      result = await this.musicManager.bounceTrack(tid);
    } catch (err) {
      // A failed render must reach the artist, not reject into the void.
      this.logger.error("Track bounce failed", err);
      this.snackbar.show("🎚 Bounce failed — the track could not be rendered");
      return;
    }
    if (!result) {
      this.snackbar.show("🎚 Bounce failed — select a valid track");
      return;
    }
    const name =
      this.musicManager.selectedTrack?.()?.name ??
      this.tracks().find((t) => t.id === tid)?.name ??
      "track";
    // Hand the file off through our own handle on the rendered audio, so the
    // bounce result keeps the URL it exposes, and release ours once the browser
    // has taken the data.
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}-bounce.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.snackbar.show(`🎚 Bounced "${name}" → ${result.format}`);
  }

  // ── Phase F2: Clip Trim / Fade / Delete (pro audio editing) ──

  /** Fade presets offered by the cycle button (bars). 0 = no fade. */
  readonly FADE_PRESETS = [0, 0.5, 1, 2];

  /** Clip-gain presets in dB, cycled by the toolbar and Clip actions sheet. */
  readonly CLIP_GAIN_PRESETS_DB = [0, -3, -6, -12, 3, 6, 12];

  /**
   * Seconds in one bar at a bar position, following the meter map.
   *
   * A 3/4 or 6/8 bar is not four quarter notes. The engine's step helpers
   * resolve the meter at the bar's first step, so trims and slips keep the
   * sung audio aligned in every meter.
   */
  private secondsPerBarAtBar(bar: number): number {
    const engine = this.musicManager.engine;
    const safeBar = Number.isFinite(bar) ? Math.max(0, bar) : 0;
    const step = Math.max(0, engine.stepAtBar(safeBar));
    const stepsPerBar = Math.max(1, engine.stepsPerBarAt(step));
    // One step is a 16th note, so four steps make one quarter-note beat.
    return (stepsPerBar * (60 / Math.max(1, engine.tempo()))) / 4;
  }

  /**
   * Trim every selected clip by `deltaBars` on the given edge.
   *
   * Audio clips trim their *content*: the read position follows the left edge so
   * the sung audio stays where it was performed instead of sliding with the
   * clip. MIDI clips stay pure geometry. Clamped so a clip can never collapse
   * below a quarter bar, start before bar 0, or stretch past the audio it holds.
   */
  trimSelected(edge: "start" | "end", deltaBars: number): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length === 0) return;
    let changed = 0;
    ids.forEach((id) => {
      const found = this.findClipOwner(id);
      if (!found) return;
      const { track, clip } = found;
      const secondsPerBar = this.secondsPerBarAtBar(clip.start || 0);
      const patch = trimClipContent(
        {
          type: clip.type,
          start: clip.start || 0,
          length: clip.length || 4,
          offset: clip.offset ?? 0,
          clipOriginSeconds: clip.clipOriginSeconds ?? 0,
          streamed: !!clip.clipStreamer,
          audioDurationSeconds: this.clipAudioDuration(clip),
          secondsPerBar,
        },
        edge,
        deltaBars,
      );
      if (!patch) return;
      this.musicManager.updateClip(track.id, id, patch);
      changed++;
    });
    if (changed > 0) {
      this.haptic.light();
      this.markDirty();
      this.snackbar.show(
        `✂ Trimmed ${changed} clip${changed === 1 ? "" : "s"} ${
          edge === "start" ? "left" : "right"
        }`,
      );
    }
  }

  /**
   * Decoded length of a clip's audio, when the project still holds it.
   * `stemAudioCache` owns the PCM by clip/asset id; legacy clips carry it inline.
   */
  private clipAudioDuration(clip: StudioClip): number | undefined {
    const ref = (clip as any).audioRefId;
    const cached = ref ? this.musicManager.stemAudioCache?.get?.(ref) : null;
    const duration = cached?.duration ?? (clip as any).audioData?.duration;
    return typeof duration === "number" && Number.isFinite(duration) && duration > 0
      ? duration
      : undefined;
  }

  /**
   * Cycle the fade-in/fade-out length (in bars) on selected audio clips:
   * 0 → 0.5 → 1 → 2 → 0. MIDI clips are skipped with a hint.
   */
  cycleFade(side: "in" | "out"): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length === 0) return;
    let changed = 0;
    let skipped = 0;
    let nextVal = 0;
    ids.forEach((id) => {
      const found = this.findClipOwner(id);
      if (!found) return;
      const { track, clip } = found;
      if (clip.type !== "audio") {
        skipped++;
        return;
      }
      const current = side === "in" ? clip.fadeIn || 0 : clip.fadeOut || 0;
      const idx = this.FADE_PRESETS.indexOf(current);
      // Off-preset values (e.g. 0.3) advance to the first real preset instead
      // of silently resetting to 0.
      const next =
        idx === -1
          ? (this.FADE_PRESETS[1] ?? 0)
          : this.FADE_PRESETS[(idx + 1) % this.FADE_PRESETS.length];
      if (changed === 0) nextVal = next;
      this.musicManager.updateClip(track.id, id, {
        [side === "in" ? "fadeIn" : "fadeOut"]: next,
      });
      changed++;
    });
    if (changed > 0) {
      this.haptic.medium();
      this.markDirty();
      this.snackbar.show(
        `🎚 Fade-${side === "in" ? "in" : "out"} → ${this.formatFade(
          nextVal,
        )} on ${changed} clip${changed === 1 ? "" : "s"}`,
      );
    } else if (skipped > 0) {
      this.snackbar.info("Fades apply to audio clips only");
    }
  }

  /**
   * The best overlapping or touching audio partner for `clipId` on one track.
   *
   * The earlier clip is `left` and the later one is `right`; `overlap` is the
   * shared bar range, zero when the clips touch. The X-Fade tool and the toolbar
   * action both use this so one tap and one drag cannot disagree about which
   * pair is being edited.
   */
  private findCrossfadePair(trackId: string, clipId: string): {
    left: { track: TrackModel; clip: StudioClip };
    right: { track: TrackModel; clip: StudioClip };
    overlap: number;
  } | null {
    const track = this.tracks().find((candidate) => candidate.id === trackId);
    const clip = track?.clips.find((candidate) => candidate.id === clipId);
    if (!track || !clip || clip.type !== "audio") return null;

    let best: {
      left: { track: TrackModel; clip: StudioClip };
      right: { track: TrackModel; clip: StudioClip };
      overlap: number;
    } | null = null;
    for (const other of track.clips) {
      if (other.id === clip.id || other.type !== "audio") continue;
      const [left, right] =
        clip.start <= other.start ? [clip, other] : [other, clip];
      const overlap =
        Math.min(left.start + left.length, right.start + right.length) -
        right.start;
      if (overlap < -0.001 || (best && best.overlap >= overlap)) continue;
      best = {
        left: { track, clip: left },
        right: { track, clip: right },
        overlap: Math.max(0, overlap),
      };
    }
    return best;
  }

  /** Clamp a drawn crossfade to the actual overlap, snapped to ¼ bar. */
  private clampCrossfadeBars(bars: number, overlap: number): number {
    const limit = Math.max(0, overlap);
    if (limit <= 0) return 0;
    const snapped = this.snapEnabled() ? Math.round(bars * 4) / 4 : bars;
    return Math.max(Math.min(0.25, limit), Math.min(limit, snapped));
  }

  /** Write the same equal-power fade pair used by both crossfade gestures. */
  private writeCrossfade(
    left: { track: TrackModel; clip: StudioClip },
    right: { track: TrackModel; clip: StudioClip },
    fade: number,
  ): void {
    this.musicManager.updateClip(left.track.id, left.clip.id, {
      fadeOut: fade,
      fadeCurve: "equalPower",
    });
    this.musicManager.updateClip(right.track.id, right.clip.id, {
      fadeIn: fade,
      fadeCurve: "equalPower",
    });
  }

  /**
   * Crossfade exactly two overlapping audio clips on the same track.
   *
   * The overlap is the shared time range; the earlier clip fades out across
   * it and the later clip fades in, so the hand-off is equal-power at the
   * centre instead of a hard cut. Requires two audio clips; MIDI clips have
   * no waveform to cross.
   */
  crossfadeSelected(): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length !== 2) {
      this.snackbar.info("Select two overlapping audio clips to crossfade");
      return;
    }
    const first = this.findClipOwner(ids[0]);
    const second = this.findClipOwner(ids[1]);
    if (!first || !second || first.track.id !== second.track.id) {
      this.snackbar.info("Crossfade needs two clips on the same track");
      return;
    }
    if (first.clip.type !== "audio" || second.clip.type !== "audio") {
      this.snackbar.info("Crossfade applies to audio clips only");
      return;
    }

    const [left, right] =
      first.clip.start <= second.clip.start
        ? [first, second]
        : [second, first];
    const overlap =
      Math.min(
        left.clip.start + left.clip.length,
        right.clip.start + right.clip.length,
      ) - right.clip.start;
    if (overlap <= 0) {
      this.snackbar.info("Move the clips so they overlap, then crossfade");
      return;
    }

    this.writeCrossfade(left, right, overlap);
    this.haptic.medium();
    this.markDirty();
    this.snackbar.show(
      `🎚 Crossfade ${this.formatFade(overlap)} · ${left.clip.name || "clip"} → ${right.clip.name || "clip"}`,
    );
  }

  /** Fade value (bars) of the first selected clip, 0 when none. */
  firstSelectedFade(side: "in" | "out"): number {
    const clip = this.findFirstSelectedClip();
    if (!clip || clip.type !== "audio") return 0;
    return side === "in" ? clip.fadeIn || 0 : clip.fadeOut || 0;
  }

  /** Human label for a fade length in bars (0 = none). */
  formatFade(bars: number): string {
    if (!bars || bars <= 0) return "none";
    return bars === 0.5 ? "½ bar" : `${bars} bar${bars === 1 ? "" : "s"}`;
  }

  /** Clip-level gain of a clip in dB (undefined defaults to unity). */
  private clipGainDb(clip: StudioClip): number {
    const gain = Number(clip.clipGain ?? 1);
    if (!Number.isFinite(gain) || gain <= 0) return -120;
    return Math.round(20 * Math.log10(gain) * 10) / 10;
  }

  /** Format a dB value with a typographic minus and explicit plus sign. */
  formatClipGainDb(db: number): string {
    if (!Number.isFinite(db) || db <= -120) return "−∞ dB";
    if (Math.abs(db) < 0.05) return "0 dB";
    const rounded = Math.round(db);
    return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded)} dB`;
  }

  /** Gain readout for the selected clip; non-audio clips say so. */
  firstSelectedClipGainLabel(): string {
    const clip = this.findFirstSelectedClip();
    if (!clip || clip.type !== "audio") return "audio clips only";
    return this.formatClipGainDb(this.clipGainDb(clip));
  }

  /** True when the selected clip has non-unity clip gain. */
  firstSelectedClipGainActive(): boolean {
    const clip = this.findFirstSelectedClip();
    if (!clip || clip.type !== "audio") return false;
    const gain = Number(clip.clipGain ?? 1);
    return Number.isFinite(gain) && Math.abs(gain - 1) > 0.001;
  }

  /** True when the selected buffered audio clip is reversed. */
  firstSelectedClipReversed(): boolean {
    const clip = this.findFirstSelectedClip();
    return !!clip && clip.type === "audio" && clip.reversed === true;
  }

  /**
   * Cycle clip gain through the preset table on every selected audio clip.
   * The preset is chosen from the first selected audio clip so a multi-clip
   * selection stays in step. MIDI clips are skipped with a hint.
   */
  cycleClipGain(): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length === 0) return;
    const owners = ids
      .map((id) => this.findClipOwner(id))
      .filter(
        (owner): owner is { track: TrackModel; clip: StudioClip } =>
          owner !== null,
      );
    const firstAudio = owners.find((owner) => owner.clip.type === "audio");
    if (!firstAudio) {
      if (owners.length > 0) {
        this.snackbar.info("Clip gain applies to audio clips only");
      }
      return;
    }
    const currentDb = this.clipGainDb(firstAudio.clip);
    const index = this.CLIP_GAIN_PRESETS_DB.findIndex(
      (db) => Math.abs(db - currentDb) < 0.5,
    );
    const nextDb =
      index === -1
        ? this.CLIP_GAIN_PRESETS_DB[0]
        : this.CLIP_GAIN_PRESETS_DB[
            (index + 1) % this.CLIP_GAIN_PRESETS_DB.length
          ];
    const gain = Math.round(Math.pow(10, nextDb / 20) * 1000) / 1000;
    let changed = 0;
    owners.forEach(({ track, clip }) => {
      if (clip.type !== "audio") return;
      this.musicManager.updateClip(track.id, clip.id, { clipGain: gain });
      changed++;
    });
    if (changed > 0) {
      this.haptic.medium();
      this.markDirty();
      this.snackbar.show(
        `🎚 Clip gain → ${this.formatClipGainDb(nextDb)} on ${changed} clip${
          changed === 1 ? "" : "s"
        }`,
      );
    }
  }

  /**
   * Toggle clip reverse on every selected audio clip. Reversed clips play and
   * export backwards through the existing `reversed` clip field. Streamed
   * clips cannot be replayed backwards, so they are skipped with a hint.
   */
  toggleClipReverse(): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length === 0) return;
    const owners = ids
      .map((id) => this.findClipOwner(id))
      .filter(
        (owner): owner is { track: TrackModel; clip: StudioClip } =>
          owner !== null,
      );
    const firstAudio = owners.find((owner) => owner.clip.type === "audio");
    if (!firstAudio) {
      if (owners.length > 0) {
        this.snackbar.info("Reverse applies to audio clips only");
      }
      return;
    }
    const target = !firstAudio.clip.reversed;
    let changed = 0;
    let skipped = 0;
    owners.forEach(({ track, clip }) => {
      if (clip.type !== "audio" || clip.clipStreamer) {
        if (clip.clipStreamer) skipped++;
        return;
      }
      if ((clip.reversed === true) === target) return;
      this.musicManager.updateClip(track.id, clip.id, { reversed: target });
      changed++;
    });
    if (changed > 0) {
      this.haptic.medium();
      this.markDirty();
      this.snackbar.show(
        `↩ Reverse ${target ? "on" : "off"} · ${changed} clip${
          changed === 1 ? "" : "s"
        }`,
      );
    } else if (skipped > 0) {
      this.snackbar.info("Reverse applies to buffered audio clips only");
    }
  }

  /** Pin the current tempo at the playhead's bar from the arrangement lane. */
  addTempoHere(): void {
    const bar = this.barAtStep(this.musicManager.currentStep());
    this.addTempoMarkerAt(this.stepAtBar(bar), this.musicManager.engine.tempo());
  }

  private addTempoMarkerAt(step: number, bpm: number): void {
    const before = this.tempoMap.snapshot();
    const marker = this.tempoMap.addMarker(step, bpm);
    if (!marker) {
      // The map rejected the BPM, so nothing changed and nothing is recorded.
      this.snackbar.info("Tempo must be between 20 and 300 BPM");
      return;
    }
    this.commitArrangementEdit(
      `Add Tempo Change · ${marker.bpm} BPM`,
      before,
      this.tempoMap.snapshot(),
      (state) => this.tempoMap.restore(state),
    );
    this.haptic.light();
    this.snackbar.show(
      `⏱ Tempo ${marker.bpm} BPM pinned at bar ${this.barLabelForStep(marker.step)}`,
    );
  }

  /** Tap an empty part of the lane to add a tempo point at that bar. */
  onTempoLanePointerDown(event: PointerEvent): void {
    const target = event.target as Element | null;
    if (target?.closest?.(".arrangement-tempo-marker, button, input")) return;
    const lane = event.currentTarget as HTMLElement | null;
    const rect = lane?.getBoundingClientRect();
    if (!rect?.width) return;
    const totalSteps = Math.max(1, this.stepAtBar(this.totalBars()));
    const step = this.snapTempoStep(
      ((event.clientX - rect.left) / rect.width) * totalSteps,
    );
    const existing = this.tempoMap.markers().find((marker) => marker.step === step);
    if (existing) {
      this.seekToTempoMarker(existing.step);
      this.snackbar.info(
        `Tempo already pinned at bar ${this.barLabelForStep(existing.step)}`,
      );
      return;
    }
    this.addTempoMarkerAt(step, this.tempoMap.bpmAtStep(step));
  }

  /** Begin dragging a tempo point; horizontal movement retimes it. */
  startTempoDrag(event: PointerEvent, marker: TempoMarker): void {
    if (event.button > 0) return;
    const handle = event.currentTarget as HTMLElement | null;
    const lane = handle?.closest(".arrangement-tempo-track") as HTMLElement | null;
    const rect = lane?.getBoundingClientRect();
    if (!rect?.width) return;
    event.preventDefault();
    event.stopPropagation();
    handle?.setPointerCapture?.(event.pointerId);
    this.suppressTempoSeek = false;
    this.activeTempoDrag = {
      pointerId: event.pointerId,
      markerId: marker.id,
      startClientX: event.clientX,
      initialStep: marker.step,
      lastStep: marker.step,
      laneWidth: rect.width,
      moved: false,
    };
  }

  onTempoDragMove(event: PointerEvent): void {
    const drag = this.activeTempoDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const totalSteps = Math.max(1, this.stepAtBar(this.totalBars()));
    const step = this.snapTempoStep(
      drag.initialStep +
        ((event.clientX - drag.startClientX) / drag.laneWidth) * totalSteps,
    );
    if (step === drag.lastStep) return;
    if (!this.retimeTempoMarker(drag.markerId, step, true)) return;
    drag.lastStep = step;
    drag.moved = true;
  }

  onTempoDragEnd(event: PointerEvent): void {
    const drag = this.activeTempoDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const handle = event.currentTarget as HTMLElement | null;
    if (handle?.hasPointerCapture?.(drag.pointerId)) {
      handle.releasePointerCapture(drag.pointerId);
    }
    if (drag.moved) {
      const marker = this.tempoMap
        .markers()
        .find((candidate) => candidate.id === drag.markerId);
      if (marker) {
        this.haptic.light();
        this.snackbar.show(
          `⏱ Tempo ${marker.bpm} BPM moved to bar ${this.barLabelForStep(marker.step)}`,
        );
      }
      this.suppressTempoSeek = true;
    }
    this.activeTempoDrag = null;
  }

  /** Arrow keys retime a focused tempo point by one beat. */
  onTempoDragKey(event: KeyboardEvent, marker: TempoMarker): void {
    const delta =
      event.key === "ArrowLeft" ? -4 : event.key === "ArrowRight" ? 4 : 0;
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    if (!this.retimeTempoMarker(marker.id, this.snapTempoStep(marker.step + delta))) {
      return;
    }
    this.haptic.light();
    const moved = this.tempoMap
      .markers()
      .find((candidate) => candidate.id === marker.id);
    if (moved) {
      this.snackbar.info(
        `Tempo ${moved.bpm} BPM at bar ${this.barLabelForStep(moved.step)}`,
      );
    }
  }

  private retimeTempoMarker(id: string, step: number, quiet = false): boolean {
    const marker = this.tempoMap.markers().find((candidate) => candidate.id === id);
    if (!marker || marker.step === step) return false;
    if (
      this.tempoMap
        .markers()
        .some((candidate) => candidate.id !== id && candidate.step === step)
    ) {
      if (!quiet) this.snackbar.info("A tempo change already exists at that bar");
      return false;
    }
    const before = this.tempoMap.snapshot();
    this.tempoMap.updateMarker(id, { step });
    // A drag retimes on every pointer move; one merge key per marker keeps the
    // gesture to a single step, while arrow-key moves stay separate steps.
    this.commitArrangementEdit(
      `Move Tempo Change · ${marker.bpm} BPM`,
      before,
      this.tempoMap.snapshot(),
      (state) => this.tempoMap.restore(state),
      quiet ? `tempo-move:${id}` : undefined,
    );
    return true;
  }

  private snapTempoStep(step: number): number {
    const maxStep = Math.max(
      0,
      Math.max(1, this.stepAtBar(this.totalBars())) - 4,
    );
    return Math.max(0, Math.min(maxStep, Math.round(step / 4) * 4));
  }

  /** Commit a BPM typed directly on a timeline tempo point. */
  setTempoMarkerBpm(marker: TempoMarker, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (!input) return;
    const value = Number(input.value);
    if (!Number.isFinite(value) || value < 20 || value > 300) {
      input.value = String(marker.bpm);
      this.snackbar.info("Tempo must be between 20 and 300 BPM");
      return;
    }
    const bpm = Math.round(value * 10) / 10;
    const before = this.tempoMap.snapshot();
    this.tempoMap.updateMarker(marker.id, { bpm });
    // A BPM typed on a tempo point is a map edit like a retime or a curve
    // toggle, so it goes through the same snapshot/restore step.
    this.commitArrangementEdit(
      `Set Tempo Change · ${bpm} BPM`,
      before,
      this.tempoMap.snapshot(),
      (state) => this.tempoMap.restore(state),
    );
    this.haptic.light();
    this.snackbar.info(
      `Tempo ${bpm} BPM at bar ${this.barLabelForStep(marker.step)}`,
    );
  }

  removeTempoMarker(id: string, event: Event): void {
    event.stopPropagation();
    const before = this.tempoMap.snapshot();
    this.tempoMap.removeMarker(id);
    this.commitArrangementEdit(
      "Remove Tempo Change",
      before,
      this.tempoMap.snapshot(),
      (state) => this.tempoMap.restore(state),
    );
    this.haptic.light();
  }

  /** Toggle a marker between a hard tempo change and a continuous glide. */
  toggleTempoCurve(marker: { id: string; curve?: 'step' | 'ramp' }, event: Event): void {
    event.stopPropagation();
    const before = this.tempoMap.snapshot();
    this.tempoMap.toggleCurve(marker.id);
    this.commitArrangementEdit(
      marker.curve === 'ramp' ? "Set Tempo Step" : "Set Tempo Ramp",
      before,
      this.tempoMap.snapshot(),
      (state) => this.tempoMap.restore(state),
    );
    this.haptic.light();
    this.snackbar.info(
      marker.curve === 'ramp'
        ? 'Tempo change set to step'
        : 'Tempo automation ramp enabled',
    );
  }

  seekToTempoMarker(step: number): void {
    if (this.suppressTempoSeek) {
      this.suppressTempoSeek = false;
      return;
    }
    this.musicManager.engine.seekToStep(step);
  }

  /** Marker position as a percentage of the arrangement's visible bars. */
  tempoMarkerLeft(step: number): number {
    const totalSteps = Math.max(1, this.stepAtBar(this.totalBars()));
    return Math.max(0, Math.min(100, (step / totalSteps) * 100));
  }

  /** Vertical position of a tempo point, using the lane's current BPM range. */
  tempoMarkerTop(bpm: number): number {
    const { min, max } = this.tempoLaneRange();
    const ratio = max <= min ? 0.5 : (bpm - min) / (max - min);
    // Keep the point's whole control cluster inside the 92px lane: at 10–90%
    // the top and bottom markers were cut off by the window's overflow.
    return Math.max(22, Math.min(78, 100 - ratio * 100));
  }

  tempoLaneMin(): number {
    return Math.round(this.tempoLaneRange().min);
  }

  tempoLaneMax(): number {
    return Math.round(this.tempoLaneRange().max);
  }

  /** SVG path for the tempo envelope; ramps become diagonals, steps verticals. */
  tempoLanePath(): string {
    const totalSteps = Math.max(1, this.stepAtBar(this.totalBars()));
    const x = (step: number) =>
      Math.max(0, Math.min(100, (step / totalSteps) * 100)).toFixed(3);
    const y = (bpm: number) => this.tempoMarkerTop(bpm).toFixed(3);
    const markers = [...this.tempoMap.markers()].sort(
      (a, b) => a.step - b.step || a.bpm - b.bpm,
    );
    let current: { step: number; bpm: number; curve?: "step" | "ramp" } = {
      step: 0,
      bpm: this.tempoMap.bpmAtStep(0),
    };
    const first = markers[0];
    if (first && first.step <= 0) {
      current = { step: 0, bpm: first.bpm, curve: first.curve };
      markers.shift();
    }
    const commands = [`M 0 ${y(current.bpm)}`];
    for (const marker of markers) {
      if (current.curve === "ramp") {
        commands.push(`L ${x(marker.step)} ${y(marker.bpm)}`);
      } else {
        commands.push(
          `L ${x(marker.step)} ${y(current.bpm)}`,
          `L ${x(marker.step)} ${y(marker.bpm)}`,
        );
      }
      current = { step: marker.step, bpm: marker.bpm, curve: marker.curve };
    }
    commands.push(`L 100 ${y(current.bpm)}`);
    return commands.join(" ");
  }

  private tempoLaneRange(): { min: number; max: number } {
    const values = [
      this.tempoMap.bpmAtStep(0),
      ...this.tempoMap.markers().map((marker) => marker.bpm),
    ].filter((value) => Number.isFinite(value));
    let min = Math.min(...values, 120);
    let max = Math.max(...values, 120);
    if (max - min < 20) {
      min -= 10;
      max += 10;
    }
    const padding = Math.max(4, (max - min) * 0.1);
    min = Math.max(20, min - padding);
    max = Math.min(300, max + padding);
    if (max - min < 4) max = min + 4;
    return { min, max };
  }

  /** Pin the transport's current meter at the playhead's bar. */
  addMeterHere(): void {
    const bar = this.barAtStep(this.musicManager.currentStep());
    const signature = this.engine?.timeSignature?.() ?? { beats: 4, unit: 4 };
    this.addMeterMarkerAt(this.stepAtBar(bar), signature.beats, signature.unit);
  }

  private addMeterMarkerAt(step: number, beats: number, unit: number): void {
    const before = this.meterMap.snapshot();
    const marker = this.meterMap.addMarker(step, beats, unit);
    if (!marker) {
      this.snackbar.info("Choose a valid time signature");
      return;
    }
    this.commitArrangementEdit(
      `Add Meter Change · ${marker.beats}/${marker.unit}`,
      before,
      this.meterMap.snapshot(),
      (state) => this.meterMap.restore(state),
    );
    this.haptic.light();
    this.snackbar.show(
      `🎵 Meter ${marker.beats}/${marker.unit} pinned at bar ${this.meterBarOf(marker)}`,
    );
  }

  /** Tap an empty part of the meter lane to add a change at that bar. */
  onMeterLanePointerDown(event: PointerEvent): void {
    const target = event.target as Element | null;
    if (target?.closest?.(".arrangement-meter-marker, button, select, input")) {
      return;
    }
    const lane = event.currentTarget as HTMLElement | null;
    const rect = lane?.getBoundingClientRect();
    if (!rect?.width) return;
    const totalBars = Math.max(1, this.totalBars());
    const bar = Math.max(
      0,
      Math.min(
        totalBars - 1,
        Math.round(((event.clientX - rect.left) / rect.width) * totalBars),
      ),
    );
    const step = this.stepAtBar(bar);
    const existing = this.meterMap
      .markers()
      .find((marker) => marker.step === step);
    if (existing) {
      this.seekToMeterMarker(existing.step);
      this.snackbar.info(
        `Meter change already pinned at bar ${this.meterBarOf(existing)}`,
      );
      return;
    }
    const signature = this.engine?.timeSignature?.() ?? { beats: 4, unit: 4 };
    this.addMeterMarkerAt(step, signature.beats, signature.unit);
  }

  startMeterDrag(event: PointerEvent, marker: MeterMarker): void {
    if (event.button > 0) return;
    const handle = event.currentTarget as HTMLElement | null;
    const lane = handle?.closest(".arrangement-meter-track") as HTMLElement | null;
    const rect = lane?.getBoundingClientRect();
    if (!rect?.width) return;
    event.preventDefault();
    event.stopPropagation();
    handle?.setPointerCapture?.(event.pointerId);
    this.suppressMeterSeek = false;
    this.activeMeterDrag = {
      pointerId: event.pointerId,
      markerId: marker.id,
      startClientX: event.clientX,
      initialBar: this.barAtStep(marker.step),
      lastBar: this.barAtStep(marker.step),
      laneWidth: rect.width,
      moved: false,
    };
  }

  onMeterDragMove(event: PointerEvent): void {
    const drag = this.activeMeterDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const totalBars = Math.max(1, this.totalBars());
    const bar = Math.max(
      0,
      Math.min(
        totalBars - 1,
        Math.round(
          drag.initialBar +
            ((event.clientX - drag.startClientX) / drag.laneWidth) * totalBars,
        ),
      ),
    );
    if (bar === drag.lastBar) return;
    const step = this.stepAtBar(bar);
    if (!this.retimeMeterMarker(drag.markerId, step, true)) return;
    drag.lastBar = bar;
    drag.moved = true;
  }

  onMeterDragEnd(event: PointerEvent): void {
    const drag = this.activeMeterDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const handle = event.currentTarget as HTMLElement | null;
    if (handle?.hasPointerCapture?.(drag.pointerId)) {
      handle.releasePointerCapture(drag.pointerId);
    }
    if (drag.moved) {
      const marker = this.meterMap
        .markers()
        .find((candidate) => candidate.id === drag.markerId);
      if (marker) {
        this.haptic.light();
        this.snackbar.show(
          `🎵 Meter ${marker.beats}/${marker.unit} moved to bar ${this.meterBarOf(marker)}`,
        );
      }
      this.suppressMeterSeek = true;
    }
    this.activeMeterDrag = null;
  }

  /** Arrow keys move a meter point by one visual bar. */
  onMeterDragKey(event: KeyboardEvent, marker: MeterMarker): void {
    const delta =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const targetBar = Math.max(
      0,
      Math.min(
        Math.max(1, this.totalBars()) - 1,
        this.barAtStep(marker.step) + delta,
      ),
    );
    if (!this.retimeMeterMarker(marker.id, this.stepAtBar(targetBar))) {
      return;
    }
    this.haptic.light();
    const moved = this.meterMap
      .markers()
      .find((candidate) => candidate.id === marker.id);
    if (moved) {
      this.snackbar.info(
        `Meter ${moved.beats}/${moved.unit} at bar ${this.meterBarOf(moved)}`,
      );
    }
  }

  private retimeMeterMarker(id: string, step: number, quiet = false): boolean {
    const marker = this.meterMap.markers().find((candidate) => candidate.id === id);
    if (!marker || marker.step === step) return false;
    if (
      this.meterMap
        .markers()
        .some((candidate) => candidate.id !== id && candidate.step === step)
    ) {
      if (!quiet) this.snackbar.info("A meter change already exists at that bar");
      return false;
    }
    const before = this.meterMap.snapshot();
    this.meterMap.updateMarker(id, { step });
    // Dragging retimes on every move; the merge key folds it into one step.
    this.commitArrangementEdit(
      `Move Meter Change · ${marker.beats}/${marker.unit}`,
      before,
      this.meterMap.snapshot(),
      (state) => this.meterMap.restore(state),
      quiet ? `meter-move:${id}` : undefined,
    );
    return true;
  }

  setMeterMarkerSignature(marker: MeterMarker, event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (!select) return;
    const [beats, unit] = select.value.split("/").map(Number);
    if (!Number.isFinite(beats) || !Number.isFinite(unit)) {
      select.value = this.meterMarkerLabel(marker);
      return;
    }
    const before = this.meterMap.snapshot();
    this.meterMap.updateMarker(marker.id, { beats, unit });
    this.commitArrangementEdit(
      `Set Meter · ${beats}/${unit}`,
      before,
      this.meterMap.snapshot(),
      (state) => this.meterMap.restore(state),
    );
    this.haptic.light();
    this.snackbar.info(
      `Meter ${beats}/${unit} at bar ${this.meterBarOf(marker)}`,
    );
  }

  removeMeterMarker(id: string, event: Event): void {
    event.stopPropagation();
    const before = this.meterMap.snapshot();
    this.meterMap.removeMarker(id);
    this.commitArrangementEdit(
      "Remove Meter Change",
      before,
      this.meterMap.snapshot(),
      (state) => this.meterMap.restore(state),
    );
    this.haptic.light();
  }

  seekToMeterMarker(step: number): void {
    if (this.suppressMeterSeek) {
      this.suppressMeterSeek = false;
      return;
    }
    this.musicManager.engine.seekToStep(step);
  }

  meterMarkerLabel(marker: MeterMarker): string {
    return `${marker.beats}/${marker.unit}`;
  }

  /** Used by the meter ruler in the template. */
  meterBarOf(marker: MeterMarker): number {
    return this.barAtStep(marker.step) + 1;
  }

  /** Meter-point position as a percentage of the visible bar grid. */
  meterMarkerLeft(step: number): number {
    const bars = Math.max(1, this.totalBars());
    return Math.max(
      0,
      Math.min(100, (this.barPositionAtStep(step) / bars) * 100),
    );
  }

  /** Delete all selected clips (history-aware). */
  deleteSelected(): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length === 0) return;
    let removed = 0;
    ids.forEach((id) => {
      const found = this.findClipOwner(id);
      if (!found) return;
      this.musicManager.removeClip(found.track.id, id);
      removed++;
    });
    this.selectedClipIds.set(new Set());
    if (removed > 0) {
      this.haptic.medium();
      this.markDirty();
      this.snackbar.show(
        `🗑 Deleted ${removed} clip${removed === 1 ? "" : "s"}`,
      );
    }
  }

  /**
   * Ripple delete: remove the selected clips and close the time range they
   * occupied on every affected track, pulling later clips left so the edit
   * does not leave a silent hole. Clips that merely start inside the range
   * but were not selected are moved to its head, never deleted silently.
   */
  deleteSelectedRippled(): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length === 0) return;

    const spans = new Map<string, { start: number; end: number }>();
    const removed = new Set<string>();
    ids.forEach((id) => {
      const found = this.findClipOwner(id);
      if (!found) return;
      const start = Number(found.clip.start ?? 0);
      const end = start + Math.max(0, Number(found.clip.length ?? 0));
      const span = spans.get(found.track.id);
      spans.set(found.track.id, {
        start: span ? Math.min(span.start, start) : start,
        end: span ? Math.max(span.end, end) : end,
      });
      removed.add(id);
    });
    if (removed.size === 0) return;

    removed.forEach((id) => {
      const found = this.findClipOwner(id);
      if (found) this.musicManager.removeClip(found.track.id, id);
    });

    let moved = 0;
    spans.forEach((span, trackId) => {
      const width = Math.max(0, span.end - span.start);
      if (width <= 0) return;
      const track = this.tracks().find((candidate) => candidate.id === trackId);
      (track?.clips ?? []).forEach((clip) => {
        if (removed.has(clip.id)) return;
        const start = Number(clip.start ?? 0);
        if (start < span.start) return;
        const next = Math.max(span.start, start - width);
        if (next === start) return;
        this.musicManager.updateClip(trackId, clip.id, { start: next });
        moved++;
      });
    });

    this.selectedClipIds.set(new Set());
    this.haptic.medium();
    this.markDirty();
    this.snackbar.show(
      `↩ Ripple deleted ${removed.size} clip${removed.size === 1 ? "" : "s"}` +
        (moved > 0 ? ` · moved ${moved}` : ""),
    );
  }

  /**
   * Insert-time range edit: the selected clips mark a time span, and the same
   * span of blank time is inserted at its start across every track. Later
   * clips shift right and clips crossing the insertion point split in place.
   */
  insertTimeAtSelection(): void {
    const ids = Array.from(this.selectedClipIds());
    if (ids.length === 0) {
      this.snackbar.info("Select a clip to mark the time range to insert");
      return;
    }
    let start = Infinity;
    let end = -Infinity;
    ids.forEach((id) => {
      const found = this.findClipOwner(id);
      if (!found) return;
      const clipStart = Number(found.clip.start ?? 0);
      const clipEnd = clipStart + Math.max(0, Number(found.clip.length ?? 0));
      start = Math.min(start, clipStart);
      end = Math.max(end, clipEnd);
    });
    const width = end - start;
    if (!Number.isFinite(width) || width <= 0) {
      this.snackbar.info("Select a clip with length to mark the range");
      return;
    }
    const moved = this.musicManager.insertTimeRange(start, width);
    if (moved <= 0) {
      this.snackbar.info("No clips to move at the selected time");
      return;
    }
    const widthLabel =
      Number.isInteger(width) ? `${width}` : width.toFixed(2).replace(/\.?0+$/, "");
    this.haptic.medium();
    this.markDirty();
    this.snackbar.show(
      `↪ Inserted ${widthLabel} bar${width === 1 ? "" : "s"} · moved ${moved} clip${
        moved === 1 ? "" : "s"
      }`,
    );
  }

  // ── Pattern-per-clip editing ─────────────────────────────────────

  /** A MIDI/drum clip can reference a pattern; audio clips cannot. */
  selectedClipIsPatternable(): boolean {
    const clip = this.findFirstSelectedClip();
    return !!clip && clip.type !== "audio";
  }

  /** Pattern slot id the selected clip references (null = live pattern). */
  selectedClipPatternId(): string | null {
    const clip = this.findFirstSelectedClip();
    return clip?.patternSlotId ?? null;
  }

  /**
   * Options for the clip's pattern select: the track's slots plus a leading
   * "live pattern" entry for clips that follow the working pattern.
   */
  patternOptionsForSelectedClip(): { id: string; label: string }[] {
    const track = this.findFirstSelectedTrack();
    const options: { id: string; label: string }[] = [
      { id: "", label: "◆ Live pattern" },
    ];
    (track?.patternSlots ?? []).forEach((slot) => {
      options.push({ id: slot.id, label: slot.name });
    });
    return options;
  }

  /** Human label for a pattern slot id (used in tooltips). */
  patternSlotLabel(slotId: string | null): string | null {
    if (!slotId) return null;
    const track = this.findFirstSelectedTrack();
    return track?.patternSlots?.find((s) => s.id === slotId)?.name ?? slotId;
  }

  /** Re-point the selected clip at another pattern (empty = live). */
  onSelectedClipPatternChange(slotId: string): void {
    const track = this.findFirstSelectedTrack();
    const clip = this.findFirstSelectedClip();
    if (!track || !clip) return;
    this.musicManager.setClipPattern(
      track.id,
      clip.id,
      slotId === "" ? null : slotId,
    );
    this.haptic.light();
    this.markDirty();
  }

  /**
   * Capture the track's CURRENT pattern into a fresh slot and point the
   * selected clip at it — the FL-style "paint variations along the song"
   * loop: edit pattern → capture → draw clip → edit again.
   */
  newPatternFromSelection(): void {
    const track = this.findFirstSelectedTrack();
    if (!track) {
      this.snackbar.info("Select a clip first");
      return;
    }
    const slotId = this.musicManager.createPatternSlot(track.id);
    if (!slotId) return;
    const clip = this.findFirstSelectedClip();
    if (clip && clip.type !== "audio") {
      this.musicManager.setClipPattern(track.id, clip.id, slotId);
    }
    this.haptic.medium();
    this.markDirty();
    this.snackbar.show(
      `🎼 Pattern captured · new slot selected on "${track.name}"`,
    );
  }

  crossLinkToPianoRoll(track: TrackModel, clip: StudioClip) {
    this.selectTrack(track.id);
    const selectedIds = new Set(this.selectedClipIds());
    selectedIds.add(clip.id);
    this.selectedClipIds.set(selectedIds);
    const startStep = this.stepAtBar(Math.max(0, clip.start || 0));
    const endStep = Math.max(
      startStep + 1,
      this.stepAtBar((clip.start || 0) + (clip.length || 4)),
    );
    this.musicManager.requestCrossLink({
      view: "piano-roll",
      trackId: track.id,
      noteRange: { startStep, endStep },
      label: clip.name || track.name,
    });
    this.haptic.medium();
  }

  isClipCrosslinked(track: TrackModel, clip: StudioClip): boolean {
    const req = this.musicManager.crossLinkRequest();
    if (!req || req.trackId !== track.id) return false;
    if (!req.noteRange) return false;
    const startStep = this.stepAtBar(clip.start || 0);
    const endStep = this.stepAtBar((clip.start || 0) + (clip.length || 4));
    return (
      startStep <= req.noteRange.endStep && endStep >= req.noteRange.startStep
    );
  }

  aiVariation() {
    this.haptic.impact("heavy");
    const track = this.tracks().find(
      (t) => t.id === this.musicManager.selectedTrackId(),
    );
    if (track && track.notes.length > 0) {
      this.musicManager.humanizeTrack(track.id);
      this.musicManager.addAutomationLane(track.id, "cutoff");
    }
  }

  aiSuggestArrangement() {
    this.haptic.impact("heavy");
    this.duplicateSelected();
    if (this.musicManager.addTrack("AI Pad", "glass-pad", "midi")) {
      this.markDirty();
    }
  }

  aiMixTransition() {
    this.haptic.impact("heavy");
    const tid = this.musicManager.selectedTrackId();
    if (tid) {
      this.musicManager.updateVolume(tid, 0);
      setTimeout(() => this.musicManager.updateVolume(tid, 0.8), 2000);
    }
  }

  toggleAutomation() {
    this.haptic.medium();
    const armed = !this.automation.writeEnabled();
    this.automation.setWriteEnabled(armed);
    if (armed) {
      const track = this.tracks().find(
        (t) => t.id === this.musicManager.selectedTrackId(),
      );
      this.snackbar.info(
        `Automation write armed${track ? " · " + track.name : ""} — move a fader or pan while the song plays`,
      );
    } else {
      this.snackbar.info("Automation write off — curves play back as drawn");
    }
  }

  setAutomationMode(mode: "touch" | "latch") {
    this.automation.setWriteMode(mode);
    this.haptic.light();
    this.snackbar.info(
      mode === "touch"
        ? "Automation write: touch — release to stop writing"
        : "Automation write: latch — the last value keeps writing",
    );
  }

  setAutomationSmoothing(event: Event) {
    const percent = Number((event.target as HTMLInputElement).value);
    this.automation.setWriteSmoothing(percent / 100);
  }

  /**
   * Fold or unfold a group. Only the group's own flag changes: the template
   * hides children from their parent's `collapsed`, so rewriting each child's
   * flag would clobber the state a child group needs for its own subtree. The
   * caret sits inside the header's click target, so the event is swallowed to
   * keep the toggle from also selecting the row.
   */
  toggleGroup(trackId: string, event?: Event): void {
    event?.stopPropagation();
    const group = this.tracks().find((t) => t.id === trackId);
    if (!group) return;
    const collapsed = !group.collapsed;
    this.musicManager.tracks.update((tracks) =>
      tracks.map((t) => (t.id === trackId ? { ...t, collapsed } : t)),
    );
    this.markDirty();
  }

  // ── Stem Splitter ────────────────────────────────────────

  openStemSplit(): void {
    this.stopStemAudition();
    this.stemOpen.set(true);
    this.stemProgress.set(0);
    this.stemStems.set(null);
    this.stemSourceBlob.set(null);
    this.stemFileName.set(null);
    this.stemStage.set(null);
    this.stemError.set(null);
    this.stemCached.set(false);
    this.stemActiveKey = null;
    void this.refreshSavedSplits();
    const recent = this.stemCache.mostRecent;
    if (recent) {
      this.restoreCachedStems(recent);
      return;
    }
    void this.restorePersistedStems();
  }

  closeStemSplit(): void {
    if (this.stemBusy()) this.abortStemWork();
    this.stopStemAudition();
    this.stemOpen.set(false);
  }

  /** Stop the active split and leave the dialog open for another file. */
  cancelStemSplit(): void {
    if (!this.stemBusy()) return;
    this.abortStemWork();
    this.stemFileName.set(null);
    this.stemError.set(null);
    this.snackbar.show("🎚 Stem Split cancelled");
  }

  private abortStemWork(): void {
    ++this.stemFileToken;
    this.stemAbort?.abort();
    this.stemAbort = null;
    this.stemBusy.set(false);
    this.stemProgress.set(0);
    this.stemStage.set(null);
  }

  /** Saved stems survive a reload; restore them the first time the modal opens. */
  private async restorePersistedStems(): Promise<void> {
    const token = ++this.stemRestoreToken;
    this.stemBusy.set(true);
    this.stemStage.set("Checking saved stems");
    try {
      const entry = await this.stemCache.loadMostRecent();
      if (
        token !== this.stemRestoreToken ||
        !this.stemOpen() ||
        this.stemStems()
      ) {
        return;
      }
      if (!entry) return;
      this.restoreCachedStems(entry);
      this.snackbar.show("🎚 Stem Split · restored saved split");
    } finally {
      if (token === this.stemRestoreToken) {
        this.stemBusy.set(false);
        if (!this.stemStems()) {
          this.stemProgress.set(0);
          this.stemStage.set(null);
        }
      }
    }
  }

  private async refreshSavedSplits(): Promise<void> {
    this.stemSaved.set(await this.stemCache.savedSplits());
  }

  stemSizeLabel(bytes: number): string {
    if (bytes < 1024 * 1024) {
      return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }
    const megabytes = bytes / (1024 * 1024);
    return `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
  }

  stemAgeLabel(lastUsed: number): string {
    const minutes = Math.max(0, Math.round((Date.now() - lastUsed) / 60000));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    return `${Math.round(hours / 24)} d ago`;
  }

  /** Load a saved split; `play` also starts its instrumental preview. */
  async loadSavedSplit(
    saved: StemCacheSummary,
    play = false,
  ): Promise<void> {
    const token = ++this.stemRestoreToken;
    this.stemBusy.set(true);
    this.stemStage.set("Loading saved stems");
    try {
      const entry = await this.stemCache.load(saved.key);
      if (token !== this.stemRestoreToken) return;
      if (!entry) {
        this.snackbar.show("🎚 Saved stems could not be opened");
        await this.refreshSavedSplits();
        return;
      }
      this.stopStemAudition();
      this.restoreCachedStems(entry);
      if (play) this.toggleStemAudition("instrumental");
      this.snackbar.show(`🎚 ${saved.fileName} · saved stems loaded`);
    } finally {
      if (token === this.stemRestoreToken) this.stemBusy.set(false);
    }
  }

  playSavedSplit(saved: StemCacheSummary): void {
    void this.loadSavedSplit(saved, true);
  }

  async deleteSavedSplit(saved: StemCacheSummary): Promise<void> {
    await this.stemCache.forget(saved.key);
    if (this.stemActiveKey === saved.key) this.clearStemDisplay();
    await this.refreshSavedSplits();
    this.snackbar.show(`🎚 Removed saved stems for ${saved.fileName}`);
  }

  async clearSavedSplits(): Promise<void> {
    const saved = this.stemSaved();
    if (!saved.length) return;
    const approved = await this.dialog.confirm({
      title: "Clear saved stems",
      message:
        `Delete ${saved.length} saved split${saved.length === 1 ? "" : "s"}? ` +
        "You can undo for a few seconds.",
      confirmLabel: "Clear",
      tone: "danger",
    });
    if (!approved) return;
    this.clearStemDisplay();
    this.stemSaved.set([]);
    this.snackbar.show({
      message: "🎚 Saved stems cleared",
      action: "Undo",
      duration: 6000,
      // Start the undo window only once the toast is on screen, so a queued
      // toast cannot eat into the six seconds the button needs.
      onShown: () => this.stemCache.scheduleClearSaved(6000),
      onAction: () => {
        if (!this.stemCache.cancelScheduledClearSaved()) return;
        this.stemSaved.set(saved);
        void this.refreshSavedSplits();
      },
    });
  }

  private clearStemDisplay(): void {
    ++this.stemRestoreToken;
    this.stopStemAudition();
    this.stemStems.set(null);
    this.stemSourceBlob.set(null);
    this.stemFileName.set(null);
    this.stemProgress.set(0);
    this.stemStage.set(null);
    this.stemError.set(null);
    this.stemCached.set(false);
    this.stemBusy.set(false);
    this.stemActiveKey = null;
  }

  async onStemFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.stemAbort?.abort();
    const controller = new AbortController();
    this.stemAbort = controller;
    const signal = controller.signal;
    const token = ++this.stemFileToken;
    const sourceMime = file.type || "audio/wav";
    this.stopStemAudition();
    this.stemStems.set(null);
    this.stemSourceBlob.set(null);
    this.stemCached.set(false);
    this.stemError.set(null);
    this.stemBusy.set(true);
    this.stemStage.set("Checking saved stems");
    this.stemProgress.set(0);
    try {
      const sourceBytes = await file.arrayBuffer();
      if (token !== this.stemFileToken) return;
      const cacheKey = await this.stemCache.keyFor(file, sourceBytes);
      if (token !== this.stemFileToken) return;
      let cached = this.stemCache.take(cacheKey);
      if (!cached) {
        cached = await this.stemCache.load(cacheKey);
        if (token !== this.stemFileToken) return;
      }
      if (cached) {
        this.stopStemAudition();
        this.restoreCachedStems(cached);
        this.snackbar.show(
          "🎚 Stem Split · " + file.name + " restored from cache",
        );
        input.value = "";
        return;
      }
      this.stemFileName.set(file.name);
      this.stemProgress.set(15);
      this.stemStage.set("Spectral decomposition");
      this.snackbar.show("🎚 Stem Split · analysing " + file.name);
      let encoded: CachedStems;
      // Readable files stream through bounded chunks and WAV writers. Formats
      // no bounded reader opens keep the decode + separate fallback below.
      const upload = new Blob([sourceBytes], { type: sourceMime });
      const bounded = await splitBlobToEncodedStems(
        upload,
        (update) => {
          if (token !== this.stemFileToken) return;
          this.stemStage.set(update.label);
          this.stemProgress.set(10 + Math.round(update.progress * 0.85));
        },
        signal,
      );
      if (token !== this.stemFileToken) return;
      if (bounded) {
        encoded = bounded;
      } else {
        // Keep the original bytes before decodeAudioData detaches its input.
        const fileBytes = sourceBytes.slice(0);
        const ctx = this.musicManager.engine.ctx;
        // Full PCM is needed only for unreadable formats; it never enters
        // cache state.
        const audioBuffer = await ctx.decodeAudioData(fileBytes);
        if (token !== this.stemFileToken) return;
        this.stemProgress.set(45);
        this.snackbar.show("🎚 Stem Split · spectral decomposition");
        const stems = await this.stemSvc.separate(audioBuffer, (update) => {
          if (token !== this.stemFileToken) return;
          this.stemStage.set(update.label);
          this.stemProgress.set(10 + Math.round(update.progress * 0.85));
        });
        if (token !== this.stemFileToken) return;
        // Encode the five buffers once; only WAV blobs stay in state and cache.
        encoded = this.stemCache.encodeStems(stems);
      }
      if (token !== this.stemFileToken) return;
      this.stemSourceBlob.set(new Blob([sourceBytes], { type: sourceMime }));
      this.stemStems.set(encoded);
      this.stemActiveKey = cacheKey;
      void this.stemCache
        .rememberEncoded(cacheKey, file.name, sourceBytes, encoded, sourceMime)
        .then(() => this.refreshSavedSplits());
      this.stemProgress.set(100);
      this.stemStage.set("Stems Ready");
      this.snackbar.show(
        `🎚 Stem Split · ${Object.keys(encoded).length} stems ready`,
      );
    } catch (err: any) {
      if (err?.name === "AbortError" || token !== this.stemFileToken) return;
      console.error("Stem split failed", err);
      const message = err?.message ?? "unknown";
      this.stemProgress.set(0);
      this.stemStage.set(null);
      this.stemError.set("Stem split failed: " + message);
      this.snackbar.show("🎚 Stem Split failed: " + message);
    } finally {
      if (token === this.stemFileToken) {
        this.stemBusy.set(false);
        if (this.stemAbort === controller) this.stemAbort = null;
      }
      input.value = "";
    }
  }

  /** A/B the upload against a single stem without touching the track list. */
  toggleStemAudition(key: string): void {
    if (this.stemAudition() === key) {
      this.stopStemAudition();
      return;
    }
    this.stopStemAudition();
    if (key === "original") {
      this.playStemBlob(
        this.stemSourceBlob(),
        "original",
        "original audio",
      );
      return;
    }
    const stem = this.cachedStem(key);
    if (!stem) {
      this.snackbar.show("🎚 Preview unavailable — stem audio is not ready");
      return;
    }
    this.playStemBlob(
      new Blob([stem.wav], { type: "audio/wav" }),
      key as StemAuditionKey,
      "stem audio",
    );
  }

  /** Play a source or stem WAV straight from its blob; no decoded buffer. */
  private playStemBlob(
    blob: Blob | null,
    key: StemAuditionKey,
    label: string,
  ): void {
    const urlApi = typeof URL !== "undefined" ? URL : null;
    if (
      !blob ||
      typeof Audio === "undefined" ||
      typeof urlApi?.createObjectURL !== "function"
    ) {
      this.snackbar.show(`🎚 Preview unavailable — ${label} is not ready`);
      return;
    }
    const url = urlApi.createObjectURL(blob);
    const audio = new Audio(url);
    audio.preload = "auto";
    audio.onended = () => {
      if (this.auditionAudio !== audio) return;
      this.stopStemAudition();
    };
    audio.onerror = () => {
      if (this.auditionAudio !== audio) return;
      this.stopStemAudition();
    };
    this.auditionUrl = url;
    this.auditionAudio = audio;
    this.stemAudition.set(key);
    const started = audio.play();
    if (started && typeof started.catch === "function") {
      void started.catch(() => {
        if (this.auditionAudio === audio) this.stopStemAudition();
      });
    }
    this.haptic.light();
  }

  stopStemAudition(): void {
    const source = this.auditionSource;
    const audio = this.auditionAudio;
    const url = this.auditionUrl;
    this.auditionSource = null;
    this.auditionAudio = null;
    this.auditionUrl = null;
    this.stemAudition.set(null);
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already ended — nothing left to release.
      }
      source.disconnect();
    }
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // Test doubles may not implement pause.
      }
    }
    if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  }

  private cachedStem(key: string): CachedStem | null {
    if (
      key !== "vocals" &&
      key !== "drums" &&
      key !== "bass" &&
      key !== "instrumental" &&
      key !== "other"
    ) {
      return null;
    }
    return this.stemStems()?.[key as StemKey] ?? null;
  }

  private restoreCachedStems(entry: StemCacheEntry): void {
    this.stemError.set(null);
    this.stemFileName.set(entry.fileName);
    this.stemSourceBlob.set(
      new Blob([entry.source], { type: entry.sourceMime || "audio/wav" }),
    );
    this.stemStems.set(entry.stems);
    this.stemActiveKey = entry.key;
    this.stemProgress.set(100);
    this.stemStage.set("Cached · Stems Ready");
    this.stemCached.set(true);
  }

  async applyStems(): Promise<void> {
    const stems = this.stemStems();
    if (!stems) return;
    this.stopStemAudition();
    await this.musicManager.addStreamedStemsAsAudioTracks(stems);
    this.snackbar.show(
      `🎚 ${Object.keys(stems).length} Stem Tracks added`,
    );
    this.closeStemSplit();
  }

  canvasHeight() {
    return this.tracks().length * this.laneHeight() + this.rulerHeight;
  }

  /**
   * Height the shared lane row must expose. The grid can only show as much as
   * the canvas it holds, and expanded take lanes make the header column
   * taller than that canvas; keeping this row at the larger of the two means
   * `.playlist-content` can scroll all of it without either column being
   * clipped or scrolling on its own.
   */
  lanesMinHeight(): number {
    const headerRows = this.tracks().reduce((total, track) => {
      const takes = this.musicManager.takesExpanded()[track.id]
        ? this.takeLaneRows(track) * (this.laneHeight() * 0.6)
        : 0;
      return total + this.laneHeight() + takes;
    }, 0);
    // The header column reserves the canvas's ruler band above row 1, so its
    // full content is that band plus the rows — otherwise an expanded take lane
    // at the bottom would be clipped by exactly the ruler height.
    return Math.max(220, this.canvasHeight(), this.rulerHeight + headerRows);
  }

  gridWidth() {
    return this.totalBars() * this.barWidth();
  }
}
