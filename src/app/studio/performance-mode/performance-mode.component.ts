import {
  Component,
  Input,
  Output,
  EventEmitter,
  inject,
  signal,
  computed,
  OnInit,
  OnDestroy,
  ViewChild,
  ElementRef,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute } from "@angular/router";
import { HapticService } from "../../services/haptic.service";
import { HardwareService } from "../../services/hardware.service";
import { VisualStageComponent } from "../visual-stage/visual-stage.component";

export interface PerformancePad {
  id: number;
  name: string;
  type: "loop" | "one-shot";
  isPlaying: boolean;
  midiNote?: number; // MIDI note number for hardware mapping
}

export type VelocityZone = "soft" | "medium" | "hard";

const MIDI_MAP_STORAGE_KEY = "smuve_performance_pad_midi_map_v1";
const MIDI_MAP_FILE_VERSION = 1;

const VELOCITY_ZONES: {
  zone: VelocityZone;
  range: [number, number];
  label: string;
  color: string;
}[] = [
  { zone: "soft", range: [0.1, 0.4], label: "Soft", color: "#2BA09C" },
  { zone: "medium", range: [0.4, 0.7], label: "Medium", color: "#0E7C7B" },
  { zone: "hard", range: [0.7, 1.0], label: "Hard", color: "#D97706" },
];

@Component({
  selector: "app-performance-mode",
  standalone: true,
  imports: [CommonModule, FormsModule, VisualStageComponent],
  templateUrl: "./performance-mode.component.html",
  styleUrls: ["./performance-mode.component.css", "../shared/platform-ux.css"],
})
export class PerformanceModeComponent implements OnInit, OnDestroy {
  private haptic = inject(HapticService);
  private hardware = inject(HardwareService);
  private route = inject(ActivatedRoute);

  /** Sustain pedal state (CC64) surfaced from the hardware layer. */
  readonly sustainActive = this.hardware.sustainActive;
  /** Half-pedal state (CC68 < 64 while held) surfaced from the hardware layer. */
  readonly sustainHalfPedal = this.hardware.sustainHalfPedal;
  /** Continuous pedal position 0-127 (CC68) surfaced from the hardware layer. */
  readonly sustainAmount = this.hardware.sustainAmount;

  @Input() pads: PerformancePad[] = [];
  /** Project tempo, used by note repeat. */
  @Input() bpm = 120;
  @Output() padClicked = new EventEmitter<PerformancePad>();
  /** Sound-only repeat hit for a held pad; does not toggle the pad state. */
  @Output() padHit = new EventEmitter<PerformancePad>();

  /** Full-stage view replaces the pad grid without leaving Performance. */
  readonly stageOpen = signal(false);
  @ViewChild("stageDialog")
  private stageDialogRef?: ElementRef<HTMLDialogElement>;

  // ── Velocity ──────────────────────────────────────────────
  activeVelocity = signal(0.85);

  currentVelocityZone = computed<VelocityZone>(() => {
    const v = this.activeVelocity();
    if (v < 0.4) return "soft";
    if (v < 0.7) return "medium";
    return "hard";
  });

  velocityZones = VELOCITY_ZONES;

  // ── Pressure-sensitive pads ───────────────────────────────
  /** Current touch pressure (0..1 from PointerEvent.pressure) */
  activePressure = signal(0);
  /** Pad id currently being pressed */
  pressedPadId = signal<number | null>(null);

  /** Combined velocity = base slider velocity modulated by pressure */
  effectiveVelocity = computed(() => {
    const base = this.activeVelocity();
    const pressure = this.activePressure();
    // If pressure is available, modulate velocity by it
    if (pressure > 0) {
      // Pressure 0.5 = base velocity, <0.5 = softer, >0.5 = harder
      return Math.max(0.1, Math.min(1.0, base * (0.5 + pressure)));
    }
    return base;
  });

  // ── MIDI Learn Mode ──────────────────────────────────────
  isLearnMode = signal(false);
  /** Pad id we're currently trying to assign a MIDI note to via learn */
  selectedLearnPadId = signal<number | null>(null);
  private learnTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly LEARN_TIMEOUT_MS = 15000;

  /** Start MIDI learn mode for a specific pad. Next MIDI note-on auto-assigns. */
  startLearnMode(padId: number): void {
    this.isLearnMode.set(true);
    this.selectedLearnPadId.set(padId);
    this.haptic.medium();

    // Auto-cancel after timeout
    if (this.learnTimeout) clearTimeout(this.learnTimeout);
    this.learnTimeout = setTimeout(() => {
      this.cancelLearnMode();
    }, this.LEARN_TIMEOUT_MS);
  }

