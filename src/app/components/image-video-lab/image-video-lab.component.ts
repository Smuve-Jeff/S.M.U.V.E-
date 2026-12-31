import { LoggingService } from '../../services/logging.service';
import {
  Component,
  signal,
  inject,
  ViewChild,
  ElementRef,
  OnDestroy,
  effect,
  AfterViewInit,
  computed,
  HostListener,
  DestroyRef,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AiService } from '../../services/ai.service';
import type { AiQuotaStatus } from '../../services/ai.service';
import {
  WatermarkPolicyService,
  drawWatermarkOnCanvas,
  watermarkImageBlob,
} from '../../services/watermark-policy';
import { UserContextService } from '../../services/user-context.service';
import {
  AudioOverlay,
  BeatTick,
  CLIP_EFFECTS,
  CLIP_FILTERS,
  CLIP_MOTIONS,
  CLIP_TRANSITIONS,
  CinemaSnapshot,
  ClipEffect,
  ClipEffectId,
  ClipFilter,
  ClipMotion,
  ClipTransition,
  createDefaultEffects,
  DeliveryPreset,
  MAX_CLIP_SPEED,
  MIN_ACTIVE_CLIP_DURATION,
  MIN_CLIP_SPEED,
  ProductionMode,
  SceneMarker,
  SOCIAL_CUTDOWNS,
  SocialCutdown,
  TitleCard,
  TitlePosition,
  TitleStyle,
  VideoEngineService,
  VideoClip,
  VoiceoverLine,
} from '../../services/video-engine.service';
import { ExportService } from '../../services/export.service';

/** One undo step: the edit itself plus the bed bytes the snapshot omits. */
interface EditHistoryEntry {
  snapshot: CinemaSnapshot;
  audioBed: AudioOverlay | null;
}

interface RulerTick extends BeatTick {
  /** False keeps the beat line but drops the number until there is room. */
  showLabel: boolean;
}

/** A clip whose cut survived a reopen or recovery but whose bytes did not. */
interface OfflineClip {
  id: string;
  name: string;
  type: 'video' | 'image';
}
import { FfmpegVideoExportService } from '../../services/ffmpeg-video-export.service';
import {
  createFrameLockPlan,
  frameProgressPercent,
  frameTimeSeconds,
  type FrameLockPlan,
} from '../../services/frame-locked-export';
import {
  createFrameLockedVideoEncoder,
  isFrameLockedEncodeSupported,
  type FrameLockedVideoEncoder,
} from '../../services/frame-locked-video-encoder';
import {
  createAlphaVideoEncoder,
  type AlphaVideoEncoder,
} from '../../services/alpha-video-encoder';
import {
  detectAlphaExportSupport,
  type AlphaExportSupport,
} from '../../services/alpha-export-support';
import {
  extractWebmOpus,
  type WebmOpusAudio,
} from '../../services/webm-opus';
import {
  MUSIC_BARS_PER_PART_OPTIONS,
  buildFilmManifest,
  checkFilmManifestReadiness,
  planMasterRanges,
  planMusicVideoRanges,
  sanitizeMusicBarsPerPart,
  type FilmSectionRecord,
  type FilmSectionUnit,
  type MasterExportRange,
} from '../../services/export-ranges';
import { assessSource, MASTER_CAPTURE_WINDOW_SECONDS, type SourceAssessment } from 'cinema-engine';
import { KEYFRAME_EASINGS, KEYFRAME_PROPERTIES, evaluateKeyframes, type KeyframeEasing, type KeyframeProperty } from '../../services/clip-keyframes';
import { applyChromaKey, DEFAULT_CHROMA_KEY, type ChromaKeySettings } from '../../services/chroma-key';
import { pipTransform, type ClipMaskSettings } from '../../services/clip-mask';
import { DEFAULT_MASK, DEFAULT_PIP, PIP_PRESETS, type MaskShape, type PipPreset } from '../../services/clip-mask';
import { estimateRotationDegrees, estimateTranslation, smoothCorrection, smoothRotation, toGrayscaleThumb, DEFAULT_STABILIZATION } from '../../services/video-stabilization';
import { estimateCaptionDuration } from '../../services/clip-captions';
import {
  encodeWavSegment,
  MAX_SEGMENT_SECONDS,
} from '../../services/audio-segment';
import { applyLut, parseCubeLut } from '../../services/lut';
import { computeHistogram, computeVectorscope, computeWaveform, lumaPercentiles } from '../../services/scopes';
import { CLIP_TEMPLATES, getClipTemplate, resolveTemplatePatch } from '../../services/clip-templates';
import { WhisperTranscriptionService } from '../../services/whisper-transcription.service';
import {
  DirectorCoachService,
  assessJourney,
  type CoachReport,
  type CoachState,
} from '../../services/director-coach.service';
import { CinemaEngineService } from '../../services/cinema-engine.service';
import { InteractionDialogService } from '../../services/interaction-dialog.service';
import {
  LAB_LESSONS,
  LAB_TUTORIAL_SRC,
  type LabLesson,
  type LabLessonTarget,
} from './image-video-lab.lessons';
import {
  AI_VFX_PASSES,
  AI_VFX_PRESETS,
  AI_VFX_STYLES,
  buildAiVfxPrompt,
  copyAiVfxSettings,
  describeAiVfx,
  parseAiVfxRecipe,
  presetById,
  presetRecipe,
  renderAiVfx,
  type AiVfxRecipe,
  type AiVfxSettings,
  type AiVfxStyle,
} from '../../services/ai-vfx';
import {
  AUDIO_BED_MEDIA_ID,
  CinemaProjectService,
  type CinemaDraftRecord,
  type CinemaProjectSummary,
} from '../../services/cinema-project.service';
import {
  CAPTURE_QUALITIES,
  CameraAngle,
  CameraCaptureService,
  CaptureQuality,
} from '../../services/camera-capture.service';
import {
  CinemaCommand,
  CinemaDirectorService,
  ShotPlanShot,
} from '../../services/cinema-director.service';
import { SpeechRecognitionService } from '../../services/speech-recognition.service';
import {
  SpeechSynthesisService,
  VoiceArchetype,
} from '../../services/speech-synthesis.service';
import { GO_LIVE_PLATFORMS, GoLivePlatform, LiveStreamService } from '../../services/live-stream.service';
import { BroadcastIngestService } from '../../services/broadcast-ingest.service';
import { LiveVideoService } from '../../services/live-video.service';
import { SocialNetworkingService } from '../../services/social-networking.service';
import { LiveRelayStripComponent } from '../live-relay-strip/live-relay-strip.component';
import { LiveChatComponent } from '../live-chat/live-chat.component';
import { CgiScenePanelComponent } from './cgi-scene-panel/cgi-scene-panel.component';
import { CgiRendererService } from '../../services/cgi-renderer.service';
import {
  cgiSceneSignature,
  createDefaultCgiScene,
  type CgiSceneSettings,
} from '../../services/cgi-scene';
import type { ViewerHealthThresholds } from '../../services/viewer-health';
import { isValidViewerHealth } from '../../services/viewer-health';
import { ViewerHealthSettingsService } from '../../services/viewer-health-settings.service';
import { saveJson, saveString } from '../../services/guarded-storage';

interface ProductionDirective {
  title: string;
  detail: string;
}

/**
 * A still or take held on the Capture Deck. The timeline keeps its own clip;
 * this is the operator's copy, with the original bytes when the browser gave us
 * them so a download is the captured quality rather than the preview's.
 */
interface CinemaCapture {
  id: string;
  kind: 'photo' | 'video';
  name: string;
  /** Filename the download is saved under. */
  fileName: string;
  url: string;
  blob: Blob | null;
  width: number;
  height: number;
  seconds: number;
  sizeLabel: string;
  capturedAt: number;
  /** True once the capture has been cut into a timeline lane. */
  ingested: boolean;
}

const MIN_TRANSITION_ALPHA = 0.15;
const HUD_FX_LINE_Y = 60;
const AI_CLIP_DURATION_MOVIE = 10;
const AI_CLIP_DURATION_OTHER = 6;
/** Real-time capture windows offered for the canvas video export. */
const EXPORT_WINDOW_OPTIONS = [5, 10, 30, 60, 90, 120];
const DEFAULT_EXPORT_WINDOW = 10;
/**
 * MediaRecorder closes a fraction of a frame late; without a small tail guard
 * a requested 120s master can land at 119.83s and miss a two-minute delivery
 * floor. The guard is invisible in the UI and only pads the capture window.
 */
const EXPORT_TAIL_GUARD_MS = 250;

/**
 * Raster the master is captured at. The program monitor is capped at
 * 1080p-class so idle frames stay cheap (`PREVIEW_MAX_EDGE`); the export must
 * not inherit that cap, or a preset called "CinemaScope 4K" ships a 1920x803
 * file while the UI calls it 4K.
 */
export type ExportScale = 'auto' | '1080p' | '1440p' | '2160p';

export const EXPORT_SCALES: readonly { id: ExportScale; label: string }[] = [
  { id: 'auto', label: 'Auto - preset' },
  { id: '1080p', label: '1080p' },
  { id: '1440p', label: '1440p' },
  { id: '2160p', label: '4K UHD' },
];

/** Longest edge each manual export rung may use, in px. */
const EXPORT_SCALE_EDGES: Record<Exclude<ExportScale, 'auto'>, number> = {
  '1080p': 1920,
  '1440p': 2560,
  '2160p': 3840,
};
/** Absolute ceiling for one exported frame, whatever a preset declares. */
const EXPORT_MAX_EDGE = 4096;
/** Whole-raster ceiling: past this a canvas costs more than a phone has. */
const EXPORT_MAX_PIXELS = 8_300_000;
/** Bits per encoded pixel-second - the camera recorder's own tuning. */
const EXPORT_BITS_PER_PIXEL = 0.12;
/**
 * Film and music masters get a richer encoder target than a social cut. The
 * extra 25% costs file size, but keeps grain and colour gradients intact in
 * exactly the two modes a viewer is most likely to watch on a large screen.
 */
const EXPORT_MASTER_BITS_PER_PIXEL = 0.15;
const EXPORT_MIN_BITS_PER_SECOND = 6_000_000;
const EXPORT_MAX_BITS_PER_SECOND = 60_000_000;
/** Frame rates offered for a capture. */
export const EXPORT_FRAME_RATES = [30, 60] as const;
/** Idle repaint interval while nothing is moving, in ms. */
const IDLE_REPAINT_INTERVAL_MS = 250;
/** Just the geometry a paint helper reads - a real canvas, or a scaled frame. */
type FrameGeometry = { width: number; height: number };
/** Fallback still width when the bound track reports no geometry. */
const CAMERA_STILL_FALLBACK_WIDTH = 1920;
/** How long the viewfinder shows the burst that goes with a hardware flash. */
const FLASH_BURST_MS = 320;
/** Sub-millisecond delta — closer than any real frame boundary, so skip the seek. */
const EXACT_SEEK_EPSILON_SECONDS = 0.001;
/**
 * Drift tolerated while a clip is *playing* before the element is re-seeked.
 * Correcting on every frame would fight the decoder and stutter; scrubbing is
 * always exact.
 */
const PLAYING_DRIFT_TOLERANCE_SECONDS = 0.12;
/** Timeline scale at 100% zoom: 10px per second. */
const TIMELINE_BASE_PX_PER_SECOND = 10;
/** Zoom envelope shared by the buttons and the two-finger pinch. */
const MIN_TIMELINE_ZOOM = 0.25;
const MAX_TIMELINE_ZOOM = 4;
/** Minimum two-finger spread before a pinch engages (px). */
const PINCH_START_DISTANCE_PX = 24;
/** One 30fps frame — the step the arrow keys scrub by. */
const FRAME_STEP_SECONDS = 1 / 30;

/** Short explanations for clip toolbar actions whose labels are terse. */
type ClipToolHint = 'path' | 'velocity' | 'autoVo' | 'whisper';
const CLIP_TOOL_HINTS: Record<ClipToolHint, string> = {
  path: 'DRAW PATH: click the monitor to drop Bezier anchors, then choose DONE PATH.',
  velocity: 'VELOCITY: hold, swoosh to 4x, then settle.',
  autoVo: 'AUTO (VO): generate captions from every voiceover line.',
  whisper: 'WHISPER CLIP: transcribe this clip’s audio on-device.',
};

/**
 * Narrowest clip (in timeline pixels) that still shows both trim handles.
 *
 * Each handle is 14px on a precise pointer and 24px under a finger; below this
 * width the two of them would eat the clip, leaving no body to grab and drag.
 */
const MIN_TRIM_HANDLE_CLIP_WIDTH = 96;
/** Ruler density cap: past this, the beat grid steps up by whole bars. */
const MAX_RULER_TICKS = 120;
/** Narrowest gap in pixels between two printed ruler numbers. */
const MIN_RULER_LABEL_GAP_PX = 32;
/** Countdown length when the host fires the broadcast cue. */
const BROADCAST_CUE_SECONDS = 3;
/**
 * Suffixes used to place a picked file when the browser reports no MIME type.
 * Android's document provider routinely hands over an empty `type` for gallery
 * videos, so the suffix is the only signal those takes carry.
 */
const INGEST_VIDEO_SUFFIXES = [
  'mp4',
  'm4v',
  'mov',
  'webm',
  'ogv',
  'ogg',
  'mkv',
  'avi',
  '3gp',
  '3g2',
  'mts',
  'm2ts',
  'ts',
];
const INGEST_IMAGE_SUFFIXES = [
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'avif',
  'bmp',
  'heic',
  'heif',
];
/**
 * Longest edge of the program monitor's backing store, in px. The monitor used
 * to keep the browser default 300×150 buffer, so the live camera feed and every
 * clip were composited into a thumbnail and stretched to fit the preview — which
 * reads as a broken camera — and the video export captured that thumbnail as
 * its "master". Capped so a 4K preset does not make every frame a full-
 * resolution repaint.
 */
const PREVIEW_MAX_EDGE = 1920;
export const TRANSPARENT_EXPORT_STORAGE_KEY =
  'smuve.cinema.export.alpha.v1';

interface PlayheadDragState {
  pointerId: number;
  originLeft: number;
  originTop: number;
  originHeight: number;
  /** True once the gesture moved — set by pointermove for click suppression. */
  moved: boolean;
}

/** Floating time readout that follows the finger during a ruler scrub. */
interface ScrubBubbleState {
  time: number;
  left: number;
  top: number;
  below: boolean;
}

interface ClipDragState {
  pointerId: number;
  clipId: string;
  originX: number;
  originY: number;
  originStartTime: number;
  moved: boolean;
}

/** Live pointer trim of one clip edge, driven by the handle at that edge. */
interface ClipTrimDragState {
  pointerId: number;
  clipId: string;
  edge: 'start' | 'end';
  originX: number;
  /** Trim already applied to that edge when the drag began, in seconds. */
  originTrim: number;
}

/** Live two-finger pinch, anchored to the timeline time under the fingers. */
interface PinchState {
  startDistance: number;
  startZoom: number;
  /** Timeline time that must stay under the pinch midpoint. */
  anchorTime: number;
  /** Viewport x of the scroller when the pinch started. */
  scrollerLeft: number;
  /** Whether the pinch actually changed zoom (arms click suppression). */
  zoomed: boolean;
}

@Component({
  selector: 'app-image-video-lab',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    LiveRelayStripComponent,
    LiveChatComponent,
    CgiScenePanelComponent,
    RouterLink,
  ],
  templateUrl: './image-video-lab.component.html',
  styleUrls: ['./image-video-lab.component.css'],
})
export class ImageVideoLabComponent implements OnDestroy, AfterViewInit {
  private logger = inject(LoggingService);
  /** Measures a picked take with the bundled cinema engine. */
  private cinemaEngine = inject(CinemaEngineService);
  private aiService = inject(AiService);
  private userContext = inject(UserContextService);
  private watermarkService = inject(WatermarkPolicyService);
  public videoEngine = inject(VideoEngineService);
  private exportService = inject(ExportService);
  private ffmpegExport = inject(FfmpegVideoExportService, { optional: true });
  private whisper = inject(WhisperTranscriptionService, { optional: true });
  private cgiRenderer = inject(CgiRendererService);
  transcribing = signal(false);
  public camera = inject(CameraCaptureService);
  public director = inject(CinemaDirectorService);
  protected coach = inject(DirectorCoachService);
  private speechRecognition = inject(SpeechRecognitionService);
  private speechSynthesis = inject(SpeechSynthesisService);
  public liveStream = inject(LiveStreamService);
  /** Saved destination labels (the custom RTMP target has a host-chosen name). */
  public ingest = inject(BroadcastIngestService);
  /** Owns camera/screen capture and the preflight preview. */
  public social = inject(SocialNetworkingService);
  /** Delivers the host camera feed to viewers over WebRTC. */
  public liveVideo = inject(LiveVideoService);
  /** Persisted per-preset viewer-health overrides. */
  private viewerHealthSettings = inject(ViewerHealthSettingsService);
  public cinemaProjects = inject(CinemaProjectService);
  private readonly projectDialog = inject(InteractionDialogService);

  @ViewChild('previewCanvas') previewCanvas!: ElementRef<HTMLCanvasElement>;
  /** Native player exposed in the monitor for reliable Chrome/Android playback. */
  private nativePlayerElement?: HTMLVideoElement;
  @ViewChild('nativePlayer')
  set nativePlayerRef(ref: ElementRef<HTMLVideoElement> | undefined) {
    this.nativePlayerElement = ref?.nativeElement;
    // The player is conditionally rendered. A normal effect can run before the
    // @if view exists, so the ViewChild setter is the reliable attach point.
    this.syncNativePlayer();
  }
  /** Live camera sink kept decoding behind the monitor (see the CSS note). */
  @ViewChild('cameraFeed') cameraFeed?: ElementRef<HTMLVideoElement>;
  /** Scroll container that owns the timeline viewport window. */
  @ViewChild('timelineScroller') timelineScroller?: ElementRef<HTMLElement>;
  /** Monitor card that owns the fullscreen presentation. */
  @ViewChild('stageSurface') stageSurface?: ElementRef<HTMLElement>;

  imagePrompt = signal('');

  /**
   * AI special effects: the family being authored, the brief, and the recipe
   * the model (or the local shelf) returned. The recipe is applied to a clip
   * as pure data, so the preview and the export render the same pass list.
   */
  aiVfxStyle = signal<AiVfxStyle>('music-video');
  aiVfxBrief = signal('');
  aiVfxBusy = signal(false);
  aiVfxRecipe = signal<AiVfxRecipe | null>(null);
  aiVfxIntensity = signal(0.75);
  aiVfxStatus = signal<string | null>(null);
  /** Visible description of the focused or tapped AI VFX preset. */
  aiVfxPresetHint = signal<string | null>(null);
  readonly aiVfxStyles = AI_VFX_STYLES;
  readonly aiVfxPresets = AI_VFX_PRESETS;
  aiVfxPresetsForStyle = computed(() =>
    AI_VFX_PRESETS.filter((preset) => preset.style === this.aiVfxStyle())
  );
  aiVfxStyleHint = computed(
    () => AI_VFX_STYLES.find((style) => style.id === this.aiVfxStyle())?.hint ?? ''
  );
  aiVfxSummary = computed(() => {
    const recipe = this.aiVfxRecipe();
    return recipe
      ? describeAiVfx({
          enabled: true,
          intensity: this.aiVfxIntensity(),
          recipe,
        })
      : null;
  });
  // probe
  isGenerating = signal(false);
  isExporting = signal(false);
  generatedImageUrl = signal<string | null>(null);

  /**
   * The exact prompt the last failed synthesize sent.
   *
   * A failed call used to leave an error line in the console and nothing to
   * press: retrying meant retyping the prompt, and if a different look preset
   * had been picked in the meantime the "retry" was a different frame.
   */
  failedImagePrompt = signal<string | null>(null);

  /**
   * Visual grounding: the director's answer about the frame on the monitor,
   * plus the grabbed still and the question that produced it. A null answer
   * means the director has not been asked yet — never a fabricated one.
   */
  frameAnalysis = signal<string | null>(null);
  frameAnalysisQuestion = signal(
    'What should the director stage differently in this frame?'
  );
  isAnalyzingFrame = signal(false);
  lastFrameThumb = signal<string | null>(null);

  /**
   * Photo Studio: the artist's photo as a data URL, plus the provider's
   * enhancement and cutout as hosted URLs.
   */
  photoSource = signal<string | null>(null);
  enhancedPhotoUrl = signal<string | null>(null);
  cutoutPhotoUrl = signal<string | null>(null);
  photoBusy = signal<'enhance' | 'cutout' | 'lip' | null>(null);

  /** Director Coach: the latest narration and the busy flag for the ask. */
  coachReport = signal<CoachReport | null>(null);
  coachBusy = signal(false);

  /**
   * Guided lessons. Every chapter maps to a real control the component can
   * scroll to and highlight. Completion is local and resumable.
   */
  readonly labLessons = LAB_LESSONS;
  readonly tutorialSrc = LAB_TUTORIAL_SRC;
  learnOpen = signal(false);
  activeLessonId = signal<string>(LAB_LESSONS[0].id);
  completedLessons = signal<ReadonlySet<string>>(loadLabLessonProgress());
  activeLesson = computed(
    () =>
      this.labLessons.find((lesson) => lesson.id === this.activeLessonId()) ??
      this.labLessons[0]
  );
  learnProgress = computed(() => {
    const done = this.labLessons.filter((lesson) =>
      this.completedLessons().has(lesson.id)
    );
    return {
      done: done.length,
      total: this.labLessons.length,
      percent: Math.round((done.length / this.labLessons.length) * 100),
    };
  });
  @ViewChild('tutorialVideo') tutorialVideo?: ElementRef<HTMLVideoElement>;
  @ViewChild('learnShell') learnShell?: ElementRef<HTMLElement>;
  @ViewChild('learnClose') learnCloseButton?: ElementRef<HTMLButtonElement>;

  /** The account's AI media budget, as last read from the backend ledger. */
  aiQuota = signal<AiQuotaStatus | null>(null);

  /** Whether the current account is on the free tier and must carry the brand watermark. */
  watermarkRequired = this.watermarkService.shouldWatermark;
  watermarkStatus = computed(() => (this.watermarkService.shouldWatermark() ? 'FREE-TIER WATERMARK ON' : 'PREMIUM - WATERMARK OFF'));

  /** Auto-Direct: the one-job music-video pipeline (null = idle). */
  autoDirectProgress = signal<{
    label: string;
    done: number;
    total: number;
  } | null>(null);
  private autoDirectCancelled = false;

  /**
   * The journey ladder, recomputed live from the console state — the strip
   * the coach card renders before any ask is even made.
   */
  coachJourney = computed(() => assessJourney(this.buildCoachState()));

  selectedFilter = signal<ClipFilter>('cinematic');
  selectedTransition = signal<ClipTransition>('fade');
  transitionDuration = signal(0.5);
  trimAmount = signal(0);
  /** FX rack dials staged for the next apply — 0..1 per effect. */
  fxRack = signal<Record<ClipEffectId, number>>({
    vignette: 0,
    'film-grain': 0,
    letterbox: 0,
    'chroma-boost': 0,
    scanlines: 0,
    glow: 0,
    flash: 0,
  });
  /** Camera move staged for the selected clip. */
  selectedMotion = signal<ClipMotion>('none');
  /** Playback speed staged for the selected clip. */
  selectedSpeed = signal(1);
  /** Keyframe editor surface for the selected clip. */
  keyframeProperty = signal<KeyframeProperty>('scale');
  keyframeValue = signal(1);
  readonly keyframeProperties = KEYFRAME_PROPERTIES;
  readonly keyframeEasings = KEYFRAME_EASINGS;
  selectedKeyframes = computed(() => this.selectedClip()?.effects.keyframes ?? []);
  keyframeSpec = computed(() => KEYFRAME_PROPERTIES.find((p) => p.id === this.keyframeProperty()) ?? KEYFRAME_PROPERTIES[2]);
  selectedKeyframeCount = computed(() => this.selectedClip()?.effects.keyframes?.length ?? 0);
  /** Chroma key / mask / PiP staged controls for the selected clip. */
  chromaPreset = signal<'green' | 'blue' | 'custom'>('green');
  chromaSimilarity = signal(0.32);
  maskShape = signal<MaskShape>('rect');
  maskInvert = signal(false);
  pipPreset = signal<PipPreset>('bottom-right');
  pipSize = signal(0.33);
  readonly pipPresets = PIP_PRESETS;
  /** Caption editor surface. */
  captionText = signal('');
  autoCaptionListening = signal(false);
  captionCount = computed(() => this.videoEngine.captions?.().length ?? 0);
  /** Template / LUT / multicam staged controls. */
  templateId = signal('cinematic-push');
  readonly clipTemplates = CLIP_TEMPLATES;
  multicamAngleName = signal('CAM 1');
  lutName = signal<string | null>(null);
  /** Freehand path drawing mode: clicks on the monitor add mask anchors. */
  drawingPath = signal(false);
  /** Visible help for the terse selected-clip tools. */
  clipToolHint = signal<string | null>(null);
  @ViewChild('lutFileInput') lutFileInput?: ElementRef<HTMLInputElement>;
  multicamGroups = computed(() => {
    const groups = new Map<string, { id: string; clips: VideoClip[] }>();
    for (const track of this.videoEngine.tracks()) {
      for (const clip of track.clips) {
        const groupId = clip.effects.multicamAngle?.groupId;
        if (!groupId) continue;
        const entry = groups.get(groupId) ?? { id: groupId, clips: [] };
        entry.clips.push(clip);
        groups.set(groupId, entry);
      }
    }
    return [...groups.values()];
  });
  readonly maskShapes: { id: MaskShape; label: string }[] = [
    { id: 'rect', label: 'Rectangle' },
    { id: 'ellipse', label: 'Ellipse' },
    { id: 'linear', label: 'Linear Wipe' },
    { id: 'path', label: 'Freehand Path' },
  ];

  /** Speed envelope shared by the slider bounds. */
  readonly speedEnvelope = { min: MIN_CLIP_SPEED, max: MAX_CLIP_SPEED };
  /** Picker options, straight off the engine's own constants. */
  readonly clipFilters = CLIP_FILTERS;
  readonly clipTransitions = CLIP_TRANSITIONS;
  readonly clipMotions = CLIP_MOTIONS;
  readonly clipEffects = CLIP_EFFECTS;
  readonly socialCutdowns = SOCIAL_CUTDOWNS;
  /** Title-card editor surface. */
  titleText = signal('');
  titleSubtitle = signal('');
  titleStyle = signal<TitleStyle>('title-card');
  titlePosition = signal<TitlePosition>('center');
  titleDuration = signal(5);
  /** Voice-overlay editor surface. */
  narrationText = signal('');
  narrationVoice = signal('');
  readonly narrationVoices: string[] =
    this.speechSynthesis.getArchetypeNames();
  /** Armed social cutdown, while one is holding the timeline. */
  cutdownAspect = signal<{
    ratio: string;
    width: number;
    height: number;
  } | null>(null);
  /** What a cutdown was armed over, so a release can hand it back. */
  private originalDeliveryPresetId: string | null = null;
  private originalTimelineDuration: number | null = null;
  /** Seconds of real-time timeline captured per video export. */
  exportWindow = signal(DEFAULT_EXPORT_WINDOW);
  /** Set while an export should abandon its remaining frames. */
  readonly exportCancelRequested = signal(false);
  /** A hidden tab paused the active section; the queue restarts it on return. */
  readonly exportPaused = signal(false);
  private exportPausedForHidden = false;
  private exportWakeLock: { release: () => Promise<void> } | null = null;
  private exportWakeLockPending: Promise<void> | null = null;
  /** A single capture stopped by a hidden tab, restarted when it returns. */
  private pendingHiddenExport: { start: number; seconds: number } | null = null;
  /** Stops the real-time recorder; the frame-locked loop checks the flag. */
  private exportAbort: (() => void) | null = null;
  /** Timeline offset the next master starts from; ranges serve long pieces. */
  exportStart = signal(0);
  exportProgress = signal(0);
  /** Quality report for the last measured source, shown with the master controls. */
  sourceQuality = signal<SourceAssessment | null>(null);
  /** True while the queue is walking the timeline section by section. */
  isQueueing = signal(false);
  /** Sections completed and planned, for the queue button. */
  queueCompleted = signal(0);
  queueTotal = signal(0);
  private exportQueueCancelled = false;
  /** Film Maker: range picker, manifest, and section stitcher. */
  showFilmMaker = signal(false);
  /**
   * Requested bars per Music Video Maker part. It lives on the engine so the
   * project snapshot saves and restores it with the beat grid.
   */
  readonly musicBarsPerPart = this.videoEngine.musicBarsPerPart;
  readonly musicBarsPerPartOptions = MUSIC_BARS_PER_PART_OPTIONS;
  selectedRangeIndexes = signal<ReadonlySet<number>>(new Set());
  exportSections = signal<FilmSectionRecord[]>([]);
  lastExportFileName = signal<string | null>(null);
  stitchFiles = signal<File[]>([]);
  isStitching = signal(false);
  stitchProgress = signal(0);
  stitchStatus = signal<string | null>(null);
  /** Raster target for the master, independent of the preview's 1080p cap. */
  exportScale = signal<ExportScale>('auto');
  /** Capture frame rate for the master. */
  exportFps = signal<number>(30);
  /**
   * MP4 is the delivery master, but FFmpeg.wasm is a slow second pass. WebM
   * lets an operator get the take off the timeline immediately and transcode
   * outside the browser when a long tutorial cannot wait.
   */
  exportCodec = signal<'mp4' | 'webm'>('mp4');
  /**
   * Preserve the master's alpha channel instead of compositing it over the
   * programme's dark backdrop. Transparent delivery is WebM-only; MP4 has no
   * usable alpha path here.
   */
  transparentExport = signal(false);
  /** Which transparent WebM path this host can use. */
  alphaExportSupport = signal<AlphaExportSupport>('checking');
  readonly exportCodecs = [
    { id: 'mp4' as const, label: 'MP4' },
    { id: 'webm' as const, label: 'WebM' },
  ];
  /** Default hold for imported stills; videos replace this with their metadata. */
  stillHold = signal(8);
  readonly stillHoldOptions = [4, 5, 8, 10];
  cameraTakeCount = signal(0);
  /**
   * True while the on-screen burst is showing. The torch itself is invisible to
   * the operator from behind the lens, so the monitor confirms the shot fired.
   */
  cameraFlashBurst = signal(false);
  private flashBurstTimer: ReturnType<typeof setTimeout> | null = null;
  /** Clip under edit — the target of split / duplicate / delete / lane moves. */
  selectedClipId = signal<string | null>(null);
  /** Voice direction: the transcript is matched against cinema commands. */
  voiceEnabled = signal(false);
  voiceTranscript = signal<string | null>(null);
  /** Fallback command line for browsers without speech recognition. */
  commandInput = signal('');
  /** Last directions, newest first, for arrow-key recall and quick replay. */
  readonly commandHistory = signal<readonly string[]>([]);
  /** The current exchange, shown inside the console instead of only a toast. */
  readonly commandExchange = signal<{
    heard: string;
    reply: string;
  } | null>(null);
  private commandHistoryCursor = -1;
  /** Every platform selected for one Go Live session. */
  liveDestinations = signal<GoLivePlatform[]>(['smuve']);
  /** First selection, used as the session's compatibility platform. */
  readonly livePlatform = computed(() => this.liveDestinations()[0] ?? 'smuve');
  markerDraft = signal('');
  readonly livePlatforms = GO_LIVE_PLATFORMS;
  readonly exportWindowOptions = EXPORT_WINDOW_OPTIONS;
  readonly captureQualities = CAPTURE_QUALITIES;
  readonly exportScales = EXPORT_SCALES;
  readonly exportFrameRates = EXPORT_FRAME_RATES;

  /** Master raster for the next take, derived from the delivery preset. */
  exportDimensions = computed(() => this.resolveExportDimensions());

  /** True when the raster cap reduced the preset the operator picked. */
  exportRasterClamped = computed(() => {
    const cutdown = this.cutdownAspect();
    const preset = this.activePreset();
    const declaredWidth = cutdown ? cutdown.width : preset.width;
    const ratio = cutdown
      ? this.parseRatio(cutdown.ratio)
      : this.resolveAspectRatio(preset);
    const declaredHeight = Math.round(
      (declaredWidth || PREVIEW_MAX_EDGE) / (ratio || 16 / 9),
    );
    const actual = this.exportDimensions();
    return (
      Math.max(actual.width, actual.height) <
      Math.max(declaredWidth, declaredHeight)
    );
  });

  /** Encoder target for that raster, shown before a take starts. */
  exportBitrate = computed(() => {
    const { width, height } = this.exportDimensions();
    const mode = this.videoEngine.productionMode();
    const bitsPerPixel =
      mode === 'movie' || mode === 'music'
        ? EXPORT_MASTER_BITS_PER_PIXEL
        : EXPORT_BITS_PER_PIXEL;
    const raw = Math.round(width * height * this.exportFps() * bitsPerPixel);
    return Math.min(
      EXPORT_MAX_BITS_PER_SECOND,
      Math.max(EXPORT_MIN_BITS_PER_SECOND, raw)
    );
  });

  /**
   * The exact range the next master will cover.
   *
   * Clamped to the timeline so a start near the tail cannot ask the recorder
   * for seconds that do not exist. A two-hour feature is still captured in
   * passes; this is what lets each pass begin anywhere instead of always at 0.
   */
  exportPlan = computed(() => {
    const timeline = Math.max(0, this.videoEngine.duration());
    const latestStart = Math.max(0, timeline - MIN_ACTIVE_CLIP_DURATION);
    const start = Math.min(Math.max(0, this.exportStart()), latestStart);
    const seconds = Math.min(
      Math.max(0, this.exportWindow()),
      Math.max(0, timeline - start)
    );
    return {
      start,
      seconds,
      end: start + seconds,
      timeline,
      coversTimeline: start <= 0.001 && seconds >= timeline - 0.001,
    };
  });

  /** Human-readable range for the master controls. */
  exportRangeLabel = computed(() => {
    const plan = this.exportPlan();
    return `${this.formatClock(plan.start)}–${this.formatClock(
      plan.end
    )} of ${this.formatClock(plan.timeline)}`;
  });

  /**
   * Long-form guidance only while there is still timeline left to capture. A
   * range that ends at the tail is a complete pass, not another section.
   */
  exportRangeNotice = computed(() => {
    // Music videos are delivered on bar-aligned parts, not long-form passes.
    if (this.isMusicVideoMode()) return '';
    const plan = this.exportPlan();
    if (plan.timeline <= MASTER_CAPTURE_WINDOW_SECONDS) return '';
    if (plan.seconds <= 0) {
      return 'THE PLAYHEAD IS AT THE END. SET AN EARLIER EXPORT START.';
    }
    if (plan.end >= plan.timeline - 0.05) return '';
    return `LONG-FORM RANGE: THIS MASTER STOPS AT ${this.formatClock(
      plan.end
    )}. SET START TO ${this.formatClock(plan.end)} FOR THE NEXT PASS.`;
  });

  /** The Maker follows the active production mode rather than a second route. */
  isMusicVideoMode = computed(
    () => this.videoEngine.productionMode() === 'music'
  );
  makerName = computed(() => (this.isMusicVideoMode() ? 'Music Video Maker' : 'Film Maker'));
  makerButtonLabel = computed(() => (this.isMusicVideoMode() ? 'MUSIC VIDEO MAKER' : 'FILM MAKER'));
  makerLauncherTitle = computed(
    () =>
      `Choose delivery ${this.makerUnitFor(2).toLowerCase()}, export a manifest, and stitch the master`
  );
  stitchPanelLabel = computed(
    () => `Stitch ${this.makerUnitFor(2).toLowerCase()}`
  );
  stitchChooseLabel = computed(
    () => `CHOOSE ${this.makerUnitFor(1)} FILES`
  );
  stitchHelpText = computed(
    () =>
      `Select the downloaded ${this.makerUnitFor(1).toLowerCase()} files. They are ordered by ${this.makerUnitFor(1).toLowerCase()} filename. MP4 ${this.makerUnitFor(2).toLowerCase()} are joined without re-encoding; mixed formats are re-encoded into one MP4. Browser stitching is capped at 1.5 GB.`
  );
  retryBlockingTitle = computed(
    () =>
      `Capture only failed, incomplete and skipped ${this.makerUnitFor(
        this.blockingExportSections().length
      ).toLowerCase()}; rendered files are kept`
  );
  makerEyebrow = computed(() => `${this.makerName()} · Delivery`);
  makerTitle = computed(() => (this.isMusicVideoMode() ? 'Cut the song into beat-locked parts' : 'Build the master from sections'));
  makerPickerLabel = computed(() => (this.isMusicVideoMode() ? 'Bar picker' : 'Section picker'));
  makerUnitFor(count: number): string {
    if (this.isMusicVideoMode()) return count === 1 ? 'PART' : 'PARTS';
    return count === 1 ? 'SECTION' : 'SECTIONS';
  }
  /** Capitalized unit words for manifest readiness messages. */
  private makerSectionUnitWords(): FilmSectionUnit {
    const capitalize = (word: string) =>
      `${word.charAt(0)}${word.slice(1).toLowerCase()}`;
    return {
      singular: capitalize(this.makerUnitFor(1)),
      plural: capitalize(this.makerUnitFor(2)),
    };
  }

  /** Engine bar length with a sane tempo fallback while the grid is empty. */
  private barSecondsOrFallback(): number {
    const bar = this.videoEngine.barSeconds();
    return Number.isFinite(bar) && bar > 0 ? bar : 2;
  }

  /** Whole bars that fit inside one recorder pass at the current tempo. */
  musicBarsPerSection = computed(() => {
    const safeBar = this.barSecondsOrFallback();
    const requested = this.musicBarsPerPart();
    return Math.max(
      1,
      Math.min(
        requested,
        Math.floor(MASTER_CAPTURE_WINDOW_SECONDS / safeBar + 1e-9)
      )
    );
  });
  makerSectionSeconds = computed(() => (this.isMusicVideoMode() ? this.musicBarsPerSection() * this.barSecondsOrFallback() : MASTER_CAPTURE_WINDOW_SECONDS));
  makerSectionSummary = computed(() => (this.isMusicVideoMode() ? `${this.musicBarsPerSection()} BARS AT ${this.videoEngine.bpm().toFixed(1)} BPM` : `UP TO ${MASTER_CAPTURE_WINDOW_SECONDS}s`));

  /** Sections available from the current export start, on the mode's grid. */
  availableExportRanges = computed(() =>
    this.isMusicVideoMode()
      ? planMusicVideoRanges(
          this.exportStart(),
          this.videoEngine.duration(),
          this.videoEngine.bpm(),
          this.musicBarsPerPart(),
          MASTER_CAPTURE_WINDOW_SECONDS
        )
      : planMasterRanges(
          this.exportStart(),
          this.videoEngine.duration(),
          MASTER_CAPTURE_WINDOW_SECONDS
        )
  );

  selectedExportRanges = computed(() => {
    const selected = this.selectedRangeIndexes();
    return this.availableExportRanges().filter((range) =>
      selected.has(range.index)
    );
  });

  selectedRangeCount = computed(() => this.selectedExportRanges().length);

  /** How many delivery parts the queue would capture from the current start. */
  queuedRangeCount = computed(() => this.availableExportRanges().length);

  /** The exact reasons a manifest cannot be assembled yet. */
  readonly manifestReadiness = computed(() =>
    checkFilmManifestReadiness(
      this.exportSections(),
      this.availableExportRanges(),
      this.makerSectionUnitWords()
    )
  );
  exportManifestReady = computed(() => this.manifestReadiness().ready);

  renderedSectionCount = computed(
    () => this.exportSections().filter((section) => section.status === 'rendered').length
  );
  /**
   * Planned parts include every queued section, even when a stopped queue
   * turns the remaining ones into skipped. Only ranges left unchecked before
   * the queue started stay out of this count.
   */
  plannedSectionCount = computed(
    () => this.exportSections().filter((section) => !section.unchecked).length
  );

  /** Safari drops WebM alpha; name the limitation before a take is armed. */
  alphaExportNotice = computed(() =>
    this.alphaExportSupport() === 'unsupported'
      ? 'ALPHA WEBM IS UNAVAILABLE HERE. SAFARI DROPS WEBM ALPHA; USE CHROME OR FIREFOX.'
      : '',
  );
  /** The toggle is only refused when no transparent path exists at all. */
  alphaExportDisabled = computed(
    () => this.alphaExportSupport() === 'unsupported',
  );

  /** One-line statement of what the next download will be. */
  exportSummary = computed(() => {
    const { width, height } = this.exportDimensions();
    return (
      width +
      'x' +
      height +
      ' - ' +
      this.exportFps() +
      'fps - ' +
      Math.round(this.exportBitrate() / 1_000_000) +
      ' Mbps' +
      (this.transparentExport() ? ' - ALPHA' : '')
    );
  });
  /** Which surface the program monitor is showing. */
  monitorSource = signal<'program' | 'camera'>('program');
  /**
   * Explicit operator unmute. Native playback starts muted so Chrome and Android
   * may roll it without a gesture — this is the recorded opt-in for sound.
   */
  playerUnmuted = signal(false);
  /**
   * Section disclosures — the production blueprint and the side-panel groups.
   *
   * Stacked, the module is ~4.1k px tall and the side-panel stack (Projects,
   * Mode Directives, the Director Console, Neural Assets, the FX Matrix) is the
   * bottom ~2.1k of it: there was no way to skip the tools you are not using,
   * and no way to reach the ones at the bottom without scrolling past the ones
   * above. Each group folds away now.
   *
   * Offered only while the module is stacked. On a wide screen the side panels
   * have their own column beside the workspace, where a disclosure would be
   * dead weight — and, more importantly, a section folded on a phone must never
   * follow the operator onto a screen that no longer has a toggle to unfold it.
   * Every binding below is therefore gated twice: the class is dropped and the
   * toggle is not rendered the moment the layout stops being stacked.
   */
  isStackedLayout = signal(false);

  /** Ids folded away while stacked. Projects stays open — it holds live work. */
  private foldedSections = signal<ReadonlySet<string>>(
    new Set(['blueprint', 'directives', 'director', 'assets', 'fx'])
  );

  /** Folded, and only while the disclosure actually applies. */
  isSectionCollapsed = (id: string): boolean =>
    this.isStackedLayout() && this.foldedSections().has(id);

  /** Fold or unfold one section without disturbing the others. */
  toggleSection = (id: string): void => {
    this.foldedSections.update((folded) => {
      const next = new Set(folded);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /**
   * Poster frames for ingested takes, keyed by clip id.
   *
   * Kept beside the clip rather than on it: a poster is a session-scoped blob,
   * and a saved project must not reopen pointing at a dead object URL.
   */
  clipPosters = signal<ReadonlyMap<string, string>>(new Map());

  /** Poster for a clip, or null while the engine is still reading its take. */
  clipPoster(clipId: string): string | null {
    return this.clipPosters().get(clipId) ?? null;
  }

  /** Why the last audio-overlay import failed, if it did. */
  audioOverlayError = signal('');

  /** Stills and takes captured this session, newest first. */
  captures = signal<CinemaCapture[]>([]);
  /** Takes dismissed from the deck; the timeline clip itself is untouched. */
  dismissedTakeIds = signal<readonly string[]>([]);

  /** Visible window of the timeline, tracked from the scroll container. */
  private readonly timelineViewport = signal({ start: 0, span: 60 });
  /** Time pill shown near the finger while a ruler scrub is active. */
  readonly scrubBubble = signal<ScrubBubbleState | null>(null);
  private playheadDrag: PlayheadDragState | null = null;
  private clipDrag: ClipDragState | null = null;
  /** Active trim of a clip edge, driven by the head or tail handle. */
  private trimDrag: ClipTrimDragState | null = null;
  /**
   * Pointer id whose drag just ended on the timeline surface. The browser
   * fires a synthetic `click` after every touch drag; without this, releasing
   * a clip drag or a ruler scrub also seeks the playhead to the drop point.
   */
  private suppressedClickPointerId: number | null = null;
  /** Active contact points on the timeline surface, for pinch zoom. */
  private readonly pinchPoints = new Map<number, { x: number; y: number }>();
  private pinch: PinchState | null = null;
  /** Coalesced scroll-anchor update for the running pinch. */
  private pinchRaf: number | null = null;
  /** Coalesced post-zoom scroll re-anchor (zoom buttons). */
  private zoomAnchorRaf: number | null = null;

  zoomLevel = signal(1.0);
  productionModes: {
    id: ProductionMode;
    label: string;
    description: string;
  }[] = [
    {
      id: 'movie',
      label: 'Full-Length Movies',
      description:
        'Long-form cinematic timelines, score layers, and theatrical framing.',
    },
    {
      id: 'music',
      label: 'Music Videos',
      description:
        'Beat-locked cuts on the session tempo with section markers and performance coverage.',
    },
    {
      id: 'stream',
      label: 'Social Streaming',
      description:
        'Live overlays, audience-safe framing, and marathon broadcast sessions.',
    },
    {
      id: 'vlog',
      label: 'Vlogs',
      description:
        'Fast creator edits, story pacing, and mobile-first delivery presets.',
    },
  ];

  aiFeedback = signal(
    'S.M.U.V.E 2.0 Cinema Engine Offline. Initialize for executive visual capture.'
  );
  private destroyed = false;

  private canvasCtx: CanvasRenderingContext2D | null = null;
  private animFrame: number | null = null;
  private readonly destroyRef = inject(DestroyRef);
  /** Watches the routed scroller's height while a monitor fit is active. */
  private monitorStripObserver: ResizeObserver | null = null;
  private monitorStripScroller: HTMLElement | null = null;
  /** Throttles paint-failure logging so a persistent fault cannot flood it. */
  private lastPaintErrorAt = 0;
  /**
   * Detached master raster used while a take is recording. The preview stays
   * capped and keeps its operator HUD; this surface is painted clean and at the
   * preset's real resolution, and it is what the recorder captures.
   */
  private exportCanvas: HTMLCanvasElement | null = null;
  private exportCtx: CanvasRenderingContext2D | null = null;
  private exportActive = false;
  /** Clips already tapped for audio, so an element is never wired twice. */
  private readonly clipAudioRouted = new WeakSet<HTMLVideoElement>();
  /**
   * Decoded <img>/<video> elements keyed by clip url so the preview paints the
   * clip's real media instead of an abstract gradient.
   */
  private readonly mediaCache = new Map<
    string,
    HTMLImageElement | HTMLVideoElement
  >();
  /** Object URLs minted by this component (camera takes) — revoked on destroy. */
  private readonly ownedObjectUrls = new Set<string>();
  /** Take downloads, named for the container the recorder actually produced. */
  private readonly takeFileNames = new Map<string, string>();
  /**
   * Footage that arrived with a project opened this session, keyed by the id on
   * the clip. Clips made in this session are not listed here: their bytes are
   * still reachable through their own object url, and are read at save time.
   */
  private readonly mediaBlobs = new Map<string, Blob>();
  private mediaCounter = 0;
  activePreset = computed(() => this.videoEngine.deliveryPreset());
  /** Effective viewer limits: preset defaults unless the broadcaster tuned them. */
  viewerHealthLimits = computed(() =>
    this.viewerHealthSettings.thresholdsFor(this.activePreset()),
  );
  viewerHealthCustomized = computed(() =>
    this.viewerHealthSettings.isCustomized(this.activePreset().id),
  );
  viewerHealthHasOverrides = computed(() =>
    this.viewerHealthSettings.hasOverrides(),
  );
  viewerHealthOverrideCount = computed(() =>
    this.viewerHealthSettings.overrideCount(),
  );
  viewerHealthUndoAvailable = computed(() =>
    this.viewerHealthSettings.canUndoClearAll(),
  );
  /** Text mirrored into the editor's polite live region. */
  viewerHealthAnnouncement = signal('');
  /** Same explanation the relay strip shows, kept beside the editor inputs. */
  viewerHealthExplanation = computed(() => {
    const limits = this.viewerHealthLimits();
    return `Fair above ${limits.rttFairMs} ms RTT or below ${limits.kbpsFair} kbps; poor above ${limits.rttPoorMs} ms or below ${limits.kbpsPoor} kbps.`;
  });
  /**
   * The canvas remains the compositing/export surface, but a native video
   * element is the playback surface. Native controls are important on Android
   * Chrome: they provide seek, fullscreen, volume and a user-gesture playback
   * path that a canvas can never provide.
   */
  activeVideoClip = computed(() =>
    this.videoEngine
      .getActiveClips(this.videoEngine.currentTime())
      .find((clip) => clip.type === 'video' && !!clip.url) ?? null
  );
  activePlayerUrl = computed(() => this.activeVideoClip()?.url ?? null);
  productionBlueprint = computed(() => {
    const preset = this.activePreset();
    const clipCount = this.videoEngine
      .tracks()
      .reduce((total, track) => total + track.clips.length, 0);
    const workflow =
      preset.mode === 'movie'
        ? 'feature narrative'
        : preset.mode === 'music'
          ? 'beat-locked music video'
          : preset.mode === 'stream'
            ? 'live social broadcast'
            : 'creator vlog session';

    return {
      runtimeLabel: this.formatRuntime(preset.duration),
      targetLabel: preset.target,
      formatLabel: `${preset.aspectRatio} · ${preset.width}×${preset.height}`,
      laneLabel: `${this.videoEngine.tracks().length} lanes · ${clipCount} active clip${clipCount === 1 ? '' : 's'}`,
      summary: `S.M.U.V.E is staging a ${workflow} workflow with ${preset.name} as the active delivery master.`,
    };
  });
  productionDirectives = computed<ProductionDirective[]>(() => {
    const preset = this.activePreset();
    const directivesByMode: Record<ProductionMode, ProductionDirective[]> = {
      movie: [
        {
          title: 'Scene coverage',
          detail:
            'Map hero shots, inserts, and transition plates so the long-form story never loses continuity.',
        },
        {
          title: 'Score discipline',
          detail:
            'Use the global score lane for emotional arcs while dialogue and effects stay clean.',
        },
        {
          title: 'Delivery master',
          detail: `Protect ${preset.aspectRatio} framing and render for ${preset.target}.`,
        },
      ],
      music: [
        {
          title: 'Cut to the bar',
          detail: `The grid is locked to ${this.videoEngine.bpm().toFixed(1)} BPM — land scene changes on bar lines so the edit breathes with the song.`,
        },
        {
          title: 'Section coverage',
          detail:
            'Mark intro, verse, chorus and bridge, then give each section its own visual language.',
        },
        {
          title: 'Performance + B-roll',
          detail: `Alternate straight-to-camera takes with inserts and cut them for ${preset.target}.`,
        },
      ],
      stream: [
        {
          title: 'Overlay safe zone',
          detail:
            'Keep host framing inside the guide area so chat, widgets, and titles never cover key visuals.',
        },
        {
          title: 'Segment pacing',
          detail:
            'Structure the timeline into cold open, live core, and replay-ready cutdown sections.',
        },
        {
          title: 'Multi-platform cut',
          detail: `Capture a stream master and clip trims for ${preset.target}.`,
        },
      ],
      vlog: [
        {
          title: 'Hook early',
          detail:
            'Lead with the strongest visual moment in the first 5–10 seconds to improve retention.',
        },
        {
          title: 'B-roll rhythm',
          detail:
            'Alternate talking head clips with inserts, captions, and overlays to keep energy up.',
        },
        {
          title: 'Fast publish',
          detail: `Use ${preset.name} to keep edit-to-upload turnaround tight for ${preset.target}.`,
        },
      ],
    };

    return directivesByMode[preset.mode];
  });

  /** Single honest transport readout for the preview HUD. */
  transportLabel = computed(() => {
    if (this.camera.isRecording()) {
      return `REC ${this.camera.recordingSeconds()}s`;
    }
    if (this.camera.isLive()) return 'Camera Live';
    return this.videoEngine.isPlaying() ? 'Playing' : 'Standby';
  });
  transportActive = computed(
    () =>
      this.camera.isRecording() ||
      this.camera.isLive() ||
      this.videoEngine.isPlaying()
  );

  /** True while the monitor is showing the live camera viewfinder. */
  showCameraSurface = computed(() => this.monitorSource() === 'camera');
  /** True while the monitor is showing the timeline composite. */
  showProgramSurface = computed(() => this.monitorSource() === 'program');
  /** What the monitor's resolution badge reports for the active surface. */
  monitorResolutionLabel = computed(() => {
    if (this.showCameraSurface()) return this.camera.qualityLabel();
    const preset = this.activePreset();
    return `${preset.aspectRatio} · ${preset.width}×${preset.height}`;
  });
  /** Stills and takes kept on the deck this session. */
  captureCount = computed(() => this.deckCaptures().length);

  // ── Timeline geometry ──────────────────────────────────────────────────

  /** Real zoom: pixel density changes, the visible window follows the scroll. */
  pxPerSecond = computed(
    () => TIMELINE_BASE_PX_PER_SECOND * this.zoomLevel()
  );
  timelineWidthPx = computed(() =>
    Math.max(600, this.videoEngine.duration() * this.pxPerSecond())
  );

  /** Clip the Tab order lands on first; moved by the arrow keys. */
  readonly rovingClipId = signal<string | null>(null);

  /** Clips in the order the lanes draw them: lane by lane, left to right. */
  private readonly keyboardClipOrder = computed<VideoClip[]>(() =>
    this.videoEngine
      .tracks()
      .flatMap((track) =>
        [...track.clips].sort((a, b) => a.startTime - b.startTime)
      )
  );

  /**
   * The single clip carrying `tabindex="0"`.
   *
   * A feature-length timeline holds hundreds of clips; making every one of them
   * a tab stop buried the rest of the Lab behind the timeline. One clip stays
   * tabbable and the arrow keys walk the rest, so Tab leaves the timeline
   * instead of stepping through it.
   */
  readonly tabbableClipId = computed(() => {
    const order = this.keyboardClipOrder();
    const wanted = this.rovingClipId();
    if (wanted && order.some((clip) => clip.id === wanted)) return wanted;
    return order[0]?.id ?? null;
  });

  /** Beat/bar lines for the visible window, thinned so the DOM stays light. */
  rulerTicks = computed<RulerTick[]>(() => {
    const { start, span } = this.timelineViewport();
    const pxPerSecond = this.pxPerSecond();
    const ticks = this.videoEngine.beatTicks(start, start + span, MAX_RULER_TICKS);
    if (ticks.length > 0) return this.labelRulerTicks(ticks, pxPerSecond);
    // Too dense (or zoomed far out): fall back to whole bars only.
    const bar = this.videoEngine.barSeconds();
    if (!Number.isFinite(bar) || bar <= 0) return [];
    const from = Math.max(0, start);
    const to = start + span;
    const lines: BeatTick[] = [];
    for (let barIndex = Math.ceil(from / bar); barIndex * bar <= to; barIndex += 1) {
      lines.push({ time: barIndex * bar, index: barIndex * 4, isBar: true });
      if (lines.length >= MAX_RULER_TICKS) break;
    }
    return this.labelRulerTicks(lines, pxPerSecond);
  });

  /**
   * Keep every beat line, but print numbers only on bars far enough apart to
   * read. The stride doubles as zoom drops so spacing stays at 32px or more.
   */
  private labelRulerTicks(
    ticks: BeatTick[],
    pxPerSecond: number
  ): RulerTick[] {
    if (!ticks.some((tick) => tick.isBar)) {
      let lastLabelX = Number.NEGATIVE_INFINITY;
      return ticks.map((tick) => {
        const x = tick.time * pxPerSecond;
        const showLabel = x - lastLabelX >= MIN_RULER_LABEL_GAP_PX;
        if (showLabel) lastLabelX = x;
        return { ...tick, showLabel };
      });
    }
    const barPx = this.videoEngine.barSeconds() * pxPerSecond;
    let stride = 1;
    while (
      Number.isFinite(barPx) &&
      barPx > 0 &&
      barPx * stride < MIN_RULER_LABEL_GAP_PX &&
      stride < 1024
    ) {
      stride *= 2;
    }
    return ticks.map((tick) => ({
      ...tick,
      showLabel: tick.isBar && tick.index % (4 * stride) === 0,
    }));
  }

  /** Screen-reader values for the ruler slider, rounded to hundredths. */
  readonly rulerTimeMax = computed(() =>
    Math.round(Math.max(0, this.videoEngine.duration()) * 100) / 100
  );
  readonly rulerTimeNow = computed(() =>
    Math.min(
      this.rulerTimeMax(),
      Math.round(Math.max(0, this.videoEngine.currentTime()) * 100) / 100
    )
  );
  readonly rulerValueText = computed(() =>
    this.describeRulerTime(this.rulerTimeNow())
  );

  /** Markers inside the visible window (a 2-hour film can hold hundreds). */
  visibleMarkers = computed<SceneMarker[]>(() => {
    const { start, span } = this.timelineViewport();
    const end = start + span;
    return this.videoEngine
      .sortedMarkers()
      .filter((marker) => marker.time >= start && marker.time <= end);
  });

  /** The clip currently under edit, re-read from the engine so it stays live. */
  selectedClip = computed<VideoClip | null>(() => {
    const id = this.selectedClipId();
    if (!id) return null;
    return this.videoEngine.findClip(id);
  });
  selectedClipLane = computed(
    () => this.selectedClip()?.trackId ?? null
  );
  /** Scene authoring target: only a clip that already carries a CGI layer. */
  selectedCgiScene = computed<CgiSceneSettings | null>(
    () => this.selectedClip()?.effects.cgiScene ?? null,
  );
  /**
   * A locked lane refuses every other timeline edit, so it has to refuse scene
   * authoring too: without this the panel rewrote a clip the operator had
   * pinned, and the change only showed up after the next unlock.
   */
  readonly selectedCgiLaneLocked = computed(() => {
    const clip = this.selectedClip();
    if (!clip?.effects.cgiScene) return false;
    return this.videoEngine.trackOfClip(clip.id)?.locked === true;
  });
  /** Timeline time where the authored CGI clip's own zero sits. */
  private readonly cgiClipOffset = computed(() => {
    const clip = this.selectedClip();
    if (!clip?.effects.cgiScene) return null;
    return clip.startTime + Math.max(0, Number(clip.effects.trimStart) || 0);
  });
  /**
   * Surface trouble for the selected CGI clip: null while it is healthy, so
   * the badge and note only appear for a start in progress or a failure.
   */
  readonly cgiSurfaceStatus = computed(() => {
    const scene = this.selectedCgiScene();
    if (!scene?.enabled) return null;
    const status = this.cgiRenderer.status();
    return status === 'starting' || status === 'failed' ? status : null;
  });
  readonly cgiSurfaceDetail = this.cgiRenderer.statusDetail;

  /** A model that failed to load is called out where the operator stages it. */
  readonly cgiModelFailureNote = computed(() => {
    const failed = this.cgiRenderer.failedModels();
    if (!failed.length) return null;
    return failed.length === 1
      ? '1 CGI MODEL COULD NOT BE READ — IT WILL BE MISSING FROM PREVIEW AND THE MASTER. REPLACE THE FILE OR REMOVE THE LAYER.'
      : `${failed.length} CGI MODELS COULD NOT BE READ — THEY WILL BE MISSING FROM PREVIEW AND THE MASTER. REPLACE THE FILES OR REMOVE THE LAYERS.`;
  });
  /**
   * Whether the monitor badge is showing its reason. A touch screen has no
   * hover, so the badge itself has to open the line that the title only hints at.
   */
  readonly cgiReasonOpen = signal(false);
  /** Polite live-region text for the 3D stage's transitions. */
  cgiSurfaceAnnouncement = signal('');

  toggleCgiReason(): void {
    if (this.cgiSurfaceStatus() !== 'failed') return;
    this.cgiReasonOpen.update((open) => !open);
  }

  /** Rebuild the 3D stage now rather than waiting for the renderer's backoff. */
  retryCgiSurface(): void {
    this.cgiReasonOpen.set(false);
    this.cgiRenderer.retrySurface();
  }
  /**
   * Clip-local playhead for CGI keyframe authoring: the same time the renderer
   * resolves the scene at, so a key lands on the frame the operator sees.
   */
  /** Visible seconds of the selected CGI layer, the span a key can live in. */
  private readonly cgiVisibleDuration = computed(() => {
    const clip = this.selectedClip();
    if (!clip?.effects.cgiScene) return 0;
    const trimStart = Math.max(0, Number(clip.effects.trimStart) || 0);
    const trimEnd = Math.max(0, Number(clip.effects.trimEnd) || 0);
    return Math.max(
      MIN_ACTIVE_CLIP_DURATION,
      clip.duration - trimStart - trimEnd,
    );
  });
  /**
   * Whether the playhead is parked inside the selected layer. Authoring a key
   * with the playhead outside it writes a key that can never be seen, so the
   * panel uses this to refuse instead.
   */
  readonly cgiPlayheadInClip = computed(() => {
    const offset = this.cgiClipOffset();
    if (offset === null) return false;
    const local = this.videoEngine.currentTime() - offset;
    return local >= -1e-6 && local <= this.cgiVisibleDuration() + 1e-6;
  });
  cgiPlayhead = computed(() => {
    const offset = this.cgiClipOffset();
    if (offset === null) return 0;
    // Clamped to the layer: the label must never promise a key outside it.
    return Math.min(
      this.cgiVisibleDuration(),
      Math.max(0, this.videoEngine.currentTime() - offset),
    );
  });
  /** Park the playhead on a key so the monitor shows the frame it edits. */
  seekToCgiKey(localTime: number): void {
    const offset = this.cgiClipOffset();
    if (offset === null) return;
    const local = Math.min(
      this.cgiVisibleDuration(),
      Math.max(0, localTime),
    );
    this.videoEngine.seek(offset + local);
  }
  /**
   * Shot length in bars.
   *
   * Bars are the unit a music-video cut is actually planned in, and the engine
   * already derived this with nothing asking for it — the toolbar reported
   * seconds only, which is the right unit for a film and the wrong one for a
   * cut that has to land on the song.
   */
  selectedClipBars = computed(() => {
    const clip = this.selectedClip();
    if (!clip) return '';
    const bars = this.videoEngine.barsForDuration(clip.duration);
    return `${bars} ${bars === 1 ? 'bar' : 'bars'}`;
  });
  clipCount = computed(() =>
    this.videoEngine.tracks().reduce((total, track) => total + track.clips.length, 0)
  );
  /** Total clips in a lane that no longer has room for the current playhead. */
  trackOptions = computed(() =>
    this.videoEngine.tracks().map((track) => ({
      id: track.id,
      name: track.name,
      locked: track.locked,
    }))
  );
  lowerThird = computed(() => this.videoEngine.lowerThird());
  countdownLabel = computed(() => this.videoEngine.countdownLabel());
  broadcastStream = computed(() => this.liveStream.currentStream());
  /** The single next action for the Broadcast Kit checklist. */
  broadcastNextStep = computed(() => {
    const stream = this.broadcastStream();
    if (stream?.active) {
      if (!this.liveStream.ownsBroadcast()) {
        return 'THIS TAB IS WATCHING — USE RESUME HERE TO TAKE OVER CAPTURE.';
      }
      if (this.liveVideo.hostFeedMissing()) {
        return 'CAPTURE IS MISSING — RETRY CAMERA/MIC OR END THE BROADCAST.';
      }
      return 'LIVE — COPY THE VIEWER LINK OR END THE BROADCAST WHEN DONE.';
    }
    if (this.liveStream.pendingGolive()) {
      return 'FINISH THE AUTHORIZATION WINDOW TO START THE PUSH.';
    }
    if (this.social.previewStarting()) {
      return 'WAITING FOR CAMERA OR SCREEN PERMISSION — PREVIEW IS NOT LIVE YET.';
    }
    if (this.social.previewActive()) {
      return `PREVIEW IS LIVE — PRESS GO LIVE FOR ${this.livePlatform().toUpperCase()} WHEN THE FRAME AND AUDIO ARE RIGHT.`;
    }
    return 'NEXT: PREVIEW CAMERA OR SCREEN, THEN GO LIVE.';
  });
  /**
   * On air with no capture running: viewers get a room with nothing in it.
   * Same source of truth as Tha Spot, so both consoles warn alike.
   */
  hostFeedMissing = computed(
    () => !!this.broadcastStream()?.active && this.liveVideo.hostFeedMissing()
  );
  /** One-tap capture retry from the on-air warning. */
  async retryHostCapture(): Promise<void> {
    await this.liveVideo.retryHostFeed();
  }
  templates = [
    {
      name: 'Cinematic Noir',
      prompt: 'film noir style, high contrast, dramatic shadows',
    },
    {
      name: 'Vaporwave Dreams',
      prompt: '80s aesthetic, refined-glow pink and teal, lo-fi textures',
    },
    {
      name: 'pro-gradepunk Grit',
      prompt: 'futuristic city, rain-slicked streets, refined-glow lights',
    },
    {
      name: 'Ethereal Clouds',
      prompt: 'soft lighting, dreamlike atmosphere, pastel colors',
    },
  ];

  constructor() {
    // Decide before the first paint whether the empty timeline is about to be
    // replaced, then reopen the last project through the normal project path.
    this.resumingProject.set(this.cinemaProjects.hasResumableProject());
    void this.resumeLastProject().then(() => this.restoreUnsavedDraft());
    this.restoreTransparentExportPreference();
    void this.detectAlphaExportSupport();
    // A reload during a broadcast must bring the ON AIR strip, viewer link and
    // END control back instead of orphaning the server row.
    void this.liveStream.restoreActiveStream();
    // Publish the captured camera/mic to viewers for as long as this tab owns
    // the broadcast. Other tabs restore only the ON AIR strip and the RESUME
    // control, so they never compete for the room.
    effect(() => {
      const stream = this.liveStream.currentStream();
      const owns = this.liveStream.ownsBroadcast();
      const replaced = this.liveVideo.hostReplacedFor(stream);
      if (stream && owns && !replaced) this.liveVideo.startHosting(stream);
      else this.liveVideo.stopHosting();
    });
    // Judge each viewer against the active preset's limits, including any
    // per-preset override saved in the Broadcast Kit.
    effect(() => {
      const preset = this.videoEngine.deliveryPreset();
      const thresholds = this.viewerHealthSettings.thresholdsFor(preset);
      this.liveVideo.setViewerHealthThresholds(
        thresholds,
        this.viewerHealthSettings.isCustomized(preset.id)
          ? `${preset.name} · custom`
          : preset.name,
      );
    });

    // Track the one layout where the section disclosures apply. `matchMedia`
    // rather than a width read: it fires on exactly the boundary the stylesheet
    // uses, and it survives rotation and keyboard-driven resizes.
    if (typeof window !== 'undefined' && window.matchMedia) {
      const stacked = window.matchMedia('(max-width: 1023.98px)');
      this.isStackedLayout.set(stacked.matches);
      const onStackedChange = (event: MediaQueryListEvent) =>
        this.isStackedLayout.set(event.matches);
      stacked.addEventListener('change', onStackedChange);
      inject(DestroyRef).onDestroy(() =>
        stacked.removeEventListener('change', onStackedChange)
      );
    }

    // Pinch state teardown rides DestroyRef so it stays beside the pinch code
    // above without touching the (long) ngOnDestroy block.
    inject(DestroyRef).onDestroy(() => this.disposePinch());

    // A reason left open while the monitor scrolls away is stale by the time
    // the host returns, so close it once its line leaves the viewport.
    if (typeof document !== 'undefined') {
      const closeWhenMonitorLeaves = () => {
        if (!this.cgiReasonOpen()) return;
        const line = document.querySelector('#cgi-surface-reason');
        if (!line) return;
        const rect = line.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight) {
          this.cgiReasonOpen.set(false);
        }
      };
      document.addEventListener('scroll', closeWhenMonitorLeaves, true);
      inject(DestroyRef).onDestroy(() =>
        document.removeEventListener('scroll', closeWhenMonitorLeaves, true),
      );
    }

    // A failed 3D stage is only useful news if its note is in front of the
    // host: unfold the FX matrix and bring the note into view, so RETRY is
    // reachable instead of folded away with the rest of the controls. The
    // fold the host chose is remembered and restored once the stage is healthy.
    let revealedSurfaceFailure = false;
    let openedFxForFailure = false;
    let announcedSurfaceFailure = false;
    effect(() => {
      if (this.cgiSurfaceStatus() !== 'failed') {
        revealedSurfaceFailure = false;
        this.cgiReasonOpen.set(false);
        if (announcedSurfaceFailure) {
          announcedSurfaceFailure = false;
          this.cgiSurfaceAnnouncement.set('The 3D stage is rendering again.');
        }
        if (!openedFxForFailure) return;
        openedFxForFailure = false;
        if (this.isStackedLayout() && !this.isSectionCollapsed('fx')) {
          this.toggleSection('fx');
        }
        return;
      }
      if (revealedSurfaceFailure) return;
      revealedSurfaceFailure = true;
      announcedSurfaceFailure = true;
      this.cgiSurfaceAnnouncement.set(
        `The 3D stage failed. ${
          this.cgiSurfaceDetail() || 'The GPU did not answer.'
        } Retry is available in the monitor controls.`,
      );
      openedFxForFailure = this.isSectionCollapsed('fx');
      if (openedFxForFailure) this.toggleSection('fx');
      // Instant rather than smooth: the failing frame can repaint the editor
      // while a smooth scroll is still running, which leaves the note behind.
      setTimeout(() => {
        const note = document.querySelector('.cgi-surface-note');
        note?.scrollIntoView?.({ block: 'center' });
      }, 220);
    });

    effect(() => {
      const isPlaying = this.videoEngine.isPlaying();
      if (isPlaying) {
        this.aiFeedback.set('BROADCAST LIVE. Dominating the digital airwaves.');
      }
    });

    // Follow the camera onto the CAMERA surface as it comes up, and hand the
    // monitor back to the timeline when it is released. Reacting to the service
    // rather than to one button means every start path — deck, sidebar, retry,
    // hot-plugged device — lands on a visible picture.
    let cameraWasLive = false;
    effect(() => {
      const live = this.camera.isLive();
      if (live === cameraWasLive) return;
      cameraWasLive = live;
      this.monitorSource.set(live ? 'camera' : 'program');
      if (live) {
        this.clearMonitorFit();
      } else {
        this.revealMonitorFit('program', true);
      }
    });

    // Every live camera surface — started from the empty viewfinder, the deck
    // shutter, a hotkey or a retry, on portrait phones, landscape phones and
    // desktop — lands with the monitor top edge, flip button and HUD inside the
    // routed scroller strip. Leaving the live camera surface drops the measured
    // height cap again.
    effect(() => {
      if (this.showCameraSurface() && this.camera.isLive()) {
        this.revealMonitorFit('camera');
      } else {
        this.disconnectMonitorStripObserver();
        this.clearMonitorFit();
      }
    });

    // The fit depends on the viewport, not just the live state: rotating a live
    // phone from portrait to short landscape must reveal the strip, and
    // rotating back must drop the inline height cap and keep the monitor in
    // view. PROGRAM on short landscape phones refits the same way. The scroller
    // animates its height, so observe it as well.
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      const refitMonitorSurface = () => {
        if (this.showCameraSurface() && this.camera.isLive()) {
          this.revealMonitorFit('camera');
        } else if (this.showProgramSurface()) {
          this.revealMonitorFit('program', true);
        }
      };
      window.addEventListener('resize', refitMonitorSurface);
      window.addEventListener('orientationchange', refitMonitorSurface);
      this.destroyRef.onDestroy(() => {
        window.removeEventListener('resize', refitMonitorSurface);
        window.removeEventListener('orientationchange', refitMonitorSurface);
        this.disconnectMonitorStripObserver();
      });
    }

    // Keep the native player aligned with the active timeline clip. This is
    // intentionally an effect rather than a one-time init: changing clips,
    // scrubbing and reopening a project must all update the player immediately.
    effect(() => {
      void this.activePlayerUrl();
      void this.videoEngine.currentTime();
      void this.videoEngine.isPlaying();
      this.syncNativePlayer();
    });

    // Keep the video sink bound to whatever stream the camera service holds.
    effect(() => {
      void this.camera.stream();
      this.syncCameraElement();
    });

    // Switching delivery preset — or arming a social cutdown — changes the
    // aspect ratio, so the program monitor's backing store has to follow it.
    effect(() => {
      void this.activePreset();
      void this.cutdownAspect();
      this.syncPreviewResolution();
    });

    // Broadcast cue reaching zero is the one moment the transport rolls without
    // the operator touching anything — say so instead of rolling silently.
    effect(() => {
      const fired = this.videoEngine.cueFired();
      if (fired === 0) return;
      this.aiFeedback.set(
        'CUE FIRED. TRANSPORT ROLLING — BROADCAST IS LIVE, HOLD THE FRAME.'
      );
    });

    // Track the edit itself, not the transport: scrubbing or playing must never
    // become an undo step. Changes are grouped over a short window so typing a
    // lower third is one step rather than one per keystroke.
    effect(() => {
      const signature = this.projectContentSignature();
      if (this.lastHistorySignature === null) {
        this.lastHistorySignature = signature;
        this.lastHistoryEntry = this.captureHistoryEntry();
        return;
      }
      if (this.applyingHistory) {
        this.lastHistorySignature = signature;
        return;
      }
      if (signature === this.lastHistorySignature) return;
      // The edit is undoable the instant it lands; the commit timer only
      // decides where one grouped step ends.
      this.canUndo.set(true);
      this.canRedo.set(false);
      this.scheduleHistoryCommit();
    });
  }

  ngAfterViewInit() {
    // Size the backing store before the context is created: assigning
    // `canvas.width` resets the 2D context.
    this.syncPreviewResolution();
    this.canvasCtx = this.previewCanvas.nativeElement.getContext('2d');
    this.tuneContext(this.canvasCtx);
    this.syncCameraElement();
    this.syncNativePlayer();
    this.syncTimelineViewport();
    this.observeTimelineResize();
    this.startCanvasLoop();
    this.fitIdleProgramMonitor();
  }

  /**
   * Fit the idle PROGRAM monitor on first load for short landscape phones.
   * The shell's enter animation moves the monitor while it runs, and late web
   * fonts can shift layout above it; refit after each settles. Tall viewports
   * keep the page at the top.
   */
  private fitIdleProgramMonitor(): void {
    if (!this.isShortMonitorViewport()) return;
    this.revealMonitorFit('program');
    const refit = () => {
      if (this.destroyed || !this.isShortMonitorViewport()) return;
      this.revealMonitorFit('program');
    };
    const shell = this.stageSurface?.nativeElement.closest('.cinema-shell');
    if (shell) {
      const onShellAnimationEnd = (event: AnimationEvent) => {
        if (event.target !== shell) return;
        shell.removeEventListener('animationend', onShellAnimationEnd);
        refit();
      };
      shell.addEventListener('animationend', onShellAnimationEnd);
      this.destroyRef.onDestroy(() =>
        shell.removeEventListener('animationend', onShellAnimationEnd)
      );
    }
    if (typeof document !== 'undefined' && document.fonts?.addEventListener) {
      const onFontsDone = () => refit();
      document.fonts.addEventListener('loadingdone', onFontsDone);
      this.destroyRef.onDestroy(() =>
        document.fonts.removeEventListener('loadingdone', onFontsDone)
      );
    }
  }

  /**
   * Re-measure the timeline window when its box changes size.
   *
   * `timelineViewport` was only recomputed on scroll and zoom, so a phone
   * rotated to landscape (or a desktop window resized) kept ticking the ruler
   * for the old width until the operator scrolled the lane.
   */
  private observeTimelineResize(): void {
    const scroller = this.timelineScroller?.nativeElement;
    if (!scroller) return;
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() =>
        this.syncTimelineViewport(scroller)
      );
      observer.observe(scroller);
      this.destroyRef.onDestroy(() => observer.disconnect());
      return;
    }
    if (typeof window === 'undefined') return;
    const onResize = () => this.syncTimelineViewport(scroller);
    window.addEventListener('resize', onResize);
    this.destroyRef.onDestroy(() =>
      window.removeEventListener('resize', onResize)
    );
  }

  /**
   * Give the program monitor a real resolution derived from the active delivery
   * preset. Without this the canvas keeps the default 300×150 backing store, so
   * the camera feed is composited into a thumbnail, the HUD/lower thirds are
   * scaled up until they are illegible, and the export master is 300×150.
   */
  private syncPreviewResolution(): void {
    const canvas = this.previewCanvas?.nativeElement;
    if (!canvas) return;
    const cutdown = this.cutdownAspect();
    const preset = this.activePreset();
    const ratio = cutdown
      ? this.parseRatio(cutdown.ratio)
      : this.resolveAspectRatio(preset);
    const targetWidth = cutdown ? cutdown.width : preset.width;
    const width = Math.max(
      2,
      Math.min(PREVIEW_MAX_EDGE, targetWidth || PREVIEW_MAX_EDGE)
    );
    const height = Math.max(2, Math.round(width / ratio));
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    // Re-acquiring is a no-op, but keeps the reference valid on hosts that
    // return a fresh context after a resize.
    this.canvasCtx = canvas.getContext('2d');
  }

  /** Numeric width:height from a `"9:16"`-style ratio string. */
  private parseRatio(ratio: string): number {
    const [rawWidth, rawHeight] = (ratio ?? '').split(':');
    const width = Number(rawWidth);
    const height = Number(rawHeight);
    if (width > 0 && height > 0) return width / height;
    return 16 / 9;
  }

  /** Numeric width:height for a preset, falling back to its declared pixels. */
  private resolveAspectRatio(preset: DeliveryPreset): number {
    const [rawWidth, rawHeight] = (preset.aspectRatio ?? '').split(':');
    const width = Number(rawWidth);
    const height = Number(rawHeight);
    if (width > 0 && height > 0) return width / height;
    if (preset.width > 0 && preset.height > 0) return preset.width / preset.height;
    return 16 / 9;
  }

  /**
   * Every surface in this module resamples: 4K source media lands in a 1080p
   * monitor, and a 4K master is mirrored into a phone-sized preview. Chrome's
   * default smoothing quality is `low`, so ask for `high` once per context.
   */
  private tuneContext(ctx: CanvasRenderingContext2D | null): void {
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    try {
      ctx.imageSmoothingQuality = 'high';
    } catch {
      // Older hosts ignore the property; smoothing stays on.
    }
  }

  /**
   * Master raster for the next take.
   *
   * Starts from the preset's own geometry (or the armed cutdown), then trims it
   * to the requested rung and the device ceiling. A preset is never upscaled: a
   * 1080p preset asked for 4K stays 1080p rather than shipping interpolated
   * pixels called a master.
   */
  private resolveExportDimensions(): { width: number; height: number } {
    const cutdown = this.cutdownAspect();
    const preset = this.activePreset();
    const ratio = cutdown
      ? this.parseRatio(cutdown.ratio)
      : this.resolveAspectRatio(preset);
    const declaredWidth = cutdown ? cutdown.width : preset.width;
    const declaredHeight = Math.round(
      (declaredWidth || PREVIEW_MAX_EDGE) / (ratio || 16 / 9)
    );
    const longEdge = Math.max(declaredWidth, declaredHeight);
    const budget = Math.min(longEdge, this.resolveExportEdge());
    const scale = longEdge > 0 ? Math.min(1, budget / longEdge) : 1;
    let width = Math.max(2, Math.round((declaredWidth * scale) / 2) * 2);
    let height = Math.max(2, Math.round((declaredHeight * scale) / 2) * 2);
    // Whole-raster guard: a very wide frame can pass the edge test and still be
    // more canvas than the host can composite at frame rate.
    const pixels = width * height;
    if (pixels > EXPORT_MAX_PIXELS) {
      const squeeze = Math.sqrt(EXPORT_MAX_PIXELS / pixels);
      width = Math.max(2, Math.round((width * squeeze) / 2) * 2);
      height = Math.max(2, Math.round((height * squeeze) / 2) * 2);
    }
    return { width, height };
  }

  /**
   * Longest edge the master may use. `auto` reads the device instead of
   * guessing: a phone whose browser reports 4 GB cannot composite a 4K frame at
   * 30 fps, and silently trying is what turns a take into a slideshow.
   */
  private resolveExportEdge(): number {
    const scale = this.exportScale();
    if (scale !== 'auto') {
      return Math.min(EXPORT_MAX_EDGE, EXPORT_SCALE_EDGES[scale]);
    }
    const memory = Number(typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined);
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const edge = Number.isFinite(memory) && memory > 0 ? (memory <= 2 ? 1280 : memory <= 4 ? 1920 : memory <= 8 ? 2560 : 3840) : coarse ? 2560 : 3840;
    return Math.min(EXPORT_MAX_EDGE, edge);
  }

  // ── Timeline viewport (zoom + scroll) ─────────────────────────────────

  /** Recompute the visible window from the scroll container's own geometry. */
  onTimelineScroll(event: Event): void {
    this.syncTimelineViewport(event.target as HTMLElement | null);
  }

  private syncTimelineViewport(el?: HTMLElement | null): void {
    const scroller = el ?? this.timelineScroller?.nativeElement;
    if (!scroller) return;
    const pxPerSecond = this.pxPerSecond();
    if (pxPerSecond <= 0) return;
    this.timelineViewport.set({
      start: scroller.scrollLeft / pxPerSecond,
      span: Math.max(1, scroller.clientWidth) / pxPerSecond,
    });
  }

  private timeAtClientX(clientX: number, rect: { left: number }): number {
    const pxPerSecond = this.pxPerSecond();
    if (pxPerSecond <= 0) return 0;
    return Math.max(
      0,
      Math.min(this.videoEngine.duration(), (clientX - rect.left) / pxPerSecond)
    );
  }

  /**
   * Click anywhere on a lane to move the playhead. The time comes from the
   * lane's own pixel density, so the mapping stays exact while scrolled or
   * zoomed instead of assuming the whole timeline fits the viewport.
   */
  seekFromTimelineEvent(event: MouseEvent): void {
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0) return;
    this.videoEngine.seek(this.timeAtClientX(event.clientX, rect));
  }

  /**
   * Timeline click handler: a tap seeks, but the synthetic click that follows
   * a completed drag (clip move, ruler scrub) must not yank the playhead to
   * the release point. Drags set `suppressedClickPointerId`; the next click
   * consumes that marker and is swallowed.
   */
  onTimelineClick(event: MouseEvent): void {
    if (this.consumeClickSuppression()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.seekFromTimelineEvent(event);
  }

  /**
   * Keyboard seeking from the focused ruler. The arrows step one frame
   * (Shift steps one second), and Home/End jump to the ends. Handled keys stop
   * here so the window transport map does not step the playhead twice.
   */
  onRulerKeydown(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      this.stepPlayhead(event.shiftKey ? -1 : -FRAME_STEP_SECONDS);
      return;
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      this.stepPlayhead(event.shiftKey ? 1 : FRAME_STEP_SECONDS);
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      this.videoEngine.seek(
        event.key === 'Home' ? 0 : this.videoEngine.duration()
      );
      this.centerOnPlayhead();
    }
  }

  /**
   * Marker press: stop the timeline/pinch handlers from seeing the gesture and
   * clear any stale drag-click suppression. A ruler drag can end without its
   * synthetic click on Android, and without this guard the next marker tap
   * would be swallowed as if it were that missing click.
   */
  onMarkerPointerDown(event: Event): void {
    event.stopPropagation();
    this.suppressedClickPointerId = null;
  }

  /** Marker tap — same suppression contract as the ruler. */
  onMarkerClick(event: MouseEvent, markerId: string): void {
    event.stopPropagation();
    if (this.consumeClickSuppression()) return;
    this.seekToMarker(markerId);
  }

  /** Consume the pending drag-click suppression; true when one was pending. */
  private consumeClickSuppression(): boolean {
    if (this.suppressedClickPointerId === null) return false;
    this.suppressedClickPointerId = null;
    return true;
  }

  /**
   * Press-and-drag on the ruler scrubs the playhead continuously.
   *
   * Pointer events cover mouse, pen, and Android/iOS touch with one path. The
   * primary-button guard keeps stylus palm rejection and middle/right clicks
   * from starting a scrub; touch always reports primary for a single finger.
   */
  onRulerPointerDown(event: PointerEvent): void {
    if (!event.isPrimary || event.button > 0) return;
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    // A stale suppression from a cancelled previous gesture must not eat
    // this gesture's synthetic click.
    this.suppressedClickPointerId = null;
    this.playheadDrag = {
      pointerId: event.pointerId,
      originLeft: rect.left,
      originTop: rect.top,
      originHeight: rect.height,
      moved: false,
    };
    // Capture keeps the gesture following this element even when the finger
    // drifts off the ruler — without it Android Chrome ends the drag the
    // moment the touch leaves the strip.
    target.setPointerCapture?.(event.pointerId);
    const time = this.timeAtClientX(event.clientX, { left: rect.left });
    this.videoEngine.seek(time);
    this.showScrubBubble(event.clientX, time);
  }

  /**
   * Cancel the browser's scroll gesture during a one-finger ruler scrub.
   * Chromium can drop the click of the next tap after a drag on a
   * `touch-action: none` surface unless a non-passive touchmove cancels it.
   * A second finger on the timeline scroller cancels `playheadDrag` in
   * onTimelinePointerDown, so pinch moves are left alone; a second finger
   * outside the scroller leaves the scrub running, so its moves stay cancelled.
   */
  onRulerTouchMove(event: TouchEvent): void {
    if (!this.playheadDrag) return;
    if (event.cancelable) event.preventDefault();
  }

  onRulerPointerMove(event: PointerEvent): void {
    const drag = this.playheadDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.moved = true;
    const time = this.timeAtClientX(event.clientX, { left: drag.originLeft });
    this.videoEngine.seek(time);
    this.showScrubBubble(event.clientX, time);
  }

  onRulerPointerUp(event: PointerEvent): void {
    if (!this.playheadDrag || this.playheadDrag.pointerId !== event.pointerId) return;
    const target = event.currentTarget as HTMLElement | null;
    target?.releasePointerCapture?.(event.pointerId);
    // A *dragged* scrub releases on the ruler; the browser then fires a
    // synthetic click on it, so remember the pointer for that click. A static
    // tap arms nothing: its click seeks through the timeline click handler,
    // and arming here would eat the next legitimate lane tap.
    if (this.playheadDrag.moved) {
      this.suppressedClickPointerId = event.pointerId;
    }
    this.playheadDrag = null;
    this.scrubBubble.set(null);
  }

  /** Keep the time bubble near the finger and inside the viewport. */
  private showScrubBubble(clientX: number, time: number): void {
    const drag = this.playheadDrag;
    if (!drag) return;
    const viewportWidth =
      typeof window === 'undefined' ? 1024 : window.innerWidth;
    const edge = 44;
    const left = Math.min(
      Math.max(clientX, edge),
      Math.max(edge, viewportWidth - edge)
    );
    const above = drag.originTop >= 48;
    this.scrubBubble.set({
      time,
      left,
      top: above ? drag.originTop - 10 : drag.originTop + drag.originHeight + 10,
      below: !above,
    });
  }

  /** Zoom out, keeping the visible window anchored on the playhead. */
  zoomOut(): void {
    this.applyZoom(Math.max(MIN_TIMELINE_ZOOM, +(this.zoomLevel() * 0.8).toFixed(2)));
  }

  /** Zoom in, keeping the visible window anchored on the playhead. */
  zoomIn(): void {
    this.applyZoom(Math.min(MAX_TIMELINE_ZOOM, +(this.zoomLevel() * 1.25).toFixed(2)));
  }

  private applyZoom(next: number): void {
    const anchor = this.videoEngine.currentTime();
    this.zoomLevel.set(next);
    // Same frame-coalesced re-anchor the pinch uses: one rAF lets Angular
    // re-lay the lane out at the new scale, then the viewport is centred on
    // the playhead. A pending anchor is superseded by a newer zoom call.
    if (this.zoomAnchorRaf !== null) cancelAnimationFrame(this.zoomAnchorRaf);
    this.zoomAnchorRaf = requestAnimationFrame(() => {
      this.zoomAnchorRaf = null;
      const scroller = this.timelineScroller?.nativeElement;
      if (!scroller) return;
      scroller.scrollLeft = Math.max(
        0,
        anchor * this.pxPerSecond() - scroller.clientWidth / 2
      );
      this.syncTimelineViewport(scroller);
    });
  }

  // ── Pinch to zoom (two-finger timeline scale) ───────────────────────

  /** Euclidean distance between the two recorded pinch contacts. */
  private pinchDistance(): number {
    const [a, b] = [...this.pinchPoints.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  /**
   * Track every contact that starts on the timeline surface. A second touch
   * converts the gesture into a pinch: the ruler scrub / clip drag in flight
   * is cancelled so the fingers never fight over the same pointer.
   */
  onTimelinePointerDown(event: PointerEvent): void {
    // A pinch that zoomed arms click suppression on release, but Android
    // Chrome often fires NO click after a two-finger gesture — the stale
    // marker would then silently eat the operator's next genuine tap-seek.
    // New surface contact discharges it, mirroring the drag paths.
    this.suppressedClickPointerId = null;
    this.pinchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pinchPoints.size !== 2) return;

    this.cancelPlayheadDrag(event.currentTarget as HTMLElement | null);
    this.cancelClipDrag(event.currentTarget as HTMLElement | null);
    this.trimDrag = null;

    const distance = this.pinchDistance();
    if (distance < PINCH_START_DISTANCE_PX) return;

    const scroller = this.timelineScroller?.nativeElement ?? null;
    const rect = scroller?.getBoundingClientRect() ?? null;
    const [a, b] = [...this.pinchPoints.values()];
    const midpointX = (a.x + b.x) / 2;
    this.pinch = {
      startDistance: distance,
      startZoom: this.zoomLevel(),
      // Without the scroller (tests, or a detached host) zoom still works;
      // only the scroll re-anchoring is skipped.
      anchorTime:
        scroller && rect
          ? (midpointX - rect.left + scroller.scrollLeft) / this.pxPerSecond()
          : 0,
      scrollerLeft: rect?.left ?? 0,
      zoomed: false,
    };
  }

  /**
   * Scale the timeline with the live finger spread, keeping the timeline time
   * under the pinch midpoint pinned to the same screen position — content
   * grows out of and shrinks into the fingers, as mobile apps do.
   */
  onTimelinePointerMove(event: PointerEvent): void {
    const point = this.pinchPoints.get(event.pointerId);
    if (!point) return;
    point.x = event.clientX;
    point.y = event.clientY;
    if (this.pinchPoints.size !== 2 || !this.pinch) return;

    const distance = this.pinchDistance();
    if (distance <= 0) return;

    const ratio = distance / this.pinch.startDistance;
    const next = Math.max(
      MIN_TIMELINE_ZOOM,
      Math.min(MAX_TIMELINE_ZOOM, +(this.pinch.startZoom * ratio).toFixed(4))
    );
    if (next !== this.zoomLevel()) this.pinch.zoomed = true;
    this.zoomLevel.set(next);

    // Re-anchor on the next frame, after Angular re-lays the lane out.
    const scroller = this.timelineScroller?.nativeElement;
    if (!scroller || this.pinchRaf !== null) return;
    this.pinchRaf = requestAnimationFrame(() => {
      this.pinchRaf = null;
      this.reanchorPinch();
    });
  }

  private reanchorPinch(): void {
    const state = this.pinch;
    const scroller = this.timelineScroller?.nativeElement;
    if (!state || !scroller) return;
    const [a, b] = [...this.pinchPoints.values()];
    if (!a || !b) return;
    const rect = scroller.getBoundingClientRect();
    const midpointX = (a.x + b.x) / 2 - rect.left;
    scroller.scrollLeft = Math.max(
      0,
      state.anchorTime * this.pxPerSecond() - midpointX
    );
    this.syncTimelineViewport(scroller);
  }

  /**
   * End one contact. The pinch survives while at least two fingers remain;
   * dropping below two tears it down, and a completed pinch suppresses the
   * synthetic click when one does fire. If the browser sends none, the next
   * pointerdown discharges the marker instead (see onTimelinePointerDown).
   */
  onTimelinePointerUp(event: PointerEvent): void {
    this.pinchPoints.delete(event.pointerId);
    if (this.pinch) {
      if (this.pinch.zoomed) this.suppressedClickPointerId = event.pointerId;
      if (this.pinchPoints.size < 2) this.pinch = null;
    }
    if (this.pinchPoints.size === 0 && this.pinchRaf !== null) {
      cancelAnimationFrame(this.pinchRaf);
      this.pinchRaf = null;
    }
  }

  /** Tear down pinch tracking (called from ngOnDestroy). */
  private disposePinch(): void {
    if (this.pinchRaf !== null) {
      cancelAnimationFrame(this.pinchRaf);
      this.pinchRaf = null;
    }
    if (this.zoomAnchorRaf !== null) {
      cancelAnimationFrame(this.zoomAnchorRaf);
      this.zoomAnchorRaf = null;
    }
    this.pinch = null;
    this.pinchPoints.clear();
  }

  /** Cancel an in-flight ruler scrub (a pinch took over the surface). */
  private cancelPlayheadDrag(target: HTMLElement | null): void {
    const drag = this.playheadDrag;
    if (!drag) return;
    target?.releasePointerCapture?.(drag.pointerId);
    this.playheadDrag = null;
    this.scrubBubble.set(null);
  }

  /** Cancel an in-flight clip drag (a pinch took over the surface). */
  private cancelClipDrag(target: HTMLElement | null): void {
    const drag = this.clipDrag;
    if (!drag) return;
    target?.releasePointerCapture?.(drag.pointerId);
    this.clipDrag = null;
  }

  /** Centre the viewport on the playhead (used after big timeline jumps). */
  centerOnPlayhead(): void {
    const scroller = this.timelineScroller?.nativeElement;
    if (!scroller) return;
    scroller.scrollLeft = Math.max(
      0,
      this.videoEngine.currentTime() * this.pxPerSecond() - scroller.clientWidth / 2
    );
    this.syncTimelineViewport(scroller);
  }

  // ── Clip editing ──────────────────────────────────────────────────────

  selectClip(clipId: string): void {
    this.selectedClipId.set(clipId);
    // Whatever was picked by pointer is the clip the keyboard continues from.
    this.rovingClipId.set(clipId);
    const clip = this.videoEngine.findClip(clipId);
    if (clip) {
      this.aiFeedback.set(
        `CLIP SELECTED: ${clip.name.toUpperCase()} · ${clip.duration.toFixed(2)}s (SPLIT [S] · DUPLICATE [D] · DELETE)`
      );
    }
  }

  clearSelection(): void {
    this.selectedClipId.set(null);
  }

  onClipPointerDown(event: PointerEvent, clip: VideoClip): void {
    // A drag would move or trim the clip under the encoder mid-take.
    if (this.refuseTimelineEditDuringExport()) return;
    // Keep the lane's click-to-seek from firing under the clip drag.
    event.stopPropagation();
    if (!event.isPrimary || event.button > 0) return;
    this.suppressedClickPointerId = null;
    this.selectClip(clip.id);
    const track = this.videoEngine.trackOfClip(clip.id);
    if (track?.locked) {
      this.aiFeedback.set(`LANE LOCKED: ${track.name.toUpperCase()} WILL NOT MOVE.`);
      return;
    }
    const target = event.currentTarget as HTMLElement | null;
    this.clipDrag = {
      pointerId: event.pointerId,
      clipId: clip.id,
      originX: event.clientX,
      originY: event.clientY,
      originStartTime: clip.startTime,
      moved: false,
    };
    target?.setPointerCapture?.(event.pointerId);
  }

  /**
   * Keyboard route to the same selection the pointer makes.
   *
   * Clips are drawn boxes, so without this a keyboard user can reach the lane
   * but never pick a clip — and selection is the gate to every clip edit.
   * Space is stopped here or the window transport map would play the timeline
   * instead of selecting the clip under focus.
   */
  onClipKeydown(event: KeyboardEvent, clip: VideoClip): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      this.selectClip(clip.id);
      return;
    }

    // Shift plus a horizontal arrow nudges the focused clip one frame. The
    // drag is pointer-only, so this is the keyboard's move gesture; it is
    // stopped here or the window map would instead jump the playhead a second.
    if (
      event.shiftKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      event.preventDefault();
      event.stopPropagation();
      // Select first so the clip readout and the timeline agree on what moved.
      this.selectClip(clip.id);
      this.nudgeClip(
        clip.id,
        event.key === 'ArrowLeft' ? -FRAME_STEP_SECONDS : FRAME_STEP_SECONDS
      );
      return;
    }

    // Bracket keys trim the clip's edges: `[` the head, `]` the tail, and
    // Shift gives footage back. They are the keyboard route to the handles.
    const trimEdge: 'start' | 'end' | null =
      event.code === 'BracketLeft'
        ? 'start'
        : event.code === 'BracketRight'
          ? 'end'
          : null;
    if (trimEdge) {
      event.preventDefault();
      event.stopPropagation();
      this.selectClip(clip.id);
      this.trimClipEdge(
        clip.id,
        trimEdge,
        (event.shiftKey ? -1 : 1) * FRAME_STEP_SECONDS
      );
      return;
    }

    // Alt plus a vertical arrow walks the clip between lanes, which is the
    // keyboard route to the drop gesture above.
    if (
      event.altKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.selectClip(clip.id);
      this.moveClipToAdjacentLane(
        clip.id,
        event.key === 'ArrowUp' ? -1 : 1
      );
      return;
    }

    const order = this.keyboardClipOrder();
    const index = order.findIndex((entry) => entry.id === clip.id);
    if (index < 0) return;
    let next = index;
    if (event.key === 'ArrowRight') next = Math.min(order.length - 1, index + 1);
    else if (event.key === 'ArrowLeft') next = Math.max(0, index - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = order.length - 1;
    else return;

    // Inside a focused clip the arrows walk the timeline; they must not also
    // reach the window map and step the playhead.
    event.preventDefault();
    event.stopPropagation();
    if (next !== index) this.focusClip(order[next].id);
  }

  /**
   * Re-focus a clip once Angular has re-rendered it.
   *
   * A lane change re-creates the clip's element inside the other lane, which
   * drops DOM focus on the floor: the next keypress lands on the document and
   * the operator has to Tab back into the timeline mid-edit.
   */
  private focusClipSoon(clipId: string): void {
    if (typeof setTimeout !== 'function') return;
    this.scheduleLabTask(() => this.focusClip(clipId), 0);
  }

  /** Move the timeline's single tab stop, and DOM focus with it. */
  private focusClip(clipId: string): void {
    this.rovingClipId.set(clipId);
    if (typeof document === 'undefined') return;
    // Focus works on the element before the new tabindex has rendered, so the
    // tab stop and the focused clip never disagree.
    [...document.querySelectorAll<HTMLElement>('[data-clip-id]')]
      .find((node) => node.dataset['clipId'] === clipId)
      ?.focus();
  }

  onClipPointerMove(event: PointerEvent): void {
    const drag = this.clipDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.originX;
    // Vertical travel counts too: a finger that only moves up or down is
    // dragging the clip toward another lane, not jittering in place.
    if (
      Math.abs(deltaX) > 3 ||
      Math.abs(event.clientY - drag.originY) > 3
    ) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const deltaSeconds = deltaX / this.pxPerSecond();
    this.videoEngine.moveClip(drag.clipId, {
      startTime: drag.originStartTime + deltaSeconds,
    });
  }

  onClipPointerUp(event: PointerEvent): void {
    const drag = this.clipDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const target = event.currentTarget as HTMLElement | null;
    target?.releasePointerCapture?.(event.pointerId);
    this.clipDrag = null;
    // Arm click suppression so the browser's synthetic click after this drag
    // does not re-seek the playhead to the drop point.
    if (drag.moved) this.suppressedClickPointerId = event.pointerId;
    if (!drag.moved) return;
    const clip = this.videoEngine.findClip(drag.clipId);
    // A drag that ends over another lane drops the clip there. Lanes are drop
    // targets because a drag could previously only slide a clip along its own
    // lane, so moving a clip between lanes meant leaving the timeline for the
    // toolbar select.
    const laneId = this.laneIdAtPoint(event.clientX, event.clientY);
    const currentLane = this.videoEngine.trackOfClip(drag.clipId);
    if (clip && laneId && currentLane && laneId !== currentLane.id) {
      // Re-homing re-creates the clip in the other lane; keep the tab stop and
      // DOM focus on the clip that was just dropped.
      if (this.moveClipToLane(drag.clipId, laneId)) {
        this.focusClipSoon(drag.clipId);
      }
      return;
    }
    if (clip) {
      const snapped = this.videoEngine.snapToBeat() ? ' (SNAPPED TO BEAT)' : '';
      this.aiFeedback.set(
        `${clip.name.toUpperCase()} MOVED TO ${this.formatSeconds(clip.startTime)}${snapped}.`
      );
    }
  }

  /**
   * Trim one edge of a clip by seconds of footage.
   *
   * The handle sits inside the clip block, so its press stops propagation —
   * otherwise the clip body would start a move drag and the lane would seek.
   * The clip keeps its timeline position and length; only how much source plays
   * at that edge changes.
   */
  /**
   * Whether a clip is wide enough to carry trim handles on both edges.
   *
   * A zoomed-out short clip would otherwise be all handle and no body, so the
   * handles step aside and the clip stays draggable; the bracket keys still
   * trim it, since the keyboard never needs a pixel target.
   */
  showsTrimHandles(clip: VideoClip): boolean {
    return clip.duration * this.pxPerSecond() >= MIN_TRIM_HANDLE_CLIP_WIDTH;
  }

  trimClipEdge(clipId: string, edge: 'start' | 'end', offsetSeconds: number): void {
    const clip = this.videoEngine.findClip(clipId);
    if (!clip) return;
    const current = Math.max(
      0,
      (edge === 'start' ? clip.effects.trimStart : clip.effects.trimEnd) || 0
    );
    if (!this.videoEngine.setClipTrim(clipId, edge, current + offsetSeconds)) {
      this.aiFeedback.set('THAT LANE IS LOCKED — CLIP STAYED PUT.');
      return;
    }
    const updated = this.videoEngine.findClip(clipId);
    if (updated) this.announceTrim(updated, edge);
  }

  onTrimPointerDown(
    event: PointerEvent,
    clip: VideoClip,
    edge: 'start' | 'end'
  ): void {
    // The handle lives inside the clip block: the clip move drag and the lane
    // seek must not also start under it.
    event.stopPropagation();
    if (!event.isPrimary || event.button > 0) return;
    this.suppressedClickPointerId = null;
    this.selectClip(clip.id);
    const track = this.videoEngine.trackOfClip(clip.id);
    if (track?.locked) {
      this.aiFeedback.set(
        `LANE LOCKED: ${track.name.toUpperCase()} WILL NOT TRIM.`
      );
      return;
    }
    this.trimDrag = {
      pointerId: event.pointerId,
      clipId: clip.id,
      edge,
      originX: event.clientX,
      originTrim: Math.max(
        0,
        (edge === 'start' ? clip.effects.trimStart : clip.effects.trimEnd) || 0
      ),
    };
    (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(
      event.pointerId
    );
  }

  onTrimPointerMove(event: PointerEvent): void {
    const drag = this.trimDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaSeconds = (event.clientX - drag.originX) / this.pxPerSecond();
    // Dragging the head right trims more of the opening; pulling the tail left
    // does the same at the end. Negative travel gives the footage back.
    const next =
      drag.originTrim + (drag.edge === 'start' ? deltaSeconds : -deltaSeconds);
    this.videoEngine.setClipTrim(drag.clipId, drag.edge, next);
  }

  onTrimPointerUp(event: PointerEvent): void {
    const drag = this.trimDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    (event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(
      event.pointerId
    );
    this.trimDrag = null;
    // The synthetic click after this drag lands inside the clip, and the lane
    // would seek to it.
    this.suppressedClickPointerId = event.pointerId;
    const clip = this.videoEngine.findClip(drag.clipId);
    if (clip) this.announceTrim(clip, drag.edge);
  }

  /** Keyboard route to the same trim: one frame per press. */
  private announceTrim(clip: VideoClip, edge: 'start' | 'end'): void {
    const trimStart = Math.max(0, clip.effects.trimStart || 0);
    const trimEnd = Math.max(0, clip.effects.trimEnd || 0);
    const active = Math.max(0, clip.duration - trimStart - trimEnd);
    this.aiFeedback.set(
      `${edge === 'start' ? 'HEAD' : 'TAIL'} TRIM: ${trimStart.toFixed(2)}s HEAD, ` +
        `${trimEnd.toFixed(2)}s TAIL — ${active.toFixed(2)}s PLAYING.`
    );
  }

  /**
   * A capture owns the timeline while it runs. Editing mid-take changes the
   * frames under the encoder, so the master would not match the range that was
   * requested; refuse instead of recording a moving target.
   */
  private refuseTimelineEditDuringExport(): boolean {
    if (!this.isExporting()) return false;
    this.aiFeedback.set(
      'THE MASTER IS RECORDING — CANCEL THE EXPORT BEFORE EDITING THE TIMELINE.'
    );
    return true;
  }

  /** Cut every unlocked clip under the playhead in two. */
  splitAtPlayhead(): void {
    if (this.refuseTimelineEditDuringExport()) return;
    const time = this.videoEngine.currentTime();
    const created = this.videoEngine.splitClipsAt(time);
    if (created.length === 0) {
      this.aiFeedback.set(
        'NOTHING TO CUT — PARK THE PLAYHEAD INSIDE A CLIP, NOT ON ITS EDGE.'
      );
      return;
    }
    this.selectedClipId.set(created[created.length - 1]);
    this.aiFeedback.set(
      `SPLIT: ${created.length} CLIP${created.length === 1 ? '' : 'S'} CUT AT ${this.formatSeconds(time)}.`
    );
  }

  /** One undo step: restore the snapshot captured before the last edit. */
  undoEdit(): void {
    if (this.isExporting() || this.isQueueing()) {
      this.aiFeedback.set(
        'PAUSE OR CANCEL THE EXPORT BEFORE UNDOING — THE CAPTURE IS READING THIS TIMELINE.'
      );
      return;
    }
    this.flushHistoryCommit();
    const previous = this.undoHistory.pop();
    if (!previous) {
      this.aiFeedback.set('NOTHING TO UNDO.');
      return;
    }
    this.redoHistory.push(this.captureHistoryEntry());
    this.applyHistoryEntry(previous);
    this.aiFeedback.set('UNDONE — THE TIMELINE IS BACK TO ITS PREVIOUS EDIT.');
  }

  /** Re-apply the edit that the last UNDO removed. */
  redoEdit(): void {
    if (this.isExporting() || this.isQueueing()) {
      this.aiFeedback.set(
        'PAUSE OR CANCEL THE EXPORT BEFORE REDOING — THE CAPTURE IS READING THIS TIMELINE.'
      );
      return;
    }
    this.flushHistoryCommit();
    const next = this.redoHistory.pop();
    if (!next) {
      this.aiFeedback.set('NOTHING TO REDO.');
      return;
    }
    this.undoHistory.push(this.captureHistoryEntry());
    this.applyHistoryEntry(next);
    this.aiFeedback.set('REDONE — THE TIMELINE EDIT IS BACK.');
  }

  private scheduleHistoryCommit(): void {
    if (this.historyCommitTimer !== null) clearTimeout(this.historyCommitTimer);
    this.historyCommitTimer = setTimeout(() => {
      this.historyCommitTimer = null;
      this.commitHistoryEntry();
    }, 300);
  }

  /** Turn a pending change into one history step and clear the redo branch. */
  private commitHistoryEntry(): void {
    const signature = this.projectContentSignature();
    const previous = this.lastHistoryEntry;
    if (!previous || signature === this.lastHistorySignature) {
      this.lastHistorySignature = signature;
      return;
    }
    this.lastHistoryEntry = this.captureHistoryEntry();
    this.lastHistorySignature = signature;
    this.undoHistory.push(previous);
    if (this.undoHistory.length > 40) this.undoHistory.shift();
    this.redoHistory = [];
    this.syncHistoryFlags();
    this.scheduleDraftSave();
  }

  private draftSaveTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Keep a recovery copy of the timeline while it has unsaved edits, so a crash
   * or a closed tab does not throw the session away. Debounced so a burst of
   * edits writes once, and skipped when the saved project is already current.
   */
  private scheduleDraftSave(): void {
    if (this.draftSaveTimer !== null) clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = setTimeout(() => {
      this.draftSaveTimer = null;
      void this.saveDraftSnapshot();
    }, 3_000);
  }

  /**
   * Write the recovery copy, carrying footage when the timeline is not attached
   * to a project. A saved project already owns its media library, so its draft
   * only needs the edit; a scratch cut has nowhere else to keep its takes.
   */
  private async saveDraftSnapshot(): Promise<void> {
    if (!this.hasUnsavedProjectWork()) return;
    const media =
      this.cinemaProjects.activeProjectId() === null
        ? await this.collectTimelineMedia()
        : undefined;
    await this.cinemaProjects.saveDraft(this.projectName(), media);
  }

  /** Bring back the previous session's unsaved edits, once per page load. */
  private async restoreUnsavedDraft(): Promise<void> {
    const draft = await this.cinemaProjects.readDraft();
    if (!draft) return;
    const active = this.cinemaProjects.activeProject();
    if (active) {
      // One project's unsaved work must never be painted onto another project.
      if (active.id !== draft.projectId) return;
      if (active.updatedAt >= draft.savedAt) {
        // The stored project already contains everything the draft holds.
        await this.cinemaProjects.clearDraft();
        return;
      }
    } else if (draft.projectId !== null) {
      // The draft belongs to a saved project that is not open yet. Its open
      // path adopts it; painting it on a blank cut would move it to the wrong
      // project.
      return;
    }
    await this.applyDraft(draft);
  }

  /**
   * Adopt a draft when its own project finishes opening. Only a draft written
   * against this project id may land here; opening another project already
   * discarded that edit, and applying it would replace what was just opened.
   */
  private async adoptDraftForProject(projectId: string): Promise<void> {
    const draft = await this.cinemaProjects.readDraft();
    if (!draft) return;
    if (draft.projectId !== projectId) {
      await this.cinemaProjects.clearDraft();
      return;
    }
    const opened = this.cinemaProjects.activeProject();
    if (opened && opened.updatedAt >= draft.savedAt) {
      await this.cinemaProjects.clearDraft();
      return;
    }
    await this.applyDraft(draft);
  }

  /** Put a recovery copy back on the timeline without changing its owner. */
  private async applyDraft(draft: CinemaDraftRecord): Promise<void> {
    this.videoEngine.restore(draft.snapshot);
    this.projectName.set(draft.name);
    // A recovery copy now carries media ids instead of blob urls, exactly like
    // a saved project. Reload the bytes from the project it belongs to so the
    // draft does not open as a timeline full of blank clips.
    const media = await this.cinemaProjects.mediaForSnapshot(
      draft.projectId,
      draft.snapshot
    );
    this.adoptStoredMedia(media);
    const missing = this.missingMediaClips().length;
    this.aiFeedback.set(
      missing > 0
        ? `UNSAVED EDITS FROM YOUR LAST SESSION WERE RESTORED — ${missing} CLIP(S) NEED FOOTAGE; RELINK IN PROJECTS. SAVE TO KEEP THEM, OR UNDO.`
        : 'UNSAVED EDITS FROM YOUR LAST SESSION WERE RESTORED — SAVE TO KEEP THEM, OR UNDO.'
    );
  }

  private flushHistoryCommit(): void {
    if (this.historyCommitTimer === null) return;
    clearTimeout(this.historyCommitTimer);
    this.historyCommitTimer = null;
    this.commitHistoryEntry();
  }

  /**
   * Snapshot shaped for undo rather than for storage.
   *
   * The saved-project snapshot deliberately blanks session media URLs because
   * they never survive a reload; an undo happens inside the same session, so
   * its snapshot has to keep them or restoring a step would wipe every take on
   * the timeline. The bed is captured whole for the same reason: `restore`
   * carries only its mix, not its decoded buffer.
   */
  private captureHistoryEntry(): EditHistoryEntry {
    const snapshot = this.videoEngine.snapshot();
    const liveUrls = new Map<string, string>();
    this.videoEngine.tracks().forEach((track) => {
      track.clips.forEach((clip) => liveUrls.set(clip.id, clip.url));
    });
    snapshot.tracks = snapshot.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) => ({
        ...clip,
        url: liveUrls.get(clip.id) ?? clip.url,
      })),
    }));
    return {
      snapshot,
      audioBed: this.videoEngine.audioOverlay(),
    };
  }

  private applyHistoryEntry(entry: EditHistoryEntry): void {
    this.applyingHistory = true;
    this.videoEngine.restore(entry.snapshot);
    this.videoEngine.audioOverlay.set(
      entry.audioBed ? { ...entry.audioBed } : null,
    );
    this.selectedClipId.set(null);
    this.lastHistoryEntry = entry;
    this.lastHistorySignature = this.projectContentSignature();
    this.syncHistoryFlags();
    queueMicrotask(() => {
      this.applyingHistory = false;
    });
  }

  private syncHistoryFlags(): void {
    this.canUndo.set(this.undoHistory.length > 0);
    this.canRedo.set(this.redoHistory.length > 0);
  }

  /** Start a fresh undo timeline, for a newly opened document. */
  private resetEditHistory(): void {
    if (this.historyCommitTimer !== null) {
      clearTimeout(this.historyCommitTimer);
      this.historyCommitTimer = null;
    }
    this.undoHistory = [];
    this.redoHistory = [];
    this.lastHistoryEntry = this.captureHistoryEntry();
    this.lastHistorySignature = this.projectContentSignature();
    this.syncHistoryFlags();
    if (this.draftSaveTimer !== null) {
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
    }
    // Deliberately does not clear the recovery draft: opening a project must
    // read it first (`adoptDraftForProject`), and a blank startup must not
    // delete the previous session's unsaved work before anything reads it.
  }

  duplicateSelectedClip(): void {
    if (this.refuseTimelineEditDuringExport()) return;
    const id = this.selectedClipId();
    if (!id) {
      this.aiFeedback.set('SELECT A CLIP FIRST, THEN DUPLICATE IT.');
      return;
    }
    const created = this.videoEngine.duplicateClip(id);
    if (!created) {
      this.aiFeedback.set('THAT CLIP CANNOT BE DUPLICATED (LOCKED LANE).');
      return;
    }
    this.selectedClipId.set(created);
    this.aiFeedback.set('CLIP DUPLICATED AND PLACED DIRECTLY AFTER THE ORIGINAL.');
  }

  deleteSelectedClip(): void {
    if (this.refuseTimelineEditDuringExport()) return;
    const id = this.selectedClipId();
    if (!id) {
      this.aiFeedback.set('SELECT A CLIP FIRST, THEN DELETE IT.');
      return;
    }
    this.discardClip(id);
    this.selectedClipId.set(null);
    this.aiFeedback.set('CLIP REMOVED FROM THE TIMELINE.');
  }

  /** Move the selected clip to another lane (overlays, voiceover, score…). */
  moveSelectedClipToLane(trackId: string): void {
    if (this.refuseTimelineEditDuringExport()) return;
    const id = this.selectedClipId();
    if (id) this.moveClipToLane(id, trackId);
  }

  /** Move one clip onto a lane, naming the lane in the readout either way. */
  private moveClipToLane(clipId: string, trackId: string): boolean {
    const moved = this.videoEngine.moveClip(clipId, { trackId });
    const track = this.videoEngine
      .tracks()
      .find((candidate) => candidate.id === trackId);
    this.aiFeedback.set(
      moved
        ? `CLIP MOVED TO THE ${(track?.name ?? trackId).toUpperCase()} LANE.`
        : 'THAT LANE IS LOCKED — CLIP STAYED PUT.'
    );
    return moved;
  }

  /**
   * Move a clip one lane up (-1) or down (+1), stepping over locked lanes.
   *
   * The lane select in the clip toolbar is the only other route, and reaching
   * it means tabbing out of the timeline mid-edit.
   */
  moveClipToAdjacentLane(clipId: string, direction: -1 | 1): boolean {
    if (this.refuseTimelineEditDuringExport()) return false;
    const tracks = this.videoEngine.tracks();
    const current = this.videoEngine.trackOfClip(clipId);
    if (!current) return false;
    const index = tracks.findIndex((track) => track.id === current.id);
    if (index < 0) return false;
    for (let i = index + direction; i >= 0 && i < tracks.length; i += direction) {
      if (tracks[i].locked) continue;
      const moved = this.moveClipToLane(clipId, tracks[i].id);
      if (moved) this.focusClipSoon(clipId);
      return moved;
    }
    this.aiFeedback.set('NO OTHER UNLOCKED LANE THAT WAY.');
    return false;
  }

  /** The lane under a client point: the drop target of a cross-lane drag. */
  private laneIdAtPoint(clientX: number, clientY: number): string | null {
    if (typeof document === 'undefined') return null;
    const hit = document.elementFromPoint?.(clientX, clientY) as Element | null;
    return (
      hit?.closest<HTMLElement>('[data-track-id]')?.dataset['trackId'] ?? null
    );
  }

  nudgeSelectedClip(offsetSeconds: number): void {
    const clip = this.selectedClip();
    if (clip) this.nudgeClip(clip.id, offsetSeconds);
  }

  /**
   * Nudge one clip in time, frame by frame.
   *
   * Moves bypass the beat grid: with snapping armed, a frame-sized step lands
   * straight back on the beat it started from, so the nudge would look broken
   * exactly in the mode where it matters most.
   */
  nudgeClip(clipId: string, offsetSeconds: number): void {
    const clip = this.videoEngine.findClip(clipId);
    if (!clip) return;
    const moved = this.videoEngine.moveClip(clipId, {
      startTime: Math.max(0, clip.startTime + offsetSeconds),
      snap: false,
    });
    if (!moved) {
      this.aiFeedback.set('THAT LANE IS LOCKED — CLIP STAYED PUT.');
      return;
    }
    const updated = this.videoEngine.findClip(clipId);
    this.aiFeedback.set(
      `CLIP NUDGED TO ${this.formatSeconds(updated?.startTime ?? clip.startTime)}.`
    );
  }

  // ── Markers ──────────────────────────────────────────────────────────

  addMarkerAtPlayhead(): void {
    const label = this.markerDraft().trim();
    const kind = this.markerKindForMode();
    const id = this.videoEngine.addMarker(
      label || `${this.videoEngine.sortedMarkers().length + 1}`,
      this.videoEngine.currentTime(),
      kind
    );
    this.markerDraft.set('');
    const marker = this.videoEngine.markers().find((m) => m.id === id);
    this.aiFeedback.set(
      `MARKER DROPPED AT ${this.formatSeconds(marker?.time ?? 0)} — "${(marker?.label ?? '').toUpperCase()}".`
    );
  }

  removeMarker(markerId: string): void {
    this.videoEngine.removeMarker(markerId);
    this.aiFeedback.set('MARKER REMOVED.');
  }

  renameMarker(markerId: string, label: string): void {
    if (this.videoEngine.renameMarker(markerId, label)) {
      this.aiFeedback.set(`MARKER RENAMED TO "${label.toUpperCase()}".`);
    }
  }

  seekToMarker(markerId: string): void {
    if (!this.videoEngine.seekToMarker(markerId)) return;
    const marker = this.videoEngine.markers().find((m) => m.id === markerId);
    this.centerOnPlayhead();
    this.aiFeedback.set(
      `JUMPED TO "${(marker?.label ?? '').toUpperCase()}" AT ${this.formatSeconds(marker?.time ?? 0)}.`
    );
  }

  /** Step to the next/previous marker relative to the playhead. */
  seekRelativeMarker(direction: 1 | -1): void {
    const markers = this.videoEngine.sortedMarkers();
    if (markers.length === 0) {
      this.aiFeedback.set('NO MARKERS YET — DROP ONE AT THE PLAYHEAD FIRST.');
      return;
    }
    const time = this.videoEngine.currentTime();
    const tolerance = 0.05;
    const target =
      direction === 1
        ? markers.find((marker) => marker.time > time + tolerance)
        : [...markers].reverse().find((marker) => marker.time < time - tolerance);
    const fallback = direction === 1 ? markers[0] : markers[markers.length - 1];
    const next = target ?? fallback;
    this.videoEngine.seek(next.time);
    this.centerOnPlayhead();
    this.aiFeedback.set(
      `${direction === 1 ? 'NEXT' : 'PREVIOUS'} MARKER: "${next.label.toUpperCase()}" AT ${this.formatSeconds(next.time)}.`
    );
  }

  /**
   * Structure the whole timeline from the mode's skeleton: song sections for a
   * music video, acts for a feature, run-of-show for a broadcast. Existing
   * structure markers are replaced, hand-dropped scene markers are kept.
   */
  autoStructureTimeline(): void {
    const kind = this.markerKindForMode();
    const structure = this.director.sectionMap(
      this.videoEngine.productionMode(),
      this.videoEngine.duration(),
      this.videoEngine.bpm()
    );
    if (structure.length === 0) {
      this.aiFeedback.set('NO STRUCTURE TEMPLATE FOR THIS MODE.');
      return;
    }
    this.videoEngine.clearMarkers(kind);
    structure.forEach((marker) =>
      this.videoEngine.addMarker(marker.label, marker.time, marker.kind)
    );
    this.aiFeedback.set(
      `STRUCTURE LOCKED: ${structure.length} ${kind.toUpperCase()} MARKERS SPANNING ${this.formatRuntime(this.videoEngine.duration())}.`
    );
  }

  /** Re-lay every visuals clip onto consecutive bar boundaries. */
  autoCutToBeat(): void {
    const visuals = this.videoEngine.tracks().find((track) => track.id === 't1');
    if (!visuals || visuals.clips.length === 0) {
      this.aiFeedback.set('NOTHING ON THE VISUALS LANE TO CUT.');
      return;
    }
    const clips = [...visuals.clips].sort((a, b) => a.startTime - b.startTime);
    const cut = this.director.beatCutPlan(clips, {
      bpm: this.videoEngine.bpm(),
      startTime: 0,
      barsPerShot: 2,
    });
    let moved = 0;
    let fitted = 0;
    cut.forEach((entry, index) => {
      if (!this.videoEngine.moveClip(entry.id, { startTime: entry.startTime })) {
        return;
      }
      moved += 1;
      // Each shot owns a whole-bar slot. Leaving the media at its old length
      // opened a black gap before the next cut; extend it to fill the slot so
      // the montage stays on the beat without dead air.
      const next = cut[index + 1];
      const clip = clips.find((candidate) => candidate.id === entry.id);
      if (!next || !clip) return;
      const slot = next.startTime - entry.startTime;
      if (slot <= 0 || Math.abs(clip.duration - slot) < 1e-6) return;
      this.videoEngine.updateClip(entry.id, { duration: slot });
      fitted += 1;
    });
    this.aiFeedback.set(
      moved > 0
        ? `BEAT CUT DEPLOYED: ${moved} CLIPS LOCKED TO ${this.videoEngine.bpm().toFixed(1)} BPM, TWO BARS PER SHOT${
            fitted > 0
              ? `, ${fitted} FITTED TO ${fitted === 1 ? 'ITS' : 'THEIR'} WHOLE-BAR SLOT`
              : ''
          }.`
        : 'BEAT CUT BLOCKED — THE VISUALS LANE IS LOCKED.'
    );
  }

  private markerKindForMode(): 'scene' | 'act' | 'section' {
    return this.videoEngine.productionMode() === 'movie' ? 'act' : 'section';
  }

  // ── Capture recovery ───────────────────────────────────────────────────

  /**
   * Re-attempt a capture that failed while the operator was watching.
   *
   * Denials are frequently soft — a dismissed prompt, another app holding the
   * device, a permission re-enabled in settings a moment ago — so the failure
   * state gets its own one-tap way back instead of making the operator find
   * Start Camera and hope the blockage was not permanent. A sticky denial comes
   * back with the exact setting that has to change rather than another silent
   * failed attempt.
   */
  async retryCamera(): Promise<void> {
    if (this.camera.isRetrying()) return;

    this.aiFeedback.set('RE-REQUESTING CAPTURE ACCESS...');
    const restarted = await this.camera.retry();
    this.aiFeedback.set(
      restarted
        ? `CAPTURE RESTORED: ${this.camera.deviceName().toUpperCase()}. ${this.camera.statusDetail()}`
        : (this.camera.lastError() ?? 'CAPTURE COULD NOT RESTART.').toUpperCase()
    );
  }

  /**
   * Escape hatch for an embedded session.
   *
   * Permissions Policy is inherited from the embedding frame, so a module shown
   * inside one that was not granted `camera` / `display-capture` can never open a
   * capture device — no prompt appears and no retry can help. Opening the same
   * route as a top-level document is the one action that actually recovers it.
   */
  openCaptureInNewTab(): void {
    if (typeof window === 'undefined') return;

    const opened = window.open(window.location.href, '_blank', 'noopener');
    this.aiFeedback.set(
      opened
        ? 'CINEMAENGINE OPENED IN A NEW TAB — START CAPTURE THERE, WHERE THE FRAME CANNOT BLOCK IT.'
        : 'ALLOW POP-UPS FOR THIS SITE TO OPEN THE CAPTURE SURFACE IN ITS OWN TAB.'
    );
  }

  // ── Projects (long-form persistence) ──────────────────────────────────

  /**
   * Name used for the next save. Seeded from the active project so re-saving a
   * film does not silently fork a second copy of it under a blank title.
   */
  projectName = signal('');
  /**
   * True while the project from the last page load is reopening. The lab is
   * gated from the first paint so an empty timeline never appears first.
   */
  resumingProject = signal(false);
  /** The stored project's name, shown once the project list has loaded. */
  resumingProjectName = signal('');

  /**
   * Clips that have no url to draw. This is the restore report made
   * actionable: `restore()` blanks a session-only url, `adoptStoredMedia()`
   * mints it again when the bytes came back, and whatever is left here — even
   * a recovery copy that never got a media id — is a clip that needs relinking.
   */
  readonly missingMediaClips = computed<readonly OfflineClip[]>(() =>
    this.videoEngine
      .tracks()
      .flatMap((track) => track.clips)
      .filter(
        (clip): clip is VideoClip & { type: 'video' | 'image' } =>
          clip.type !== 'overlay' && !clip.url
      )
      .map((clip) => ({
        id: clip.id,
        name: clip.name || 'Untitled clip',
        type: clip.type,
      }))
  );

  /**
   * Fingerprint of the open edit at its last save/open. `null` until a project
   * has been loaded or saved this session, so an untracked scratch timeline is
   * not mistaken for a clean project.
   */
  private savedProjectSignature = signal<string | null>(null);

  // ── Edit history (undo / redo) ───────────────────────────────────────
  /** Snapshots of the edit before each change, oldest first. */
  private undoHistory: EditHistoryEntry[] = [];
  private redoHistory: EditHistoryEntry[] = [];
  /** Whether UNDO / REDO has work to do, for the toolbar's disabled state. */
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);
  private lastHistoryEntry: EditHistoryEntry | null = null;
  private lastHistorySignature: string | null = null;
  private historyCommitTimer: ReturnType<typeof setTimeout> | null = null;
  private applyingHistory = false;

  /**
   * Whether replacing the open project would drop edits that are not stored.
   * Only project content counts: moving the playhead is not an edit, and undo
   * back to the saved state clears this again.
   */
  hasUnsavedProjectChanges = computed(() => {
    if (this.cinemaProjects.activeProjectId() === null) return false;
    const saved = this.savedProjectSignature();
    return saved !== null && this.projectContentSignature() !== saved;
  });

  /**
   * The replacement guard's full answer: an attached project is compared with
   * its saved snapshot, while a detached scratch timeline is unsaved whenever
   * it holds actual work.
   */
  hasUnsavedProjectWork = computed(() => {
    if (this.cinemaProjects.activeProjectId() !== null) {
      return this.hasUnsavedProjectChanges();
    }
    return this.hasScratchProjectContent();
  });

  /** The pending last-project target, unless it is already the open project. */
  resumableLastProject = computed(() => {
    const project = this.cinemaProjects.pendingResumeProject();
    return project && this.cinemaProjects.activeProjectId() !== project.id
      ? project
      : null;
  });

  private hasScratchProjectContent(): boolean {
    const snapshot = this.videoEngine.snapshot();
    return (
      (snapshot.tracks ?? []).some((track) => (track.clips?.length ?? 0) > 0) ||
      (snapshot.markers?.length ?? 0) > 0 ||
      (snapshot.captions?.length ?? 0) > 0 ||
      !!snapshot.audioOverlay ||
      snapshot.lowerThird?.enabled === true ||
      this.director.sectionVfxPlan() !== null ||
      this.director.shotPlanRecord() !== null
    );
  }

  /**
   * A stable copy of everything a save would persist. The playhead is pinned to
   * null so scrubbing alone never looks like an unsaved edit, and blob URLs are
   * already omitted by the engine snapshot because they do not survive a reload.
   */
  private projectContentSignature(): string {
    const snapshot = this.videoEngine.snapshot();
    return JSON.stringify({
      ...snapshot,
      currentTime: null,
      // An embedded model can be megabytes. Serializing the payload on every
      // edit made the signature cost scale with the model; a fingerprint still
      // notices a replaced model without rebuilding its bytes each time.
      tracks: snapshot.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) => ({
          ...clip,
          effects: {
            ...clip.effects,
            cgiScene: cgiSceneSignature(clip.effects.cgiScene),
          },
        })),
      })),
      director: {
        sectionVfxPlan: this.director.sectionVfxPlan(),
        shotPlan: this.director.shotPlanRecord(),
      },
      // Persisted metadata alone cannot tell two takes of the same file apart.
      // These session URLs make a replaced bed or clip count as an edit too.
      media: {
        audioBedUrl: this.videoEngine.audioOverlay()?.url ?? null,
        clipUrls: this.videoEngine
          .tracks()
          .flatMap((track) =>
            track.clips.map((clip) => [clip.id, clip.url ?? ''])
          ),
      },
    });
  }

  private rememberSavedProject(): void {
    this.savedProjectSignature.set(this.projectContentSignature());
  }

  /** Save the current edit, creating a project the first time. */
  async saveProject(): Promise<boolean> {
    const footage = await this.collectTimelineMedia();
    // The bed is part of the mix, not a clip, so it is stored under the
    // project's reserved media key rather than being collected as footage.
    const bed = await this.collectAudioBed();
    if (bed) footage.set(AUDIO_BED_MEDIA_ID, bed);
    // Fix the clean point before the write starts. An edit made while the save
    // is in flight is not in the stored snapshot, so it must stay dirty.
    const savedSignature = this.projectContentSignature();
    const outcome = await this.cinemaProjects.save(
      this.projectName(),
      this.cinemaProjects.activeProjectId(),
      footage,
      this.director.sectionVfxPlan(),
      this.director.shotPlanRecord()
    );
    if (outcome.ok) {
      const saved = this.cinemaProjects.activeProject();
      if (saved) this.projectName.set(saved.name);
      this.aiFeedback.set(outcome.message);
      this.savedProjectSignature.set(savedSignature);
      void this.cinemaProjects.clearDraft();
      return true;
    }
    this.aiFeedback.set(outcome.message.toUpperCase());
    return false;
  }

  /**
   * Reopen the project that was open when the page last unloaded. The pointer
   * is consumed once by the project service, so returning to the lab later in
   * the same session does not replace an edit started since. A detached scratch
   * timeline with work gets the replacement guard before anything opens.
   */
  async resumeLastProject(): Promise<void> {
    this.resumingProjectName.set('');
    const id = await this.cinemaProjects.takeResumableProjectId();
    if (!id || this.cinemaProjects.activeProjectId()) {
      this.resumingProject.set(false);
      return;
    }
    // The service just refreshed the project list, so the name is available
    // before the longer project open begins. No summary means no stored
    // name to show; the overlay keeps its generic wording.
    const project = this.cinemaProjects
      .projects()
      .find((candidate) => candidate.id === id);
    const targetName = project?.name ?? 'THE LAST PROJECT';
    if (this.hasUnsavedProjectWork()) {
      // The resume overlay covers the lab; lift it so the artist can answer
      // the guard, then restore it only if the open will actually run.
      this.resumingProject.set(false);
      if (!(await this.confirmProjectReplacement(targetName))) return;
    }
    this.resumingProjectName.set(project?.name ?? '');
    this.resumingProject.set(true);
    try {
      await this.openProject(id);
    } finally {
      this.resumingProject.set(false);
      this.resumingProjectName.set('');
    }
  }

  /**
   * Confirm replacing the current edit. Returns true when the caller may open
   * the target; a cancel, a failed save, or edits that raced the save all keep
   * the artist where they are.
   */
  private async confirmProjectReplacement(
    targetName: string
  ): Promise<boolean> {
    if (this.blockProjectSwitchDuringExport()) return false;
    if (!this.hasUnsavedProjectWork()) return true;

    const activeId = this.cinemaProjects.activeProjectId();
    const currentName = activeId === null ? 'THIS EDIT' : (this.cinemaProjects.activeProject()?.name ?? 'THE CURRENT PROJECT');
    const choice = await this.projectDialog.confirmWithAlternate({
      title: 'Unsaved project changes',
      message:
        activeId === null
          ? `This timeline has work that is not saved. Save it before opening “${targetName}”?`
          : `“${currentName}” has edits that are not saved. Save them before opening “${targetName}”?`,
      confirmLabel: 'Save & open',
      alternateLabel: 'Discard & open',
      cancelLabel: 'Keep editing'
    });
    if (choice === 'cancel') {
      this.aiFeedback.set(
        activeId === null
          ? 'OPEN CANCELLED — SAVE THIS EDIT FIRST.'
          : `OPEN CANCELLED — SAVE “${currentName}” FIRST.`
      );
      return false;
    }
    if (choice === 'confirm') {
      if (!(await this.saveProject())) return false;
      // A save that succeeds while the artist is still editing is not a clean
      // handoff: the target would replace the newer, unstored work.
      if (this.hasUnsavedProjectWork()) {
        this.aiFeedback.set(
          'SAVE FINISHED, BUT NEW EDITS ARRIVED — OPEN CANCELLED.'
        );
        return false;
      }
    }
    return true;
  }

  /**
   * Route-level guard: a client-side leave must not silently discard a
   * timeline. The browser's `beforeunload` never fires for an Angular route
   * change, so Settings links need this confirmation instead.
   */
  async canLeaveLab(): Promise<boolean> {
    if (!this.hasUnsavedProjectWork()) return true;
    const activeId = this.cinemaProjects.activeProjectId();
    const currentName =
      activeId === null
        ? 'THIS EDIT'
        : (this.cinemaProjects.activeProject()?.name ?? 'THE CURRENT PROJECT');
    const choice = await this.projectDialog.confirmWithAlternate({
      title: 'Unsaved project changes',
      message:
        activeId === null
          ? 'This timeline has work that is not saved. Save it before leaving the Lab?'
          : `“${currentName}” has edits that are not saved. Save them before leaving the Lab?`,
      confirmLabel: 'Save & leave',
      alternateLabel: 'Discard & leave',
      cancelLabel: 'Keep editing',
    });
    if (choice === 'cancel') {
      this.aiFeedback.set('LEAVE CANCELLED — SAVE THIS EDIT FIRST.');
      return false;
    }
    if (choice === 'confirm') {
      if (!(await this.saveProject())) return false;
      if (this.hasUnsavedProjectWork()) {
        this.aiFeedback.set(
          'SAVE FINISHED, BUT NEW EDITS ARRIVED — LEAVE CANCELLED.',
        );
        return false;
      }
    }
    return true;
  }

  /**
   * Open a saved project from its card after the unsaved-work guard. This is
   * the ordinary open path; `openProject()` is the raw replacement used only
   * after a guard has already approved it.
   */
  async openProjectFromCard(
    project: CinemaProjectSummary,
    event?: Event
  ): Promise<void> {
    event?.stopPropagation();
    if (!(await this.confirmProjectReplacement(project.name))) return;
    await this.openProject(project.id);
  }

  /**
   * Retry the last project after an automatic resume was cancelled. The service
   * keeps the target for the session even though the automatic one-shot has
   * already been consumed.
   */
  async resumePendingProject(): Promise<void> {
    const project = this.resumableLastProject();
    if (!project || this.cinemaProjects.isBusy()) return;
    if (!(await this.confirmProjectReplacement(project.name))) return;

    this.resumingProjectName.set(project.name);
    this.resumingProject.set(true);
    try {
      await this.openProject(project.id);
    } finally {
      this.resumingProject.set(false);
      this.resumingProjectName.set('');
    }
  }

  /**
   * Open a saved project straight into its Maker, at the bar choice the card
   * displays. This is the card-level shortcut: it never opens the Maker for a
   * project that failed to load.
   */
  async openProjectMaker(
    project: CinemaProjectSummary,
    event?: Event
  ): Promise<void> {
    event?.stopPropagation();
    if (this.cinemaProjects.activeProjectId() !== project.id) {
      if (!(await this.confirmProjectReplacement(project.name))) return;
      await this.openProject(project.id);
      if (this.cinemaProjects.activeProjectId() !== project.id) return;
    }
    // The summary is what the operator just clicked; apply it after restore so
    // a legacy record and its card can never disagree.
    this.musicBarsPerPart.set(
      sanitizeMusicBarsPerPart(project.musicBarsPerPart)
    );
    this.openFilmMaker();
    this.aiFeedback.set(
      `${this.makerName().toUpperCase()} READY: ${project.name.toUpperCase()} · ${this.musicBarsPerPart()} BARS/PART.`
    );
  }

  /**
   * A project switch would replace the timeline under a live capture. The
   * queue keeps its own plan, so the next section would record the newly
   * opened edit under the old project's timecodes. Refuse the switch and say
   * exactly what is holding it instead of silently changing what is captured.
   */
  private blockProjectSwitchDuringExport(): boolean {
    if (!this.isExporting() && !this.isQueueing()) return false;
    this.aiFeedback.set(
      this.isQueueing()
        ? 'EXPORT QUEUE ACTIVE — FINISH OR CANCEL IT BEFORE OPENING OR STARTING ANOTHER PROJECT.'
        : 'EXPORT IN PROGRESS — FINISH OR CANCEL IT BEFORE OPENING OR STARTING ANOTHER PROJECT.'
    );
    return true;
  }

  /** Replace the current edit with a stored project. */
  async openProject(id: string): Promise<void> {
    if (this.blockProjectSwitchDuringExport()) return;
    const outcome = await this.cinemaProjects.open(id);
    if (outcome.ok) {
      const opened = this.cinemaProjects.activeProject();
      if (opened) this.projectName.set(opened.name);
      // The section list and shot list are part of the edit, so they come back
      // with it. Passing null for a project that carried none also clears the
      // closed project's plans instead of leaving them on screen.
      this.director.restoreSectionVfxPlan(outcome.sectionVfxPlan ?? null);
      this.director.restoreShotPlan(outcome.directorShotPlan ?? null);
      // Opening a project replaces the entire timeline, so everything decoded
      // for the project being closed is now dead weight.
      this.evictUnusedMedia();
      this.pruneClipRenderState();
      this.adoptStoredMedia(outcome.media);
      await this.restoreAudioBed(outcome.audioBed);
      // The Film Maker's section records describe the timeline that produced
      // them. Keeping them across an open would let the next manifest pair a
      // closed project's timecodes and files with this project's edit.
      this.clearExportQueueRecords();
      // The reopened project may have a different mode, duration, or bar
      // choice; re-plan the Maker instead of leaving stale selected indices.
      if (this.showFilmMaker()) this.selectAllExportRanges();
      this.rememberSavedProject();
      // A newly opened project is a new document: its undo stack must not step
      // back into the footage of the project that was just closed.
      this.resetEditHistory();
      this.aiFeedback.set(outcome.message.toUpperCase());
      // Read the draft after the open, never before: history reset must not
      // delete the recovery copy this path is about to consider. It runs last
      // so its "restored" notice is not overwritten by the open message.
      await this.adoptDraftForProject(id);
      return;
    }
    this.aiFeedback.set(outcome.message.toUpperCase());
  }

  /**
   * Reattach footage that came back with a project.
   *
   * `restore()` leaves a clip whose url was a session-only `blob:` without one,
   * because the url died with the document that minted it. Stored bytes are what
   * survives, so the url is minted again here — for the clip that owns those
   * bytes, and only that clip, so two cuts of one take do not fight over a
   * single element's playback position later.
   */
  private adoptStoredMedia(media?: Map<string, Blob>): void {
    // A draft or project with no stored footage must not inherit the previous
    // project's blob map: those bytes belong to clips that are no longer here.
    this.mediaBlobs.clear();
    if (!media || media.size === 0) return;

    media.forEach((blob, mediaId) => this.mediaBlobs.set(mediaId, blob));

    const urls = new Map<string, string>();
    this.videoEngine.tracks().forEach((track) =>
      track.clips.forEach((clip) => {
        if (clip.url || !clip.mediaId) return;
        const blob = media.get(clip.mediaId);
        if (!blob) return;
        let url = urls.get(clip.mediaId);
        if (!url) {
          url = URL.createObjectURL(blob);
          urls.set(clip.mediaId, url);
          this.ownedObjectUrls.add(url);
        }
        this.videoEngine.updateClip(clip.id, { url });
      })
    );
  }

  /**
   * Reattach a file to a clip whose stored bytes are gone.
   *
   * The clip gets a fresh media id instead of reusing the dead one: the file
   * may be a different take, and a new id also makes the edit dirty so the
   * next save writes the bytes into the project library. The old library entry
   * is pruned by that save because no clip references it any more.
   */
  relinkClipMedia(clip: OfflineClip, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;
    if (input) input.value = '';
    if (!file) return;

    const expected = clip.type === 'image' ? 'image/' : 'video/';
    if (file.type && !file.type.startsWith(expected)) {
      this.aiFeedback.set(
        `RELINK FAILED: ${clip.name.toUpperCase()} NEEDS A ${clip.type.toUpperCase()} FILE.`
      );
      return;
    }

    const url = URL.createObjectURL(file);
    this.ownedObjectUrls.add(url);
    const mediaId = `r${Date.now().toString(36)}${++this.mediaCounter}`;
    this.videoEngine.updateClip(clip.id, { url, mediaId });
    this.mediaBlobs.set(mediaId, file);

    const missing = this.missingMediaClips().length;
    this.aiFeedback.set(
      missing > 0
        ? `RELINKED ${clip.name.toUpperCase()} — ${missing} CLIP(S) STILL NEED FOOTAGE. SAVE PROJECT TO KEEP THEM.`
        : `RELINKED ${clip.name.toUpperCase()} — SAVE PROJECT TO KEEP IT.`
    );
  }

  async deleteProject(id: string, event?: Event): Promise<void> {
    // The card itself opens the project; deleting must not also open it.
    event?.stopPropagation();
    const target = this.cinemaProjects
      .projects()
      .find((project) => project.id === id);
    const removed = await this.cinemaProjects.remove(id);
    this.aiFeedback.set(
      removed
        ? `PROJECT DELETED: ${(target?.name ?? 'PROJECT').toUpperCase()}.`
        : (
            this.cinemaProjects.lastError() ?? 'PROJECT COULD NOT BE DELETED.'
          ).toUpperCase()
    );
  }

  /**
   * Detach from the stored project. The timeline is left exactly as it is, so
   * this is "save as new", never a destructive reset.
   */
  startNewProject(): void {
    if (this.blockProjectSwitchDuringExport()) return;
    this.cinemaProjects.startNew();
    this.savedProjectSignature.set(null);
    this.projectName.set('');
    this.aiFeedback.set(
      'NEW PROJECT. THE CURRENT EDIT STAYS ON THE TIMELINE UNTIL YOU SAVE IT.'
    );
  }

  // ── S.M.U.V.E director console ────────────────────────────────────────

  /**
   * Who actually answered for the current plan, and how long it took.
   *
   * The meta line read "AI DIRECTED" for anything the model returned, with no
   * way to tell which model answered or that a retry had nearly failed — and
   * "LOCAL FALLBACK" whenever it did not, whether the provider was busy, the
   * session expired or the schema was ignored.
   */
  readonly planAttribution = computed(() => {
    const plan = this.director.plan();
    if (!plan) return '';
    if (plan.origin !== 'smuve') return 'LOCAL FALLBACK';
    // The plan carries its own call, so a restored plan still names the model
    // that answered instead of degrading to a bare "AI DIRECTED".
    const call = plan.call ?? this.aiService.lastAiCall();
    if (!call) return 'AI DIRECTED';
    const retries = call.attempts > 1 ? ` · ${call.attempts} TRIES` : '';
    return `AI DIRECTED · ${call.model} · ${(call.latencyMs / 1000).toFixed(1)}s${retries}`;
  });

  async generateShotPlan(): Promise<void> {
    const plan = await this.director.generateShotPlan({
      brief: this.director.brief(),
      mode: this.videoEngine.productionMode(),
      bpm: this.videoEngine.bpm(),
      durationSeconds: this.videoEngine.duration(),
      existingClipCount: this.clipCount(),
      existingTimeline: this.videoEngine.tracks().flatMap((track) =>
        track.clips.map((clip) => ({
          name: clip.name,
          startTime: clip.startTime,
          duration: clip.duration,
          type: clip.type,
          source: clip.source,
        }))
      ),
      existingMarkers: this.videoEngine.sortedMarkers().map((marker) => ({
        label: marker.label,
        time: marker.time,
        kind: marker.kind,
      })),
    });
    this.aiFeedback.set(this.director.plannerNote().toUpperCase());
    if (plan.origin === 'local') {
      this.logger.info('Cinema director produced a local shot plan', plan.title);
    }
  }

  /**
   * Cut the director's plan into the timeline as shot cards. Cards carry the
   * shot size and description, so the visuals lane shows what has to be shot
   * until real footage replaces each card.
   */
  stageShotPlan(): void {
    const plan = this.director.plan();
    if (!plan || plan.shots.length === 0) {
      this.aiFeedback.set('NO SHOT PLAN YET — ASK S.M.U.V.E FOR ONE FIRST.');
      return;
    }
    const track = this.videoEngine.tracks().find((candidate) => candidate.id === 't1');
    if (track?.locked) {
      this.aiFeedback.set('THE VISUALS LANE IS LOCKED — UNLOCK IT, THEN STAGE THE PLAN.');
      return;
    }
    // Only cards are restaged. Staging used to clear the whole lane first, so
    // pressing this with footage already cut silently deleted that footage.
    const existing = track?.clips ?? [];
    const footage = existing.filter((clip) => !this.isShotCard(clip));
    const staleCards = existing.filter((clip) => this.isShotCard(clip));
    staleCards.forEach((clip) => this.discardClip(clip.id));
    // Cards follow the footage already on the lane, so a plan never lands on
    // top of a take the artist has shot and cut.
    const offset = footage.reduce(
      (end, clip) => Math.max(end, clip.startTime + clip.duration),
      0
    );
    plan.shots.forEach((shot) =>
      this.videoEngine.addClip('t1', {
        ...this.shotClip(shot),
        startTime: shot.startTime + offset,
      })
    );
    const last = plan.shots[plan.shots.length - 1];
    const runtime = this.formatSeconds(offset + last.startTime + last.durationSeconds);
    const kept = footage.length ? ` · ${footage.length} EXISTING CLIP(S) KEPT` : '';
    const restaged = staleCards.length
      ? ` · ${staleCards.length} PREVIOUS CARD(S) RESTAGED`
      : '';
    this.aiFeedback.set(
      `SHOT LIST STAGED: ${plan.shots.length} SHOT CARDS ON THE VISUALS LANE (${runtime})${kept}${restaged}.`
    );
  }

  /**
   * A shot card is a storyboard placeholder: an AI overlay with no media.
   * The lane used to paint one exactly like a take, so a planned frame could
   * be mistaken for footage that had already been shot.
   */
  isShotCard(
    clip: Pick<VideoClip, 'source' | 'type' | 'url'> & {
      effects?: VideoClip['effects'];
    },
  ): boolean {
    return (
      clip.source === 'ai' &&
      clip.type === 'overlay' &&
      !clip.url &&
      !clip.effects?.cgiScene
    );
  }

  /** Create a real 3D overlay clip at the playhead. */
  addCgiLayer(): void {
    if (this.refuseTimelineEditDuringExport()) return;
    const track = this.videoEngine
      .tracks()
      .find((candidate) => candidate.id === 't2');
    if (track?.locked) {
      this.aiFeedback.set('THE OVERLAY LANE IS LOCKED — UNLOCK IT, THEN ADD CGI.');
      return;
    }
    const start = this.videoEngine.currentTime();
    const duration = Math.max(
      MIN_ACTIVE_CLIP_DURATION,
      Math.min(8, Math.max(0.1, this.videoEngine.duration() - start)),
    );
    const id = this.videoEngine.addClip('t2', {
      name: 'CGI Scene',
      url: '',
      startTime: start,
      duration,
      offset: 0,
      type: 'overlay',
      source: 'ai',
      effects: createDefaultEffects({
        cgiScene: createDefaultCgiScene(),
      }),
    });
    this.selectedClipId.set(id);
    this.aiFeedback.set(
      'CGI LAYER ADDED — THREE.JS SCENE RENDERING ON THE OVERLAY LANE.',
    );
  }

  /** Replace the selected CGI clip's scene with a validated panel result. */
  updateSelectedCgiScene(scene: CgiSceneSettings): void {
    if (this.refuseTimelineEditDuringExport()) return;
    const clip = this.selectedClip();
    if (!clip) return;
    if (this.selectedCgiLaneLocked()) {
      this.aiFeedback.set(
        'THE OVERLAY LANE IS LOCKED — UNLOCK IT, THEN EDIT THIS CGI LAYER.',
      );
      return;
    }
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, cgiScene: scene },
    });
    this.aiFeedback.set('CGI SCENE UPDATED — PREVIEW AND EXPORT USE THIS PASS.');
  }

  /** Remove the CGI clip rather than leave an empty storyboard placeholder. */
  removeSelectedCgiLayer(): void {
    if (this.refuseTimelineEditDuringExport()) return;
    const clip = this.selectedClip();
    if (!clip?.effects.cgiScene) return;
    this.discardClip(clip.id);
    this.selectedClipId.set(null);
    this.aiFeedback.set('CGI LAYER REMOVED FROM THE TIMELINE.');
  }

  /** How many storyboard placeholders are sitting on the visuals lane. */
  readonly stagedCardCount = computed(
    () =>
      (this.videoEngine.tracks().find((track) => track.id === 't1')?.clips ?? []).filter(
        (clip) => this.isShotCard(clip)
      ).length
  );

  /**
   * Take the plan's placeholders off the lane once the footage is shot.
   *
   * Staged cards had no exit: after shooting a card's frame the placeholder
   * stayed on the lane until the plan was restaged or deleted by hand. This
   * removes cards only, so real takes are never caught in the sweep.
   */
  clearShotCards(): void {
    const track = this.videoEngine.tracks().find((candidate) => candidate.id === 't1');
    if (track?.locked) {
      this.aiFeedback.set('THE VISUALS LANE IS LOCKED — UNLOCK IT, THEN CLEAR THE CARDS.');
      return;
    }
    const clips = track?.clips ?? [];
    const cards = clips.filter((clip) => this.isShotCard(clip));
    if (cards.length === 0) {
      this.aiFeedback.set('NO SHOT CARDS ON THE VISUALS LANE.');
      return;
    }
    const footage = clips.filter((clip) => !this.isShotCard(clip)).length;
    cards.forEach((clip) => this.discardClip(clip.id));
    this.aiFeedback.set(
      `REMOVED ${cards.length} SHOT CARD(S) — ${footage} CLIP(S) OF FOOTAGE KEPT.`
    );
  }

  /**
   * The plan's shots, each with the only lane fact the console can honestly
   * report: whether that shot's card is staged. Footage is never tied to a
   * shot, so this says nothing about which frames have been shot.
   */
  readonly plannedShotRows = computed(() => {
    const plan = this.director.plan();
    if (!plan) {
      return [];
    }
    const cards = new Set(
      (this.videoEngine.tracks().find((track) => track.id === 't1')?.clips ?? [])
        .filter((clip) => this.isShotCard(clip))
        .map((clip) => clip.name)
    );
    return plan.shots.map((shot) => {
      const cardName = this.shotCardName(shot);
      return { shot, cardName, staged: cards.has(cardName) };
    });
  });

  /** The name a planned shot is given on the lane, card or shot. */
  private shotCardName(shot: Pick<ShotPlanShot, 'index' | 'title'>): string {
    return `${String(shot.index).padStart(2, '0')} · ${shot.title}`;
  }

  /** Assemble a timeline clip from a planned shot. */
  private shotClip(shot: ShotPlanShot): Omit<VideoClip, 'id' | 'trackId'> {
    return {
      name: this.shotCardName(shot),
      url: '',
      startTime: shot.startTime,
      duration: shot.durationSeconds,
      offset: 0,
      // No media yet: an overlay clip renders as a shot card, which is exactly
      // what a staged storyboard frame should look like.
      type: 'overlay',
      source: 'ai',
      note: shot.description,
      shotType: shot.size,
      effects: createDefaultEffects({
        bgRemoval: false,
        noiseReduction: false,
        brightness: 1,
        contrast: 1,
        filter: this.selectedFilter(),
        transition: this.selectedTransition(),
        transitionDuration: this.transitionDuration(),
        trimStart: 0,
        trimEnd: 0,
      }),
    };
  }

  clearShotPlan(): void {
    this.director.clearPlan();
    this.aiFeedback.set(this.director.plannerNote().toUpperCase());
  }

  // ── Broadcast kit (streamers) ─────────────────────────────────────────

  fireBroadcastCue(): void {
    if (this.videoEngine.countdownRemaining() !== null) {
      this.videoEngine.stopCountdown();
      this.aiFeedback.set('BROADCAST CUE CANCELLED.');
      return;
    }
    this.videoEngine.startCountdown(BROADCAST_CUE_SECONDS);
    this.aiFeedback.set(
      `CUE ROLLING: ${BROADCAST_CUE_SECONDS} SECONDS TO TRANSPORT. HOLD YOUR MARK.`
    );
  }

  toggleLowerThird(): void {
    const enabled = this.videoEngine.toggleLowerThird();
    this.aiFeedback.set(
      enabled
        ? `LOWER THIRD LIVE: "${this.videoEngine.lowerThird().title.toUpperCase()}".`
        : 'LOWER THIRD CLEARED FROM THE PROGRAM FEED.'
    );
  }

  /** Save one tuned limit for the active preset and apply it immediately. */
  updateViewerHealthLimit(
    key: keyof ViewerHealthThresholds,
    value: number | string,
  ): void {
    const numeric = Math.round(Number(value));
    const preset = this.activePreset();
    const next = {
      ...this.viewerHealthSettings.thresholdsFor(preset),
      [key]: numeric,
    };
    if (!isValidViewerHealth(next)) {
      this.aiFeedback.set(
        'KEEP RTT FAIR BELOW POOR, AND HEALTHY BITRATE ABOVE THE POOR LIMIT.',
      );
      this.viewerHealthAnnouncement.set(
        'Viewer health limits were not changed. Keep RTT fair below poor, and healthy bitrate above the poor limit.',
      );
      return;
    }
    this.viewerHealthSettings.setOverride(preset.id, next);
    this.aiFeedback.set(
      `${preset.name.toUpperCase()} VIEWER HEALTH THRESHOLDS UPDATED.`,
    );
    this.viewerHealthAnnouncement.set(
      `${preset.name} viewer health limits updated.`,
    );
  }

  /** Drop the override and return to the delivery preset's own limits. */
  resetViewerHealthLimits(): void {
    const preset = this.activePreset();
    this.viewerHealthSettings.clearOverride(preset.id);
    this.aiFeedback.set(
      `${preset.name.toUpperCase()} VIEWER HEALTH THRESHOLDS RESTORED.`,
    );
    this.viewerHealthAnnouncement.set(
      `${preset.name} viewer health limits reset to the preset values.`,
    );
  }

  /** Return every preset to its own limits in one action. */
  resetAllViewerHealthLimits(): void {
    if (!this.viewerHealthSettings.clearAll()) return;
    this.aiFeedback.set(
      'ALL VIEWER HEALTH OVERRIDES CLEARED — PRESET LIMITS RESTORED. UNDO IS AVAILABLE.',
    );
    this.viewerHealthAnnouncement.set(
      'All viewer health overrides cleared. Preset limits restored. Undo is available for a short time.',
    );
  }

  /** Put the cleared overrides back exactly as they were. */
  undoResetAllViewerHealthLimits(): void {
    if (!this.viewerHealthSettings.undoClearAll()) return;
    const restored = this.viewerHealthOverrideCount();
    this.aiFeedback.set('VIEWER HEALTH OVERRIDES RESTORED.');
    this.viewerHealthAnnouncement.set(
      `${restored} viewer health override${
        restored === 1 ? '' : 's'
      } restored.`,
    );
  }

  /** Toggle one destination; the picker never becomes empty. */
  livePlatformLabel(platform: GoLivePlatform): string {
    return platform === 'smuve' ? 'SMUVE' : this.ingest.platformLabel(platform);
  }

  toggleLiveDestination(platform: GoLivePlatform): void {
    this.liveDestinations.update((current) => {
      if (current.includes(platform)) {
        return current.length === 1
          ? current
          : current.filter((value) => value !== platform);
      }
      return [...current, platform];
    });
  }

  /** Cycle the camera inset corner without touching either capture. */
  cycleCompositeCorner(): void {
    const corners = [
      'top-left',
      'top-right',
      'bottom-right',
      'bottom-left',
    ] as const;
    const current = this.social.compositeLayout().corner;
    const next = corners[(corners.indexOf(current) + 1) % corners.length];
    this.social.setCompositeLayout({ corner: next });
  }

  /** Pick the live source before or during the preflight preview. */
  async selectBroadcastSource(
    source: 'camera' | 'screen' | 'camera-pip',
  ): Promise<void> {
    if (
      this.social.videoSource() === source &&
      !this.social.switchingSource()
    ) {
      return;
    }
    if (!this.social.previewActive() && !this.social.isStreaming()) {
      if (source === 'screen' || source === 'camera-pip') {
        const reason = this.social.screenShareUnavailableReason();
        if (reason) {
          this.aiFeedback.set(reason.toUpperCase());
          return;
        }
      }
      this.social.videoSource.set(source);
      return;
    }
    await this.social.setVideoSource(source);
    const error = this.social.streamError();
    if (error) this.aiFeedback.set(error.toUpperCase());
  }

  /** Start local capture without creating a live stream row. */
  async startBroadcastPreview(): Promise<void> {
    if (
      this.social.isStreaming() ||
      this.social.previewActive() ||
      this.social.previewStarting() ||
      this.social.switchingSource()
    ) {
      // A repeat click must never cancel the capture it just started.
      return;
    }
    const started = await this.social.startPreview();
    if (this.destroyed) return;
    if (!started) {
      // STOP/CANCEL has its own confirmation; do not report it as a failure.
      if (this.social.previewCancelled()) return;
      this.aiFeedback.set(
        (this.social.streamError() || 'PREVIEW COULD NOT START.').toUpperCase(),
      );
      return;
    }
    if (this.social.isStreaming()) return;
    const source =
      this.social.videoSource() === 'screen'
        ? 'SCREEN SHARE'
        : this.social.videoSource() === 'camera-pip'
          ? 'CAMERA + SCREEN'
          : 'CAMERA';
    this.aiFeedback.set(
      `PREVIEW LIVE — ${source}. CHECK THE FRAME AND AUDIO, THEN GO LIVE.`,
    );
  }

  /** Deliberate STOP/CANCEL: also releases a capture awaiting permission. */
  stopBroadcastPreview(): void {
    if (this.social.isStreaming()) return;
    const wasActive = this.social.previewActive();
    const wasStarting = !wasActive && this.social.previewStarting();
    if (!wasStarting && !wasActive) return;
    this.social.stopPreview();
    this.aiFeedback.set(
      wasStarting
        ? 'PREVIEW CANCELLED — CAPTURE RELEASED.'
        : 'PREVIEW STOPPED — CAPTURE RELEASED.',
    );
  }

  /** Go live on the selected platform, carrying the current delivery preset. */
  async goLive(): Promise<void> {
    if (this.broadcastStream()) {
      this.aiFeedback.set('ALREADY ON AIR - END THE CURRENT BROADCAST FIRST.');
      return;
    }
    if (this.liveStream.pendingGolive()) {
      this.aiFeedback.set(
        'AUTHORIZATION WINDOW ALREADY OPEN - FINISH IT OR CLOSE IT BEFORE RETRYING.'
      );
      return;
    }
    const destinations = [...this.liveDestinations()];
    const platform = destinations[0] ?? this.livePlatform();
    const issued = await this.liveStream.golive({
      platform,
      destinations,
      payload: {
        source: 'cinema-engine',
        preset: this.videoEngine.deliveryPreset().id,
        aspectRatio: this.videoEngine.deliveryPreset().aspectRatio,
        mode: this.videoEngine.productionMode()
      }
    });
    this.aiFeedback.set(issued ? `${platform.toUpperCase()} IS LIVE.` : 'BROADCAST COULD NOT START — SIGN IN AND TRY AGAIN.');
  }

  async endLive(): Promise<void> {
    const ended = await this.liveStream.endStream();
    this.aiFeedback.set(
      ended ? 'BROADCAST ENDED. TRANSMISSION CLOSED.' : 'NO ACTIVE BROADCAST TO END.'
    );
  }

  async copyShareUrl(): Promise<void> {
    // A copy with no broadcast behind it used to fail silently, so the only
    // control for the viewer link read as broken before going live.
    if (!this.broadcastStream()) {
      this.aiFeedback.set(
        'NO VIEWER LINK YET - GO LIVE FIRST, THEN COPY IT TO THE CHAT OR BIO.'
      );
      return;
    }
    const copied = await this.liveStream.copyShareUrl();
    this.aiFeedback.set(
      copied
        ? 'VIEWER LINK COPIED TO THE CLIPBOARD.'
        : 'VIEWER LINK COULD NOT BE COPIED - TAKE IT FROM THE BROADCAST WINDOW INSTEAD.'
    );
  }

  // ── Voice direction + keyboard ────────────────────────────────────────

  toggleVoiceControl(): void {
    if (this.voiceEnabled()) {
      this.speechRecognition.stopListening();
      this.voiceEnabled.set(false);
      this.aiFeedback.set('VOICE DIRECTION OFF.');
      return;
    }
    this.voiceEnabled.set(true);
    this.aiFeedback.set('VOICE DIRECTION ARMED — SAY "ROLL", "CUT", "MARK", "GO LIVE".');
    this.speechRecognition.startListening((text) => {
      this.voiceTranscript.set(text);
      this.runVoiceTranscript(text);
    });
  }

  /** Route a transcript through the director's command parser. */
  runVoiceTranscript(text: string): void {
    const command = this.director.parseVoiceCommand(text);
    if (!command) {
      const reply =
        'No cinema command matched. Try "roll", "cut", "mark scene", "beat snap" or "go live".';
      this.aiFeedback.set(`HEARD "${text.toUpperCase()}" — ${reply.toUpperCase()}`);
      this.commandExchange.set({ heard: text, reply });
      return;
    }
    this.runCinemaCommand(command);
    // Most directions answer synchronously; the exchange keeps that answer
    // beside the command line instead of leaving only the distant feedback.
    this.commandExchange.set({ heard: text, reply: this.aiFeedback() });
  }

  /** Text fallback for the same command path (no microphone required). */
  runTypedCommand(): void {
    const text = this.commandInput().trim();
    if (!text) return;
    this.rememberCommand(text);
    this.commandInput.set('');
    this.runVoiceTranscript(text);
  }

  /** Remember a direction without duplicating it, newest first. */
  private rememberCommand(text: string): void {
    const prior = this.commandHistory().filter(
      (entry) => entry.toLowerCase() !== text.toLowerCase()
    );
    this.commandHistory.set([text, ...prior].slice(0, 5));
    this.commandHistoryCursor = -1;
  }

  /** Arrow-key recall: up walks back through directions, down returns. */
  recallCommand(step: -1 | 1): void {
    const history = this.commandHistory();
    if (!history.length) return;
    this.commandHistoryCursor =
      step === -1
        ? this.commandHistoryCursor < 0
          ? 0
          : Math.min(history.length - 1, this.commandHistoryCursor + 1)
        : this.commandHistoryCursor <= 0
          ? -1
          : this.commandHistoryCursor - 1;
    this.commandInput.set(
      this.commandHistoryCursor < 0
        ? ''
        : history[this.commandHistoryCursor]
    );
  }

  /** Run a direction chosen from the recent list. */
  repeatCommand(text: string): void {
    this.commandInput.set(text);
    this.runTypedCommand();
  }

  /** A new keystroke starts a fresh direction, not a recalled one. */
  onCommandInput(value: string): void {
    this.commandInput.set(value);
    this.commandHistoryCursor = -1;
  }

  runCinemaCommand(command: CinemaCommand): void {
    const confirm = (message: string) =>
      this.aiFeedback.set(`COMMAND · ${message}`);
    switch (command.id) {
      case 'play':
        this.videoEngine.play();
        confirm('ROLLING.');
        break;
      case 'pause':
        this.videoEngine.pause();
        confirm('HELD.');
        break;
      case 'take':
        void this.toggleCameraTake();
        break;
      case 'split':
        this.splitAtPlayhead();
        break;
      case 'marker':
        this.addMarkerAtPlayhead();
        break;
      case 'next-marker':
        this.seekRelativeMarker(1);
        break;
      case 'previous-marker':
        this.seekRelativeMarker(-1);
        break;
      case 'auto-cut':
        this.autoCutToBeat();
        break;
      case 'export':
        void this.exportVideo();
        break;
      case 'snap-on':
        this.videoEngine.snapToBeat.set(true);
        confirm('BEAT SNAP ARMED.');
        break;
      case 'snap-off':
        this.videoEngine.snapToBeat.set(false);
        confirm('BEAT SNAP RELEASED.');
        break;
      case 'camera':
        void this.toggleCamera();
        break;
      case 'screen':
        void this.captureScreen();
        break;
      case 'go-live':
        void this.goLive();
        break;
      case 'end-stream':
        void this.endLive();
        break;
      case 'lower-third':
        this.toggleLowerThird();
        break;
      case 'cue':
        this.fireBroadcastCue();
        break;
    }
  }

  /**
   * A tap anywhere outside the monitor readouts dismisses the failure reason.
   * Taps on the badge itself (or the RETRY beside it) stay inside the row.
   */
  /**
   * Closing the tab with an unsaved edit is the one destructive action the
   * editor cannot undo, so ask the browser to hold the unload first.
   */
  @HostListener('window:beforeunload', ['$event'])
  warnBeforeUnload(event: BeforeUnloadEvent): void {
    if (!this.hasUnsavedProjectWork()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  /**
   * A hidden tab stops painting, so a real-time capture would encode blank
   * frames. Pause the active section instead, keep completed parts, and let
   * the queue restart that section when the operator returns.
   */
  @HostListener('document:visibilitychange')
  onExportVisibilityChange(): void {
    if (typeof document === 'undefined') return;
    if (!document.hidden) {
      if (this.pendingHiddenExport && !this.isExporting() && !this.isQueueing()) {
        const pending = this.pendingHiddenExport;
        this.pendingHiddenExport = null;
        this.exportPausedForHidden = false;
        this.exportPaused.set(false);
        this.aiFeedback.set('TAB VISIBLE — RESTARTING THE PAUSED CAPTURE.');
        void this.restartHiddenExport(pending);
        return;
      }
      if (!this.exportPausedForHidden) return;
      this.exportPaused.set(false);
      void this.acquireExportWakeLock();
      this.aiFeedback.set(
        `TAB VISIBLE — RESTARTING THE PAUSED ${this.makerUnitFor(1)}.`
      );
      return;
    }
    if (!this.isExporting() && !this.isQueueing()) return;
    this.exportPausedForHidden = true;
    this.exportPaused.set(true);
    // The browser releases a screen lock when the document hides; drop the
    // stale sentinel so the visible path can request a fresh one.
    this.exportWakeLock = null;
    this.exportAbort?.();
    this.aiFeedback.set(this.hiddenPauseFeedback());
  }

  /** Feedback for a capture a hidden tab paused; it restarts on return. */
  private hiddenPauseFeedback(): string {
    return `EXPORT PAUSED — THE TAB WENT HIDDEN. THE ACTIVE ${this.makerUnitFor(1)} WILL RESTART WHEN YOU RETURN; COMPLETED ${this.makerUnitFor(2)} ARE KEPT.`;
  }

  @HostListener('document:pointerdown', ['$event'])
  closeCgiReasonOnOutsideTap(event: PointerEvent): void {
    if (!this.cgiReasonOpen()) return;
    const target = event.target;
    if (target instanceof Element && target.closest('.monitor-badges')) return;
    this.cgiReasonOpen.set(false);
  }

  /**
   * Editor keyboard map. Deliberately ignored while a field has focus so typing
   * a shot description never toggles the transport.
   */
  @HostListener('window:keydown', ['$event'])
  onWindowKeydown(event: KeyboardEvent): void {
    // Escape dismisses the failure reason even when a field has focus; it is
    // the keyboard equivalent of tapping outside the monitor readouts.
    if (event.key === 'Escape' && this.cgiReasonOpen()) {
      this.cgiReasonOpen.set(false);
      return;
    }
    if (this.isTypingTarget(event.target)) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier && !event.altKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) this.redoEdit();
      else this.undoEdit();
      return;
    }
    if (modifier && !event.altKey && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      this.redoEdit();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    switch (event.key) {
      case ' ':
        event.preventDefault();
        this.videoEngine.togglePlay();
        return;
      case 'ArrowLeft':
        event.preventDefault();
        this.stepPlayhead(event.shiftKey ? -1 : -FRAME_STEP_SECONDS);
        return;
      case 'ArrowRight':
        event.preventDefault();
        this.stepPlayhead(event.shiftKey ? 1 : FRAME_STEP_SECONDS);
        return;
      case 'Home':
        event.preventDefault();
        this.videoEngine.seek(0);
        this.centerOnPlayhead();
        return;
      case 'End':
        event.preventDefault();
        this.videoEngine.seek(this.videoEngine.duration());
        this.centerOnPlayhead();
        return;
      case 'Escape':
        if (this.learnOpen()) {
          event.preventDefault();
          this.closeLearn();
          return;
        }
        this.clearSelection();
        return;
      default:
        break;
    }

    switch (event.key.toLowerCase()) {
      case 's':
        this.splitAtPlayhead();
        break;
      case 'd':
        this.duplicateSelectedClip();
        break;
      case 'm':
        this.addMarkerAtPlayhead();
        break;
      case 'b':
        this.videoEngine.snapToBeat.update((armed) => !armed);
        this.aiFeedback.set(
          `BEAT SNAP ${this.videoEngine.snapToBeat() ? 'ARMED' : 'RELEASED'}.`
        );
        break;
      case 'n':
        this.seekRelativeMarker(1);
        break;
      case 'p':
        this.seekRelativeMarker(-1);
        break;
      case 'delete':
      case 'backspace':
        event.preventDefault();
        this.deleteSelectedClip();
        break;
      default:
        break;
    }
  }

  /** Frame-accurate playhead step used by the arrow keys. */
  private stepPlayhead(deltaSeconds: number): void {
    this.videoEngine.seek(this.videoEngine.currentTime() + deltaSeconds);
  }

  private isTypingTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    return el.isContentEditable === true;
  }

  /**
   * Synchronize the accessible native player with the engine transport. The
   * `muted` autoplay path is intentional: Chrome and Android may reject
   * audible autoplay, while a visible controls bar still lets the artist
   * unmute and take over after a gesture.
   */
  /** A clip's own rate, clamped to the envelope the editor offers. */
  private resolveClipSpeed(clip: VideoClip, clipLocalTime = 0): number {
    // A speed curve makes the rate a function of position in the clip.
    if (clip.effects.speedCurve?.length && typeof this.videoEngine.resolveClipRate === 'function') {
      return this.videoEngine.resolveClipRate(clip, clipLocalTime);
    }
    const speed = Number(clip.effects.speed);
    if (!Number.isFinite(speed) || speed <= 0) return 1;
    return Math.max(MIN_CLIP_SPEED, Math.min(MAX_CLIP_SPEED, speed));
  }

  private syncNativePlayer(): void {
    const player = this.nativePlayerElement;
    const clip = this.activeVideoClip();
    if (!player || !clip?.url) return;

    if (player.src !== clip.url) {
      player.muted = !this.playerUnmuted();
      player.src = clip.url;
      player.load();
    }

    // The native element keeps its own clock and runs at the clip's source
    // speed. Measure picture-local time first (the timeline may sit well
    // into the clip), then read that through the engine's source-time
    // mapping so a trimmed or slowed clip stays frame-accurate against the
    // production timeline.
    const trimStart = Math.max(0, clip.effects.trimStart || 0);
    const clipLocalTime = Math.max(
      0,
      this.videoEngine.currentTime() - clip.startTime - trimStart
    );
    const sourceTime = this.resolveClipSourceTime(clip, clipLocalTime);
    if (sourceTime === null) return;

    if (Number.isFinite(sourceTime) && Math.abs(player.currentTime - sourceTime) > PLAYING_DRIFT_TOLERANCE_SECONDS) {
      try {
        player.currentTime = sourceTime;
      } catch {
        // Metadata may not be available until the first frame on mobile.
      }
    }

    player.playsInline = true;
    // The element's clock is the *source* clock, and `resolveSourceTime` maps
    // timeline time onto it through the clip's own speed. Driving it from the
    // staged FX dial meant a 2× shot played at 1× — re-seeking every drift
    // window — and auditioning a speed for one clip silently retimed every
    // other clip under the playhead.
    const speed = this.resolveClipSpeed(clip);
    if (Math.abs(player.playbackRate - speed) > 0.01) {
      player.playbackRate = speed;
    }
    if (this.videoEngine.isPlaying()) {
      if (player.paused) this.playQuietly(player);
    } else if (!player.paused) {
      this.pauseQuietly(player);
    }
  }

  onNativePlayerPlay(): void {
    if (!this.videoEngine.isPlaying()) this.videoEngine.play();
  }

  onNativePlayerPause(): void {
    if (this.videoEngine.isPlaying()) this.videoEngine.pause();
  }

  onNativePlayerSeek(): void {
    const player = this.nativePlayerElement;
    const clip = this.activeVideoClip();
    if (!player || !clip) return;

    // A native seek lands inside the clip's *source* clock, so invert the
    // engine's source-time mapping — offset, head trim and speed — to place
    // the playhead at the matching timeline position.
    const speed = this.resolveClipSpeed(clip);
    const trimStart = Math.max(0, clip.effects.trimStart || 0);
    const clipLocalTime = Math.max(
      0,
      (player.currentTime - (clip.offset || 0) - trimStart) / speed
    );
    this.videoEngine.seek(clip.startTime + trimStart + clipLocalTime);
  }

  /**
   * Bind or release the live camera stream on the preview's video sink.
   *
   * A sink that holds a stream but is not playing paints nothing, which is
   * indistinguishable from a failed capture, so a bound sink is always kept
   * rolling instead of being attached once and trusted.
   */
  /**
   * Monitor shape, in CSS terms, for the surface on screen: the delivery preset
   * drives the composite, the live stream's own geometry drives the viewfinder.
   *
   * Without this a 9:16 vlog preset or a portrait phone feed was letterboxed
   * inside a fixed 16:9 card, which is the difference between watching the shot
   * and squinting at a thumbnail of it.
   */
  monitorAspectRatio = computed(() => {
    if (this.showCameraSurface()) {
      const settings = this.camera.frameSettings();
      if (settings && settings.width > 0 && settings.height > 0) {
        return settings.width + ' / ' + settings.height;
      }
      return '16 / 9';
    }
    // An armed cutdown reframes the program surface to the platform's own
    // aspect rather than the delivery master's.
    const cutdown = this.cutdownAspect();
    if (cutdown) return cutdown.ratio.replace(':', ' / ');
    return String(this.resolveAspectRatio(this.activePreset()));
  });

  /** Move the viewfinder to another angle from the deck's angle rail. */
  async selectCameraAngle(angle: CameraAngle): Promise<void> {
    if (!this.camera.canSwitchDevice()) {
      this.aiFeedback.set(
        'FINISH THE CURRENT CAMERA TAKE BEFORE SWITCHING ANGLES.'
      );
      return;
    }
    const switched = await this.camera.selectAngle(angle);
    // A focus/scrollIntoView nudge between the two sensors (the routed
    // scroller carries bottom dock padding) must not leave the monitor top
    // above the strip once the angle lands.
    if (switched) this.revealMonitorFit('camera');
    this.aiFeedback.set(
      switched
        ? 'CAMERA ANGLE: ' +
            this.camera.activeAngleLabel().toUpperCase() +
            '. ' +
            this.camera.statusDetail()
        : 'THAT ANGLE IS NOT AVAILABLE HERE. ' +
            (this.camera.lastError() ?? '').toUpperCase()
    );
  }

  /**
   * Cycle to the next angle — the flip button sitting on the viewfinder, the
   * gesture every camera app has trained operators to reach for.
   */
  async flipCameraAngle(): Promise<void> {
    const angles = this.camera.angles();
    if (angles.length < 2) return;
    const current = angles.findIndex((angle) => angle.isActive);
    await this.selectCameraAngle(angles[(current + 1) % angles.length]);
  }

  private syncCameraElement(): void {
    const video = this.cameraFeed?.nativeElement;
    if (!video) return;
    const stream = this.camera.stream();
    if (stream && video.srcObject !== stream) {
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      this.playQuietly(video);
      return;
    }
    if (stream) {
      if (video.paused) this.playQuietly(video);
      return;
    }
    if (video.srcObject) video.srcObject = null;
  }

  // ── Program monitor (source, transport, fullscreen) ────────────────────

  /**
   * Switch the monitor between the timeline composite and the live viewfinder.
   * The camera sink keeps decoding in both states, so switching back is instant
   * and never restarts the device.
   */
  setMonitorSource(source: 'program' | 'camera'): void {
    this.cgiReasonOpen.set(false);
    this.monitorSource.set(source);
    if (source === 'camera') {
      this.clearMonitorFit();
      this.syncCameraElement();
    } else {
      // Tapping PROGRAM can scroll the taller monitor head back into view and
      // push the program card and HUD below the strip. A switch from a live
      // camera refits; an idle switch on a tall viewport leaves scroll alone.
      this.revealMonitorFit('program', this.camera.isLive());
    }
  }

  /** Scrub the transport from the monitor's own slider. */
  onMonitorSeek(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    this.videoEngine.seek(value);
  }

  /** Stop and rewind — the transport's escape hatch after auditioning a cut. */
  stopTransport(): void {
    this.videoEngine.pause();
    this.videoEngine.seek(0);
  }

  /**
   * Native playback starts muted so Chrome and Android may roll it without a
   * user gesture; this is the explicit opt-in that turns the sound on.
   */
  togglePlayerAudio(): void {
    this.playerUnmuted.update((value) => !value);
    const player = this.nativePlayerElement;
    if (player) {
      player.muted = !this.playerUnmuted();
      if (!player.muted) this.playQuietly(player);
    }
    this.aiFeedback.set(
      this.playerUnmuted() ? 'PLAYER AUDIO UNMUTED.' : 'PLAYER AUDIO MUTED.'
    );
  }

  /** Follow the native controls' own mute/volume button. */
  onNativePlayerVolumeChange(): void {
    const player = this.nativePlayerElement;
    if (player) this.playerUnmuted.set(!player.muted && player.volume > 0);
  }

  /** Send the clip under the playhead to the browser's download shelf. */
  downloadActiveClip(): void {
    const clip = this.activeVideoClip();
    if (!clip?.url) {
      this.aiFeedback.set('NO CLIP UNDER THE PLAYHEAD TO DOWNLOAD.');
      return;
    }
    this.triggerDownload(clip.url, clip.name);
    this.aiFeedback.set(clip.name.toUpperCase() + ' DOWNLOAD STARTED.');
  }

  async toggleMonitorFullscreen(): Promise<void> {
    if (typeof document === 'undefined') return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      await this.stageSurface?.nativeElement.requestFullscreen();
    } catch {
      this.aiFeedback.set('FULLSCREEN WAS REFUSED BY THE BROWSER.');
    }
  }

  // ── Capture deck (high-quality stills and takes) ────────────────────────

  /**
   * Everything the Capture Deck can hand back.
   *
   * Stills are held in `captures` as they are shot, with their own bytes, so a
   * download is the resolution that was captured rather than the preview's.
   * Takes are read straight off the lanes: the recorder already parked them
   * there, and a second copy would only drift out of date.
   */
  deckCaptures = computed<CinemaCapture[]>(() => {
    const takes = this.videoEngine
      .tracks()
      .flatMap((track) => track.clips)
      .filter(
        (clip) =>
          clip.type === 'video' &&
          !!clip.url &&
          (clip.source === 'camera' || clip.source === 'screen')
      )
      .map((clip) => ({
        id: 'take-' + clip.id,
        kind: 'video' as const,
        name: clip.name,
        fileName:
          this.takeFileNames.get(clip.url) ??
          clip.name.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.webm',
        url: clip.url,
        blob: null,
        width: 0,
        height: 0,
        seconds: clip.duration,
        sizeLabel: this.formatSeconds(clip.duration) + ' take',
        capturedAt: 0,
        ingested: true,
      }));
    const dismissed = new Set(this.dismissedTakeIds());
    return [...this.captures(), ...takes].filter(
      (capture) => !dismissed.has(capture.id),
    );
  });

  /** Drop a capture from the deck without touching a timeline clip. */
  removeCapture(capture: CinemaCapture): void {
    if (capture.kind === 'photo') {
      this.captures.update((list) =>
        list.filter((entry) => entry.id !== capture.id),
      );
      // An ingested still is still referenced by its timeline clip.
      if (!capture.ingested && this.ownedObjectUrls.delete(capture.url)) {
        URL.revokeObjectURL(capture.url);
      }
    } else {
      this.dismissedTakeIds.update((ids) =>
        ids.includes(capture.id) ? ids : [...ids, capture.id],
      );
    }
    this.aiFeedback.set('CAPTURE REMOVED FROM THE DECK.');
  }

  /**
   * Still width follows the capture quality the operator picked: a 4K take
   * pinned at 3840 was previously photographed at 1920, so the shutter quietly
   * returned half the detail of the recording beside it.
   */
  private resolveStillMaxWidth(): number {
    return this.camera.frameSettings()?.width || CAMERA_STILL_FALLBACK_WIDTH;
  }

  /**
   * Photo shutter.
   *
   * Asks the service for a full-resolution still — `ImageCapture` returns the
   * sensor frame, which a canvas grab can never reach — and falls back to the
   * quick-frame path when the host cannot produce one. Either way the shot is
   * cut into the overlays lane and kept on the deck for download.
   */
  async captureCameraPhoto(): Promise<void> {
    if (!this.camera.isLive()) {
      this.aiFeedback.set('START THE CAMERA BEFORE TAKING A PHOTO.');
      return;
    }

    // Only a shot that will actually fire the torch gets the burst; a burst on
    // every photo would claim a light the device does not have.
    if (this.camera.flash() && this.camera.torchAvailable()) {
      this.fireCameraFlashBurst();
    }

    const shot = await this.camera.capturePhoto(
      this.cameraFeed?.nativeElement,
      { maxWidth: this.resolveStillMaxWidth() }
    );
    if (!shot) {
      // No sensor implementation, or a feed that has not painted yet. The canvas
      // grab carries its own honest failure message.
      this.captureCameraFrame();
      return;
    }

    const url = URL.createObjectURL(shot.blob);
    this.ownedObjectUrls.add(url);
    this.cameraTakeCount.update((count) => count + 1);
    const stillName =
      this.cameraSourceLabel() + ' Photo ' + this.cameraTakeCount();
    const capture = this.registerCapture({
      kind: 'photo',
      name: stillName,
      url,
      blob: shot.blob,
      width: shot.width,
      height: shot.height,
    });
    this.ingestCapture(capture);
    this.aiFeedback.set(
      stillName.toUpperCase() +
        ' — ' +
        shot.width +
        '×' +
        shot.height +
        ' ' +
        (shot.source === 'image-capture' ? 'SENSOR' : 'CANVAS') +
        ' STILL CUT INTO THE OVERLAYS LANE.'
    );
  }

  /**
   * Arm or disarm the hardware flash.
   *
   * The toggle is disabled without a torch, but the shuttered path can still be
   * reached by keyboard, so this reports the refusal instead of silently
   * pretending the light is on.
   */
  async toggleCameraFlash(): Promise<void> {
    const armed = await this.camera.setFlash(!this.camera.flash());
    if (!armed) {
      this.aiFeedback.set(
        'NO HARDWARE FLASH ON THIS CAMERA — THE SHOT IS LIT BY THE SCENE ALONE.'
      );
      return;
    }
    this.aiFeedback.set(
      this.camera.flash()
        ? 'FLASH ARMED — PHOTOS FIRE IT FOR THE EXPOSURE, TAKES KEEP IT LIT.'
        : 'FLASH OFF — THE TORCH STAYS DARK.'
    );
  }

  /** Show the burst over the viewfinder for the length of the exposure. */
  private fireCameraFlashBurst(): void {
    if (this.flashBurstTimer !== null) clearTimeout(this.flashBurstTimer);
    this.cameraFlashBurst.set(true);
    this.flashBurstTimer = setTimeout(() => {
      this.cameraFlashBurst.set(false);
      this.flashBurstTimer = null;
    }, FLASH_BURST_MS);
  }

  /** Retarget the capture resolution — and the recorder's bitrate with it. */
  async changeCaptureQuality(quality: CaptureQuality): Promise<void> {
    const applied = await this.camera.setQuality(quality);
    this.aiFeedback.set(
      applied
        ? 'CAPTURE QUALITY: ' + this.camera.qualityLabel() + '.'
        : 'QUALITY CHANGE BLOCKED WHILE A TAKE IS ROLLING.'
    );
  }

  /** Cut a capture into the timeline. Idempotent: an ingested one is a no-op. */
  ingestCapture(capture: CinemaCapture): void {
    if (capture.ingested) return;

    const isPhoto = capture.kind === 'photo';
    const duration = isPhoto
      ? this.resolveIngestDuration()
      : Math.max(1, capture.seconds || this.resolveIngestDuration());

    this.videoEngine.addClip(isPhoto ? 't2' : 't1', {
      name: capture.name,
      url: capture.url,
      startTime: this.videoEngine.currentTime(),
      duration,
      offset: 0,
      type: isPhoto ? 'image' : 'video',
      source: this.camera.sourceType(),
      effects: createDefaultEffects({
        bgRemoval: false,
        noiseReduction: false,
        brightness: 1,
        contrast: 1,
        filter: this.selectedFilter(),
        transition: this.selectedTransition(),
        transitionDuration: this.transitionDuration(),
        trimStart: this.resolveTrimAmount(duration),
        trimEnd: this.resolveTrimAmount(duration),
      }),
    });

    capture.ingested = true;
    this.captures.update((list) => [...list]);
  }

  /**
   * Save a capture. Stills are watermarked on the way out for free-tier
   * accounts; video masters already carry the badge from `paintFrame`, and
   * raw takes without bytes are handed to the browser as the source file.
   */
  async downloadCapture(capture: CinemaCapture): Promise<void> {
    if (capture.blob) {
      const deliverable =
        capture.kind === 'photo'
          ? await watermarkImageBlob(
              capture.blob,
              this.watermarkService.policy()
            )
          : capture.blob;
      this.exportService.downloadBlob(deliverable, capture.fileName);
    } else {
      this.triggerDownload(capture.url, capture.fileName);
    }
    const watermarkNote =
      capture.kind === 'photo' && this.watermarkService.shouldWatermark()
        ? ' - FREE-TIER WATERMARK APPLIED.'
        : '';
    this.aiFeedback.set(
      capture.name.toUpperCase() +
        ' DOWNLOAD STARTED (' +
        capture.fileName +
        ').' +
        watermarkNote
    );
  }

  /** Put the playhead on the clip a deck capture came from. */
  locateCapture(capture: CinemaCapture): void {
    const clip = this.videoEngine
      .tracks()
      .flatMap((track) => track.clips)
      .find(
        (entry) => entry.url === capture.url && entry.name === capture.name
      );
    if (!clip) return;
    this.setMonitorSource('program');
    this.videoEngine.seek(clip.startTime);
    this.aiFeedback.set('PLAYHEAD ON ' + clip.name.toUpperCase() + '.');
  }

  private cameraSourceLabel(): string {
    return this.camera.sourceType() === 'screen' ? 'Screen' : 'Camera';
  }

  /** File a capture on the deck, stamping its name, size and extension. */
  private registerCapture(input: { kind: 'photo' | 'video'; name: string; url: string; blob: Blob | null; width?: number; height?: number; seconds?: number; ingested?: boolean }): CinemaCapture {
    const capture: CinemaCapture = {
      id: 'cap-' + Date.now() + '-' + this.captures().length,
      kind: input.kind,
      name: input.name,
      fileName:
        input.name.replace(/[^a-zA-Z0-9._-]+/g, '_') +
        '.' +
        this.extensionForMime(
          input.blob?.type,
          input.kind === 'photo' ? 'jpg' : 'webm'
        ),
      url: input.url,
      blob: input.blob,
      width: input.width ?? 0,
      height: input.height ?? 0,
      seconds: input.seconds ?? 0,
      sizeLabel: input.blob ? this.formatBytes(input.blob.size) : 'on timeline',
      capturedAt: Date.now(),
      ingested: input.ingested ?? false
    };
    this.captures.update((list) => [capture, ...list]);
    return capture;
  }

  private triggerDownload(url: string, fileName: string): void {
    if (typeof document === 'undefined') return;
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
    const megabytes = bytes / (1024 * 1024);
    return megabytes >= 1
      ? megabytes.toFixed(1) + ' MB'
      : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  /**
   * Paint loop.
   *
   * Frames are only worth producing while something moves: a paused timeline
   * with no camera would otherwise repaint a 1920x1080 canvas sixty times a
   * second for a picture that cannot change, which is measurable heat and
   * battery on a phone. While a take is recording the clean master surface is
   * painted instead and mirrored into the monitor, so the file comes from
   * exactly what the operator is watching.
   */
  private startCanvasLoop() {
    let lastPaint = 0;
    let lastSignature = '';
    /**
     * Everything that changes what a stopped frame looks like. Scrubbing with
     * the transport paused never sets `isPlaying`, so without this the monitor
     * would only refresh on the idle tick and a drag would feel stuck.
     */
    const signature = () =>
      [
        this.videoEngine.currentTime(),
        this.monitorSource(),
        this.camera.status(),
        this.activePreset().id,
        this.videoEngine.productionMode(),
        this.videoEngine
          .tracks()
          .map((track) => track.clips.length)
          .join(','),
      ].join('|');
    const render = (timestamp = 0) => {
      const canvas = this.previewCanvas?.nativeElement;
      const ctx = this.canvasCtx;
      if (canvas && ctx && typeof document !== 'undefined' && !document.hidden) {
        const live =
          this.exportActive ||
          this.videoEngine.isPlaying() ||
          this.camera.isLive();
        const current = live ? '' : signature();
        if (
          !live &&
          current === lastSignature &&
          timestamp - lastPaint < IDLE_REPAINT_INTERVAL_MS
        ) {
          this.animFrame = requestAnimationFrame(render);
          return;
        }
        lastPaint = timestamp;
        lastSignature = current;
        try {
          if (this.exportActive && this.exportCanvas && this.exportCtx) {
            this.paintFrame(
              this.exportCanvas,
              this.exportCtx,
              true,
              this.transparentExport(),
            );
            this.mirrorExportIntoPreview(canvas, ctx);
          } else {
            this.paintFrame(canvas, ctx, false);
          }
        } catch (error: any) {
          // One bad frame (a lost GPU context, a half-decoded asset) must not
          // end the loop: the next frame retries and the editor stays usable.
          // The error is throttled so a persistent fault cannot flood the log.
          if (timestamp - this.lastPaintErrorAt > 1000) {
            this.lastPaintErrorAt = timestamp;
            this.logger.error('Preview paint failed; retrying next frame', error);
          }
        }
      }
      this.animFrame = requestAnimationFrame(render);
    };
    this.animFrame = requestAnimationFrame(render);
  }

  /** Downscale the clean master into the monitor so the preview tracks it. */
  private mirrorExportIntoPreview(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D
  ): void {
    if (!this.exportCanvas) return;
    this.tuneContext(ctx);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    // The master may be transparent. The operator still needs a stable dark
    // backdrop, not trails of the previous frame showing through the alpha.
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(this.exportCanvas, 0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  /** Paint the operator view once (the loop's non-export path). */
  private renderPreview() {
    const canvas = this.previewCanvas?.nativeElement;
    if (!this.canvasCtx || !canvas) return;
    this.paintFrame(canvas, this.canvasCtx, false);
  }

  /**
   * Paint one frame.
   *
   * `clean` is the master path: programme graphics (titles, lower third,
   * countdown) stay, because they are part of the picture, but every operator
   * diagnostic - scanlines, corner brackets, transport badge, preset label,
   * camera name, safe-zone guides and the per-clip uplink readout - is
   * suppressed, so a downloaded file is not a screenshot of the editor.
   */
  private paintFrame(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    clean: boolean,
    preserveAlpha = false
  ): void {
    this.tuneContext(ctx);
    if (preserveAlpha) {
      // Transparent delivery keeps the surface's alpha channel; compositing a
      // dark fill here would make every transparent-exported master opaque.
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = '#020617';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    const time = this.videoEngine.currentTime();
    const activeClips = this.videoEngine.getActiveClips(time);
    const liveFeed = this.cameraFeed?.nativeElement;
    const liveCamera = this.camera.isLive() && !!liveFeed;

    // The live camera is the viewfinder: it sits under every timeline clip.
    if (liveCamera && liveFeed) {
      this.drawCameraFeed(ctx, canvas, liveFeed);
    }

    if (activeClips.length > 0) {
      activeClips.forEach((clip) => {
        const trimStart = Math.max(0, clip.effects.trimStart || 0);
        const trimEnd = Math.max(0, clip.effects.trimEnd || 0);
        const activeDuration = Math.max(
          MIN_ACTIVE_CLIP_DURATION,
          clip.duration - trimStart - trimEnd
        );
        const clipStart = clip.startTime + trimStart;
        const clipLocalTime = Math.max(0, time - clipStart);

        // The clip is painted onto a detached scratch layer first, and the
        // layer is what gets composited through the transition. That keeps
        // undecoded media from ever reaching the frame and makes a
        // directional wipe a real clip region rather than an alpha guess.
        const layer = this.renderClipLayer(
          canvas,
          clip,
          clipLocalTime,
          activeDuration
        );
        if (layer) {
          this.compositeClipLayer(
            ctx,
            canvas,
            layer,
            clip,
            clipLocalTime,
            activeDuration
          );
        }

        // Operator diagnostics never reach the master: they are the editor's
        // instrument readings, not picture.
        if (clean) return;
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.filter = 'none';
        ctx.font = '10px "Public Sans"';
        ctx.fillStyle = '#10b981';
        ctx.fillText(`UPLINK: ${clip.name.toUpperCase()}`, 20, 30);
        ctx.fillText(`TIMESTAMP: ${time.toFixed(3)}s`, 20, 45);
        ctx.fillText(
          `FX: ${clip.effects.filter.toUpperCase()} · ${clip.effects.transition.toUpperCase()} · TRIM ${trimStart.toFixed(1)}s/${trimEnd.toFixed(1)}s`,
          20,
          HUD_FX_LINE_Y
        );
        ctx.restore();
      });
    } else if (!liveCamera && !preserveAlpha) {
      ctx.font = '12px "Public Sans"';
      ctx.fillStyle = '#1e293b';
      ctx.textAlign = 'center';
      ctx.fillText(
        'WAITING FOR MEDIA SIGNAL...',
        canvas.width / 2,
        canvas.height / 2
      );
    }

    this.pauseIdleMedia(activeClips);
    this.drawCaptionCue(ctx, canvas, time);
    this.drawBroadcastGraphics(ctx, canvas);
    if (!clean) {
      this.drawDiagnostics(ctx, canvas);
      this.drawCameraDiagnostic(ctx, canvas, liveFeed);
    }
    if (this.watermarkService.shouldWatermark()) {
      drawWatermarkOnCanvas(
        ctx,
        canvas.width,
        canvas.height,
        this.watermarkService.policy()
      );
    }
  }

  /** Per-clip stabilization state: previous thumbnail + smoothed correction. */
  private stabState = new Map<string, { prev: Uint8ClampedArray | null; x: number; y: number; rot: number }>();
  private stabThumb: HTMLCanvasElement | null = null;
  private stabThumbCtx: CanvasRenderingContext2D | null = null;

  /** Draw the active caption cue (burnt in, so exports carry it). */
  private drawCaptionCue(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    time: number,
  ): void {
    const cue = typeof this.videoEngine.captionAt === 'function'
      ? this.videoEngine.captionAt(time)
      : null;
    if (!cue) return;
    const insets = this.frameInsets(canvas);
    const maxWidth = canvas.width * 0.86;
    let fontSize = Math.max(16, Math.round(canvas.height * 0.038));
    ctx.save();
    ctx.textAlign = 'center';
    // Long cues used to paint one line inside a box capped at 86% of the frame,
    // so the words ran straight past the scrim — worst on a vertical cutdown.
    // Wrap first, shrink only if three lines still overflow, then size the box
    // to what is actually drawn.
    let lines: string[] = [];
    let boxWidth = maxWidth;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      ctx.font = `700 ${fontSize}px "Public Sans", sans-serif`;
      // Wrapping always satisfies the width, so the cap that matters is the
      // line count: shrink until the whole cue fits on three lines rather than
      // painting a truncated sentence.
      const wrapped = this.wrapText(ctx, cue.text, maxWidth - fontSize * 1.6);
      lines = wrapped.slice(0, 3);
      boxWidth = Math.min(
        maxWidth,
        Math.max(...lines.map((line) => ctx.measureText(line).width)) +
          fontSize * 1.6,
      );
      if (wrapped.length <= 3) break;
      fontSize = Math.max(12, Math.round(fontSize * 0.85));
      ctx.font = `700 ${fontSize}px "Public Sans", sans-serif`;
    }
    const lineHeight = fontSize * 1.2;
    const pad = fontSize * 0.25;
    const boxHeight = lines.length * lineHeight + pad * 2;
    const boxX = (canvas.width - boxWidth) / 2;
    // Vertical frames reserve the lower band for platform chrome, so the cue
    // rides above it instead of hiding behind a TikTok/Reels action rail. A
    // live lower third owns the bottom-left corner, so captions stack above it
    // instead of printing through the strap.
    const strapInset = this.videoEngine.lowerThird().enabled ? 0.12 : 0;
    const boxY =
      canvas.height -
      boxHeight -
      canvas.height * (insets.captionBottom + strapInset);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
    ctx.fillRect(boxX, boxY, boxWidth, boxHeight);
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    lines.forEach((line, index) => {
      ctx.fillText(
        line,
        canvas.width / 2,
        boxY + pad + lineHeight * (index + 0.5),
      );
    });
    ctx.restore();
  }

  /**
   * Graphic margins for the current frame shape. A 9:16 social cutdown loses
   * its bottom band to the platform's own controls, so captions, straps and the
   * safe-zone guide lift above it; 16:9 keeps the broadcast titling margins.
   */
  private frameInsets(canvas: { width: number; height: number }): {
    side: number;
    top: number;
    bottom: number;
    captionBottom: number;
  } {
    const vertical = canvas.height > canvas.width;
    return vertical
      ? { side: 0.08, top: 0.14, bottom: 0.18, captionBottom: 0.18 }
      : { side: 0.12, top: 0.1, bottom: 0.1, captionBottom: 0.06 };
  }

  /** Update the stabilization estimate from the just-painted layer. */
  private updateStabilization(
    clip: VideoClip,
    layer: HTMLCanvasElement,
  ): void {
    const settings = clip.effects.stabilization;
    if (!settings?.enabled) {
      this.stabState.delete(clip.id);
      return;
    }
    try {
      if (!this.stabThumb) {
        this.stabThumb = document.createElement('canvas');
        this.stabThumbCtx = this.stabThumb.getContext('2d');
      }
      const thumb = this.stabThumb;
      const tctx = this.stabThumbCtx;
      if (!thumb || !tctx) return;
      const TW = 96;
      const TH = 54;
      if (thumb.width !== TW || thumb.height !== TH) { thumb.width = TW; thumb.height = TH; }
      tctx.drawImage(layer, 0, 0, TW, TH);
      const rgba = tctx.getImageData(0, 0, TW, TH).data;
      const gray = toGrayscaleThumb(rgba, TW, TH, TW, TH);
      const state = this.stabState.get(clip.id) ?? { prev: null, x: 0, y: 0, rot: 0 };
      if (state.prev) {
        const measured = estimateTranslation(state.prev, gray, TW, TH, 6);
        const next = smoothCorrection(state, measured, settings.strength ?? DEFAULT_STABILIZATION.strength);
        state.x = next.x;
        state.y = next.y;
        // Rotation: differential quadrant shift, smoothed like translation.
        const measuredRot = estimateRotationDegrees(state.prev, gray, TW, TH, 4);
        state.rot = smoothRotation(state.rot, measuredRot, settings.strength ?? DEFAULT_STABILIZATION.strength);
      }
      state.prev = gray;
      this.stabState.set(clip.id, state);
    } catch {
      // Tainted surface: stabilization silently no-ops for this clip.
    }
  }

  /** The detached scratch layer every clip is painted onto before compositing. */
  private scratchLayer: HTMLCanvasElement | null = null;
  private scratchCtx: CanvasRenderingContext2D | null = null;
  /** Detached grain tile reused by the film-grain FX pass. */
  private grainTile: HTMLCanvasElement | null = null;

  /**
   * Resolve (creating or resizing on demand) the scratch layer the renderer
   * paints clips into. The layer is intentionally detached — it never reaches
   * the document, so it cannot be mistaken for the monitor's own canvas.
   */
  private ensureScratchLayer(
    width: number,
    height: number
  ): { layer: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (!this.scratchLayer || !this.scratchCtx) {
      if (typeof document === 'undefined') return null;
      const layer = document.createElement('canvas');
      const ctx = layer.getContext('2d');
      if (!ctx) return null;
      this.scratchLayer = layer;
      this.scratchCtx = ctx;
    }
    const layer = this.scratchLayer;
    if (layer.width !== width || layer.height !== height) {
      layer.width = width;
      layer.height = height;
    }
    return { layer, ctx: this.scratchCtx as CanvasRenderingContext2D };
  }

  /**
   * Paint one clip onto the scratch layer: the grade, the media (or the
   * placeholder), the background key, title/narration burn-in, the denoise
   * pass and the FX rack — everything the clip carries with it.
   *
   * @returns the layer to composite, or null when no 2D surface is available.
   */
  private renderClipLayer(
    canvas: HTMLCanvasElement,
    clip: VideoClip,
    clipLocalTime: number,
    activeDuration: number
  ): HTMLCanvasElement | null {
    const scratch = this.ensureScratchLayer(canvas.width, canvas.height);
    if (!scratch) return null;
    const { layer, ctx } = scratch;
    void activeDuration;

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.filter = this.resolveCanvasFilter(clip.effects);
    ctx.clearRect(0, 0, layer.width, layer.height);

    // Keyframe transform (position/scale/opacity/rotation) wraps the whole
    // clip — media, title card and subtitle — so animated overlays move too.
    // Identity when the clip has no keyframes: existing renders are unchanged.
    this.applyKeyframeTransform(ctx, clip, clipLocalTime, layer.width, layer.height);

    const media = this.resolveMediaElement(clip);
    const painted = media
      ? this.drawMediaContain(ctx, layer, media, clip, clipLocalTime)
      : false;

    // The Three.js layer is transparent by default, so it composites over the
    // decoded media. Drawing it before the key/mask/grade passes keeps a CGI
    // layer inside the same finish chain as footage.
    const cgiCanvas = clip.effects.cgiScene?.enabled
      ? this.cgiRenderer.render(
          clip.effects.cgiScene,
          layer.width,
          layer.height,
          clipLocalTime,
          activeDuration,
        )
      : null;
    if (cgiCanvas) ctx.drawImage(cgiCanvas, 0, 0);

    // Real chroma key. Legacy `bgRemoval` (no settings) keys the green
    // screen; explicit settings win when present.
    const chroma = this.resolveChromaKey(clip.effects);
    if (chroma) {
      this.applyChromaKeyToLayer(ctx, layer, chroma);
    }

    if (clip.effects.lut) {
      this.applyLutToLayer(ctx, layer, clip.effects.lut);
    }

    if (clip.effects.mask) {
      this.applyClipMask(ctx, layer, clip.effects.mask);
    }

    if (clip.effects.title) {
      this.drawTitleCard(ctx, layer, clip.effects.title);
    } else if (!painted && !clip.effects.voiceover && !cgiCanvas) {
      this.drawSignalPlaceholder(ctx, layer, clip);
    }

    if (clip.effects.voiceover) {
      this.drawNarrationSubtitle(ctx, layer, clip.effects.voiceover);
    }

    if (clip.effects.noiseReduction) {
      this.applyNoiseReduction(ctx, layer);
    }
    this.applyFxRackPasses(ctx, layer, clip.effects.fx);
    if (clip.effects.aiVfx) {
      // Recipes render last so their sparks, auras and glitches sit over the
      // graded picture and are burnt into the export like every other pass.
      renderAiVfx(
        ctx,
        layer,
        clip.effects.aiVfx,
        // Beat-locked passes read the bed's absolute timeline, not the clip's
        // own zero, so an impact lands where the song's hit actually is.
        clip.startTime + Math.max(0, clip.effects.trimStart || 0) + clipLocalTime,
        layer.width,
        layer.height,
        this.videoEngine.aiVfxTransientTrack()
      );
    }
    this.updateStabilization(clip, layer);

    ctx.restore();
    return layer;
  }

  /**
   * Composite a clip's scratch layer through its transition. Directional
   * moves are geometry on the frame — a wipe is a real clip region, a slide
   * a real translation — while fades and dissolves ride the alpha ramp.
   */
  private compositeClipLayer(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    layer: HTMLCanvasElement,
    clip: VideoClip,
    clipLocalTime: number,
    activeDuration: number
  ): void {
    const transition = clip.effects.transition;
    const transitionDuration = clip.effects.transitionDuration;
    const alpha = this.resolveTransitionAlpha(
      clipLocalTime,
      activeDuration,
      transition,
      transitionDuration
    );
    const progress =
      transitionDuration > 0
        ? Math.max(
            0,
            Math.min(
              1,
              clipLocalTime /
                Math.max(0.001, Math.min(transitionDuration, activeDuration / 2))
            )
          )
        : 1;
    const width = canvas.width;
    const height = canvas.height;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.filter = 'none';
    switch (transition) {
      case 'wipe-right':
        ctx.beginPath();
        ctx.rect(0, 0, width * progress, height);
        ctx.clip();
        ctx.drawImage(layer, 0, 0);
        break;
      case 'wipe-left':
        ctx.beginPath();
        ctx.rect(width * (1 - progress), 0, width * progress, height);
        ctx.clip();
        ctx.drawImage(layer, 0, 0);
        break;
      case 'wipe-down':
        ctx.beginPath();
        ctx.rect(0, 0, width, height * progress);
        ctx.clip();
        ctx.drawImage(layer, 0, 0);
        break;
      case 'wipe-up':
        ctx.beginPath();
        ctx.rect(0, height * (1 - progress), width, height * progress);
        ctx.clip();
        ctx.drawImage(layer, 0, 0);
        break;
      case 'slide-left':
        ctx.translate(width * (1 - progress), 0);
        ctx.drawImage(layer, 0, 0);
        break;
      case 'slide-right':
        ctx.translate(-width * (1 - progress), 0);
        ctx.drawImage(layer, 0, 0);
        break;
      case 'zoom-in': {
        const scale = 1 + (1 - progress) * 0.3;
        ctx.translate(width / 2, height / 2);
        ctx.scale(scale, scale);
        ctx.translate(-width / 2, -height / 2);
        ctx.drawImage(layer, 0, 0);
        break;
      }
      case 'zoom-out': {
        const scale = 0.7 + progress * 0.3;
        ctx.translate(width / 2, height / 2);
        ctx.scale(scale, scale);
        ctx.translate(-width / 2, -height / 2);
        ctx.drawImage(layer, 0, 0);
        break;
      }
      case 'blur':
        ctx.filter = `blur(${((1 - progress) * 12).toFixed(1)}px)`;
        ctx.drawImage(layer, 0, 0);
        break;
      default:
        // Cut, fade, dissolve and flash all land on the frame whole; the
        // alpha ramp (and the flash's short window) carries the blend.
        ctx.drawImage(layer, 0, 0);
        break;
    }
    ctx.restore();
  }

  /**
   * Resolve the active chroma key for a clip, or null when keying is off.
   * Legacy `bgRemoval: true` with no settings keys the green screen, so
   * projects saved before chroma settings existed keep working.
   */
  private resolveChromaKey(effects: VideoClip['effects']): ChromaKeySettings | null {
    const settings = effects.chromaKey;
    if (settings) return settings.enabled ? settings : null;
    return effects.bgRemoval ? { ...DEFAULT_CHROMA_KEY } : null;
  }

  /** Run the chroma key over the painted layer (taint-safe). */
  private applyChromaKeyToLayer(
    ctx: CanvasRenderingContext2D,
    layer: HTMLCanvasElement,
    settings: ChromaKeySettings,
  ): void {
    try {
      const frame = ctx.getImageData(0, 0, layer.width, layer.height);
      applyChromaKey(frame.data, settings);
      ctx.putImageData(frame, 0, 0);
    } catch {
      // Tainted or unreadable surface: skip the key, keep the picture.
    }
  }

  /** Apply an imported 3D LUT to the painted layer (taint-safe). */
  private applyLutToLayer(
    ctx: CanvasRenderingContext2D,
    layer: HTMLCanvasElement,
    lut: import('../../services/lut').CubeLut,
  ): void {
    try {
      const frame = ctx.getImageData(0, 0, layer.width, layer.height);
      applyLut(frame.data, lut, 1);
      ctx.putImageData(frame, 0, 0);
    } catch {
      // Tainted surface: keep the ungraded picture.
    }
  }

  /**
   * Clip the painted layer to the mask shape. The mask is built on a scratch
   * surface (white outside, hole where the shape keeps) and composited with
   * `destination-out`, so feather is a real blur on the edge. The keyframe /
   * PiP transform is temporarily cleared: the mask is in frame space, and
   * `getImageData`-style pixel passes must not see the transform either.
   */
  private applyClipMask(
    ctx: CanvasRenderingContext2D,
    layer: HTMLCanvasElement,
    mask: ClipMaskSettings,
  ): void {
    try {
      const scratch = this.ensureMaskLayer(layer.width, layer.height);
      if (!scratch) return;
      const { layer: maskLayer, ctx: mctx } = scratch;
      mctx.save();
      mctx.globalCompositeOperation = 'source-over';
      mctx.globalAlpha = 1;
      mctx.filter = 'none';
      mctx.clearRect(0, 0, maskLayer.width, maskLayer.height);
      if (!mask.invert) {
        // White = erase. Cut the kept region out of it.
        mctx.fillStyle = '#ffffff';
        mctx.fillRect(0, 0, maskLayer.width, maskLayer.height);
        mctx.globalCompositeOperation = 'destination-out';
        this.traceMaskShape(mctx, mask, maskLayer.width, maskLayer.height);
      } else {
        // Inverse: erase only inside the traced shape.
        mctx.fillStyle = '#ffffff';
        mctx.beginPath();
        mctx.rect(0, 0, maskLayer.width, maskLayer.height);
        this.traceMaskShape(mctx, mask, maskLayer.width, maskLayer.height, true);
        mctx.fill('evenodd');
      }
      if (mask.feather > 0) {
        mctx.filter = `blur(${mask.feather}px)`;
        mctx.drawImage(maskLayer, 0, 0);
      }
      mctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(maskLayer, 0, 0);
      ctx.restore();
    } catch {
      // Tainted or unavailable surface: keep the unmasked picture.
    }
  }

  /** Trace the kept region of a mask as a filled path on `mctx`. */
  private traceMaskShape(
    mctx: CanvasRenderingContext2D,
    mask: ClipMaskSettings,
    width: number,
    height: number,
    append = false,
  ): void {
    if (!append) mctx.beginPath();
    if (mask.shape === 'path') {
      const pts = mask.points ?? [];
      if (pts.length >= 3) {
        // Smooth closed spline through the anchors (Catmull-Rom -> cubic).
        const n = pts.length;
        const px = (pt: { x: number; y: number }) => pt.x * width;
        const py = (pt: { x: number; y: number }) => pt.y * height;
        mctx.moveTo(px(pts[0]), py(pts[0]));
        for (let i = 0; i < n; i++) {
          const p0 = pts[(i - 1 + n) % n];
          const p1 = pts[i];
          const p2 = pts[(i + 1) % n];
          const p3 = pts[(i + 2) % n];
          const c1x = px(p1) + (px(p2) - px(p0)) / 6;
          const c1y = py(p1) + (py(p2) - py(p0)) / 6;
          const c2x = px(p2) - (px(p3) - px(p1)) / 6;
          const c2y = py(p2) - (py(p3) - py(p1)) / 6;
          mctx.bezierCurveTo(c1x, c1y, c2x, c2y, px(p2), py(p2));
        }
        mctx.closePath();
      }
    } else if (mask.shape === 'ellipse') {
      mctx.ellipse(
        mask.x * width, mask.y * height,
        Math.max(1, mask.w * width), Math.max(1, mask.h * height),
        0, 0, Math.PI * 2,
      );
    } else if (mask.shape === 'linear') {
      const rad = (mask.angle * Math.PI) / 180;
      const cx = width / 2;
      const cy = height / 2;
      const reach = Math.hypot(width, height);
      const px = cx + Math.cos(rad) * (mask.x * reach - reach / 2);
      const py = cy + Math.sin(rad) * (mask.x * reach - reach / 2);
      // A fat rotated quad covering the kept side of the wipe line.
      mctx.moveTo(px - Math.sin(rad) * reach, py + Math.cos(rad) * reach);
      mctx.lineTo(px + Math.sin(rad) * reach, py - Math.cos(rad) * reach);
      mctx.lineTo(px + reach * Math.cos(rad), py + reach * Math.sin(rad));
      mctx.lineTo(px - reach * Math.cos(rad), py - reach * Math.sin(rad));
      mctx.closePath();
    } else {
      mctx.rect(
        mask.x * width, mask.y * height,
        Math.max(1, mask.w * width), Math.max(1, mask.h * height),
      );
    }
    mctx.fillStyle = '#ffffff';
    if (!append) mctx.fill();
  }

  private maskLayer: HTMLCanvasElement | null = null;
  private maskCtx: CanvasRenderingContext2D | null = null;

  private ensureMaskLayer(width: number, height: number): { layer: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (typeof document === 'undefined') return null;
    if (!this.maskLayer) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      this.maskLayer = canvas;
      this.maskCtx = ctx;
    }
    if (this.maskLayer.width !== width || this.maskLayer.height !== height) {
      this.maskLayer.width = width;
      this.maskLayer.height = height;
    }
    if (!this.maskCtx) return null;
    return { layer: this.maskLayer, ctx: this.maskCtx };
  }

  /**
   * Denoise pass: re-composite the layer through a light blur so grain and
   * block noise soften without a second buffer allocation per frame.
   */
  private applyNoiseReduction(
    ctx: CanvasRenderingContext2D,
    layer: HTMLCanvasElement
  ): void {
    ctx.save();
    ctx.filter = 'blur(0.5px)';
    ctx.globalAlpha = 1;
    ctx.drawImage(layer, 0, 0, layer.width, layer.height);
    ctx.restore();
  }

  /** Burn a title card's scrim and type onto the clip's layer. */
  private drawTitleCard(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    title: TitleCard
  ): void {
    if (!title.text.trim()) return;
    const centerX = canvas.width / 2;
    // "Lower third" is a placement promise, not just a font treatment. The old
    // renderer let Lower Third + Centre put a full-width scrim across the
    // middle of the picture, covering the very control the lesson was showing.
    const isLowerThird = title.style === 'lower-third';
    const baseY = isLowerThird
      ? canvas.height * 0.82
      : title.position === 'top'
        ? canvas.height * 0.28
        : title.position === 'bottom'
          ? canvas.height * 0.72
          : canvas.height / 2;
    const isFullCard =
      title.style === 'title-card' || title.style === 'centered';
    const titleSize = Math.max(
      28,
      Math.round(canvas.height * (isFullCard ? 0.16 : isLowerThird ? 0.072 : 0.09))
    );

    ctx.save();
    if (isFullCard) {
      ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
      const scrimTop = baseY - titleSize * 0.9;
      ctx.fillRect(0, scrimTop, canvas.width, titleSize * (isLowerThird ? 2.1 : 1.9));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f8fafc';
    ctx.font = `900 ${titleSize}px "Public Sans", sans-serif`;
    ctx.fillText(title.text, centerX, baseY);
    if (title.subtitle.trim()) {
      ctx.font = `500 ${Math.max(12, Math.round(titleSize * 0.32))}px "Public Sans", sans-serif`;
      ctx.fillStyle = 'rgba(248, 250, 252, 0.82)';
      ctx.fillText(title.subtitle, centerX, baseY + titleSize * 0.8);
    }
    ctx.restore();
  }

  /** Draw a narration line as a subtitle, with the voice it was cut with. */
  private drawNarrationSubtitle(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    voiceover: VoiceoverLine
  ): void {
    if (!voiceover.text.trim()) return;
    const boxWidth = canvas.width * 0.7;
    const baseline = canvas.height - Math.max(40, canvas.height * 0.08);

    ctx.save();
    ctx.fillStyle = 'rgba(2, 6, 23, 0.66)';
    ctx.fillRect(
      canvas.width * 0.15,
      baseline - (voiceover.voice ? 48 : 30),
      boxWidth,
      voiceover.voice ? 66 : 44
    );
    ctx.textAlign = 'center';
    if (voiceover.voice) {
      ctx.font = '700 11px "Public Sans"';
      ctx.fillStyle = '#10b981';
      ctx.fillText(voiceover.voice.toUpperCase(), canvas.width / 2, baseline - 28);
    }
    ctx.font = '600 20px "Public Sans"';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(
      this.ellipsize(ctx, voiceover.text, boxWidth - 24),
      canvas.width / 2,
      baseline
    );
    ctx.restore();
  }

  /**
   * Apply the clip's FX rack dials over its layer. Every entry is validated
   * against the rack's own catalogue first, so an unknown id can never take
   * the render down.
   */
  private applyFxRackPasses(
    ctx: CanvasRenderingContext2D,
    layer: HTMLCanvasElement,
    fx: ClipEffect[] | undefined
  ): void {
    if (!fx || !fx.length) return;
    const width = layer.width;
    const height = layer.height;

    fx.forEach((entry) => {
      if (!CLIP_EFFECTS.some((effect) => effect.id === entry.id)) return;
      const value = Math.max(0, Math.min(1, Number(entry.value) || 0));
      if (value <= 0) return;

      switch (entry.id) {
        case 'vignette': {
          const gradient = ctx.createRadialGradient(
            width / 2,
            height / 2,
            Math.min(width, height) * 0.3,
            width / 2,
            height / 2,
            Math.max(width, height) * 0.75
          );
          gradient.addColorStop(0, 'rgba(2, 6, 23, 0)');
          gradient.addColorStop(
            1,
            `rgba(2, 6, 23, ${(value * 0.9).toFixed(3)})`
          );
          ctx.fillStyle = gradient;
          ctx.fillRect(0, 0, width, height);
          break;
        }
        case 'film-grain': {
          const tile = this.ensureGrainTile();
          const pattern = tile ? ctx.createPattern(tile, 'repeat') : null;
          if (!pattern) break;
          ctx.save();
          ctx.globalAlpha = value * 0.18;
          ctx.fillStyle = pattern;
          ctx.fillRect(0, 0, width, height);
          ctx.restore();
          break;
        }
        case 'letterbox': {
          const bar = Math.max(1, Math.round((height / 2) * value * 0.5));
          ctx.save();
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, width, bar);
          ctx.fillRect(0, height - bar, width, bar);
          ctx.restore();
          break;
        }
        case 'scanlines': {
          ctx.save();
          ctx.fillStyle = `rgba(2, 6, 23, ${(value * 0.4).toFixed(3)})`;
          for (let y = 0; y < height; y += 4) {
            ctx.fillRect(0, y, width, 2);
          }
          ctx.restore();
          break;
        }
        case 'chroma-boost': {
          // Saturation is folded into the filter chain (resolveCanvasFilter)
          // so it grades the media itself rather than a flat overlay.
          break;
        }
        case 'glow': {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = value * 0.35;
          ctx.filter = 'blur(6px)';
          ctx.drawImage(layer, 0, 0, width, height);
          ctx.restore();
          break;
        }
        case 'flash': {
          // A direct on-camera flash: a hot core just above centre with a fast
          // falloff, sitting on a thin wash that lifts the whole frame. Unlike
          // the `flash` transition — which is a burst in time as a shot enters
          // — this is a lighting look that stays on the clip, so it grades a
          // still and a moving shot the same way.
          const core = ctx.createRadialGradient(
            width / 2,
            height * 0.42,
            0,
            width / 2,
            height * 0.42,
            Math.max(width, height) * 0.75
          );
          core.addColorStop(0, `rgba(255, 255, 255, ${(value * 0.85).toFixed(3)})`);
          core.addColorStop(0.45, `rgba(255, 248, 235, ${(value * 0.35).toFixed(3)})`);
          core.addColorStop(1, 'rgba(255, 248, 235, 0)');
          ctx.fillStyle = core;
          ctx.fillRect(0, 0, width, height);

          // The wash keeps the corners from staying muddy at low dial values.
          ctx.fillStyle = `rgba(255, 252, 245, ${(value * 0.1).toFixed(3)})`;
          ctx.fillRect(0, 0, width, height);
          break;
        }
      }
    });
  }

  /** Detached noise tile the film-grain pattern repeats. */
  private ensureGrainTile(): HTMLCanvasElement | null {
    if (this.grainTile) return this.grainTile;
    if (typeof document === 'undefined') return null;
    const tile = document.createElement('canvas');
    tile.width = 96;
    tile.height = 96;
    const tileCtx = tile.getContext('2d');
    if (!tileCtx) return null;
    const grain = tileCtx.createImageData(96, 96);
    for (let i = 0; i < grain.data.length; i += 4) {
      const shade = Math.floor(Math.random() * 255);
      grain.data[i] = shade;
      grain.data[i + 1] = shade;
      grain.data[i + 2] = shade;
      grain.data[i + 3] = 255;
    }
    tileCtx.putImageData(grain, 0, 0);
    this.grainTile = tile;
    return tile;
  }

  /**
   * Explain the capture state on the program monitor itself.
   *
   * A blocked permission and a live feed that never decodes a frame both used to
   * look identical from the preview — a black rectangle — while the only
   * explanation lived in the sidebar. "The camera is broken" is almost always
   * one of these two states, so name it where the operator is looking.
   */
  private drawCameraDiagnostic(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    feed?: HTMLVideoElement
  ): void {
    const status = this.camera.status();
    const live = this.camera.isLive();
    const decoding = !!feed && feed.videoWidth > 0 && feed.videoHeight > 0;
    if (live && decoding) return;
    if (!live && status === 'off') return;

    const message = live
      ? 'LIVE FEED AUTHORIZED BUT NO FRAMES YET'
      : this.camera.statusLabel();
    const detail =
      this.camera.previewWarning() ??
      this.camera.lastError() ??
      this.camera.statusDetail();

    ctx.save();
    ctx.fillStyle = 'rgba(2, 6, 23, 0.74)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f87171';
    ctx.font = 'bold 22px "Public Sans"';
    ctx.fillText(message, canvas.width / 2, canvas.height / 2 - 10);
    ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
    ctx.font = '14px "Public Sans"';
    this.wrapText(ctx, detail.toUpperCase(), canvas.width * 0.8)
      .slice(0, 3)
      .forEach((line, index) => {
        ctx.fillText(line, canvas.width / 2, canvas.height / 2 + 22 + index * 20);
      });
    ctx.restore();
  }

  /** Paint the live camera feed as the base preview layer (contain-fit). */
  private drawCameraFeed(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    video: HTMLVideoElement
  ): void {
    if (!video.videoWidth || !video.videoHeight) return;
    const rect = this.containRect(video.videoWidth, video.videoHeight, canvas);
    ctx.save();
    if (this.camera.mirrored()) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    try {
      ctx.drawImage(video, rect.x, rect.y, rect.width, rect.height);
      this.camera.markPreviewReady();
    } catch {
      // A video element with no decoded frame throws on draw — skip the pass.
    }
    ctx.restore();
  }

  /** Letterbox helper — the canvas equivalent of `object-fit: contain`. */
  private containRect(
    sourceWidth: number,
    sourceHeight: number,
    canvas: HTMLCanvasElement
  ): { x: number; y: number; width: number; height: number } {
    const scale = Math.min(
      canvas.width / sourceWidth,
      canvas.height / sourceHeight
    );
    const width = sourceWidth * scale;
    const height = sourceHeight * scale;
    return {
      x: (canvas.width - width) / 2,
      y: (canvas.height - height) / 2,
      width,
      height,
    };
  }

  /**
   * Route a clip's own soundtrack into the export mix.
   *
   * A timeline video used to be muted and never touched the audio graph, so an
   * exported master carried the studio score and nothing else - a take with a
   * conversation in it downloaded silent. A `MediaElementSource` re-routes the
   * element into WebAudio (the speakers no longer hear it directly) through a
   * gain that stays at zero until a take is actually recording.
   */
  private routeClipAudio(video: HTMLVideoElement): void {
    if (this.clipAudioRouted.has(video)) return;
    if (!this.exportService.connectClipAudio(video)) return;
    this.clipAudioRouted.add(video);
    // The source node owns the element's output now, so `muted` would silence
    // the very audio the master is meant to capture.
    video.muted = false;
    video.volume = 1;
  }

  /**
   * Resolve (and lazily decode) a clip's real media element. Only same-origin
   * `blob:`/`data:` sources are used so the preview canvas stays untainted for
   * the `captureStream()` video export.
   */
  private resolveMediaElement(
    clip: VideoClip
  ): HTMLImageElement | HTMLVideoElement | null {
    const url = clip.url;
    if (!url || !/^(blob:|data:|https?:)/i.test(url)) return null;
    if (clip.type === 'overlay') return null;

    const cached = this.mediaCache.get(url);
    if (cached) return cached;

    if (clip.type === 'image') {
      const image = new Image();
      // AI concept art is delivered from a provider CDN. Request CORS before
      // assigning src so the canvas remains exportable when that CDN opts in.
      if (/^https?:/i.test(url)) image.crossOrigin = 'anonymous';
      image.src = url;
      this.mediaCache.set(url, image);
      return image;
    }

    const video = document.createElement('video');
    video.src = url;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    this.routeClipAudio(video);
    this.playQuietly(video);
    this.mediaCache.set(url, video);
    return video;
  }

  /**
   * Apply the clip's keyframe transform around the frame centre.
   * No keyframes → no canvas calls at all, so static clips stay pixel-identical.
   */
  private applyKeyframeTransform(
    ctx: CanvasRenderingContext2D,
    clip: VideoClip,
    clipLocalTime: number,
    width: number,
    height: number,
  ): void {
    const keyframes = clip.effects.keyframes;
    const pip = clip.effects.pip?.enabled ? pipTransform(clip.effects.pip) : null;
    const stab = clip.effects.stabilization?.enabled ? this.stabState.get(clip.id) : undefined;
    if (!keyframes?.length && !pip && !stab) return;
    const t = evaluateKeyframes(keyframes, clipLocalTime);
    // PiP is the base placement; keyframes animate on top of it.
    if (pip) {
      t.positionX += pip.positionX;
      t.positionY += pip.positionY;
      t.scale *= pip.scale;
    }
    if (stab) {
      // Counter-translate the measured shake (thumbnail px → frame fraction)
      // and zoom by the crop so shifted edges never show.
      // Correction is in 96x54 thumbnail pixels; convert to a frame fraction.
      t.positionX += stab.x / 96;
      t.positionY += stab.y / 54;
      t.rotation += stab.rot ?? 0;
      t.scale *= 1 + (clip.effects.stabilization?.crop ?? DEFAULT_STABILIZATION.crop) * 2;
    }
    const cx = width / 2;
    const cy = height / 2;
    // Position in canvas space, then rotate/scale around the moved centre.
    ctx.translate(cx + t.positionX * width, cy + t.positionY * height);
    if (t.rotation) ctx.rotate((t.rotation * Math.PI) / 180);
    if (t.scale !== 1) ctx.scale(t.scale, t.scale);
    ctx.translate(-cx, -cy);
    if (t.opacity !== 1) ctx.globalAlpha *= Math.max(0, Math.min(1, t.opacity));
  }

  /** Add a keyframe for the chosen property at the playhead (clip-local). */
  addKeyframeAtPlayhead(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    const local = Math.max(0, this.videoEngine.currentTime() - clip.startTime);
    this.videoEngine.addClipKeyframe(clip.id, {
      id: '',
      time: local,
      property: this.keyframeProperty(),
      value: this.keyframeValue(),
      easing: 'ease-in-out',
    });
    this.aiFeedback.set(
      `KEYFRAME ADDED - ${this.keyframeProperty().toUpperCase()} ${this.keyframeValue()} AT ${local.toFixed(2)}S ON ${clip.name.toUpperCase()}.`
    );
  }

  /** Toggle the real chroma key on the selected clip. */
  toggleChromaKey(enabled: boolean): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: {
        ...clip.effects,
        bgRemoval: false,
        chromaKey: enabled
          ? { ...DEFAULT_CHROMA_KEY, preset: this.chromaPreset(), similarity: this.chromaSimilarity() }
          : { ...(clip.effects.chromaKey ?? DEFAULT_CHROMA_KEY), enabled: false },
      },
    } as never);
    this.aiFeedback.set(enabled ? `CHROMA KEY ON (${this.chromaPreset().toUpperCase()}) FOR ${clip.name.toUpperCase()}.` : 'CHROMA KEY OFF.');
  }

  /** Apply the staged mask shape to the selected clip. */
  applyMaskToSelected(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: {
        ...clip.effects,
        mask: { ...DEFAULT_MASK, shape: this.maskShape(), invert: this.maskInvert() },
      },
    } as never);
    this.aiFeedback.set(`MASK APPLIED (${this.maskShape().toUpperCase()}${this.maskInvert() ? ' INVERTED' : ''}) TO ${clip.name.toUpperCase()}.`);
  }

  clearMaskFromSelected(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, mask: undefined },
    } as never);
    this.aiFeedback.set('MASK CLEARED.');
  }

  /** Toggle PiP placement on the selected (usually overlay) clip. */
  togglePip(enabled: boolean): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: {
        ...clip.effects,
        pip: { ...DEFAULT_PIP, enabled, preset: this.pipPreset(), size: this.pipSize() },
      },
    } as never);
    this.aiFeedback.set(enabled ? `PIP ON (${this.pipPreset().toUpperCase()} ${Math.round(this.pipSize() * 100)}%) FOR ${clip.name.toUpperCase()}.` : 'PIP OFF.');
  }

  showClipToolHint(tool: ClipToolHint): void {
    this.clipToolHint.set(CLIP_TOOL_HINTS[tool]);
  }

  showAiVfxPresetHint(preset: { name: string; description: string }): void {
    this.aiVfxPresetHint.set(`${preset.name}: ${preset.description}`);
  }

  /** Apply a preset speed ramp to the selected clip. */
  applySpeedRamp(preset: 'swoosh' | 'slow-mo' | 'clear'): void {
    if (preset === 'swoosh') this.showClipToolHint('velocity');
    const clip = this.selectedClip();
    if (!clip) return;
    const d = Math.max(1, clip.duration);
    const curve =
      preset === 'clear'
        ? []
        : preset === 'swoosh'
          ? [
              { time: 0, speed: 1 },
              { time: d * 0.4, speed: 1 },
              { time: d * 0.55, speed: 4 },
              { time: d * 0.7, speed: 1 },
              { time: d, speed: 1 },
            ]
          : [
              { time: 0, speed: 1 },
              { time: d * 0.3, speed: 0.25 },
              { time: d * 0.7, speed: 0.25 },
              { time: d, speed: 1 },
            ];
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, speedCurve: curve },
    } as never);
    this.aiFeedback.set(
      preset === 'clear'
        ? 'SPEED RAMP CLEARED - CONSTANT RATE RESTORED.'
        : `SPEED RAMP APPLIED (${preset === 'swoosh' ? 'VELOCITY SWOOSH' : 'SLOW-MO'}) TO ${clip.name.toUpperCase()}.`,
    );
  }

  /** Toggle stabilization on the selected clip. */
  toggleStabilization(enabled: boolean): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: {
        ...clip.effects,
        stabilization: enabled
          ? { ...DEFAULT_STABILIZATION }
          : { ...(clip.effects.stabilization ?? DEFAULT_STABILIZATION), enabled: false },
      },
    } as never);
    this.aiFeedback.set(enabled ? `STABILIZATION ON FOR ${clip.name.toUpperCase()}.` : 'STABILIZATION OFF.');
  }

  /** Add a caption cue at the playhead from the editor text. */
  addCaptionAtPlayhead(): void {
    const text = this.captionText().trim();
    if (!text) return;
    const start = this.videoEngine.currentTime();
    if (this.videoEngine.addCaption(start, start + estimateCaptionDuration(text), text)) {
      this.captionText.set('');
      this.aiFeedback.set(`CAPTION ADDED AT ${start.toFixed(2)}S.`);
    }
  }

  /** Auto captions from the voiceover lane (deterministic, offline). */
  generateCaptionsFromVoiceover(): void {
    this.showClipToolHint('autoVo');
    const count = this.videoEngine.generateCaptionsFromVoiceovers();
    this.aiFeedback.set(
      count
        ? `AUTO CAPTIONS: ${count} CUE(S) GENERATED FROM THE VOICEOVER LANE.`
        : 'NO VOICEOVER LINES TO CAPTION - RECORD NARRATION FIRST.',
    );
  }

  /**
   * Live auto captions: while the timeline plays, each recognized phrase
   * becomes a cue at the playhead. Uses the same speech recognition as
   * voice direction; captions the room's audio (narration, playback).
   */
  toggleAutoCaptionCapture(): void {
    if (this.autoCaptionListening()) {
      this.speechRecognition.stopListening();
      this.autoCaptionListening.set(false);
      this.aiFeedback.set('AUTO CAPTION CAPTURE OFF.');
      return;
    }
    this.autoCaptionListening.set(true);
    this.aiFeedback.set('AUTO CAPTION CAPTURE ARMED - PLAY THE TIMELINE AND SPEAK.');
    this.speechRecognition.startListening((text) => {
      if (!text.trim()) return;
      const end = this.videoEngine.currentTime();
      const start = Math.max(0, end - estimateCaptionDuration(text));
      this.videoEngine.addCaption(start, end, text);
    });
  }

  /** Import a .cube LUT file and apply it to the selected clip. */
  async onLutFileSelected(event: Event): Promise<void> {
    const clip = this.selectedClip();
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (input) input.value = '';
    if (!clip || !file) return;
    try {
      const text = await file.text();
      const lut = parseCubeLut(text, file.name.replace(/\.cube$/i, ''));
      if (!lut) {
        this.aiFeedback.set('LUT NOT RECOGNIZED - EXPECTED A .CUBE FILE WITH LUT_3D_SIZE.');
        return;
      }
      this.videoEngine.updateClip(clip.id, {
        effects: { ...clip.effects, lut },
      } as never);
      this.lutName.set(lut.name);
      this.aiFeedback.set(`LUT APPLIED: ${lut.name.toUpperCase()} (${lut.size}^3) TO ${clip.name.toUpperCase()}.`);
    } catch {
      this.aiFeedback.set('LUT COULD NOT BE READ.');
    }
  }

  removeLutFromSelected(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, lut: undefined },
    } as never);
    this.lutName.set(null);
    this.aiFeedback.set('LUT REMOVED.');
  }

  /** Apply a template bundle to the selected clip. */
  applyClipTemplate(): void {
    const clip = this.selectedClip();
    const template = getClipTemplate(this.templateId());
    if (!clip || !template) return;
    const patch = resolveTemplatePatch(template, clip.duration);
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, ...patch },
    } as never);
    this.aiFeedback.set(`TEMPLATE APPLIED: ${template.name.toUpperCase()} TO ${clip.name.toUpperCase()}.`);
  }

  /** Freeze the selected clip at the playhead (or unfreeze). */
  toggleFreeze(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    if (Number.isFinite(clip.effects.freezeAt)) {
      this.videoEngine.updateClip(clip.id, {
        effects: { ...clip.effects, freezeAt: undefined },
      } as never);
      this.aiFeedback.set('FREEZE CLEARED.');
      return;
    }
    const local = Math.max(0, this.videoEngine.currentTime() - clip.startTime);
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, freezeAt: local },
    } as never);
    this.aiFeedback.set(`FREEZE AT ${local.toFixed(2)}S ON ${clip.name.toUpperCase()}.`);
  }

  toggleReverse(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    const reversed = clip.effects.reversed !== true;
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, reversed },
    } as never);
    this.aiFeedback.set(reversed ? `REVERSE ON FOR ${clip.name.toUpperCase()}.` : 'REVERSE OFF.');
  }

  toggleOpticalFlow(enabled: boolean): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, opticalFlow: enabled },
    } as never);
    this.aiFeedback.set(enabled ? 'FRAME-BLEND SLOW-MO ON (INTERPOLATED).' : 'FRAME-BLEND SLOW-MO OFF.');
  }

  /** Assign the selected clip as an angle of the current multicam group. */
  assignMulticamAngle(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    const groupId = 'multicam-main';
    const angle = this.multicamAngleName().trim() || clip.name;
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, multicamAngle: { groupId, angle } },
    } as never);
    this.aiFeedback.set(`ANGLE "${angle.toUpperCase()}" ADDED TO MULTICAM GROUP.`);
  }

  /** Switch the live angle of a group to the given clip. */
  switchMulticamAngle(groupId: string, clipId: string): void {
    this.videoEngine.setMulticamAngle(groupId, clipId);
    this.aiFeedback.set('MULTICAM ANGLE SWITCHED.');
  }

  /** Start freehand path drawing on the selected clip. */
  startPathDraw(): void {
    this.showClipToolHint('path');
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.updateClip(clip.id, {
      effects: {
        ...clip.effects,
        mask: { ...DEFAULT_MASK, shape: 'path', points: [], feather: 8, invert: false },
      },
    } as never);
    this.drawingPath.set(true);
    this.aiFeedback.set('PATH MODE: CLICK THE MONITOR TO DROP ANCHORS, THEN DONE PATH.');
  }

  /** Add one anchor from a monitor click (normalized into the mask). */
  onMonitorClick(event: MouseEvent): void {
    if (!this.drawingPath()) return;
    const clip = this.selectedClip();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (!clip || !rect.width || !rect.height) return;
    const point = {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
    const mask = clip.effects.mask;
    const points = [...(mask?.points ?? []), point];
    this.videoEngine.updateClip(clip.id, {
      effects: {
        ...clip.effects,
        mask: { ...(mask ?? DEFAULT_MASK), shape: 'path', points },
      },
    } as never);
    this.aiFeedback.set(`PATH ANCHOR ${points.length} DROPPED.`);
  }

  /** Finish path drawing (a path needs at least 3 anchors to show). */
  endPathDraw(): void {
    this.drawingPath.set(false);
    const clip = this.selectedClip();
    const count = clip?.effects.mask?.points?.length ?? 0;
    this.aiFeedback.set(
      count >= 3 ? `PATH MASK COMPLETE (${count} ANCHORS).` : 'PATH NEEDS AT LEAST 3 ANCHORS - DRAW AGAIN.',
    );
  }

  /** Change the easing of one keyframe on the selected clip. */
  setKeyframeEasing(keyframeId: string, easing: KeyframeEasing): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.setKeyframeEasing(clip.id, keyframeId, easing);
  }

  /** Remove one keyframe from the selected clip. */
  removeKeyframeById(keyframeId: string): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.removeClipKeyframe(clip.id, keyframeId);
  }

  /**
   * Transcribe the selected clip's audio with Whisper and drop the cues
   * onto the timeline at the clip's position. The model downloads once
   * (~75 MB); afterwards it runs on-device.
   */
  async transcribeSelectedClip(): Promise<void> {
    this.showClipToolHint('whisper');
    const clip = this.selectedClip();
    if (!clip || !this.whisper || this.transcribing()) return;
    if (!clip.url) {
      this.aiFeedback.set('NO MEDIA ON THE SELECTED CLIP TO TRANSCRIBE.');
      return;
    }
    this.transcribing.set(true);
    this.aiFeedback.set('TRANSCRIBING CLIP AUDIO WITH WHISPER - FIRST RUN DOWNLOADS THE MODEL.');
    try {
      const blob = await (await fetch(clip.url)).blob();
      const audio = await this.whisper.decodeToMono16k(blob);
      const cues = await this.whisper.transcribeAudio(audio, clip.startTime, {
        onProgress: (message) => this.aiFeedback.set(message),
      });
      let added = 0;
      for (const cue of cues) {
        if (this.videoEngine.addCaption(cue.start, cue.end, cue.text)) added++;
      }
      this.aiFeedback.set(
        added
          ? `TRANSCRIPTION COMPLETE: ${added} CAPTION CUE(S) ADDED.`
          : 'TRANSCRIPTION COMPLETE: NO SPEECH DETECTED IN THIS CLIP.',
      );
    } catch (error: any) {
      this.logger.error('Whisper transcription failed', error);
      this.aiFeedback.set('TRANSCRIPTION FAILED - THE CLIP AUDIO COULD NOT BE DECODED ON THIS BROWSER.');
    } finally {
      this.transcribing.set(false);
    }
  }

  removeSelectedKeyframes(): void {
    const clip = this.selectedClip();
    if (!clip) return;
    this.videoEngine.clearClipKeyframes(clip.id);
    this.aiFeedback.set(`KEYFRAMES CLEARED FROM ${clip.name.toUpperCase()}.`);
  }

  /** Keep the staged value inside the chosen property's range. */
  onKeyframePropertyChange(property: KeyframeProperty): void {
    this.keyframeProperty.set(property);
    const spec = KEYFRAME_PROPERTIES.find((p) => p.id === property);
    if (spec) {
      this.keyframeValue.set(
        Math.max(spec.min, Math.min(spec.max, this.keyframeValue())),
      );
    }
  }

  /**
   * Paint a decoded image/video frame into the preview. Returns false when the
   * element has nothing to show yet so the signal placeholder can take over.
   */
  private drawMediaContain(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    media: HTMLImageElement | HTMLVideoElement,
    clip: VideoClip,
    clipLocalTime: number
  ): boolean {
    if (media instanceof HTMLVideoElement) {
      this.syncVideoPlayback(media, clip, clipLocalTime);
    }

    const width = this.mediaWidth(media);
    const height = this.mediaHeight(media);
    if (!width || !height) return false;

    const rect = this.containRect(width, height, canvas);
    ctx.save();
    if (clip.source === 'camera' && this.camera.mirrored()) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    // The clip's own camera move: a Ken Burns push or a pan is a transform
    // around the frame's centre, applied only once the element has decoded —
    // a static clip must stay completely untransformed.
    if (clip.effects.motion && clip.effects.motion !== 'none') {
      this.applyMotionTransform(
        ctx,
        clip.effects.motion,
        this.resolveMotionProgress(clip, clipLocalTime),
        rect
      );
    }
    try {
      ctx.drawImage(media, rect.x, rect.y, rect.width, rect.height);
      // Optical-flow style slow-mo: blend the previous frame in proportion
      // to the fractional source position, so slow motion cross-dissolves
      // between decoded frames instead of stepping. (True per-pixel motion
      // vectors would need a warp mesh; blending is the honest 2D canvas
      // approximation and reads as smooth on most footage.)
      if (clip.effects.opticalFlow) {
        const rate = this.resolveClipSpeed(clip, clipLocalTime);
        if (rate < 1) this.blendPreviousFrame(ctx, media, rect, clip, clipLocalTime, rate);
      }
      this.storePreviousFrame(media, rect, clip);
    } catch {
      ctx.restore();
      return false;
    }
    ctx.restore();
    return true;
  }

  private prevFrame = new Map<string, { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }>();

  private blendPreviousFrame(
    ctx: CanvasRenderingContext2D,
    media: HTMLImageElement | HTMLVideoElement,
    rect: { x: number; y: number; width: number; height: number },
    clip: VideoClip,
    clipLocalTime: number,
    rate: number,
  ): void {
    const prev = this.prevFrame.get(clip.id);
    if (!prev) return;
    // Fraction of a source frame interval the playhead sits between.
    const sourceFrames = (clipLocalTime * rate * 30) % 1;
    ctx.save();
    ctx.globalAlpha = sourceFrames * 0.7;
    ctx.drawImage(prev.canvas, rect.x, rect.y, rect.width, rect.height);
    ctx.restore();
    void media;
  }

  private storePreviousFrame(
    media: HTMLImageElement | HTMLVideoElement,
    rect: { x: number; y: number; width: number; height: number },
    clip: VideoClip,
  ): void {
    try {
      const w = Math.max(2, Math.round(rect.width));
      const h = Math.max(2, Math.round(rect.height));
      let entry = this.prevFrame.get(clip.id);
      if (!entry) {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        entry = { canvas, ctx };
        this.prevFrame.set(clip.id, entry);
      }
      if (entry.canvas.width !== w || entry.canvas.height !== h) {
        entry.canvas.width = w;
        entry.canvas.height = h;
      }
      entry.ctx.drawImage(media, 0, 0, w, h);
    } catch {
      // Cross-origin media: no interpolation frame, plain slow-mo.
    }
  }

  /** How far through the clip's picture the camera move currently is (0..1). */
  private resolveMotionProgress(
    clip: VideoClip,
    clipLocalTime: number
  ): number {
    const trimStart = Math.max(0, clip.effects.trimStart || 0);
    const trimEnd = Math.max(0, clip.effects.trimEnd || 0);
    const activeDuration = Math.max(
      MIN_ACTIVE_CLIP_DURATION,
      clip.duration - trimStart - trimEnd
    );
    return Math.max(0, Math.min(1, clipLocalTime / activeDuration));
  }

  /** Apply one camera move around the centre of the clip's frame. */
  private applyMotionTransform(
    ctx: CanvasRenderingContext2D,
    motion: ClipMotion,
    progress: number,
    rect: { x: number; y: number; width: number; height: number }
  ): void {
    const centerX = rect.x + rect.width / 2;
    const centerY = rect.y + rect.height / 2;
    const aroundCentre = (scale: number, offsetX = 0) => {
      ctx.translate(centerX, centerY);
      ctx.scale(scale, scale);
      ctx.translate(-centerX, -centerY);
      if (offsetX) ctx.translate(offsetX, 0);
    };

    switch (motion) {
      case 'ken-burns-in':
        aroundCentre(1 + progress * 0.16);
        break;
      case 'ken-burns-out':
        aroundCentre(1.16 - progress * 0.16);
        break;
      case 'pan-left':
        aroundCentre(1.12, -(1 - progress) * rect.width * 0.08);
        break;
      case 'pan-right':
        aroundCentre(1.12, (1 - progress) * rect.width * 0.08);
        break;
      default:
        break;
    }
  }

  private mediaWidth(media: HTMLImageElement | HTMLVideoElement): number {
    if (media instanceof HTMLVideoElement) return media.videoWidth;
    return media.complete ? media.naturalWidth : 0;
  }

  private mediaHeight(media: HTMLImageElement | HTMLVideoElement): number {
    if (media instanceof HTMLVideoElement) return media.videoHeight;
    return media.complete ? media.naturalHeight : 0;
  }

  /**
   * Keep an ingested video matched to the playhead.
   *
   * While the transport is paused every rendered frame lands on the exact
   * source time, so dragging the playhead scrubs frame by frame. While playing,
   * the element runs on its own clock and is only corrected past a small drift
   * tolerance — re-seeking every frame would fight the decoder and stutter.
   */
  private syncVideoPlayback(
    video: HTMLVideoElement,
    clip: VideoClip,
    clipLocalTime: number
  ): void {
    if (video.readyState < 2) return;

    const sourceTime = this.resolveClipSourceTime(clip, clipLocalTime);
    if (sourceTime === null) return;

    if (clip.effects.reversed) {
      // Browsers cannot play backwards natively: step the decoder manually.
      if (!video.paused) this.pauseQuietly(video);
      this.seekVideoExact(video, sourceTime);
      return;
    }

    if (!this.videoEngine.isPlaying()) {
      if (!video.paused) this.pauseQuietly(video);
      this.seekVideoExact(video, sourceTime);
      return;
    }

    // The decoder has to advance at the clip's own rate: `resolveSourceTime`
    // assumes it. Left at 1×, a slowed or sped-up clip drifted out of the
    // window every few frames and was dragged back by a seek, which reads as a
    // stuttering picture rather than a speed ramp.
    const speed = this.resolveClipSpeed(clip, clipLocalTime);
    if (Math.abs(video.playbackRate - speed) > 0.01) {
      video.playbackRate = speed;
    }

    if (video.paused) this.playQuietly(video);
    if (
      Math.abs(video.currentTime - sourceTime) > PLAYING_DRIFT_TOLERANCE_SECONDS
    ) {
      this.seekVideoExact(video, sourceTime);
    }
  }

  /** Map a clip's picture-local time onto its source file. */
  private resolveClipSourceTime(
    clip: VideoClip,
    clipLocalTime: number
  ): number | null {
    const target = this.videoEngine.resolveSourceTime(clip, clipLocalTime);
    return Number.isFinite(target) ? target : null;
  }

  /**
   * Land on the exact requested time. `fastSeek()` is deliberately avoided — it
   * snaps to the nearest keyframe, which is the opposite of frame accuracy.
   */
  private seekVideoExact(video: HTMLVideoElement, seconds: number): void {
    const safe = this.clampToMediaDuration(video, seconds);
    if (Math.abs(video.currentTime - safe) < EXACT_SEEK_EPSILON_SECONDS) return;
    try {
      video.currentTime = safe;
    } catch {
      /* seeking before metadata is ready — ignore this pass */
    }
  }

  /** Keep a seek inside the decodable range of the element's own duration. */
  private clampToMediaDuration(
    video: HTMLVideoElement,
    seconds: number
  ): number {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (duration <= 0) return seconds;
    return Math.max(0, Math.min(seconds, duration - EXACT_SEEK_EPSILON_SECONDS));
  }

  /**
   * Park every cached video that is not on the playhead. Off-screen clips were
   * left decoding in the background, which burns battery on phones.
   */
  private pauseIdleMedia(activeClips: VideoClip[]): void {
    const activeUrls = new Set(activeClips.map((clip) => clip.url));
    this.mediaCache.forEach((media, url) => {
      if (!(media instanceof HTMLVideoElement) || activeUrls.has(url)) return;
      if (!media.paused) this.pauseQuietly(media);
    });
  }

  /**
   * Drop decoded media for clips that are no longer on the timeline.
   *
   * The cache is keyed by url and, until now, survived until `ngOnDestroy`. That
   * was fine while a timeline only grew by ingesting files, but opening a
   * project now replaces every lane at once: each open left the previous
   * project's decoded takes resident, and a decoded video is far larger than the
   * file it came from, so a few project switches added up to a real leak.
   *
   * The object urls are deliberately *not* revoked. A project reopened later in
   * the same session must still find its media, and the bytes are released on
   * destroy exactly as before — this only drops the decoding.
   */
  /**
   * Hold a source file for saving, and return the id its clip will carry.
   *
   * Without this the clip only ever has a `blob:` url, which is why saving used
   * to store a timeline whose every clip needed re-ingesting on reopen.
   *
   * The bytes are read back through the clip's own object url rather than
   * captured where the file was ingested. An object url keeps its blob alive for
   * as long as the document does, and reading it here means *any* path that puts
   * footage on the timeline is covered — including ones added later, which would
   * otherwise have to remember to register themselves and would fail silently if
   * they did not. A `data:` url already carries its own bytes in the snapshot and
   * is skipped. So is anything already known from a project opened this session,
   * which is what stops a reopen-and-resave from copying footage a second time.
   */
  private async collectTimelineMedia(): Promise<Map<string, Blob>> {
    const footage = new Map<string, Blob>();
    const clips = this.videoEngine.tracks().flatMap((track) => track.clips);

    for (const clip of clips) {
      if (!clip.mediaId) {
        // Stamped here so the saved snapshot can name its own footage; the
        // service stores media under `projectId::mediaId`.
        const id = `m${++this.mediaCounter}`;
        this.videoEngine.updateClip(clip.id, { mediaId: id });
        clip.mediaId = id;
      }

      const known = this.mediaBlobs.get(clip.mediaId);
      if (known) {
        footage.set(clip.mediaId, known);
        continue;
      }

      const persistableUrl =
        clip.url?.startsWith('blob:') ||
        (clip.source === 'ai' && /^https?:/i.test(clip.url ?? ''));
      if (!persistableUrl) continue;
      try {
        const blob = await (await fetch(clip.url)).blob();
        if (blob.size > 0) {
          footage.set(clip.mediaId, blob);
          // A scratch draft is rewritten after every lull in editing; keeping
          // the bytes here stops a large take being read again for each one.
          this.mediaBlobs.set(clip.mediaId, blob);
        }
      } catch (error) {
        // A url whose bytes are gone leaves the clip unstored, and the save
        // reports it as needing footage rather than failing outright.
        this.logger.warn('CinemaEngine: footage could not be read for save', error);
      }
    }

    return footage;
  }

  /**
   * Read the audio bed's bytes back for a save.
   *
   * The engine only holds an object url for the bed, and that dies with the
   * document, so the bytes are read back through it here — the same trick the
   * footage collector uses, and for the same reason: any path that loads a bed
   * is covered without having to register itself.
   */
  private async collectAudioBed(): Promise<Blob | null> {
    const overlay = this.videoEngine.audioOverlay();
    if (!overlay?.url) return null;
    try {
      const blob = await (await fetch(overlay.url)).blob();
      return blob.size > 0 ? blob : null;
    } catch (error) {
      this.logger.warn('CinemaEngine: audio bed could not be read for save', error);
      return null;
    }
  }

  /**
   * Put a reopened project's bed back on the engine.
   *
   * Its level and loop were already restored with the snapshot; only the bytes
   * have to arrive, so the file is re-minted from the stored blob and decoded
   * the same way an import is.
   */
  private async restoreAudioBed(
    bed?: { blob: Blob; name: string } | null
  ): Promise<void> {
    if (!bed || typeof File === 'undefined') return;
    try {
      const file = new File([bed.blob], bed.name, {
        type: bed.blob.type || 'audio/mpeg',
      });
      await this.videoEngine.loadAudioOverlay(file);
    } catch (error) {
      this.logger.warn('CinemaEngine: stored audio bed could not be decoded', error);
    }
  }

  /**
   * Drop the render state a clip leaves behind when it leaves the timeline.
   *
   * The interpolation frame and the stabilization state are keyed by clip and
   * are pure derived data: a deleted clip can never be painted again (undo
   * re-renders into a fresh entry), so keeping them pinned a full-size canvas
   * and a thumbnail buffer per deleted clip for the rest of the session.
   *
   * Project media is deliberately not touched here: undo can bring the clip
   * back, and its bytes have to still be there for SAVE afterwards.
   */
  private releaseClipRenderState(clipId: string): void {
    const frame = this.prevFrame.get(clipId);
    if (frame) {
      // Zeroing the backing store frees the bitmap now instead of whenever the
      // detached canvas is finally collected.
      frame.canvas.width = 0;
      frame.canvas.height = 0;
      this.prevFrame.delete(clipId);
    }
    this.stabState.delete(clipId);
  }

  /** Drop render caches for clips that are no longer on the timeline. */
  private pruneClipRenderState(): void {
    const live = new Set<string>();
    this.videoEngine
      .tracks()
      .forEach((track) => track.clips.forEach((clip) => live.add(clip.id)));
    [...this.prevFrame.keys()].forEach((clipId) => {
      if (!live.has(clipId)) this.releaseClipRenderState(clipId);
    });
    [...this.stabState.keys()].forEach((clipId) => {
      if (!live.has(clipId)) this.stabState.delete(clipId);
    });
  }

  /** Remove a clip from the timeline and release its per-clip render state. */
  private discardClip(clipId: string): void {
    this.releaseClipRenderState(clipId);
    this.videoEngine.removeClip(clipId);
  }

  private evictUnusedMedia(): void {
    const liveUrls = new Set(
      this.videoEngine
        .tracks()
        .flatMap((track) => track.clips.map((clip) => clip.url))
    );

    this.mediaCache.forEach((media, url) => {
      if (liveUrls.has(url)) return;
      if (media instanceof HTMLVideoElement) {
        if (!media.paused) this.pauseQuietly(media);
        // Detach the source so the decoder stops holding buffers, rather than
        // waiting for the element to be collected.
        media.removeAttribute('src');
      }
      this.mediaCache.delete(url);
    });
  }

  /**
   * `HTMLMediaElement.play()` is not implemented in every host (headless
   * test environments) and autoplay can be rejected outright — neither may
   * ever break the render loop.
   */
  private playQuietly(media: HTMLMediaElement): void {
    try {
      const started = media.play();
      if (started && typeof started.catch === 'function') {
        void started.catch(() => {
          /* autoplay rejected — the element still decodes once seeked */
        });
      }
    } catch {
      /* play() unavailable in this host */
    }
  }

  /**
   * Counterpart to {@link playQuietly}: tearing an element down must never
   * throw out of the render loop or out of `ngOnDestroy` on hosts with a
   * partial media implementation.
   */
  private pauseQuietly(media: HTMLMediaElement): void {
    try {
      media.pause();
    } catch {
      /* pause() unavailable in this host */
    }
  }

  /** Fallback visual for clips whose media has not decoded yet. */
  private drawSignalPlaceholder(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    clip: VideoClip
  ): void {
    const grad = ctx.createLinearGradient(
      0,
      0,
      canvas.width,
      canvas.height
    );
    if (clip.type === 'video') {
      grad.addColorStop(0, '#10b98122');
      grad.addColorStop(0.5, '#064e3b44');
      grad.addColorStop(1, '#10b98122');
    } else {
      grad.addColorStop(0, '#8b5cf622');
      grad.addColorStop(0.5, '#4c1d9544');
      grad.addColorStop(1, '#8b5cf622');
    }

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = '#10b98111';
    ctx.beginPath();
    for (let x = 0; x < canvas.width; x += 40) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
    }
    ctx.stroke();

    this.drawShotCard(ctx, canvas, clip);
  }

  /**
   * Storyboard card for a clip that has no media yet — how a S.M.U.V.E-staged
   * shot presents itself on the program monitor until it is actually shot.
   */
  private drawShotCard(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    clip: VideoClip
  ): void {
    if (!clip.note) return;
    const padding = 28;
    const maxWidth = canvas.width - padding * 2;
    const baseY = canvas.height - 96;

    ctx.save();
    ctx.textAlign = 'left';
    ctx.font = 'bold 11px "Public Sans"';
    ctx.fillStyle = '#10b981';
    ctx.fillText((clip.shotType ?? 'shot').toUpperCase(), padding, baseY - 24);

    ctx.font = 'bold 15px "Public Sans"';
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(this.ellipsize(ctx, clip.name, maxWidth), padding, baseY);

    ctx.font = '12px "Public Sans"';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
    this.wrapText(ctx, clip.note, maxWidth)
      .slice(0, 3)
      .forEach((line, index) => {
        ctx.fillText(line, padding, baseY + 20 + index * 16);
      });
    ctx.restore();
  }

  /** Greedy word wrap against the measured width of the canvas context. */
  private wrapText(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number
  ): string[] {
    const lines: string[] = [];
    let line = '';
    text.split(/\s+/).forEach((word) => {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
        return;
      }
      line = candidate;
    });
    if (line) lines.push(line);
    return lines;
  }

  private ellipsize(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number
  ): string {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let trimmed = text;
    while (
      trimmed.length > 1 &&
      ctx.measureText(`${trimmed}…`).width > maxWidth
    ) {
      trimmed = trimmed.slice(0, -1);
    }
    return `${trimmed}…`;
  }

  applyEnhancementsToActiveClips() {
    const activeClips = this.videoEngine.getActiveClips(
      this.videoEngine.currentTime()
    );
    if (!activeClips.length) {
      this.aiFeedback.set(
        'NO ACTIVE CLIPS ON THE PLAYHEAD. MOVE THE PLAYHEAD OVER A CLIP TO APPLY FILTER/TRANSITION/TRIM.'
      );
      return;
    }

    activeClips.forEach((clip) => {
      const trim = this.resolveTrimAmount(clip.duration);
      this.videoEngine.updateClip(clip.id, {
        effects: {
          ...clip.effects,
          filter: this.selectedFilter(),
          transition: this.selectedTransition(),
          transitionDuration: this.transitionDuration(),
          trimStart: trim,
          trimEnd: trim,
        },
      });
    });
    this.aiFeedback.set(
      `ENHANCEMENTS DEPLOYED: ${this.selectedFilter().toUpperCase()} FILTER, ${this.selectedTransition().toUpperCase()} TRANSITION, ${this.transitionDuration().toFixed(1)}s BLEND, ${this.trimAmount().toFixed(1)}s EDGE TRIM.`
    );
  }

  /** Stage one FX rack dial (0..1) for the next apply. */
  setFxValue(id: ClipEffectId, value: number): void {
    const dial = Number.isFinite(value)
      ? Math.max(0, Math.min(1, value))
      : 0;
    this.fxRack.update((rack) => ({ ...rack, [id]: dial }));
  }

  /** Push the staged FX rack dials onto every clip under the playhead. */
  applyFxRackToActiveClips(): void {
    const activeClips = this.videoEngine.getActiveClips(
      this.videoEngine.currentTime()
    );
    if (!activeClips.length) {
      this.aiFeedback.set(
        'NO ACTIVE CLIPS ON THE PLAYHEAD. MOVE THE PLAYHEAD OVER A CLIP TO APPLY THE FX RACK.'
      );
      return;
    }

    const rack = this.fxRack();
    // Zero is the absence of an effect: only dials that are actually turned
    // up travel with the clip, so a reset rack clears the old entries.
    const fx = CLIP_EFFECTS.map(({ id }) => ({ id, value: rack[id] }))
      .filter((entry) => entry.value > 0)
      .map((entry) => ({ id: entry.id, value: Math.min(1, entry.value) }));

    activeClips.forEach((clip) => {
      this.videoEngine.updateClip(clip.id, {
        effects: { ...clip.effects, fx },
      });
    });

    if (!fx.length) {
      this.aiFeedback.set(
        'FX RACK RESET — EVERY DIAL IS AT 0%, SO THE CLIPS KEEP THEIR PICTURE CLEAN.'
      );
      return;
    }
    const dials = fx
      .map((entry) => {
        const label = CLIP_EFFECTS.find((effect) => effect.id === entry.id)
          ?.label ?? entry.id;
        return `${label.toUpperCase()} ${Math.round(entry.value * 100)}%`;
      })
      .join(', ');
    this.aiFeedback.set(
      `FX RACK APPLIED TO ${activeClips.length} CLIP(S): ${dials}.`
    );
  }

  /** Grade every clip on the timeline with the picked look in one pass. */
  gradeWholeTimeline(): void {
    const filter = this.selectedFilter();
    const updated = this.videoEngine.gradeAllClips(filter);
    this.aiFeedback.set(
      `${updated} CLIP(S) UPDATED TO ${filter.toUpperCase()} ACROSS THE WHOLE TIMELINE.`
    );
  }

  /** Cut the staged camera move and speed onto the selected clip. */
  applyMotionToSelectedClip(): void {
    const clipId = this.selectedClipId();
    const clip = clipId ? this.videoEngine.findClip(clipId) : null;
    if (!clip) {
      this.aiFeedback.set(
        'SELECT A CLIP FIRST, THEN APPLY THE CAMERA MOVE AND SPEED.'
      );
      return;
    }
    const speed = Math.max(
      MIN_CLIP_SPEED,
      Math.min(MAX_CLIP_SPEED, this.selectedSpeed())
    );
    const motion = this.selectedMotion();
    this.videoEngine.updateClip(clip.id, {
      effects: { ...clip.effects, motion, speed },
    });
    const label =
      CLIP_MOTIONS.find((entry) => entry.id === motion)?.label ?? 'Static';
    this.aiFeedback.set(
      `${label.toUpperCase()} CAMERA MOVE AT ${speed.toFixed(2)}× CUT ONTO ${clip.name.toUpperCase()}.`
    );
  }

  /** Cut a fresh title card onto the overlays lane. */
  addTitleCard(): void {
    const text = this.titleText().trim();
    if (!text) {
      this.aiFeedback.set('TYPE THE TITLE TEXT FIRST.');
      return;
    }
    const duration = Math.max(1, this.titleDuration());
    const title: TitleCard = {
      text,
      subtitle: this.titleSubtitle().trim(),
      style: this.titleStyle(),
      position: this.titlePosition(),
    };
    this.videoEngine.addClip('t2', {
      name: `TITLE · ${text}`,
      url: '',
      startTime: this.videoEngine.currentTime(),
      duration,
      offset: 0,
      type: 'overlay',
      source: 'ai',
      effects: createDefaultEffects({ title }),
    });
    this.aiFeedback.set(
      `TITLE CARD CUT IN — "${text.toUpperCase()}" HOLDS ${duration}s ON THE OVERLAYS LANE.`
    );
  }

  /** Re-edit the selected card in place instead of cutting a second one. */
  updateSelectedTitle(): void {
    const clipId = this.selectedClipId();
    const clip = clipId ? this.videoEngine.findClip(clipId) : null;
    if (!clip) {
      this.aiFeedback.set(
        'SELECT A TITLE CARD FIRST — LOAD IT INTO THE EDITOR.'
      );
      return;
    }
    const text = this.titleText().trim();
    if (!text) {
      this.aiFeedback.set('TYPE THE TITLE TEXT FIRST.');
      return;
    }
    const title: TitleCard = {
      text,
      subtitle: this.titleSubtitle().trim(),
      style: this.titleStyle(),
      position: this.titlePosition(),
    };
    this.videoEngine.updateClip(clip.id, {
      name: `TITLE · ${text}`,
      effects: { ...clip.effects, title },
    });
    this.aiFeedback.set(`TITLE CARD UPDATED — "${text.toUpperCase()}".`);
  }

  /** Pull the selected card back into the editor for another pass. */
  loadSelectedTitleIntoEditor(): void {
    const clipId = this.selectedClipId();
    const clip = clipId ? this.videoEngine.findClip(clipId) : null;
    const title = clip?.effects.title;
    if (!clip || !title) {
      this.aiFeedback.set(
        'SELECT A TITLE CARD ON THE OVERLAYS LANE FIRST.'
      );
      return;
    }
    this.titleText.set(title.text);
    this.titleSubtitle.set(title.subtitle);
    this.titleStyle.set(title.style);
    this.titlePosition.set(title.position);
    this.titleDuration.set(
      Math.max(1, Math.min(15, Math.round(clip.duration)))
    );
    this.aiFeedback.set('TITLE CARD LOADED INTO THE EDITOR.');
  }

  /**
   * Cut a narration line onto the AI voiceovers lane. The transcript is the
   * deliverable — it rides the clip — and speaking it is a best-effort bonus
   * for browsers with a speech engine.
   */
  addNarrationLine(): void {
    const text = this.narrationText().trim();
    if (!text) {
      this.aiFeedback.set('TYPE THE NARRATION LINE FIRST.');
      return;
    }
    const voice = this.narrationVoice();
    this.videoEngine.addClip('t3', {
      name: `NARRATION · ${text}`,
      url: '',
      startTime: this.videoEngine.currentTime(),
      duration: AI_CLIP_DURATION_OTHER,
      offset: 0,
      type: 'overlay',
      source: 'ai',
      effects: createDefaultEffects({
        voiceover: { text, voice, rendered: true },
      }),
    });
    try {
      this.speechSynthesis.speak(
        text,
        voice ? { forceArchetype: voice as VoiceArchetype } : undefined
      );
    } catch {
      // No speech engine on this browser: the transcript still ships.
    }
    this.aiFeedback.set(
      `NARRATION CUT IN — "${text.toUpperCase()}" ON THE AI VOICEOVERS LANE${voice ? ` AS ${voice.toUpperCase()}` : ''}.`
    );
  }

  /** Read the selected voiceover back without re-cutting the clip. */
  speakSelectedVoiceover(): void {
    const clipId = this.selectedClipId();
    const clip = clipId ? this.videoEngine.findClip(clipId) : null;
    const voiceover = clip?.effects.voiceover;
    if (!voiceover) {
      this.aiFeedback.set('SELECT A NARRATION CLIP FIRST.');
      return;
    }
    try {
      this.speechSynthesis.speak(
        voiceover.text,
        voiceover.voice
          ? { forceArchetype: voiceover.voice as VoiceArchetype }
          : undefined
      );
    } catch {
      // A refused speech engine must not block the editor.
    }
    this.aiFeedback.set(
      `READING BACK: "${voiceover.text.toUpperCase()}"${voiceover.voice ? ` · ${voiceover.voice.toUpperCase()}` : ''}.`
    );
  }

  /**
   * Cut the visuals lane into scene cards from the act structure, falling
   * back to whatever structure markers exist when no acts are marked.
   */
  cutTimelineIntoScenes(): void {
    const acts = this.videoEngine.cutLaneIntoScenes('t1', 'act');
    if (acts > 0) {
      this.aiFeedback.set(
        `${acts} ACT${acts === 1 ? '' : 'S'} CUT INTO SCENE CARDS ON THE VISUALS LANE.`
      );
      return;
    }
    const sections = this.videoEngine.cutLaneIntoScenes('t1');
    if (sections > 0) {
      this.aiFeedback.set(
        `${sections} SECTION${sections === 1 ? '' : 'S'} CUT INTO SCENE CARDS ON THE VISUALS LANE.`
      );
      return;
    }
    this.aiFeedback.set(
      'NO STRUCTURE MARKERS YET — RUN STRUCTURE ACTS (OR DROP MARKERS) FIRST.'
    );
  }

  /** Re-target the timeline at a platform cutdown: length and framing. */
  applySocialCutdown(cutdown: SocialCutdown): void {
    if (this.originalDeliveryPresetId === null) {
      this.originalDeliveryPresetId = this.activePreset().id;
      this.originalTimelineDuration = this.videoEngine.duration();
    }
    this.cutdownAspect.set({
      ratio: cutdown.aspectRatio,
      width: cutdown.width,
      height: cutdown.height,
    });
    this.videoEngine.duration.set(Math.max(1, cutdown.seconds));
    // A shorter cutdown invalidates ranges planned against the old length.
    if (this.showFilmMaker()) this.selectAllExportRanges();
    if (this.videoEngine.currentTime() > this.videoEngine.duration()) {
      this.videoEngine.seek(this.videoEngine.duration());
    }
    this.aiFeedback.set(
      `SOCIAL CUTDOWN ARMED — ${cutdown.platform.toUpperCase()} ${cutdown.aspectRatio} AT ${cutdown.seconds}s. ${cutdown.description.toUpperCase()}`
    );
  }

  /** Release the cutdown and hand the timeline back to its delivery preset. */
  clearSocialCutdown(): void {
    const presetId = this.originalDeliveryPresetId ?? 'movie-cinema-4k';
    const duration = this.originalTimelineDuration;
    this.originalDeliveryPresetId = null;
    this.originalTimelineDuration = null;
    this.cutdownAspect.set(null);
    this.videoEngine.applyDeliveryPreset(presetId);
    if (duration !== null && duration > 0) {
      this.videoEngine.duration.set(duration);
    }
    this.aiFeedback.set(
      `CUTDOWN RELEASED — TIMELINE BACK ONTO THE ${presetId.toUpperCase()} DELIVERY PRESET.`
    );
  }

  /**
   * Operator diagnostics: brackets, scanlines, transport badge, preset label,
   * safe-zone guides. Instrument markings, never picture - the master path
   * skips this whole surface.
   */
  /** Operator-only scopes (histogram + vectorscope) in the monitor corners. */
  private drawScopes(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement): void {
    try {
      const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hist = computeHistogram(frame.data);
      const vec = computeVectorscope(frame.data);
      const wave = computeWaveform(frame.data, canvas.width, canvas.height);
      const { p50, p95 } = lumaPercentiles(frame.data);
      const sw = 140;
      const sh = 56;
      const hx = canvas.width - sw - 12;
      const hy = canvas.height - sh - 12;
      ctx.save();
      ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
      ctx.fillRect(hx, hy, sw, sh);
      ctx.fillStyle = '#10b981';
      hist.bins.forEach((value, i) => {
        const h = Math.max(1, value * (sh - 14));
        ctx.fillRect(hx + 4 + (i / 64) * (sw - 8), hy + sh - 4 - h, Math.max(1, (sw - 8) / 64), h);
      });
      // Vectorscope: small square top-right.
      const vs = 64;
      const vx = canvas.width - vs - 12;
      const vy = 12;
      ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
      ctx.fillRect(vx, vy, vs, vs);
      vec.bins.forEach((value, i) => {
        if (value <= 0) return;
        const gx = i % vec.grid;
        const gy = Math.floor(i / vec.grid);
        ctx.fillStyle = `rgba(16, 185, 129, ${0.15 + value * 0.85})`;
        ctx.fillRect(vx + (gx / vec.grid) * vs, vy + (gy / vec.grid) * vs, vs / vec.grid, vs / vec.grid);
      });
      ctx.fillStyle = '#94a3b8';
      ctx.font = '8px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`LUMA p50 ${Math.round(p50)} p95 ${Math.round(p95)}`, hx + 4, hy + 10);
      void wave;
      ctx.restore();
    } catch {
      // Tainted preview: scopes are diagnostic only, never fatal.
    }
  }

  private drawDiagnostics(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement
  ) {
    ctx.strokeStyle = '#10b98144';
    ctx.lineWidth = 1;
    const size = 30;
    const p = 10;
    ctx.beginPath();
    ctx.moveTo(p, p + size);
    ctx.lineTo(p, p);
    ctx.lineTo(p + size, p);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(canvas.width - p, canvas.height - p - size);
    ctx.lineTo(canvas.width - p, canvas.height - p);
    ctx.lineTo(canvas.width - p - size, canvas.height - p);
    ctx.stroke();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.03)';
    for (let i = 0; i < canvas.height; i += 4) {
      ctx.fillRect(0, i, canvas.width, 1);
    }
    ctx.fillStyle = '#10b981';
    ctx.font = '8px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(this.resolveTransportBadge(), canvas.width - 96, 25);
    ctx.fillText(this.activePreset().aspectRatio, 20, canvas.height - 20);
    if (this.camera.isLive()) {
      ctx.fillText(
        `CAM: ${this.camera.deviceName().toUpperCase()}`,
        20,
        canvas.height - 32
      );
    }

    this.drawScopes(ctx, canvas);

    if (this.videoEngine.safeZoneEnabled()) {
      const insets = this.frameInsets(canvas);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.setLineDash([6, 6]);
      ctx.strokeRect(
        canvas.width * insets.side,
        canvas.height * insets.top,
        canvas.width * (1 - insets.side * 2),
        canvas.height * (1 - insets.top - insets.bottom)
      );
      ctx.setLineDash([]);
    }
  }

  /**
   * Programme graphics: titles, the streamer strap and the go-live countdown.
   * These belong to the picture, so the monitor and the master both carry them.
   * They are laid out in a 1920-wide design space and scaled up, so a 4K take
   * gets a 4K strap instead of a phone-sized one in the corner.
   */
  private drawBroadcastGraphics(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement
  ): void {
    const scale = canvas.width > 0 ? canvas.width / PREVIEW_MAX_EDGE : 1;
    // The strap sizes itself as a percentage of the real frame, so it stays
    // legible in a 1080p phone master and a 4K delivery alike. Only the
    // countdown keeps the fixed design space.
    this.drawLowerThird(ctx, canvas);
    if (Math.abs(scale - 1) < 0.01) {
      this.drawCountdown(ctx, canvas);
      return;
    }
    const design = {
      width: Math.round(canvas.width / scale),
      height: Math.round(canvas.height / scale),
    };
    ctx.save();
    ctx.scale(scale, scale);
    this.drawCountdown(ctx, design);
    ctx.restore();
  }

  /** Streamer lower third — name plate, topic, or sponsor strap. */
  private drawLowerThird(
    ctx: CanvasRenderingContext2D,
    canvas: FrameGeometry
  ): void {
    const { enabled, title, subtitle } = this.videoEngine.lowerThird();
    if (!enabled || !title.trim()) return;

    // Type was fixed at 16/12px inside a 1920-wide design space, so a 1080p
    // master shrank the strap to a 9px caption no viewer could read. Size the
    // plate from the real frame instead, the way the caption and title card do.
    const titleSize = Math.max(18, Math.round(canvas.width * 0.026));
    const subtitleSize = Math.max(12, Math.round(canvas.width * 0.016));
    const padding = Math.round(canvas.width * 0.02);
    const width = Math.min(canvas.width * 0.66, Math.round(canvas.width * 0.42));
    const height = subtitle.trim()
      ? Math.round(titleSize * 2.1)
      : Math.round(titleSize * 1.6);
    // In a vertical frame the strap also clears the platform action rail.
    const insets = this.frameInsets(canvas);
    const chromeLift =
      canvas.height > canvas.width ? canvas.height * insets.bottom : 0;
    const y = canvas.height - height - padding - chromeLift;

    ctx.save();
    ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
    ctx.fillRect(padding, y, width, height);
    ctx.fillStyle = '#10b981';
    ctx.fillRect(padding, y, Math.max(4, Math.round(titleSize * 0.12)), height);
    ctx.textAlign = 'left';
    ctx.font = `bold ${titleSize}px "Public Sans"`;
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(
      this.ellipsize(ctx, title.toUpperCase(), width - titleSize * 1.6),
      padding + titleSize * 0.7,
      y + titleSize * 1.05
    );
    if (subtitle.trim()) {
      ctx.font = `${subtitleSize}px "Public Sans"`;
      ctx.fillStyle = 'rgba(248, 250, 252, 0.66)';
      ctx.fillText(
        this.ellipsize(ctx, subtitle, width - titleSize * 1.6),
        padding + titleSize * 0.7,
        y + titleSize * 1.82
      );
    }
    ctx.restore();
  }

  /** Go-live cue: a full-frame countdown the whole room can read. */
  private drawCountdown(
    ctx: CanvasRenderingContext2D,
    canvas: FrameGeometry
  ): void {
    const label = this.countdownLabel();
    if (!label) return;

    ctx.save();
    ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#10b981';
    ctx.font = 'bold 96px "Public Sans"';
    ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 20);
    ctx.font = 'bold 13px "Public Sans"';
    ctx.fillStyle = 'rgba(248, 250, 252, 0.8)';
    ctx.fillText(
      'BROADCAST CUE — HOLD YOUR MARK',
      canvas.width / 2,
      canvas.height / 2 + 60
    );
    ctx.restore();
  }

  /** Clamp a typed start so every pass still has room to record. */
  setExportStart(value: number | string): void {
    const parsed = Number(value);
    const latest = Math.max(
      0,
      this.videoEngine.duration() - MIN_ACTIVE_CLIP_DURATION
    );
    const numeric = Math.min(
      Math.max(0, Number.isFinite(parsed) ? parsed : 0),
      latest
    );
    // A music video is cut on bars, so the shown start must be the bar line
    // the first part really begins on instead of a value the planner floors.
    const start = this.isMusicVideoMode()
      ? Math.min(
          latest,
          Math.round(
            Math.floor(numeric / this.barSecondsOrFallback() + 1e-9) *
              this.barSecondsOrFallback() *
              1000,
          ) / 1000,
        )
      : numeric;
    this.exportStart.set(start);
    // A changed start means the checked indices point at different sections.
    if (this.showFilmMaker()) this.selectAllExportRanges();
  }

  /** Transparent masters are WebM-only, so arm that codec with the mode. */
  setTransparentExport(value: boolean): void {
    const enabled = !!value;
    this.transparentExport.set(enabled);
    if (enabled) this.exportCodec.set('webm');
    this.persistTransparentExportPreference(enabled);
  }

  /** Reopen the last transparent-export choice with the project state. */
  private restoreTransparentExportPreference(): void {
    try {
      if (localStorage.getItem(TRANSPARENT_EXPORT_STORAGE_KEY) !== '1') return;
      this.transparentExport.set(true);
      this.exportCodec.set('webm');
    } catch {
      // Private-mode storage can reject reads; the default stays opaque.
    }
  }

  private persistTransparentExportPreference(enabled: boolean): void {
    saveString(TRANSPARENT_EXPORT_STORAGE_KEY, enabled ? '1' : '0', 'localStorage');
  }

  /** Use the playhead - beat-snapped when the grid is armed - as the start. */
  usePlayheadAsExportStart(): void {
    const start = this.videoEngine.snapTime(this.videoEngine.currentTime());
    this.setExportStart(start);
    this.aiFeedback.set(
      `EXPORT START SET TO ${this.formatClock(
        this.exportStart()
      )}. THE NEXT MASTER BEGINS THERE.`
    );
  }

  /** Open the Film Maker workspace with every current section selected. */
  openFilmMaker(): void {
    this.cgiReasonOpen.set(false);
    this.showFilmMaker.set(true);
    this.selectAllExportRanges();
  }

  closeFilmMaker(): void {
    this.showFilmMaker.set(false);
  }

  /** Choose how many bars one Music Video Maker part should span. */
  setMusicBarsPerPart(value: number | string): void {
    this.musicBarsPerPart.set(sanitizeMusicBarsPerPart(value));
    // The bar length changes every part boundary, so re-check the new plan.
    if (this.showFilmMaker()) this.selectAllExportRanges();
  }

  isExportRangeSelected(index: number): boolean {
    return this.selectedRangeIndexes().has(index);
  }

  /** Section label for film, bar span for a music video. */
  rangeGroupLabel(range: MasterExportRange): string {
    if (!this.isMusicVideoMode()) return `${this.makerUnitFor(1)} ${range.index + 1}`;
    const bar = this.videoEngine.barSeconds();
    if (!Number.isFinite(bar) || bar <= 0) return `${this.makerUnitFor(1)} ${range.index + 1}`;
    const startBar = Math.floor(range.start / bar + 1e-6) + 1;
    const endBar = Math.max(startBar, Math.ceil(range.end / bar - 1e-6));
    return `BAR ${startBar}–${endBar}`;
  }

  toggleExportRange(index: number): void {
    this.selectedRangeIndexes.update((selected) => {
      const next = new Set(selected);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  selectAllExportRanges(): void {
    this.selectedRangeIndexes.set(
      new Set(this.availableExportRanges().map((range) => range.index))
    );
  }

  clearExportRangeSelection(): void {
    this.selectedRangeIndexes.set(new Set());
  }

  /** Drop progress that belonged to a timeline that is no longer open. */
  private clearExportQueueRecords(): void {
    this.exportSections.set([]);
    this.queueCompleted.set(0);
    this.queueTotal.set(0);
  }

  /** Sections that stop a manifest: failed, interrupted, or never captured. */
  readonly blockingExportSections = computed(() =>
    this.exportSections().filter(
      (section) =>
        section.status === 'failed' ||
        section.status === 'incomplete' ||
        section.status === 'skipped'
    )
  );

  /** Capture only the blocking sections, keeping every rendered part. */
  async retryBlockingExportSections(): Promise<void> {
    const blocking = this.blockingExportSections();
    if (!blocking.length || this.isExporting() || this.isQueueing()) return;
    await this.queueExportRanges(blocking, true);
  }

  /** Queue only the checked sections, keeping the panel open for progress. */
  async queueSelectedRanges(): Promise<void> {
    const ranges = this.selectedExportRanges();
    if (!ranges.length) {
      this.aiFeedback.set(
        `SELECT AT LEAST ONE ${this.makerUnitFor(1)} TO QUEUE.`
      );
      return;
    }
    await this.queueExportRanges(ranges);
  }

  /**
   * Capture sections in order, downloading each before starting the next.
   * Long renders stay bounded by one section's memory, and the queue stops
   * cleanly on the first failed capture. Every attempt is recorded in the
   * manifest, including sections that were never reached.
   */
  async queueExportRanges(
    ranges: readonly MasterExportRange[] = this.availableExportRanges(),
    preserveCompleted = false
  ): Promise<void> {
    if (this.isExporting() || this.isQueueing()) return;
    this.exportCancelRequested.set(false);
    this.exportPausedForHidden = false;
    this.exportPaused.set(false);
    this.pendingHiddenExport = null;
    if (!ranges.length) {
      this.aiFeedback.set(
        'NOTHING TO QUEUE: SET AN EXPORT START BEFORE THE END OF THE TIMELINE.'
      );
      return;
    }
    const wakeLock = this.acquireExportWakeLock();
    if (wakeLock) await wakeLock;

    const selected = new Set(ranges.map((range) => range.index));
    // Every offered range is recorded: a part the operator unchecked is
    // marked skipped so the manifest still reconstructs the whole timeline.
    // A retry reuses the existing records so rendered files and their names
    // survive; only the parts being retried go back on the queue.
    const records: FilmSectionRecord[] = preserveCompleted
      ? this.exportSections().map((section) =>
          selected.has(section.index)
            ? { ...section, status: 'pending' as const, unchecked: false }
            : section
        )
      : this.availableExportRanges().map((range) =>
          selected.has(range.index)
            ? { ...range, fileName: null, status: 'pending' as const }
            : {
                ...range,
                fileName: null,
                status: 'skipped' as const,
                unchecked: true,
              }
        );
    const queued = records.filter((record) => record.status === 'pending');
    this.exportSections.set(records);

    this.isQueueing.set(true);
    this.exportQueueCancelled = false;
    this.queueTotal.set(queued.length);
    this.queueCompleted.set(0);
    const skippedCount = records.length - queued.length;
    this.aiFeedback.set(
      preserveCompleted
        ? `RETRYING ${queued.length} ${this.makerUnitFor(queued.length)}. COMPLETED ${this.makerUnitFor(2)} ARE KEPT.`
        : `EXPORT QUEUE ARMED: ${queued.length} ${this.makerUnitFor(queued.length)} OF ${this.makerSectionSummary()}.${
            skippedCount
              ? ` ${skippedCount} UNCHECKED ${this.makerUnitFor(skippedCount)} ${
                  skippedCount === 1 ? 'IS' : 'ARE'
                } MARKED SKIPPED IN THE MANIFEST.`
              : ''
          } EACH ${this.makerUnitFor(1)} DOWNLOADS WHEN IT FINISHES.`
    );

    const stamp = this.exportStamp();
    const originalStart = this.exportStart();
    let completed = 0;
    let queuedIndex = 0;
    let stoppedByFailure = false;
    try {
      while (queuedIndex < queued.length && !this.exportQueueCancelled) {
        const record = queued[queuedIndex];
        if (typeof document !== 'undefined' && document.hidden) {
          this.updateSectionRecord(record.index, { status: 'incomplete' });
          this.aiFeedback.set(
            `${this.makerUnitFor(1)} ${queuedIndex + 1} PAUSED — THE TAB IS HIDDEN. RETURN TO THIS TAB TO RESTART IT; COMPLETED ${this.makerUnitFor(2)} ARE KEPT.`
          );
          await this.waitForVisibleTab();
          if (this.exportQueueCancelled) break;
          await this.acquireExportWakeLock();
        }
        this.exportPausedForHidden = false;
        this.exportStart.set(record.start);
        const fileNameHint = `smuve_${this.videoEngine.productionMode()}_${this.activePreset().id}_${stamp}_part-${String(
          record.index + 1
        ).padStart(3, '0')}_${this.fileTime(record.start)}`;
        const ok = await this.runExportRange(
          record.start,
          record.seconds,
          fileNameHint
        );
        if (!ok) {
          if (this.exportPausedForHidden) {
            // The recorder was stopped because the tab hid. Keep the part
            // incomplete, wait for the operator to return, then restart the
            // same section instead of skipping it or failing the queue.
            this.updateSectionRecord(record.index, { status: 'incomplete' });
            this.aiFeedback.set(
              `${this.makerUnitFor(1)} ${queuedIndex + 1} PAUSED — THE TAB IS HIDDEN. RETURN TO THIS TAB TO RESTART IT; COMPLETED ${this.makerUnitFor(2)} ARE KEPT.`
            );
            await this.waitForVisibleTab();
            if (this.exportQueueCancelled) break;
            await this.acquireExportWakeLock();
            continue;
          }
          this.updateSectionRecord(record.index, { status: 'failed' });
          stoppedByFailure = true;
          this.aiFeedback.update(
            (message) =>
              `${message} EXPORT QUEUE STOPPED AT ${this.makerUnitFor(1)} ${record.index + 1} OF ${queued.length}.`
          );
          break;
        }
        this.updateSectionRecord(record.index, {
          status: 'rendered',
          fileName: this.lastExportFileName(),
        });
        completed += 1;
        queuedIndex += 1;
        this.queueCompleted.set(completed);
        if (completed < queued.length) {
          this.aiFeedback.set(
            `${this.makerUnitFor(1)} ${completed}/${queued.length} COMPLETE. NEXT ${this.makerUnitFor(1)} STARTS AT ${this.formatClock(record.end)}.`
          );
        }
      }

      if (completed < queued.length) {
        this.markPendingSectionsSkipped();
      }

      if (this.exportQueueCancelled && !stoppedByFailure) {
        this.aiFeedback.set(
          `EXPORT QUEUE STOPPED AFTER ${completed} OF ${queued.length} ${this.makerUnitFor(queued.length)}.`
        );
      } else if (!stoppedByFailure && completed === queued.length) {
        this.aiFeedback.set(
          `EXPORT QUEUE COMPLETE: ${completed} ${this.makerUnitFor(completed)} DOWNLOADED. DOWNLOAD THE MANIFEST BEFORE STITCHING.`
        );
      }
    } finally {
      // The queue walked the start through every section; put it back where
      // the operator left it so the header still describes the next master.
      this.exportStart.set(originalStart);
      this.isQueueing.set(false);
      this.exportPausedForHidden = false;
      this.exportPaused.set(false);
      this.pendingHiddenExport = null;
      this.releaseExportWakeLock();
    }
  }

  /**
   * Hold the screen awake while a capture is running. Returns null when the
   * host has no Wake Lock API, so callers can start a capture synchronously
   * instead of waiting a microtask for a feature that is not there.
   */
  private acquireExportWakeLock(): Promise<void> | null {
    if (this.exportWakeLock) return null;
    if (this.exportWakeLockPending) return this.exportWakeLockPending;
    const wakeLock =
      typeof navigator === 'undefined'
        ? undefined
        : (navigator as unknown as {
            wakeLock?: {
              request: (
                type: 'screen'
              ) => Promise<{ release: () => Promise<void> }>;
            };
          }).wakeLock;
    if (!wakeLock?.request) return null;
    // A hidden tab and the returning capture path can both ask for a lock in
    // the same turn; share the pending request so the second lock is not lost.
    let pending: Promise<void>;
    pending = (async () => {
      try {
        this.exportWakeLock = await wakeLock.request('screen');
      } catch {
        // A denied or unsupported lock must not fail the render; the manual
        // keep-visible rule still applies.
        this.exportWakeLock = null;
      } finally {
        if (this.exportWakeLockPending === pending) {
          this.exportWakeLockPending = null;
        }
      }
    })();
    this.exportWakeLockPending = pending;
    return pending;
  }

  private releaseExportWakeLock(): void {
    const lock = this.exportWakeLock;
    this.exportWakeLock = null;
    void lock?.release?.().catch(() => undefined);
  }

  /** Resolve when the tab is visible again, so a paused section can restart. */
  private waitForVisibleTab(): Promise<void> {
    if (typeof document === 'undefined' || !document.hidden) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const listener = () => {
        if (document.hidden) return;
        document.removeEventListener('visibilitychange', listener);
        resolve();
      };
      document.addEventListener('visibilitychange', listener);
    });
  }

  /** Let the current section finish, then stop the queue. */
  cancelExportQueue(): void {
    if (!this.isQueueing()) return;
    this.exportQueueCancelled = true;
    this.aiFeedback.set(
      `EXPORT QUEUE WILL STOP AFTER THE CURRENT ${this.makerUnitFor(1)}.`
    );
  }

  /** Download the JSON manifest that maps each file back to its timecode. */
  downloadExportManifest(): void {
    const sections = this.exportSections();
    if (!sections.length) {
      this.aiFeedback.set(
        `NO ${this.makerUnitFor(2)} YET. QUEUE A RANGE BEFORE DOWNLOADING A MANIFEST.`
      );
      return;
    }
    const readiness = this.manifestReadiness();
    if (!readiness.ready) {
      const [first, ...rest] = readiness.issues;
      this.aiFeedback.set(
        `MANIFEST NOT READY — ${first.toUpperCase()}${
          rest.length ? ` (+${rest.length} MORE ${rest.length === 1 ? 'ISSUE' : 'ISSUES'})` : ''
        } FIX THE ${this.makerUnitFor(2)} BEFORE DOWNLOADING.`
      );
      return;
    }

    const preset = this.activePreset();
    const { width, height } = this.exportDimensions();
    const manifest = buildFilmManifest(
      {
        project: this.cinemaProjects.activeProject()?.name ?? 'Untitled Film',
        productionMode: this.videoEngine.productionMode(),
        presetId: preset.id,
        presetName: preset.name,
        width,
        height,
        fps: this.exportFps(),
        codec: this.exportCodec(),
        bitrate: this.exportBitrate(),
        sectionSeconds: this.makerSectionSeconds(),
        music: this.isMusicVideoMode()
          ? {
              bpm: this.videoEngine.bpm(),
              beatSeconds: this.videoEngine.beatSeconds(),
              barSeconds: this.videoEngine.barSeconds(),
              barsPerSection: this.musicBarsPerSection(),
            }
          : undefined,
      },
      sections
    );
    const prefix = this.isMusicVideoMode()
      ? 'smuve_music_video_manifest'
      : 'smuve_film_manifest';
    this.exportService.downloadBlob(
      new Blob([manifest], { type: 'application/json' }),
      `${prefix}_${this.exportStamp()}.json`
    );
    this.aiFeedback.set(
      `${this.makerName().toUpperCase()} MANIFEST DOWNLOADED FOR ${sections.length} ${this.makerUnitFor(sections.length)}. KEEP IT WITH THE MASTER FILES.`
    );
  }

  /** Validate and stage downloaded section files for stitching. */
  onStitchFiles(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const files = Array.from(input?.files ?? [])
      .filter(
        (file) =>
          file.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(file.name)
      )
      // Queue filenames carry part numbers; sorting makes the master follow
      // the timeline instead of the order the picker happened to return.
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true })
      );
    if (input) input.value = '';
    this.stitchFiles.set(files);
    this.stitchStatus.set(
      files.length
        ? `${files.length} ${this.makerUnitFor(files.length)} READY TO STITCH.`
        : `CHOOSE AT LEAST TWO MP4 OR WEBM ${this.makerUnitFor(2)}.`
    );
  }

  clearStitchFiles(): void {
    this.stitchFiles.set([]);
    this.stitchProgress.set(0);
    this.stitchStatus.set(null);
  }

  /** Join the staged sections into one MP4 master. */
  async stitchFilm(): Promise<void> {
    if (this.isStitching() || this.isExporting() || this.isQueueing()) return;
    const files = this.stitchFiles();
    if (files.length < 2) {
      this.stitchStatus.set(
        `CHOOSE AT LEAST TWO ${this.makerUnitFor(2)} TO STITCH.`
      );
      return;
    }
    if (!this.ffmpegExport) {
      this.stitchStatus.set('THE MP4 ENCODER IS NOT AVAILABLE IN THIS BROWSER.');
      return;
    }

    this.isStitching.set(true);
    this.stitchProgress.set(0);
    this.stitchStatus.set(
      `STITCHING ${files.length} ${this.makerUnitFor(files.length)}...`
    );
    try {
      const blob = await this.ffmpegExport.stitchToMp4(files, {
        onProgress: (progress) =>
          this.stitchProgress.set(Math.min(99, Math.round(progress * 100))),
      });
      this.stitchProgress.set(100);
      this.exportService.downloadBlob(
        blob,
        `smuve_${this.isMusicVideoMode() ? 'music_video' : 'film'}_stitched_${this.exportStamp()}.mp4`
      );
      this.stitchStatus.set(
        `STITCHED ${files.length} ${this.makerUnitFor(files.length)} INTO ONE MP4 MASTER.`
      );
    } catch (error: any) {
      this.stitchStatus.set(
        error?.message
          ? String(error.message).toUpperCase()
          : `THE ${this.makerUnitFor(2)} COULD NOT BE STITCHED.`
      );
    } finally {
      this.isStitching.set(false);
    }
  }

  private updateSectionRecord(index: number, patch: Partial<Pick<FilmSectionRecord, 'fileName' | 'status'>>): void {
    this.exportSections.update((sections) => sections.map((section) => (section.index === index ? { ...section, ...patch } : section)));
  }

  private markPendingSectionsSkipped(): void {
    this.exportSections.update((sections) => sections.map((section) => (section.status === 'pending' ? { ...section, status: 'skipped' } : section)));
  }

  private exportStamp(): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
      now.getDate()
    )}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  }

  private fileTime(seconds: number): string {
    return this.formatClock(seconds).replace(/:/g, '-');
  }

  /**
   * Re-probe the host against the current raster. A 4K request can fail where
   * a 1080p one is encodable, so the answer is cached with the export settings
   * instead of being assumed once at startup.
   */
  private async detectAlphaExportSupport(): Promise<AlphaExportSupport> {
    const { width, height } = this.exportDimensions();
    const support = await detectAlphaExportSupport(
      width,
      height,
      this.exportFps(),
    );
    this.alphaExportSupport.set(support);
    if (support === 'unsupported' && this.transparentExport()) {
      this.transparentExport.set(false);
      this.persistTransparentExportPreference(false);
    }
    return support;
  }

  /**
   * Capture a real video master straight off the preview canvas. The renderer
   * runs in real time (`canvas.captureStream`), so the window is an explicit,
   * user-selected number of seconds instead of an invisible constant.
   */
  async exportVideo(): Promise<void> {
    if (this.isExporting() || this.isQueueing()) return;
    this.exportCancelRequested.set(false);
    this.exportPausedForHidden = false;
    this.exportPaused.set(false);
    this.pendingHiddenExport = null;
    const plan = this.exportPlan();
    if (plan.seconds <= 0) {
      this.aiFeedback.set(
        'NOTHING TO EXPORT: SET AN EXPORT START BEFORE THE END OF THE TIMELINE.'
      );
      return;
    }
    const wakeLock = this.acquireExportWakeLock();
    if (wakeLock) await wakeLock;
    try {
      await this.runSingleExportAttempt({
        start: plan.start,
        seconds: plan.seconds,
      });
    } finally {
      this.releaseExportWakeLock();
    }
  }

  /** Restart the single capture a hidden tab interrupted. */
  private async restartHiddenExport(plan: {
    start: number;
    seconds: number;
  }): Promise<void> {
    const wakeLock = this.acquireExportWakeLock();
    if (wakeLock) await wakeLock;
    try {
      await this.runSingleExportAttempt(plan);
    } finally {
      this.releaseExportWakeLock();
    }
  }

  /**
   * Run one single-range capture and handle a hidden tab. If the tab returns
   * before the interrupted pass finishes, no later visibility event will come
   * to restart it, so restart the same range here instead of parking it.
   */
  private async runSingleExportAttempt(plan: {
    start: number;
    seconds: number;
  }): Promise<void> {
    while (true) {
      const ok = await this.runExportRange(plan.start, plan.seconds);
      if (ok || !this.exportPausedForHidden) return;
      if (typeof document !== 'undefined' && document.hidden) {
        this.pendingHiddenExport = plan;
        return;
      }
      this.exportPausedForHidden = false;
      this.exportPaused.set(false);
      const wakeLock = this.acquireExportWakeLock();
      if (wakeLock) await wakeLock;
    }
  }

  /**
   * Abort the running export instead of making the operator sit through a slow
   * frame-locked pass or wait for a two-minute part to finish on its own.
   */
  cancelExport(): void {
    if (!this.isExporting()) return;
    this.exportCancelRequested.set(true);
    this.exportAbort?.();
    this.aiFeedback.set('CANCELLING EXPORT — RELEASING THE RECORDER.');
  }

  /**
   * Finish any embedded-model reads before the first export frame. The preview
   * intentionally paints while a GLB loads; an export must not encode a run of
   * empty first slots because the model had not reached the GPU yet.
   */
  private async prepareCgiModelsForExport(): Promise<void> {
    const scenes = this.videoEngine
      .tracks()
      .flatMap((track) => track.clips)
      .map((clip) => clip.effects.cgiScene)
      .filter(
        (scene): scene is CgiSceneSettings =>
          !!scene &&
          scene.enabled &&
          scene.objects.some(
            (object) => object.kind === 'model' && !!object.modelDataUrl
          )
      );
    if (!scenes.length) return;
    this.aiFeedback.set('PREPARING IMPORTED CGI MODELS BEFORE EXPORT…');
    await this.cgiRenderer.preload(scenes);
    if (this.cgiRenderer.failedModels().length) {
      this.aiFeedback.set(
        'SOME CGI MODELS COULD NOT BE READ — THE EXPORT WILL MISS THEM. REPLACE THE FILE OR REMOVE THE LAYER.'
      );
    }
  }

  /** Record one contiguous range and resolve true only when it downloads. */
  private async runExportRange(
    start: number,
    seconds: number,
    fileNameHint?: string
  ): Promise<boolean> {
    if (typeof document !== 'undefined' && document.hidden) {
      this.exportPausedForHidden = true;
      this.exportPaused.set(true);
      this.aiFeedback.set(
        `EXPORT PAUSED — THE TAB IS HIDDEN. RETURN TO THIS TAB TO START THE CAPTURE; COMPLETED ${this.makerUnitFor(2)} ARE KEPT.`
      );
      return false;
    }
    this.lastExportFileName.set(null);
    const { width, height } = this.exportDimensions();
    const fps = this.exportFps();
    const framePlan = createFrameLockPlan(seconds, fps);
    const transparent = this.transparentExport();
    const wantsMp4 = !transparent && this.exportCodec() === 'mp4';
    let alphaSupport = this.alphaExportSupport();
    if (transparent && alphaSupport === 'checking') {
      alphaSupport = await this.detectAlphaExportSupport();
    }
    if (transparent && alphaSupport === 'unsupported') {
      this.aiFeedback.set(
        'THIS BROWSER CANNOT WRITE AN ALPHA WEBM. SAFARI DROPS WEBM ALPHA; USE CHROME OR FIREFOX.'
      );
      return false;
    }

    const master = this.ensureExportCanvas(width, height);
    if (!master) {
      this.aiFeedback.set(
        'THIS BROWSER COULD NOT ALLOCATE AN EXPORT CANVAS AT ' +
          width +
          'x' +
          height +
          '.'
      );
      return false;
    }

    await this.prepareCgiModelsForExport();

    // A frame-locked transparent take uses Mediabunny's VP9 alpha writer. On
    // hosts without it, MediaRecorder still preserves alpha in real time, so
    // the older capture path remains the fallback. Opaque takes keep the
    // original WebCodecs encoder.
    if (transparent && alphaSupport === 'frame-locked') {
      return this.runAlphaFrameLockedRange(
        start,
        seconds,
        fileNameHint,
        master,
        width,
        height,
        fps,
        framePlan,
      );
    }
    if (!transparent && isFrameLockedEncodeSupported()) {
      return this.runFrameLockedRange(
        start,
        seconds,
        fileNameHint,
        master,
        width,
        height,
        fps,
        framePlan,
        wantsMp4,
      );
    }

    this.isExporting.set(true);
    this.exportProgress.set(0);
    this.aiFeedback.set(
      transparent
        ? `CAPTURING ${seconds}s TRANSPARENT WEBM FROM ${this.formatClock(
            start
          )} AT ${width}x${height} ${fps}FPS. REAL-TIME ALPHA CAPTURE IS REQUIRED BY THE BROWSER.`
        : `INITIALIZING ${seconds}s ${this.exportCodec().toUpperCase()} EXPORT FROM ${this.formatClock(
            start
          )} AT ${width}x${height} ${fps}FPS. THIS BROWSER HAS NO WEBCODECS FRAME LOCK; USING REAL-TIME CAPTURE.`
    );

    const wasPlaying = this.videoEngine.isPlaying();
    let renderedFrames = 0;
    let session: {
      recorder: { stop: () => void };
      result: Promise<Blob>;
      mimeType?: string | null;
    };
    // Paint once before the recorder opens, so the take does not begin on the
    // blank canvas a freshly allocated surface starts out as.
    this.paintFrame(master.canvas, master.ctx, true, transparent);

    try {
      session = await this.exportService.startVideoExport(master.canvas, {
        fps,
        withAudio: true,
        bitsPerSecond: this.exportBitrate(),
        // Ask for one frame per delivery slot. A slow paint can hold a frame,
        // but it can no longer silently decide the file's frame rate.
        frameLocked: true,
        durationSeconds: seconds,
        onFrame: (delivered, _total) => {
          renderedFrames = delivered;
          this.exportProgress.set(
            Math.min(99, frameProgressPercent(framePlan, delivered))
          );
        },
      });
      // From here the recorder captures the clean master, and the monitor shows
      // a mirror of it instead of the diagnostic view.
      this.exportActive = true;
      this.exportService.setClipAudioLevel(1);
      this.exportAbort = () => {
        session.recorder.stop();
        this.videoEngine.pause();
      };
    } catch (error: any) {
      this.releaseExportCanvas();
      this.isExporting.set(false);
      this.logger.error('Video export failed to start', error);
      this.aiFeedback.set(
        error?.message
          ? String(error.message).toUpperCase()
          : 'VIDEO EXPORT COULD NOT START ON THIS BROWSER.'
      );
      return false;
    }

    // Park at the selected offset so each pass covers the range it claims.
    this.videoEngine.pause();
    this.videoEngine.seek(start);
    this.videoEngine.play();

    const stopTimer = setTimeout(() => {
      session.recorder.stop();
      this.videoEngine.pause();
      if (wasPlaying) this.videoEngine.play();
    }, seconds * 1000 + EXPORT_TAIL_GUARD_MS);

    try {
      const blob = await session.result;
      clearTimeout(stopTimer);
      this.exportAbort = null;

      if (this.exportPausedForHidden) {
        this.exportProgress.set(0);
        this.aiFeedback.set(this.hiddenPauseFeedback());
        return false;
      }

      if (this.exportCancelRequested()) {
        this.exportProgress.set(0);
        this.aiFeedback.set('EXPORT CANCELLED — NOTHING WAS DOWNLOADED.');
        return false;
      }

      if (blob.size === 0) {
        this.exportProgress.set(0);
        this.aiFeedback.set(
          'EXPORT PRODUCED NO VIDEO FRAMES. KEEP THIS TAB VISIBLE AND RETRY.'
        );
        return false;
      }

      // The recorder's WebM capture is only an intermediate: transcode it to
      // a validated MP4/H.264 master with FFmpeg.wasm. If FFmpeg cannot load
      // (offline, CDN blocked) or the output fails validation, keep the
      // original capture rather than losing the take.
      let deliverable = blob;
      let transcoded = false;
      if (this.ffmpegExport && wantsMp4) {
        this.aiFeedback.set(
          `CAPTURE COMPLETE - ENCODING ${width}x${height} ${fps}FPS H.264 MP4. STAND BY.`
        );
        try {
          const masterMode =
            this.videoEngine.productionMode() === 'movie' ||
            this.videoEngine.productionMode() === 'music';
          deliverable = await this.ffmpegExport.transcodeToMp4(blob, {
            // A delivery master keeps more of the captured detail than a
            // social cut; the capture bitrate already bounded the source.
            crf: masterMode ? 18 : 20,
            preset: masterMode ? 'fast' : 'veryfast',
            // Hold the captured frames on the exact delivery grid. A slow
            // paint becomes a held frame, not a lower frame rate.
            frameRate: fps,
            // The recorder runs a 250ms tail guard; trim it so queued
            // sections stay exactly contiguous when they are joined.
            trimSeconds: seconds,
            onProgress: (p) =>
              this.exportProgress.set(Math.min(99, 50 + Math.round(p * 49))),
          });
          transcoded = true;
        } catch (error: any) {
          this.logger.error('FFmpeg MP4 transcode failed, keeping capture', error);
        }
      }
      this.exportProgress.set(100);
      // Name the file for the container of the bytes actually delivered: a
      // `.webm` extension on MP4 bytes (or vice versa) makes the download
      // unopenable outside the browser.
      const extension = transcoded
        ? 'mp4'
        : this.extensionForMime(session.mimeType || blob.type, 'webm');
      const fileName = fileNameHint
        ? `${fileNameHint}.${extension}`
        : `smuve_${this.videoEngine.productionMode()}_${this.activePreset().id}_${Date.now()}.${extension}`;
      this.lastExportFileName.set(fileName);
      this.exportService.downloadBlob(deliverable, fileName);
      // Never hide a render that could not supply every slot. The MP4 path
      // holds the missing frames on the delivery grid; the WebM fast path
      // keeps the capture's own cadence, so say which file the operator has.
      const slowCapture =
        renderedFrames > 0 && renderedFrames < framePlan.totalFrames
          ? ` CAPTURE SUPPLIED ${renderedFrames}/${framePlan.totalFrames} FRAMES; ` +
            (transcoded
              ? `THE ${fps}FPS MASTER HOLDS EACH FRAME TO KEEP DELIVERY TIMING.`
              : 'THE WEBM CAPTURE KEPT THE RENDERED CADENCE.')
          : '';
      this.aiFeedback.set(
        (transcoded
          ? `VIDEO EXPORT COMPLETE - ${width}x${height} ${fps}FPS MP4/H.264 MASTER IS READY FOR DEPLOYMENT.`
          : wantsMp4
            ? `VIDEO EXPORT COMPLETE - ${width}x${height} ${fps}FPS ${extension.toUpperCase()} MASTER IS READY FOR DEPLOYMENT. MP4 ENCODER UNAVAILABLE, KEPT THE ORIGINAL CAPTURE.`
            : `VIDEO EXPORT COMPLETE - ${width}x${height} ${fps}FPS WEBM MASTER IS READY. FAST CODEC SELECTED; TRANSCODE OUTSIDE THE BROWSER IF YOU NEED MP4.`) +
        slowCapture
      );
      return true;
    } catch (error: any) {
      clearTimeout(stopTimer);
      this.exportProgress.set(0);
      this.logger.error('Video export failed', error);
      this.aiFeedback.set(
        'VIDEO EXPORT FAILED. TRY A SHORTER CAPTURE WINDOW.'
      );
      return false;
    } finally {
      this.releaseExportCanvas();
      this.exportAbort = null;
      this.exportCancelRequested.set(false);
      this.isExporting.set(false);
    }
  }

  /**
   * Paint and encode every delivery slot once, with exact timestamps.
   *
   * Audio still has to be recorded in real time, because the Studio's master is
   * a Web Audio graph rather than a buffer. It runs first, then the timeline is
   * stepped frame by frame with the transport paused. A slow CGI frame adds
   * render time; it no longer removes a frame from the master.
   */
  private async runFrameLockedRange(
    start: number,
    seconds: number,
    fileNameHint: string | undefined,
    master: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D },
    width: number,
    height: number,
    fps: number,
    framePlan: FrameLockPlan,
    wantsMp4: boolean,
  ): Promise<boolean> {
    this.isExporting.set(true);
    this.exportProgress.set(0);
    this.aiFeedback.set(
      `FRAME-LOCKING ${framePlan.totalFrames} FRAMES AT ${width}x${height} ${fps}FPS FROM ${this.formatClock(
        start
      )}. EACH SLOT IS RENDERED BEFORE IT IS ENCODED.`
    );

    const wasPlaying = this.videoEngine.isPlaying();
    let encoder: FrameLockedVideoEncoder | null = null;
    let audioSession: {
      stop: () => void;
      result: Promise<Blob>;
    } | null = null;
    let renderedFrames = 0;

    try {
      this.videoEngine.pause();
      this.videoEngine.seek(start);

      // Real-time audio pass. It is trimmed to the requested window during
      // muxing, so the tail guard cannot lengthen the delivery master.
      let audioBlob: Blob | null = null;
      let audioTrack: WebmOpusAudio | null = null;
      this.exportService.setClipAudioLevel(1);
      audioSession = await this.exportService.startAudioExport();
      if (audioSession) {
        this.videoEngine.play();
        // Wait in slices so CANCEL does not have to sit through a two-minute
        // audio pass before the export lets go.
        const audioWaitMs = seconds * 1000 + EXPORT_TAIL_GUARD_MS;
        for (let waited = 0; waited < audioWaitMs; waited += 100) {
          if (
            this.exportCancelRequested() ||
            this.exportPausedForHidden
          ) {
            break;
          }
          await this.waitMs(Math.min(100, audioWaitMs - waited));
        }
        audioSession.stop();
        this.videoEngine.pause();
        audioBlob = await audioSession.result;
        if (!audioBlob || audioBlob.size === 0) {
          audioBlob = null;
        } else {
          audioTrack = extractWebmOpus(await audioBlob.arrayBuffer());
        }
      }
      this.exportService.setClipAudioLevel(0);
      if (this.exportPausedForHidden) {
        this.exportProgress.set(0);
        return false;
      }

      this.aiFeedback.set(
        `AUDIO CAPTURED - RENDERING ${framePlan.totalFrames} FRAME-LOCKED SLOTS. THE TAB MAY TAKE AS LONG AS THE CGI NEEDS.`
      );
      encoder = await createFrameLockedVideoEncoder({
        width,
        height,
        fps,
        durationSeconds: seconds,
        bitrate: this.exportBitrate(),
        audio: audioTrack,
      });

      this.videoEngine.pause();
      this.videoEngine.seek(start);
      for (
        let frameIndex = 0;
        frameIndex < framePlan.totalFrames;
        frameIndex++
      ) {
        if (
          this.exportCancelRequested() ||
          this.exportPausedForHidden
        ) {
          break;
        }
        await this.prepareFrameForExport(
          start + frameTimeSeconds(framePlan, frameIndex)
        );
        this.paintFrame(master.canvas, master.ctx, true);
        await encoder.encode(master.canvas, frameIndex);
        renderedFrames = frameIndex + 1;
        this.exportProgress.set(
          Math.min(
            90,
            Math.round((renderedFrames / framePlan.totalFrames) * 90)
          )
        );
        // Yield between frames so the progress readout and the tab's own
        // events are not starved by a long 4K loop.
        if ((frameIndex & 1) === 0) await this.waitMs(0);
      }

      if (this.exportPausedForHidden) {
        encoder.close();
        encoder = null;
        this.exportProgress.set(0);
        this.aiFeedback.set(this.hiddenPauseFeedback());
        return false;
      }

      if (this.exportCancelRequested()) {
        encoder.close();
        encoder = null;
        this.exportProgress.set(0);
        this.aiFeedback.set('EXPORT CANCELLED — NOTHING WAS DOWNLOADED.');
        return false;
      }

      const encoded = await encoder.finish();
      encoder = null;
      this.exportProgress.set(92);

      let deliverable = encoded.blob;
      let extension = 'webm';
      let muxed = false;
      const embeddedAudio = !!audioTrack;
      const needsMux = wantsMp4 || (!embeddedAudio && !!audioBlob);
      if (needsMux && this.ffmpegExport) {
        try {
          this.aiFeedback.set(
            `VIDEO FRAMES LOCKED - MUXING ${
              audioBlob ? 'AUDIO AND ' : ''
            }${wantsMp4 ? 'H.264 MP4' : 'WEBM'}. STAND BY.`
          );
          const masterMode =
            this.videoEngine.productionMode() === 'movie' ||
            this.videoEngine.productionMode() === 'music';
          deliverable = await this.ffmpegExport.muxFrameLocked(
            encoded.blob,
            embeddedAudio ? null : audioBlob,
            {
              container: wantsMp4 ? 'mp4' : 'webm',
              audioFromVideo: embeddedAudio,
              frameRate: fps,
              trimSeconds: seconds,
              crf: masterMode ? 18 : 20,
              preset: masterMode ? 'fast' : 'veryfast',
              onProgress: (progress) =>
                this.exportProgress.set(
                  Math.min(99, 92 + Math.round(progress * 7))
                ),
            }
          );
          muxed = true;
          extension = wantsMp4 ? 'mp4' : 'webm';
        } catch (error: any) {
          this.logger.error(
            'Frame-locked mux failed, keeping the video-only master',
            error
          );
        }
      }

      this.exportProgress.set(100);
      const fileName = fileNameHint
        ? `${fileNameHint}.${extension}`
        : `smuve_${this.videoEngine.productionMode()}_${this.activePreset().id}_${Date.now()}.${extension}`;
      this.lastExportFileName.set(fileName);
      this.exportService.downloadBlob(deliverable, fileName);

      const containerLabel = muxed && wantsMp4
        ? 'MP4/H.264'
        : `WEBM/${encoded.codec}`;
      // A WebM delivery already carries its Opus track when the direct mux
      // succeeded; only an MP4 transcode (or a direct-mux failure) needs the
      // FFmpeg result to decide whether the file is silent.
      const audioInDeliverable = muxed || (extension === 'webm' && embeddedAudio);
      const audioNote = audioBlob
        ? audioInDeliverable
          ? ' AUDIO MUXED.'
          : ' AUDIO COULD NOT BE MUXED; THIS FILE IS SILENT.'
        : ' NO AUDIO TRACK WAS AVAILABLE.';
      const mp4Note =
        wantsMp4 && !muxed
          ? ' MP4 MUX UNAVAILABLE; KEPT THE FRAME-LOCKED WEBM. TRY A BROWSER WITH FFMPEG SUPPORT.'
          : '';
      this.aiFeedback.set(
        `FRAME-LOCKED EXPORT COMPLETE - ${renderedFrames}/${framePlan.totalFrames} EXACT FRAMES AT ${width}x${height} ${fps}FPS ${containerLabel}.${audioNote}${mp4Note}`
      );
      return true;
    } catch (error: any) {
      this.exportProgress.set(0);
      this.logger.error('Frame-locked video export failed', error);
      this.aiFeedback.set(
        error?.message
          ? `FRAME-LOCKED EXPORT FAILED: ${String(error.message).toUpperCase()}`
          : 'FRAME-LOCKED EXPORT FAILED. TRY A SHORTER RANGE OR A LOWER RESOLUTION.'
      );
      return false;
    } finally {
      encoder?.close();
      if (audioSession) {
        try {
          audioSession.stop();
        } catch {
          /* already stopped */
        }
      }
      this.exportService.setClipAudioLevel(0);
      this.videoEngine.pause();
      this.videoEngine.seek(start);
      if (wasPlaying) this.videoEngine.play();
      this.releaseExportCanvas();
      this.exportAbort = null;
      this.exportCancelRequested.set(false);
      this.isExporting.set(false);
    }
  }

  /**
   * Paint every slot once and hand it to the transparent muxer at its exact
   * timestamp. Audio is still captured in real time first because the Studio
   * master is a Web Audio graph; it is decoded and muxed into the same WebM,
   * so a transparent delivery is not silent.
   */
  private async runAlphaFrameLockedRange(
    start: number,
    seconds: number,
    fileNameHint: string | undefined,
    master: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D },
    width: number,
    height: number,
    fps: number,
    framePlan: FrameLockPlan,
  ): Promise<boolean> {
    this.isExporting.set(true);
    this.exportProgress.set(0);
    this.aiFeedback.set(
      `FRAME-LOCKING ${framePlan.totalFrames} TRANSPARENT FRAMES AT ${width}x${height} ${fps}FPS FROM ${this.formatClock(
        start
      )}. EACH SLOT IS RENDERED BEFORE IT IS ENCODED.`
    );

    const wasPlaying = this.videoEngine.isPlaying();
    let encoder: AlphaVideoEncoder | null = null;
    let audioSession: {
      stop: () => void;
      result: Promise<Blob>;
    } | null = null;
    let audioBlob: Blob | null = null;
    let renderedFrames = 0;

    try {
      this.videoEngine.pause();
      this.videoEngine.seek(start);

      // Real-time audio pass, trimmed by the frame plan when the muxer writes
      // the file. The recording remains the only non-deterministic step.
      this.exportService.setClipAudioLevel(1);
      audioSession = await this.exportService.startAudioExport();
      if (audioSession) {
        this.videoEngine.play();
        const audioWaitMs = seconds * 1000 + EXPORT_TAIL_GUARD_MS;
        for (let waited = 0; waited < audioWaitMs; waited += 100) {
          if (
            this.exportCancelRequested() ||
            this.exportPausedForHidden
          ) {
            break;
          }
          await this.waitMs(Math.min(100, audioWaitMs - waited));
        }
        audioSession.stop();
        this.videoEngine.pause();
        audioBlob = await audioSession.result;
        if (!audioBlob || audioBlob.size === 0) audioBlob = null;
      }
      this.exportService.setClipAudioLevel(0);
      if (this.exportPausedForHidden) {
        this.exportProgress.set(0);
        return false;
      }
      const audioBuffer = audioBlob
        ? await this.exportService.decodeAudioBlob(audioBlob)
        : null;

      this.aiFeedback.set(
        `AUDIO CAPTURED - RENDERING ${framePlan.totalFrames} ALPHA SLOTS. THE TAB MAY TAKE AS LONG AS THE CGI NEEDS.`
      );
      encoder = await createAlphaVideoEncoder({
        canvas: master.canvas,
        width,
        height,
        fps,
        durationSeconds: seconds,
        bitrate: this.exportBitrate(),
        audio: audioBuffer,
      });

      this.videoEngine.pause();
      this.videoEngine.seek(start);
      for (
        let frameIndex = 0;
        frameIndex < framePlan.totalFrames;
        frameIndex++
      ) {
        if (
          this.exportCancelRequested() ||
          this.exportPausedForHidden
        ) {
          break;
        }
        await this.prepareFrameForExport(
          start + frameTimeSeconds(framePlan, frameIndex)
        );
        this.paintFrame(master.canvas, master.ctx, true, true);
        await encoder.encode(frameIndex);
        renderedFrames = frameIndex + 1;
        this.exportProgress.set(
          Math.min(
            90,
            Math.round((renderedFrames / framePlan.totalFrames) * 90)
          )
        );
        if ((frameIndex & 1) === 0) await this.waitMs(0);
      }

      if (this.exportPausedForHidden) {
        encoder.close();
        encoder = null;
        this.exportProgress.set(0);
        this.aiFeedback.set(this.hiddenPauseFeedback());
        return false;
      }

      if (this.exportCancelRequested()) {
        encoder.close();
        encoder = null;
        this.exportProgress.set(0);
        this.aiFeedback.set('EXPORT CANCELLED — NOTHING WAS DOWNLOADED.');
        return false;
      }

      const encoded = await encoder.finish();
      encoder = null;
      this.exportProgress.set(100);
      const fileName = fileNameHint
        ? `${fileNameHint}.webm`
        : `smuve_${this.videoEngine.productionMode()}_${this.activePreset().id}_${Date.now()}_alpha.webm`;
      this.lastExportFileName.set(fileName);
      this.exportService.downloadBlob(encoded.blob, fileName);

      const audioNote = encoded.audioMuxed
        ? ' AUDIO MUXED.'
        : audioBlob
          ? ' AUDIO COULD NOT BE MUXED; THIS FILE IS SILENT.'
          : ' NO AUDIO TRACK WAS AVAILABLE.';
      this.aiFeedback.set(
        `FRAME-LOCKED ALPHA EXPORT COMPLETE - ${renderedFrames}/${framePlan.totalFrames} EXACT FRAMES AT ${width}x${height} ${fps}FPS WEBM/${encoded.codec}.${audioNote}`
      );
      return true;
    } catch (error: any) {
      this.exportProgress.set(0);
      this.logger.error('Frame-locked alpha export failed', error);
      this.aiFeedback.set(
        error?.message
          ? `ALPHA EXPORT FAILED: ${String(error.message).toUpperCase()}`
          : 'ALPHA EXPORT FAILED. TRY A SHORTER RANGE OR A LOWER RESOLUTION.'
      );
      return false;
    } finally {
      encoder?.close();
      if (audioSession) {
        try {
          audioSession.stop();
        } catch {
          /* already stopped */
        }
      }
      this.exportService.setClipAudioLevel(0);
      this.videoEngine.pause();
      this.videoEngine.seek(start);
      if (wasPlaying) this.videoEngine.play();
      this.releaseExportCanvas();
      this.exportAbort = null;
      this.exportCancelRequested.set(false);
      this.isExporting.set(false);
    }
  }

  /**
   * Park the transport on one exact slot and wait for every video decoder to
   * present the requested source frame before the caller paints it.
   */
  private async prepareFrameForExport(time: number): Promise<void> {
    this.videoEngine.pause();
    this.videoEngine.seek(time);
    const activeClips = this.videoEngine.getActiveClips(time);
    await Promise.all(
      activeClips.map(async (clip) => {
        const media = this.resolveMediaElement(clip);
        if (media instanceof HTMLImageElement) {
          await this.waitForImageReady(media);
          return;
        }
        if (!(media instanceof HTMLVideoElement)) return;

        await this.waitForVideoReady(media, 2, 2_500);
        const trimStart = Math.max(0, clip.effects.trimStart || 0);
        const clipLocalTime = Math.max(
          0,
          time - (clip.startTime + trimStart)
        );
        const sourceTime = this.resolveClipSourceTime(clip, clipLocalTime);
        if (sourceTime === null) return;
        const target = this.clampToMediaDuration(media, sourceTime);
        if (
          Math.abs(media.currentTime - target) <= EXACT_SEEK_EPSILON_SECONDS
        ) {
          return;
        }
        if (!media.paused) this.pauseQuietly(media);
        await this.seekVideoAndWait(media, target);
      })
    );
  }

  /** A still must have decoded before drawImage can put it on the frame. */
  private async waitForImageReady(image: HTMLImageElement): Promise<void> {
    if (image.complete && image.naturalWidth > 0) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        image.removeEventListener('load', finish);
        image.removeEventListener('error', finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 2_500);
      image.addEventListener('load', finish, { once: true });
      image.addEventListener('error', finish, { once: true });
    });
  }

  /** Wait until a video has enough decoded data for drawImage. */
  private async waitForVideoReady(
    video: HTMLVideoElement,
    readyState: number,
    timeoutMs: number
  ): Promise<void> {
    if (video.readyState >= readyState) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener('loadeddata', finish);
        video.removeEventListener('canplay', finish);
        video.removeEventListener('error', finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      video.addEventListener('loadeddata', finish, { once: true });
      video.addEventListener('canplay', finish, { once: true });
      video.addEventListener('error', finish, { once: true });
    });
  }

  /** Resolve only when the decoder has presented the requested source frame. */
  private async seekVideoAndWait(
    video: HTMLVideoElement,
    target: number
  ): Promise<void> {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener('seeked', finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 1_500);
      video.addEventListener('seeked', finish, { once: true });
      try {
        video.currentTime = target;
      } catch {
        finish();
      }
    });
  }

  private waitMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  }

  /**
   * Allocate (or resize) the detached master surface for one take, and return
   * the context already tuned for high-quality resampling.
   */
  private ensureExportCanvas(
    width: number,
    height: number
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (typeof document === 'undefined') return null;
    if (!this.exportCanvas) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      this.exportCanvas = canvas;
      this.exportCtx = ctx;
    }
    const canvas = this.exportCanvas;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      // Assigning either dimension resets the context state.
      this.exportCtx = canvas.getContext('2d');
    }
    const ctx = this.exportCtx;
    if (!ctx) return null;
    this.tuneContext(ctx);
    return { canvas, ctx };
  }

  /** Drop the master surface and its pixels once a take is over. */
  private releaseExportCanvas(): void {
    this.exportActive = false;
    this.exportService.setClipAudioLevel(0);
    if (this.exportCanvas) {
      this.exportCanvas.width = 1;
      this.exportCanvas.height = 1;
    }
    this.exportCanvas = null;
    this.exportCtx = null;
  }

  /** File extension that matches the bytes the browser actually produced. */
  private extensionForMime(
    mime: string | null | undefined,
    fallback: string
  ): string {
    const type = (mime || '').toLowerCase();
    if (type.includes('mp4')) return 'mp4';
    if (type.includes('webm')) return 'webm';
    if (type.includes('ogg')) return 'ogg';
    if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';
    if (type.includes('png')) return 'png';
    return fallback;
  }

  /**
   * Ingest a shot picked from the device.
   *
   * A phone gallery is the normal way this module is fed, and Android's file
   * provider hands the WebView a File whose `type` is empty far more often than
   * a desktop drop does (.mov from a camera roll, .3gp from a recorder, anything
   * delivered through content://). Classifying on the suffix when the MIME is
   * missing keeps those takes on the visual lane instead of mislabelling them,
   * and a file that is neither a video nor an image is named back to the
   * operator instead of silently becoming a clip that will never paint.
   */
  async onFileUpload(event: any) {
    const input = event?.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    // Re-arm the picker: without this, choosing the same take twice emits no
    // change event, which on a phone reads exactly like a dead upload control.
    if (input) input.value = '';
    if (!file) return;

    this.sourceQuality.set(null);
    const kind = this.classifyIngest(file);
    if (!kind) {
      this.aiFeedback.set(
        `UNSUPPORTED FILE: ${file.name.toUpperCase()} IS NOT A VIDEO OR IMAGE. PICK A VIDEO FROM YOUR GALLERY OR FILES.`
      );
      return;
    }

    const targetTrackId = kind === 'image' ? 't2' : 't1';
    const clipType: VideoClip['type'] = kind;
    const duration =
      kind === 'image' ? this.stillHold() : this.resolveIngestDuration();

    const url = URL.createObjectURL(file);
    try {
      this.ownedObjectUrls.add(url);
      const clipId = this.videoEngine.addClip(targetTrackId, {
        name: file.name,
        url,
        startTime: this.videoEngine.currentTime(),
        duration,
        offset: 0,
        type: clipType,
        source: 'upload',
        effects: createDefaultEffects({
          bgRemoval: false,
          noiseReduction: false,
          brightness: 1,
          contrast: 1,
          filter: this.selectedFilter(),
          transition: this.selectedTransition(),
          transitionDuration: this.transitionDuration(),
          trimStart: this.resolveTrimAmount(duration),
          trimEnd: this.resolveTrimAmount(duration),
        }),
      });
      this.aiFeedback.set(
        `UPLOAD SUCCESS: ${file.name} mapped into the ${this.activePreset().name} workflow.`
      );
      // The clip is on the timeline already; the measured length replaces the
      // preset fallback as soon as the engine has read the file's header.
      if (kind === 'video') void this.enrichIngestedVideo(clipId, file);
    } catch (error) {
      // Nothing reached the timeline, so the blob must not stay alive.
      this.ownedObjectUrls.delete(url);
      URL.revokeObjectURL(url);
      this.logger.error('Video ingest failed', error);
      this.aiFeedback.set(
        `UPLOAD FAILED: ${file.name.toUpperCase()} COULD NOT BE ADDED. TRY A SMALLER FILE OR ANOTHER TAKE.`
      );
    }
  }

  /**
   * Read everything the engine can tell us about a picked take.
   *
   * Sequential on purpose: metadata and poster each open the file in their own
   * <video>, and a phone should not be asked to decode two at once.
   */
  private async enrichIngestedVideo(clipId: string, file: File): Promise<void> {
    await this.adoptMeasuredDuration(clipId, file);
    await this.captureClipPoster(clipId, file);
  }

  /** Put a captured frame on the clip so the lane reads as footage, not bars. */
  private async captureClipPoster(clipId: string, file: File): Promise<void> {
    const poster = await this.cinemaEngine.capturePoster(file);
    if (!poster) return;

    // The clip may have been deleted while the frame was decoding; a poster
    // with no clip would keep its blob alive for the rest of the session.
    if (!this.videoEngine.findClip(clipId)) {
      URL.revokeObjectURL(poster.url);
      return;
    }

    // A re-read of the same take replaces the entry; the replaced URL would
    // otherwise stay pinned by the "revoke on destroy" set until the lab closes.
    const previous = this.clipPosters().get(clipId);
    if (previous && previous !== poster.url) {
      this.ownedObjectUrls.delete(previous);
      URL.revokeObjectURL(previous);
    }

    this.ownedObjectUrls.add(poster.url);
    this.clipPosters.update((posters) => {
      const next = new Map(posters);
      next.set(clipId, poster.url);
      return next;
    });
  }

  /**
   * Replace a freshly ingested clip's preset length with the take's real one.
   *
   * A phone video is as long as it is; laying eight seconds of a two-minute
   * take on the timeline taught the operator to distrust the import. The trim
   * amounts are resolved against the measured length at the same time so the
   * clip's fades stay proportional.
   */
  private async adoptMeasuredDuration(
    clipId: string,
    file: File
  ): Promise<void> {
    const metadata = await this.cinemaEngine.measureVideo(file);
    if (!metadata) return;

    const clip = this.videoEngine.findClip(clipId);
    if (!clip) return;

    const assessment = assessSource(metadata);
    this.sourceQuality.set(assessment);

    const duration = Math.max(
      MIN_ACTIVE_CLIP_DURATION,
      Math.min(metadata.duration, this.videoEngine.duration())
    );
    this.videoEngine.updateClip(clipId, {
      duration,
      effects: {
        ...clip.effects,
        trimStart: this.resolveTrimAmount(duration),
        trimEnd: this.resolveTrimAmount(duration),
      },
    });
    this.aiFeedback.set(
      `UPLOAD SUCCESS: ${file.name} · ${this.formatSeconds(duration)} · ${metadata.width}×${metadata.height} · ${assessment.tier.toUpperCase()} SOURCE mapped into the ${this.activePreset().name} workflow.`
    );
  }

  /** Resolve a picked file to the lane it belongs on: MIME first, then suffix. */
  private classifyIngest(file: File): 'video' | 'image' | null {
    const mime = (file.type || '').toLowerCase();
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('image/')) return 'image';

    const suffix = (file.name || '').split('.').pop()?.toLowerCase() ?? '';
    if (INGEST_VIDEO_SUFFIXES.includes(suffix)) return 'video';
    if (INGEST_IMAGE_SUFFIXES.includes(suffix)) return 'image';
    return null;
  }

  // ── Audio overlay (music / voice bed from the device) ──────────────────

  /** The bed fader's position in percent, for the template. */
  audioOverlayPercent(): number {
    return Math.round(this.videoEngine.audioOverlayVolume() * 100);
  }

  async onAudioOverlayUpload(event: any) {
    const input = event?.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (input) input.value = '';
    if (!file) return;

    this.audioOverlayError.set('');
    try {
      const overlay = await this.videoEngine.loadAudioOverlay(file);
      this.aiFeedback.set(
        `AUDIO OVERLAY: ${overlay.name.toUpperCase()} IS BEDDED UNDER THE CUT.`
      );
    } catch (error) {
      this.logger.error('Audio overlay failed to decode', error);
      this.audioOverlayError.set(
        `Could not read ${file.name}. Use a WAV, MP3, M4A or OGG file.`
      );
      this.aiFeedback.set(
        'AUDIO OVERLAY FAILED. CONVERT THE FILE TO WAV, MP3 OR M4A AND TRY AGAIN.'
      );
    }
  }

  setAudioOverlayLevel(percent: number | string) {
    this.videoEngine.setAudioOverlayVolume(Number(percent) / 100);
  }

  toggleAudioOverlayLoop() {
    this.videoEngine.setAudioOverlayLoop(!this.videoEngine.audioOverlayLoop());
  }

  removeAudioOverlay() {
    this.videoEngine.clearAudioOverlay();
    this.audioOverlayError.set('');
    this.aiFeedback.set('AUDIO OVERLAY CLEARED. THE CUT PLAYS ON ITS OWN SCORE.');
  }

  // ── Camera uplink (live capture into the timeline) ─────────────────────

  /**
   * Open or close the camera uplink. Failures are surfaced verbatim — a camera
   * that cannot start is a state worth naming, not a silent no-op.
   */
  async toggleCamera(): Promise<void> {
    if (this.camera.isLive()) {
      this.camera.stop();
      this.aiFeedback.set('CAMERA UPLINK CLOSED. DEVICE RELEASED.');
      return;
    }

    this.aiFeedback.set('REQUESTING CAMERA ACCESS...');
    const started = await this.camera.start();
    this.aiFeedback.set(
      started
        ? `CAMERA LIVE: ${this.camera.deviceName().toUpperCase()}. ${this.camera.statusDetail()}`
        : (this.camera.lastError() ?? 'CAMERA COULD NOT START.').toUpperCase()
    );
  }

  /** True on short viewports such as landscape phones. */
  private isShortMonitorViewport(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-height: 560px)').matches
    );
  }

  /**
   * Fit the monitor card to the routed scroller strip for the active surface.
   *
   * A short viewport (landscape phone) caps the card and puts its top edge at
   * the top of the strip. On a tall viewport a card taller than the strip is
   * capped to the strip and top-aligned; a card that fits is revealed whole
   * with the least scroll, so a monitor head or tab row already in view stays
   * visible. `alignWhenTall` keeps a live camera, a switch from a live camera
   * to PROGRAM, and a resize or rotation from stranding the monitor; an
   * ordinary PROGRAM tab switch on a tall viewport leaves the page scroll
   * alone.
   */
  private revealMonitorFit(
    surface: 'camera' | 'program',
    alignWhenTall = surface === 'camera'
  ): void {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function' ||
      typeof window.requestAnimationFrame !== 'function'
    ) {
      return;
    }
    window.requestAnimationFrame(() => {
      const active =
        surface === 'camera'
          ? this.showCameraSurface() && this.camera.isLive()
          : this.showProgramSurface();
      if (!active) return;
      const card = this.stageSurface?.nativeElement;
      const scroller = card?.closest('.route-anim-host') as HTMLElement | null;
      if (!card || !scroller) return;
      this.observeMonitorStrip(scroller);
      // Measure without the inline cap so a tall card that already fits the
      // strip (portrait phone, wide feed) keeps its natural height.
      card.style.removeProperty('max-height');
      const shortViewport = this.isShortMonitorViewport();
      if (!shortViewport && !alignWhenTall) return;
      const strip = scroller.clientHeight;
      if (strip <= 0) return;
      const naturalHeight = card.getBoundingClientRect().height;
      const cap = shortViewport
        ? Math.min(Math.floor(window.innerHeight * 0.42), strip)
        : strip;
      if ((shortViewport || naturalHeight > strip + 1) && cap > 0) {
        card.style.maxHeight = `${cap}px`;
        this.alignMonitorTop(card, scroller);
        return;
      }
      this.revealMonitorCard(card, scroller);
    });
  }

  /**
   * Scroll the least amount that puts a card shorter than the strip fully
   * inside it. A card that already fits stays where it is, so the monitor head
   * and its tabs remain reachable above it.
   */
  private revealMonitorCard(card: HTMLElement, scroller: HTMLElement): void {
    const strip = scroller.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    let delta = 0;
    if (rect.bottom > strip.bottom) {
      delta = rect.bottom - strip.bottom;
      // If the card turns out taller than the strip, keep its top edge inside
      // the strip instead of scrolling the top above it.
      if (rect.top - delta < strip.top) delta = rect.top - strip.top;
    } else if (rect.top < strip.top) {
      delta = rect.top - strip.top;
    }
    if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
  }

  /** Put the monitor's top edge at the top of the routed scroller strip. */
  private alignMonitorTop(card: HTMLElement, scroller: HTMLElement): void {
    const delta =
      card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
  }

  /**
   * The routed scroller animates its height on rotation, so a single frame
   * after a resize can still read the old strip. Watch the scroller itself and
   * fit again whenever its box settles to a new size.
   */
  private observeMonitorStrip(scroller: HTMLElement): void {
    if (typeof ResizeObserver === 'undefined') return;
    if (this.monitorStripObserver && this.monitorStripScroller === scroller) {
      return;
    }
    this.disconnectMonitorStripObserver();
    let lastSize = `${scroller.clientWidth}x${scroller.clientHeight}`;
    const observer = new ResizeObserver(() => {
      const size = `${scroller.clientWidth}x${scroller.clientHeight}`;
      if (size === lastSize) return;
      lastSize = size;
      if (this.showCameraSurface() && this.camera.isLive()) {
        this.revealMonitorFit('camera');
      } else if (this.showProgramSurface()) {
        this.revealMonitorFit('program', true);
      }
    });
    observer.observe(scroller);
    this.monitorStripObserver = observer;
    this.monitorStripScroller = scroller;
  }

  private disconnectMonitorStripObserver(): void {
    this.monitorStripObserver?.disconnect();
    this.monitorStripObserver = null;
    this.monitorStripScroller = null;
  }

  /** Drop the inline height cap that a monitor fit applied. */
  private clearMonitorFit(): void {
    this.stageSurface?.nativeElement.style.removeProperty('max-height');
  }

  /**
   * Share a screen or window as the capture source. Screen captures land in the
   * same lanes as camera media but are never mirrored (a flipped screen share
   * would be unreadable).
   */
  async captureScreen(): Promise<void> {
    if (this.camera.isLive() && this.camera.sourceType() === 'screen') {
      this.camera.stop();
      this.aiFeedback.set('SCREEN SHARE STOPPED. DISPLAY RELEASED.');
      return;
    }

    this.aiFeedback.set('REQUESTING SCREEN SHARE...');
    const started = await this.camera.startScreenShare();
    this.aiFeedback.set(
      started
        ? 'SCREEN LIVE: DISPLAY FEED ROUTED INTO THE CINEMA PREVIEW.'
        : (this.camera.lastError() ?? 'SCREEN CAPTURE COULD NOT START.').toUpperCase()
    );
  }

  async selectCameraDevice(deviceId: string): Promise<void> {
    if (!this.camera.canSwitchDevice()) {
      this.aiFeedback.set(
        'FINISH THE CURRENT CAMERA TAKE BEFORE SWITCHING INPUTS.'
      );
      return;
    }
    const switched = await this.camera.setDevice(deviceId);
    if (!switched) return;
    this.aiFeedback.set(
      `CAMERA INPUT: ${this.camera.deviceName().toUpperCase()}.`
    );
  }

  async switchCameraFacing(): Promise<void> {
    if (!this.camera.canSwitchDevice()) {
      this.aiFeedback.set(
        'FINISH THE CURRENT CAMERA TAKE BEFORE FLIPPING SENSORS.'
      );
      return;
    }
    await this.camera.switchFacing();
    this.aiFeedback.set(
      `CAMERA SENSOR: ${this.camera.facingMode() === 'user' ? 'FRONT' : 'REAR'}.`
    );
  }

  toggleCameraMirror(): void {
    this.camera.mirrored.update((value) => !value);
    this.aiFeedback.set(
      `CAMERA MIRROR ${this.camera.mirrored() ? 'ON (SELFIE VIEW)' : 'OFF (AS-RECORDED)'}.`
    );
  }

  /** Freeze the current camera frame into the overlays lane as a still clip. */
  captureCameraFrame(): void {
    if (!this.camera.isLive()) {
      this.aiFeedback.set('START THE CAMERA BEFORE CAPTURING A FRAME.');
      return;
    }

    const dataUrl = this.camera.captureFrame(this.cameraFeed?.nativeElement, {
      maxWidth: this.resolveStillMaxWidth(),
    });
    if (!dataUrl) {
      this.aiFeedback.set(
        'NO CAMERA FRAME YET — WAIT FOR THE LIVE FEED TO WARM UP AND RETRY.'
      );
      return;
    }

    this.cameraTakeCount.update((count) => count + 1);
    const isScreenShare = this.camera.sourceType() === 'screen';
    const stillName = `${isScreenShare ? 'Screen' : 'Camera'} Frame ${this.cameraTakeCount()}`;
    const duration = this.resolveIngestDuration();
    this.videoEngine.addClip('t2', {
      name: stillName,
      url: dataUrl,
      startTime: this.videoEngine.currentTime(),
      duration,
      offset: 0,
      type: 'image',
      source: isScreenShare ? 'screen' : 'camera',
      effects: createDefaultEffects({
        bgRemoval: false,
        noiseReduction: false,
        brightness: 1,
        contrast: 1,
        filter: this.selectedFilter(),
        transition: this.selectedTransition(),
        transitionDuration: this.transitionDuration(),
        trimStart: this.resolveTrimAmount(duration),
        trimEnd: this.resolveTrimAmount(duration),
      }),
    });
    this.aiFeedback.set(
      `${stillName.toUpperCase()} CUT INTO THE OVERLAYS LANE (${duration}s).`
    );
  }

  /** Start or finish a camera take, landing the recording in the visuals lane. */
  async toggleCameraTake(): Promise<void> {
    if (this.camera.isRecording()) {
      const blob = await this.camera.stopRecording();
      // The stopwatch signal is whole seconds (it ticks once a second), so a
      // 3.7s take laid 4s of clip — longer than the file it plays, which froze
      // on the last frame before the next shot. The service records the exact
      // wall-clock length of the take; use that.
      const recordedSeconds = Math.max(
        MIN_ACTIVE_CLIP_DURATION,
        this.camera.recordingDurationSeconds()
      );
      if (!blob) {
        this.aiFeedback.set(
          'CAMERA TAKE DISCARDED — NO RECORDABLE FRAMES LANDED.'
        );
        return;
      }

      const url = URL.createObjectURL(blob);
      this.ownedObjectUrls.add(url);
      this.cameraTakeCount.update((count) => count + 1);
      const takeName = `Camera Take ${this.cameraTakeCount()}`;
      this.takeFileNames.set(
        url,
        takeName.replace(/[^a-zA-Z0-9._-]+/g, '_') +
          '.' +
          this.extensionForMime(blob.type, 'webm')
      );
      this.videoEngine.addClip('t1', {
        name: takeName,
        url,
        startTime: this.videoEngine.currentTime(),
        duration: recordedSeconds,
        offset: 0,
        type: 'video',
        source: this.camera.sourceType() === 'screen' ? 'screen' : 'camera',
        effects: createDefaultEffects({
          bgRemoval: false,
          noiseReduction: false,
          brightness: 1,
          contrast: 1,
          filter: this.selectedFilter(),
          transition: this.selectedTransition(),
          transitionDuration: this.transitionDuration(),
          trimStart: this.resolveTrimAmount(recordedSeconds),
          trimEnd: this.resolveTrimAmount(recordedSeconds),
        }),
      });
      this.aiFeedback.set(
        `${takeName.toUpperCase()} RECORDED (${this.formatSeconds(recordedSeconds)}) INTO THE VISUALS LANE.`
      );
      return;
    }

    if (this.camera.startRecording()) {
      this.aiFeedback.set(
        'CAMERA TAKE ROLLING. HIT STOP TO CUT IT INTO THE TIMELINE.'
      );
    } else {
      this.aiFeedback.set(
        (this.camera.lastError() ?? 'CAMERA TAKE COULD NOT START.').toUpperCase()
      );
    }
  }

  /** Switch the effect family and clear the previous family's recipe. */
  selectAiVfxStyle(style: AiVfxStyle): void {
    this.aiVfxStyle.set(style);
    this.aiVfxRecipe.set(null);
    this.aiVfxStatus.set(null);
    this.aiVfxPresetHint.set(null);
  }

  /** Load one shelf look — the offline path when the provider is unavailable. */
  applyAiVfxPreset(presetId: string): void {
    const preset = presetById(presetId);
    if (!preset) return;
    this.showAiVfxPresetHint(preset);
    this.aiVfxStyle.set(preset.style);
    this.aiVfxRecipe.set({
      ...preset.recipe,
      passes: preset.recipe.passes.map((pass) => ({
        ...pass,
        palette: pass.palette ? [...pass.palette] : undefined,
      })),
      origin: 'preset',
    });
    this.aiVfxStatus.set(
      `${preset.name.toUpperCase()} LOADED - APPLY IT TO THE SELECTED CLIP OR THE WHOLE CUT.`
    );
  }

  /**
   * Ask the director for a recipe. The answer is parsed into the pass
   * catalogue; a provider outage or a prose answer falls back to the
   * same-family shelf look, so the control always produces a real effect.
   */
  async generateAiVfx(): Promise<void> {
    if (this.aiVfxBusy()) return;
    this.aiVfxBusy.set(true);
    const style = this.aiVfxStyle();
    const brief = this.aiVfxBrief().trim();
    try {
      const answer = await this.aiService.getAIResponse(
        buildAiVfxPrompt(
          brief,
          style,
          this.videoEngine.productionMode(),
          this.videoEngine.bpm()
        )
      );
      const recipe = parseAiVfxRecipe(answer, style, brief);
      this.aiVfxRecipe.set(recipe);
      this.aiVfxStatus.set(
        recipe.origin === 'ai'
          ? `AI BUILT "${recipe.name.toUpperCase()}" - ${recipe.passes.length} PASSES READY. APPLY TO A CLIP.`
          : `PROVIDER OUT OF REACH - LOADED THE LOCAL "${recipe.name.toUpperCase()}" RECIPE.`
      );
    } catch (error: any) {
      this.logger.error('AI VFX generation error:', error);
      const fallback = presetRecipe(style, brief);
      this.aiVfxRecipe.set(fallback);
      this.aiVfxStatus.set(
        `AI DIRECTION FAILED - LOADED THE LOCAL "${fallback.name.toUpperCase()}" RECIPE.`
      );
    } finally {
      this.aiVfxBusy.set(false);
    }
  }

  /** Bake the current recipe onto the selected clip. */
  applyAiVfxToSelected(): void {
    const clip = this.selectedClip();
    const recipe = this.aiVfxRecipe();
    if (!clip) {
      this.aiVfxStatus.set('SELECT A CLIP FIRST - THE EFFECT BAKES ONTO ONE SHOT.');
      return;
    }
    if (!recipe) {
      this.aiVfxStatus.set('PICK A SHELF LOOK OR GENERATE A RECIPE FIRST.');
      return;
    }
    const settings: AiVfxSettings = {
      enabled: true,
      intensity: this.aiVfxIntensity(),
      recipe,
    };
    if (!this.videoEngine.setClipAiVfx(clip.id, copyAiVfxSettings(settings))) {
      this.aiVfxStatus.set('THE CLIP NO LONGER EXISTS - SELECT ANOTHER SHOT.');
      return;
    }
    this.aiVfxStatus.set(
      `AI VFX APPLIED TO ${clip.name.toUpperCase()} AT ${Math.round(
        this.aiVfxIntensity() * 100
      )}%.`
    );
  }

  /** Bake the current recipe across every clip on the timeline. */
  applyAiVfxToAll(): void {
    const recipe = this.aiVfxRecipe();
    if (!recipe) {
      this.aiVfxStatus.set('PICK A SHELF LOOK OR GENERATE A RECIPE FIRST.');
      return;
    }
    const count = this.videoEngine.applyAiVfxToAllClips({
      enabled: true,
      intensity: this.aiVfxIntensity(),
      recipe,
    });
    this.aiVfxStatus.set(
      count
        ? `${recipe.name.toUpperCase()} APPLIED TO ${count} CLIP${count === 1 ? '' : 'S'}.`
        : 'NO CLIPS TO APPLY THE EFFECT TO YET.'
    );
  }

  /** Remove the effect from the selected clip. */
  clearAiVfxFromSelected(): void {
    const clip = this.selectedClip();
    if (!clip) {
      this.aiVfxStatus.set('SELECT A CLIP FIRST.');
      return;
    }
    this.videoEngine.setClipAiVfx(clip.id, null);
    this.aiVfxStatus.set(`AI VFX CLEARED FROM ${clip.name.toUpperCase()}.`);
  }

  /**
   * Director: assign a beat-locked effect look to every section of the cut.
   * The brief and the shot list decide the structure; the family comes from
   * the Neural Assets shelf unless the brief names a different one.
   */
  async directSectionVfx(): Promise<void> {
    if (this.director.isPlanningVfx()) return;
    await this.director.directSectionVfx({
      brief: this.director.brief() || this.aiVfxBrief(),
      mode: this.videoEngine.productionMode(),
      bpm: this.videoEngine.bpm(),
      durationSeconds: this.videoEngine.duration(),
      existingClipCount: this.clipCount(),
      style: this.aiVfxStyle(),
    });
    this.aiFeedback.set(this.director.sectionVfxNote().toUpperCase());
  }

  /** Bake the director's section plan onto the timeline. */
  applySectionVfxToTimeline(): void {
    const plan = this.director.sectionVfxPlan();
    if (!plan?.sections.length) {
      this.aiFeedback.set('DIRECT THE SECTION EFFECTS FIRST.');
      return;
    }
    const count = this.videoEngine.applyAiVfxSectionPlan(plan.sections);
    this.aiFeedback.set(
      count
        ? `${plan.sections.length} SECTION LOOKS LOCKED TO ${count} CLIP${
            count === 1 ? '' : 'S'
          }.`
        : 'NO CLIPS TO SCORE YET — STAGE FOOTAGE ON THE TIMELINE FIRST.'
    );
  }

  clearSectionVfxPlan(): void {
    this.director.clearSectionVfxPlan();
    this.aiFeedback.set('SECTION EFFECTS CLEARED.');
  }

  /** Readable pass label for the recipe chips in the panel. */
  aiVfxPassLabel(id: string): string {
    return AI_VFX_PASSES.find((pass) => pass.id === id)?.label ?? id;
  }

  /** What the bursts are locked to, for the panel. */
  aiVfxBeatLockLabel(): string {
    const map = this.videoEngine.audioTransients?.();
    if (!map || !map.hits.length) {
      return 'tempo pulse — import a music bed to lock to its beats';
    }
    return `${map.hits.length} transients from the music bed`;
  }

  async generateImage(retryPrompt?: string) {
    // One take at a time: a second click while the provider is working would
    // spawn a duplicate clip for the same prompt.
    if (this.isGenerating()) return;
    const prompt = this.imagePrompt().trim();
    // Nothing on a cold surface sets the prompt, so the old silent `return`
    // made the Synthesize control read as dead. Say what is missing instead.
    if (!prompt && !retryPrompt) {
      this.aiFeedback.set(
        'DESCRIBE THE CONCEPT FIRST - TYPE A PROMPT OR PICK A LOOK, THEN SYNTHESIZE.'
      );
      return;
    }
    this.isGenerating.set(true);
    const fullPrompt =
      retryPrompt ?? `Tech-noir aesthetic for ${this.activePreset().target}, ${prompt}`;
    try {
      const url = await this.aiService.generateImage(fullPrompt);
      void this.refreshQuota();
      this.generatedImageUrl.set(url);
      this.failedImagePrompt.set(null);
      const aiClipDuration =
        this.videoEngine.productionMode() === 'movie'
          ? AI_CLIP_DURATION_MOVIE
          : AI_CLIP_DURATION_OTHER;
      this.videoEngine.addClip('t2', {
        name: 'AI Concept Overlay',
        url: url,
        startTime: this.videoEngine.currentTime(),
        duration: aiClipDuration,
        offset: 0,
        type: 'image',
        source: 'ai',
        effects: createDefaultEffects({
          bgRemoval: false,
          noiseReduction: false,
          brightness: 1,
          contrast: 1,
          filter: this.selectedFilter(),
          transition: this.selectedTransition(),
          transitionDuration: this.transitionDuration(),
          trimStart: this.resolveTrimAmount(aiClipDuration),
          trimEnd: this.resolveTrimAmount(aiClipDuration),
        }),
      });
    } catch (error: any) {
      this.logger.error('Image Generation Error:', error);
      // Keep the prompt that failed so it can be reshoot as-is.
      this.failedImagePrompt.set(fullPrompt);
      this.aiFeedback.set(
        error?.message
          ? error.message.toUpperCase()
          : 'IMAGE GENERATION FAILED. VERIFY AI PROVIDER CONFIGURATION.'
      );
    } finally {
      this.isGenerating.set(false);
    }
  }

  /** Reshoot the frame that failed, with the prompt it failed on. */
  retryConceptImage(): Promise<void> {
    const failed = this.failedImagePrompt();
    if (!failed || this.isGenerating()) return Promise.resolve();
    return this.generateImage(failed);
  }

  // ── Visual grounding: ask the director about this frame ────────────

  /**
   * Grab the frame on the monitor and ask S.M.U.V.E what it sees. The grab
   * is a JPEG data URL the AI proxy feeds to Gemini Vision, so the answer
   * names a frame that actually exists — including the honest failures
   * when the mesh is opaque (webcam) or the link is down.
   */
  async analyzeCurrentFrame(): Promise<void> {
    if (this.isAnalyzingFrame()) return;
    const canvas = this.previewCanvas?.nativeElement;
    if (!canvas || canvas.width === 0) {
      this.aiFeedback.set(
        'NO FRAME ON THE MONITOR YET — PLAY THE TIMELINE, THEN ASK.'
      );
      return;
    }
    const question = this.frameAnalysisQuestion().trim();
    if (!question) {
      this.aiFeedback.set('ASK SOMETHING ABOUT THE FRAME FIRST.');
      return;
    }
    let grab: string;
    try {
      grab = canvas.toDataURL('image/jpeg', 0.85);
    } catch {
      this.aiFeedback.set(
        'THIS FRAME CANNOT BE READ — REMOTE MEDIA WITHOUT CORS BLOCKS THE GRAB.'
      );
      return;
    }
    this.isAnalyzingFrame.set(true);
    this.lastFrameThumb.set(grab);
    try {
      const answer = await this.aiService.analyzeFrame(grab, question);
      this.frameAnalysis.set(answer);
    } catch (error: any) {
      this.logger.error('Frame Analysis Error:', error);
      this.frameAnalysis.set(
        error?.message
          ? `VISION FAILED: ${error.message}`
          : 'VISION FAILED. VERIFY THE AI PROVIDER CONFIGURATION.'
      );
    } finally {
      this.isAnalyzingFrame.set(false);
    }
  }

  // ── Photo Studio ────────────────────────────────────────────────────

  /**
   * Load a photo for enhancement or cutout. Device-local: the file is read
   * as a data URL and only ever sent to the AI proxy, never uploaded
   * directly to a provider.
   */
  onPhotoUpload(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      this.aiFeedback.set('PHOTO STUDIO TAKES A STILL IMAGE.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      this.photoSource.set(String(reader.result));
      this.enhancedPhotoUrl.set(null);
      this.cutoutPhotoUrl.set(null);
    };
    reader.onerror = () => this.aiFeedback.set('PHOTO COULD NOT BE READ.');
    reader.readAsDataURL(file);
  }

  /** Upscale + detail recovery for the loaded photo. */
  async enhancePhoto(): Promise<void> {
    const source = this.photoSource();
    if (!source || this.photoBusy()) return;
    this.photoBusy.set('enhance');
    try {
      const url = await this.aiService.enhancePhoto(source, 2);
      this.enhancedPhotoUrl.set(url);
      this.aiFeedback.set('PHOTO ENHANCED — UPSCALED AND RECOVERED.');
      await this.refreshQuota();
    } catch (error: any) {
      this.logger.error('Photo Enhance Error:', error);
      this.aiFeedback.set(
        error?.message
          ? error.message.toUpperCase()
          : 'ENHANCE FAILED. VERIFY AI PROVIDER CONFIGURATION.'
      );
    } finally {
      this.photoBusy.set(null);
    }
  }

  /** AI background removal for the loaded photo, transparency kept. */
  async cutoutPhoto(): Promise<void> {
    const source = this.photoSource();
    if (!source || this.photoBusy()) return;
    this.photoBusy.set('cutout');
    try {
      const url = await this.aiService.cutoutPhoto(source);
      this.cutoutPhotoUrl.set(url);
      this.aiFeedback.set('CUTOUT READY — BACKGROUND REMOVED.');
      await this.refreshQuota();
    } catch (error: any) {
      this.logger.error('Photo Cutout Error:', error);
      this.aiFeedback.set(
        error?.message
          ? error.message.toUpperCase()
          : 'CUTOUT FAILED. VERIFY AI PROVIDER CONFIGURATION.'
      );
    } finally {
      this.photoBusy.set(null);
    }
  }

  /** Place a Photo Studio result on the overlay lane, like a concept frame. */
  placePhoto(url: string, label: string): void {
    const duration =
      this.videoEngine.productionMode() === 'movie'
        ? AI_CLIP_DURATION_MOVIE
        : AI_CLIP_DURATION_OTHER;
    this.videoEngine.addClip('t2', {
      name: label,
      url,
      startTime: this.videoEngine.currentTime(),
      duration,
      offset: 0,
      type: 'image',
      source: 'ai',
      effects: createDefaultEffects({
        bgRemoval: false,
        noiseReduction: false,
        brightness: 1,
        contrast: 1,
        filter: this.selectedFilter(),
        transition: this.selectedTransition(),
        transitionDuration: this.transitionDuration(),
        trimStart: this.resolveTrimAmount(duration),
        trimEnd: this.resolveTrimAmount(duration),
      }),
    });
    this.aiFeedback.set(`${label.toUpperCase()} PLACED ON THE OVERLAY LANE.`);
  }

  // ── Director v2: storyboard styling + animation ─────────────────────

  /** Generate the concept still for one planned shot and cut it onto the lane. */
  async generateShotConcept(shot: ShotPlanShot): Promise<void> {
    if (this.director.shotMediaBusy() !== null) return;
    try {
      const angle = this.camera.activeAngleLabel();
      const url = await this.director.generateShotConcept(shot, {
        cameraAngle: angle,
      });
      this.placeShotMedia(shot, url, 'image', shot.durationSeconds);
      void this.refreshQuota();
      this.aiFeedback.set(
        `SHOT ${shot.index} CONCEPT STYLED — STILL CUT TO THE LANE.`
      );
    } catch (error: any) {
      this.logger.error('Shot Concept Error:', error);
      this.aiFeedback.set(
        error?.message
          ? error.message.toUpperCase()
          : 'SHOT CONCEPT FAILED. VERIFY AI PROVIDER CONFIGURATION.'
      );
    }
  }

  /** Animate one planned shot from its concept still and cut it onto the lane. */
  async animateShot(shot: ShotPlanShot): Promise<void> {
    if (this.director.shotMediaBusy() !== null) return;
    try {
      const result = await this.director.animateShot(shot, {
        cameraAngle: this.camera.activeAngleLabel(),
      });
      this.placeShotMedia(
        shot,
        result.url,
        'video',
        Math.min(shot.durationSeconds, result.duration)
      );
      void this.refreshQuota();
      this.aiFeedback.set(`SHOT ${shot.index} ANIMATED — VIDEO CUT TO THE LANE.`);
    } catch (error: any) {
      this.logger.error('Shot Animation Error:', error);
      this.aiFeedback.set(
        error?.message
          ? error.message.toUpperCase()
          : 'SHOT ANIMATION FAILED. VERIFY AI PROVIDER CONFIGURATION.'
      );
    }
  }

  /**
   * Speaking head: the Photo Studio still performs the overlay bed.
   * The overlay's buffer is re-encoded to WAV on-device (fal cannot open
   * the overlay's blob: URL), sync-3 animates the still's face to it, and
   * the render goes onto the visuals lane after the other footage.
   */
  async generateTalkingHead(): Promise<void> {
    const still = this.photoSource();
    const overlay = this.videoEngine.audioOverlay() as {
      name?: string;
      duration: number;
      buffer: AudioBuffer;
    } | null;
    if (!still) {
      this.aiFeedback.set(
        'LOAD A STILL FIRST — THE TALKING HEAD NEEDS A FACE TO MOVE.'
      );
      return;
    }
    if (!overlay?.buffer) {
      this.aiFeedback.set(
        'THE AUDIO OVERLAY HAS NO BUFFERED AUDIO — RELOAD IT FIRST.'
      );
      return;
    }
    if (this.photoBusy()) return;
    this.photoBusy.set('lip');
    try {
      const segment = encodeWavSegment(
        overlay.buffer,
        0,
        Math.min(overlay.duration, MAX_SEGMENT_SECONDS)
      );
      const audioDataUrl = `data:audio/wav;base64,${toBase64(segment.wav)}`;
      const result = await this.aiService.lipSync(
        still,
        audioDataUrl,
        segment.durationSeconds
      );
      const track = this.videoEngine.tracks().find(
        (candidate) => candidate.id === 't1'
      );
      if (track?.locked) {
        this.aiFeedback.set(
          'THE VISUALS LANE IS LOCKED — UNLOCK IT, THEN CUT THE SHOT.'
        );
        return;
      }
      const existing = track?.clips ?? [];
      const footage = existing.filter((clip) => !this.isShotCard(clip));
      const startTime = footage.reduce(
        (end, clip) => Math.max(end, clip.startTime + clip.duration),
        0
      );
      this.videoEngine.addClip('t1', {
        name: 'Talking Head',
        url: result.url,
        startTime,
        duration: Math.max(1, result.duration || segment.durationSeconds),
        offset: 0,
        type: 'video',
        source: 'ai',
        effects: createDefaultEffects({
          bgRemoval: false,
          noiseReduction: false,
          brightness: 1,
          contrast: 1,
          filter: this.selectedFilter(),
          transition: this.selectedTransition(),
          transitionDuration: this.transitionDuration(),
          trimStart: 0,
          trimEnd: 0,
        }),
      });
      this.aiFeedback.set(
        `TALKING HEAD RENDERED — ${segment.durationSeconds.toFixed(0)}S CUT TO THE LANE.`
      );
      void this.refreshQuota();
    } catch (error: any) {
      this.logger.error('Talking Head Error:', error);
      this.aiFeedback.set(
        error?.message
          ? error.message.toUpperCase()
          : 'TALKING HEAD FAILED. VERIFY AI PROVIDER CONFIGURATION.'
      );
    } finally {
      this.photoBusy.set(null);
    }
  }

  /**
   * Auto-Direct: plan → staged → styled → animated → talking head, one job.
   * Sequential on purpose — one render at a time, same rule as the per-shot
   * buttons. Shots that already landed are skipped, so a budget or a cancel
   * mid-run never loses work: re-run and it finishes the rest. The Coach
   * grades the result at the end.
   */
  async autoDirect(): Promise<void> {
    if (this.autoDirectProgress()) return;
    if (!this.videoEngine.audioOverlay()) {
      this.aiFeedback.set(
        'LOAD THE AUDIO BED FIRST — AUTO-DIRECT CUTS TO THE SCORE.'
      );
      return;
    }
    if (this.director.shotMediaBusy() !== null) {
      this.aiFeedback.set(
        'A SHOT IS ALREADY RENDERING — LET IT LAND, THEN RUN AUTO-DIRECT.'
      );
      return;
    }
    this.autoDirectCancelled = false;
    this.autoDirectProgress.set({
      label: 'Writing the shot plan',
      done: 0,
      total: 1,
    });
    let styled = 0;
    let animated = 0;
    let failed = 0;
    let performanceCut = false;
    try {
      if (!this.director.plan()) await this.generateShotPlan();
      const plan = this.director.plan();
      if (!plan || plan.shots.length === 0) {
        this.aiFeedback.set('NO SHOOTABLE PLAN — AUTO-DIRECT STANDS DOWN.');
        return;
      }
      this.autoDirectProgress.set({
        label: 'Staging the storyboard',
        done: 1,
        total: plan.shots.length,
      });
      this.stageShotPlan();
      const angle = this.camera.activeAngleLabel();
      const total = plan.shots.length;
      for (let i = 0; i < total; i++) {
        if (this.autoDirectCancelled) break;
        // Fresh read every round: styling a shot replaces the plan object.
        const shot = this.director.plan()?.shots[i];
        if (!shot) break;
        this.autoDirectProgress.set({
          label: `Rendering shot ${i + 1} of ${total}`,
          done: i,
          total,
        });
        try {
          if (!shot.conceptImageUrl) {
            const url = await this.director.generateShotConcept(shot, {
              cameraAngle: angle,
            });
            this.placeShotMedia(shot, url, 'image', shot.durationSeconds);
          }
          styled++;
          const latest =
            this.director.plan()?.shots.find(
              (candidate) => candidate.index === shot.index,
            ) ?? shot;
          if (!latest.videoUrl) {
            const result = await this.director.animateShot(shot, {
              cameraAngle: angle,
            });
            this.placeShotMedia(
              shot,
              result.url,
              'video',
              Math.min(shot.durationSeconds, result.duration),
            );
          }
          animated++;
        } catch (error: any) {
          failed++;
          this.logger.error('Auto-Direct Shot Error:', error);
        }
      }
      if (!this.autoDirectCancelled && this.photoSource()) {
        this.autoDirectProgress.set({
          label: 'Cutting the talking head',
          done: total,
          total,
        });
        await this.generateTalkingHead();
        performanceCut = true;
      }
      await this.askCoach();
      const headline = this.coachReport()?.headline ?? 'ASK THE DIRECTOR';
      this.aiFeedback.set(
        `AUTO-DIRECT ${
          this.autoDirectCancelled ? 'PAUSED' : 'COMPLETE'
        } — ${styled} SHOTS STYLED, ${animated} ANIMATED${
          performanceCut ? ', TALKING HEAD CUT' : ''
        }${failed ? `, ${failed} FAILED` : ''}. COACH: ${headline.toUpperCase()}.`
      );
    } finally {
      this.autoDirectProgress.set(null);
    }
  }

  /** End the autopilot after the current render lands; progress is kept. */
  cancelAutoDirect(): void {
    this.autoDirectCancelled = true;
    this.aiFeedback.set(
      'AUTO-DIRECT ENDING AFTER THE CURRENT RENDER — THE REST IS UNRENDERED.'
    );
  }

  private readonly labTimers = new Set<ReturnType<typeof setTimeout>>();
  private learnReturnFocus: HTMLElement | null = null;
  private learnBodyOverflow = '';

  /** Run a lab task on a timer that ngOnDestroy can cancel. */
  private scheduleLabTask(task: () => void, delay: number): void {
    const timer = setTimeout(() => {
      this.labTimers.delete(timer);
      task();
    }, delay);
    this.labTimers.add(timer);
  }

  /** Open the lesson player, resuming the first unfinished chapter. */
  openLearn(): void {
    const next = this.labLessons.find(
      (lesson) => !this.completedLessons().has(lesson.id)
    );
    const lesson = next ?? this.labLessons[0];
    this.activeLessonId.set(lesson.id);
    this.learnOpen.set(true);
    this.pauseLabPreview();
    // An overlay that hides the page behind it must hold focus there and stop
    // the page scrolling underneath; both are restored when it closes.
    this.learnReturnFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.learnBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    this.scheduleLabTask(() => {
      const close =
        this.learnCloseButton?.nativeElement ??
        this.learnShell?.nativeElement?.querySelector<HTMLButtonElement>(
          '.learn-close',
        ) ??
        null;
      close?.focus();
    }, 0);
    // The player is created by the @if block. Position it on the lesson the
    // panel is about to describe, without autoplaying narration on open. A
    // written reference lesson has no video chapter, so it leaves the player
    // where it was instead of seeking to an unrelated chapter.
    if (lesson.tutorialAt !== undefined) {
      this.scheduleLabTask(
        () => this.seekTutorial(lesson.tutorialAt as number, false),
        120,
      );
    }
  }

  closeLearn(): void {
    const wasOpen = this.learnOpen();
    this.learnOpen.set(false);
    this.pauseTutorial();
    if (!wasOpen) return;
    document.body.style.overflow = this.learnBodyOverflow;
    this.learnReturnFocus?.focus();
    this.learnReturnFocus = null;
  }

  /** Keep Tab inside the Academy dialog and close it on Escape. */
  trapLearnDialogFocus(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeLearn();
      return;
    }
    if (event.key !== 'Tab') return;
    const shell = this.learnShell?.nativeElement;
    if (!shell) return;
    const focusable = Array.from(
      shell.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, video[controls], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => !element.hasAttribute('disabled'));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (
      event.shiftKey &&
      (active === first || !active || !shell.contains(active))
    ) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /** Follow a lesson: select it and seek the tutorial only when it has a chapter. */
  selectLesson(lesson: LabLesson): void {
    this.activeLessonId.set(lesson.id);
    if (lesson.tutorialAt !== undefined) this.seekTutorial(lesson.tutorialAt);
  }

  seekTutorial(seconds: number, autoplay = true): void {
    const video = this.tutorialVideo?.nativeElement;
    if (!video) return;
    try {
      video.currentTime = Math.max(0, seconds);
    } catch {
      // Metadata can still be landing on a cold open; the click can retry.
    }
    if (autoplay) void video.play().catch(() => {});
  }

  isLessonComplete(id: string): boolean {
    return this.completedLessons().has(id);
  }

  toggleLessonComplete(id: string, event?: Event): void {
    event?.stopPropagation();
    const next = new Set(this.completedLessons());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.completedLessons.set(next);
    saveJson('smuve.cinema.learn.progress.v1', [...next], 'localStorage');
  }

  /** Leave the player and drive the console to the control being taught. */
  showLesson(lesson: LabLesson): void {
    this.cgiReasonOpen.set(false);
    this.closeLearn();
    if (lesson.target === 'camera') this.monitorSource.set('camera');
    // On a stacked layout these panels start folded. Unfold before scrolling,
    // or the spotlight lands on a control that is not rendered.
    const section =
      lesson.target === 'ingest' ? 'assets' : lesson.target === 'fx' ? 'fx' : null;
    if (section && this.isSectionCollapsed(section)) this.toggleSection(section);
    this.scheduleLabTask(() => this.focusLessonTarget(lesson.target), 180);
  }

  private focusLessonTarget(target: LabLessonTarget): void {
    if (typeof document === 'undefined') return;
    const selectors: Record<LabLessonTarget, string> = {
      modes: '.production-upgrade-bar',
      ingest: 'input[aria-label="Upload a video or image from this device"]',
      timeline: '.timeline-section',
      titles: '#title-editor-title',
      audio: 'input[aria-label="Add a music or voice bed from this device"]',
      fx: '.fx-rack',
      camera: '.monitor-tabs',
      projects: '.project-console',
      export: '.export-window',
      display: '.monitor-section'
    };
    const raw = document.querySelector(selectors[target]);
    const el = raw instanceof HTMLElement ? raw : (raw?.parentElement ?? null);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('learn-spotlight');
    this.scheduleLabTask(() => el.classList.remove('learn-spotlight'), 2400);
  }

  private pauseTutorial(): void {
    const video = this.tutorialVideo?.nativeElement;
    if (video && !video.paused) video.pause();
  }

  /** The lab transport must not play under the tutorial narration. */
  pauseLabPreview(): void {
    if (this.videoEngine.isPlaying()) this.videoEngine.togglePlay();
  }

  /**
   * Verified console state for the Director Coach. Everything the coach
   * may claim comes from here — what the plan holds, what the lanes hold,
   * what has been rendered — so the narration can never outrun the edit.
   */
  private buildCoachState(): CoachState {
    const plan = this.director.plan();
    const shots = plan?.shots ?? [];
    const overlay = this.videoEngine.audioOverlay() as {
      name?: string;
      duration: number;
    } | null;
    const t1Clips =
      this.videoEngine
        .tracks()
        .find((track) => track.id === 't1')
        ?.clips ?? [];
    return {
      hasPlan: !!plan,
      planTitle: plan?.title,
      shotCount: shots.length,
      stagedShots: this.plannedShotRows().filter((row) => row.staged).length,
      styledShots: shots.filter((shot) => !!shot.conceptImageUrl).length,
      animatedShots: shots.filter((shot) => !!shot.videoUrl).length,
      hasOverlay: !!overlay,
      overlayName: overlay?.name,
      overlayDurationSeconds: overlay?.duration,
      hasPhoto: !!this.photoSource(),
      laneClipCount: t1Clips.filter((clip) => !this.isShotCard(clip)).length,
      hasTalkingHead: t1Clips.some((clip) => clip.name === 'Talking Head'),
    };
  }

  /**
   * Read the account's AI budget from the ledger. Fails silently — an
   * unknown budget is hidden, never guessed.
   */
  async refreshQuota(): Promise<void> {
    try {
      this.aiQuota.set(await this.aiService.getQuota());
    } catch {
      this.aiQuota.set(null);
    }
  }

  /** Ask the coach over the live state; the ladder alone is the fallback. */
  async askCoach(): Promise<void> {
    if (this.coachBusy()) return;
    this.coachBusy.set(true);
    try {
      const report = await this.coach.coach(this.buildCoachState());
      this.coachReport.set(report);
      await this.refreshQuota();
      this.aiFeedback.set(
        `COACHED — ${report.headline.toUpperCase()}.`
      );
    } catch (error: any) {
      this.logger.error('Coach Error:', error);
      this.aiFeedback.set(
        error?.message
          ? error.message.toUpperCase()
          : 'THE COACH IS SILENT. CHECK THE AI LINK AND ASK AGAIN.'
      );
    } finally {
      this.coachBusy.set(false);
    }
  }

  /** Read the coaching aloud — the plan, then the narration, then the move. */
  hearCoach(): void {
    const report = this.coachReport();
    if (!report) return;
    try {
      this.speechSynthesis.speak(
        `${report.headline}. ${report.narration} Next move: ${report.nextAction}`
      );
      this.aiFeedback.set('COACHING READ ALOUD.');
    } catch {
      this.aiFeedback.set('NO SPEECH ENGINE IN THIS BROWSER.');
    }
  }

  /**
   * Cut generated media onto the visuals lane at the shot's planned slot,
   * retiring the storyboard card that slot was holding. The offset follows
   * stageShotPlan (footage end), so media and cards always agree.
   */
  private placeShotMedia(
    shot: ShotPlanShot,
    url: string,
    type: 'image' | 'video',
    duration: number
  ): void {
    const track = this.videoEngine.tracks().find(
      (candidate) => candidate.id === 't1'
    );
    if (track?.locked) {
      this.aiFeedback.set(
        'THE VISUALS LANE IS LOCKED — UNLOCK IT, THEN CUT THE SHOT.'
      );
      return;
    }
    const existing = track?.clips ?? [];
    // Retire this shot's card, if one is staged.
    existing
      .filter(
        (clip) =>
          this.isShotCard(clip) && clip.name === this.shotCardName(shot)
      )
      .forEach((clip) => this.discardClip(clip.id));
    const footage = existing.filter((clip) => !this.isShotCard(clip));
    const offset = footage.reduce(
      (end, clip) => Math.max(end, clip.startTime + clip.duration),
      0
    );
    this.videoEngine.addClip('t1', {
      ...this.shotClip(shot),
      url,
      type,
      startTime: shot.startTime + offset,
      duration,
    });
  }

  applyTemplate(templatePrompt: string) {
    this.imagePrompt.set(templatePrompt);
  }

  selectProductionMode(mode: ProductionMode) {
    this.cgiReasonOpen.set(false);
    this.videoEngine.setProductionMode(mode);
    // A mode switch applies that mode's preset. If a social cutdown is armed,
    // that new preset is what RELEASE should return to afterwards.
    if (this.cutdownAspect() && this.originalDeliveryPresetId !== null) {
      this.originalDeliveryPresetId = this.activePreset().id;
    }
    // Entering a music video with a mid-bar start must show the bar line the
    // first part really begins on, not the value the planner floors to.
    if (mode === 'music') this.setExportStart(this.exportStart());
    if (this.showFilmMaker()) this.selectAllExportRanges();
    this.aiFeedback.set(
      `${mode.toUpperCase()} PRODUCTION MODE ACTIVE. ${this.videoEngine.deliveryPreset().description}`
    );
  }

  /** True when a preset card should advertise tuned viewer-health limits. */
  viewerHealthCustomizedFor(presetId: string): boolean {
    return this.viewerHealthSettings.isCustomized(presetId);
  }

  /** Badge tooltip: the effective limits behind the CUSTOM HEALTH marker. */
  viewerHealthBadgeNote(preset: { id: string; health: ViewerHealthThresholds }): string {
    const limits = this.viewerHealthSettings.thresholdsFor(preset);
    return `Custom viewer health: fair above ${limits.rttFairMs} ms RTT or below ${limits.kbpsFair} kbps; poor above ${limits.rttPoorMs} ms or below ${limits.kbpsPoor} kbps.`;
  }

  /** Visible, touch- and keyboard-friendly version of the badge tooltip. */
  viewerHealthBadgeDetail(preset: { id: string; health: ViewerHealthThresholds }): string {
    const limits = this.viewerHealthSettings.thresholdsFor(preset);
    return `Fair above ${limits.rttFairMs} ms RTT or below ${limits.kbpsFair} kbps; poor above ${limits.rttPoorMs} ms or below ${limits.kbpsPoor} kbps.`;
  }

  selectDeliveryPreset(presetId: string) {
    this.videoEngine.applyDeliveryPreset(presetId);
    // Choosing a master while a social cutdown is armed re-bases the release
    // target; otherwise RELEASE would silently jump back to the preset that was
    // active before the cutdown, discarding the one the operator just picked.
    if (this.cutdownAspect() && this.originalDeliveryPresetId !== null) {
      this.originalDeliveryPresetId = presetId;
    }
    if (this.showFilmMaker()) this.selectAllExportRanges();
    this.aiFeedback.set(
      `${this.activePreset().name.toUpperCase()} loaded for ${this.activePreset().target.toUpperCase()}.`
    );
  }

  getPresetsForMode(mode: ProductionMode): DeliveryPreset[] {
    return this.videoEngine
      .getAllDeliveryPresets()
      .filter((preset) => preset.mode === mode);
  }

  private formatRuntime(durationSeconds: number): string {
    const totalMinutes = Math.floor(durationSeconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  }

  private resolveIngestDuration(): number {
    const mode = this.videoEngine.productionMode();
    return mode === 'movie' ? 18 : mode === 'stream' ? 12 : 8;
  }

  /**
   * Honest transport badge: only claims REC while a take is genuinely rolling,
   * and CAM LIVE while the viewfinder is actually feeding the canvas.
   */
  private resolveTransportBadge(): string {
    if (this.camera.isRecording()) {
      return `REC ● ${this.formatSeconds(this.camera.recordingSeconds())}`;
    }
    if (this.camera.isLive()) return 'CAM ● LIVE';
    return this.videoEngine.isPlaying() ? 'PLAY ▶' : 'STANDBY';
  }

  private formatSeconds(totalSeconds: number): string {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const minutes = Math.floor(safe / 60);
    const seconds = safe % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }

  /** Range label that keeps hours legible on a feature-length timeline. */
  formatClock(totalSeconds: number): string {
    const safe = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = safe % 60;
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(
          seconds
        ).padStart(2, '0')}`
      : `${minutes}:${String(seconds).padStart(2, '0')}`;
  }

  /** Precise clock for the scrub bubble, e.g. 0:10.27 or 1:05:03.20. */
  formatScrubTime(totalSeconds: number): string {
    const safe = Math.max(0, Math.round(totalSeconds * 100) / 100);
    const totalMinutes = Math.floor(safe / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const seconds = (safe - totalMinutes * 60).toFixed(2).padStart(5, '0');
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
      : `${totalMinutes}:${seconds}`;
  }

  /** Spoken time for the ruler slider, e.g. '1 hour 5 minutes 3.50 seconds'. */
  private describeRulerTime(totalSeconds: number): string {
    const safe = Math.max(0, totalSeconds);
    const totalMinutes = Math.floor(safe / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const seconds = (safe - totalMinutes * 60).toFixed(2);
    const parts: string[] = [];
    if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
    if (hours > 0 || minutes > 0) {
      parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
    }
    parts.push(`${seconds} seconds`);
    return parts.join(' ');
  }

  private resolveTrimAmount(duration: number): number {
    return Math.min(
      this.trimAmount(),
      Math.max(0, (duration - MIN_ACTIVE_CLIP_DURATION) / 2)
    );
  }

  private resolveCanvasFilter(effects: VideoClip['effects']): string {
    // Every look the picker offers must land in the chain — a missing entry
    // grades the clip with an empty filter instead of the promised stock.
    const styleByFilter: Record<ClipFilter, string> = {
      none: 'saturate(1)',
      cinematic: 'saturate(0.82) contrast(1.12)',
      vivid: 'saturate(1.28) contrast(1.06)',
      mono: 'grayscale(1) contrast(1.08)',
      noir: 'grayscale(1) contrast(1.22)',
      'bleach-bypass': 'saturate(0.55) contrast(1.24)',
      'teal-orange': 'saturate(1.3) hue-rotate(-8deg) contrast(1.08)',
      sepia: 'sepia(0.62) saturate(1.08)',
      dream: 'saturate(0.95) contrast(0.96)',
      'cold-steel': 'saturate(0.72) hue-rotate(12deg) contrast(1.05)',
      'golden-hour': 'sepia(0.35) saturate(1.3) contrast(1.04)',
      'neon-pulse': 'saturate(1.6) hue-rotate(-12deg) contrast(1.1)',
    };
    const look = styleByFilter[effects.filter] ?? styleByFilter.none;
    // Chroma boost is a dial, not a look: it rides the same chain so the
    // saturation grades the media rather than tinting the composited frame.
    const chroma = (effects.fx ?? []).find(
      (entry) => entry.id === 'chroma-boost' && entry.value > 0
    );
    const saturation = chroma
      ? ` saturate(${(1 + chroma.value * 0.6).toFixed(2)})`
      : '';
    return `${look}${saturation} brightness(${effects.brightness}) contrast(${effects.contrast})`;
  }

  private resolveTransitionAlpha(
    clipLocalTime: number,
    activeDuration: number,
    transition: ClipTransition,
    transitionDuration: number
  ): number {
    if (transition === 'cut' || transitionDuration <= 0) {
      return 1;
    }

    const edgeWindow = Math.min(transitionDuration, activeDuration / 2);
    if (edgeWindow <= 0) return 1;

    const fadeIn = Math.min(1, clipLocalTime / edgeWindow);
    const fadeOut = Math.min(1, (activeDuration - clipLocalTime) / edgeWindow);
    const edgeAlpha = Math.min(fadeIn, fadeOut);
    const transitionAlpha =
      transition === 'dissolve' ? Math.sqrt(edgeAlpha) : edgeAlpha;
    return Math.max(MIN_TRANSITION_ALPHA, Math.min(1, transitionAlpha));
  }

  ngOnDestroy() {
    this.destroyed = true;
    for (const timer of this.labTimers) clearTimeout(timer);
    this.labTimers.clear();
    if (this.draftSaveTimer !== null) {
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
    }
    if (this.learnOpen()) {
      this.learnOpen.set(false);
      document.body.style.overflow = this.learnBodyOverflow || '';
    }
    if (this.animFrame) cancelAnimationFrame(this.animFrame);
    this.liveVideo.stopHosting();
    this.liveVideo.resetViewerHealthThresholds();
    // Leaving the lab removes the only END control, so close the broadcast
    // (server row + capture) rather than leave a ghost session on air. A tab
    // that is only watching its own broadcast must not end it.
    if (this.liveStream.ownsBroadcast()) {
      void this.liveStream.endStream();
    } else {
      this.social.stopPreview();
    }
    // Never leave the device light on: releasing the stream is the only way the
    // OS hands the camera back to other apps.
    this.camera.stop();
    if (this.flashBurstTimer !== null) {
      clearTimeout(this.flashBurstTimer);
      this.flashBurstTimer = null;
    }
    // A queued history commit would otherwise run 300ms after the lab closed,
    // snapshotting a timeline whose services have already been torn down.
    if (this.historyCommitTimer !== null) {
      clearTimeout(this.historyCommitTimer);
      this.historyCommitTimer = null;
    }
    this.mediaCache.forEach((media) => {
      if (media instanceof HTMLVideoElement) {
        if (!media.paused) this.pauseQuietly(media);
        media.src = '';
      }
    });
    this.mediaCache.clear();
    this.ownedObjectUrls.forEach((url) => URL.revokeObjectURL(url));
    this.ownedObjectUrls.clear();
    this.cgiRenderer.dispose();
  }


  /** Take over a broadcast this tab restored without owning the capture. */
  async resumeLiveHere(): Promise<void> {
    this.liveVideo.resumeHosting();
    if (!(await this.liveStream.resumeBroadcastHere())) {
      this.aiFeedback.set('NO ACTIVE BROADCAST TO RESUME.');
    }
  }
}

/** Lesson progress is local; a corrupt or absent record simply starts empty. */
function loadLabLessonProgress(): ReadonlySet<string> {
  if (typeof localStorage === 'undefined') return new Set<string>();
  try {
    const raw = localStorage.getItem('smuve.cinema.learn.progress.v1');
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return new Set<string>();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set<string>();
  }
}

/** Bytes to base64 without blowing the call stack on multi-megabyte WAVs. */
function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + CHUNK, bytes.length)),
    );
  }
  return btoa(binary);
}
