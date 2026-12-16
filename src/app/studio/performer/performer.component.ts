import {
  Component,
  effect,
  inject,
  signal,
  computed,
  OnDestroy,
  OnInit,
} from "@angular/core";
import { CommonModule, DecimalPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { AudioSessionService } from "../audio-session.service";
import { KnobComponent } from "../shared/knob/knob.component";
import {
  MusicManagerService,
  PerformerScene,
} from "../../services/music-manager.service";
import {
  LiveEngineService,
  SCALE_ROOTS,
} from "../../services/live-engine.service";
import { HapticService } from "../../services/haptic.service";
import {
  InstrumentsService,
  InstrumentPreset,
} from "../../services/instruments.service";
import { PerformanceGridComponent } from "../performance-grid/performance-grid.component";
import { PerformanceRecordingService } from "../performance-recording.service";
import { RecordingStatusService } from "../recording-status.service";
import { RecordingWaveformComponent } from "../recording-waveform/recording-waveform.component";
import { FxMacrosService } from "../../services/fx-macros.service";
import {
  DjMidiService,
  type PerformerCCMapping,
} from "../../services/dj-midi.service";
import { Subscription } from "rxjs";

/** Coerce an unknown value (e.g. slider input) into a finite number, falling
 * back to `fallback` for null/NaN/Infinity inputs. Defined as a module-level
 * helper so it can be reused by any future strip/slider binding without `this` plumbing. */
function toFiniteNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

@Component({
  selector: "app-performer",
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    KnobComponent,
    PerformanceGridComponent,
    RecordingWaveformComponent,
    DecimalPipe,
  ],
  templateUrl: "./performer.component.html",
  styleUrls: ["./performer.component.css", "../shared/platform-ux.css"],
})
export class PerformerComponent implements OnDestroy, OnInit {
  public readonly audioSession = inject(AudioSessionService);
  public readonly musicManager = inject(MusicManagerService);
  public readonly liveEngine = inject(LiveEngineService);
  public readonly perfRecording = inject(PerformanceRecordingService);
  private readonly recordingStatus = inject(RecordingStatusService);
  private readonly haptic = inject(HapticService);
  private readonly instrumentsService = inject(InstrumentsService);
  public readonly midiService = inject(DjMidiService);

  layout = signal<"keyboard" | "pads" | "matrix" | "macros">("keyboard");
  /** Phone-only: rack knobs, live meters and the take waveform. */
  phoneToolsOpen = signal(false);
  scenes = this.musicManager.performerScenes;
  readonly scaleRoots = SCALE_ROOTS;
  /** The engine owns chord mode, so a project restore updates this in place. */
  smartChords = computed(() => this.liveEngine.smartChords());
  /** Note-on velocity in MIDI units (0–127). Standard default is 100.
   * Button-pressed velocity is normalized to 0–1 when handed to the live engine. */
  velocity = signal(100);
  octave = signal(0);
  activeKeys = signal<Set<number>>(new Set());
  availableInstruments = signal<InstrumentPreset[]>([]);
  activeInstrumentId = this.liveEngine.activeInstrument;
  pitchBend = signal(0);
  selectedTrack = computed(() =>
    this.musicManager
      .tracks()
      .find((t) => t.id === this.musicManager.selectedTrackId()),
  );
  modWheel = signal(0);
  spectrumData = signal<number[]>(new Array(64).fill(0));
  performanceLog = signal<string[]>([]);
  private visualizerFrame: number | null = null;
  private lastVisualizerUpdate = 0;
  private static readonly VISUALIZER_FRAME_BUDGET_MS = 33; // ~30fps cap

  private readonly activePointers = new Map<number, number>();

  /** FX Macros — one-finger XY control over master EQ + limiter + reverb. */
  public readonly fxMacros = inject(FxMacrosService);
  /** ptr<=>position while dragging. Null when not engaged. */
  private xyPointerId: number | null = null;

  /** MIDI subscriptions */
  private midiSubs = new Subscription();

