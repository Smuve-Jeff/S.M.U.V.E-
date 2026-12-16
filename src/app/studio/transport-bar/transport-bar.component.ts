import {
  Component,
  inject,
  signal,
  computed,
  effect,
  untracked,
  HostListener,
  OnDestroy,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { AudioSessionService } from "../audio-session.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { ExportService } from "../../services/export.service";
import { RecordingStatusService } from "../recording-status.service";
import {
  IdeasGeneratorService,
  IdeaRecipe,
} from "../../services/ideas-generator.service";
import { MusicManagerService } from "../../services/music-manager.service";
import { TakeManagerService } from "../../services/take-manager.service";
import { SnackbarService } from "../../services/snackbar.service";
import { ProjectService } from "../../services/project.service";
import { HapticService } from "../../services/haptic.service";
import { HistoryService } from "../../services/history.service";
import {
  commitTempoMarkerEdit,
  recordTempoChange,
} from "../../services/tempo-history";
import { TempoMapService, clampTempoBpm } from "../tempo-map.service";
import { MeterMapService, METER_OPTIONS } from "../meter-map.service";
import { MidiClockSyncService } from "../midi-clock-sync.service";
import { LinkPhaseService } from "../link-phase.service";
import { DjMidiService } from "../../services/dj-midi.service";
import {
  CLICK_OUTPUTS,
  CLICK_OUTPUT_LABELS,
  CLICK_SOUNDS,
  CLICK_SOUND_LABELS,
  CLICK_SUBDIVISIONS,
  CLICK_SUBDIVISION_LABELS,
  type ClickOutput,
  type ClickSound,
  type ClickSubdivision,
} from "../../services/transport-prefs";
import { GamepadService } from "../../services/gamepad.service";
import { HardwareConnectionsComponent } from "../hardware-connections/hardware-connections.component";
import { StudioMidiLearnService } from "../studio-midi-learn.service";
import { LiveEngineService } from "../../services/live-engine.service";
import { TimingDiagnosticsComponent } from "../timing/timing-diagnostics.component";

@Component({
  selector: "app-transport-bar",
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    HardwareConnectionsComponent,
    TimingDiagnosticsComponent,
  ],
  templateUrl: "./transport-bar.component.html",
  styleUrls: ["./transport-bar.component.css", "../shared/platform-ux.css"],
})
export class TransportBarComponent implements OnDestroy {
  private static readonly REC_LONG_PRESS_MS = 520;
  private readonly audioSession = inject(AudioSessionService);
  readonly audioEngine = inject(AudioEngineService);
  private readonly exportService = inject(ExportService);
  readonly recordingStatus = inject(RecordingStatusService);
  private readonly projectService = inject(ProjectService);
  readonly musicManager = inject(MusicManagerService);
  /** Sprint A3 — take lane: per-track takes + punch-in state. */
  readonly takeManager = inject(TakeManagerService);
  private readonly haptic = inject(HapticService);
  private readonly snack = inject(SnackbarService);
  /** Real history stack — bound so Undo/Redo buttons actually reverse mutations. */
  readonly history = inject(HistoryService);
  /** Song tempo map — multiple tempo changes instead of one global BPM. */
  readonly tempoMap = inject(TempoMapService);
  /** Song meter map — time-signature changes across the arrangement. */
  readonly meterMap = inject(MeterMapService);
  isExporting = signal(false);
  /** Real render progress for the current WAV/stem export, or null when idle. */
  exportProgress = signal<number | null>(null);
  /** True only while a cancellable WAV/stem export is running. */
  exportCanCancel = signal(false);
  /** Rough remaining render time once enough progress has arrived. */
  exportEta = signal<string | null>(null);
  private exportStartedAt = 0;
  private exportAbort: AbortController | null = null;
  /**
   * Delivery sample rate for WAV mixdowns and stems.
   *
   * 44.1 kHz matches music delivery; 48 kHz is what video editors, broadcast
   * and most Android audio stacks expect, so an export can meet either spec
   * without a second round trip through a converter.
   */
  exportSampleRate = signal<44100 | 48000>(44100);

  /** Ideas generator — one-tap 4-bar starter recipes. */
  public readonly ideas = inject(IdeasGeneratorService);
  /** Ideas modal open state. */
  ideasOpen = signal(false);

  isPlaying = this.audioSession.isPlaying;
  isRecording = this.audioSession.isRecording;
  isStopped = this.audioSession.isStopped;
  masterVolume = this.audioSession.masterVolume;
  /** Integrated master loudness (BS.1770 LUFS), measured live by the engine. */
  outputLufs = this.audioEngine.outputLufs;
  outputTruePeak = this.audioEngine.outputTruePeak;
  readonly loudnessMeasured = computed(() => this.outputLufs() > -69.5);
  readonly loudnessLabel = computed(() =>
    this.loudnessMeasured() ? this.outputLufs().toFixed(1) : "—",
  );
  readonly truePeakLabel = computed(() => {
    if (!this.loudnessMeasured()) return "—";
    const peak = this.outputTruePeak?.();
    return Number.isFinite(peak) && peak > -100
      ? (peak as number).toFixed(1)
      : "—";
  });
  readonly loudnessAriaLabel = computed(() => {
    const lufs = this.loudnessMeasured()
      ? this.loudnessLabel() + " LUFS"
      : "not measured";
    const peak =
      this.truePeakLabel() === "—"
        ? "not measured"
        : this.truePeakLabel() + " dBTP";
    return "Master loudness " + lufs + ", true peak " + peak;
  });
  metronomeEnabled = this.audioEngine.metronomeEnabled;
  metronomeVolume = this.audioEngine.metronomeVolume;
  metronomeVolumePercent = computed(() =>
    Math.round(this.metronomeVolume() * 100),
  );
  clickSubdivision = this.audioEngine.clickSubdivision;
  clickSound = this.audioEngine.clickSound;
  clickOutput = this.audioEngine.clickOutput;
  countInLevel = this.audioEngine.countInLevel;
  countInLevelPercent = computed(() => Math.round(this.countInLevel() * 100));
  countInBars = this.audioEngine.countInBars;
  midiCountInBars = this.audioEngine.midiCountInBars;

  readonly clickSubdivisionOptions = CLICK_SUBDIVISIONS.map((value) => ({
    value,
    label: CLICK_SUBDIVISION_LABELS[value],
    title:
      value === "none"
        ? "One click per beat"
        : value === "eighths"
          ? "Two clicks per beat"
          : value === "triplets"
            ? "Three clicks per beat · triplet feel"
            : "Four clicks per beat",
  }));

  readonly clickSoundOptions = CLICK_SOUNDS.map((value) => ({
    value,
    label: CLICK_SOUND_LABELS[value],
    title:
      value === "beep"
        ? "Sine beep · the default"
        : value === "wood"
          ? "Woodblock · cuts through a dense kit"
          : "Sharp tick · quietest under cymbals",
  }));

  readonly clickOutputOptions = CLICK_OUTPUTS.map((value) => ({
    value,
    label: CLICK_OUTPUT_LABELS[value],
    title:
      value === "mix"
        ? "Click follows the master fader and mono check"
        : "Click bypasses the master fader, limiter and mono check",
  }));
  loopEnabled = this.audioEngine.playbackLoopEnabled;
  /** A/B loop region (steps 0..loopLength) */
  loopStartStep = this.audioEngine.playbackLoopStart;
  loopEndStep = this.audioEngine.playbackLoopEnd;

