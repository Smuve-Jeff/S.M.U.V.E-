import { CommonModule } from "@angular/common";
import {
  AfterViewInit,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  NgZone,
  OnDestroy,
  Output,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
} from "@angular/core";
import { MusicManagerService } from "../../services/music-manager.service";
import {
  CharacterLibraryService,
  type SavedCharacterModel,
} from "./character-library.service";
import { portraitCameraDistance } from "./portrait-framing";
import {
  AVATAR_ACCESSORIES,
  AVATAR_COLOR_FIELDS,
  AVATAR_PRESETS,
  DEFAULT_AVATAR_DESIGN,
  type AvatarAccessory,
  type AvatarDesign,
} from "./avatar-design";
import { AvatarDesignService } from "./avatar-design.service";
import { StageRoomService } from "./stage-room.service";
import type {
  StageMood,
  StageMove,
  StagePose,
  StageRemoteArtist,
} from "./stage-room.types";
import {
  STAGE_INTERPOLATION_SECONDS,
  STAGE_RUN_SPEED,
  STAGE_WALK_SPEED,
  clampStagePosition,
  defaultStagePose,
  interpolateStagePose,
  STAGE_EXTRAPOLATION_SECONDS,
  extrapolateStagePose,
  isStagePoseMoving,
} from "./stage-motion";
import { StageVoiceService } from "./stage-voice.service";
import { StageSessionRecorderService } from "./stage-session-recorder.service";
import {
  BAR_RING_RADIUS,
  BASE_FLOOR_RADIUS,
  DEFAULT_ORBIT_RADIUS,
  INNER_BAR_RING_RADIUS,
  MAX_ORBIT_RADIUS,
  MIN_ORBIT_RADIUS,
  orbitLimitsFor,
  stageBarRings,
  stageCameraDistance,
  stageFloorScale,
  stageFogRange,
  type StageExtents,
} from "./stage-framing";

type ThreeModule = typeof import("three");
type Renderer = import("three").WebGLRenderer;
type Scene = import("three").Scene;
type Camera = import("three").PerspectiveCamera;
type Group = import("three").Group;
type Mesh = import("three").Mesh;
type Material = import("three").MeshStandardMaterial;
type BasicMaterial = import("three").MeshBasicMaterial;
type ColorMaterial =
  | import("three").MeshBasicMaterial
  | import("three").LineBasicMaterial
  | import("three").PointsMaterial;
type Line = import("three").Line;
type Points = import("three").Points;
type Object3D = import("three").Object3D;
type Instanced = import("three").InstancedMesh;
type Color = import("three").Color;
type Fog = import("three").Fog;
type SpotLight = import("three").SpotLight;
type PointLight = import("three").PointLight;
type Raycaster = import("three").Raycaster;
type Vector2 = import("three").Vector2;
type BufferAttribute = import("three").BufferAttribute;
type AnimationAction = import("three").AnimationAction;
type AnimationMixer = import("three").AnimationMixer;
type Gltf = import("three/examples/jsm/loaders/GLTFLoader.js").GLTF;
type Sprite = import("three").Sprite;
type CanvasTexture = import("three").CanvasTexture;

export type StagePalette = "teal" | "violet" | "ember";
export type { StageMood, StageMove } from "./stage-room.types";

interface PaletteSpec {
  background: number;
  fog: number;
  primary: number;
  secondary: number;
  accent: number;
  key: number;
}

interface MoveSpec {
  id: StageMove;
  label: string;
  glyph: string;
}

const PALETTES: Record<StagePalette, PaletteSpec> = {
  teal: {
    background: 0x04080f,
    fog: 0x06121a,
    primary: 0x2ba09c,
    secondary: 0x65f4ff,
    accent: 0xff4fd8,
    key: 0xd8ffff,
  },
  violet: {
    background: 0x08040f,
    fog: 0x13081f,
    primary: 0x8b5cf6,
    secondary: 0xd8b4fe,
    accent: 0x22d3ee,
    key: 0xf3e8ff,
  },
  ember: {
    background: 0x0e0604,
    fog: 0x1c0a06,
    primary: 0xf97316,
    secondary: 0xfbbf24,
    accent: 0xef4444,
    key: 0xffe8d1,
  },
};

const MOODS: readonly StageMood[] = ["groove", "hype", "chill"];

const MOVES: readonly MoveSpec[] = [
  { id: "wave", label: "Wave", glyph: "◡" },
  { id: "point", label: "Point", glyph: "→" },
  { id: "spin", label: "Spin", glyph: "↻" },
  { id: "jump", label: "Jump", glyph: "↑" },
];

const MOOD_LABELS: Record<StageMood, string> = {
  groove: "Groove",
  hype: "Hype",
  chill: "Chill",
};

const PALETTE_LABELS: Record<StagePalette, string> = {
  teal: "Teal",
  violet: "Violet",
  ember: "Ember",
};

const GESTURE_LABELS: Record<StageMove, string> = {
  wave: "Waving",
  point: "Pointing",
  spin: "Spinning",
  jump: "Jumping",
};

/** Where this device remembers the stage look between visits. */
const STAGE_VIEW_KEY = "smuve.stage.view";

interface StoredStageView {
  mood?: StageMood;
  palette?: StagePalette;
  autoOrbit?: boolean;
  particles?: boolean;
}

const readStageView = (): StoredStageView => {
  try {
    const raw =
      typeof localStorage === "undefined"
        ? ""
        : localStorage.getItem(STAGE_VIEW_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const view: StoredStageView = {};
    if (MOODS.includes(parsed.mood as StageMood)) {
      view.mood = parsed.mood as StageMood;
    }
    if (["teal", "violet", "ember"].includes(String(parsed.palette))) {
      view.palette = parsed.palette as StagePalette;
    }
    if (typeof parsed.autoOrbit === "boolean") view.autoOrbit = parsed.autoOrbit;
    if (typeof parsed.particles === "boolean") view.particles = parsed.particles;
    return view;
  } catch {
    return {};
  }
};

const saveStageView = (view: StoredStageView): void => {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STAGE_VIEW_KEY, JSON.stringify(view));
    }
  } catch {
    /* Blocked storage must not stop the stage. */
  }
};

const MAX_CHARACTER_BYTES = 30 * 1024 * 1024;
const CHARACTER_HEIGHT = 2.65;
/** Square side of the portrait rendered for each saved performer. */
const THUMBNAIL_SIZE = 160;

/** Clip names vary between exporters; match the intent, not one exact name. */
const MOVE_CLIP_PATTERNS: Record<StageMove, RegExp> = {
  wave: /wave|greet|hello|salute|bye/i,
  point: /point|aim|direct|instruct/i,
  spin: /spin|twirl|turn|dance/i,
  jump: /jump|hop|leap/i,
};

const IDLE_CLIP_PATTERN = /idle|breath|loop|dance|groove|sway|standing/i;

interface Gesture {
  type: StageMove;
  start: number;
  duration: number;
}

/** A peer artist standing on this stage, with the pieces it animates. */
interface RemotePerformer {
  userId: string;
  group: Group;
  body: Group;
  head: Group;
  leftArm: Group;
  rightArm: Group;
  suit: Material;
  panel: Material;
  glow: BasicMaterial;
  visor: BasicMaterial;
  label: Sprite | null;
  labelCanvas: HTMLCanvasElement | null;
  labelTexture: CanvasTexture | null;
  labelText: string;
  designHeight: number;
  leftLeg: Group;
  rightLeg: Group;
  gesture: StageMove;
  gestureStart: number;
  gestureSeq: number;
  phase: number;
  pose: StagePose;
  poseFrom: StagePose;
  poseTo: StagePose;
  poseStart: number;
  poseSeq: number;
  /** Whether the pose came from the room, not from the fallback ring. */
  hasRemotePose: boolean;
  walkPhase: number;
}

interface AvatarJoints {
  hips: Group;
  torso: Group;
  head: Group;
  leftShoulder: Group;
  leftElbow: Group;
  rightShoulder: Group;
  rightElbow: Group;
  leftHip: Group;
  leftKnee: Group;
  rightHip: Group;
  rightKnee: Group;
}

const BAR_COUNT = 64;
const INNER_BAR_COUNT = 40;
const WAVE_POINTS = 96;

/**
 * A self-contained live stage: an articulated 3D performer, a spectrum crown,
 * waveform halos and a beat-reactive floor driven by the master analyser.
 *
 * The renderer is loaded only when this component is mounted, so the Studio
 * does not pay for Three.js on every surface. When WebGL is unavailable the
 * component keeps its HUD and controls usable and explains the fallback rather
 * than leaving a blank canvas.
 */
@Component({
  selector: "app-visual-stage",
  standalone: true,
  imports: [CommonModule],
  templateUrl: "./visual-stage.component.html",
  styleUrls: ["./visual-stage.component.css"],
})
export class VisualStageComponent implements AfterViewInit, OnDestroy {
  private readonly music = inject(MusicManagerService);
  private readonly zone = inject(NgZone);
  private readonly library = inject(CharacterLibraryService);
  private readonly avatars = inject(AvatarDesignService);
  /** Live-room layer: join other artists' stages and perform together. */
  readonly room = inject(StageRoomService);
  /** Opt-in microphone mesh for the room. */
  readonly voice = inject(StageVoiceService);
  /** Records the room and replays the movement on this stage. */
  readonly recorder = inject(StageSessionRecorderService);

  /** The saved performer look, edited live by the designer panel. */
  /** Look settings this device kept from the previous visit. */
  private readonly storedView = readStageView();
  readonly design = this.avatars.design;
  readonly presets = AVATAR_PRESETS;
  readonly accessories = AVATAR_ACCESSORIES;
  readonly designColors = AVATAR_COLOR_FIELDS;
  readonly designerOpen = signal(false);
  readonly roomOpen = signal(false);
  readonly roomMessages = this.room.messages;

  @ViewChild("surface", { static: true })
  private surfaceRef!: ElementRef<HTMLCanvasElement>;

  /** Shows a back control when the stage is presented as a full-screen view. */
  @Input() dismissible = false;
  @Output() readonly dismiss = new EventEmitter<void>();

  readonly playing = this.music.engine.isPlaying;
  readonly bpm = computed(() => Math.round(this.music.engine.tempo()));
  readonly mood = signal<StageMood>(this.storedView.mood ?? "groove");
  readonly palette = signal<StagePalette>(this.storedView.palette ?? "teal");
  readonly autoOrbit = signal(true);
  readonly particlesOn = signal(this.storedView.particles ?? true);
  readonly ready = signal(false);
  readonly fallbackReason = signal("");
  readonly energyPct = signal(0);
  readonly beatPct = signal(0);
  readonly lastGesture = signal<StageMove | null>(null);
  readonly importedCharacter = signal(false);
  readonly characterName = signal("");
  readonly characterStatus = signal("");
  readonly characterError = signal(false);
  readonly characterLoading = signal(false);
  readonly savedModels = this.library.models;
  readonly libraryAvailable = this.library.available;
  readonly libraryOpen = signal(false);
  readonly dragActive = signal(false);
  readonly savedCount = computed(() => this.savedModels().length);
  readonly moodLabel = computed(() => MOOD_LABELS[this.mood()]);
  readonly paletteLabel = computed(() => PALETTE_LABELS[this.palette()]);
  readonly modelLabel = computed(() =>
    this.importedCharacter() ? "CUSTOM" : "IMPORT GLB",
  );
  readonly gestureLabel = computed(() => {
    const gesture = this.lastGesture();
    return gesture ? GESTURE_LABELS[gesture] : "Ready";
  });
  readonly moves = MOVES;

  @HostListener("document:keydown.escape")
  onEscape(): void {
    if (this.libraryOpen()) {
      this.libraryOpen.set(false);
      return;
    }
    if (this.dismissible) this.dismiss.emit();
  }