  /** MIDI device picker panel visibility */
  midiPanelOpen = signal(false);
  /** MIDI mapping editor panel visibility */
  midiMappingEditorOpen = signal(false);
  /** Status line for CC map import/export. */
  midiMapMessage = signal<string | null>(null);
  /** MIDI activity log panel visibility */
  midiLogOpen = signal(false);

  keyboardKeys = this.generateKeyboardKeys();
  performerPads = this.generatePads();

  constructor() {
    this.availableInstruments.set(this.instrumentsService.getPresets());
    // Octave is performer state with no engine home; adopt the saved value.
    this.octave.set(this.musicManager.livePerformance().octave ?? 0);
    // Audio waits for a gesture, but the rack's CUT/RES/ATK/REL should already
    // name the selected patch on load instead of showing engine defaults.
    this.liveEngine.previewPatchReadout(this.activeInstrumentId());

    // Record what the engine actually played, not the key that was pressed:
    // Smart Chords and Note Repeat generate their notes inside the engine, so
    // subscribing here captures every chord tone and every repeat.
    this.midiSubs.add(
      this.liveEngine.noteEvents$.subscribe((event) => {
        if (event.type !== "on") return;
        if (this.audioSession.isRecording()) {
          this.musicManager.recordLiveNote(event.midi, event.velocity);
        }
        this.perfRecording.recordMidi(event.midi, event.velocity);
      }),
    );

    this.startVisualizer();

    // The keyboard/pads used to play through their own Tone destination, which
    // bypassed every project channel (fader, pan, inserts, sends, metering).
    // Follow the selected channel so the Performer is monitoring the same
    // signal path as the rest of the Studio; no selection falls back to master.
    effect(() => {
      const trackId = this.musicManager.selectedTrackId();
      const engine = this.musicManager.engine as any;
      const target =
        trackId && typeof engine?.getTrackOutput === "function"
          ? engine.getTrackOutput(trackId)
          : null;
      this.liveEngine.setOutputTarget(target ?? null);
    });
  }

  ngOnInit(): void {
    // Auto-init MIDI on performer mount
    this.midiService.autoInit();

    // Subscribe to MIDI note on → trigger performer keys
    this.midiSubs.add(
      this.midiService.performerNoteOn.subscribe((ev) => {
        const midiNote = ev.note;
        const vel = ev.velocity;
        this.liveEngine.initialize().then(() => {
          this.liveEngine.triggerNoteStart(midiNote + this.octave() * 12, vel);
          this.activeKeys.update((keys) => {
            const next = new Set(keys);
            next.add(midiNote);
            return next;
          });
        });
      }),
    );

    // Subscribe to MIDI note off
    this.midiSubs.add(
      this.midiService.performerNoteOff.subscribe((ev) => {
        const midiNote = ev.note;
        this.liveEngine.triggerNoteEnd(midiNote + this.octave() * 12);
        this.activeKeys.update((keys) => {
          const next = new Set(keys);
          next.delete(midiNote);
          return next;
        });
      }),
    );

    // Subscribe to MIDI CC → performer controls (uses performerCCMap for custom mappings)
    this.midiSubs.add(
      this.midiService.performerCC.subscribe((ev) => {
        // Check custom performer CC mappings first
        const customMap = this.midiService
          .performerCCMap()
          .find(
            (m) => m.controller === ev.controller && m.channel === ev.channel,
          );
        const target = customMap?.target ?? this.defaultCCTarget(ev.controller);
        this.applyCCTarget(target, ev.value);
      }),
    );
  }

  ngOnDestroy() {
    if (this.visualizerFrame) cancelAnimationFrame(this.visualizerFrame);
    this.midiSubs.unsubscribe();
  }

