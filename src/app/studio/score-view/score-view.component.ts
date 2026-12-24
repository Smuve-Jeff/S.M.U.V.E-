import {
  Component,
  HostListener,
  computed,
  inject,
  signal,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import {
  MusicManagerService,
  TrackNote,
} from "../../services/music-manager.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import {
  buildMusicXml,
  musicXmlFileName,
  type MusicXmlPart,
} from "./score-musicxml.util";

export interface ScoreNote {
  id: string;
  midi: number;
  name: string;
  accidental: string;
  octave: number;
  duration: string;
  step: number;
  bar: number;
  beat: number;
  left: number;
  staffTop: number;
  /** Written length in steps — the note owns this much horizontal space. */
  length: number;
  velocity: number;
  /** 0.45 (quiet) → 1 (loud) — drives note-head shading. */
  velocityOpacity: number;
}

/** Sprint A5 — a rest drawn on the beat grid where no note sounds. */
export interface ScoreRest {
  id: string;
  /** 1-based bar the rest falls in. */
  bar: number;
  /** Horizontal offset from the staff origin (steps). */
  left: number;
  /** Staff-relative vertical center (middle of the staff). */
  staffTop: number;
}

export interface ScoreStaff {
  id: string;
  name: string;
  color: string;
  notes: ScoreNote[];
  rests: ScoreRest[];
  noteCount: number;
  range: string;
  /** Tall enough for the lowest note's 32px touch button at the landscape zoom. */
  canvasHeight: number;
}

const NOTE_NAMES = [
  "C",
  "C♯",
  "D",
  "D♯",
  "E",
  "F",
  "F♯",
  "G",
  "G♯",
  "A",
  "A♯",
  "B",
];
const ACCIDENTALS = new Set([1, 3, 6, 8, 10]);
const STEP_WIDTH = 5.5;
const STAFF_TOP_BY_SEMITONE = 4.5;

/** A note the score editor has selected: its note id plus the owning track. */
export interface ScoreSelection {
  trackId: string;
  noteId: string;
}

/** Editable bounds — a score edit can never write outside MIDI/step range. */
export const SCORE_LIMITS = {
  midiMin: 0,
  midiMax: 127,
  stepMin: 0,
  lengthMin: 1,
  lengthMax: 32,
  velocityMin: 0.05,
  velocityMax: 1,
} as const;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

@Component({
  selector: "app-score-view",
  standalone: true,
  imports: [CommonModule],
  templateUrl: "./score-view.component.html",
  styleUrls: ["./score-view.component.css", "../shared/platform-ux.css"],
})
export class ScoreViewComponent {
  readonly musicManager = inject(MusicManagerService);
  readonly Math = Math;

  /** Meter-aware bar boundaries: the score ruler follows the song's map. */
  private get engine(): Partial<AudioEngineService> | undefined {
    return (this.musicManager as unknown as { engine?: Partial<AudioEngineService> })
      .engine;
  }

  private barIndexAt(step: number): number {
    const index = this.engine?.barAtStep?.(step);
    return typeof index === "number" && Number.isFinite(index)
      ? Math.max(0, Math.round(index))
      : Math.floor(Math.max(0, step) / 16);
  }

  private barStartStep(barIndex: number): number {
    const step = this.engine?.stepAtBar?.(barIndex);
    return typeof step === "number" && Number.isFinite(step)
      ? Math.max(0, Math.round(step))
      : barIndex * 16;
  }

  private beatStepsAt(step: number): number {
    const steps = this.engine?.stepsPerNotatedBeatAt?.(step);
    return typeof steps === "number" && Number.isFinite(steps) && steps > 0
      ? Math.round(steps)
      : 4;
  }

  private readonly furthestStep = computed(() =>
    this.musicManager.tracks().reduce(
      (furthest, track) =>
        Math.max(
          furthest,
          (track.notes ?? []).reduce(
            (maxStep, note) => Math.max(maxStep, note.step + note.length),
            0,
          ),
        ),
      0,
    ),
  );

  private readonly barSpans = computed(() => {
    const furthest = this.furthestStep();
    const spans: { start: number; steps: number; beatSteps: number }[] = [];
    let start = 0;
    while (start < furthest || spans.length === 0) {
      const bar = this.barIndexAt(start);
      const next = Math.max(start + 1, this.barStartStep(bar + 1));
      spans.push({
        start,
        steps: next - start,
        beatSteps: this.beatStepsAt(start),
      });
      start = next;
      if (spans.length > 4096) break;
    }
    return spans;
  });