  private readonly reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  private three: ThreeModule | null = null;
  private renderer: Renderer | null = null;
  private scene: Scene | null = null;
  private camera: Camera | null = null;
  private avatar: Group | null = null;
  private joints: AvatarJoints | null = null;
  private backgroundColor: Color | null = null;
  private fog: Fog | null = null;
  private floorMaterial: Material | null = null;
  private floorMesh: Mesh | null = null;
  private keyLight: SpotLight | null = null;
  private rimLight: PointLight | null = null;
  private fillLight: PointLight | null = null;
  private bars: Instanced | null = null;
  private innerBars: Instanced | null = null;
  private barMaterial: BasicMaterial | null = null;
  private innerBarMaterial: BasicMaterial | null = null;
  private waveLine: Line | null = null;
  private waveMaterial: import("three").LineBasicMaterial | null = null;
  private innerWave: Line | null = null;
  private innerWaveMaterial: import("three").LineBasicMaterial | null = null;
  private particles: Points | null = null;
  private particleMaterial: import("three").PointsMaterial | null = null;
  private particlePositions: Float32Array | null = null;
  private particleSpeeds: Float32Array | null = null;
  private wavePositions: Float32Array | null = null;
  private innerWavePositions: Float32Array | null = null;
  private halo: Mesh | null = null;
  private innerHalo: Mesh | null = null;
  private haloMaterial: BasicMaterial | null = null;
  private innerHaloMaterial: BasicMaterial | null = null;
  private suitMaterial: Material | null = null;
  private panelMaterial: Material | null = null;
  private trimMaterial: Material | null = null;
  private accentMaterial: Material | null = null;
  private visorMaterial: BasicMaterial | null = null;
  private bootSoleMaterial: BasicMaterial | null = null;
  private readonly accessoryNodes = new Map<AvatarAccessory, Group>();
  private readonly accessoryLights: BasicMaterial[] = [];
  private nameSprite: Sprite | null = null;
  private nameCanvas: HTMLCanvasElement | null = null;
  private nameTexture: CanvasTexture | null = null;
  private nameLabel = "";
  private nameColor = "";
  private appliedDesign: AvatarDesign = DEFAULT_AVATAR_DESIGN;
  private readonly remotePerformers = new Map<string, RemotePerformer>();
  /** Locally predicted floor position; the room service publishes it. */
  private readonly localPose: StagePose = {
    x: 0,
    z: 0,
    heading: 0,
    speed: 0,
    seq: 0,
  };
  private readonly pressedKeys = new Set<string>();
  private readonly joystick = { x: 0, y: 0 };
  private joystickPointer: number | null = null;
  readonly stickKnob = signal({ x: 0, y: 0 });
  private walkPhase = 0;
  /** Whether the artist is holding a direction, which parks the auto-orbit. */
  private walking = false;

  private readonly ringMeshes: Mesh[] = [];
  private readonly ringMaterials: BasicMaterial[] = [];
  private readonly primaryMaterials: Material[] = [];
  private readonly accentMaterials: Material[] = [];
  private readonly primaryBasics: ColorMaterial[] = [];
  private readonly accentBasics: ColorMaterial[] = [];
  private barDummy: Object3D | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  /** Drawing-buffer size from the last resize, for drift detection. */
  private lastCanvasWidth = 0;
  private lastCanvasHeight = 0;
  private frameId = 0;
  private destroyed = false;
  private inView = true;
  private pageVisible = true;
  private lastFrame = 0;
  private elapsed = 0;
  private beatClock = 0;
  private energy = 0;
  private visualEnergy = 0;
  private pulse = 0;
  private hudClock = 0;
  private gesture: Gesture | null = null;
  private readonly barValues = new Float32Array(BAR_COUNT);
  private readonly innerBarValues = new Float32Array(INNER_BAR_COUNT);
  private readonly waveValues = new Float32Array(WAVE_POINTS);
  private frequencyData: Uint8Array<ArrayBuffer> | null = null;
  private timeDomainData: Uint8Array<ArrayBuffer> | null = null;
  private raycaster: Raycaster | null = null;
  private pointerNdc: Vector2 | null = null;

  private importedWrapper: Group | null = null;
  private importedModel: Object3D | null = null;
  private mixer: AnimationMixer | null = null;
  private idleAction: AnimationAction | null = null;
  private gestureAction: AnimationAction | null = null;
  private readonly moveActions = new Map<StageMove, AnimationAction>();
  private importToken = 0;
  private characterStatusTimer: ReturnType<typeof setTimeout> | null = null;
  private dragDepth = 0;

  /** Bounds of the imported performer, used to reframe the stage as it resizes. */
  private stageExtents: StageExtents | null = null;
  private frameRadius = DEFAULT_ORBIT_RADIUS;
  private floorScale = 1;
  private barInnerRadius = INNER_BAR_RING_RADIUS;
  private barOuterRadius = BAR_RING_RADIUS;
  private minOrbitRadius = MIN_ORBIT_RADIUS;
  private maxOrbitRadius = MAX_ORBIT_RADIUS;

  private readonly orbit = {
    azimuth: 0.34,
    polar: 1.33,
    radius: DEFAULT_ORBIT_RADIUS,
  };
  private readonly smoothOrbit = {
    azimuth: 0.34,
    polar: 1.33,
    radius: DEFAULT_ORBIT_RADIUS,
  };
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private dragPointer: number | null = null;
  private dragDistance = 0;
  private pinchDistance = 0;

  constructor() {
    this.autoOrbit.set(this.storedView.autoOrbit ?? !this.reducedMotion);
    // Remember the look and the motion toggles, so reopening the stage on this
    // device keeps the artist's chosen mood, colour, orbit and particles.
    effect(() => {
      saveStageView({
        mood: this.mood(),
        palette: this.palette(),
        autoOrbit: this.autoOrbit(),
        particles: this.particlesOn(),
      });
    });
    this.pageVisible =
      typeof document === "undefined" || document.visibilityState !== "hidden";
    // The designer edits the saved look; the stage repaints as the artist
    // drags a colour or a slider, without rebuilding the scene.
    effect(() => {
      const design = this.avatars.design();
      if (this.ready()) this.applyAvatarDesign(design);
    });
    // Peers entering or leaving the live room materialise on the floor.
    effect(() => {
      const artists = this.room.artists();
      if (this.ready()) this.syncRemotePerformers(artists);
    });
    // Movement only belongs to a room: leaving puts the artist back at centre.
    effect(() => {
      if (!this.room.joined()) this.resetLocalMovement();
    });
  }

  ngAfterViewInit(): void {
    this.observeLayout();
    void this.library.refresh();
    void this.initialize3d();
    this.joinFromLinkOrResume();
  }