  cancelLearnMode(): void {
    this.isLearnMode.set(false);
    this.selectedLearnPadId.set(null);
    if (this.learnTimeout) {
      clearTimeout(this.learnTimeout);
      this.learnTimeout = null;
    }
    this.haptic.light();
  }

  /** Returns true if the given pad is the one being learned */
  isPadLearning(padId: number): boolean {
    return this.isLearnMode() && this.selectedLearnPadId() === padId;
  }

  // ── Note Repeat ───────────────────────────────────────────
  noteRepeatEnabled = signal(false);
  /** 4 = quarter, 2 = eighth, 1 = sixteenth. */
  repeatDivisions = [
    { id: 4, label: "1/4" },
    { id: 2, label: "1/8" },
    { id: 1, label: "1/16" },
  ];
  repeatDivision = signal(1);
  private repeatDelay: ReturnType<typeof setTimeout> | null = null;
  private repeatTimer: ReturnType<typeof setInterval> | null = null;
  private repeatPad: PerformancePad | null = null;

  toggleNoteRepeat(): void {
    this.noteRepeatEnabled.update((value) => !value);
    if (!this.noteRepeatEnabled()) this.stopPadRepeat();
    this.haptic.light();
  }

  setRepeatDivision(value: number): void {
    this.repeatDivision.set(value === 4 || value === 2 ? value : 1);
  }

  /** Hold a pad to retrigger it at the current project tempo. */
  startPadRepeat(pad: PerformancePad): void {
    this.stopPadRepeat();
    if (!this.noteRepeatEnabled()) return;
    this.repeatPad = pad;
    this.repeatDelay = setTimeout(() => {
      this.repeatDelay = null;
      if (!this.noteRepeatEnabled() || this.repeatPad?.id !== pad.id) return;
      const division = this.repeatDivision();
      const bpm = Math.max(20, Math.min(300, this.bpm || 120));
      const intervalMs = (60_000 / bpm) * (division / 4);
      this.emitRepeatHit(pad);
      this.repeatTimer = setInterval(() => {
        if (!this.noteRepeatEnabled() || this.repeatPad?.id !== pad.id) {
          this.stopPadRepeat();
          return;
        }
        this.emitRepeatHit(pad);
      }, intervalMs);
    }, 320);
  }

  stopPadRepeat(): void {
    if (this.repeatDelay) clearTimeout(this.repeatDelay);
    if (this.repeatTimer) clearInterval(this.repeatTimer);
    this.repeatDelay = null;
    this.repeatTimer = null;
    this.repeatPad = null;
  }

  private emitRepeatHit(pad: PerformancePad): void {
    this.padHit.emit(pad);
  }

  // ── MIDI Note Mapping ─────────────────────────────────────
  showMidiMapping = signal(false);
  /** Status line for map import/export/reset. */
  midiMapMessage = signal<string | null>(null);
  /** Map each pad id to a MIDI note number (36=C2 baseline). */
  midiNoteMap = signal<Record<number, number>>({});

  midiNoteMapForPad = (padId: number) =>
    computed(() => this.midiNoteMap()[padId] ?? 36);

  /** Default mapping (keys C2–G2 for 8 pads). */
  private defaultMidiMap(): Record<number, number> {
    const map: Record<number, number> = {};
    this.pads.forEach((pad, i) => {
      map[pad.id] = 36 + i; // C2, C#2, D2, D#2, E2, F2, F#2, G2
    });
    return map;
  }