  // ────────────────────────────────────────────────────────────────
  // Multi-take recording wiring
  // ────────────────────────────────────────────────────────────────
  toggleArm() {
    // Toggles armed → immediately starts capture so the user can dive in.
    // Pressing again while recording finalizes the take.
    if (this.perfRecording.isRecording()) {
      const track = this.selectedTrack();
      this.perfRecording
        .finishTake(track?.id, track?.name)
        .catch(() => undefined);
      this.haptic.medium();
      this.recordingStatus.endRecording("performer");
      return;
    }
    if (!this.perfRecording.isArmed()) {
      this.perfRecording.arm();
      this.haptic.light();
      // Auto-start capture within a short delay so the artist can prepare.
      setTimeout(() => {
        const track = this.selectedTrack();
        this.perfRecording.startRecording(track?.id, track?.name);
        this.haptic.medium();
        this.recordingStatus.beginRecording("performer", {
          type: "performer",
          takeNumber: this.perfRecording.armedTakeNumber(),
          trackName: track?.name,
        });
      }, 120);
    } else {
      this.perfRecording.disarm();
    }
  }

  /** Convert dBFS (-60..0) to a 0-100 percentage for meter fills. */
  dbToPct(db: number): number {
    if (!isFinite(db) || db <= -60) return 0;
    if (db >= 0) return 100;
    // Map -60..0 → 0..100 with a perceptual curve
    const raw = ((db + 60) / 60) * 100;
    return Math.round(Math.max(0, Math.min(100, raw)));
  }

  /** Format a duration in ms as M:SS.s */
  formatTakeDuration(ms: number): string {
    if (!ms || !isFinite(ms)) return "0:00.0";
    const total = Math.floor(ms / 1000);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    const tenths = Math.floor((ms % 1000) / 100);
    return `${minutes}:${seconds.toString().padStart(2, "0")}.${tenths}`;
  }

  private startVisualizer() {
    const update = (timestamp: number) => {
      // Throttle to ~30 fps — saves CPU/battery on mobile without visible difference in a 64-bar strip
      if (
        timestamp - this.lastVisualizerUpdate >=
        PerformerComponent.VISUALIZER_FRAME_BUDGET_MS
      ) {
        const analyser = this.musicManager.engine.masterAnalyser;
        if (analyser) {
          const data = new Uint8Array(analyser.frequencyBinCount);
          analyser.getByteFrequencyData(data);
          const downsampled: number[] = [];
          const step = Math.max(1, Math.floor(data.length / 64));
          for (let i = 0; i < 64; i++) {
            downsampled.push(data[i * step] / 255);
          }
          this.spectrumData.set(downsampled);
        }
        this.lastVisualizerUpdate = timestamp;
      }
      this.visualizerFrame = requestAnimationFrame(update);
    };
    this.visualizerFrame = requestAnimationFrame(update);
  }