  /** Real master level from RecordingStatusService (drives meter bars) */
  masterLevelVisual = this.recordingStatus.masterLevelLinear;
  /** Peak-hold level (lingering red line) */
  masterPeakHold = this.recordingStatus.masterPeakHoldLinear;
  /** Human-readable label of what's recording */
  recordingLabel = this.recordingStatus.recordingLabel;
  /** Exact target/input detail under the label, or every live capture. */
  recordingDetail = this.recordingStatus.recordingDetail;
  /** Number of live recorders (the chip flags more than one). */
  recordingCount = this.recordingStatus.recordingCount;
  /** Where the next pass lands (armed mixer tracks, else the selection). */
  recordTargetLabel = this.audioSession.recordTargetLabel;
  recordTargetDetail = this.audioSession.recordTargetDetail;
  /** The destination tracks themselves — drives punch-in + take stamping. */
  recordDestinations = this.audioSession.recordDestinations;

  /** Output level meter signals from AudioEngineService (post-master) */
  outputPeak = this.audioEngine.outputPeak;
  outputRms = this.audioEngine.outputRms;
  /** dB FS readout derived from outputPeak — safe for label rendering */
  outputDb = computed(() => this.audioEngine.outputLevelDb());
  /** Active EQ profile chip label (driven by engine outputProfileLabel) */
  outputProfileLabel = this.audioEngine.outputProfileLabel;

  /** Absolute playhead step; tempo and meter maps are keyed to song steps. */
  readonly playheadStep = computed(() =>
    Math.max(0, Math.floor(this.audioEngine.visualStep())),
  );

  /** The tempo marker governing the playhead, or null before the first one. */
  readonly activeTempoMarker = computed(() =>
    this.tempoMap.markerAtStep(this.playheadStep()),
  );

  /** True while a tempo marker — not the session tempo — controls the song. */
  readonly tempoFromMap = computed(() => this.activeTempoMarker() !== null);

  /** Tempo the song is actually playing at the playhead, ramps included. */
  readonly effectiveTempo = computed(() =>
    this.tempoMap.bpmAtStep(this.playheadStep()),
  );

  /** Where the displayed tempo comes from, for the tooltip and screen reader. */
  readonly tempoSourceLabel = computed(() => {
    const marker = this.activeTempoMarker();
    return marker
      ? `Tempo map · bar ${this.barLabelForStep(marker.step)}`
      : "Session tempo";
  });

  /**
   * Stage 2.0 — live position readout (Bar : Beat : Subdivision).
   * The step grid is 16ths; the engine's meter decides how many steps a
   * beat and a bar hold, so 3/4 and 6/8 read correctly instead of being
   * forced through a 4/4 mapping.
   */
  positionReadout = computed(() => {
    const step = Math.max(0, Math.floor(this.audioEngine.visualStep()));
    // The meter map decides where each bar starts, so the bar index cannot be
    // `step / stepsPerBar` once the song has changed meter.
    const barIndex = this.barIndexAt(step);
    const barStart = this.barStartStep(barIndex);
    const beatSteps = this.beatStepsAt(step);
    const intoBar = Math.max(0, step - barStart);
    const bar = barIndex + 1;
    const beat = Math.floor(intoBar / beatSteps) + 1;
    const sixteenth = (intoBar % beatSteps) + 1;
    return { bar, beat, sixteenth };
  });

  /** Steps in the bar that contains `step`, from the engine's meter map. */
  private barStepsAt(step: number): number {
    const steps = this.audioEngine.stepsPerBarAt?.(step);
    if (Number.isFinite(steps) && (steps as number) > 0) return steps as number;
    return this.audioEngine.stepsPerBar?.() ?? 16;
  }

  /** Zero-based bar containing `step` (meter-map aware). */
  private barIndexAt(step: number): number {
    const bar = this.audioEngine.barAtStep?.(step);
    if (Number.isFinite(bar) && (bar as number) >= 0) return bar as number;
    return Math.floor(Math.max(0, step) / this.barStepsAt(step));
  }

  /** First step of a bar (meter-map aware). */
  private barStartStep(bar: number): number {
    const step = this.audioEngine.stepAtBar?.(bar);
    if (Number.isFinite(step) && (step as number) >= 0) return step as number;
    return Math.max(0, Math.round(bar)) * (this.audioEngine.stepsPerBar?.() ?? 16);
  }

  /** Steps in one notated beat at `step` (4 in 4/4, 2 in 6/8, 8 in 2/2). */
  private beatStepsAt(step: number): number {
    const steps = this.audioEngine.stepsPerNotatedBeatAt?.(step);
    if (Number.isFinite(steps) && (steps as number) > 0) return steps as number;
    return this.audioEngine.stepsPerNotatedBeat?.() ?? 4;
  }

  /** 1-based bar number for a step, following the meter map. */
  barLabelForStep(step: number): number {
    return this.barIndexAt(step) + 1;
  }

  /** The meter marker governing the playhead, or null before the first one. */
  readonly activeMeterMarker = computed(() =>
    this.meterMap.meterAtStep(this.playheadStep()),
  );
  readonly meterFromMap = computed(() => this.activeMeterMarker() !== null);