  /**
   * A shared invite link carries `?room=code`. Open it, or resume the room
   * this device was in before the page reloaded, so nobody has to retype a
   * code or lose a session to a refresh.
   */
  private joinFromLinkOrResume(): void {
    if (this.room.joined()) return;
    let code = "";
    try {
      code = new URLSearchParams(window.location.search).get("room") ?? "";
    } catch {
      code = "";
    }
    if (code) {
      this.joinRoom(code);
      return;
    }
    this.room.resumeLastRoom();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.importToken += 1;
    this.voice.disable();
    this.recorder.stop();
    this.recorder.endReplay();
    if (this.characterStatusTimer) clearTimeout(this.characterStatusTimer);
    this.removeImportedModel();
    for (const performer of this.remotePerformers.values()) {
      this.scene?.remove(performer.group);
      this.disposeObject(performer.group);
    }
    this.remotePerformers.clear();
    if (this.nameSprite) {
      this.scene?.remove(this.nameSprite);
      this.nameTexture?.dispose();
      this.nameSprite = null;
    }
    if (this.frameId) cancelAnimationFrame(this.frameId);
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this.onWindowResize);
      window.removeEventListener("orientationchange", this.onWindowResize);
    }
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer = null;
    this.scene = null;
    this.camera = null;
  }

  cycleMood(): void {
    const index = MOODS.indexOf(this.mood());
    this.mood.set(MOODS[(index + 1) % MOODS.length]);
    this.room.setMood(this.mood());
    this.triggerMove(this.mood() === "hype" ? "jump" : "wave");
  }

  cyclePalette(): void {
    const palettes = Object.keys(PALETTES) as StagePalette[];
    const index = palettes.indexOf(this.palette());
    this.palette.set(palettes[(index + 1) % palettes.length]);
    this.applyPalette();
  }

  toggleAutoOrbit(): void {
    this.autoOrbit.update((value) => !value);
  }

  toggleParticles(): void {
    this.particlesOn.update((value) => !value);
    if (this.particles) this.particles.visible = this.particlesOn();
  }

  resetCamera(): void {
    this.orbit.azimuth = 0.34;
    this.orbit.polar = 1.33;
    this.orbit.radius = this.frameRadius;
    this.autoOrbit.set(!this.reducedMotion);
    this.pointers.clear();
    this.dragPointer = null;
  }

  /**
   * Frame the stage around a performer, or restore the built-in view when given
   * null. The built-in performer keeps the stage's default distance; an import
   * that overflows the performer slot — a sofa is nearly three times wider than
   * it is tall — pulls the camera back until the whole model fits.
   */
  private frameStage(extents: StageExtents | null): void {
    this.stageExtents = extents;
    this.applyStageFloor();
    const distance = this.framedRadius();
    const limits = orbitLimitsFor(distance);
    this.frameRadius = distance;
    this.minOrbitRadius = limits.min;
    this.maxOrbitRadius = limits.max;
    this.orbit.radius = distance;
    this.smoothOrbit.radius = distance;
    this.applyStageDepth();
  }

  private framedRadius(): number {
    const camera = this.camera;
    if (!this.stageExtents || !camera) return DEFAULT_ORBIT_RADIUS;
    const distance = stageCameraDistance(
      this.stageExtents,
      camera.fov,
      camera.aspect,
    );
    // Never move closer than the stage's own view: a performer that already
    // fits should look exactly as it always has.
    return Math.max(DEFAULT_ORBIT_RADIUS, distance);
  }

  /** Grow the floor and its light rings under a performer too wide for the stage. */
  private applyStageFloor(): void {
    this.floorScale = stageFloorScale(this.stageExtents);
    this.floorMesh?.scale.set(this.floorScale, this.floorScale, 1);
    const rings = stageBarRings(this.stageExtents, this.floorScale);
    this.barInnerRadius = rings.inner;
    this.barOuterRadius = rings.outer;
  }

  /** Keep the fog behind the performer when the camera has to pull back. */
  private applyStageDepth(): void {
    if (!this.fog) return;
    const { near, far } = stageFogRange(this.frameRadius);
    this.fog.near = near;
    this.fog.far = far;
  }

  /**
   * A narrower stage needs a longer view for a wide performer, so the framed
   * distance follows the canvas — unless the artist has zoomed away from it.
   */
  private refitStageToViewport(): void {
    if (!this.stageExtents || !this.camera) return;
    const wasFramed = Math.abs(this.orbit.radius - this.frameRadius) < 0.01;
    const distance = this.framedRadius();
    const limits = orbitLimitsFor(distance);
    this.frameRadius = distance;
    this.minOrbitRadius = limits.min;
    this.maxOrbitRadius = limits.max;
    if (wasFramed) {
      this.orbit.radius = distance;
      this.smoothOrbit.radius = distance;
    } else {
      this.orbit.radius = this.clamp(this.orbit.radius, limits.min, limits.max);
    }
    this.applyStageDepth();
  }

  onCharacterFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void this.importCharacter(file);
  }

  onDragEnter(event: DragEvent): void {
    if (!this.hasDraggedFiles(event)) return;
    event.preventDefault();
    this.dragDepth += 1;
    this.dragActive.set(true);
  }

  onDragOver(event: DragEvent): void {
    if (!this.hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }

  onDragLeave(event: DragEvent): void {
    if (!this.dragActive()) return;
    if (this.hasDraggedFiles(event)) event.preventDefault();
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0) this.dragActive.set(false);
  }

  onDrop(event: DragEvent): void {
    if (!this.dragActive() && !this.hasDraggedFiles(event)) return;
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    this.resetDrag();
    if (file) void this.importCharacter(file);
  }

  toggleLibrary(): void {
    this.libraryOpen.update((open) => !open);
    if (this.libraryOpen()) void this.library.refresh();
  }

  async useSavedCharacter(model: SavedCharacterModel): Promise<void> {
    if (this.characterLoading()) return;
    const file = await this.library.load(model.id);
    if (this.destroyed) return;
    if (!file) {
      this.setCharacterStatus(
        "That saved performer could not be read from this browser.",
        true,
      );
      return;
    }
    this.libraryOpen.set(false);
    await this.importCharacter(file);
  }

  async removeSavedCharacter(model: SavedCharacterModel): Promise<void> {
    await this.library.remove(model.id);
    if (this.destroyed) return;
    this.setCharacterStatus(`Removed ${model.name} from the library.`);
  }

  formatSize(bytes: number): string {
    if (bytes >= 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  async importCharacter(file: File): Promise<void> {
    const problem = this.characterFileError(file);
    if (problem) {
      this.setCharacterStatus(problem, true);
      return;
    }
    if (!this.ready() || !this.avatar) {
      this.setCharacterStatus(
        "The 3D stage is unavailable, so the character cannot be mounted.",
        true,
      );
      return;
    }

    const token = ++this.importToken;
    this.characterLoading.set(true);
    this.setCharacterStatus("IMPORTING CHARACTER…", false, false);

    try {
      const buffer = await file.arrayBuffer();
      if (token !== this.importToken || this.destroyed) return;
      const { GLTFLoader } =
        await import("three/examples/jsm/loaders/GLTFLoader.js");
      if (token !== this.importToken || this.destroyed) return;
      const gltf = await new Promise<Gltf>((resolve, reject) => {
        new GLTFLoader().parse(buffer, "", resolve, reject);
      });
      if (token !== this.importToken || this.destroyed) {
        this.disposeObject(gltf.scene);
        return;
      }
      const clipCount = this.mountCharacter(gltf, file.name);
      // Saved after mounting so the library never lists a model the stage
      // refused to render, and so the entry can carry its own portrait.
      const thumbnail = this.captureCharacterThumbnail();
      void this.library.save(file, clipCount, thumbnail ?? undefined);
    } catch (error) {
      if (token !== this.importToken || this.destroyed) return;
      const message = error instanceof Error ? error.message : "";
      this.setCharacterStatus(
        /draco|meshopt/i.test(message)
          ? "This GLB uses compression. Export an uncompressed GLB, then try again."
          : "Could not read that GLB. Try a rigged, uncompressed .glb file.",
        true,
      );
    } finally {
      if (token === this.importToken) this.characterLoading.set(false);
    }
  }

  restoreBuiltIn(): void {
    this.importToken += 1;
    this.characterLoading.set(false);
    this.removeImportedModel();
    this.frameStage(null);
    this.importedCharacter.set(false);
    this.characterName.set("");
    this.lastGesture.set(null);
    this.gesture = null;
    this.applyAvatarDesign(this.avatars.design());
    this.setCharacterStatus("BUILT-IN PERFORMER");
  }

  triggerMove(move?: StageMove): void {
    const type =
      move ?? MOVES[Math.floor(Math.random() * MOVES.length)]?.id ?? "wave";
    const durations: Record<StageMove, number> = {
      wave: 2.2,
      point: 1.8,
      spin: 1.35,
      jump: 1.0,
    };
    this.gesture = {
      type,
      start: this.elapsed,
      duration: durations[type],
    };
    this.lastGesture.set(type);
    this.playCharacterMove(type);
    // Peers in the live room see the same move on their own stage.
    this.room.shareGesture(type);
  }

  onPointerDown(event: PointerEvent): void {
    const canvas = this.surfaceRef.nativeElement;
    canvas.focus({ preventScroll: true });
    this.pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    this.dragDistance = 0;
    this.dragPointer = event.pointerId;
    this.autoOrbit.set(false);
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* Pointer capture is unavailable in some webviews. */
    }
    if (this.pointers.size === 2) {
      this.pinchDistance = this.pointerDistance();
      this.dragPointer = null;
    }
  }

  onPointerMove(event: PointerEvent): void {
    const previous = this.pointers.get(event.pointerId);
    if (!previous) return;
    const dx = event.clientX - previous.x;
    const dy = event.clientY - previous.y;
    this.pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });

    if (this.pointers.size >= 2) {
      const nextDistance = this.pointerDistance();
      if (this.pinchDistance > 0) {
        const ratio = this.pinchDistance / Math.max(1, nextDistance);
        this.orbit.radius = this.clamp(
          this.orbit.radius * ratio,
          this.minOrbitRadius,
          this.maxOrbitRadius,
        );
      }
      this.pinchDistance = nextDistance;
      return;
    }

    if (this.dragPointer !== event.pointerId) return;
    this.dragDistance += Math.abs(dx) + Math.abs(dy);
    this.orbit.azimuth -= dx * 0.007;
    this.orbit.polar = this.clamp(this.orbit.polar + dy * 0.005, 0.72, 1.52);
  }

  onPointerUp(event: PointerEvent): void {
    const wasTap =
      this.pointers.size === 1 &&
      this.dragPointer === event.pointerId &&
      this.dragDistance < 8;
    this.pointers.delete(event.pointerId);
    if (this.pointers.size === 0) {
      this.dragPointer = null;
      this.pinchDistance = 0;
    }
    if (wasTap) this.pickAvatar(event);
  }

  onPointerCancel(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) this.pinchDistance = 0;
    if (this.pointers.size === 0) this.dragPointer = null;
  }

  onWheel(event: WheelEvent): void {
    event.preventDefault();
    this.orbit.radius = this.clamp(
      this.orbit.radius + event.deltaY * 0.0025,
      this.minOrbitRadius,
      this.maxOrbitRadius,
    );
  }

  onKeydown(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    if (this.room.joined() && ["w", "a", "s", "d"].includes(key)) {
      event.preventDefault();
      this.pressedKeys.add(key);
      return;
    }
    if (event.key === "Shift") {
      this.pressedKeys.add("shift");
      return;
    }
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        this.orbit.azimuth += 0.16;
        this.autoOrbit.set(false);
        break;
      case "ArrowRight":
        event.preventDefault();
        this.orbit.azimuth -= 0.16;
        this.autoOrbit.set(false);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.orbit.polar = this.clamp(this.orbit.polar - 0.08, 0.72, 1.52);
        break;
      case "ArrowDown":
        event.preventDefault();
        this.orbit.polar = this.clamp(this.orbit.polar + 0.08, 0.72, 1.52);
        break;
      case "+":
      case "=":
        event.preventDefault();
        this.orbit.radius = this.clamp(
          this.orbit.radius - 0.4,
          this.minOrbitRadius,
          this.maxOrbitRadius,
        );
        break;
      case "-":
        event.preventDefault();
        this.orbit.radius = this.clamp(
          this.orbit.radius + 0.4,
          this.minOrbitRadius,
          this.maxOrbitRadius,
        );
        break;
      case " ":
      case "Enter":
        event.preventDefault();
        this.triggerMove();
        break;
      case "Escape":
        if (this.dismissible) {
          event.preventDefault();
          this.dismiss.emit();
        }
        break;
      default:
        break;
    }
  }

  onKeyup(event: KeyboardEvent): void {
    this.pressedKeys.delete(event.key.toLowerCase());
    if (event.key === "Shift") this.pressedKeys.delete("shift");
  }

  /** A canvas that loses focus must not keep walking in the background. */
  onStageBlur(): void {
    this.pressedKeys.clear();
  }

  onStickDown(event: PointerEvent): void {
    if (!this.room.joined()) return;
    event.preventDefault();
    this.joystickPointer = event.pointerId;
    const surface = event.currentTarget as HTMLElement;
    try {
      surface.setPointerCapture(event.pointerId);
    } catch {
      /* Pointer capture is unavailable in some webviews. */
    }
    this.updateJoystick(event);
  }

  onStickMove(event: PointerEvent): void {
    if (this.joystickPointer !== event.pointerId) return;
    event.preventDefault();
    this.updateJoystick(event);
  }

  onStickUp(event: PointerEvent): void {
    if (this.joystickPointer !== event.pointerId) return;
    this.joystickPointer = null;
    this.joystick.x = 0;
    this.joystick.y = 0;
    this.stickKnob.set({ x: 0, y: 0 });
  }

  private updateJoystick(event: PointerEvent): void {
    const surface = event.currentTarget as HTMLElement;
    const rect = surface.getBoundingClientRect();
    const max = Math.max(1, rect.width / 2 - 10);
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const length = Math.hypot(dx, dy);
    const scale = length > max ? max / length : 1;
    const knobX = dx * scale;
    const knobY = dy * scale;
    this.stickKnob.set({ x: knobX, y: knobY });
    const nx = knobX / max;
    const ny = knobY / max;
    // A small dead zone stops a resting thumb from drifting.
    if (Math.hypot(nx, ny) < 0.18) {
      this.joystick.x = 0;
      this.joystick.y = 0;
      return;
    }
    this.joystick.x = nx;
    this.joystick.y = ny;
  }

  // ── Avatar designer ─────────────────────────────────────

  toggleDesigner(): void {
    this.designerOpen.update((open) => !open);
    if (this.designerOpen()) this.roomOpen.set(false);
  }

  toggleRoom(): void {
    this.roomOpen.update((open) => !open);
    if (this.roomOpen()) {
      this.designerOpen.set(false);
      // Open the room panel with a current directory, not the last list.
      this.room.refreshRooms();
    }
  }

  setDesignName(value: string): void {
    this.avatars.update({ name: value });
  }

  setDesignColor(key: keyof AvatarDesign, value: string): void {
    this.avatars.update({ [key]: value } as Partial<AvatarDesign>);
  }

  setDesignMetric(
    key: "height" | "build" | "aura",
    value: string | number,
  ): void {
    this.avatars.update({ [key]: Number(value) } as Partial<AvatarDesign>);
  }

  setAccessory(value: string): void {
    this.avatars.update({ accessory: value as AvatarAccessory });
  }

  applyPreset(id: string): void {
    this.avatars.applyPreset(id);
  }

  resetDesign(): void {
    this.avatars.reset();
  }

  // ── Live rooms ──────────────────────────────────────────

  joinRoom(code: string, audience = false): void {
    if (!this.room.join(code, { audience })) return;
    this.resetLocalMovement();
    this.room.setLocalPose(this.localPose, true);
    // Hand the keyboard back to the stage so WASD walks without a second click.
    this.surfaceRef?.nativeElement.focus({ preventScroll: true });
  }

  joinRoomAsAudience(code: string): void {
    this.joinRoom(code, true);
  }

  leaveRoom(): void {
    this.voice.disable();
    this.recorder.stop();
    this.room.leave();
    this.resetLocalMovement();
  }

  toggleHosting(): void {
    this.room.toggleHosting();
  }

  setNowPlaying(value: string): void {
    this.room.setNowPlayingTitle(value);
  }

  sendRoomChat(value: string): void {
    this.room.sendChat(value);
  }

  /** Switch between performing on the floor and watching from the edge. */
  toggleAudience(): void {
    this.room.setAudience(!this.room.audience());
    this.resetLocalMovement();
  }

  toggleVoice(): void {
    if (this.voice.enabled() || this.voice.busy()) {
      this.voice.disable();
      return;
    }
    void this.voice.enable();
  }

  toggleRecording(): void {
    if (this.recorder.recording()) {
      this.recorder.stop();
      return;
    }
    this.recorder.start();
  }

  exportRecording(): void {
    this.recorder.exportRecording();
  }

  toggleReplay(): void {
    if (this.recorder.replayRunning()) this.recorder.endReplay();
    else this.recorder.beginReplay();
  }

  copyInvite(): void {
    void this.room.copyInviteLink();
  }

  refreshRooms(): void {
    this.room.refreshRooms();
  }

  setRoomLocked(locked: boolean): void {
    this.room.setLocked(locked);
  }

  toggleArtistMuted(userId: string, muted: boolean): void {
    this.room.setMuted(userId, !muted);
  }

  removeArtist(userId: string): void {
    this.room.removeArtist(userId);
  }

  isBlockedArtist(userId: string): boolean {
    return this.room.isBlocked(userId);
  }

  /** Paint the saved design onto the built-in performer. */
  private applyAvatarDesign(design: AvatarDesign): void {
    if (!this.three) return;
    this.appliedDesign = design;
    const trimGlow = 1 + design.aura * 2.2;

    this.suitMaterial?.color.set(design.suitColor);
    this.panelMaterial?.color.set(design.panelColor);
    if (this.trimMaterial) {
      this.trimMaterial.color.set(design.glowColor);
      this.trimMaterial.emissive.set(design.glowColor);
      this.trimMaterial.emissiveIntensity = trimGlow;
    }
    if (this.accentMaterial) {
      this.accentMaterial.color.set(design.accentColor);
      this.accentMaterial.emissive.set(design.accentColor);
      this.accentMaterial.emissiveIntensity = trimGlow;
    }
    this.visorMaterial?.color.set(design.visorColor);
    this.bootSoleMaterial?.color.set(design.glowColor);

    this.avatar?.scale.set(design.build, design.height, design.build);

    for (const [id, node] of this.accessoryNodes) {
      node.visible = id === design.accessory;
    }
    for (const light of this.accessoryLights) {
      light.color.set(design.glowColor);
    }

    if (this.nameSprite) {
      this.nameSprite.visible = !!design.name;
      this.nameSprite.position.set(0, 2.95 * design.height, 0);
    }
    this.updateNameLabel(design.name, design.glowColor);
  }

  /** Build a canvas-drawn name plate that always faces the camera. */
  private buildLabelSprite(
    text: string,
    color: string,
  ): { sprite: Sprite; canvas: HTMLCanvasElement; texture: CanvasTexture } | null {
    const three = this.three;
    if (!three || typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 48;
    const texture = new three.CanvasTexture(canvas);
    texture.colorSpace = three.SRGBColorSpace;
    const material = new three.SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    const sprite = new three.Sprite(material);
    sprite.scale.set(1.45, 0.27, 1);
    this.drawLabel(canvas, text, color);
    return { sprite, canvas, texture };
  }

  private drawLabel(
    canvas: HTMLCanvasElement,
    text: string,
    color: string,
  ): void {
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!text) return;
    context.fillStyle = "rgba(4, 8, 15, 0.78)";
    context.fillRect(32, 10, canvas.width - 64, 28);
    context.strokeStyle = color;
    context.lineWidth = 2;
    context.strokeRect(32, 10, canvas.width - 64, 28);
    context.fillStyle = "#effcff";
    context.font = "900 18px system-ui, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text.toUpperCase(), canvas.width / 2, 24);
  }

  private updateNameLabel(text: string, color: string): void {
    if (!this.nameSprite) return;
    if (this.nameLabel === text && this.nameColor === color) return;
    this.nameLabel = text;
    this.nameColor = color;
    if (!this.nameCanvas || !this.nameTexture) return;
    this.drawLabel(this.nameCanvas, text, color);
    this.nameTexture.needsUpdate = true;
  }

  // ── Remote performers (live rooms) ──────────────────────

  private syncRemotePerformers(artists: readonly StageRemoteArtist[]): void {
    const three = this.three;
    const scene = this.scene;
    if (!three || !scene) return;

    const seen = new Set<string>();
    for (const artist of artists) {
      seen.add(artist.userId);
      let performer = this.remotePerformers.get(artist.userId);
      if (!performer) {
        performer = this.createRemotePerformer(artist, three);
        this.remotePerformers.set(artist.userId, performer);
      }
      this.applyRemoteDesign(performer, artist);
      if (
        artist.pose &&
        (!performer.hasRemotePose || artist.pose.seq !== performer.poseSeq)
      ) {
        // A peer's first real pose is where they already are (a replay after a
        // stray leave must not look like walking back in from the ring); after
        // that, ease from what is on screen so delayed packets stay smooth.
        const snap = !performer.hasRemotePose;
        performer.poseFrom = snap ? artist.pose : { ...performer.pose };
        performer.poseTo = artist.pose;
        performer.poseStart = snap
          ? this.elapsed - STAGE_INTERPOLATION_SECONDS
          : this.elapsed;
        performer.poseSeq = artist.pose.seq;
        performer.hasRemotePose = true;
      }
      const gestureSeq = artist.gestureSeq ?? 0;
      if (
        gestureSeq !== performer.gestureSeq ||
        artist.gesture !== performer.gesture
      ) {
        performer.gesture = artist.gesture;
        performer.gestureSeq = gestureSeq;
        performer.gestureStart = this.elapsed;
      }
      this.updateRemoteLabel(performer, artist.artistName, artist.design.glowColor);
    }

    for (const [id, performer] of this.remotePerformers) {
      if (seen.has(id)) continue;
      scene.remove(performer.group);
      this.disposeObject(performer.group);
      this.remotePerformers.delete(id);
    }

  }

  private createRemotePerformer(
    artist: StageRemoteArtist,
    three: ThreeModule,
  ): RemotePerformer {
    const design = artist.design;
    const group = new three.Group();
    group.name = `stage-peer-${artist.userId}`;
    const body = new three.Group();
    group.add(body);

    const suit = new three.MeshStandardMaterial({
      color: design.suitColor,
      metalness: 0.6,
      roughness: 0.4,
    });
    const panel = new three.MeshStandardMaterial({
      color: design.panelColor,
      metalness: 0.5,
      roughness: 0.45,
    });
    const glow = new three.MeshBasicMaterial({
      color: design.glowColor,
      toneMapped: false,
    });
    const visor = new three.MeshBasicMaterial({
      color: design.visorColor,
      toneMapped: false,
    });

    const torso = new three.Mesh(
      new three.CapsuleGeometry(0.2, 0.46, 6, 14),
      suit,
    );
    torso.position.y = 1.12;
    body.add(torso);

    const belt = new three.Mesh(new three.BoxGeometry(0.3, 0.05, 0.2), panel);
    belt.position.y = 0.84;
    body.add(belt);

    const chest = new three.Mesh(new three.BoxGeometry(0.2, 0.05, 0.02), glow);
    chest.position.set(0, 1.22, 0.19);
    body.add(chest);

    const head = new three.Group();
    head.position.y = 1.58;
    body.add(head);
    head.add(new three.Mesh(new three.SphereGeometry(0.17, 18, 14), suit));
    const face = new three.Mesh(
      new three.BoxGeometry(0.22, 0.055, 0.05),
      visor,
    );
    face.position.set(0, 0.01, 0.16);
    head.add(face);

    const arms: Group[] = [];
    for (const side of [-1, 1] as const) {
      const arm = new three.Group();
      arm.position.set(side * 0.27, 1.32, 0);
      body.add(arm);
      const limb = new three.Mesh(
        new three.CapsuleGeometry(0.055, 0.34, 5, 10),
        suit,
      );
      limb.position.y = -0.2;
      arm.add(limb);
      const cuff = new three.Mesh(
        new three.TorusGeometry(0.06, 0.009, 5, 14),
        glow,
      );
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = -0.36;
      arm.add(cuff);
      arms.push(arm);
    }

    const legs: Group[] = [];
    for (const side of [-1, 1] as const) {
      // Pivot at the hip so a walk cycle swings from the right place.
      const leg = new three.Group();
      leg.position.set(side * 0.11, 0.72, 0);
      const shin = new three.Mesh(
        new three.CapsuleGeometry(0.075, 0.4, 5, 10),
        panel,
      );
      shin.position.y = -0.3;
      leg.add(shin);
      body.add(leg);
      legs.push(leg);
    }

    const ring = new three.Mesh(
      new three.TorusGeometry(0.3, 0.01, 5, 32),
      glow,
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.012;
    group.add(ring);

    const label = this.buildLabelSprite(artist.artistName, design.glowColor);
    if (label) {
      label.sprite.position.set(0, 2.2, 0);
      group.add(label.sprite);
    }

    const pose = artist.pose ?? defaultStagePose(artist.userId);
    group.position.set(pose.x, 0, pose.z);
    group.rotation.y = pose.heading;
    this.scene?.add(group);
    return {
      userId: artist.userId,
      group,
      body,
      head,
      leftArm: arms[0],
      rightArm: arms[1],
      leftLeg: legs[0],
      rightLeg: legs[1],
      suit,
      panel,
      glow,
      visor,
      label: label?.sprite ?? null,
      labelCanvas: label?.canvas ?? null,
      labelTexture: label?.texture ?? null,
      labelText: artist.artistName,
      designHeight: design.height,
      gesture: artist.gesture,
      gestureStart: this.elapsed,
      gestureSeq: artist.gestureSeq ?? 0,
      phase: Math.random() * Math.PI * 2,
      pose,
      poseFrom: pose,
      poseTo: pose,
      poseStart: this.elapsed,
      poseSeq: pose.seq,
      hasRemotePose: Boolean(artist.pose),
      walkPhase: Math.random() * Math.PI * 2,
    };
  }

  private applyRemoteDesign(
    performer: RemotePerformer,
    artist: StageRemoteArtist,
  ): void {
    performer.suit.color.set(artist.design.suitColor);
    performer.panel.color.set(artist.design.panelColor);
    performer.glow.color.set(artist.design.glowColor);
    performer.visor.color.set(artist.design.visorColor);
    performer.body.scale.set(
      artist.design.build,
      artist.design.height,
      artist.design.build,
    );
    performer.designHeight = artist.design.height;
    if (performer.label) {
      performer.label.position.y = 2.2 * artist.design.height;
    }
  }

  private updateRemoteLabel(
    performer: RemotePerformer,
    name: string,
    color: string,
  ): void {
    if (!performer.labelCanvas || !performer.labelTexture) return;
    if (
      performer.labelText === name &&
      performer.labelCanvas.dataset.color === color
    ) {
      return;
    }
    performer.labelCanvas.dataset.color = color;
    this.drawLabel(performer.labelCanvas, name, color);
    performer.labelTexture.needsUpdate = true;
    performer.labelText = name;
  }

  private animateRemotePerformers(delta: number): void {
    for (const performer of this.remotePerformers.values()) {
      const progress = Math.max(
        0,
        Math.min(
          1,
          (this.elapsed - performer.poseStart) / STAGE_INTERPOLATION_SECONDS,
        ),
      );
      let pose: StagePose;
      const replayed = this.recorder.replayRunning()
        ? this.recorder.poseAt(performer.userId, this.recorder.replayNow())
        : null;
      if (replayed) {
        // Replay replaces the live packet with the recorded sample, so the
        // same stage shows the session again without a second room.
        pose = { ...performer.poseTo, ...replayed };
      } else if (progress >= 1) {
        // Late relay: keep the walk moving for a short, decaying moment
        // instead of freezing and then jumping to the next packet.
        const age =
          (Date.now() - (performer.poseTo.ts ?? Date.now())) / 1000 -
          STAGE_INTERPOLATION_SECONDS;
        pose = extrapolateStagePose(
          performer.poseTo,
          Math.min(STAGE_EXTRAPOLATION_SECONDS, Math.max(0, age)),
        );
      } else {
        pose = interpolateStagePose(
          performer.poseFrom,
          performer.poseTo,
          progress,
        );
      }
      performer.pose = pose;
      performer.group.position.set(pose.x, 0, pose.z);
      performer.group.rotation.y = pose.heading;

      const beat = this.beatClock + performer.phase;
      const swing = Math.sin(beat * Math.PI);
      performer.head.rotation.y =
        Math.sin(beat * Math.PI * 0.5 + 0.4) * 0.18;

      if (isStagePoseMoving(pose)) {
        performer.walkPhase += delta * pose.speed * 5;
        const walk = Math.sin(performer.walkPhase);
        const stride = Math.min(1, pose.speed / STAGE_WALK_SPEED);
        performer.leftLeg.rotation.x = walk * 0.55 * stride;
        performer.rightLeg.rotation.x = -walk * 0.55 * stride;
        performer.leftArm.rotation.set(-walk * 0.48 * stride, 0, 0);
        performer.rightArm.rotation.set(walk * 0.48 * stride, 0, 0);
        performer.body.position.y = Math.abs(walk) * 0.035 * stride;
        performer.body.rotation.y = 0;
        performer.body.rotation.z = walk * 0.025 * stride;
      } else {
        performer.leftLeg.rotation.x = 0;
        performer.rightLeg.rotation.x = 0;
        performer.body.position.y =
          Math.abs(swing) * (0.012 + this.visualEnergy * 0.03);
        performer.body.rotation.y = Math.sin(beat * Math.PI * 0.5) * 0.12;
        performer.body.rotation.z = 0;
        performer.leftArm.rotation.set(swing * 0.32, 0, 0);
        performer.rightArm.rotation.set(-swing * 0.32, 0, 0);
      }

      if (!performer.gesture) continue;
      const gestureProgress = (this.elapsed - performer.gestureStart) / 1.5;
      if (gestureProgress >= 1) {
        performer.gesture = null;
        continue;
      }
      const envelope = Math.sin(gestureProgress * Math.PI);
      switch (performer.gesture) {
        case "wave":
          performer.rightArm.rotation.z = 2.1 * envelope;
          performer.rightArm.rotation.x = -0.2 * envelope;
          break;
        case "point":
          performer.rightArm.rotation.x = -1.4 * envelope;
          break;
        case "spin":
          performer.body.rotation.y += gestureProgress * Math.PI * 2;
          break;
        case "jump":
          performer.body.position.y += envelope * 0.32;
          break;
        default:
          break;
      }
    }
  }

  private characterFileError(file: File): string | null {
    const isGlb =
      file.name.toLowerCase().endsWith(".glb") ||
      file.type === "model/gltf-binary";
    if (!isGlb) {
      return "Choose a .glb file. A .gltf file often needs external textures and buffers.";
    }
    if (file.size === 0) return "That GLB is empty.";
    if (file.size > MAX_CHARACTER_BYTES) {
      return "That GLB is larger than 30 MB. Compress the model or remove unused textures.";
    }
    return null;
  }

  private hasDraggedFiles(event: DragEvent): boolean {
    const types = event.dataTransfer?.types;
    return !!types && Array.from(types).includes("Files");
  }

  private resetDrag(): void {
    this.dragDepth = 0;
    this.dragActive.set(false);
  }

  private async initialize3d(): Promise<void> {
    try {
      const THREE = await import("three");
      if (this.destroyed) return;
      this.three = THREE;
      this.buildStage(THREE);
      this.ready.set(true);
      this.lastFrame = performance.now();
      this.zone.runOutsideAngular(() => {
        this.frameId = requestAnimationFrame(this.frame);
      });
    } catch {
      this.fallbackReason.set(
        "The 3D stage needs WebGL. Your browser or device has not exposed a usable graphics context.",
      );
    }
  }

  private buildStage(THREE: ThreeModule): void {
    const canvas = this.surfaceRef.nativeElement;
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    const palette = PALETTES[this.palette()];
    const background = new THREE.Color(palette.background);
    const fogRange = stageFogRange(DEFAULT_ORBIT_RADIUS);
    const fog = new THREE.Fog(palette.fog, fogRange.near, fogRange.far);
    scene.background = background;
    scene.fog = fog;
    this.scene = scene;
    this.backgroundColor = background;
    this.fog = fog;

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 80);
    this.raycaster = new THREE.Raycaster();
    this.pointerNdc = new THREE.Vector2();

    this.buildLights(THREE);
    this.buildRoom(THREE);
    this.buildAvatar(THREE);
    this.applyAvatarDesign(this.avatars.design());
    this.buildSpectrum(THREE);
    this.buildWaveforms(THREE);
    this.buildParticles(THREE);
    this.applyPalette();
    this.resize();
    renderer.render(scene, this.camera);
  }

  private buildLights(THREE: ThreeModule): void {
    const scene = this.scene!;
    const palette = PALETTES[this.palette()];

    scene.add(new THREE.HemisphereLight(0x9cefff, 0x05070d, 1.35));

    const key = new THREE.SpotLight(
      palette.key,
      22,
      16,
      Math.PI / 5,
      0.55,
      1.1,
    );
    key.position.set(3.2, 5.6, 4.2);
    key.target.position.set(0, 1.2, 0);
    scene.add(key, key.target);
    this.keyLight = key;

    const rim = new THREE.PointLight(palette.accent, 24, 10, 1.3);
    rim.position.set(-2.9, 2.5, -2);
    scene.add(rim);
    this.rimLight = rim;

    const fill = new THREE.PointLight(palette.primary, 14, 9, 1.4);
    fill.position.set(2.5, 1.4, 2.8);
    scene.add(fill);
    this.fillLight = fill;
  }

  private buildRoom(THREE: ThreeModule): void {
    const scene = this.scene!;
    const palette = PALETTES[this.palette()];

    const floorMaterial = new THREE.MeshStandardMaterial({
      color: 0x07101a,
      metalness: 0.72,
      roughness: 0.42,
      emissive: palette.primary,
      emissiveIntensity: 0.06,
    });
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(BASE_FLOOR_RADIUS, 72),
      floorMaterial,
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.015;
    scene.add(floor);
    this.floorMaterial = floorMaterial;
    this.floorMesh = floor;

    const grid = new THREE.GridHelper(18, 36, palette.primary, 0x12303a);
    grid.position.y = 0.002;
    const gridMaterials = Array.isArray(grid.material)
      ? grid.material
      : [grid.material];
    for (const material of gridMaterials) {
      material.transparent = true;
      material.opacity = 0.38;
    }
    scene.add(grid);

    for (const [radius, material, opacity] of [
      [1.28, palette.primary, 0.62],
      [1.92, palette.secondary, 0.42],
      [2.7, palette.accent, 0.3],
    ] as const) {
      const ringMaterial = new THREE.MeshBasicMaterial({
        color: material,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius, 0.014, 6, 120),
        ringMaterial,
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.012;
      scene.add(ring);
      this.ringMeshes.push(ring);
      this.ringMaterials.push(ringMaterial);
      this.primaryBasics.push(ringMaterial);
    }

    const haloMaterial = new THREE.MeshBasicMaterial({
      color: palette.secondary,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(2.35, 0.015, 6, 140),
      haloMaterial,
    );
    halo.position.set(0, 1.55, -1.15);
    scene.add(halo);
    this.halo = halo;
    this.haloMaterial = haloMaterial;
    this.primaryBasics.push(haloMaterial);

    const innerHaloMaterial = new THREE.MeshBasicMaterial({
      color: palette.accent,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerHalo = new THREE.Mesh(
      new THREE.TorusGeometry(1.82, 0.01, 6, 120),
      innerHaloMaterial,
    );
    innerHalo.position.set(0, 1.55, -1.18);
    scene.add(innerHalo);
    this.innerHalo = innerHalo;
    this.innerHaloMaterial = innerHaloMaterial;
    this.accentBasics.push(innerHaloMaterial);

    for (const [x, color] of [
      [-2.8, palette.primary],
      [2.8, palette.accent],
    ] as const) {
      const barMaterial = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const bar = new THREE.Mesh(
        new THREE.BoxGeometry(0.035, 4.2, 0.035),
        barMaterial,
      );
      bar.position.set(x, 2.05, -1.7);
      scene.add(bar);
      if (x < 0) this.primaryBasics.push(barMaterial);
      else this.accentBasics.push(barMaterial);
    }
  }

  private buildAvatar(THREE: ThreeModule): void {
    const scene = this.scene!;
    const palette = PALETTES[this.palette()];
    const suit = new THREE.MeshStandardMaterial({
      color: 0x151b2c,
      metalness: 0.7,
      roughness: 0.3,
    });
    const panel = new THREE.MeshStandardMaterial({
      color: 0x222b45,
      metalness: 0.55,
      roughness: 0.38,
    });
    const trim = new THREE.MeshStandardMaterial({
      color: palette.primary,
      emissive: palette.primary,
      emissiveIntensity: 1.9,
      metalness: 0.4,
      roughness: 0.24,
    });
    const accent = new THREE.MeshStandardMaterial({
      color: palette.accent,
      emissive: palette.accent,
      emissiveIntensity: 2.2,
      metalness: 0.3,
      roughness: 0.24,
    });
    const visor = new THREE.MeshBasicMaterial({
      color: palette.secondary,
      toneMapped: false,
    });
    const bootSole = new THREE.MeshBasicMaterial({
      color: palette.secondary,
      transparent: true,
      opacity: 0.9,
    });

    // The performer's identity is owned by the avatar designer, not by the
    // stage palette: costume colours must survive a colour-cycle change.
    this.suitMaterial = suit;
    this.panelMaterial = panel;
    this.trimMaterial = trim;
    this.accentMaterial = accent;
    this.visorMaterial = visor;
    this.bootSoleMaterial = bootSole;

    const root = new THREE.Group();
    root.name = "stage-performer";
    scene.add(root);
    this.avatar = root;

    const hips = new THREE.Group();
    hips.position.y = 0.93;
    root.add(hips);

    const hipMesh = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.19, 0.16, 6, 14),
      suit,
    );
    hips.add(hipMesh);

    const belt = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.25), panel);
    belt.position.y = 0.04;
    hips.add(belt);

    const buckle = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.035, 0.02),
      accent,
    );
    buckle.position.set(0, 0.04, 0.14);
    hips.add(buckle);

    const torso = new THREE.Group();
    torso.position.y = 0.07;
    hips.add(torso);

    const torsoMesh = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.27, 0.38, 7, 18),
      suit,
    );
    torsoMesh.position.y = 0.36;
    torso.add(torsoMesh);

    const chest = new THREE.Mesh(
      new THREE.BoxGeometry(0.34, 0.24, 0.06),
      panel,
    );
    chest.position.set(0, 0.43, 0.23);
    torso.add(chest);

    for (const [y, width, material] of [
      [0.49, 0.24, trim],
      [0.43, 0.18, accent],
      [0.37, 0.12, trim],
    ] as const) {
      const light = new THREE.Mesh(
        new THREE.BoxGeometry(width, 0.012, 0.012),
        material,
      );
      light.position.set(0, y, 0.266);
      torso.add(light);
    }

    const collar = new THREE.Mesh(
      new THREE.TorusGeometry(0.18, 0.014, 6, 24),
      trim,
    );
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 0.82;
    torso.add(collar);

    const neck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.07, 0.08, 0.12, 10),
      panel,
    );
    neck.position.y = 0.91;
    torso.add(neck);

    const head = new THREE.Group();
    head.position.y = 1.04;
    torso.add(head);

    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.245, 24, 18), suit);
    skull.scale.set(1, 1.04, 0.94);
    head.add(skull);

    const visorMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.31, 0.075, 0.06),
      visor,
    );
    visorMesh.position.set(0, 0.02, 0.238);
    head.add(visorMesh);

    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(
        new THREE.CylinderGeometry(0.065, 0.065, 0.05, 14),
        panel,
      );
      ear.rotation.z = Math.PI / 2;
      ear.position.set(side * 0.235, 0.01, 0);
      head.add(ear);

      const earLight = new THREE.Mesh(
        new THREE.TorusGeometry(0.052, 0.009, 6, 16),
        side < 0 ? accent : trim,
      );
      earLight.position.set(side * 0.262, 0.01, 0);
      earLight.rotation.y = Math.PI / 2;
      head.add(earLight);
    }

    // ── Accessories ──
    // Every accessory is built once and toggled by the designer, so switching
    // looks never rebuilds the rig or drops the animation joints.
    const accessoryRoot = new THREE.Group();
    head.add(accessoryRoot);

    const glowMaterial = (color: number): BasicMaterial => {
      const material = new THREE.MeshBasicMaterial({
        color,
        toneMapped: false,
      });
      this.accessoryLights.push(material);
      return material;
    };

    const antennaNode = new THREE.Group();
    const antenna = new THREE.Mesh(
      new THREE.CylinderGeometry(0.008, 0.012, 0.18, 6),
      trim,
    );
    antenna.position.set(0.08, 0.3, 0);
    antenna.rotation.z = -0.18;
    antennaNode.add(antenna);
    const antennaTip = new THREE.Mesh(
      new THREE.SphereGeometry(0.028, 10, 8),
      glowMaterial(palette.accent),
    );
    antennaTip.position.set(0.095, 0.39, 0);
    antennaNode.add(antennaTip);
    accessoryRoot.add(antennaNode);

    const haloNode = new THREE.Group();
    const haloRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.24, 0.014, 8, 40),
      glowMaterial(palette.secondary),
    );
    haloRing.rotation.x = Math.PI / 2;
    haloRing.position.y = 0.5;
    haloNode.add(haloRing);
    accessoryRoot.add(haloNode);

    const crownNode = new THREE.Group();
    for (let i = 0; i < 6; i += 1) {
      const spike = new THREE.Mesh(
        new THREE.ConeGeometry(0.035, 0.13, 5),
        trim,
      );
      const angle = (i / 6) * Math.PI * 2;
      spike.position.set(Math.cos(angle) * 0.19, 0.3, Math.sin(angle) * 0.19);
      crownNode.add(spike);
    }
    const crownBand = new THREE.Mesh(
      new THREE.TorusGeometry(0.2, 0.012, 6, 32),
      glowMaterial(palette.primary),
    );
    crownBand.rotation.x = Math.PI / 2;
    crownBand.position.y = 0.25;
    crownNode.add(crownBand);
    accessoryRoot.add(crownNode);

    const phonesNode = new THREE.Group();
    const phonesBand = new THREE.Mesh(
      new THREE.TorusGeometry(0.27, 0.018, 6, 28, Math.PI),
      trim,
    );
    phonesBand.position.y = 0.04;
    phonesBand.rotation.z = Math.PI;
    phonesNode.add(phonesBand);
    for (const side of [-1, 1]) {
      const cup = new THREE.Mesh(
        new THREE.CylinderGeometry(0.085, 0.085, 0.06, 16),
        panel,
      );
      cup.rotation.z = Math.PI / 2;
      cup.position.set(side * 0.275, 0, 0);
      phonesNode.add(cup);
      const cupRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.07, 0.01, 6, 20),
        glowMaterial(palette.accent),
      );
      cupRing.rotation.y = Math.PI / 2;
      cupRing.position.set(side * 0.305, 0, 0);
      phonesNode.add(cupRing);
    }
    accessoryRoot.add(phonesNode);

    this.accessoryNodes.set("antenna", antennaNode);
    this.accessoryNodes.set("halo", haloNode);
    this.accessoryNodes.set("crown", crownNode);
    this.accessoryNodes.set("headphones", phonesNode);

    const buildArm = (side: -1 | 1): { shoulder: Group; elbow: Group } => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.345, 0.67, 0);
      torso.add(shoulder);

      const pad = new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 10), panel);
      shoulder.add(pad);

      const upperArm = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.082, 0.26, 6, 12),
        suit,
      );
      upperArm.position.y = -0.22;
      shoulder.add(upperArm);

      const elbow = new THREE.Group();
      elbow.position.y = -0.43;
      shoulder.add(elbow);

      const forearm = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.07, 0.25, 6, 12),
        suit,
      );
      forearm.position.y = -0.2;
      elbow.add(forearm);

      const cuff = new THREE.Mesh(
        new THREE.TorusGeometry(0.075, 0.01, 6, 18),
        side < 0 ? trim : accent,
      );
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = -0.36;
      elbow.add(cuff);

      const hand = new THREE.Group();
      hand.position.y = -0.41;
      elbow.add(hand);

      const palm = new THREE.Mesh(
        new THREE.SphereGeometry(0.075, 12, 10),
        panel,
      );
      palm.scale.set(0.9, 1.1, 0.75);
      hand.add(palm);

      if (side > 0) {
        const mic = new THREE.Group();
        mic.position.set(0, -0.04, 0.08);
        mic.rotation.x = -0.55;
        hand.add(mic);

        const handle = new THREE.Mesh(
          new THREE.CylinderGeometry(0.022, 0.026, 0.18, 10),
          suit,
        );
        mic.add(handle);

        const micHead = new THREE.Mesh(
          new THREE.SphereGeometry(0.045, 12, 10),
          accent,
        );
        micHead.position.y = 0.11;
        micHead.scale.set(1, 0.8, 1);
        mic.add(micHead);
      }

      return { shoulder, elbow };
    };

    const leftArm = buildArm(-1);
    const rightArm = buildArm(1);

    const buildLeg = (side: -1 | 1): { hip: Group; knee: Group } => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.17, 0, 0);
      hips.add(hip);

      const thigh = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.105, 0.32, 6, 12),
        suit,
      );
      thigh.position.y = -0.22;
      hip.add(thigh);

      const knee = new THREE.Group();
      knee.position.y = -0.44;
      hip.add(knee);

      const shin = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.092, 0.3, 6, 12),
        panel,
      );
      shin.position.y = -0.2;
      knee.add(shin);

      const shinLight = new THREE.Mesh(
        new THREE.BoxGeometry(0.025, 0.22, 0.018),
        side < 0 ? trim : accent,
      );
      shinLight.position.set(side * 0.085, -0.18, 0.04);
      shinLight.rotation.z = side * 0.08;
      knee.add(shinLight);

      const foot = new THREE.Group();
      foot.position.set(0, -0.4, 0.02);
      knee.add(foot);

      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.14, 0.3), suit);
      boot.position.set(0, -0.02, 0.065);
      foot.add(boot);

      const sole = new THREE.Mesh(
        new THREE.BoxGeometry(0.175, 0.018, 0.31),
        bootSole,
      );
      sole.position.set(0, -0.085, 0.065);
      foot.add(sole);

      return { hip, knee };
    };

    const leftLeg = buildLeg(-1);
    const rightLeg = buildLeg(1);

    const labelColor = `#${palette.primary.toString(16).padStart(6, "0")}`;
    const label = this.buildLabelSprite("", labelColor);
    if (label) {
      this.nameSprite = label.sprite;
      this.nameCanvas = label.canvas;
      this.nameTexture = label.texture;
      this.nameSprite.position.set(0, 2.95, 0);
      this.nameSprite.visible = false;
      scene.add(this.nameSprite);
    }

    this.joints = {
      hips,
      torso,
      head,
      leftShoulder: leftArm.shoulder,
      leftElbow: leftArm.elbow,
      rightShoulder: rightArm.shoulder,
      rightElbow: rightArm.elbow,
      leftHip: leftLeg.hip,
      leftKnee: leftLeg.knee,
      rightHip: rightLeg.hip,
      rightKnee: rightLeg.knee,
    };
  }

  private mountCharacter(gltf: Gltf, fileName: string): number {
    const three = this.three;
    const avatar = this.avatar;
    if (!three || !avatar) {
      this.disposeObject(gltf.scene);
      throw new Error("The stage has no character slot.");
    }

    this.removeImportedModel();

    try {
      const model = gltf.scene;
      model.updateMatrixWorld(true);
      const bounds = new three.Box3().setFromObject(model);
      const size = bounds.getSize(new three.Vector3());
      if (!Number.isFinite(size.y) || size.y < 0.001) {
        throw new Error("The GLB has no visible geometry.");
      }

      // glTF exporters use centimetres, metres and everything between. Fit the
      // character to the stage's performer slot rather than guessing a scale.
      model.scale.multiplyScalar(CHARACTER_HEIGHT / size.y);
      model.updateMatrixWorld(true);
      bounds.setFromObject(model);
      const centre = bounds.getCenter(new three.Vector3());
      const framed = bounds.getSize(new three.Vector3());
      model.position.x -= centre.x;
      model.position.z -= centre.z;
      model.position.y -= bounds.min.y;
      model.traverse((child) => {
        child.frustumCulled = false;
      });

      const wrapper = new three.Group();
      wrapper.name = "imported-performer";
      wrapper.add(model);
      avatar.add(wrapper);
      this.importedWrapper = wrapper;
      this.importedModel = model;
      this.frameStage(framed);

      const clipCount = this.setupCharacterAnimations(gltf);
      if (this.joints) this.joints.hips.visible = false;
      this.importedCharacter.set(true);
      const name = fileName.replace(/\.glb$/i, "");
      this.characterName.set(name);
      this.lastGesture.set(null);
      this.gesture = null;
      this.setCharacterStatus(
        clipCount > 0
          ? `${name} · ${clipCount} CLIPS`
          : `${name} · STATIC MODEL`,
      );
      return clipCount;
    } catch (error) {
      this.removeImportedModel();
      this.frameStage(null);
      throw error;
    }
  }

  private setupCharacterAnimations(gltf: Gltf): number {
    const three = this.three;
    const clips = gltf.animations ?? [];
    if (!three || clips.length === 0) return 0;

    const mixer = new three.AnimationMixer(gltf.scene);
    this.mixer = mixer;
    const used = new Set<AnimationAction>();

    const idleClip = clips.find((clip) => IDLE_CLIP_PATTERN.test(clip.name));
    if (idleClip) {
      this.idleAction = mixer.clipAction(idleClip);
      this.idleAction.setLoop(three.LoopRepeat, Infinity).play();
      used.add(this.idleAction);
    }

    for (const clip of clips) {
      const action = mixer.clipAction(clip);
      if (used.has(action)) continue;
      const move = (
        Object.entries(MOVE_CLIP_PATTERNS) as [StageMove, RegExp][]
      ).find(([type, pattern]) => {
        return !this.moveActions.has(type) && pattern.test(clip.name);
      })?.[0];
      if (move) {
        this.moveActions.set(move, action);
        used.add(action);
      }
    }

    if (!this.idleAction) {
      const ambient = clips
        .map((clip) => mixer.clipAction(clip))
        .find((action) => !used.has(action));
      if (ambient) {
        this.idleAction = ambient;
        ambient.setLoop(three.LoopRepeat, Infinity).play();
        used.add(ambient);
      }
    }

    mixer.addEventListener("finished", (event) => {
      const finished = (event as { action?: AnimationAction }).action;
      if (!finished || finished !== this.gestureAction) return;
      this.gestureAction = null;
      this.gesture = null;
      this.idleAction?.reset().fadeIn(0.25).play();
    });

    return used.size;
  }

  private playCharacterMove(type: StageMove): void {
    const action = this.moveActions.get(type);
    if (!action || !this.three) return;

    if (this.gestureAction && this.gestureAction !== action) {
      this.gestureAction.fadeOut(0.1);
    }
    if (this.idleAction && this.idleAction !== action) {
      this.idleAction.fadeOut(0.15);
    }
    action.reset();
    action.setLoop(this.three.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.setEffectiveTimeScale(1);
    action.setEffectiveWeight(1);
    action.fadeIn(this.reducedMotion ? 0 : 0.12).play();
    this.gestureAction = action;
  }

  private animateImported(delta: number): void {
    const wrapper = this.importedWrapper;
    if (!wrapper) return;

    this.mixer?.update(delta);
    wrapper.position.set(0, 0, 0);
    wrapper.rotation.set(0, 0, 0);

    const energy = this.visualEnergy;
    const pulse = this.pulse;
    const beat = this.beatClock;

    if (this.gestureAction) {
      wrapper.position.y = pulse * 0.012;
      return;
    }

    if (!this.reducedMotion) {
      wrapper.position.y =
        Math.abs(Math.sin(beat * Math.PI)) * (0.01 + energy * 0.035);
      wrapper.rotation.y =
        Math.sin(beat * Math.PI * 0.5) * (0.018 + energy * 0.02);
    }

    if (!this.gesture) return;
    const progress =
      (this.elapsed - this.gesture.start) / this.gesture.duration;
    if (progress >= 1) {
      this.gesture = null;
      return;
    }
    this.applyImportedGesture(progress);
  }

  private applyImportedGesture(progress: number): void {
    const wrapper = this.importedWrapper;
    const gesture = this.gesture;
    if (!wrapper || !gesture) return;
    const envelope = Math.sin(Math.min(1, progress) * Math.PI);

    switch (gesture.type) {
      case "wave":
        wrapper.rotation.z =
          Math.sin(progress * Math.PI * 12) * 0.07 * envelope;
        wrapper.rotation.x = -0.04 * envelope;
        break;
      case "point":
        wrapper.rotation.y = 0.42 * envelope;
        wrapper.rotation.x = -0.08 * envelope;
        break;
      case "spin":
        wrapper.rotation.y = progress * Math.PI * 2;
        break;
      case "jump":
        wrapper.position.y += Math.sin(progress * Math.PI) * 0.42;
        break;
      default:
        break;
    }
  }

  private removeImportedModel(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      if (this.importedModel) this.mixer.uncacheRoot(this.importedModel);
      this.mixer = null;
    }
    this.idleAction = null;
    this.gestureAction = null;
    this.moveActions.clear();

    if (this.importedWrapper) {
      this.avatar?.remove(this.importedWrapper);
      this.disposeObject(this.importedWrapper);
    }
    this.importedWrapper = null;
    this.importedModel = null;
    if (this.joints) this.joints.hips.visible = true;
  }

  private disposeObject(root: Object3D): void {
    root.traverse((child) => {
      const renderable = child as unknown as {
        geometry?: { dispose?: () => void };
        material?: import("three").Material | import("three").Material[];
      };
      renderable.geometry?.dispose?.();
      if (!renderable.material) return;
      const materials = Array.isArray(renderable.material)
        ? renderable.material
        : [renderable.material];
      for (const material of materials) {
        if (!material) continue;
        const textures = material as unknown as Record<
          string,
          import("three").Texture | null | undefined
        >;
        for (const key of [
          "map",
          "normalMap",
          "roughnessMap",
          "metalnessMap",
          "emissiveMap",
          "alphaMap",
          "aoMap",
          "envMap",
        ]) {
          textures[key]?.dispose();
        }
        material.dispose();
      }
    });
  }

  /**
   * Render a square portrait of the imported performer without disturbing the
   * live canvas: the stage is drawn into a small offscreen target with every
   * prop hidden, then the pixels are read back into a 2D canvas.
   */
  private captureCharacterThumbnail(): string | null {
    const three = this.three;
    const renderer = this.renderer;
    const scene = this.scene;
    const wrapper = this.importedWrapper;
    if (!three || !renderer || !scene || !wrapper) return null;

    const bounds = new three.Box3().setFromObject(wrapper);
    const size = bounds.getSize(new three.Vector3());
    const centre = bounds.getCenter(new three.Vector3());
    if (!Number.isFinite(size.y) || size.y <= 0) return null;

    const camera = new three.PerspectiveCamera(32, 1, 0.05, 60);
    const distance = portraitCameraDistance(size, camera.fov);
    camera.position.set(centre.x, centre.y, centre.z + distance);
    camera.lookAt(centre);

    const hidden: Object3D[] = [];
    for (const child of scene.children) {
      const light = (child as { isLight?: boolean }).isLight;
      if (child === this.avatar || light || !child.visible) continue;
      child.visible = false;
      hidden.push(child);
    }

    const target = new three.WebGLRenderTarget(THUMBNAIL_SIZE, THUMBNAIL_SIZE);
    target.texture.colorSpace = three.SRGBColorSpace;
    const pixels = new Uint8Array(THUMBNAIL_SIZE * THUMBNAIL_SIZE * 4);
    let url: string | null = null;
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(
        target,
        0,
        0,
        THUMBNAIL_SIZE,
        THUMBNAIL_SIZE,
        pixels,
      );
      url = this.thumbnailFromPixels(pixels);
    } catch {
      url = null;
    } finally {
      renderer.setRenderTarget(null);
      for (const child of hidden) child.visible = true;
      target.dispose();
    }
    return url;
  }

  private thumbnailFromPixels(pixels: Uint8Array): string | null {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = THUMBNAIL_SIZE;
    canvas.height = THUMBNAIL_SIZE;
    const context = canvas.getContext("2d");
    if (!context) return null;
    const image = context.createImageData(THUMBNAIL_SIZE, THUMBNAIL_SIZE);
    const rowBytes = THUMBNAIL_SIZE * 4;
    // WebGL reads bottom-up; a 2D canvas expects top-down rows.
    for (let y = 0; y < THUMBNAIL_SIZE; y += 1) {
      const source = (THUMBNAIL_SIZE - 1 - y) * rowBytes;
      image.data.set(pixels.subarray(source, source + rowBytes), y * rowBytes);
    }
    context.putImageData(image, 0, 0);
    const url = canvas.toDataURL("image/webp", 0.85);
    return url.startsWith("data:image/") ? url : null;
  }

  private setCharacterStatus(
    message: string,
    error = false,
    autoHide = !error,
  ): void {
    if (this.characterStatusTimer) {
      clearTimeout(this.characterStatusTimer);
      this.characterStatusTimer = null;
    }
    this.characterError.set(error);
    this.characterStatus.set(message);
    if (!autoHide) return;
    this.characterStatusTimer = setTimeout(() => {
      this.characterStatus.set("");
      this.characterError.set(false);
      this.characterStatusTimer = null;
    }, 4500);
  }

  private buildSpectrum(THREE: ThreeModule): void {
    const scene = this.scene!;
    const palette = PALETTES[this.palette()];

    const barMaterial = new THREE.MeshBasicMaterial({
      color: palette.primary,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const bars = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.055, 1, 0.055),
      barMaterial,
      BAR_COUNT,
    );
    bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    bars.frustumCulled = false;
    scene.add(bars);
    this.bars = bars;
    this.barMaterial = barMaterial;
    this.primaryBasics.push(barMaterial);

    const innerBarMaterial = new THREE.MeshBasicMaterial({
      color: palette.secondary,
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerBars = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.035, 1, 0.035),
      innerBarMaterial,
      INNER_BAR_COUNT,
    );
    innerBars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    innerBars.frustumCulled = false;
    scene.add(innerBars);
    this.innerBars = innerBars;
    this.innerBarMaterial = innerBarMaterial;
    this.accentBasics.push(innerBarMaterial);
  }

  private buildWaveforms(THREE: ThreeModule): void {
    const scene = this.scene!;
    const palette = PALETTES[this.palette()];

    const outerPositions = new Float32Array(WAVE_POINTS * 3);
    const outerGeometry = new THREE.BufferGeometry();
    outerGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(outerPositions, 3),
    );
    const waveMaterial = new THREE.LineBasicMaterial({
      color: palette.secondary,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const waveLine = new THREE.Line(outerGeometry, waveMaterial);
    waveLine.position.y = 0.42;
    scene.add(waveLine);
    this.waveLine = waveLine;
    this.waveMaterial = waveMaterial;
    this.wavePositions = outerPositions;
    this.primaryBasics.push(waveMaterial);

    const innerPositions = new Float32Array(WAVE_POINTS * 3);
    const innerGeometry = new THREE.BufferGeometry();
    innerGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(innerPositions, 3),
    );
    const innerWaveMaterial = new THREE.LineBasicMaterial({
      color: palette.accent,
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerWave = new THREE.Line(innerGeometry, innerWaveMaterial);
    innerWave.position.y = 0.82;
    scene.add(innerWave);
    this.innerWave = innerWave;
    this.innerWaveMaterial = innerWaveMaterial;
    this.innerWavePositions = innerPositions;
    this.accentBasics.push(innerWaveMaterial);
  }

  private buildParticles(THREE: ThreeModule): void {
    const scene = this.scene!;
    const palette = PALETTES[this.palette()];
    const count = 280;
    const positions = new Float32Array(count * 3);
    const speeds = new Float32Array(count);

    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 0.7 + Math.random() * 3.8;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = Math.random() * 5;
      positions[i * 3 + 2] = Math.sin(angle) * radius;
      speeds[i] = 0.12 + Math.random() * 0.5;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color: palette.secondary,
      size: 0.035,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(geometry, material);
    scene.add(points);
    this.particles = points;
    this.particleMaterial = material;
    this.particlePositions = positions;
    this.particleSpeeds = speeds;
    this.primaryBasics.push(material);
  }

  private applyPalette(): void {
    const palette = PALETTES[this.palette()];
    this.backgroundColor?.set(palette.background);
    this.fog?.color.set(palette.fog);

    for (const material of this.primaryMaterials) {
      material.color.set(palette.primary);
      material.emissive.set(palette.primary);
    }
    for (const material of this.accentMaterials) {
      material.color.set(palette.accent);
      material.emissive.set(palette.accent);
    }
    for (const material of this.primaryBasics) {
      material.color.set(palette.primary);
    }
    for (const material of this.accentBasics) {
      material.color.set(palette.accent);
    }

    if (this.barMaterial) this.barMaterial.color.set(palette.primary);
    if (this.innerBarMaterial) {
      this.innerBarMaterial.color.set(palette.secondary);
    }
    if (this.waveMaterial) this.waveMaterial.color.set(palette.secondary);
    if (this.innerWaveMaterial) {
      this.innerWaveMaterial.color.set(palette.accent);
    }
    if (this.particleMaterial) {
      this.particleMaterial.color.set(palette.secondary);
    }
    this.floorMaterial?.emissive.set(palette.primary);
    this.keyLight?.color.set(palette.key);
    this.rimLight?.color.set(palette.accent);
    this.fillLight?.color.set(palette.primary);
  }

  private readonly frame = (now: number): void => {
    this.frameId = requestAnimationFrame(this.frame);
    if (
      this.destroyed ||
      !this.renderer ||
      !this.scene ||
      !this.camera ||
      !this.three
    ) {
      return;
    }
    // A dialog resize, a phone rotation or a late CSS change can move the
    // canvas without the observer firing. A stale 300×150 drawing buffer
    // renders a black stage, so check the real size every frame.
    this.ensureCanvasSize();

    const delta = Math.min(Math.max((now - this.lastFrame) / 1000, 0), 0.05);
    this.lastFrame = now;
    if (!this.inView || !this.pageVisible) return;

    this.elapsed += delta;
    // A synced room owns the beat, so every tab dances on the same count.
    if (this.room.joined() && this.room.beat().synced) {
      this.beatClock = this.room.beatPosition();
    } else {
      this.beatClock += delta * (this.music.engine.tempo() / 60);
    }
    this.readAudio(delta);
    this.updateLocalMovement(delta);
    this.updateOrbit(delta);
    this.animateAvatar(delta);
    this.animateImported(delta);
    this.animateRemotePerformers(delta);
    this.updateSpectrum();
    this.updateWaveforms();
    this.updateParticles(delta);
    this.updateRoom();
    this.renderer.render(this.scene, this.camera);
    this.publishHud(delta);
  };

  private readAudio(delta: number): void {
    const analyser = this.music.engine.masterAnalyser;
    let low = 0;
    let mid = 0;
    let high = 0;

    if (analyser) {
      const binCount = Math.max(1, analyser.frequencyBinCount || 1024);
      if (!this.frequencyData || this.frequencyData.length !== binCount) {
        this.frequencyData = new Uint8Array(binCount);
      }
      analyser.getByteFrequencyData(this.frequencyData);

      const lowEnd = Math.max(1, Math.floor(binCount * 0.08));
      const midEnd = Math.max(lowEnd + 1, Math.floor(binCount * 0.34));
      low = this.averageBins(this.frequencyData, 0, lowEnd);
      mid = this.averageBins(this.frequencyData, lowEnd, midEnd);
      high = this.averageBins(
        this.frequencyData,
        midEnd,
        Math.min(binCount, midEnd + 180),
      );

      const maxBin = Math.min(binCount, 260);
      for (let i = 0; i < BAR_COUNT; i += 1) {
        const position = Math.pow(i / (BAR_COUNT - 1), 1.55);
        const index = Math.min(maxBin - 1, Math.floor(position * maxBin));
        const current = this.frequencyData[index] / 255;
        this.barValues[i] += (current - this.barValues[i]) * 0.34;
      }
      for (let i = 0; i < INNER_BAR_COUNT; i += 1) {
        const position = Math.pow(i / (INNER_BAR_COUNT - 1), 1.3);
        const index = Math.min(maxBin - 1, Math.floor(position * maxBin));
        const current = this.frequencyData[index] / 255;
        this.innerBarValues[i] += (current - this.innerBarValues[i]) * 0.28;
      }

      if (analyser.fftSize > 0) {
        if (
          !this.timeDomainData ||
          this.timeDomainData.length !== analyser.fftSize
        ) {
          this.timeDomainData = new Uint8Array(analyser.fftSize);
        }
        analyser.getByteTimeDomainData(this.timeDomainData);
        for (let i = 0; i < WAVE_POINTS; i += 1) {
          const index = Math.floor(
            (i / (WAVE_POINTS - 1)) * (this.timeDomainData.length - 1),
          );
          this.waveValues[i] = (this.timeDomainData[index] - 128) / 128;
        }
      }
    } else {
      this.barValues.fill(0.08);
      this.innerBarValues.fill(0.06);
      this.waveValues.fill(0);
    }

    const live = Math.max(low * 1.55, mid * 1.08, high * 0.86);
    const target = this.clamp(live, 0, 1);
    const response = target > this.energy ? 15 : 4.2;
    this.energy += (target - this.energy) * Math.min(1, delta * response);
    const idle = this.playing() ? 0.11 : 0.05;
    this.visualEnergy = Math.max(this.energy, idle);

    const phase = this.beatClock % 1;
    const beat = Math.exp(-phase * 5.2);
    this.pulse = beat * (0.35 + this.visualEnergy * 0.85);
  }

  /** Camera-relative movement from WASD, the touch stick, or both. */
  private updateLocalMovement(delta: number): void {
    if (!this.room.joined()) return;

    let forward = 0;
    let strafe = 0;
    if (this.pressedKeys.has("w")) forward += 1;
    if (this.pressedKeys.has("s")) forward -= 1;
    if (this.pressedKeys.has("d")) strafe += 1;
    if (this.pressedKeys.has("a")) strafe -= 1;
    forward -= this.joystick.y;
    strafe += this.joystick.x;

    const length = Math.hypot(forward, strafe);
    if (length < 0.01) {
      this.walking = false;
      if (this.localPose.speed !== 0) {
        this.localPose.speed = 0;
        this.room.setLocalPose(this.localPose);
      }
      return;
    }

    const scale = length > 1 ? 1 / length : 1;
    const f = forward * scale;
    const s = strafe * scale;
    // Movement is camera-relative, so it reads the live camera azimuth. Auto
    // orbit advances that azimuth every frame, which bent a held W into an
    // arc; updateOrbit parks the orbit while the artist is walking instead.
    this.walking = true;
    const azimuth = this.smoothOrbit.azimuth;
    // Forward points away from the camera; right is the camera's right vector.
    const vx = -Math.sin(azimuth) * f + Math.cos(azimuth) * s;
    const vz = -Math.cos(azimuth) * f - Math.sin(azimuth) * s;
    const topSpeed = this.pressedKeys.has("shift")
      ? STAGE_RUN_SPEED
      : STAGE_WALK_SPEED;
    const speed = topSpeed * Math.min(1, length);
    const next = clampStagePosition(
      this.localPose.x + vx * speed * delta,
      this.localPose.z + vz * speed * delta,
    );
    this.localPose.x = next.x;
    this.localPose.z = next.z;
    this.localPose.speed = speed;
    this.localPose.heading = Math.atan2(vx, vz);
    this.walkPhase += delta * speed * 5;
    this.room.setLocalPose(this.localPose);
  }

  private resetLocalMovement(): void {
    this.localPose.x = 0;
    this.localPose.z = 0;
    this.localPose.heading = 0;
    this.localPose.speed = 0;
    this.walkPhase = 0;
    this.walking = false;
    this.pressedKeys.clear();
    this.joystick.x = 0;
    this.joystick.y = 0;
    this.joystickPointer = null;
    this.stickKnob.set({ x: 0, y: 0 });
  }

  private updateOrbit(delta: number): void {
    if (
      this.autoOrbit() &&
      !this.reducedMotion &&
      this.pointers.size === 0 &&
      !this.walking
    ) {
      this.orbit.azimuth += delta * 0.13;
    }

    const ease = Math.min(1, delta * 7);
    this.smoothOrbit.azimuth +=
      (this.orbit.azimuth - this.smoothOrbit.azimuth) * ease;
    this.smoothOrbit.polar +=
      (this.orbit.polar - this.smoothOrbit.polar) * ease;
    this.smoothOrbit.radius +=
      (this.orbit.radius - this.smoothOrbit.radius) * ease;

    const camera = this.camera!;
    const { azimuth, polar, radius } = this.smoothOrbit;
    const targetY = 1.24;
    const targetX = this.localPose.x;
    const targetZ = this.localPose.z;
    camera.position.set(
      targetX + Math.sin(azimuth) * Math.sin(polar) * radius,
      targetY + Math.cos(polar) * radius,
      targetZ + Math.cos(azimuth) * Math.sin(polar) * radius,
    );
    camera.lookAt(targetX, targetY + 0.04, targetZ);
  }

  private animateAvatar(delta: number): void {
    const joints = this.joints;
    const avatar = this.avatar;
    if (!joints || !avatar) return;

    this.nameSprite?.position.set(
      this.localPose.x,
      2.95 * this.appliedDesign.height,
      this.localPose.z,
    );

    const mood = this.mood();
    const energy = this.visualEnergy;
    const pulse = this.pulse;
    const beat = this.beatClock;
    const swing = Math.sin(beat * Math.PI);
    const halfSwing = Math.sin(beat * Math.PI * 0.5);
    const speed = mood === "hype" ? 1.28 : mood === "chill" ? 0.62 : 0.92;
    const lift =
      mood === "hype" ? 0.78 + energy * 0.58 : mood === "groove" ? 0.18 : 0.04;
    const bounce =
      mood === "hype"
        ? Math.abs(swing) * (0.08 + energy * 0.1)
        : mood === "groove"
          ? Math.abs(swing) * (0.025 + energy * 0.035)
          : Math.abs(swing) * 0.012;
    const amplitude = this.reducedMotion
      ? 0.4
      : mood === "hype"
        ? 1.25
        : mood === "chill"
          ? 0.55
          : 0.9;

    avatar.position.set(
      this.localPose.x + halfSwing * 0.08 * amplitude,
      bounce + (mood === "hype" ? pulse * 0.015 : 0),
      this.localPose.z,
    );
    avatar.rotation.y =
      this.localPose.heading + halfSwing * 0.16 * amplitude;

    joints.hips.rotation.z = swing * 0.07 * amplitude;
    joints.hips.rotation.y = halfSwing * 0.1 * amplitude;
    joints.torso.rotation.z = -swing * 0.055 * amplitude;
    joints.torso.rotation.y = -halfSwing * 0.12 * amplitude;
    joints.torso.rotation.x = -0.025 + pulse * 0.05 * amplitude;

    joints.head.rotation.y = Math.sin(beat * Math.PI * 0.5 + 0.6) * 0.16;
    joints.head.rotation.z = -swing * 0.06;
    joints.head.rotation.x = pulse * 0.04;

    const armSwing = Math.sin(beat * Math.PI + 0.4) * 0.28 * amplitude;
    joints.leftShoulder.rotation.z = -0.14 - lift - pulse * 0.03;
    joints.rightShoulder.rotation.z = 0.14 + lift + pulse * 0.03;
    joints.leftShoulder.rotation.x = armSwing;
    joints.rightShoulder.rotation.x = -armSwing;

    const bend = 0.38 + energy * 0.5;
    joints.leftElbow.rotation.x =
      -0.28 - Math.max(0, Math.sin(beat * Math.PI)) * bend;
    joints.rightElbow.rotation.x =
      -0.28 - Math.max(0, -Math.sin(beat * Math.PI)) * bend;

    const step = Math.sin(beat * Math.PI) * 0.18 * amplitude * speed;
    joints.leftHip.rotation.x = step;
    joints.rightHip.rotation.x = -step;
    joints.leftHip.rotation.z = -0.02;
    joints.rightHip.rotation.z = 0.02;
    joints.leftKnee.rotation.x = Math.max(0, -step) * 1.7 + 0.04;
    joints.rightKnee.rotation.x = Math.max(0, step) * 1.7 + 0.04;

    // A walking artist overrides the idle groove with a proper stride; the
    // emote layer below still plays over the top of it.
    if (this.localPose.speed > 0.05) {
      const stride = Math.min(1, this.localPose.speed / STAGE_WALK_SPEED);
      const walk = Math.sin(this.walkPhase);
      const counter = -walk;
      joints.leftHip.rotation.x = walk * 0.55 * stride;
      joints.rightHip.rotation.x = counter * 0.55 * stride;
      joints.leftKnee.rotation.x = Math.max(0, -walk) * 1.05 * stride + 0.04;
      joints.rightKnee.rotation.x =
        Math.max(0, -counter) * 1.05 * stride + 0.04;
      joints.leftShoulder.rotation.x = counter * 0.48 * stride;
      joints.rightShoulder.rotation.x = walk * 0.48 * stride;
      joints.leftShoulder.rotation.z = -0.12;
      joints.rightShoulder.rotation.z = 0.12;
      joints.torso.rotation.x = -0.07 * stride;
      avatar.position.y += Math.abs(walk) * 0.035 * stride;
    }

    if (this.gesture) {
      const progress =
        (this.elapsed - this.gesture.start) / this.gesture.duration;
      if (progress >= 1) {
        this.gesture = null;
      } else {
        this.applyGesture(this.gesture.type, progress, delta);
      }
    }
  }

  private applyGesture(type: StageMove, progress: number, delta: number): void {
    const joints = this.joints;
    const avatar = this.avatar;
    if (!joints || !avatar) return;
    const envelope = Math.sin(Math.min(1, progress) * Math.PI);

    switch (type) {
      case "wave": {
        const wave = Math.sin(progress * Math.PI * 12) * 0.38;
        joints.rightShoulder.rotation.z = 2.15;
        joints.rightShoulder.rotation.x = -0.24;
        joints.rightElbow.rotation.x = -0.62 + wave;
        joints.head.rotation.z = 0.1 + wave * 0.12;
        joints.torso.rotation.y = -0.12;
        break;
      }
      case "point": {
        joints.rightShoulder.rotation.z = 1.45;
        joints.rightShoulder.rotation.x = -1.0;
        joints.rightElbow.rotation.x = -0.08;
        joints.torso.rotation.y = -0.38 * envelope;
        joints.head.rotation.y = -0.28 * envelope;
        break;
      }
      case "spin": {
        avatar.rotation.y += progress * Math.PI * 2;
        avatar.position.y += Math.sin(progress * Math.PI) * 0.18;
        joints.leftShoulder.rotation.z = -0.95;
        joints.rightShoulder.rotation.z = 0.95;
        break;
      }
      case "jump": {
        avatar.position.y += Math.sin(progress * Math.PI) * 0.46;
        joints.leftKnee.rotation.x += 0.55 * envelope;
        joints.rightKnee.rotation.x += 0.55 * envelope;
        joints.leftShoulder.rotation.z = -1.3;
        joints.rightShoulder.rotation.z = 1.3;
        break;
      }
      default:
        break;
    }

    if (type !== "spin") {
      avatar.rotation.y += Math.sin(progress * Math.PI * 2) * 0.08;
    }
    void delta;
  }

  private updateSpectrum(): void {
    if (!this.bars || !this.innerBars || !this.three) return;
    const dummy = this.getDummy();
    const ring = this.barOuterRadius;
    const innerRing = this.barInnerRadius;

    for (let i = 0; i < BAR_COUNT; i += 1) {
      const angle = (i / BAR_COUNT) * Math.PI * 2 - Math.PI / 2;
      const idle =
        this.energy < 0.04
          ? 0.055 + 0.035 * (0.5 + 0.5 * Math.sin(this.elapsed * 2 + i * 0.35))
          : 0;
      const value = Math.max(this.barValues[i], idle);
      const height = 0.06 + Math.pow(value, 1.35) * 1.5;
      dummy.position.set(
        Math.cos(angle) * ring,
        height / 2,
        Math.sin(angle) * ring,
      );
      dummy.rotation.set(0, -angle, 0);
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      this.bars.setMatrixAt(i, dummy.matrix);
    }
    this.bars.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < INNER_BAR_COUNT; i += 1) {
      const angle = (i / INNER_BAR_COUNT) * Math.PI * 2 + Math.PI / 2;
      const idle =
        this.energy < 0.04
          ? 0.045 + 0.03 * (0.5 + 0.5 * Math.sin(this.elapsed * 1.6 + i * 0.5))
          : 0;
      const value = Math.max(this.innerBarValues[i], idle);
      const height = 0.05 + Math.pow(value, 1.4) * 0.82;
      dummy.position.set(
        Math.cos(angle) * innerRing,
        0.22 + height / 2,
        Math.sin(angle) * innerRing,
      );
      dummy.rotation.set(0, -angle, 0);
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      this.innerBars.setMatrixAt(i, dummy.matrix);
    }
    this.innerBars.instanceMatrix.needsUpdate = true;
  }

  private updateWaveforms(): void {
    if (!this.three) return;
    const time = this.elapsed;
    const outer = this.wavePositions;
    const inner = this.innerWavePositions;
    if (!outer || !inner) return;

    for (let i = 0; i < WAVE_POINTS; i += 1) {
      const angle = (i / WAVE_POINTS) * Math.PI * 2 + time * 0.05;
      const audio = this.waveValues[i] * (0.22 + this.visualEnergy * 0.7);
      const procedural =
        this.energy < 0.03 ? Math.sin(time * 2 + i * 0.34) * 0.025 : 0;
      const radius = 2.55 + audio + procedural;
      outer[i * 3] = Math.cos(angle) * radius;
      outer[i * 3 + 1] = Math.sin(angle * 3 + time) * 0.03;
      outer[i * 3 + 2] = Math.sin(angle) * radius;

      const innerAngle = angle - 0.18;
      const innerRadius = 2.22 + audio * 0.7;
      inner[i * 3] = Math.cos(innerAngle) * innerRadius;
      inner[i * 3 + 1] = Math.sin(innerAngle * 4 - time * 0.8) * 0.045;
      inner[i * 3 + 2] = Math.sin(innerAngle) * innerRadius;
    }

    this.updateLinePositions(this.waveLine, outer);
    this.updateLinePositions(this.innerWave, inner);
  }

  private updateLinePositions(
    line: Line | null,
    positions: Float32Array,
  ): void {
    if (!line) return;
    const attribute = line.geometry.getAttribute("position") as BufferAttribute;
    if (attribute.array instanceof Float32Array) {
      attribute.array.set(positions);
    }
    attribute.needsUpdate = true;
  }

  private updateParticles(delta: number): void {
    const positions = this.particlePositions;
    const speeds = this.particleSpeeds;
    if (!positions || !speeds || !this.particles) return;
    this.particles.rotation.y += delta * 0.035;
    for (let i = 0; i < speeds.length; i += 1) {
      const yIndex = i * 3 + 1;
      positions[yIndex] += delta * speeds[i] * (0.35 + this.visualEnergy * 1.5);
      if (positions[yIndex] > 5) {
        positions[yIndex] = 0;
      }
    }
    const attribute = this.particles.geometry.getAttribute(
      "position",
    ) as BufferAttribute;
    attribute.needsUpdate = true;
    this.particles.visible = this.particlesOn();
  }

  private updateRoom(): void {
    const pulse = this.pulse;
    const energy = this.visualEnergy;

    this.ringsPulse(pulse, energy);
    this.halo?.scale.setScalar(1 + pulse * 0.045 + energy * 0.02);
    this.innerHalo?.scale.setScalar(1 + pulse * 0.08);
    if (this.haloMaterial) {
      this.haloMaterial.opacity = 0.3 + pulse * 0.28;
    }
    if (this.innerHaloMaterial) {
      this.innerHaloMaterial.opacity = 0.2 + pulse * 0.26;
    }
    if (this.keyLight) this.keyLight.intensity = 16 + energy * 18;
    if (this.rimLight) this.rimLight.intensity = 16 + pulse * 20;
    if (this.fillLight) this.fillLight.intensity = 10 + energy * 10;
    if (this.floorMaterial) {
      this.floorMaterial.emissiveIntensity = 0.04 + energy * 0.14;
    }
  }

  private ringsPulse(pulse: number, energy: number): void {
    for (let i = 0; i < this.ringMeshes.length; i += 1) {
      const ring = this.ringMeshes[i];
      const material = this.ringMaterials[i];
      const scale = this.floorScale * (1 + pulse * (0.02 + i * 0.018));
      ring.scale.set(scale, scale, 1);
      if (material) {
        material.opacity = 0.22 + energy * 0.2 + pulse * (0.14 + i * 0.03);
      }
    }
  }

  private publishHud(delta: number): void {
    this.hudClock += delta;
    if (this.hudClock < 0.1) return;
    this.hudClock = 0;
    const energy = Math.round(this.visualEnergy * 100);
    const beat = Math.round(this.pulse * 100);
    this.zone.run(() => {
      this.energyPct.set(Math.min(100, energy));
      this.beatPct.set(Math.min(100, beat));
    });
  }

  private pickAvatar(event: PointerEvent): void {
    if (!this.camera || !this.avatar || !this.raycaster || !this.pointerNdc) {
      this.triggerMove();
      return;
    }
    const rect = this.surfaceRef.nativeElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.pointerNdc.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const target = this.importedWrapper ?? this.avatar;
    const hit = this.raycaster.intersectObject(target, true);
    if (hit.length > 0) {
      this.triggerMove();
    }
  }

  private observeLayout(): void {
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      const canvas = this.surfaceRef.nativeElement;
      this.resizeObserver.observe(canvas.parentElement ?? canvas);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this.intersectionObserver = new IntersectionObserver((entries) => {
        this.inView = entries.some((entry) => entry.isIntersecting);
      });
      this.intersectionObserver.observe(this.surfaceRef.nativeElement);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onWindowResize);
      window.addEventListener("orientationchange", this.onWindowResize);
    }
  }

  private readonly onVisibilityChange = (): void => {
    this.pageVisible = document.visibilityState !== "hidden";
  };

  private readonly onWindowResize = (): void => this.ensureCanvasSize();

  /** Resize only when the canvas box no longer matches the drawing buffer. */
  private ensureCanvasSize(): void {
    if (!this.renderer) return;
    const canvas = this.surfaceRef.nativeElement;
    const width = Math.max(1, Math.floor(canvas.clientWidth || 0));
    const height = Math.max(1, Math.floor(canvas.clientHeight || 0));
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    if (width === this.lastCanvasWidth && height === this.lastCanvasHeight) {
      return;
    }
    this.resize();
  }

  private resize(): void {
    if (!this.renderer || !this.camera) return;
    const canvas = this.surfaceRef.nativeElement;
    const width = Math.max(1, Math.floor(canvas.clientWidth || 640));
    const height = Math.max(1, Math.floor(canvas.clientHeight || 480));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.lastCanvasWidth = width;
    this.lastCanvasHeight = height;
    this.refitStageToViewport();
  }

  private averageBins(data: Uint8Array, start: number, end: number): number {
    let sum = 0;
    const safeEnd = Math.min(data.length, Math.max(start + 1, end));
    for (let i = start; i < safeEnd; i += 1) sum += data[i];
    return sum / Math.max(1, safeEnd - start) / 255;
  }

  private pointerDistance(): number {
    const points = [...this.pointers.values()];
    if (points.length < 2) return 0;
    const dx = points[0].x - points[1].x;
    const dy = points[0].y - points[1].y;
    return Math.hypot(dx, dy);
  }

  private clamp(value: number, minimum: number, maximum: number): number {
    return Math.max(minimum, Math.min(maximum, value));
  }

  private getDummy(): Object3D {
    if (!this.barDummy) this.barDummy = new this.three!.Object3D();
    return this.barDummy;
  }
}