  generateKeyboardKeys() {
    const keys = [];
    const names = [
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
    for (let i = 0; i < 25; i++) {
      const midi = 48 + i;
      keys.push({
        midi,
        name: "" + names[midi % 12] + (Math.floor(midi / 12) - 1),
      });
    }
    return keys;
  }

  generatePads() {
    const pads = [];
    const colors = [
      "#f43f5e",
      "#ec4899",
      "#d946ef",
      "#a855f7",
      "#8b5cf6",
      "#6366f1",
      "#3b82f6",
      "#0ea5e9",
    ];
    for (let i = 0; i < 16; i++) {
      pads.push({
        midi: 36 + i,
        name: "Pad " + (i + 1),
        color: colors[i % colors.length],
      });
    }
    return pads;
  }

  isBlackKey(midi: number): boolean {
    return [1, 3, 6, 8, 10].includes(midi % 12);
  }
  isKeyPressed(midi: number): boolean {
    return this.activeKeys().has(midi);
  }

  setLayout(mode: "keyboard" | "pads" | "matrix" | "macros") {
    this.layout.set(mode);
  }

  // ── FX Macros XY Pad handlers ─────────────────────────────────────

  onPadDown(event: PointerEvent, padEl: HTMLElement): void {
    event.preventDefault();
    padEl.setPointerCapture?.(event.pointerId);
    this.xyPointerId = event.pointerId;
    this.fxMacros.engage();
    this.updatePadXY(event, padEl);
  }

  onPadMove(event: PointerEvent, padEl: HTMLElement): void {
    if (this.xyPointerId !== event.pointerId) return;
    event.preventDefault();
    this.updatePadXY(event, padEl);
  }

  onPadUp(event: PointerEvent, padEl: HTMLElement): void {
    if (this.xyPointerId !== event.pointerId) return;
    padEl.releasePointerCapture?.(event.pointerId);
    this.xyPointerId = null;
    this.fxMacros.release();
  }

  private updatePadXY(event: PointerEvent, padEl: HTMLElement): void {
    const rect = padEl.getBoundingClientRect();
    const safeRect = {
      w: Math.max(1, rect.width),
      h: Math.max(1, rect.height),
    };
    const x = Math.max(
      0,
      Math.min(1, (event.clientX - rect.left) / safeRect.w),
    );
    const yRaw = (event.clientY - rect.top) / safeRect.h;
    // Y on-screen = (clientY - top) / h → 0 at top, 1 at bottom.
    // Map to engine Y: top of pad = 1 (max), bottom = 0 (min). Invert.
    const y = 1 - Math.max(0, Math.min(1, yRaw));
    this.fxMacros.setXY(x, y);
  }
  toggleSmartChords() {
    this.liveEngine.setSmartChords(!this.liveEngine.smartChords());
  }
  nudgeOctave(delta: number) {
    const next = Math.min(2, Math.max(-2, this.octave() + delta));
    this.octave.set(next);
    // Saved with the set so a reopened live rig keeps its transposition.
    this.musicManager.setLivePerformance({ octave: next });
  }

  /**
   * Route the performer's channel trims through the manager, exactly like the
   * mixer: a direct `tracks.update` bypassed undo, the coalesced fader merge
   * and — while write is armed — automation capture, so two surfaces editing
   * the same channel behaved differently.
   */
  updateTrackVolume(val: number) {
    const trackId = this.musicManager.selectedTrackId();
    if (trackId !== null) {
      this.musicManager.updateVolume(trackId, val / 100);
    }
  }

  updateTrackPan(val: number) {
    const trackId = this.musicManager.selectedTrackId();
    if (trackId !== null) {
      this.musicManager.updateTrackPan(trackId, val);
    }
  }

  async setInstrument(presetId: string) {
    await this.liveEngine.initialize();
    await this.liveEngine.setInstrument(presetId);
    // Choosing an instrument here is choosing the channel's instrument: the
    // track must keep playing (and exporting) the timbre the artist just
    // auditioned, not the one it had before.
    const trackId = this.musicManager.selectedTrackId();
    if (trackId) this.musicManager.setInstrument(trackId, presetId);
    this.haptic.light();
  }

  async onKeyDown(midi: number, event?: PointerEvent) {
    if (event && event.pointerType === "touch") {
      const prevMidi = this.activePointers.get(event.pointerId);
      if (prevMidi !== undefined && prevMidi !== midi) {
        this.onKeyUp(prevMidi, event);
      }
      this.activePointers.set(event.pointerId, midi);
    }
    // CRITICAL: Resume AudioContext if suspended (browser autoplay policy)
    this.liveEngine.resumeContext();
    await this.liveEngine.initialize();
    const actualMidi = midi + this.octave() * 12;
    const velocity01 = this.velocity01();
    this.liveEngine.triggerNoteStart(actualMidi, velocity01);
    this.haptic.light();

    // `noteEvents$` owns recording: it fires once per sounded note, so chords
    // and repeats are captured without this handler second-guessing the engine.

    this.activeKeys.update((keys) => {
      const next = new Set(keys);
      next.add(midi);
      return next;
    });
    this.performanceLog.update((log) => [
      this.liveEngine.midiToNote(actualMidi),
      ...log.slice(0, 9),
    ]);
  }

  onKeyUp(midi: number, event?: PointerEvent) {
    const actualMidi = midi + this.octave() * 12;
    // Always release note, even if AudioContext was suspended
    this.liveEngine.triggerNoteEnd(actualMidi);

    this.activeKeys.update((keys) => {
      const next = new Set(keys);
      next.delete(midi);
      return next;
    });
    // Release pointer tracking
    if (event && event.pointerType === "touch") {
      this.activePointers.delete(event.pointerId);
    }
  }

  onPadPointerDown(event: PointerEvent, midi: number) {
    event.preventDefault();
    event.stopPropagation();
    this.onKeyDown(midi, event);
  }

  onPadPointerUp(event: PointerEvent, midi: number) {
    this.onKeyUp(midi, event);
  }

  onPitchBend(event: any) {
    const val = parseFloat(event.target.value);
    this.pitchBend.set(val);
    this.liveEngine.setPitchBend(val);
  }

  onModWheel(event: any) {
    const val = parseFloat(event.target.value);
    this.modWheel.set(val);
    this.liveEngine.setModWheel(val);
  }

  /** Velocity slider in the keyboard expression strip — 0–127 MIDI units.
   * Internally clamps and stores as an integer; passed downstream as 0–1. */
  onVelocity(event: any) {
    const raw = event?.target?.value;
    const numeric = toFiniteNumber(raw, 100);
    const clamped = Math.max(0, Math.min(127, Math.round(numeric)));
    this.velocity.set(clamped);
  }

  /** Coerce an unknown value (e.g. slider input) into a finite number, falling
   * back to `fallback` for null/NaN/Infinity inputs. Defined as a free function
   * so it can be reused by any future strip/slider binding without `this` plumbing. */
  toFiniteNumber(value: unknown, fallback: number): number {
    return toFiniteNumber(value, fallback);
  }

  /** Convert internal MIDI velocity (0–127) to a normalized 0–1 value the
   * audio engine consumes for triggerAttackRelease / triggerAttack. */
  velocity01(): number {
    return this.velocity() / 127;
  }

  /** Map MIDI velocity (0–127) onto a standard musical dynamic marking (pianissimo → fortissimo)
   * so the slider label reads musically rather than as a raw integer. */
  velocityLevelLabel = computed(() => {
    const v = this.velocity();
    if (v < 16) return "ppp";
    if (v < 32) return "pp";
    if (v < 48) return "p";
    if (v < 64) return "mp";
    if (v < 80) return "mf";
    if (v < 96) return "f";
    if (v < 112) return "ff";
    return "fff";
  });

  launchScene(scene: PerformerScene) {
    this.musicManager.launchScene(scene.id);
    this.haptic.medium();
  }

  isSceneActive(scene: PerformerScene): boolean {
    return this.musicManager.activeSceneId() === scene.id;
  }

  // ── MIDI CC routing helpers ──────────────────────────
  private defaultCCTarget(controller: number): string {
    switch (controller) {
      case 1:
        return "modulation";
      case 7:
        return "volume";
      case 10:
        return "pan";
      default:
        return "none";
    }
  }

  private applyCCTarget(target: string, value: number): void {
    switch (target) {
      case "modulation":
        this.modWheel.set(value);
        this.liveEngine.setModWheel(value);
        break;
      case "volume":
        this.updateTrackVolume(value * 100);
        break;
      case "pan":
        this.updateTrackPan((value - 0.5) * 200);
        break;
    }
  }

  // ── MIDI Learn ────────────────────────────────────────
  startLearn(target: string): void {
    this.haptic.light();
    this.midiService.startPerformerLearn(target);
  }

  cancelLearn(): void {
    this.midiService.cancelPerformerLearn();
  }

  getCCMappingLabel(target: string): string {
    const mapping = this.midiService
      .performerCCMap()
      .find((m) => m.target === target);
    return mapping ? `CH${mapping.channel} CC${mapping.controller}` : "—";
  }

  // ── MIDI mapping editor ───────────────────────────────
  toggleMappingEditor(): void {
    this.midiMappingEditorOpen.update((v) => !v);
    if (this.midiMappingEditorOpen()) this.midiMapMessage.set(null);
  }

  performerMidiMapExportPayload(): {
    version: number;
    performerCC: PerformerCCMapping[];
  } {
    return {
      version: 1,
      performerCC: this.midiService.performerCCMap().map((mapping) => ({
        ...mapping,
      })),
    };
  }

  exportPerformerMidiMap(): void {
    if (typeof document === "undefined" || typeof URL === "undefined") return;
    const blob = new Blob(
      [JSON.stringify(this.performerMidiMapExportPayload(), null, 2)],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "smuve-performer-cc-map.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    const count = this.midiService.performerCCMap().length;
    this.midiMapMessage.set(
      `Exported ${count} CC mapping${count === 1 ? "" : "s"}.`,
    );
    this.haptic.light();
  }

  private parsePerformerMidiMap(value: unknown): PerformerCCMapping[] | null {
    if (!value || typeof value !== "object") return null;
    const source =
      (value as { performerCC?: unknown; mappings?: unknown }).performerCC ??
      (value as { mappings?: unknown }).mappings ??
      value;
    if (!Array.isArray(source)) return null;

    const byTarget = new Map<string, PerformerCCMapping>();
    for (const item of source) {
      if (!item || typeof item !== "object") continue;
      const raw = item as Record<string, unknown>;
      const target = typeof raw.target === "string" ? raw.target.trim() : "";
      const channel = Number(raw.channel);
      const controller = Number(raw.controller);
      if (!target || !Number.isFinite(channel) || !Number.isFinite(controller)) {
        continue;
      }
      byTarget.set(target, {
        target,
        channel: Math.max(0, Math.min(15, Math.round(channel))),
        controller: Math.max(0, Math.min(127, Math.round(controller))),
      });
    }
    return byTarget.size > 0 ? [...byTarget.values()] : null;
  }

  importPerformerMidiMapJson(text: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.midiMapMessage.set("That file is not valid JSON.");
      return false;
    }
    const mappings = this.parsePerformerMidiMap(parsed);
    if (!mappings) {
      this.midiMapMessage.set("That file has no CC mappings.");
      return false;
    }
    this.midiService.performerCCMap.set(mappings);
    this.midiService.savePerformerCCMappings();
    this.midiMapMessage.set(
      `Loaded ${mappings.length} CC mapping${mappings.length === 1 ? "" : "s"}.`,
    );
    this.haptic.light();
    return true;
  }

  onPerformerMidiMapFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (typeof file.text !== "function") {
      this.midiMapMessage.set("Could not read that file.");
      return;
    }
    file
      .text()
      .then((text) => this.importPerformerMidiMapJson(text))
      .catch(() => this.midiMapMessage.set("Could not read that file."));
  }