  readonly bars = computed(() => Math.max(4, this.barSpans().length));

  /** Pixel width of the staff/ruler, using each bar's real length. */
  readonly scoreWidth = computed(
    () => this.barStartStep(this.bars()) * STEP_WIDTH + 120,
  );

  /** Left offset of a 1-based bar line, meter-aware. */
  barLeft(bar: number): number {
    return this.barStartStep(bar - 1) * STEP_WIDTH + 120;
  }

  readonly staves = computed<ScoreStaff[]>(() =>
    this.musicManager
      .tracks()
      .filter((track) => track.type !== "audio" && track.type !== "bus")
      .map((track) => {
        const notes = [...(track.notes ?? [])]
          .sort((a, b) => a.step - b.step || b.midi - a.midi)
          .map((note) => this.toScoreNote(note));
        const lowest = notes.at(-1);
        const highest = notes[0];
        const maxStaffTop = notes.reduce(
          (max, note) => Math.max(max, note.staffTop),
          0,
        );
        return {
          id: track.id,
          name: track.name || "Untitled track",
          color: track.color || "#2ba09c",
          notes,
          rests: this.computeRests(notes),
          noteCount: notes.length,
          range:
            notes.length > 0
              ? `${highest?.name}${highest?.octave} – ${lowest?.name}${lowest?.octave}`
              : "Empty staff",
          // The landscape tier puts a 32px touch button on each note; without
          // this, low ledger notes sat below the 116px canvas and the card's
          // overflow: hidden clipped them (47 of 64 note buttons at 844x390).
          canvasHeight: Math.max(116, Math.ceil(maxStaffTop + 20)),
        };
      }),
  );

  /**
   * Sprint A5 — rests on the quarter-note grid: any beat in a bar that has at
   * least one note but no note *onset* gets a rest glyph. Bars with no notes at
   * all are skipped (they read as empty measures, not rest spam).
   */
  private computeRests(notes: ScoreNote[]): ScoreRest[] {
    const rests: ScoreRest[] = [];
    const byBar = new Map<number, ScoreNote[]>();
    for (const note of notes) {
      const list = byBar.get(note.bar) ?? [];
      list.push(note);
      byBar.set(note.bar, list);
    }
    for (const [bar, barNotes] of byBar) {
      if (barNotes.length === 0) continue;
      const start = this.barStartStep(bar - 1);
      const beatSteps = this.beatStepsAt(start);
      const length = Math.max(beatSteps, this.barStartStep(bar) - start);
      const occupied = new Set(barNotes.map((n) => Math.floor(n.step) - start));
      for (let beat = 0; beat < length; beat += beatSteps) {
        if (!occupied.has(beat)) {
          rests.push({
            id: `rest_${bar}_${beat}`,
            bar,
            left: (start + beat) * STEP_WIDTH,
            staffTop: 50,
          });
        }
      }
    }
    return rests;
  }

  readonly totalNotes = computed(() =>
    this.staves().reduce((total, staff) => total + staff.noteCount, 0),
  );

  readonly barColumns = computed(() =>
    Array.from({ length: this.bars() }, (_, index) => index + 1),
  );

  noteName(midi: number): string {
    return NOTE_NAMES[((Math.round(midi) % 12) + 12) % 12];
  }

  octave(midi: number): number {
    return Math.floor(Math.round(midi) / 12) - 1;
  }

  isAccidental(midi: number): boolean {
    return ACCIDENTALS.has(((Math.round(midi) % 12) + 12) % 12);
  }

  durationLabel(length: number): string {
    if (length >= 16) return "whole";
    if (length >= 8) return "half";
    if (length >= 4) return "quarter";
    if (length >= 2) return "eighth";
    return "sixteenth";
  }

  /** 1-based bar and beat for a step, following the meter map. */
  private barBeatAt(step: number): { bar: number; beat: number } {
    const index = this.barIndexAt(step);
    const start = this.barStartStep(index);
    const beatSteps = this.beatStepsAt(step);
    return {
      bar: index + 1,
      beat: Math.floor((Math.floor(step) - start) / beatSteps) + 1,
    };
  }