  /**
   * Meter chip — the label and the accent grid share the meter at the
   * playhead, so a mid-song change reads 3/4 where the song is in 3/4.
   */
  readonly timeSignature = computed(() => {
    const marker = this.activeMeterMarker();
    const sig = marker ?? this.audioEngine.timeSignature?.() ?? { beats: 4, unit: 4 };
    return `${sig.beats}/${sig.unit}`;
  });
  readonly timeSignatureOptions = ["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "12/8"];

  setTimeSignature(event: Event): void {
    const value = (event.target as HTMLSelectElement | null)?.value ?? "";
    const [beats, unit] = value.split("/").map((part) => Number(part));
    if (!Number.isFinite(beats) || !Number.isFinite(unit)) return;
    const marker = this.activeMeterMarker();
    if (marker) {
      // The select shows the meter in force at the playhead. Editing it must
      // retune that marker — writing the global signature would be silently
      // overridden by the map on the next beat.
      if (marker.beats === beats && marker.unit === unit) return;
      const before = { beats: marker.beats, unit: marker.unit };
      this.meterMap.updateMarker(marker.id, { beats, unit });
      this.history.execute({
        name: `Set meter · ${beats}/${unit}`,
        execute: () => this.meterMap.updateMarker(marker.id, { beats, unit }),
        undo: () => this.meterMap.updateMarker(marker.id, before),
      });
    } else {
      this.audioEngine.setTimeSignature?.(beats, unit);
    }
    this.haptic.light();
    this.snack.info(`Time signature · ${this.timeSignature()}`);
  }
  /** Active monitor blend readout */
  monitorBlendPct = computed(() =>
    Math.round(this.audioEngine.monitorBlend() * 100),
  );

  showBpmDropdown = signal(false);
  bpmPresets = [80, 90, 100, 110, 120, 124, 128, 130, 140, 150, 160];
  /** BPM readout without a pointless ".0" — but with the tenth when it matters. */
  tempoLabel = computed(() => {
    const bpm = this.effectiveTempo();
    return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
  });

  /** True when a preset exactly matches the tempo in force at the playhead. */
  tempoPresetActive(bpm: number): boolean {
    return Math.abs(this.effectiveTempo() - bpm) < 0.05;
  }

  tempoMapOpen = signal(false);
  meterMapOpen = signal(false);
  readonly meterOptions = METER_OPTIONS;
  /** Live PPQ timing diagnostics — tick clock, tempo ramp and last note. */
  timingDiagnosticsOpen = signal(false);
  /** Undo history panel: the stack's last 40 steps, newest first. */
  historyOpen = signal(false);
  /** MIDI learn, audio inputs and gamepad status in one place. */
  hardwareOpen = signal(false);
  private readonly gamepad = inject(GamepadService);
  /**
   * Instantiated here (not only by the hardware panel) so learned CC/note
   * bindings are live from the moment the transport exists.
   */
  readonly midiLearn = inject(StudioMidiLearnService);
  /** Rising-edge state for gamepad buttons (a held button must fire once). */
  private lastPadButtons: boolean[] = [];

  /** External MIDI clock-in: a hardware sequencer can drive this transport. */
  readonly midiClock = inject(MidiClockSyncService);
  /** MIDI clock-out: send the studio tempo to hardware and other DAWs. */
  readonly djMidi = inject(DjMidiService);
  /** Link-style phase grid over the studio collaboration socket. */
  readonly linkPhase = inject(LinkPhaseService);
  /** Playing or recording both roll the transport and external clock gear. */
  private readonly clockRolling = computed(
    () => this.isPlaying() || this.isRecording(),
  );
  private clockOutWasRolling = false;

  /** Visible sync state for the main transport row. */
  readonly syncStatusLabel = computed(() => {
    const parts: string[] = [];
    if (this.djMidi.clockEnabled()) {
      parts.push(`OUT ${this.djMidi.clockBpm()} BPM`);
    }
    if (this.midiClock.enabled()) {
      parts.push(`IN ${this.midiClock.statusLabel()}`);
    }
    if (this.linkPhase.enabled()) {
      parts.push(`LINK ${this.linkPhase.statusLabel()}`);
    }
    return parts.join(" · ");
  });

  /**
   * Note repeat for the live keyboard. The performer arpeggiator already
   * retriggers held notes at a musical rate; the transport exposes it where
   * players look for it. Optional so the transport still renders in hosts
   * that never construct the live engine.
   */
  private readonly liveEngine = inject(LiveEngineService, { optional: true });
  readonly noteRepeatEnabled = computed(
    () => this.liveEngine?.arpeggiatorEnabled() ?? false,
  );
  readonly noteRepeatRate = computed(
    () => this.liveEngine?.arpeggiatorRate() ?? "8n",
  );
  readonly noteRepeatRateLabel = computed(
    () =>
      this.noteRepeatRates.find(
        (rate) => rate.value === this.noteRepeatRate(),
      )?.label ?? "1/8",
  );
  private static readonly REPEAT_RATES = [
    { value: "4n", label: "1/4" },
    { value: "8n", label: "1/8" },
    { value: "8t", label: "1/8T" },
    { value: "16n", label: "1/16" },
  ];
  readonly noteRepeatRates = TransportBarComponent.REPEAT_RATES;

  toggleNoteRepeat(): void {
    if (!this.liveEngine) {
      this.snack.info("Note repeat needs the live instrument engine");
      return;
    }
    this.liveEngine.setArpeggiatorEnabled(!this.liveEngine.arpeggiatorEnabled());
    this.haptic.light();
    this.snack.info(
      this.liveEngine.arpeggiatorEnabled()
        ? "Note repeat on — hold keys to retrigger"
        : "Note repeat off",
    );
  }

  cycleNoteRepeatRate(): void {
    if (!this.liveEngine) return;
    const index = this.noteRepeatRates.findIndex(
      (rate) => rate.value === this.liveEngine?.arpeggiatorRate(),
    );
    const next =
      this.noteRepeatRates[(index + 1) % this.noteRepeatRates.length];
    this.liveEngine.setArpeggiatorRate(next.value);
    this.haptic.light();
  }

  toggleMonoMonitoring(): void {
    this.haptic.light();
    const mono = this.audioEngine.toggleMonoMonitoring();
    this.snack.info(
      mono
        ? "Mono-sum monitoring — checking L+R for phase cancellation"
        : "Stereo monitoring restored",
    );
  }

  toggleClockOut(): void {
    this.haptic.light();
    if (this.djMidi.clockEnabled()) {
      this.djMidi.stopClock();
      this.snack.info("MIDI clock out stopped");
      return;
    }
    const playing = this.clockRolling();
    this.djMidi.setClockBpm(this.effectiveTempo());
    // Enabling clock out while stopped must not start external gear.
    this.djMidi.startClock(false);
    if (!this.djMidi.clockEnabled()) {
      this.snack.info("MIDI clock out needs a MIDI output");
      return;
    }
    if (!this.djMidi.midiOutputs().length) {
      this.djMidi.stopClock();
      this.snack.info("No MIDI output found — connect a device");
      return;
    }
    this.clockOutWasRolling = playing;
    if (playing) this.djMidi.sendStart();
    this.snack.success(`MIDI clock out on · ${this.effectiveTempo()} BPM`);
  }

  toggleLinkPhase(): void {
    this.haptic.light();
    if (this.linkPhase.enabled()) {
      this.linkPhase.disable();
      this.snack.info("Link-style grid off");
      return;
    }
    this.linkPhase.setTempo(this.effectiveTempo());
    this.linkPhase.enable();
    if (this.linkPhase.status() === "offline") {
      this.snack.info("Link-style grid needs a live studio session");
      return;
    }
    this.snack.info("Link-style grid on — waiting for session peers");
  }

  async toggleMidiClock(): Promise<void> {
    this.haptic.light();
    if (this.midiClock.enabled()) {
      this.midiClock.disable();
      this.snack.info("External clock off — back to the studio's own tempo");
      return;
    }
    await this.midiClock.enable();
    if (this.midiClock.status() === "unsupported") {
      this.snack.info("This browser has no Web MIDI, so external clock is unavailable");
      return;
    }
    this.snack.info("Listening for external MIDI clock — start your hardware sequencer");
  }

  /** Pin a tempo change at the playhead's bar, using the tempo in force. */
  addTempoMarkerAtPlayhead(): void {
    const bar = this.positionReadout().bar;
    const before = this.tempoMap.snapshot();
    const marker = this.tempoMap.addMarker(
      this.barStartStep(bar - 1),
      this.effectiveTempo(),
    );
    if (!marker) {
      this.snack.info("Tempo must be between 20 and 300 BPM");
      return;
    }
    const after = this.tempoMap.snapshot();
    this.history.execute({
      name: `Add tempo change · ${marker.bpm} BPM`,
      execute: () => this.tempoMap.restore(after),
      undo: () => this.tempoMap.restore(before),
    });
    this.haptic.light();
    this.snack.info(
      `Tempo change at bar ${this.barLabelForStep(marker.step)}: ${marker.bpm} BPM`,
    );
  }

  trackTempoMarker = (_index: number, marker: { id: string }) => marker.id;

  setMarkerBpm(id: string, value: number | string): void {
    const marker = this.tempoMap.markers().find((entry) => entry.id === id);
    if (!marker) return;
    const bpm = clampTempoBpm(Number(value));
    if (bpm === null) return;
    if (bpm === marker.bpm) return;
    const before = marker.bpm;
    this.tempoMap.updateMarker(id, { bpm });
    // Typing in a marker field streams changes; one field edit is one step.
    this.history.coalesce({
      name: "Set tempo change",
      mergeKey: `tempo:marker:${id}`,
      execute: () => this.tempoMap.updateMarker(id, { bpm }),
      undo: () => this.tempoMap.updateMarker(id, { bpm: before }),
    });
  }

  removeTempoMarker(id: string): void {
    const before = this.tempoMap.snapshot();
    this.tempoMap.removeMarker(id);
    const after = this.tempoMap.snapshot();
    this.history.execute({
      name: "Remove tempo change",
      execute: () => this.tempoMap.restore(after),
      undo: () => this.tempoMap.restore(before),
    });
    this.haptic.light();
  }

  toggleHistoryPanel(): void {
    this.historyOpen.update((open) => !open);
  }

  /**
   * Restore to the state *before* the clicked step. The list is newest-first,
   * so entry `index` sits `index` steps above the state we want to return to.
   */
  jumpToHistoryStep(index: number): void {
    const remaining = this.history.undoCount() - index - 1;
    const label = this.history.undoLabels()[index] ?? "that step";
    this.history.undoToDepth(remaining);
    this.snack.info(`History · restored to before “${label}”`);
  }

  clearTempoMap(): void {
    const before = this.tempoMap.snapshot();
    if (before.length === 0) return;
    this.tempoMap.clear();
    this.history.execute({
      name: "Clear tempo map",
      execute: () => this.tempoMap.clear(),
      undo: () => this.tempoMap.restore(before),
    });
    this.haptic.medium();
    this.snack.info("Tempo map cleared — the song is back to one tempo");
  }

  /** Pin a meter change at the playhead's bar, using the meter in force. */
  addMeterMarkerAtPlayhead(): void {
    const bar = this.positionReadout().bar;
    const step = this.barStartStep(bar - 1);
    const existing = this.meterMap
      .markers()
      .find((marker) => marker.step === step);
    if (existing) {
      this.snack.info(`Meter change already at bar ${bar}`);
      return;
    }
    const current =
      this.meterMap.meterAtStep(step) ??
      this.audioEngine.timeSignature?.() ?? { beats: 4, unit: 4 };
    const before = this.meterMap.snapshot();
    const marker = this.meterMap.addMarker(step, current.beats, current.unit);
    if (!marker) {
      this.snack.info(
        "Meter must be 1–16 beats with a 2, 4, 8 or 16 denominator",
      );
      return;
    }
    const after = this.meterMap.snapshot();
    this.history.execute({
      name: `Add meter change · ${marker.beats}/${marker.unit}`,
      execute: () => this.meterMap.restore(after),
      undo: () => this.meterMap.restore(before),
    });
    this.haptic.light();
    this.snack.info(
      `Meter change at bar ${this.barLabelForStep(marker.step)}: ${marker.beats}/${marker.unit}`,
    );
  }

  trackMeterMarker = (_index: number, marker: { id: string }) => marker.id;

  meterMarkerLabel(marker: { beats: number; unit: number }): string {
    return `${marker.beats}/${marker.unit}`;
  }

  setMeterMarkerSignature(id: string, event: Event): void {
    const value = (event.target as HTMLSelectElement | null)?.value ?? "";
    const [beats, unit] = value.split("/").map((part) => Number(part));
    if (!Number.isFinite(beats) || !Number.isFinite(unit)) return;
    const marker = this.meterMap.markers().find((entry) => entry.id === id);
    if (!marker) return;
    if (marker.beats === beats && marker.unit === unit) return;
    const before = { beats: marker.beats, unit: marker.unit };
    this.meterMap.updateMarker(id, { beats, unit });
    this.history.coalesce({
      name: "Set meter change",
      mergeKey: `meter:marker:${id}`,
      execute: () => this.meterMap.updateMarker(id, { beats, unit }),
      undo: () => this.meterMap.updateMarker(id, before),
    });
  }

  removeMeterMarker(id: string): void {
    const before = this.meterMap.snapshot();
    this.meterMap.removeMarker(id);
    const after = this.meterMap.snapshot();
    this.history.execute({
      name: "Remove meter change",
      execute: () => this.meterMap.restore(after),
      undo: () => this.meterMap.restore(before),
    });
    this.haptic.light();
  }

  clearMeterMap(): void {
    const before = this.meterMap.snapshot();
    if (before.length === 0) return;
    this.meterMap.clear();
    this.history.execute({
      name: "Clear meter map",
      execute: () => this.meterMap.clear(),
      undo: () => this.meterMap.restore(before),
    });
    this.haptic.medium();
    this.snack.info(
      "Meter map cleared — the song is back to one time signature",
    );
  }


  // ── Pro: Output device dropdown (drive new pill in template) ─────
  /** Open/close the audio-output device picker. */
  showOutputDeviceDropdown = signal(false);
  /** Switched sink id, persisted via audioEngine.setOutputDevice. */
  async selectOutputDevice(deviceId: string): Promise<void> {
    const ok = await this.audioEngine.setOutputDevice(deviceId);
    this.showOutputDeviceDropdown.set(false);
    if (deviceId) {
      this.haptic.light();
      this.snack[ok ? "success" : "error"](
        ok
          ? "Audio routed to: " + this.audioEngine.outputDeviceName()
          : this.audioEngine.supportsSinkId()
            ? "Could not switch audio output — using System Default."
            : "This browser cannot switch audio outputs.",
      );
    }
  }
  /** Friendly tooltip for the output pill. */
  outputDeviceTooltip = computed(() => {
    const name = this.audioEngine.outputDeviceName();
    return this.audioEngine.supportsSinkId()
      ? "Tap to change audio output — currently: " + name
      : "Audio output: " + name + " (browser cannot switch sinks)";
  });

  // ── Pro: Tap tempo ─────────────────────────────────────
  tapTempoBuffer = signal<number[]>([]);
  tapTempoWindowMs = 2500;
  /** Computed tempo guess from recent taps */
  tapBpmGuess = computed(() => {
    const taps = this.tapTempoBuffer();
    if (taps.length < 2) return null;
    const intervals: number[] = [];
    for (let i = 1; i < taps.length; i++) {
      intervals.push(taps[i] - taps[i - 1]);
    }
    const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const bpm = Math.round(60000 / avgMs);
    return Math.max(40, Math.min(240, bpm));
  });

  // ── Pro: Count-in picker ───────────────────────────────
  readonly countInOptions = [0, 1, 2] as const;

  /** Mode of the next REC pass, based on its audio/MIDI destination track. */
  activeRecordMode = computed<"audio" | "midi">(() => {
    const tracks = (this.musicManager.tracks?.() ?? []) as Array<{
      id?: string;
      type?: string;
    }>;
    const destinations = this.audioSession.recordDestinations?.() ?? [];
    const isAudioTrack = (track: { type?: string } | undefined) =>
      track?.type === "audio" || track?.type === "vocal";
    if (destinations.length > 0) {
      const audioDestination = destinations.some((destination) =>
        isAudioTrack(tracks.find((track) => track.id === destination.trackId)),
      );
      return audioDestination ? "audio" : "midi";
    }
    const selected = this.musicManager.selectedTrack?.() as
      | { type?: string }
      | null;
    return isAudioTrack(selected ?? undefined) ? "audio" : "midi";
  });

  /** Count-in bars used by the next REC pass. */
  recordCountInBars = computed<0 | 1 | 2>(() =>
    this.activeRecordMode() === "audio" ? this.countInBars() : this.midiCountInBars(),
  );

  /** Shared wording for the click toggle and the Click settings panel. */
  metronomeSummary = computed(() => {
    const countIn = this.countInBars();
    const midi = this.midiCountInBars();
    const subdivision = CLICK_SUBDIVISION_LABELS[this.clickSubdivision()];
    return `Click ${this.metronomeEnabled() ? 'on' : 'off'} · volume ${this.metronomeVolumePercent()}% · ${
      subdivision === 'Off' ? 'beats' : subdivision
    } · ${countIn === 0 ? 'audio count-in off' : `${countIn}-bar audio count-in`} · ${midi === 0 ? 'MIDI count-in off' : `${midi}-bar MIDI count-in`}`;
  });

  // ── Pro: History — undo/redo (backed by HistoryService) ──
  /** Convenience flags so templates can wire disabled state */
  canUndo = this.history.canUndo;
  canRedo = this.history.canRedo;
  /** Live counters that drive the badges inside undo/redo buttons */
  undoCount = this.history.undoCount;
  redoCount = this.history.redoCount;
  /** Most recent reversible action name (snackbar label) */
  lastActionName = this.history.lastActionName;

  constructor() {
    this.wireGamepad();

    // Keep clock-out on the studio tempo and send transport start/stop to the
    // receiving device. The clock itself stays on while the transport pauses.
    effect(() => {
      const bpm = this.effectiveTempo();
      if (this.djMidi.clockEnabled()) this.djMidi.setClockBpm(bpm);
    });
    effect(() => {
      const rolling = this.clockRolling();
      if (!this.djMidi.clockEnabled()) {
        this.clockOutWasRolling = rolling;
        return;
      }
      if (rolling !== this.clockOutWasRolling) {
        if (rolling) this.djMidi.sendStart();
        else this.djMidi.sendStop();
        this.clockOutWasRolling = rolling;
      }
    });

    // Refresh tap buffer window: discard stale taps on tick
    effect(() => {
      this.tapTempoBuffer();
      // no-op tick — effect re-fires on set
    });

    // Sprint A3 — auto-stamp takes around recording while punch-in is armed
    // for the selected track. Snapshots the punch-in state at record START so
    // arming mid-pass still counts for that pass. While recording, each loop
    // wrap of the playhead stamps a take (loop-recording takes); stopping
    // stamps the final (partial) pass.
    effect(() => {
      const rec = this.isRecording();
      const step = this.audioEngine.visualStep();
      if (rec && !this.recordWasActive) {
        // Snapshot punch-in per destination at record start. The pass writes a
        // take for every destination track that had punch-in armed, not only
        // the selected one.
        this.punchArmedTargets = new Set(
          this.recordDestinations()
            .filter((destination) =>
              this.takeManager.isPunchIn(destination.trackId)(),
            )
            .map((destination) => destination.trackId),
        );
        this.lastLoopStep = step;
        this.loopStampCount = 0;
      }
      // Loop pass completed while recording: playhead wrapped backward.
      if (rec && this.punchArmedTargets.size && this.recordWasActive) {
        if (step < (this.lastLoopStep ?? step)) {
          if (this.loopStampCount < 32) {
            this.stampArmedPunches();
            this.loopStampCount++;
          }
        }
        this.lastLoopStep = step;
      }
      if (!rec && this.recordWasActive && this.punchArmedTargets.size) {
        this.stampArmedPunches();
      }
      if (!rec) this.punchArmedTargets = new Set();
      this.recordWasActive = rec;
    });
  }
  /** Sprint A3 — previous record-state edge tracker. */
  private recordWasActive = false;
  /**
   * Sprint A3 — destination tracks with punch-in armed when the pass began.
   * A Set (not a boolean) because a pass can stamp several armed tracks.
   */
  private punchArmedTargets = new Set<string>();
  /** Sprint A3 — last playhead step during loop-pass tracking. */
  private lastLoopStep: number | null = null;
  /** Sprint A3 — per-record-session loop-pass stamp count (safety cap). */
  private loopStampCount = 0;

  // ── Sprint A3 — Take lane (punch-in + take stamping) ────────────

  /**
   * Punch-in armed for every record destination?
   *
   * The transport records onto the armed mixer tracks, so the punch button
   * has to arm those same tracks — reading only the selected track let the REC
   * target and the punch target disagree.
   */
  punchInActive = computed(() => {
    const destinations = this.recordDestinations();
    return (
      destinations.length > 0 &&
      destinations.every((destination) =>
        this.takeManager.isPunchIn(destination.trackId)(),
      )
    );
  });

  /** Number of takes recorded for the currently selected track. */
  takeCount = computed(() => {
    const id = this.musicManager.selectedTrackId();
    return id ? this.takeManager.getTakes(id)().length : 0;
  });

  /** Label of the most recent take for the selected track (chip readout). */
  lastTakeLabel = computed(() => {
    const id = this.musicManager.selectedTrackId();
    if (!id) return "";
    const takes = this.takeManager.getTakes(id)();
    return takes.length ? takes[takes.length - 1].label : "";
  });

  /** Toggle punch-in recording on/off for every record destination. */
  togglePunchIn(): void {
    const destinations = this.recordDestinations();
    if (destinations.length === 0) {
      this.snack.info("Arm or select a track first — punch-in needs a target");
      return;
    }
    const next = !this.punchInActive();
    for (const destination of destinations) {
      this.takeManager.setPunchIn(destination.trackId, next);
    }
    this.haptic.light();
    const names = destinations.map((destination) => destination.trackName);
    const target = names.length === 1 ? names[0] : `${names.length} tracks`;
    this.snack[next ? "success" : "info"](
      next
        ? `Punch-in armed for ${target} — next record stop stamps a take`
        : "Punch-in off",
    );
  }

  /**
   * Stamp a take for the selected track, snapshotting the note region. Called
   * manually from the take cluster and automatically when a punch-in-armed
   * record pass ends.
   */
  stampTake(): void {
    // Stamp the pass destination, not merely whatever is selected: armed
    // tracks are the real capture target.
    const targetId =
      this.recordDestinations()[0]?.trackId ??
      this.musicManager.selectedTrackId();
    const track = targetId
      ? this.musicManager.tracks().find((candidate) => candidate.id === targetId)
      : this.musicManager.selectedTrack();
    if (!track) return; // silent: auto-stamp fires on every record stop
    const noteCount = track.notes?.length ?? 0;
    const take = this.stampTakeForTrack(track.id);
    if (!take) return;
    this.haptic.medium();
    this.snack.success(
      `Take ${this.takeManager.getTakes(track.id)().length} stamped on ${track.name} · ${noteCount} note${
        noteCount === 1 ? "" : "s"
      } · steps ${take.startStep}–${take.endStep}`,
    );
  }

  /**
   * Stamp one destination track's take. Auto-stamping walks every armed
   * punch-in destination, so this stays silent and returns the stamped region.
   */
  private stampTakeForTrack(
    trackId: string,
  ): { startStep?: number; endStep?: number } | null {
    const track = this.musicManager
      .tracks()
      .find((candidate) => candidate.id === trackId);
    if (!track) return null;
    const takes = this.takeManager.getTakes(trackId)();
    return this.takeManager.stampTake(
      trackId,
      `Take ${takes.length + 1}`,
      track.notes ?? [],
      this.audioEngine.visualStep(),
    );
  }

  /** Auto-stamp every destination track that had punch-in armed. */
  private stampArmedPunches(): void {
    const stamped: string[] = [];
    for (const trackId of this.punchArmedTargets) {
      if (this.stampTakeForTrack(trackId)) {
        const name =
          this.musicManager
            .tracks()
            .find((track) => track.id === trackId)?.name ?? trackId;
        stamped.push(name);
      }
    }
    if (stamped.length === 0) return;
    this.haptic.medium();
    this.snack.success(
      stamped.length === 1
        ? `Take stamped for ${stamped[0]}`
        : `Takes stamped for ${stamped.join(" + ")}`,
    );
  }

  /**
   * Game controller transport. Browsers only expose a pad after its first
   * button press, so the mapping lives here where the transport already is.
   * Button state is edge-detected: holding A plays once, not every frame.
   */
  private wireGamepad(): void {
    effect(() => {
      const state = this.gamepad.connectedGamepad();
      if (!state) {
        this.lastPadButtons = [];
        return;
      }
      const previous = this.lastPadButtons;
      state.buttons.forEach((pressed, index) => {
        if (pressed && !previous[index]) this.onGamepadButton(index);
      });
      this.lastPadButtons = [...state.buttons];
    });
  }

  private onGamepadButton(button: number): void {
    switch (button) {
      case 0: // A — play / stop
        this.togglePlay();
        break;
      case 1: // B — stop
        this.musicManager.stopScenePlayback();
        if (this.isPlaying()) this.audioSession.stop();
        this.snack.info("Controller · stopped");
        break;
      case 2: // X — record
        this.toggleRecord();
        break;
      case 3: // Y — back to the arrangement
        this.musicManager.backToArrangement();
        this.snack.info("Controller · back to song");
        break;
      case 4: {
        // LB — previous scene
        const previous = this.musicManager.previousSceneColumn();
        if (previous !== null) this.musicManager.launchSceneColumn(previous);
        break;
      }
      case 5: {
        // RB — next scene
        const next = this.musicManager.nextSceneColumn();
        if (next !== null) this.musicManager.launchSceneColumn(next);
        break;
      }
      case 9: // START — stop everything
        this.musicManager.stopScenePlayback();
        if (this.isPlaying()) this.audioSession.stop();
        break;
      default:
        break;
    }
  }

  toggleHardwarePanel(): void {
    this.hardwareOpen.update((open) => !open);
  }

  async togglePlay(): Promise<void> {
    // CRITICAL: Browser autoplay policy requires the AudioContext resume()
    // happen inside a user gesture. This Play button click IS a gesture,
    // so we explicitly resume() before delegating to audioSession.
    this.audioEngine.resume();

    if (!this.isPlaying() && this.countInBars() > 0) {
      // Use the engine's built-in count-in
      const countIn = this.audioEngine.startCountIn(this.countInBars());
      if (countIn) await countIn;
      if (!this.audioEngine.isPlaying()) {
        // Preparation failed or the transport was stopped: do not leave the
        // shell showing "playing" over a silent engine.
        this.audioSession.playbackState.set("stopped");
        return;
      }
      // Count-in sets the engine rolling immediately; mirror that state so
      // the transport cannot be pressed repeatedly during the count-in.
      this.audioSession.playbackState.set("playing");
      this.snack.info(
        `Count-in: ${this.countInBars()} bar${
          this.countInBars() > 1 ? "s" : ""
        } before play`,
      );
      this.haptic.medium();
      return;
    }
    await this.audioSession.togglePlay();
  }
  toggleRecord(): void {
    // Priming capture is async; the session owns the in-flight guard. REC
    // uses the count-in for the destination mode (audio or MIDI).
    void this.audioSession.toggleRecord(this.recordCountInBars());
  }

  /** Hold REC to arm/disarm punch-in; a quick tap still starts recording. */
  private recPressTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressRecClick = false;

  onRecordPointerDown(event: PointerEvent): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    this.clearRecPressTimer();
    this.suppressRecClick = false;
    this.recPressTimer = setTimeout(() => {
      this.recPressTimer = null;
      this.suppressRecClick = true;
      this.togglePunchIn();
    }, TransportBarComponent.REC_LONG_PRESS_MS);
  }