  private parseMidiMap(value: unknown): Record<number, number> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const source = (value as { pads?: unknown }).pads ?? value;
    if (!source || typeof source !== "object" || Array.isArray(source)) return null;
    const record = source as Record<string | number, unknown>;
    const map: Record<number, number> = {};
    for (const pad of this.pads) {
      const raw = record[pad.id] ?? record[String(pad.id)];
      if (typeof raw === "number" && Number.isFinite(raw)) {
        map[pad.id] = Math.max(0, Math.min(127, Math.round(raw)));
      }
    }
    return Object.keys(map).length > 0 ? map : null;
  }

  private loadStoredMidiMap(): Record<number, number> | null {
    if (typeof localStorage === "undefined") return null;
    try {
      const raw = localStorage.getItem(MIDI_MAP_STORAGE_KEY);
      if (!raw) return null;
      return this.parseMidiMap(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  private persistMidiMap(map = this.midiNoteMap()): void {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(
        MIDI_MAP_STORAGE_KEY,
        JSON.stringify({ version: MIDI_MAP_FILE_VERSION, pads: map }),
      );
    } catch {
      /* Storage can be full or disabled; the live map still works. */
    }
  }

  /** Initialize the pad map from storage, falling back to C2–G2. */
  private initDefaultMidiMap(): void {
    const defaults = this.defaultMidiMap();
    const stored = this.loadStoredMidiMap();
    this.midiNoteMap.set({ ...defaults, ...(stored ?? {}) });
  }

  midiMapExportPayload(): { version: number; pads: Record<string, number> } {
    const pads: Record<string, number> = {};
    for (const [padId, note] of Object.entries(this.midiNoteMap())) {
      pads[padId] = note;
    }
    return { version: MIDI_MAP_FILE_VERSION, pads };
  }

  exportPerformanceMidiMap(): void {
    if (typeof document === "undefined" || typeof URL === "undefined") return;
    const blob = new Blob([JSON.stringify(this.midiMapExportPayload(), null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "smuve-performance-pad-midi-map.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    this.haptic.light();
  }

  importMidiMapJson(text: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.midiMapMessage.set("That file is not valid JSON.");
      return false;
    }
    const map = this.parseMidiMap(parsed);
    if (!map) {
      this.midiMapMessage.set("That file has no pad note numbers.");
      return false;
    }
    const next = { ...this.defaultMidiMap(), ...map };
    this.midiNoteMap.set(next);
    this.persistMidiMap(next);
    const count = Object.keys(map).length;
    this.midiMapMessage.set(`Loaded ${count} pad note${count === 1 ? "" : "s"}.`);
    this.haptic.light();
    return true;
  }

  onMidiMapFileSelected(event: Event): void {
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
      .then((text) => this.importMidiMapJson(text))
      .catch(() => this.midiMapMessage.set("Could not read that file."));
  }

  resetMidiMap(): void {
    const next = this.defaultMidiMap();
    this.midiNoteMap.set(next);
    this.persistMidiMap(next);
    this.midiMapMessage.set("Reset to the default C2–G2 map.");
    this.haptic.light();
  }

  /** Find the pad whose MIDI note matches the incoming note-on. */
  private handleMidiNoteOn(note: number, _velocity: number): void {
    // ── MIDI Learn: capture the first MIDI note and assign to selected pad ──
    if (this.isLearnMode()) {
      const learnPadId = this.selectedLearnPadId();
      if (learnPadId !== null) {
        this.midiNoteMap.update((m) => ({
          ...m,
          [learnPadId]: Math.max(0, Math.min(127, Math.round(note))),
        }));
        this.persistMidiMap();
        this.haptic.heavy();
        this.cancelLearnMode();
        return;
      }
    }

    // ── Normal mode: find pad by mapped note ──
    const map = this.midiNoteMap();
    const padId = Object.entries(map).find(([, n]) => n === note)?.[0];
    if (!padId) return;
    const pad = this.pads.find((p) => p.id === Number(padId));
    if (!pad) return;
    this.triggerPad(pad);
  }

  setMidiNoteForPad(padId: number, note: number): void {
    this.midiNoteMap.update((m) => ({
      ...m,
      [padId]: Math.max(0, Math.min(127, Math.round(note))),
    }));
    this.persistMidiMap();
    this.haptic.light();
  }

  toggleMidiMapping(): void {
    this.showMidiMapping.update((v) => !v);
    if (this.showMidiMapping()) this.midiMapMessage.set(null);
    this.haptic.light();
  }

  // ── Long press context ────────────────────────────────────
  longPressPadId = signal<number | null>(null);
  private longPressTimer: any = null;
  private readonly LONG_PRESS_MS = 500;

  triggerPad(pad: PerformancePad, _event?: MouseEvent | TouchEvent): void {
    if (this.longPressPadId() === pad.id) return;
    this.haptic.medium();
    this.padClicked.emit(pad);
  }

  onPointerDown(pad: PerformancePad, event: PointerEvent): void {
    event.preventDefault();
    this.pressedPadId.set(pad.id);
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      /* Pointer capture is unavailable in some test/webview implementations. */
    }

    // ── Pressure sensing ──
    // PointerEvent.pressure: 0 = no pressure, 0.5 = normal click,
    // 1.0 = full pressure. Touch screens report ~0.5 for normal touch.
    const pressure = event.pressure ?? 0.5;
    this.activePressure.set(Math.max(0, Math.min(1, pressure)));

    this.longPressPadId.set(null);
    // Holding a pad for repeat is the gesture while repeat is on; the
    // long-press menu returns as soon as repeat is switched off.
    if (!this.noteRepeatEnabled()) {
      this.longPressTimer = setTimeout(() => {
        this.haptic.heavy();
        this.longPressPadId.set(pad.id);
        this.stopPadRepeat();
      }, this.LONG_PRESS_MS);
    }
    this.startPadRepeat(pad);
  }

  onPointerMove(pad: PerformancePad, event: PointerEvent): void {
    // Update pressure continuously during drag/touch
    if (this.pressedPadId() !== pad.id) return;
    const pressure = event.pressure ?? 0.5;
    this.activePressure.set(Math.max(0, Math.min(1, pressure)));
  }

  onPointerCancel(_pad: PerformancePad): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    this.stopPadRepeat();
    this.pressedPadId.set(null);
    this.activePressure.set(0);
    this.longPressPadId.set(null);
  }

  onPointerUp(pad: PerformancePad, event: PointerEvent): void {
    event.preventDefault();
    this.pressedPadId.set(null);
    this.activePressure.set(0);
    this.stopPadRepeat();

    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    if (this.longPressPadId() === pad.id) return;
    this.triggerPad(pad);
  }

  onPadKeydown(pad: PerformancePad, event: KeyboardEvent): void {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    this.triggerPad(pad);
  }

  onContextMenu(pad: PerformancePad): void {
    this.longPressPadId.set(this.longPressPadId() === pad.id ? null : pad.id);
  }

  dismissLongPress(): void {
    this.longPressPadId.set(null);
  }

  setVelocity(value: number): void {
    this.activeVelocity.set(value);
  }

  toggleStage(): void {
    const open = !this.stageOpen();
    if (open) this.stopPadRepeat();
    this.stageOpen.set(open);
    if (open) {
      // The dialog lives inside @if, so the view query resolves only after the
      // next change-detection pass. Opening it before then is a no-op.
      setTimeout(() => {
        if (this.stageOpen()) this.syncStageDialog(true);
      }, 0);
    } else {
      this.syncStageDialog(false);
    }
    this.haptic.medium();
  }

  onStageClosed(): void {
    this.stageOpen.set(false);
  }

  /**
   * A native modal dialog is the only reliable way to escape both the
   * Performance shell's fixed height and its overflow clip. The stage must sit
   * in the browser's top layer, above the studio transport and mobile dock.
   */
  private syncStageDialog(open: boolean): void {
    const dialog = this.stageDialogRef?.nativeElement;
    if (!dialog) return;
    if (open) {
      if (typeof dialog.showModal === "function" && !dialog.open) {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    } else if (typeof dialog.close === "function" && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
  }

  midiNoteName(note: number): string {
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
    return `${names[note % 12]}${Math.floor(note / 12) - 1}`;
  }

  trackByPad = (_i: number, p: PerformancePad) => p.id;

  // ── Lifecycle ─────────────────────────────────────────────
  ngOnInit(): void {
    this.initDefaultMidiMap();
    // An invite link (`?room=code`) opens the stage directly, so the guest
    // lands in the room instead of the pad grid with a code to retype.
    if (this.route.snapshot.queryParamMap.get("room")) {
      this.stageOpen.set(true);
      setTimeout(() => {
        if (this.stageOpen()) this.syncStageDialog(true);
      }, 0);
    }
    // Wire hardware MIDI input to pad triggers
    const existingOnNote = this.hardware.onMidiNoteOn;
    this.hardware.onMidiNoteOn = (note: number, velocity: number) => {
      this.handleMidiNoteOn(note, velocity);
      existingOnNote?.(note, velocity);
    };
  }

  ngOnDestroy(): void {
    if (this.learnTimeout) clearTimeout(this.learnTimeout);
    this.stopPadRepeat();
    const dialog = this.stageDialogRef?.nativeElement;
    if (dialog?.open && typeof dialog.close === "function") dialog.close();
    // This component is hosted persistently in the studio, so this is a safety net.
  }
}