  private toScoreNote(note: TrackNote): ScoreNote {
    const midi = Math.max(0, Math.min(127, Math.round(note.midi)));
    const pitchClass = midi % 12;
    const position = this.barBeatAt(note.step);
    return {
      id: note.id,
      midi,
      name: NOTE_NAMES[pitchClass],
      accidental: ACCIDENTALS.has(pitchClass) ? "♯" : "",
      octave: this.octave(midi),
      duration: this.durationLabel(note.length),
      step: note.step,
      bar: position.bar,
      beat: position.beat,
      left: Math.max(0, note.step) * STEP_WIDTH,
      length: Math.max(1, Math.round(note.length)),
      // The staff is a visual pitch guide; middle C sits in the center.
      staffTop: 50 - (midi - 60) * STAFF_TOP_BY_SEMITONE,
      velocity: Math.round((note.velocity ?? 0.8) * 127),
      velocityOpacity:
        0.45 + Math.min(1, Math.max(0, note.velocity ?? 0.8)) * 0.55,
    };
  }

  // ── Notation editing ──────────────────────────────────────────────────
  // The score used to be read-only ("edit in the Piano Roll"), which made a
  // notation view that could never correct the one wrong note you can see.
  // Every edit writes through MusicManagerService, so it lands in the undo
  // stack and the Piano Roll simultaneously.

  readonly selection = signal<ScoreSelection | null>(null);
  readonly hoveredNote = signal<ScoreSelection | null>(null);

  readonly selectedNote = computed<{
    trackId: string;
    trackName: string;
    note: TrackNote;
  } | null>(() => {
    const selection = this.selection();
    if (!selection) return null;
    const track = this.musicManager
      .tracks()
      .find((t) => t.id === selection.trackId);
    const note = track?.notes?.find((n) => n.id === selection.noteId);
    if (!track || !note) return null;
    return { trackId: track.id, trackName: track.name, note };
  });

  readonly selectedPitch = computed(() => {
    const note = this.selectedNote()?.note;
    if (!note) return "";
    return `${this.noteName(note.midi)}${this.octave(note.midi)}`;
  });

  readonly selectedDuration = computed(() => {
    const note = this.selectedNote()?.note;
    return note ? this.durationLabel(note.length) : "";
  });

  readonly selectedVelocity = computed(() =>
    Math.round((this.selectedNote()?.note.velocity ?? 0) * 127),
  );

  readonly selectedPosition = computed(() => {
    const note = this.selectedNote()?.note;
    if (!note) return "";
    const { bar, beat } = this.barBeatAt(note.step);
    return `${bar}.${beat}`;
  });

  /** Staff colour for the editor strip's identity dot. */
  staffColorFor(trackId: string): string {
    return this.staves().find((staff) => staff.id === trackId)?.color ?? "#2ba09c";
  }

  isSelected(trackId: string, noteId: string): boolean {
    const selection = this.selection();
    return selection?.trackId === trackId && selection.noteId === noteId;
  }

  isHovered(trackId: string, noteId: string): boolean {
    const hovered = this.hoveredNote();
    return hovered?.trackId === trackId && hovered.noteId === noteId;
  }

  /**
   * Note under a pointer event on a staff canvas, resolved by distance in the
   * canvas' own layout pixels.
   *
   * The notes live 5.5px apart in time and 4.5px per semitone, so their 44px
   * touch layers overlap heavily and the browser hands the click to whichever
   * note paints last — a chord's lower note, or a later beat. Nearest-note
   * resolution makes the tap land on the note under the finger instead.
   * Returns null for keyboard activation (no pointer coordinates) and for taps
   * on empty staff, where the selection should clear.
   */
  private noteAtPoint(trackId: string, event: Event): string | null {
    const target = event.currentTarget as HTMLElement | null;
    const canvas = target?.closest?.(".score-staff-canvas") as HTMLElement | null;
    const pointer = event as MouseEvent;
    if (
      !canvas ||
      typeof pointer.clientX !== "number" ||
      typeof pointer.clientY !== "number" ||
      (pointer.clientX === 0 && pointer.clientY === 0)
    ) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    const scale =
      rect.width > 0 && canvas.clientWidth > 0 ? rect.width / canvas.clientWidth : 1;
    const x = (pointer.clientX - rect.left) / scale;
    const y = (pointer.clientY - rect.top) / scale;
    const staff = this.staves().find((entry) => entry.id === trackId);
    if (!staff) return null;
    // 120 is the staff origin every note's inline `left` is measured from.
    let bestId: string | null = null;
    let bestTier = Number.POSITIVE_INFINITY;
    let bestSpan = Number.POSITIVE_INFINITY;
    let bestOnset = Number.POSITIVE_INFINITY;
    for (const note of staff.notes) {
      const start = note.left + 120;
      const written = start + note.length * STEP_WIDTH;
      // The tail runs to the end of the written length, but stops where the
      // same pitch sounds again: a whole note under a later repeat of its own
      // pitch must not own the repeat's head.
      const repeat = staff.notes.find(
        (other) =>
          other.id !== note.id && other.midi === note.midi && other.step > note.step,
      );
      const tail = repeat ? Math.min(written, repeat.left + 120) : written;
      const overshoot = x < start ? start - x : x > tail ? x - tail : 0;
      const span = Math.hypot(overshoot, note.staffTop - y);
      // ~24 layout px (34 screen px at the phone tier's 1.4 zoom) keeps a tap
      // on empty staff clearing the selection instead of grabbing a far note.
      if (span > 24) continue;
      const onset = Math.hypot(start - x, note.staffTop - y);
      // A tap on a head always beats a tap on another note's tail, even where
      // a whole note's span ends exactly on the next same-pitch head.
      const tier = onset <= 10 ? 0 : 1;
      // Otherwise span decides; the closer onset breaks ties inside it.
      if (
        tier < bestTier ||
        (tier === bestTier &&
          (span < bestSpan - 0.75 ||
            (Math.abs(span - bestSpan) <= 0.75 && onset < bestOnset)))
      ) {
        bestTier = tier;
        bestSpan = span;
        bestOnset = onset;
        bestId = note.id;
      }
    }
    return bestId;
  }