  onRecordPointerUp(): void {
    this.clearRecPressTimer();
  }

  onRecordPointerCancel(): void {
    this.clearRecPressTimer();
    this.suppressRecClick = false;
  }

  onRecordClick(): void {
    if (this.suppressRecClick) {
      this.suppressRecClick = false;
      return;
    }
    this.toggleRecord();
  }

  private clearRecPressTimer(): void {
    if (this.recPressTimer) clearTimeout(this.recPressTimer);
    this.recPressTimer = null;
  }

  ngOnDestroy(): void {
    this.clearRecPressTimer();
  }
  stop(): void {
    this.audioSession.stop();
  }
  updateMasterVolume(event: Event): void {
    const v = (event.target as HTMLInputElement).valueAsNumber;
    this.audioSession.updateMasterVolume(v);
  }
  nudgeTempo(delta: number): void {
    // Nudge the number the artist can see: the marker at the playhead when
    // the song follows a map, otherwise the session tempo.
    this.commitTempo(this.effectiveTempo() + delta);
  }
  setTempo(bpm: number): void {
    if (!Number.isFinite(bpm)) return;
    this.commitTempo(bpm);
    this.showBpmDropdown.set(false);
  }
  toggleBpmDropdown(): void {
    this.showBpmDropdown.update((v) => !v);
  }
  /**
   * Typed tempo. Accepts tenths (124.5) instead of truncating to an integer,
   * clamps to 20–300 and echoes the committed value back into the field so an
   * out-of-range entry cannot leave the input disagreeing with the transport.
   */
  onTempoInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const val = parseFloat(input.value);
    if (!Number.isFinite(val)) {
      input.value = this.tempoLabel();
      return;
    }
    const committed = this.commitTempo(val, "tempo:entry");
    input.value = Number.isInteger(committed)
      ? String(committed)
      : committed.toFixed(1);
  }

  /**
   * Commit a tempo change as a project edit.
   *
   * Typed values, nudges, presets and tap tempo all used to write the engine
   * directly, so a BPM change was the one edit in a session that Ctrl+Z
   * silently skipped. Every path now records a command: undo puts the old BPM
   * back on the transport (and the scheduler reads the same signal), redo
   * restores the new one. Typed entry coalesces on `tempo:entry` so one typing
   * burst is one step instead of one step per keystroke.
   */
  private commitTempo(bpm: number, mergeKey?: string): number {
    // A map owns the tempo at the playhead, so the dial edits the marker that
    // is actually playing instead of a session value the map overrides.
    const fromMap = commitTempoMarkerEdit(
      { tempoMap: this.tempoMap, history: this.history },
      this.playheadStep(),
      bpm,
      mergeKey,
    );
    if (fromMap !== null) return fromMap;
    const before = this.audioEngine.tempo();
    const committed = this.audioEngine.setTempo(bpm);
    recordTempoChange(
      this.history,
      before,
      committed,
      (value) => this.audioEngine.setTempo(value),
      mergeKey,
    );
    return committed;
  }

  toggleLoop(): void {
    // The engine owns the write so the toggle is also the stored one.
    this.audioEngine.togglePlaybackLoop();
  }

  // ── Ideas Generator ───────────────────────────────────────────────

  openIdeas(): void {
    this.ideasOpen.set(true);
  }

  closeIdeas(): void {
    this.ideasOpen.set(false);
  }

  /** Trigger generation of a curated 4-bar starter. */
  useRecipe(r: IdeaRecipe): void {
    this.audioEngine.resume();
    this.snack.show("✨ Generating · " + r.name);
    this.musicManager.applyGeneratedRecipe(r);
    this.ideasOpen.set(false);
  }

  // ── Pro: Tap tempo ─────────────────────────────────────
  tapTempo(): void {
    const now = performance.now();
    this.tapTempoBuffer.update((buf) => {
      const cutoff = now - this.tapTempoWindowMs;
      const fresh = buf.filter((t) => t > cutoff);
      fresh.push(now);
      return fresh.length > 8 ? fresh.slice(-8) : fresh;
    });
    const guess = untracked(() => this.tapBpmGuess());
    if (guess !== null) {
      this.commitTempo(guess);
      this.haptic.light();
      this.snack.success(`Tap tempo · ${guess} BPM`);
    } else {
      this.haptic.medium();
    }
  }
  resetTapTempo(): void {
    this.tapTempoBuffer.set([]);
  }

  // ── Pro: Count-in picker ───────────────────────────────
  setCountIn(n: 0 | 1 | 2, mode: "audio" | "midi" = "audio"): void {
    this.audioEngine.setCountInBars(n, mode);
    this.haptic.light();
  }

  // ── Pro: A/B loop region ───────────────────────────────
  setLoopMarker(which: "start" | "end"): void {
    const step = this.audioEngine.visualStep();
    if (which === "start") {
      this.audioEngine.setPlaybackLoop(step, null);
    } else if (!this.audioEngine.setPlaybackLoop(this.loopStartStep() ?? 0, step)) {
      this.snack.info('Loop end must be after the start. Move the playhead forward first.');
      return;
    }
    this.haptic.medium();
  }
  clearLoopRegion(): void {
    this.audioEngine.setPlaybackLoop(null, null);
    this.haptic.light();
  }
  hasLoopRegion(): boolean {
    return this.loopStartStep() !== null && this.loopEndStep() !== null;
  }
  loopRegionLabel(): string {
    const s = this.loopStartStep();
    const e = this.loopEndStep();
    if (s === null || e === null) return "—";
    // Raw step numbers assumed a 16-step bar. Read the boundaries in the
    // project's meter instead: bar:beat across a mid-song change.
    return `${this.loopPositionLabel(s)} → ${this.loopPositionLabel(e)}`;
  }

  /** Bar:beat label for a loop boundary, following the meter map. */
  loopPositionLabel(step: number): string {
    const barStart = this.barStartStep(this.barIndexAt(step));
    const beatSteps = this.beatStepsAt(step);
    const beat = Math.floor(Math.max(0, step - barStart) / beatSteps) + 1;
    return `${this.barLabelForStep(step)}:${beat}`;
  }

  // ── Pro: dB readout (computed from master level linear) ──
  masterDb = computed(() => {
    const lin = this.masterLevelVisual();
    if (lin <= 0) return -Infinity;
    return 20 * Math.log10(lin);
  });
  masterPeakDb = computed(() => {
    const lin = this.masterPeakHold();
    if (lin <= 0) return -Infinity;
    return 20 * Math.log10(lin);
  });
  formatDb(db: number): string {
    if (!isFinite(db)) return "−∞";
    if (db > 0) return "+" + db.toFixed(1);
    return db.toFixed(1);
  }

  // ── History: real Undo / Redo ──────────────────────────
  undo(): void {
    if (!this.canUndo()) return;
    this.history.undo();
    this.haptic.light();
    const last = this.lastActionName();
    this.snack.info(`Undo · ${last || "last action"}`);
  }

  redo(): void {
    if (!this.canRedo()) return;
    this.history.redo();
    this.haptic.light();
    this.snack.info(`Redo · ${this.lastActionName() || "next action"}`);
  }

  /**
   * One-shot audible probe — confirms the audio path is live end-to-end.
   * Plays a 0.6s sine sweep even if NO tracks are loaded, so users can
   * immediately verify that speakers are working.
   */
  testSoundFired = signal(false);
  testSoundFiredAt = signal(0);
  private testSoundOsc: OscillatorNode | null = null;

  playTestSound(): void {
    try {
      const ctx = this.audioEngine.getContext();
      this.audioEngine.resume();
      if (this.testSoundOsc) {
        try {
          this.testSoundOsc.stop();
        } catch { /* ignore */ }
      }
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
      osc.frequency.linearRampToValueAtTime(783.99, ctx.currentTime + 0.35); // sweep up to G5
      env.gain.setValueAtTime(0, ctx.currentTime);
      env.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 0.04);
      env.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
      osc.connect(env);
      env.connect(this.audioEngine.masterGain);
      osc.start();
      osc.stop(ctx.currentTime + 0.65);
      this.testSoundOsc = osc;
      this.testSoundFiredAt.set(Date.now());
      this.testSoundFired.set(true);
      this.snack.success("Audio path armed ✓ — 0.6s probe sent");
      this.haptic.light();
      // Auto-clear the badge after 4s
      setTimeout(() => this.testSoundFired.set(false), 4000);
    } catch (err) {
      this.snack.error("Audio probe failed: " + (err as Error)?.message);
    }
  }

  secondsSinceTest(): number {
    const at = this.testSoundFiredAt();
    return at === 0 ? 0 : Math.floor((Date.now() - at) / 1000);
  }

  /** Human label for the chosen delivery rate (44100 → “44.1 kHz”). */
  exportRateLabel(): string {
    return this.exportSampleRate() === 48000 ? '48 kHz' : '44.1 kHz';
  }

  /** Export status text; a percentage only when the renderer has reported one. */
  exportProgressLabel(): string {
    if (this.exportAbort?.signal.aborted) return 'Finishing current render…';
    const percent = this.exportProgress();
    return percent === null ? 'Rendering…' : `Rendering… ${percent}%`;
  }

  /** Abort between render stages; Web Audio cannot interrupt startRendering. */
  cancelExport(): void {
    if (!this.exportCanCancel() || !this.exportAbort) return;
    this.exportAbort.abort();
    this.snack.info('Finishing current render…');
  }

  private isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === 'AbortError';
  }

  private beginExport(): void {
    this.exportStartedAt = Date.now();
    this.exportEta.set(null);
  }

  /** Progress plus a conservative ETA after a second of real samples. */
  private updateExportProgress(percent: number): void {
    this.exportProgress.set(percent);
    const elapsed = Date.now() - this.exportStartedAt;
    if (percent <= 3 || percent >= 100 || elapsed < 1200) {
      this.exportEta.set(null);
      return;
    }
    const remainingMs = (elapsed / percent) * (100 - percent);
    if (remainingMs < 5000) {
      this.exportEta.set('<5s');
      return;
    }
    const seconds = Math.ceil(remainingMs / 1000);
    const minutes = Math.floor(seconds / 60);
    this.exportEta.set(`${minutes}:${String(seconds % 60).padStart(2, '0')}`);
  }

  /** Flip the delivery rate between the two specs the exporter offers. */
  toggleExportSampleRate(): void {
    if (this.isExporting()) return;
    this.exportSampleRate.update((rate) => (rate === 44100 ? 48000 : 44100));
    this.haptic.light();
    this.snack.info(`Export rate → ${this.exportRateLabel()}`);
  }

  async exportWav() {
    if (this.isExporting()) return;
    this.isExporting.set(true);
    this.exportProgress.set(0);
    this.exportAbort = new AbortController();
    this.exportCanCancel.set(true);
    this.beginExport();
    try {
      await this.exportService.exportProjectWav(
        16,
        this.exportSampleRate(),
        (percent) => this.updateExportProgress(percent),
        this.exportAbort.signal,
      );
    } catch (error) {
      if (this.isAbortError(error)) this.snack.info('Export cancelled');
      else this.snack.error('WAV export failed · ' + (error instanceof Error ? error.message : 'unknown error'));
    } finally {
      this.isExporting.set(false);
      this.exportProgress.set(null);
      this.exportEta.set(null);
      this.exportCanCancel.set(false);
      this.exportAbort = null;
    }
  }

  /** 24-bit mixdown — the delivery format for mixing and mastering. */
  async exportWav24() {
    if (this.isExporting()) return;
    this.isExporting.set(true);
    this.exportProgress.set(0);
    this.exportAbort = new AbortController();
    this.exportCanCancel.set(true);
    this.beginExport();
    try {
      await this.exportService.exportProjectWav(
        24,
        this.exportSampleRate(),
        (percent) => this.updateExportProgress(percent),
        this.exportAbort.signal,
      );
    } catch (error) {
      if (this.isAbortError(error)) this.snack.info('Export cancelled');
      else this.snack.error('24-bit WAV export failed · ' + (error instanceof Error ? error.message : 'unknown error'));
    } finally {
      this.isExporting.set(false);
      this.exportProgress.set(null);
      this.exportEta.set(null);
      this.exportCanCancel.set(false);
      this.exportAbort = null;
    }
  }

  /** Export master + per-track stems as one ZIP for mixing/collaboration. */
  async exportStems() {
    if (this.isExporting()) return;
    this.isExporting.set(true);
    this.exportProgress.set(0);
    this.exportAbort = new AbortController();
    this.exportCanCancel.set(true);
    this.beginExport();
    try {
      await this.exportService.exportStems({
        bitDepth: 24,
        sampleRate: this.exportSampleRate(),
        signal: this.exportAbort.signal,
        onProgress: (completed, total) => {
          this.updateExportProgress(
            total > 0 ? Math.round((completed / total) * 100) : 0,
          );
        },
      });
      this.snack.success(
        `Stems exported · .zip (master + one 24-bit WAV per track at ${this.exportRateLabel()})`,
      );
      this.haptic.medium();
    } catch (error) {
      if (this.isAbortError(error)) this.snack.info('Export cancelled');
      else this.snack.error(
        'Stem export failed · ' + (error instanceof Error ? error.message : 'unknown error'),
      );
    } finally {
      this.isExporting.set(false);
      this.exportProgress.set(null);
      this.exportEta.set(null);
      this.exportCanCancel.set(false);
      this.exportAbort = null;
    }
  }

  /** Sprint A6 — one-tap Standard MIDI File export. */
  exportMidi(): void {
    const blob = this.exportService.exportProjectMidi();
    this.exportService.downloadBlob(
      blob,
      `${this.musicManager.projectName || "Elite_Session"}_${Date.now()}.mid`,
    );
    this.haptic.medium();
    this.snack.success("MIDI exported · .mid (Standard MIDI File)");
  }

  /** Sprint A6.5 — render offline (real synth voices) + open share sheet. */
  async shareExport(): Promise<void> {
    if (this.isExporting()) return;
    this.isExporting.set(true);
    this.exportProgress.set(null);
    try {
      const used = await this.exportService.exportAndShare("wav");
      this.haptic.medium();
      this.snack[used ? "success" : "info"](
        used
          ? "Share sheet opened · WAV attached"
          : "Downloaded WAV + share link copied",
      );
    } catch (err: any) {
      this.snack.error("Share failed · " + (err?.message ?? "unknown error"));
    } finally {
      this.isExporting.set(false);
    }
  }

  /** Share the arrangement as a Standard MIDI File via the native sheet. */
  async shareMidi(): Promise<void> {
    const used = await this.exportService.shareMidi();
    this.haptic.light();
    this.snack[used ? "success" : "info"](
      used
        ? "Share sheet opened · .mid attached"
        : "Downloaded .mid + share link copied",
    );
  }

  toggleMetronome(): void {
    // Always arm the AudioContext in user-gesture context. The engine auditions
    // one click when this turns the metronome on while the transport is stopped.
    this.audioEngine.resume();
    this.audioEngine.toggleMetronome();
  }

  testMetronome(): void {
    this.audioEngine.resume();
    this.audioEngine.auditionMetronome();
    this.haptic.light();
  }

  updateMetronomeVolume(event: Event): void {
    const val = (event.target as HTMLInputElement).valueAsNumber / 100;
    this.audioEngine.setMetronomeVolume(val);
  }

  updateCountInLevel(event: Event): void {
    const val = (event.target as HTMLInputElement).valueAsNumber / 100;
    this.audioEngine.setCountInLevel(val);
  }

  setClickSubdivision(value: ClickSubdivision): void {
    this.audioEngine.setClickSubdivision(value);
    this.haptic.light();
  }

  setClickSound(value: ClickSound): void {
    this.audioEngine.setClickSound(value);
    this.audioEngine.auditionMetronome();
    this.haptic.light();
  }

  setClickOutput(value: ClickOutput): void {
    this.audioEngine.setClickOutput(value);
    this.haptic.light();
  }

  // ── Global transport keyboard shortcuts ───────────────────────────
  /**
   * Makes the (Space) / (R) / Ctrl+Z hints advertised on the transport
   * buttons REAL — professional DAW behavior from anywhere in the Studio:
   *
   *  Space            Play / Pause
   *  R                Record
   *  M                Metronome
   *  Ctrl/Cmd+Z       Undo
   *  Ctrl/Cmd+Shift+Z Redo (also Ctrl/Cmd+Y)
   *
   * Safety rules:
   *  - never fires while typing in an input/textarea/select/contenteditable;
   *  - auto-repeat is ignored (no accidental multi-undo / transport spam);
   *  - Space yields to native button activation when a control is focused
   *    so the focused button isn't double-triggered;
   *  - all other combos need no modifiers, so Ctrl+I/S/E and the shell's
   *    keydown handler stay untouched (piano roll's d/s/e/c edit modes are
   *    also unaffected).
   */
  @HostListener("document:keydown", ["$event"])
  onGlobalKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const tag = target.tagName;
    if (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      target.isContentEditable
    ) {
      return;
    }
    if (event.repeat || event.isComposing || event.defaultPrevented || target.closest('[role="dialog"], app-interaction-dialog')) return;

    const mod = event.ctrlKey || event.metaKey;

    // ── Undo / Redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y) ──
    // The Studio shell's root (keydown) handler fires first in the bubble
    // phase and owns the same combos. If it already prevented the default,
    // skip here so a single press never double-fires history.undo()/redo().
    if (mod && (event.key === "z" || event.key === "Z")) {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (event.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && (event.key === "y" || event.key === "Y")) {
      if (event.defaultPrevented) return;
      event.preventDefault();
      this.redo();
      return;
    }

    // Transport shortcuts require no modifiers (never clobber Ctrl+ combos).
    if (mod || event.altKey) return;

    switch (event.key) {
      case " ":
        // Space natively activates a focused control — let that win so the
        // focused button (e.g. Play itself) isn't double-fired. Also yield
        // for role=button / [tabindex] elements (e.g. the comp-brand div,
        // which handles Space itself) — preventDefault does not stop
        // propagation, so without this both actions would run.
        if (
          tag === "BUTTON" ||
          tag === "A" ||
          tag === "SELECT" ||
          target.hasAttribute("tabindex") ||
          target.getAttribute("role") === "button"
        ) {
          return;
        }
        event.preventDefault();
        this.togglePlay();
        break;
      case "r":
      case "R":
        this.toggleRecord();
        break;
      case "m":
      case "M":
        this.toggleMetronome();
        break;
      default:
        break;
    }
  }
}
