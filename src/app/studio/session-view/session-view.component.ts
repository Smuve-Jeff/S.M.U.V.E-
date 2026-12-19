import {
  Component,
  OnDestroy,
  computed,
  inject,
  signal,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";

import { AudioSessionService } from "../audio-session.service";
import {
  ClipLaunchMode,
  LaunchQuantize,
  MusicManagerService,
  SceneFollowRule,
} from "../../services/music-manager.service";
import { HapticService } from "../../services/haptic.service";
import { SnackbarService } from "../../services/snackbar.service";
import { StudioBottomSheetComponent } from "../shared/studio-bottom-sheet/studio-bottom-sheet.component";
import { MidiClockSyncService } from "../midi-clock-sync.service";
import { LinkPhaseService } from "../link-phase.service";

/** A scene column, projected from the pattern slots every channel owns. */
export interface SessionSceneView {
  id: string;
  index: number;
  name: string;
  color: string;
  /** Per-scene follow override; null inherits the global Follow toggle. */
  followRule: SceneFollowRule | null;
  /** `LOOP` / `8B` badge text; empty when the scene inherits. */
  followLabel: string;
  /** Per-scene tempo override in BPM, or null for the song tempo. */
  tempoOverride: number | null;
  /** `140 BPM` badge text; empty when the scene uses song tempo. */
  tempoLabel: string;
}

/** One channel × scene cell. A cell without a slot is a create target. */
export interface SessionClipView {
  id: string;
  trackId: string;
  sceneId: string;
  sceneIndex: number;
  name: string;
  isPlaying: boolean;
  color: string;
  hasContent: boolean;
  slotId: string | null;
  /** Per-pattern launch boundary; null means follow the grid setting. */
  launchQuantize?: LaunchQuantize | null;
  /** Per-pattern loop length in bars; null means the full pattern span. */
  loopBars?: number | null;
  /** How a second tap acts while this clip is playing. */
  launchMode: ClipLaunchMode;
}

interface SessionTrackView {
  id: string;
  name: string;
  muted: boolean;
  color: string;
}

const SCENE_COLORS = [
  "#0E7C7B",
  "#2BA09C",
  "#5DC4C2",
  "#8B5CF6",
  "#FF1A8C",
  "#FFB627",
  "#00A3FF",
  "#62D26F",
];

/**
 * Session View — the scene launcher.
 *
 * It used to run on a hardcoded clip list and a local scene list, so launching
 * a clip only flipped a flag in this component. Every cell here is now a real
 * channel/pattern pair: scenes are the pattern columns, launching a scene goes
 * through MusicManagerService (which switches the live patterns and makes
 * playback follow them), and follow actions are the manager's transport-driven
 * ones. There is deliberately no local autosave or duplicate session store —
 * project persistence belongs to ProjectWorkspaceService.
 */
@Component({
  selector: "app-session-view",
  standalone: true,
  imports: [CommonModule, FormsModule, StudioBottomSheetComponent],
  templateUrl: "./session-view.component.html",
  styleUrls: ["./session-view.component.css", "../shared/platform-ux.css"],
})
export class SessionViewComponent implements OnDestroy {
  private readonly audioSession = inject(AudioSessionService);
  private readonly musicManager = inject(MusicManagerService);
  private readonly haptic = inject(HapticService);
  private readonly snackbar = inject(SnackbarService);
  private readonly midiClock = inject(MidiClockSyncService, { optional: true });
  private readonly linkPhase = inject(LinkPhaseService, { optional: true });

  readonly transportPlaying = this.audioSession.isPlaying;
  readonly isRecording = this.audioSession.isRecording;
  readonly scenePlaybackActive = this.musicManager.scenePlaybackActive;
  readonly followEnabled = this.musicManager.sceneFollowEnabled;
  readonly followBars = this.musicManager.sceneFollowBars;
  readonly activeSceneColumn = this.musicManager.activeSceneColumn;
  readonly songTempo = this.musicManager.sceneBaseTempo;

  // ── Launch quantization ─────────────────────────────────────────────
  /** Grid default, owned by the shared session model and saved with the set. */
  readonly launchQuantize = this.musicManager.launchQuantize;
  quantizeOptions = ["none", "1bar", "2bar", "4bar"] as const;
  queuedSceneIndex = signal<number | null>(null);
  launchSettingsOpen = signal(false);

  /**
   * Per-cell launch quantization. A cell can override the grid-wide setting —
   * a one-shot hit launches immediately while loops stay on the bar — and the
   * override lives on the pattern slot, so it is saved with the project and
   * undone with the edit that set it.
   */
  readonly quantizeCellOptions = [
    "global",
    "none",
    "1bar",
    "2bar",
    "4bar",
  ] as const;
  readonly cellLoopOptions = [null, 1, 2, 4, 8] as const;
  readonly cellActionClip = signal<SessionClipView | null>(null);
  readonly queuedCellKey = signal<string | null>(null);

  private quantizeTimer: ReturnType<typeof setTimeout> | null = null;
  private cellQuantizeTimer: ReturnType<typeof setTimeout> | null = null;
  private clockWaitOff: (() => void) | null = null;
  private linkWaitOff: (() => void) | null = null;

  /** True while launches should wait for incoming MIDI clock pulses. */
  readonly externalClockLocked = computed(() => {
    const clock = this.midiClock;
    return !!clock && clock.enabled() && clock.status() === "locked";
  });

  /** True while the shared Link-style grid has at least one synced peer. */
  readonly linkGridLocked = computed(() => {
    const link = this.linkPhase;
    return !!link && link.enabled() && link.status() === "synced";
  });

  nextLaunchBoundaryLabel = computed(() => {
    const bars = this.barsForQuantize(this.launchQuantize());
    if (!this.audioSession.isPlaying() || bars === 0) {
      return "Immediate launch";
    }
    if (this.externalClockLocked()) {
      return `Next ${bars === 1 ? "bar" : `${bars} bars`} · external clock`;
    }
    if (this.linkGridLocked()) {
      return `Next ${bars === 1 ? "bar" : `${bars} bars`} · Link grid`;
    }
    const seconds = this.nextBarDelay(bars);
    return `Next ${bars === 1 ? "bar" : `${bars} bars`} · ${seconds.toFixed(1)}s`;
  });

  // ── Data: projected from the real channels ──────────────────────────
  readonly tracks = computed<SessionTrackView[]>(() =>
    this.musicManager
      .tracks()
      .filter((track) => track.type !== "audio")
      .map((track) => ({
        id: track.id,
        name: track.name,
        muted: !!track.muted,
        color: track.color || "#2BA09C",
      })),
  );

  readonly scenes = computed<SessionSceneView[]>(() => {
    const all = this.musicManager.tracks();
    const columns = this.musicManager.sceneColumnCount();
    return Array.from({ length: columns }, (_, index) => {
      const named = all
        .filter((track) => track.type !== "audio")
        .map((track) => track.patternSlots?.[index]?.name)
        .find((name): name is string => !!name && !!name.trim());
      const followRule = this.musicManager.sceneFollowRule(index);
      const tempoOverride = this.musicManager.sceneTempoOverride(index);
      return {
        id: `scene-${index}`,
        index,
        name: named ?? `Scene ${index + 1}`,
        color: SCENE_COLORS[index % SCENE_COLORS.length],
        followRule,
        followLabel: this.sceneFollowLabel(followRule),
        tempoOverride,
        tempoLabel: tempoOverride === null ? "" : `${tempoOverride} BPM`,
      };
    });
  });

  readonly clips = computed<SessionClipView[]>(() => {
    const active = this.activeSceneColumn();
    const playing = this.scenePlaybackActive();
    const cells: SessionClipView[] = [];
    for (const track of this.musicManager.tracks()) {
      if (track.type === "audio") continue;
      (track.patternSlots ?? []).forEach((slot, index) => {
        cells.push({
          id: `${track.id}@${slot.id}`,
          trackId: track.id,
          sceneId: `scene-${index}`,
          sceneIndex: index,
          name: slot.name,
          isPlaying:
            playing &&
            active === index &&
            !this.musicManager.isClipLaunchStopped(track.id, slot.id),
          color: SCENE_COLORS[index % SCENE_COLORS.length],
          hasContent: this.musicManager.patternSlotHasContent(track, slot),
          slotId: slot.id,
          launchQuantize: slot.launchQuantize ?? null,
          loopBars: slot.loopBars ?? null,
          launchMode: this.musicManager.patternSlotLaunchMode(track, slot.id),
        });
      });
    }
    return cells;
  });

  getClipsForScene(sceneId: string): SessionClipView[] {
    return this.clips().filter((clip) => clip.sceneId === sceneId);
  }

  hasClipsForScene(sceneId: string): boolean {
    return this.getClipsForScene(sceneId).length > 0;
  }

  clipFor(trackId: string, sceneId: string): SessionClipView | undefined {
    return this.clips().find(
      (clip) => clip.trackId === trackId && clip.sceneId === sceneId,
    );
  }

  // ── Scene actions sheet ─────────────────────────────────────────────
  sceneActionSceneId = signal<string | null>(null);
  sceneNameInput = signal("");

  readonly actionScene = computed(() => {
    const id = this.sceneActionSceneId();
    return this.scenes().find((scene) => scene.id === id) ?? null;
  });

  openSceneActions(scene: SessionSceneView): void {
    this.sceneActionSceneId.set(scene.id);
    this.sceneNameInput.set(scene.name);
  }

  closeSceneActions(): void {
    this.sceneActionSceneId.set(null);
  }

  openLaunchSettings(): void {
    this.launchSettingsOpen.set(true);
  }

  closeLaunchSettings(): void {
    this.launchSettingsOpen.set(false);
  }

  setLaunchQuantize(value: string): void {
    const option = this.quantizeOptions.find((entry) => entry === value);
    if (!option) return;
    this.musicManager.setLaunchQuantize(option);
  }

  // ── Launch ──────────────────────────────────────────────────────────
  isSceneActive(scene: SessionSceneView): boolean {
    return (
      this.scenePlaybackActive() &&
      this.activeSceneColumn() === scene.index
    );
  }

  isSceneQueued(scene: SessionSceneView): boolean {
    return this.queuedSceneIndex() === scene.index;
  }

  // ── Per-cell launch quantization ────────────────────────────────────
  private cellQuantKey(clip: SessionClipView): string {
    return `${clip.trackId}:${clip.slotId ?? clip.id}`;
  }

  /** Effective setting for a cell: its slot override, else the grid default. */
  cellQuantizeSetting(clip: SessionClipView): LaunchQuantize | "global" {
    return clip.launchQuantize ?? "global";
  }

  cellQuantizeLabel(clip: SessionClipView): string {
    const setting = this.cellQuantizeSetting(clip);
    if (setting === "global") {
      const global = this.launchQuantize();
      return global === "none" ? "Q OFF" : `Q ${global.replace("bar", "B")}`;
    }
    return setting === "none"
      ? "Q OFF"
      : `Q ${setting.replace("bar", "B")}`;
  }

  cellLoopSetting(clip: SessionClipView): number | null {
    return clip.loopBars ?? null;
  }

  cellLoopOptionLabel(bars: number | null): string {
    if (bars === null) return "Full pattern";
    return bars === 1 ? "1 bar" : `${bars} bars`;
  }

  cellLoopLabel(clip: SessionClipView): string {
    return clip.loopBars ? this.cellLoopOptionLabel(clip.loopBars) : "Full pattern";
  }

  cellQuantizeBadge(clip: SessionClipView): string {
    const quantize = this.cellQuantizeLabel(clip);
    const loop = clip.loopBars ? ` ↻${clip.loopBars}B` : "";
    const mode =
      clip.launchMode === "trigger"
        ? " · 1×"
        : clip.launchMode === "toggle"
          ? " · TGL"
          : "";
    return `${quantize}${loop}${mode}`;
  }

  readonly clipLaunchModes: ClipLaunchMode[] = [
    "repeat",
    "trigger",
    "toggle",
  ];

  clipLaunchModeLabel(mode: ClipLaunchMode): string {
    return mode === "trigger" ? "Trigger" : mode === "toggle" ? "Toggle" : "Repeat";
  }

  setCellLaunchMode(clip: SessionClipView, mode: ClipLaunchMode): void {
    if (!clip.slotId) return;
    const saved = this.musicManager.setPatternSlotLaunchMode(
      clip.trackId,
      clip.slotId,
      mode,
    );
    if (!saved) {
      this.snackbar.error("Could not change this pattern's launch mode");
      return;
    }
    this.closeCellActions();
    this.haptic.light();
    this.snackbar.info(`${clip.name}: ${this.clipLaunchModeLabel(mode)} mode`);
  }

  setCellLoopBars(clip: SessionClipView, bars: number | null): void {
    if (!clip.slotId) return;
    const saved = this.musicManager.setPatternSlotLoopBars(
      clip.trackId,
      clip.slotId,
      bars,
    );
    if (!saved) {
      this.snackbar.error("Could not change this pattern's loop length");
      return;
    }
    this.closeCellActions();
    this.haptic.light();
  }

  isCellQueued(clip: SessionClipView): boolean {
    return this.queuedCellKey() === this.cellQuantKey(clip);
  }

  openCellActions(clip: SessionClipView): void {
    this.cellActionClip.set(clip);
  }

  closeCellActions(): void {
    this.cellActionClip.set(null);
  }

  setCellQuantize(
    clip: SessionClipView,
    value: LaunchQuantize | "global",
  ): void {
    if (!clip.slotId) return;
    const saved = this.musicManager.setPatternSlotLaunchQuantize(
      clip.trackId,
      clip.slotId,
      value === "global" ? null : value,
    );
    if (!saved) {
      this.snackbar.error("Could not change this pattern's launch boundary");
      return;
    }
    this.closeCellActions();
    this.haptic.light();
  }

  private barsForQuantize(setting: LaunchQuantize | "global"): number {
    if (setting === "none") return 0;
    if (setting === "1bar") return 1;
    if (setting === "2bar") return 2;
    if (setting === "4bar") return 4;
    return 0;
  }

  sceneStateLabel(scene: SessionSceneView): string {
    if (this.isSceneQueued(scene)) return "Queued";
    if (this.isSceneActive(scene)) return "Playing";
    return "Ready";
  }

  sceneLaunchLabel(scene: SessionSceneView): string {
    if (this.isSceneQueued(scene)) return "Queued";
    if (this.isSceneActive(scene)) return "Stop";
    return "Launch";
  }

  launchScene(scene: SessionSceneView): void {
    this.haptic.medium();
    if (this.isSceneActive(scene)) {
      this.stopAll();
      return;
    }
    this.clearCellQuantizeTimer();
    this.clearClockWait();
    this.clearLinkWait();
    this.queuedCellKey.set(null);
    const bars = this.barsForQuantize(this.launchQuantize());
    if (this.waitForExternalClock(bars, () =>
      this.commitSceneLaunch(scene),
      () => {
        this.clockWaitOff = null;
        this.queuedSceneIndex.set(null);
        this.snackbar.info(`External clock stopped — scene “${scene.name}” queue cancelled`);
      },
    )) {
      this.clearQuantizeTimer();
      this.queuedSceneIndex.set(scene.index);
      this.snackbar.info(
        `Scene “${scene.name}” queued — waits for ${bars === 1 ? "next bar" : `next ${bars} bars`} of external clock`,
      );
      return;
    }
    if (this.waitForLinkGrid(bars, () =>
      this.commitSceneLaunch(scene),
      () => {
        this.linkWaitOff = null;
        this.queuedSceneIndex.set(null);
        this.snackbar.info(`Link grid stopped — scene “${scene.name}” queue cancelled`);
      },
    )) {
      this.clearQuantizeTimer();
      this.queuedSceneIndex.set(scene.index);
      this.snackbar.info(
        `Scene “${scene.name}” queued — waits for ${bars === 1 ? "next bar" : `next ${bars} bars`} of Link grid`,
      );
      return;
    }
    const delay = this.nextBarDelay(bars);
    if (delay > 0) {
      this.queuedSceneIndex.set(scene.index);
      this.clearQuantizeTimer();
      this.quantizeTimer = setTimeout(() => {
        this.quantizeTimer = null;
        this.commitSceneLaunch(scene);
      }, delay * 1000);
      this.snackbar.info(
        `Scene “${scene.name}” queued — starts in ${delay.toFixed(1)}s`,
      );
      return;
    }
    this.commitSceneLaunch(scene);
  }

  private commitSceneLaunch(scene: SessionSceneView): void {
    this.queuedSceneIndex.set(null);
    const switched = this.musicManager.launchSceneColumn(scene.index);
    if (switched === 0) {
      this.snackbar.info(`Scene “${scene.name}” has no material yet`);
      return;
    }
    if (!this.audioSession.isPlaying()) this.audioSession.togglePlay();
    this.snackbar.info(`Scene “${scene.name}” launched`);
  }

  triggerLabelFor(trackId: string, sceneId: string): string {
    const clip = this.clipFor(trackId, sceneId);
    if (!clip) return "Empty clip";
    if (!clip.isPlaying) return `Launch ${clip.name}`;
    if (clip.launchMode === "toggle") return `Stop ${clip.name}`;
    if (clip.launchMode === "trigger") return `Restart ${clip.name}`;
    return `${clip.name} is playing`;
  }

  /**
   * Launch one cell: that channel switches, playback follows the scene.
   *
   * The launch honours the cell's quantization (overriding the grid setting),
   * so a clip can be armed to start on the next bar instead of tearing in
   * mid-phrase. An empty cell still creates its pattern immediately — there
   * is nothing to hear yet.
   */
  triggerClip(clip: SessionClipView): void {
    this.haptic.light();
    if (!clip.slotId) {
      this.createClip(clip);
      return;
    }
    if (clip.isPlaying && clip.launchMode === "toggle") {
      this.clearCellQuantizeTimer();
      this.clearClockWait();
      this.clearLinkWait();
      this.queuedCellKey.set(null);
      this.musicManager.stopClipPattern(clip.trackId, clip.slotId);
      this.snackbar.info(`${clip.name} stopped`);
      return;
    }
    const setting = this.cellQuantizeSetting(clip);
    const effective = setting === "global" ? this.launchQuantize() : setting;
    const bars = this.barsForQuantize(effective);
    this.clearCellQuantizeTimer();
    this.clearClockWait();
    this.clearLinkWait();
    if (this.waitForExternalClock(bars, () =>
      this.commitClipLaunch(clip),
      () => {
        this.clockWaitOff = null;
        this.queuedCellKey.set(null);
        this.snackbar.info(`External clock stopped — ${clip.name} queue cancelled`);
      },
    )) {
      this.clearQuantizeTimer();
      this.queuedSceneIndex.set(null);
      this.queuedCellKey.set(this.cellQuantKey(clip));
      this.snackbar.info(
        `${clip.name} queued — waits for ${bars === 1 ? "next bar" : `next ${bars} bars`} of external clock`,
      );
      return;
    }
    if (this.waitForLinkGrid(bars, () =>
      this.commitClipLaunch(clip),
      () => {
        this.linkWaitOff = null;
        this.queuedCellKey.set(null);
        this.snackbar.info(`Link grid stopped — ${clip.name} queue cancelled`);
      },
    )) {
      this.clearQuantizeTimer();
      this.queuedSceneIndex.set(null);
      this.queuedCellKey.set(this.cellQuantKey(clip));
      this.snackbar.info(
        `${clip.name} queued — waits for ${bars === 1 ? "next bar" : `next ${bars} bars`} of Link grid`,
      );
      return;
    }
    const delay = this.nextBarDelay(bars);
    if (delay > 0) {
      this.clearCellQuantizeTimer();
      this.clearQuantizeTimer();
      this.queuedSceneIndex.set(null);
      this.queuedCellKey.set(this.cellQuantKey(clip));
      this.cellQuantizeTimer = setTimeout(() => {
        this.cellQuantizeTimer = null;
        this.commitClipLaunch(clip);
      }, delay * 1000);
      this.snackbar.info(
        `${clip.name} queued — starts in ${delay.toFixed(1)}s`,
      );
      return;
    }
    this.commitClipLaunch(clip);
  }

  private commitClipLaunch(clip: SessionClipView): void {
    this.queuedCellKey.set(null);
    if (!clip.slotId) return;
    const switched = this.musicManager.launchClipPattern(
      clip.trackId,
      clip.slotId,
    );
    if (!switched) return;
    if (!this.audioSession.isPlaying()) this.audioSession.togglePlay();
    this.snackbar.info(`${clip.name} launched`);
  }

  /** Empty cell: add a pattern to this channel for the scene column. */
  createClip(clip: SessionClipView): void {
    const created = this.musicManager.createPatternSlot(
      clip.trackId,
      this.scenes()[clip.sceneIndex]?.name,
    );
    if (!created) {
      this.snackbar.error("Could not add a pattern to this channel");
      return;
    }
    this.haptic.medium();
  }

  // ── Follow actions (transport-driven, in the manager) ───────────────
  toggleFollow(): void {
    this.musicManager.setSceneFollowEnabled(!this.followEnabled());
    this.haptic.light();
  }

  setFollowBars(delta: number): void {
    this.musicManager.setSceneFollowBars(this.followBars() + delta);
    this.haptic.light();
  }

  // ── Per-scene follow rules ──────────────────────────────────────────
  readonly sceneRuleModes = ["inherit", "loop", "advance"] as const;

  private sceneFollowLabel(rule: SceneFollowRule | null): string {
    if (!rule) return "";
    return rule.mode === "loop"
      ? "LOOP"
      : `${rule.bars ?? this.followBars()}B`;
  }

  /** Which ending the scene action sheet should highlight. */
  sceneRuleMode(scene: SessionSceneView): "inherit" | "loop" | "advance" {
    return scene.followRule?.mode ?? "inherit";
  }

  sceneRuleBars(scene: SessionSceneView): number {
    return scene.followRule?.bars ?? this.followBars();
  }

  /**
   * Set how this scene ends. `inherit` removes the override so the scene
   * follows the global toggle again; `loop` holds it until another scene is
   * launched; `advance` moves on after the scene's own bar count.
   */
  setSceneRule(
    scene: SessionSceneView,
    mode: "inherit" | "loop" | "advance",
  ): void {
    if (mode === "inherit") {
      this.musicManager.setSceneFollowRule(scene.index, null);
      this.snackbar.info(
        `Scene “${scene.name}” follows the global Follow setting`,
      );
    } else if (mode === "loop") {
      this.musicManager.setSceneFollowRule(scene.index, { mode: "loop" });
      this.snackbar.info(`Scene “${scene.name}” loops until you launch another`);
    } else {
      const bars = this.sceneRuleBars(scene);
      this.musicManager.setSceneFollowRule(scene.index, {
        mode: "advance",
        bars,
      });
      this.snackbar.info(
        `Scene “${scene.name}” advances after ${bars} bar${bars === 1 ? "" : "s"}`,
      );
    }
    this.haptic.light();
  }

  adjustSceneRuleBars(scene: SessionSceneView, delta: number): void {
    this.musicManager.setSceneFollowRule(scene.index, {
      mode: "advance",
      bars: this.sceneRuleBars(scene) + delta,
    });
    this.haptic.light();
  }

  // ── Per-scene tempo overrides ───────────────────────────────────────
  adjustSceneTempo(scene: SessionSceneView, delta: number): void {
    const base = scene.tempoOverride ?? this.songTempo();
    const saved = this.musicManager.setSceneTempoOverride(
      scene.index,
      base + delta,
    );
    if (saved === null) {
      this.snackbar.error("Could not change this scene's tempo");
      return;
    }
    this.haptic.light();
  }

  toggleSceneTempo(scene: SessionSceneView): void {
    if (scene.tempoOverride === null) {
      this.musicManager.setSceneTempoOverride(scene.index, this.songTempo());
      this.snackbar.info(
        `Scene “${scene.name}” uses ${this.songTempo()} BPM — adjust with − or +`,
      );
    } else {
      this.clearSceneTempo(scene);
    }
    this.haptic.light();
  }

  clearSceneTempo(scene: SessionSceneView): void {
    this.musicManager.setSceneTempoOverride(scene.index, null);
    this.snackbar.info(
      `Scene “${scene.name}” follows the song tempo (${this.songTempo()} BPM)`,
    );
    this.haptic.light();
  }

  /** The launched scene's tempo override, for the header chip. */
  readonly activeSceneTempo = computed<SessionSceneView | null>(() => {
    const column = this.activeSceneColumn();
    if (column === null) return null;
    const scene = this.scenes().find((entry) => entry.index === column);
    return scene && scene.tempoOverride !== null ? scene : null;
  });

  /** The launched scene's override, for the header chip. */
  readonly activeSceneRule = computed<SessionSceneView | null>(() => {
    const column = this.activeSceneColumn();
    if (column === null) return null;
    const scene = this.scenes().find((entry) => entry.index === column);
    return scene && scene.followRule ? scene : null;
  });

  openActiveSceneActions(): void {
    const scene = this.activeSceneRule();
    if (scene) this.openSceneActions(scene);
  }

  stopAll(): void {
    this.haptic.medium();
    this.clearQuantizeTimer();
    this.clearCellQuantizeTimer();
    this.clearClockWait();
    this.queuedSceneIndex.set(null);
    this.queuedCellKey.set(null);
    this.musicManager.stopScenePlayback();
    if (this.audioSession.isPlaying()) this.audioSession.togglePlay();
    this.snackbar.info("Session stopped");
  }

  backToSong(): void {
    this.haptic.light();
    this.musicManager.backToArrangement();
    this.snackbar.info("Back to the arrangement");
  }

  toggleMute(track: SessionTrackView, event: Event): void {
    event.stopPropagation();
    this.musicManager.toggleMute(track.id);
    this.haptic.light();
  }

  // ── Scene CRUD against the pattern rack ─────────────────────────────
  renameSelectedScene(): void {
    const scene = this.actionScene();
    if (!scene) return;
    const name = this.sceneNameInput().trim();
    if (!name) {
      this.snackbar.warning("Scene name cannot be empty");
      return;
    }
    let renamed = 0;
    for (const track of this.musicManager.tracks()) {
      const slot = track.patternSlots?.[scene.index];
      if (!slot) continue;
      if (this.musicManager.renamePatternSlot(track.id, slot.id, name)) {
        renamed++;
      }
    }
    this.closeSceneActions();
    if (renamed === 0) {
      this.snackbar.error("No channel owns this scene");
      return;
    }
    this.snackbar.success(`Scene renamed to “${name}”`);
  }

  duplicateSelectedScene(): void {
    const scene = this.actionScene();
    if (!scene) return;
    // A duplicated scene keeps its ending; the copy is a new scene with new
    // slot ids, so the rule has to be re-applied to the new column.
    const rule = this.musicManager.sceneFollowRule(scene.index);
    const tempoOverride = scene.tempoOverride;
    let copies = 0;
    for (const track of this.musicManager.tracks()) {
      if (track.type === "audio") continue;
      const slot = track.patternSlots?.[scene.index];
      if (!slot) continue;
      const copy = this.musicManager.duplicatePatternSlot(track.id, slot.id);
      if (copy) copies++;
    }
    if (copies > 0) {
      const copyIndex = this.musicManager.sceneColumnCount() - 1;
      if (copyIndex >= 0) {
        if (rule) this.musicManager.setSceneFollowRule(copyIndex, rule);
        if (tempoOverride !== null) {
          this.musicManager.setSceneTempoOverride(copyIndex, tempoOverride);
        }
      }
    }
    this.closeSceneActions();
    if (copies === 0) {
      this.snackbar.error("No pattern to duplicate");
      return;
    }
    this.snackbar.success(`Scene “${scene.name}” duplicated`);
  }

  deleteSelectedScene(): void {
    const scene = this.actionScene();
    if (!scene) return;
    let removed = 0;
    for (const track of this.musicManager.tracks()) {
      if (track.type === "audio") continue;
      const slot = track.patternSlots?.[scene.index];
      if (!slot) continue;
      const error = this.musicManager.deletePatternSlot(track.id, slot.id);
      // Refusing the last pattern on a channel is expected; keep going.
      if (!error) removed++;
    }
    // The scene's rule keyed off a slot that no longer exists; drop it rather
    // than leave it waiting to attach to a future scene.
    this.musicManager.pruneSceneFollowRules();
    this.musicManager.pruneSceneTempoOverrides();
    this.closeSceneActions();
    if (removed === 0) {
      this.snackbar.error("Nothing could be deleted from this scene");
      return;
    }
    this.snackbar.success(`Scene “${scene.name}” deleted`);
  }

  launchSelectedScene(): void {
    const scene = this.actionScene();
    if (!scene) return;
    this.closeSceneActions();
    this.launchScene(scene);
  }

  captureSelectedSceneToArrangement(): void {
    const scene = this.actionScene();
    if (scene) this.captureSceneToArrangement(scene);
  }

  /**
   * Append the scene's pattern-bearing channels to the song end. The scene's
   * own advance length is used when it has one; otherwise the global Follow
   * interval supplies the block length.
   */
  captureSceneToArrangement(scene: SessionSceneView): void {
    const added = this.musicManager.appendSceneToArrangement(
      scene.index,
      this.sceneRuleBars(scene),
    );
    if (added === 0) {
      this.snackbar.info(`Scene “${scene.name}” has no material to capture`);
      return;
    }
    this.closeSceneActions();
    this.haptic.medium();
    this.snackbar.success(
      `Captured “${scene.name}” · ${added} clip${added === 1 ? "" : "s"} added at the song end`,
    );
  }

  /** Add a scene by adding a pattern to every pattern-bearing channel. */
  addScene(): void {
    const tracks = this.musicManager
      .tracks()
      .filter((track) => track.type !== "audio");
    if (tracks.length === 0) {
      this.snackbar.info("Add a channel before adding a scene");
      return;
    }
    const name = `Scene ${this.scenes().length + 1}`;
    let added = 0;
    for (const track of tracks) {
      if (this.musicManager.createPatternSlot(track.id, name)) added++;
    }
    this.haptic.medium();
    this.snackbar.success(`${name} added to ${added} channel${added === 1 ? "" : "s"}`);
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  /**
   * Steps in the bar that contains `step`.
   *
   * The grid edits in 16th-note steps, but a bar is only 16 steps in 4/4:
   * 3/4 and 6/8 are 12, 2/2 is 32. Launch quantization has to agree with the
   * metronome's own accents, so the bar length comes from the engine's meter
   * (including meter-map markers) instead of a fixed 16.
   */
  private stepsPerBarAt(step: number): number {
    const engine = this.audioSession.engine as {
      stepsPerBarAt?: (step: number) => number;
    };
    const steps =
      typeof engine.stepsPerBarAt === "function"
        ? engine.stepsPerBarAt(step)
        : NaN;
    return Number.isFinite(steps) && steps > 0 ? steps : 16;
  }

  /** Bar index containing an absolute song step (meter-map aware). */
  private barAtStep(step: number): number {
    const engine = this.audioSession.engine as {
      barAtStep?: (step: number) => number;
    };
    const bar = typeof engine.barAtStep === "function" ? engine.barAtStep(step) : NaN;
    if (Number.isFinite(bar) && bar >= 0) return bar;
    return Math.floor(Math.max(0, step) / this.stepsPerBarAt(step));
  }

  /** First step of a bar (meter-map aware). */
  private stepAtBar(bar: number): number {
    const engine = this.audioSession.engine as {
      stepAtBar?: (bar: number) => number;
    };
    const step = typeof engine.stepAtBar === "function" ? engine.stepAtBar(bar) : NaN;
    if (Number.isFinite(step) && step >= 0) return step;
    return Math.max(0, Math.round(bar)) * this.stepsPerBarAt(0);
  }

  private nextBarDelay(bars: number): number {
    if (bars <= 0 || !this.audioSession.isPlaying()) {
      return 0;
    }
    const tempo = this.audioSession.engine.tempo() || 120;
    const step = this.audioSession.engine.visualStep?.() ?? 0;
    // Land on the bar that starts `bars` whole bars after the one under the
    // playhead. A 3/4 launch used to wait for a 4/4 bar, which put it a beat
    // past the downbeat the metronome accents.
    const quantum = Math.max(1, Math.round(bars));
    const targetStep = this.stepAtBar(this.barAtStep(step) + quantum);
    const stepsToNext = Math.max(1, targetStep - step);
    // Every sequencer step is a 16th note at any meter: 60 / tempo / 4.
    return Math.max(0.05, (stepsToNext * 60) / tempo / 4);
  }

  private clearQuantizeTimer(): void {
    if (this.quantizeTimer) clearTimeout(this.quantizeTimer);
    this.quantizeTimer = null;
  }

  private clearCellQuantizeTimer(): void {
    if (this.cellQuantizeTimer) clearTimeout(this.cellQuantizeTimer);
    this.cellQuantizeTimer = null;
  }

  private clearClockWait(): void {
    this.clockWaitOff?.();
    this.clockWaitOff = null;
  }

  private clearLinkWait(): void {
    this.linkWaitOff?.();
    this.linkWaitOff = null;
  }

  /** Register a phase waiter when the shared Link-style grid drives launches. */
  private waitForLinkGrid(
    bars: number,
    run: () => void,
    cancel: () => void,
  ): boolean {
    const link = this.linkPhase;
    if (
      bars <= 0 ||
      !this.audioSession.isPlaying() ||
      !link ||
      !this.linkGridLocked()
    ) {
      return false;
    }
    this.clearLinkWait();
    this.linkWaitOff = link.waitForBar(
      bars,
      () => {
        this.linkWaitOff = null;
        run();
      },
      cancel,
    );
    return true;
  }

  /** Register a clock-phase waiter when external sync drives this launch. */
  private waitForExternalClock(
    bars: number,
    run: () => void,
    cancel: () => void,
  ): boolean {
    const clock = this.midiClock;
    if (
      bars <= 0 ||
      !this.audioSession.isPlaying() ||
      !clock ||
      !this.externalClockLocked()
    ) {
      return false;
    }
    this.clearClockWait();
    this.clockWaitOff = clock.waitForBar(
      bars,
      () => {
        this.clockWaitOff = null;
        run();
      },
      cancel,
    );
    return true;
  }

  ngOnDestroy(): void {
    this.clearQuantizeTimer();
    this.clearCellQuantizeTimer();
    this.clearClockWait();
    this.clearLinkWait();
  }

  trackByScene = (_index: number, scene: SessionSceneView) => scene.id;
  trackByTrackId = (_index: number, track: { id: string }) => track.id;
  trackByCell = (
    _index: number,
    cell: { trackId: string; sceneId: string },
  ) => `${cell.trackId}:${cell.sceneId}`;
}