  /**
   * Canvas clicks: the tails of long notes sit outside every note button's
   * touch layer, so they never reach selectNote. Resolve the tap on the staff
   * itself and clear when it lands on empty notation.
   */
  selectFromCanvas(trackId: string, event: Event) {
    event.stopPropagation();
    this.clearHover();
    const noteId = this.noteAtPoint(trackId, event);
    if (!noteId) {
      this.clearSelection();
      return;
    }
    const current = this.selection();
    if (current?.trackId === trackId && current.noteId === noteId) return;
    this.selection.set({ trackId, noteId });
  }

  selectNote(trackId: string, noteId: string, event?: Event) {
    // The staff child components are inside a scroll surface; selecting a
    // note must not also start a drag-scroll on the parent.
    event?.stopPropagation();
    this.clearHover();
    const resolved = (event && this.noteAtPoint(trackId, event)) || noteId;
    const current = this.selection();
    if (current?.trackId === trackId && current.noteId === resolved) return;
    this.selection.set({ trackId, noteId: resolved });
  }

  clearSelection() {
    this.selection.set(null);
  }

  /**
   * Resolve hover with the same nearest-note rule as taps. CSS :hover is
   * decided by DOM paint order, so on a dense chord the pointer over one head
   * lit another note's label and head while clicking selected the nearest note.
   */
  hoverNote(trackId: string, event: Event) {
    if ((event as PointerEvent).pointerType === "touch") return;
    const noteId = this.noteAtPoint(trackId, event);
    if (!noteId) {
      this.clearHover();
      return;
    }
    const hovered = this.hoveredNote();
    if (hovered?.trackId === trackId && hovered.noteId === noteId) return;
    this.hoveredNote.set({ trackId, noteId });
  }

  clearHover() {
    if (this.hoveredNote()) this.hoveredNote.set(null);
  }

  private patchSelected(patch: Partial<TrackNote>): boolean {
    const target = this.selectedNote();
    if (!target) return false;
    this.musicManager.updateNote(target.trackId, target.note.id, patch);
    return true;
  }

  /** Transpose by semitones, clamped to the MIDI range. */
  transpose(semitones: number): boolean {
    const note = this.selectedNote()?.note;
    if (!note) return false;
    const midi = clamp(
      Math.round(note.midi + semitones),
      SCORE_LIMITS.midiMin,
      SCORE_LIMITS.midiMax,
    );
    if (midi === note.midi) return false;
    return this.patchSelected({ midi });
  }

  /** Move the onset on the step grid; never before the first step. */
  nudge(deltaSteps: number): boolean {
    const note = this.selectedNote()?.note;
    if (!note) return false;
    const step = clamp(
      Math.round(note.step + deltaSteps),
      SCORE_LIMITS.stepMin,
      Number.MAX_SAFE_INTEGER,
    );
    if (step === note.step) return false;
    return this.patchSelected({ step });
  }

  /** Change the written length in steps. */
  resize(deltaSteps: number): boolean {
    const note = this.selectedNote()?.note;
    if (!note) return false;
    const length = clamp(
      Math.round(note.length + deltaSteps),
      SCORE_LIMITS.lengthMin,
      SCORE_LIMITS.lengthMax,
    );
    if (length === note.length) return false;
    return this.patchSelected({ length });
  }

