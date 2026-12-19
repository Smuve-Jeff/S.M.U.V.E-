import {
  Component,
  Input,
  inject,
  ElementRef,
  signal,
  computed,
  OnInit,
  OnDestroy,
  output,
  HostListener,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { AudioSessionService } from "../audio-session.service";
import {
  MusicManagerService,
  TrackModel,
} from "../../services/music-manager.service";
import { NeuralMixerService } from "../../services/neural-mixer.service";
import { VcaBusService } from "../vca-bus.service";
import { AutomationService } from "../automation.service";
import { SidechainRoutingService } from "../sidechain-routing.service";
import { HapticService } from "../../services/haptic.service";
import { AiService } from "../../services/ai.service";
import { Clip } from "../instrument.service";
import { SnackbarService } from "../../services/snackbar.service";
import { InteractionDialogService } from "../../services/interaction-dialog.service";
import { UIService } from "../../services/ui.service";
import { RecordingStatusService } from "../recording-status.service";
import { StudioVisualSchedulerService } from "../shared/studio-visual-scheduler.service";
import { StudioMeterComponent } from "../shared/studio-meter/studio-meter.component";
import { LoudnessMeter } from "../../services/loudness-meter";
import {
  AUX_BUS_EFFECTS,
  AUX_BUS_EFFECT_LABELS,
  AUX_BUS_IDS,
  DEFAULT_AUX_BUS_COUNT,
  DEFAULT_AUX_BUS_EFFECTS,
  MAX_AUX_BUS_COUNT,
  auxBusIdsForCount,
  isAuxBusEffect,
  isAuxBusId,
  type AuxBusEffect,
  type AuxBusId,
} from "../../utils/aux-bus-effects.util";

interface MeterReadings {
  [trackId: string]: number;
}

type MeterMode = "peak" | "rms" | "lufs";

export interface MixerInsertEntry {
  key: string;
  label: string;
  kind: "macro" | "live";
  slot?: number;
  slotId?: string;
  pluginId?: string;
  enabled: boolean;
}

export interface MixerInsertRequest {
  trackId: string;
  slot?: number;
  pluginId?: string;
}

type MonoCompatibilityState = "safe" | "wide" | "phase" | "none";

@Component({
  selector: "app-mixer",
  standalone: true,
  imports: [CommonModule, FormsModule, StudioMeterComponent],
  templateUrl: "./mixer.component.html",
  styleUrls: [
    "./mixer.component.css",
    /* Console-grade mixer polish shared with the DJ booth. Registered
       here (not in studio.component.css): emulated encapsulation keeps
       parent styles out of child templates, so the old shell-level
       import never reached these elements. */
    "../subcomponent-refinement.css",
    "../shared/platform-ux.css",
  ],
})
export class MixerComponent implements OnInit, OnDestroy {
  public readonly audioSession = inject(AudioSessionService);
  public readonly musicManager = inject(MusicManagerService);
  private readonly neuralMixer = inject(NeuralMixerService);
  private readonly haptic = inject(HapticService);
  public readonly vcaBuses = inject(VcaBusService);
  private readonly automation = inject(AutomationService, { optional: true });
  private readonly sidechainRouting = inject(SidechainRoutingService);
  public readonly aiService = inject(AiService);
  private readonly snack = inject(SnackbarService);
  readonly recordingStatus = inject(RecordingStatusService);
  private readonly visualScheduler = inject(StudioVisualSchedulerService);
  private readonly dialog = inject(InteractionDialogService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly ui = inject(UIService, { optional: true });

  @Input() activeClip: Clip | null = null;

  isPlaying = this.audioSession.isPlaying;
  isRecording = this.audioSession.isRecording;
  masterVolume = this.audioSession.masterVolume;
  masterMuted = this.audioSession.masterMuted;
  selectedTrackId = this.musicManager.selectedTrackId;
  tracks = this.musicManager.tracks;
  /** Solo-in-place isolation mode: cuts non-soloed channels at the fader. */
  readonly soloInPlace = this.musicManager.soloInPlace;

  /** Selected mixer pan law, shared with the engine's pan-stage compensation. */
  readonly panLaw = this.audioSession.engine.panLaw;

  /** Quick-open handoff to the Studio shell's Effects Rack view. */
  readonly openEffectsRack = output<MixerInsertRequest>();

  /** Viewport-fixed insert fly-out; fixed so the strip's overflow cannot clip it. */
  readonly insertMenu = signal<{ trackId: string; left: number; top: number } | null>(null);
  readonly insertMenuTrack = computed(() => {
    const id = this.insertMenu()?.trackId;
    return id ? this.tracks().find((track) => track.id === id) ?? null : null;
  });
  readonly insertMenuEntries = computed(() => {
    const track = this.insertMenuTrack();
    return track ? this.insertEntries(track) : [];
  });
  private insertMenuTrigger: HTMLElement | null = null;

  /**
   * Console view. The segmented control used to be decorative: "Strips" was
   * hard-coded active and the other two buttons had no handler, so a producer
   * could not reach the send or routing surfaces at all. Each mode now picks
   * exactly ONE send surface per strip (the compact AUX knobs for Strips, the
   * labelled SND A/B faders for Sends) instead of rendering both at once, and
   * Routing focuses the sidechain path.
   */
  mixerView = signal<"strips" | "sends" | "routing">("strips");
  /** Phone-only: phase meter and VCA rack (restored on demand). */
  phoneToolsOpen = signal(false);

  /**
   * Beginner mode progressively discloses the dense console controls: the
   * strip fader, pan, mute, solo and record arm stay visible, while sends,
   * phase, inserts A/B, VCAs, group buses and routing sit behind Advanced.
   */
  readonly beginnerMode = computed(() => this.ui?.beginnerMode() ?? false);
  readonly advancedOpen = signal(false);
  readonly showAdvanced = computed(
    () => !this.beginnerMode() || this.advancedOpen(),
  );
  readonly displayView = computed(() =>
    this.showAdvanced() ? this.mixerView() : "strips",
  );

  toggleAdvanced(): void {
    this.advancedOpen.update((value) => !value);
    this.haptic.light();
  }

  /** Active aux buses (A-P) and the bus-count selector shown in Sends. */
  readonly auxBusIds = computed<readonly AuxBusId[]>(() => {
    const engine = this.musicManager.engine as any;
    const count =
      typeof engine?.auxBusCount === "function"
        ? engine.auxBusCount()
        : DEFAULT_AUX_BUS_COUNT;
    return auxBusIdsForCount(count);
  });
  readonly auxBusCount = computed(() => this.auxBusIds().length);
  readonly auxBusCountOptions = Array.from(
    { length: MAX_AUX_BUS_COUNT },
    (_, index) => index + 1,
  );
  readonly auxBusEffectOptions = AUX_BUS_EFFECTS;
  private localAuxBusEffects = signal<Record<AuxBusId, AuxBusEffect>>({
    ...DEFAULT_AUX_BUS_EFFECTS,
  });

  auxBusEffect(bus: AuxBusId): AuxBusEffect {
    const engine = this.musicManager.engine as any;
    const live = engine?.auxBusEffects;
    if (typeof live === "function") {
      const map = live();
      if (map && isAuxBusEffect(map[bus])) return map[bus];
    }
    return this.localAuxBusEffects()[bus] ?? DEFAULT_AUX_BUS_EFFECTS[bus];
  }

  auxBusEffectLabel(effect: AuxBusEffect): string {
    return AUX_BUS_EFFECT_LABELS[effect] ?? effect;
  }

  setAuxBusEffect(bus: AuxBusId, effect: string): void {
    if (!isAuxBusEffect(effect)) return;
    const engine = this.musicManager.engine as any;
    if (typeof engine?.setAuxBusEffect === "function") {
      engine.setAuxBusEffect(bus, effect);
    }
    this.localAuxBusEffects.update((prev) => ({ ...prev, [bus]: effect }));
    this.haptic.light();
  }

  setAuxBusCount(value: number | string): void {
    const count = Number(value);
    if (!Number.isFinite(count)) return;
    const engine = this.musicManager.engine as any;
    if (typeof engine?.setAuxBusCount === "function") {
      engine.setAuxBusCount(count);
    }
    this.haptic.light();
  }

  /** Static send value for bus A-H (fixed field) or I-P (auxSends map). */
  sendValue(track: TrackModel, bus: AuxBusId): number {
    const fixed = AUX_BUS_IDS.indexOf(bus) < 8;
    const raw = fixed
      ? (track as any)[`send${bus}`]
      : (track as any).auxSends?.[bus];
    const value = Number(raw);
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  }

  sendTintClass(bus: AuxBusId): string {
    const index = AUX_BUS_IDS.indexOf(bus) % 8;
    return index === 0
      ? 'mix-send-a'
      : `mix-send-${AUX_BUS_IDS[index].toLowerCase()}`;
  }

  sendTitle(bus: AuxBusId): string {
    return `Send ${bus} · ${this.auxBusEffectLabel(this.auxBusEffect(bus))}`;
  }

  sendAriaLabel(bus: AuxBusId, trackName: string): string {
    const label = this.auxBusEffectLabel(this.auxBusEffect(bus));
    return `${label} send (${bus}) level for ${trackName}`;
  }

  sendShortLabel(bus: AuxBusId): string {
    const labels: Record<string, string> = {
      A: 'VERB',
      B: 'ECHO',
      C: 'CHOR',
      D: 'ROOM',
      E: 'PLATE',
      F: 'PING',
      G: 'FLANGE',
      H: 'SPRING',
    };
    return labels[bus] ?? `AUX ${bus}`;
  }
  mobileInspectorOpen = signal(true);

  setMixerView(view: "strips" | "sends" | "routing"): void {
    if (this.mixerView() === view) return;
    this.mixerView.set(view);
    this.haptic.light();
  }

  selectedTrack = computed(() =>
    this.tracks().find((t) => t.id === this.selectedTrackId()),
  );

  /** Real audio-summing group channels, distinct from VCA control groups. */
  busTracks = computed(() =>
    this.tracks().filter((track) => track.type === 'bus'),
  );

  /** Channels that can feed a bus. A bus cannot route into itself. */
  routableTracks = computed(() =>
    this.tracks().filter((track) => track.type !== 'bus'),
  );

  busMemberCount(busId: string): number {
    return this.tracks().filter((track) => track.busId === busId).length;
  }

  selectedTrackForMobile = computed(
    () => this.selectedTrack() ?? this.tracks()[0] ?? null,
  );

  toggleMobileInspector(): void {
    this.mobileInspectorOpen.update((open) => !open);
  }

  updatePanPercent(id: string, value: number): void {
    this.musicManager.updateTrackPan(id, Math.max(-100, Math.min(100, value)));
  }

  setPanLaw(value: number): void {
    const law = value === 0 ? 0 : value === -4.5 ? -4.5 : -3;
    this.audioSession.engine.setPanLaw(law as 0 | -3 | -4.5);
    this.haptic.light();
  }

  /** True when global or per-track A/B is muting this channel's inserts. */
  isTrackInsertsBypassed(track: TrackModel): boolean {
    return this.musicManager.isTrackInsertsBypassed(track);
  }

  /** Whether the global A/B control has anything to act on. */
  hasAnyInserts(): boolean {
    return this.tracks().some((track) => this.insertCount(track) > 0);
  }

  /** Macro slots plus live WASM kernels installed on this channel. */
  insertEntries(track: TrackModel): MixerInsertEntry[] {
    const macro: MixerInsertEntry[] = (track.fxSlots ?? []).flatMap(
      (slot, index) =>
        slot.type
          ? [
              {
                key: `macro:${slot.id}`,
                label: slot.type,
                kind: "macro" as const,
                slot: index + 1,
                slotId: slot.id,
                enabled:
                  !this.isTrackInsertsBypassed(track) && slot.enabled !== false,
              },
            ]
          : [],
    );
    const bypassed = new Set(track.bypassedPluginIds ?? []);
    const allBypassed = this.isTrackInsertsBypassed(track);
    const live: MixerInsertEntry[] = (track.pluginIds ?? []).map((id) => ({
      key: `live:${id}`,
      label: this.pluginInsertName(id),
      kind: "live" as const,
      pluginId: id,
      enabled: !allBypassed && !bypassed.has(id),
    }));
    return [...macro, ...live];
  }

  private pluginInsertName(id: string): string {
    return id
      .replace(/^smuve\./, "")
      .replace(/\.v\d+$/, "")
      .replace(/\./g, " ");
  }

  insertNames(track: TrackModel): string[] {
    return this.insertEntries(track).map((entry) => entry.label);
  }

  insertCount(track: TrackModel): number {
    return this.insertEntries(track).length;
  }

  insertSummary(track: TrackModel): string {
    const names = this.insertNames(track);
    if (!names.length) {
      return `No inserts on ${track.name} — open the rack to add EQ, compression or reverb`;
    }
    const noun = names.length === 1 ? "insert" : "inserts";
    if (this.isTrackInsertsBypassed(track)) {
      return `${names.length} ${noun} on ${track.name}: ${names.join(" · ")} — A/B bypassed`;
    }
    return `${names.length} ${noun} on ${track.name}: ${names.join(" · ")} — open the effects rack`;
  }

  insertEntryKey = (_: number, entry: MixerInsertEntry): string => entry.key;

  openInsertMenu(track: TrackModel, event?: Event): void {
    event?.stopPropagation();
    if (this.insertMenu()?.trackId === track.id) {
      this.closeInsertMenu();
      return;
    }
    this.selectTrack(track.id);
    const rect = (
      event?.currentTarget as HTMLElement | null
    )?.getBoundingClientRect?.();
    const viewportWidth =
      typeof window === "undefined" ? 1024 : window.innerWidth;
    const viewportHeight =
      typeof window === "undefined" ? 768 : window.innerHeight;
    const panelWidth = 248;
    const panelHeight = 300;
    const left = rect
      ? Math.max(
          8,
          Math.min(
            rect.left + rect.width / 2 - panelWidth / 2,
            viewportWidth - panelWidth - 8,
          ),
        )
      : 16;
    let top = rect ? rect.bottom + 6 : 72;
    if (rect && top + panelHeight > viewportHeight) {
      top = Math.max(8, rect.top - panelHeight - 6);
    }
    this.insertMenuTrigger = (event?.currentTarget as HTMLElement) ?? null;
    this.insertMenu.set({ trackId: track.id, left, top });
    setTimeout(() => {
      this.host.nativeElement
        .querySelector<HTMLElement>(
          ".mix-insert-popover .mix-insert-jump, .mix-insert-popover .mix-insert-open",
        )
        ?.focus();
    }, 0);
  }

  closeInsertMenu(restoreFocus = true): void {
    this.insertMenu.set(null);
    const trigger = this.insertMenuTrigger;
    this.insertMenuTrigger = null;
    if (restoreFocus) trigger?.focus?.();
  }

  @HostListener("document:keydown.escape")
  onInsertMenuEscape(): void {
    this.closeInsertMenu();
  }

  toggleInsertBypass(
    track: TrackModel,
    entry: MixerInsertEntry,
    event?: Event,
  ): void {
    event?.stopPropagation();
    if (this.isTrackInsertsBypassed(track)) return;
    if (entry.kind === "macro" && entry.slotId) {
      this.musicManager.toggleFxSlot(track.id, entry.slotId);
    } else if (entry.kind === "live" && entry.pluginId) {
      this.musicManager.toggleTrackPluginBypass(track.id, entry.pluginId);
    } else {
      return;
    }
    this.haptic.light();
  }

  toggleAllInsertsBypass(track: TrackModel, event?: Event): void {
    event?.stopPropagation();
    if (this.musicManager.isGlobalInsertsBypassed()) return;
    this.musicManager.toggleAllInsertsBypass(track.id);
    this.haptic.light();
  }

  toggleGlobalInsertsBypass(event?: Event): void {
    event?.stopPropagation();
    this.musicManager.toggleGlobalInsertsBypass();
    this.haptic.light();
  }

  beginMomentaryGlobalBypass(event?: Event): void {
    event?.stopPropagation();
    if (this.musicManager.globalInsertsBypassed()) return;
    if ((event as KeyboardEvent | undefined)?.key === " ") {
      event?.preventDefault();
    }
    this.musicManager.setGlobalInsertsBypassMomentary(true);
    this.haptic.light();
  }

  endMomentaryGlobalBypass(): void {
    this.musicManager.setGlobalInsertsBypassMomentary(false);
  }

  async toggleAbLevelMatch(event?: Event): Promise<void> {
    event?.stopPropagation();
    if (this.musicManager.abLevelMatchBusy()) return;
    const result = await this.musicManager.toggleAbLevelMatch();
    if (result.error) this.snack.info(result.message);
    else this.snack.success(result.message);
    this.haptic.medium();
  }

  async toggleTrackAbLevelMatch(track: TrackModel, event?: Event): Promise<void> {
    event?.stopPropagation();
    const result = await this.musicManager.toggleTrackAbLevelMatch(track.id);
    if (result.error) this.snack.info(result.message);
    else this.snack.success(result.message);
    this.haptic.medium();
  }

  @HostListener("document:pointerup")
  @HostListener("window:blur")
  onMomentaryGlobalRelease(): void {
    this.endMomentaryGlobalBypass();
  }

  jumpToInsert(
    track: TrackModel,
    entry: MixerInsertEntry,
    event?: Event,
  ): void {
    event?.stopPropagation();
    this.closeInsertMenu(false);
    this.selectTrack(track.id);
    this.openEffectsRack.emit({
      trackId: track.id,
      ...(entry.slot !== undefined ? { slot: entry.slot } : {}),
      ...(entry.pluginId ? { pluginId: entry.pluginId } : {}),
    });
  }

  openTrackInserts(track: TrackModel, event?: Event): void {
    event?.stopPropagation();
    this.closeInsertMenu(false);
    this.selectTrack(track.id);
    this.openEffectsRack.emit({ trackId: track.id });
  }

  private analyserMap = new Map<string, AnalyserNode>();
  private analyserBuffers = new Map<string, Float32Array<ArrayBuffer>>();
  private analyserSources = new Map<string, AudioNode>();
  private lufsAnalysers = new Map<string, AnalyserNode>();
  private lufsBuffers = new Map<string, Float32Array<ArrayBuffer>>();
  private lufsSources = new Map<string, AudioNode>();
  private lufsMeters = new Map<string, LoudnessMeter>();
  private lastMeterTime = 0;
  private masterBuffer: Float32Array<ArrayBuffer> | null = null;
  private dragCleanup: (() => void) | null = null;
  trackLevels = signal<MeterReadings>({});
  trackRmsLevels = signal<MeterReadings>({});
  trackLufsLevels = signal<MeterReadings>({});
  meterModes = signal<Record<string, MeterMode>>({});
  trackCorrelations = signal<MeterReadings>({});
  trackPeakHolds = signal<MeterReadings>({});
  masterPeakHold = signal(0);
  /**
   * Master peak, sampled by the metering task. It used to be a method that
   * pulled analyser data on every template evaluation, which made `scaleY`
   * change between Angular's two dev-mode checks (NG0100) and ignored the
   * scheduler's frame budget.
   */
  masterLevel = signal(0);
  private masterAnalyser?: AnalyserNode;
  /**
   * Live L/R phase correlation in [-1, 1], measured by the engine's stereo
   * metering tap. This read "UNAVAILABLE" permanently because the engine used
   * to expose a single downmixed analyser — there were no L/R vectors to
   * compare. The metering tap now keeps the channels separate, so the meter is
   * real; the mastering suite reads the same signal.
   */
  phaseCorrelation = this.audioSession.engine.outputCorrelation;
  readonly phaseCorrelationAvailable = true;
  outputLufs = this.audioSession.engine.outputLufs;
  private stopMeteringTask: (() => void) | null = null;

  // ── Pro: Sidechain routing map ─────────────────────────────
  /** Map of destination trackId → sidechain source trackId */

  ngOnInit() {
    this.startMetering();
  }

  ngOnDestroy() {
    this.dragCleanup?.();
    this.onStripTouchEnd();
    this.stopMeteringTask?.();
    this.stopMeteringTask = null;
    for (const [id, analyser] of this.analyserMap) {
      try {
        this.analyserSources.get(id)?.disconnect(analyser);
        analyser.disconnect();
      } catch {
        // AnalyserNode may already be disconnected by the audio graph owner.
      }
    }
    this.analyserMap.clear();
    this.analyserSources.clear();
    this.analyserBuffers.clear();
    for (const [id, analyser] of this.lufsAnalysers) {
      try {
        this.lufsSources.get(id)?.disconnect(analyser);
        analyser.disconnect();
      } catch {
        // AnalyserNode may already be disconnected by the audio graph owner.
      }
    }
    this.lufsAnalysers.clear();
    this.lufsSources.clear();
    this.lufsBuffers.clear();
    this.lufsMeters.clear();
    this.lastMeterTime = 0;
    // The master analyser belongs to AudioEngineService, not this view.
    this.masterAnalyser = undefined;
    this.masterBuffer = null;
  }

  trackById = (_: number, t: TrackModel) => t.id;
  trackBusById = (_: number, bus: { id: string }) => bus.id;

  private startMetering() {
    this.stopMeteringTask?.();
    this.stopMeteringTask = this.visualScheduler.register(
      () => this.updateMeters(),
      { fps: 24, immediate: true },
    );
  }

  private updateMeters(): void {
    const levels: MeterReadings = {};
    const rmsLevels: MeterReadings = {};
    const lufsLevels: MeterReadings = {};
    const tracks = this.tracks();
    const activeIds = new Set(tracks.map((track) => track.id));
    for (const [id, analyser] of this.analyserMap) {
      if (activeIds.has(id)) continue;
      this.analyserSources.get(id)?.disconnect(analyser);
      analyser.disconnect();
      this.analyserMap.delete(id);
      this.analyserSources.delete(id);
      this.analyserBuffers.delete(id);
    }
    for (const [id, analyser] of this.lufsAnalysers) {
      if (activeIds.has(id)) continue;
      try {
        this.lufsSources.get(id)?.disconnect(analyser);
        analyser.disconnect();
      } catch {
        /* already disconnected */
      }
      this.lufsAnalysers.delete(id);
      this.lufsSources.delete(id);
      this.lufsBuffers.delete(id);
      this.lufsMeters.delete(id);
    }
    const sampleRate = Number(this.audioSession.engine.ctx.sampleRate) || 48000;
    const now = typeof performance !== "undefined" && performance.now
      ? performance.now()
      : Date.now();
    const elapsedMs =
      this.lastMeterTime > 0 ? Math.max(1, now - this.lastMeterTime) : 50;
    this.lastMeterTime = now;
    tracks.forEach((track) => {
      let analyser = this.analyserMap.get(track.id);
      if (!analyser) {
        analyser = this.audioSession.engine.ctx.createAnalyser();
        analyser.fftSize = 64;
        const out = this.audioSession.engine.getTrackOutput(track.id);
        if (out) {
          try {
            out.connect(analyser);
            this.analyserSources.set(track.id, out);
          } catch {
            /* already connected */
          }
        }
        this.analyserMap.set(track.id, analyser);
      }
      let data = this.analyserBuffers.get(track.id);
      if (!data || data.length !== analyser.fftSize) {
        data = new Float32Array(analyser.fftSize);
        this.analyserBuffers.set(track.id, data);
      }
      levels[track.id] = this.measurePeak(analyser, data);

      const engineDb = (
        this.audioSession.engine as {
          getTrackMomentaryLevelDb?: (id: string) => number;
        }
      ).getTrackMomentaryLevelDb?.(track.id);
      rmsLevels[track.id] =
        typeof engineDb === "number" && Number.isFinite(engineDb)
          ? Math.min(1, Math.pow(10, engineDb / 20))
          : this.measureRms(analyser, data);

      lufsLevels[track.id] = this.measureLufs(
        track.id,
        sampleRate,
        elapsedMs,
      );
    });
    this.trackLevels.set(levels);
    this.trackRmsLevels.set(rmsLevels);
    this.trackLufsLevels.set(lufsLevels);

    const correlations: MeterReadings = {};
    for (const track of tracks) {
      const correlation = this.audioSession.engine.getTrackCorrelation(track.id);
      if (correlation !== null) correlations[track.id] = correlation;
    }
    this.trackCorrelations.set(correlations);

    const DECAY = 0.015;
    this.trackPeakHolds.update((holds) => {
      const next: MeterReadings = {};
      for (const track of tracks) {
        const lvl = this.getTrackLevel(track.id);
        next[track.id] = Math.max(lvl, (holds[track.id] ?? 0) - DECAY);
      }
      return next;
    });

    if (!this.masterAnalyser) {
      const master = (this.audioSession.engine as any).masterAnalyser;
      if (master) this.masterAnalyser = master;
    }
    let masterLvl = 0;
    if (this.masterAnalyser) {
      if (
        !this.masterBuffer ||
        this.masterBuffer.length !== this.masterAnalyser.fftSize
      ) {
        this.masterBuffer = new Float32Array(this.masterAnalyser.fftSize);
      }
      masterLvl = this.measurePeak(this.masterAnalyser, this.masterBuffer);
    }
    this.masterLevel.set(masterLvl);
    this.masterPeakHold.update((v) => Math.max(masterLvl, v - 0.015));
  }

  // ---- Meter helpers ----
  meterMode(id: string): MeterMode {
    return this.meterModes()[id] ?? "peak";
  }

  meterModeLabel(id: string): string {
    switch (this.meterMode(id)) {
      case "rms":
        return "RMS";
      case "lufs":
        return "LUFS";
      default:
        return "PEAK";
    }
  }

  meterModeTitle(track: TrackModel): string {
    const order: MeterMode[] = ["peak", "rms", "lufs"];
    const current = this.meterMode(track.id);
    const next = order[(order.indexOf(current) + 1) % order.length];
    const label = (mode: MeterMode) =>
      mode === "rms" ? "RMS" : mode === "lufs" ? "LUFS" : "Peak";
    return `Meter for ${track.name}: ${label(current)}. Tap to switch to ${label(next)}.`;
  }

  cycleMeterMode(id: string, event?: Event): void {
    event?.stopPropagation();
    const order: MeterMode[] = ["peak", "rms", "lufs"];
    const next = order[(order.indexOf(this.meterMode(id)) + 1) % order.length];
    this.meterModes.update((modes) => ({ ...modes, [id]: next }));
    this.trackPeakHolds.update((holds) => ({ ...holds, [id]: 0 }));
    this.haptic.light();
  }

  getTrackLevel(id: string): number {
    const mode = this.meterMode(id);
    const reading =
      mode === "rms"
        ? this.trackRmsLevels()[id]
        : mode === "lufs"
          ? this.trackLufsLevels()[id]
          : this.trackLevels()[id];
    return Math.min(1, reading || 0);
  }
  getTrackPeakHold(id: string): number {
    return Math.min(1, this.trackPeakHolds()[id] || 0);
  }

  trackCorrelation(id: string): number | null {
    return this.trackCorrelations()[id] ?? null;
  }

  trackMonoState(id: string): MonoCompatibilityState {
    const correlation = this.trackCorrelation(id);
    if (correlation === null) return "none";
    if (correlation < 0) return "phase";
    if (correlation < 0.3) return "wide";
    return "safe";
  }

  trackMonoText(id: string): string {
    const correlation = this.trackCorrelation(id);
    if (correlation === null) return "—";
    const rounded = Math.round(correlation * 100) / 100;
    const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
    return `${sign}${Math.abs(rounded).toFixed(2)}`;
  }

  trackMonoLabel(id: string): string {
    switch (this.trackMonoState(id)) {
      case "safe":
        return "MONO SAFE";
      case "wide":
        return "WIDE";
      case "phase":
        return "OUT OF PHASE";
      default:
        return "NO SIGNAL";
    }
  }

  trackMonoTitle(track: TrackModel): string {
    const label = this.trackMonoLabel(track.id);
    const value = this.trackMonoText(track.id);
    return `Mono compatibility for ${track.name}: ${label}${
      value === "—" ? "" : ` (${value})`
    }`;
  }

  /**
   * Peak amplitude of a time-domain analyser buffer, clamped to 0..1.
   *
   * The meters used to average `getByteFrequencyData` (÷255 per track, ÷200
   * for the master): that is spectral energy rather than level, and the two
   * divisors disagreed about what full scale meant. Track and master now read
   * the same measurement, and only from the metering task.
   */
  private measurePeak(
    analyser: AnalyserNode,
    buffer: Float32Array<ArrayBuffer>,
  ): number {
    analyser.getFloatTimeDomainData(buffer);
    let peak = 0;
    for (let i = 0; i < buffer.length; i++) {
      const amplitude = Math.abs(buffer[i]);
      if (amplitude > peak) peak = amplitude;
    }
    return Math.min(1, peak);
  }

  private measureRms(
    analyser: AnalyserNode,
    buffer: Float32Array<ArrayBuffer>,
  ): number {
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
    return Math.min(1, Math.sqrt(sum / Math.max(1, buffer.length)));
  }

  /**
   * Per-strip momentary loudness (BS.1770, 400 ms window) from a dead-end
   * analyser tap. The shared LoudnessMeter applies K-weighting and gating, so
   * the strip reading uses the same math as the master and export meters.
   */
  private measureLufs(
    trackId: string,
    sampleRate: number,
    elapsedMs: number,
  ): number {
    let analyser = this.lufsAnalysers.get(trackId);
    if (!analyser) {
      analyser = this.audioSession.engine.ctx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;
      const out = this.audioSession.engine.getTrackOutput(trackId);
      if (out) {
        try {
          out.connect(analyser);
          this.lufsSources.set(trackId, out);
        } catch {
          /* already connected */
        }
      }
      this.lufsAnalysers.set(trackId, analyser);
    }
    let meter = this.lufsMeters.get(trackId);
    if (!meter) {
      meter = new LoudnessMeter(sampleRate, 1);
      this.lufsMeters.set(trackId, meter);
    }
    let buffer = this.lufsBuffers.get(trackId);
    if (!buffer || buffer.length !== analyser.fftSize) {
      buffer = new Float32Array(analyser.fftSize);
      this.lufsBuffers.set(trackId, buffer);
    }
    analyser.getFloatTimeDomainData(buffer);
    const span = Math.max(
      1,
      Math.min(
        buffer.length,
        Math.round(sampleRate * (Math.min(elapsedMs, 1000) / 1000)),
      ),
    );
    const from = buffer.length - span;
    meter.push([buffer.subarray(from)], span);
    const momentary = meter.momentaryLufs();
    const lufs = Number.isFinite(momentary) ? Math.max(-70, momentary) : -70;
    return Math.min(1, Math.max(0, (lufs + 60) / 60));
  }

  // ---- Display helpers ----
  gainPercent(id: string): number {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return 0;
    return Math.round(Math.max(0, Math.min(1.5, t.gain)) * 100);
  }
  panPercent(id: string): number {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return 0;
    return Math.round((t.pan ?? 0) * 100);
  }
  faderBottomPct(id: string): number {
    const t = this.tracks().find((x) => x.id === id);
    if (!t) return 0;
    return (Math.max(0, Math.min(1.5, t.gain)) / 1.5) * 100;
  }
  masterFaderBottom(): number {
    return this.masterVolume();
  }
  isSelected(id: string): boolean {
    return this.selectedTrackId() === id;
  }

  // ---- Fader interactions (precision mobile) ----
  /** Explicit precision mode for touch, toggled from the header Fine button. */
  readonly fineFaderMode = signal(false);
  /** Fader showing fine-mode feedback: a track id or the master entry id. */
  readonly fineFaderIndicator = signal<string | null>(null);
  private faderPrevGain: Record<string, number> = {};

  toggleFineFaderMode(): void {
    this.fineFaderMode.update((on) => !on);
    this.fineFaderIndicator.set(null);
    this.haptic.light();
  }

  /** Key used when the master fader is the one being typed. */
  readonly masterFaderEntryId = "__master_fader__";
  /** Which fader readout is showing an inline number input. */
  editingFaderId = signal<string | null>(null);
  faderEntryDraft = signal("");

  onFaderPointerDown(ev: PointerEvent, trackId: string) {
    ev.stopPropagation();
    this.startFaderDrag(ev, trackId);
  }
  startFaderDrag(event: PointerEvent, trackId: string) {
    // Tap-to-position: pressing anywhere on the fader track jumps the fader
    // there (standard DAW behaviour) and the drag continues from that value.
    const rect = (event.currentTarget as HTMLElement)?.getBoundingClientRect?.();
    const fromPosition =
      rect && rect.height > 0
        ? Math.max(0, Math.min(1.5, ((rect.bottom - event.clientY) / rect.height) * 1.5))
        : null;
    let value = fromPosition ?? this.gainPercent(trackId) / 100;
    if (fromPosition !== null) this.musicManager.updateVolume(trackId, value);

    this.faderPrevGain[trackId] = value;
    let lastY = event.clientY;
    let lastTime = Date.now();
    this.fineFaderIndicator.set(null);
    let fineActive = false;

    const onMove = (moveEvent: PointerEvent) => {
      const now = Date.now();
      const dt = Math.max(1, now - lastTime);
      const velocity = Math.abs(moveEvent.clientY - lastY) / dt;
      // Move by the DELTA since the last frame at the ratio active for that
      // frame. (The old code re-scaled the whole accumulated dy whenever
      // pointer velocity crossed the threshold, so a slow→fast transition
      // made the fader jump.)
      const dy = lastY - moveEvent.clientY;
      lastY = moveEvent.clientY;
      lastTime = now;

      // Precision mode: explicit Fine toggle, slow drags or Shift.
      const isFine = this.fineFaderMode() || velocity < 0.3 || moveEvent.shiftKey;
      const ratio = isFine ? 1 / 600 : 1 / 200;
      if (isFine) {
        if (!fineActive) {
          fineActive = true;
          if (!this.fineFaderMode()) this.haptic.preset("detent");
        }
        if (this.fineFaderIndicator() !== trackId) {
          this.fineFaderIndicator.set(trackId);
        }
      } else if (fineActive) {
        fineActive = false;
        this.fineFaderIndicator.set(null);
      }

      value = Math.max(0, Math.min(1.5, value + dy * ratio));
      this.musicManager.updateVolume(trackId, value);

      // Haptic feedback at key levels
      this.checkFaderHaptics(trackId, value);
    };
    const onUp = () => {
      fineActive = false;
      this.fineFaderIndicator.set(null);
      // Snap to unity (1.0) if close
      const current = this.gainPercent(trackId) / 100;
      if (Math.abs(current - 1.0) < 0.03) {
        this.musicManager.updateVolume(trackId, 1.0);
        this.haptic.preset("faderUnity");
      }
    };
    this.installDrag(onMove, onUp);
  }

  /**
   * Keyboard control for the track fader. A `role="slider"` with tabindex but
   * no key handler is unreachable for keyboard users on desktop.
   */
  onFaderKeydown(event: KeyboardEvent, trackId: string): void {
    const step = event.shiftKey ? 5 : 1;
    const current = this.gainPercent(trackId);
    let next: number | null = null;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowRight":
        next = current + step;
        break;
      case "ArrowDown":
      case "ArrowLeft":
        next = current - step;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = 150;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.updateTrackVolume(trackId, next);
  }

  /** Open the readout as an exact percentage input. */
  startFaderEntry(id: string, current: number, event?: Event): void {
    event?.stopPropagation();
    this.editingFaderId.set(id);
    this.faderEntryDraft.set(String(current));
    if (typeof setTimeout === "function") {
      setTimeout(() => {
        const input = Array.from(
          document.querySelectorAll<HTMLInputElement>("[data-fader-entry]"),
        ).find((candidate) => candidate.dataset["faderEntry"] === id);
        input?.focus();
        input?.select();
      }, 0);
    }
  }

  cancelFaderEntry(): void {
    this.editingFaderId.set(null);
    this.faderEntryDraft.set("");
  }

  /** Apply the typed percentage, clamped to the fader's own range. */
  commitFaderEntry(id: string): void {
    if (this.editingFaderId() !== id) return;
    const raw = this.faderEntryDraft().trim();
    if (raw === "") {
      this.cancelFaderEntry();
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      this.cancelFaderEntry();
      return;
    }
    if (id === this.masterFaderEntryId) {
      this.audioSession.updateMasterVolume(
        Math.max(0, Math.min(100, Math.round(parsed))),
      );
    } else {
      this.updateTrackVolume(id, Math.max(0, Math.min(150, Math.round(parsed))));
    }
    this.cancelFaderEntry();
  }

  onFaderEntryKeydown(event: KeyboardEvent, id: string): void {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      this.commitFaderEntry(id);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.cancelFaderEntry();
    }
  }

  private installDrag(onMove: (event: PointerEvent) => void, onUp: () => void): void {
    this.dragCleanup?.();
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      this.dragCleanup = null;
      onUp();
    };
    this.dragCleanup = finish;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  }

  private checkFaderHaptics(trackId: string, v: number) {
    const prev = this.faderPrevGain[trackId] ?? v;
    // Unity crossing (1.0)
    if ((prev < 1.0 && v >= 1.0) || (prev > 1.0 && v <= 1.0)) {
      this.haptic.preset("faderUnity");
    }
    // Zero crossing
    if (prev > 0.02 && v <= 0.02) {
      this.haptic.preset("faderZero");
    }
    this.faderPrevGain[trackId] = v;
  }

  onMasterFaderPointerDown(event: PointerEvent) {
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement)?.getBoundingClientRect?.();
    let value =
      rect && rect.height > 0
        ? Math.max(
            0,
            Math.min(100, ((rect.bottom - event.clientY) / rect.height) * 100),
          )
        : this.masterVolume();
    if (rect && rect.height > 0) this.audioSession.updateMasterVolume(value);

    let lastY = event.clientY;
    let lastTime = Date.now();
    this.fineFaderIndicator.set(null);
    let fineActive = false;

    const onMove = (moveEvent: PointerEvent) => {
      const now = Date.now();
      const dt = Math.max(1, now - lastTime);
      const velocity = Math.abs(moveEvent.clientY - lastY) / dt;
      // Delta-based like the track fader: switching into precision mode must
      // not re-scale movement that already happened.
      const dy = lastY - moveEvent.clientY;
      lastY = moveEvent.clientY;
      lastTime = now;

      const isFine = this.fineFaderMode() || velocity < 0.3 || moveEvent.shiftKey;
      const scale = isFine ? 0.3 : 1.0;
      if (isFine) {
        if (!fineActive) {
          fineActive = true;
          if (!this.fineFaderMode()) this.haptic.preset("detent");
        }
        if (this.fineFaderIndicator() !== this.masterFaderEntryId) {
          this.fineFaderIndicator.set(this.masterFaderEntryId);
        }
      } else if (fineActive) {
        fineActive = false;
        this.fineFaderIndicator.set(null);
      }
      value = Math.max(0, Math.min(100, value + dy * scale));
      this.audioSession.updateMasterVolume(value);
    };
    const onUp = () => {
      fineActive = false;
      this.fineFaderIndicator.set(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    this.installDrag(onMove, onUp);
  }

  /** Keyboard control for the master fader (role=slider reachability). */
  onMasterFaderKeydown(event: KeyboardEvent): void {
    const step = event.shiftKey ? 5 : 1;
    const current = this.masterVolume();
    let next: number | null = null;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowRight":
        next = current + step;
        break;
      case "ArrowDown":
      case "ArrowLeft":
        next = current - step;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = 100;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.audioSession.updateMasterVolume(Math.max(0, Math.min(100, next)));
  }

  // ---- Pan ----
  onPanPointerDown(ev: PointerEvent, track: TrackModel) {
    ev.stopPropagation();
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = (ev.clientX - rect.left) / rect.width;
    const pan = Math.max(-1, Math.min(1, (ratio - 0.5) * 2));
    this.musicManager.updateTrackPan(track.id, pan * 100);
    // Pass the pan we just set: reading track.pan inside the drag used the
    // pre-press value, so the first pointermove snapped the pan back to where
    // it was before the press.
    this.startPanDrag(ev, track, pan, rect.width);
  }
  onPanClick(ev: MouseEvent, track: TrackModel) {
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = (ev.clientX - rect.left) / rect.width;
    const pan = Math.max(-1, Math.min(1, (ratio - 0.5) * 2));
    this.musicManager.updateTrackPan(track.id, pan * 100);
  }
  /** Keyboard control for the pan slider (role=slider reachability). */
  onPanKeydown(event: KeyboardEvent, track: TrackModel): void {
    const step = event.shiftKey ? 10 : 2;
    const current = this.panPercent(track.id);
    let next: number | null = null;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        next = current - step;
        break;
      case "ArrowRight":
      case "ArrowUp":
        next = current + step;
        break;
      case "Home":
        next = -100;
        break;
      case "End":
        next = 100;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.updatePanPercent(track.id, next);
  }
  private startPanDrag(
    event: PointerEvent,
    track: TrackModel,
    initialPan: number = track.pan ?? 0,
    trackWidth: number = 100,
  ) {
    const initialX = event.clientX;
    // Dragging across the slider's own width sweeps the full L↔R range; the
    // floor keeps the gesture usable on the narrow 84px strip.
    const span = Math.max(80, trackWidth);
    const perPx = 2 / span;
    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - initialX;
      const newPan = Math.max(-1, Math.min(1, initialPan + dx * perPx));
      this.musicManager.updateTrackPan(track.id, newPan * 100);
    };
    this.installDrag(onMove, () => {});
  }

  // ---- Long-press for quick-solo ----
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private longPressTrackId: string | null = null;
  private longPressStart: { x: number; y: number } | null = null;

  onStripTouchStart(event: TouchEvent, trackId: string): void {
    this.longPressTrackId = trackId;
    const touch = event.touches[0];
    this.longPressStart = touch
      ? { x: touch.clientX, y: touch.clientY }
      : null;
    this.longPressTimer = setTimeout(() => {
      // Long press = quick solo
      this.toggleSolo(trackId);
      this.haptic.preset("soloFlash");
      this.longPressTrackId = null;
      this.longPressStart = null;
    }, 450);
  }

  /**
   * Scrolling the strip bank is a horizontal drag; without this the 450ms solo
   * timer kept running and a scroll gesture soloed whichever strip was held.
   */
  onStripTouchMove(event: TouchEvent): void {
    if (!this.longPressTimer || !this.longPressStart) return;
    const touch = event.touches[0];
    if (!touch) return;
    const dx = touch.clientX - this.longPressStart.x;
    const dy = touch.clientY - this.longPressStart.y;
    if (Math.hypot(dx, dy) > 10) this.onStripTouchEnd();
  }

  onStripTouchEnd(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    this.longPressTrackId = null;
    this.longPressStart = null;
  }

  // ---- Selection / standard ops ----
  selectTrack(id: string): void {
    this.musicManager.selectedTrackId.set(id);
    this.haptic.preset("snap");
  }

  // ── VCA bus handlers (Sprint 2 starter) ───────────────────────────────
  /** Stable accessor so spec mocks without the audio-engine method still work. */
  private get engineApi(): any {
    return this.musicManager.engine;
  }

  /** True when an enabled VCA lane with keyframes owns this bus. */
  private isVcaLaneActive(busId: string): boolean {
    return (this.automation?.lanes?.() ?? []).some(
      (lane) =>
        lane.enabled &&
        lane.points.length > 0 &&
        lane.target.trackId === `vca:${busId}`,
    );
  }

  /** Reapply every VCA bus's multiplier onto its assigned tracks. Idempotent. */
  private refreshAllVcas(): void {
    if (!this.vcaBuses) return;
    const buses = this.vcaBuses.buses();
    const fn = this.engineApi?.setVcaMultiplier;
    if (typeof fn !== "function") return;
    for (const bus of buses) {
      // An active VCA lane owns the live multiplier; the saved fader value
      // stays as the fallback for when the lane is disabled or cleared.
      if (this.isVcaLaneActive(bus.id)) continue;
      const value = bus.muted ? 0 : bus.faderValue;
      const trackIds = this.vcaBuses.trackIdsForBus(bus.id);
      for (const tid of trackIds) fn.call(this.engineApi, tid, value);
    }
    // Reset any unassigned tracks back to unity gain.
    const assignments = this.vcaBuses.assignments();
    for (const [tid, vcaId] of Object.entries(assignments)) {
      if (vcaId == null) fn.call(this.engineApi, tid, 1);
    }
  }

  createVcaBus(): void {
    if (!this.vcaBuses) return;
    this.vcaBuses.createBus(`VCA ${this.vcaBuses.busCount() + 1}`);
  }

  deleteVcaBus(busId: string): void {
    if (!this.vcaBuses) return;
    this.vcaBuses.deleteBus(busId);
    this.refreshAllVcas();
  }

  onVcaFaderInput(busId: string, evt: Event): void {
    if (!this.vcaBuses) return;
    const value = parseFloat((evt.target as HTMLInputElement).value);
    if (Number.isNaN(value)) return;
    this.vcaBuses.setBusFader(busId, value);
    this.refreshAllVcas();
    this.automation?.captureWrite(`vca:${busId}`, 'vca', value, {
      interpolation: 'linear',
      min: 0,
      max: 1.5,
      smoothing: this.automation?.writeSmoothing() ?? 0,
    });
  }

  toggleVcaMute(busId: string): void {
    if (!this.vcaBuses) return;
    this.vcaBuses.toggleBusMute(busId);
    this.refreshAllVcas();
  }

  onAssignTrackToVca(trackId: string, busId: string): void {
    if (!this.vcaBuses) return;
    const fn = this.engineApi?.setVcaMultiplier;
    if (busId === "" || busId === "none") {
      this.vcaBuses.unassignTrack(trackId);
      if (typeof fn === "function") fn.call(this.engineApi, trackId, 1);
    } else {
      this.vcaBuses.assignTrack(trackId, busId);
      if (this.isVcaLaneActive(busId)) return;
      const bus = this.vcaBuses.buses().find((b) => b.id === busId);
      const value = bus ? (bus.muted ? 0 : bus.faderValue) : 1;
      if (typeof fn === "function") fn.call(this.engineApi, trackId, value);
    }
  }

  // ── Audio group buses (real summing channels) ───────────────────────
  /** Create a bus channel and open the routing page so it can be used at once. */
  createBusTrack(): void {
    const manager = this.musicManager as any;
    const bus =
      typeof manager.createBus === 'function'
        ? manager.createBus(`Group ${this.busTracks().length + 1}`)
        : null;
    if (!bus) {
      this.snack.error('Group bus could not be created');
      return;
    }
    this.mixerView.set('routing');
    this.haptic.medium();
    this.snack.success(`Group bus created · route channels into ${bus}`);
  }


  /** Move a channel between master and a group bus (undoable in the manager). */
  routeTrack(trackId: string, busId: string): void {
    const target = busId || undefined;
    const manager = this.musicManager as any;
    if (typeof manager.assignTrackToBus === 'function') {
      manager.assignTrackToBus(trackId, target);
    } else if (typeof manager.setTrackBus === 'function') {
      manager.setTrackBus(trackId, target);
    } else {
      return;
    }
    this.haptic.light();
    const trackName = this.findTrackName(trackId) || 'Channel';
    const busName = target ? this.findTrackName(target) : 'Master';
    this.snack.info(`${trackName} → ${busName}`);
  }

  async removeBusTrack(busId: string): Promise<void> {
    const bus = this.tracks().find((track) => track.id === busId);
    if (!bus) return;
    const approved = await this.dialog.confirm({
      title: 'Remove group bus',
      message:
        'Remove this bus? Its member channels return to the master output; their clips and settings are kept.',
      confirmLabel: 'Remove bus',
      tone: 'danger',
    });
    if (!approved) return;
    this.musicManager.removeTrack(busId);
    this.haptic.medium();
    this.snack.info(`${bus.name} removed · members returned to master`);
  }
  toggleMute(id: string): void {
    this.haptic.preset("muteFlash");
    this.musicManager.toggleMute(id);
  }
  toggleSolo(id: string): void {
    this.haptic.preset("soloFlash");
    this.musicManager.toggleSolo(id);
  }
  toggleSoloInPlace(): void {
    this.musicManager.toggleSoloInPlace();
    this.haptic.light();
  }
  toggleSoloSafe(id: string): void {
    this.haptic.light();
    this.musicManager.toggleSoloSafe(id);
  }
  togglePhase(id: string): void {
    this.haptic.light();
    this.musicManager.togglePhase(id);
  }
  /**
   * True when this track is armed for recording. Single source of truth is
   * RecordingStatusService.armedTrackIds — the same set that drives the
   * record-source flows and the R-button visuals — NOT a per-track field
   * (TrackModel has no `armed` member; keeping a parallel flag on the track
   * object let the R button and the actual armed state fall out of sync).
   */
  isArmed(id: string): boolean {
    return this.recordingStatus.isTrackArmed(id);
  }

  /**
   * True only while the transport is actually writing this track's take.
   * Distinct from armed: arming chooses the next pass's destination, this
   * lights the strip whose audio is being captured right now.
   */
  isReceivingTake(id: string): boolean {
    return this.recordingStatus.isTrackReceivingTake(id);
  }

  toggleArmTrack(id: string): void {
    this.haptic.medium();
    const track = this.tracks().find((t) => t.id === id);
    const trackName = track?.name || id;
    if (this.recordingStatus.isTrackArmed(id)) {
      this.recordingStatus.disarmTrack(id);
      return;
    }
    this.recordingStatus.armTrack(id);
    if (this.isRecording()) {
      // The live pass snapshotted its destinations when it started; arming now
      // is honest about applying to the NEXT pass instead of pretending this
      // strip is already capturing.
      this.snack.info(
        `${trackName} armed — takes start on the next record pass`,
      );
    }
  }
  async removeTrack(id: string, event: Event): Promise<void> {
    event.stopPropagation();
    // In-app dialog, not `window.confirm`: a native modal freezes the whole
    // WebView on Android (and returns false outright where the host does not
    // implement it), which made this destructive action look dead — or worse,
    // silently do nothing. Every other Studio prompt already goes through
    // InteractionDialogService.
    const approved = await this.dialog.confirm({
      title: "Remove mixer track",
      message:
        "Permanently remove this mixer track? Its notes, clips and effects are removed with it.",
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (approved) this.musicManager.removeTrack(id);
  }

  updateTrackVolume(id: string | number, value: number) {
    const gain = Math.max(0, Math.min(1.5, value / 100));
    // MusicManagerService.updateVolume moves the engine fader and the stored
    // value together, and skips the live write while a level lane owns it.
    this.musicManager.updateVolume(id as any, gain);
  }

  /**
   * Send level as a dB readout, so the Sends view shows what its tooltip
   * promises. The value is the real gain relationship — 1.0 is unity (0.0 dB),
   * 0 is silence — not an invented scale.
   */
  sendDb(value: number): string {
    const linear = Math.max(0, Number(value) || 0);
    if (linear <= 0) return "−∞ dB";
    const db = 20 * Math.log10(linear);
    // Typographic minus and explicit sign, matching the pan/fader scales that
    // already read "−0.5 / 0 / +1" elsewhere in the mixer.
    const sign = db > 0 ? "+" : db < 0 ? "−" : "";
    return `${sign}${Math.abs(db).toFixed(1)} dB`;
  }

  updateSend(id: string, send: AuxBusId | string, value: number) {
    if (!isAuxBusId(send)) return;
    // MusicManagerService.updateSend clamps at 1.0 (100%), moves the aux send
    // in the engine, and skips the live write while a send lane owns it.
    const normalized = Math.max(0, Math.min(1, value / 100));
    this.musicManager.updateSend(id, send, normalized);
  }

  // ── Pro: Sidechain routing ─────────────────────────────────
  /**
   * The sidechain chip used to be cosmetic: it toggled a local UI map while
   * the engine's real compressor routing (`connectSidechain` /
   * `disconnectSidechain` — worklet ducking of `target` by `trigger`) was
   * never called from anywhere in the app. The shared routing service now owns
   * both sides of that state, so a route restored from a saved project shows
   * up on the console exactly as it sounds.
   */
  readonly sidechainMap = computed(() => this.sidechainRouting.byTarget());

  toggleSidechain(trackId: string, sourceTrackId: string | null): void {
    this.haptic.medium();
    const trigger = sourceTrackId;
    const prev = this.sidechainMap()[trackId];
    if (trigger == null || trigger === "" || prev === trigger) {
      this.sidechainRouting.setRoute(trackId, null);
      this.snack.info(`Sidechain on ${this.findTrackName(trackId)} cleared`);
      return;
    }
    this.sidechainRouting.setRoute(trackId, trigger);
    this.snack.success(
      `Sidechain: ${this.findTrackName(trigger)} → ${this.findTrackName(trackId)}`,
    );
  }
  hasSidechain(trackId: string): boolean {
    return !!this.sidechainMap()[trackId];
  }
  sidechainSourceFor(trackId: string): string {
    return this.sidechainMap()[trackId] ?? "";
  }
  sidechainSourceNameFor(trackId: string): string {
    const sourceId = this.sidechainMap()[trackId];
    return this.findTrackName(sourceId);
  }
  /** Build a list of candidate source tracks (excluding the track itself) */
  sidechainCandidates(trackId: string): TrackModel[] {
    return this.tracks().filter((t) => t.id !== trackId);
  }
  private findTrackName(id: string | null | undefined): string {
    if (!id) return "";
    return this.tracks().find((t) => t.id === id)?.name ?? "";
  }

  // ---- AI / Master strip ----
  /**
   * Routing view helper — the number of tracks with a sidechain feed, so the
   * console can tell the artist whether the routing page is worth opening.
   */
  sidechainCount = computed(
    () => this.tracks().filter((t) => this.hasSidechain(t.id)).length,
  );

  applyNeuralMix(): void {
    this.neuralMixer.applyNeuralMix();
    this.haptic.medium();
    // Say what the heuristic actually did: no EQ or analysis is involved.
    this.snack.success(
      "Rough balance applied — randomized ±5% gain nudge, compressor added where missing",
    );
  }

  toggleMasterMute(): void {
    // Mute after the fader. Writing 0 into masterVolume made autosave persist
    // a temporary mute as the project's master gain.
    this.audioSession.setMasterMuted(!this.masterMuted());
  }
  resetMaster(): void {
    this.audioSession.setMasterMuted(false);
    this.audioSession.updateMasterVolume(80);
    this.haptic.medium();
    this.snack.info("Master reset to 80%");
  }
  openSmartEq(): void {
    this.aiService.getSmartMixAdvice(this.tracks());
    this.snack.info("Smart EQ suggestions are in S.M.U.V.E.");
  }

  // Color classifier for phase correlation readout
  phaseCorrelationColor(): string {
    if (!this.phaseCorrelationAvailable) return '#94a3b8';
    const p = this.phaseCorrelation();
    if (p < 0) return "#ff3d6e"; // red – out of phase
    if (p < 0.3) return "#ffb627"; // amber – wide
    return "#34f5c5"; // mint – mono-safe
  }
  phaseCorrelationLabel(): string {
    if (!this.phaseCorrelationAvailable) return 'UNAVAILABLE';
    const p = this.phaseCorrelation();
    if (p < 0) return "OUT OF PHASE";
    if (p < 0.3) return "WIDE";
    return "MONO SAFE";
  }
}