  deletePerformerMapping(target: string): void {
    this.midiService.performerCCMap.update((m) =>
      m.filter((x) => x.target !== target),
    );
    this.midiService.savePerformerCCMappings();
  }

  clearAllPerformerMappings(): void {
    this.midiService.performerCCMap.set([]);
    this.midiService.savePerformerCCMappings();
  }

  /** MIDI log helper */
  logTypeIcon(type: string): string {
    switch (type) {
      case "note_on":
        return "♪";
      case "note_off":
        return "♩";
      case "cc":
        return "🎛";
      case "clock":
        return "⏱";
      case "start":
        return "▶";
      case "stop":
        return "⏹";
      case "continue":
        return "⏩";
      case "send-failed":
        return "⚠";
      default:
        return "•";
    }
  }

  /** MIDI clock controls */
  toggleClock(): void {
    if (this.midiService.clockEnabled()) {
      this.midiService.stopClock();
    } else {
      this.midiService.startClock();
    }
  }

  // ── MIDI device picker ────────────────────────────────
  toggleMidiPanel(): void {
    this.midiPanelOpen.update((v) => !v);
  }

  /** Device gating is owned by DjMidiService so the enable list actually
   * detaches listeners, not just re-styles the picker rows. */
  isDeviceEnabled(name: string): boolean {
    return this.midiService.isDeviceEnabled(name);
  }

  toggleDevice(name: string): void {
    this.midiService.toggleDevice(name);
  }
}