  /** Change velocity in 0–127 units; stored as the 0–1 the engine plays. */
  setVelocity(delta: number): boolean {
    const note = this.selectedNote()?.note;
    if (!note) return false;
    const next = clamp(
      Math.round((note.velocity ?? 0.8) * 127 + delta) / 127,
      SCORE_LIMITS.velocityMin,
      SCORE_LIMITS.velocityMax,
    );
    if (Math.abs(next - (note.velocity ?? 0.8)) < 1e-6) return false;
    return this.patchSelected({ velocity: next });
  }

  deleteSelected(): boolean {
    const target = this.selectedNote();
    if (!target) return false;
    this.musicManager.removeNotes(target.trackId, [target.note.id]);
    this.selection.set(null);
    return true;
  }

  /** Halve/double the written length — 2 doubles, 0.5 halves. */
  scaleLength(factor: number): boolean {
    const note = this.selectedNote()?.note;
    if (!note) return false;
    const length = clamp(
      Math.max(1, Math.round(note.length * factor)),
      SCORE_LIMITS.lengthMin,
      SCORE_LIMITS.lengthMax,
    );
    if (length === note.length) return false;
    return this.patchSelected({ length });
  }

  // ── Export ────────────────────────────────────────────────────────────
  // A chart that cannot leave the app is not a chart. MusicXML is the format
  // MuseScore, Sibelius and Dorico all read, so this is the handoff that turns
  // the score into something a player can open.

  /** The exact document the export button writes — pure, so it is testable. */
  buildExportXml(): string {
    const parts: MusicXmlPart[] = this.musicManager
      .tracks()
      .filter((track) => track.type !== "audio" && track.type !== "bus")
      .map((track) => ({
        name: track.name || "Untitled track",
        notes: (track.notes ?? []).map((note) => ({
          midi: note.midi,
          step: note.step,
          length: note.length,
          velocity: note.velocity,
        })),
      }))
      .filter((part) => part.notes.length > 0);
    return buildMusicXml(parts, {
      title: this.musicManager.projectName,
      bpm: this.musicManager.engine.tempo(),
      stepsPerBar: this.musicManager.engine.stepsPerBar?.() ?? 16,
      // The chart follows the transport's meter, including mid-song changes,
      // instead of writing every bar as a 4/4 measure.
      meterMap: this.musicManager.engine.getMeterMap?.() ?? [],
    });
  }

  /** Open the browser print dialog; the user can save the chart as PDF. */
  printScorePdf(): void {
    if (this.totalNotes() === 0) return;
    window.print();
  }

  /** Download the score as a .musicxml file. */
  exportMusicXml(): void {
    if (this.totalNotes() === 0) return;
    const xml = this.buildExportXml();
    const blob = new Blob([xml], { type: "application/vnd.recordare.musicxml+xml" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = musicXmlFileName(this.musicManager.projectName);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Release the blob after the browser has taken the file, not while it is
    // still reading it — an immediate revoke cancels the download in Firefox.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  /**
   * Keyboard editing for the selected note. Ignored while a field has focus so
   * typing in the BPM/key fields does not transpose a note, and it never
   * swallows keys the shell owns (Ctrl/Cmd combos) when nothing is selected.
   */
  @HostListener("document:keydown", ["$event"])
  onScoreKeydown(event: KeyboardEvent) {
    if (!this.selectedNote()) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.isContentEditable ||
        /^(input|textarea|select)$/i.test(target.tagName ?? ""))
    ) {
      return;
    }
    const octave = event.shiftKey ? 12 : 1;
    switch (event.key) {
      case "ArrowUp":
        if (this.transpose(octave)) event.preventDefault();
        return;
      case "ArrowDown":
        if (this.transpose(-octave)) event.preventDefault();
        return;
      case "ArrowRight":
        if (this.nudge(event.shiftKey ? 16 : 1)) event.preventDefault();
        return;
      case "ArrowLeft":
        if (this.nudge(event.shiftKey ? -16 : -1)) event.preventDefault();
        return;
      case "[":
        if (this.resize(-1)) event.preventDefault();
        return;
      case "]":
        if (this.resize(1)) event.preventDefault();
        return;
      case "Delete":
      case "Backspace":
        if (this.deleteSelected()) event.preventDefault();
        return;
      case "Escape":
        this.clearSelection();
        return;
      default:
        return;
    }
  }
}
