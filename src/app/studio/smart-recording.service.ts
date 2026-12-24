import { Injectable, inject, signal, computed } from "@angular/core";
import { AudioEngineService } from "../services/audio-engine.service";
import { LoggingService } from "../services/logging.service";
import { RecordingStatusService } from "./recording-status.service";
import { LocalStorageService } from "../services/local-storage.service";
import { StudioRecordingEngineService } from "./studio-recording-engine.service";
import { WavEncoder } from "./wav-encoder.util";
import { WavStreamWriter, peakDbFs } from "./wav-stream-encoder.util";
import {
  measureCompressedSignalFromBlob,
  measureWavSignalFromBlob,
  openWavPcmReader,
} from "./waveform-peaks";
import { openCompressedAudioSource } from "../services/compressed-audio-source";

/** A single recorded take within a comp group */
export interface CompTake {
  id: string;
  takeNumber: number;
  label: string;
  blob: Blob | null;
  url: string;
  durationMs: number;
  recordedAt: number;
  /** Region within the full timeline (bar-start / bar-end) */
  regionStartBar: number;
  regionEndBar: number;
  isMuted: boolean;
  /** Whether this take is the 'comp' (selected for final mix) */
  isCompSelection: boolean;
  peakDbL: number;
  peakDbR: number;
}

/** A comp group collects takes recorded for the same section */
export interface CompGroup {
  id: string;
  trackId: string;
  trackName: string;
  sectionLabel: string; // e.g., "Verse 1", "Chorus"
  takes: CompTake[];
  /** Which take ID is currently selected as the comp */
  selectedTakeId: string | null;
  /** Per-segment comp assignments (bar ranges → take). Empty = whole-take comp. */
  segments?: CompSegment[];
  createdAt: number;
}

/**
 * A finished recording handed to a comp group from another surface (Vocal
 * Suite, Audio Recorder, the studio recorder).
 */
export interface RecordingTakeInput {
  blob: Blob;
  /** Take name; defaults to `Take <n>` in the group's numbering. */
  label?: string;
  /** Wall-clock length, used when the blob cannot be decoded. */
  durationMs?: number;
  /** Labels for the group created when no comp group is active yet. */
  trackId?: string;
  trackName?: string;
  sectionLabel?: string;
  /** 1-based bar the take started on; defaults to bar 1. */
  regionStartBar?: number;
}

/** A segment of the comp timeline; each segment plays its assigned take. */
export interface CompSegment {
  id: string;
  startBar: number;
  endBar: number;
  /** Take id assigned to this segment (null = fall back to group's comp take). */
  takeId: string | null;
}

interface CompAudioSource {
  length: number;
  readFrames(
    startFrame: number,
    frameCount: number,
  ): Promise<{ left: Float32Array; right: Float32Array } | null>;
  dispose?: () => void;
}

@Injectable({ providedIn: "root" })
export class SmartRecordingService {
  private readonly audioEngine = inject(AudioEngineService);
  private readonly logger = inject(LoggingService);
  private readonly recordingStatus = inject(RecordingStatusService);
  private readonly storage = inject(LocalStorageService);
  private readonly recordingEngine = inject(StudioRecordingEngineService);

  // ── Recording mode ────────────────────────────────────────
  /** 'normal' = standard recording, 'punch' = punch-in/out, 'comp' = comp takes */
  recordingMode = signal<"normal" | "punch" | "comp">("normal");

  /** Punch-in punch-out bar positions */
  punchInBar = signal<number | null>(null);
  punchOutBar = signal<number | null>(null);
  /** Whether we are currently inside a punch region (actively recording) */
  isPunching = signal(false);
  /** Arm punch recording — waits for playhead to reach punch-in bar */
  punchArmed = signal(false);

  // ── Comp groups ───────────────────────────────────────────
  compGroups = signal<CompGroup[]>([]);
  /** Last comp-capture problem, surfaced in the recording panel. */
  captureError = signal<string | null>(null);
  /** Current recording comp group ID (if in comp mode) */
  activeCompGroupId = signal<string | null>(null);
  /** Whether we are currently recording a comp take */
  isCompRecording = signal(false);
  /** Transport bar the current comp take started on (1-based). */
  private compTakeStartBar = 1;
  /** Last transport bar the sequencer reported, in any recording mode. */
  private lastObservedBar: number | null = null;
  /** Current comp take number in the active group */
  currentTakeNumber = signal(1);

  // ── Zero-crossing crossfade settings ──────────────────────
  /** Crossfade duration in milliseconds between adjacent comp takes */
  crossfadeMs = signal(10);
  /**
   * Milliseconds of extra capture kept past the end of a comp take. This tail
   * is the material a join crossfades with when the take's segment ends there,
   * so a pass stopped right on the bar line still has audio to blend.
   */
  postRollMs = signal(200);
  /** Whether zero-crossing detection is enabled for seamless crossfades */
  zeroCrossingEnabled = signal(true);
  /** Lookahead window in samples for zero-crossing search */
  zeroCrossingLookahead = signal(256);

  // ── Auto-split settings ───────────────────────────────────
  /** Auto-split on silence threshold (-dBFS) */
  autoSplitThreshold = signal(-45);
  /** Minimum silence duration (ms) to trigger split */
  autoSplitMinSilenceMs = signal(500);
  /** Whether auto-split is enabled */
  autoSplitEnabled = signal(true);

  // ── Computed utilities ────────────────────────────────────
  activeCompGroup = computed(() => {
    const id = this.activeCompGroupId();
    return this.compGroups().find((g) => g.id === id) || null;
  });

  activeCompGroupTakes = computed(() => this.activeCompGroup()?.takes || []);

  currentTakeLabel = computed(() => {
    if (this.recordingMode() === "comp") {
      return `Take ${this.currentTakeNumber()}`;
    }
    return this.recordingMode() === "punch" ? "Punch Rec" : "Rec";
  });

  punchStatusLabel = computed(() => {
    if (!this.punchArmed()) return "";
    const inBar = this.punchInBar();
    const outBar = this.punchOutBar();
    if (inBar !== null && outBar !== null) {
      return `PUNCH ${inBar}→${outBar}`;
    }
    if (inBar !== null) return `PUNCH IN at bar ${inBar}`;
    return "PUNCH ARMED";
  });

  hasPunchRegion = computed(
    () => this.punchInBar() !== null && this.punchOutBar() !== null,
  );

  // ── Recording mode controls ───────────────────────────────

  setRecordingMode(mode: "normal" | "punch" | "comp") {
    this.recordingMode.set(mode);
    this.captureError.set(null);
    if (mode === "punch") {
      this.punchArmed.set(false);
      this.isPunching.set(false);
    }
    if (mode === "comp") {
      // Reuse the section already in progress. Entering comp mode used to
      // spawn an empty group every time, which split the artist's takes across
      // duplicate "Section" groups.
      const active = this.activeCompGroup();
      if (active) {
        this.currentTakeNumber.set(active.takes.length + 1);
      } else {
        this.startNewCompGroup();
      }
    }
    this.logger.info(`SmartRecording: Mode set to ${mode}`);
  }

  /**
   * Point recording at an existing comp group (the section the artist selected
   * in the comp view). Takes recorded anywhere then land in that section, and
   * numbering continues from the group's own takes so labels never collide.
   *
   * @returns false when the group no longer exists.
   */
  setActiveCompGroup(groupId: string): boolean {
    const group = this.compGroups().find((g) => g.id === groupId);
    if (!group) return false;

    this.activeCompGroupId.set(groupId);
    this.currentTakeNumber.set(group.takes.length + 1);
    this.captureError.set(null);
    this.logger.info(
      `SmartRecording: "${group.sectionLabel}" is the active comp group.`,
    );
    return true;
  }

  // ── Punch-in/out controls ─────────────────────────────────

  setPunchIn(bar: number) {
    this.punchInBar.set(bar);
  }

  setPunchOut(bar: number) {
    this.punchOutBar.set(bar);
  }

  clearPunchRegion() {
    this.punchInBar.set(null);
    this.punchOutBar.set(null);
    this.punchArmed.set(false);
    this.isPunching.set(false);
  }

  /** Arm punch recording — recording starts when playhead reaches punch-in bar */
  armPunch() {
    this.punchArmed.set(true);
    this.isPunching.set(false);
  }

  /** Disarm without recording */
  disarmPunch() {
    this.punchArmed.set(false);
    this.isPunching.set(false);
  }

  /**
   * Called by the sequencer each bar — checks if we should start/stop punching.
   *
   * The bar is tracked in every mode: comp takes record the span they actually
   * covered from it (they used to be stamped with a fixed 1–5 bar region).
   */
  async onBarTick(bar: number) {
    this.lastObservedBar = bar;
    if (this.recordingMode() !== "punch" || !this.punchArmed()) return;

    const inBar = this.punchInBar();
    const outBar = this.punchOutBar();

    if (inBar !== null && bar >= inBar && !this.isPunching()) {
      // Enter punch region — start actual recording
      this.isPunching.set(true);
      this.recordingStatus.beginRecording("smart-recording", {
        type: "transport",
        trackId: "punch",
        trackName: `Punch (bar ${inBar})`,
        inputLabel: "Smart punch-in",
      });
      // Initialize recording engine if needed and start capture
      const initialized = this.recordingEngine.isInitialized();
      if (!initialized) {
        await this.recordingEngine.initialize();
      }
      this.recordingEngine.startRecording();
      this.audioEngine.isRecording.set(true);
      this.logger.info(
        `SmartRecording: Punch IN at bar ${bar} — recording started`,
      );
    }

    if (outBar !== null && bar >= outBar && this.isPunching()) {
      // Exit punch region — stop actual recording
      this.isPunching.set(false);
      this.punchArmed.set(false);
      await this.recordingEngine.stopRecording();
      this.audioEngine.isRecording.set(false);
      this.recordingStatus.endRecording("smart-recording");
      this.logger.info(
        `SmartRecording: Punch OUT at bar ${bar} — recording saved`,
      );
    }
  }

  // ── Comp recording controls ───────────────────────────────

  startNewCompGroup(
    trackId?: string,
    trackName?: string,
    sectionLabel?: string,
  ) {
    const group: CompGroup = {
      // Timestamp + random suffix: two sections created in the same millisecond
      // (double-tapped "New Group", a mode switch right after) used to share an
      // id, which merged their takes and made lookups return the wrong section.
      id: `comp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      trackId: trackId || "comp-track",
      trackName: trackName || "Comp Track",
      sectionLabel: sectionLabel || "Section",
      takes: [],
      selectedTakeId: null,
      createdAt: Date.now(),
    };
    this.compGroups.update((groups) => [...groups, group]);
    this.activeCompGroupId.set(group.id);
    this.currentTakeNumber.set(1);
    this.logger.info(
      `SmartRecording: New comp group "${sectionLabel}" created`,
    );
  }

  /**
   * Start recording a new take in the active comp group.
   *
   * The capture engine is started here rather than assumed: the take used to be
   * announced while nothing was recording, so "FINISH TAKE" pulled an empty
   * buffer and stamped a silent take with invented peak readings.
   *
   * @returns true only when capture is genuinely running.
   */
  async startCompTake(): Promise<boolean> {
    if (this.isCompRecording()) return false;
    const groupId = this.activeCompGroupId();
    if (!groupId) {
      this.startNewCompGroup();
    }
    this.captureError.set(null);

    try {
      if (!this.recordingEngine.isInitialized()) {
        const ready = await this.recordingEngine.initialize();
        if (!ready) {
          this.captureError.set("Input unavailable — check the microphone");
          this.logger.warn(
            "SmartRecording: input unavailable; comp take not started.",
          );
          return false;
        }
      }
      this.recordingEngine.startRecording();
    } catch (error) {
      this.logger.error("SmartRecording: comp capture failed to start", error);
      this.captureError.set("Could not start the take");
      return false;
    }

    if (!this.recordingEngine.isRecording()) {
      this.captureError.set("Could not start the take");
      this.logger.warn("SmartRecording: engine refused to start comp capture.");
      return false;
    }

    this.isCompRecording.set(true);
    // The take is stamped with the span it covers, so comp segments and the
    // suggester's coverage scoring work off real bars.
    this.compTakeStartBar = Math.max(1, this.lastObservedBar ?? 1);
    this.recordingStatus.beginRecording("smart-recording", {
      type: "transport",
      trackId: "comp",
      trackName: `Take ${this.currentTakeNumber()}`,
      inputLabel: "Comp take",
    });
    return true;
  }

  /**
   * Keep the input open for `postRollMs` so the take carries a crossfadeable
   * tail. Only worth waiting for when nothing follows this take: the next take
   * is stamped from the transport bar it starts on, so holding here would start
   * its audio late against its own stamp.
   */
  private async holdPostRoll(): Promise<void> {
    const ms = this.postRollMs();
    if (!(ms > 0)) return;
    try {
      if (!this.recordingEngine.isRecording()) return;
    } catch {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Finish current comp take and save it.
   *
   * @param holdPostRoll leave the capture running for the post-roll before
   *   stopping. Loop passes pass false (see `holdPostRoll`).
   */
  async finishCompTake(holdPostRoll = true): Promise<CompTake | null> {
    if (!this.isCompRecording()) return null;

    const takeNumber = this.currentTakeNumber();
    const now = Date.now();
    const sampleRate = this.audioEngine.ctx.sampleRate;

    if (holdPostRoll) {
      await this.holdPostRoll();
    }

    // Flush the engine before reading the take: the worklet only hands over the
    // final render quantum on stop, so reading first truncated it.
    let blob: Blob | null = null;
    let peakDbL = -60;
    let peakDbR = -60;
    let frameCount = 0;
    try {
      if (this.recordingEngine.isRecording()) {
        await this.recordingEngine.stopRecording();
      }
      // The engine encoded the take while its PCM was still chunked, so the
      // comp lane does not pull the performance back into memory: for a long
      // pass, rehydrating it here was the whole take plus a joined copy plus
      // the re-encode, all to produce a blob the engine already has.
      const streamed = this.recordingEngine.recordedBlob();
      const capturedFrames = this.recordingEngine.getRecordedFrameCount();
      if (streamed && capturedFrames > 0) {
        blob = streamed;
        const peaks = this.recordingEngine.recordedPeaks();
        peakDbL = peaks?.left ?? -60;
        peakDbR = peaks?.right ?? -60;
        frameCount = capturedFrames;
      }
    } catch (error) {
      this.logger.warn(
        "SmartRecording: comp capture did not stop cleanly",
        error,
      );
    }

    if (!blob) {
      // No finished take: either the pass captured nothing, or the engine never
      // produced one. A fabricated silent take would sit in the group looking
      // real (and could be comped into the mix), so fall back to the buffer
      // only if it holds audio, and otherwise discard the take.
      const buffers = this.recordingEngine.getRecordedBuffers();
      const left = buffers.left;
      const right = buffers.right;
      if (left.length === 0 || right.length === 0) {
        this.isCompRecording.set(false);
        this.captureError.set("Take discarded — no audio was captured");
        this.recordingStatus.endRecording("smart-recording");
        this.logger.warn(
          "SmartRecording: comp take discarded — capture produced no audio.",
        );
        return null;
      }
      // The recording engine stores separate channel chunks. Keep them separate
      // for WAV encoding; splitting an interleaved buffer in half would turn
      // time-order data into two corrupted channels.
      const leftChannel = this.joinChunks(left);
      const rightChannel = this.joinChunks(right);
      frameCount = Math.min(leftChannel.length, rightChannel.length);
      const alignedLeft = leftChannel.slice(0, frameCount);
      const alignedRight = rightChannel.slice(0, frameCount);
      blob = WavEncoder.encodeMultiChannel(
        [alignedLeft, alignedRight],
        "wav-16",
        sampleRate,
      );
      peakDbL = this.peakDbOf(alignedLeft);
      peakDbR = this.peakDbOf(alignedRight);
    }

    const durationMs = Math.round((frameCount / sampleRate) * 1000);

    const url = URL.createObjectURL(blob);
    const regionStartBar = this.compTakeStartBar;
    const regionEndBar = Math.max(
      regionStartBar + 1,
      this.lastObservedBar ?? regionStartBar + 1,
    );

    const take: CompTake = {
      id: `take_${now}_${takeNumber}`,
      takeNumber,
      label: `Take ${takeNumber}`,
      blob,
      url,
      durationMs,
      recordedAt: now,
      regionStartBar,
      regionEndBar,
      isMuted: false,
      isCompSelection: false,
      // Measured from the captured samples (during the encode for a streamed
      // take, from the buffers on the fallback path) — a hard-coded readout made
      // every take look identically levelled in the comp view.
      peakDbL,
      peakDbR,
    };
    this.captureError.set(null);

    // Add to active comp group
    this.compGroups.update((groups) =>
      groups.map((g) => {
        if (g.id !== this.activeCompGroupId()) return g;
        const takes = [...g.takes, take];
        return { ...g, takes, selectedTakeId: take.id };
      }),
    );

    this.currentTakeNumber.update((n) => n + 1);
    this.isCompRecording.set(false);
    this.recordingStatus.endRecording("smart-recording");

    // Persist
    try {
      await this.storage.saveItem("comp_groups", this.compGroups());
    } catch {
      // best-effort
    }

    this.logger.info(`SmartRecording: Take ${takeNumber} saved`);
    return take;
  }

  /** Select a take as the 'comp' (winner) in a comp group */
  selectCompTake(groupId: string, takeId: string) {
    this.compGroups.update((groups) =>
      groups.map((g) => {
        if (g.id !== groupId) return g;
        return {
          ...g,
          selectedTakeId: takeId,
          takes: g.takes.map((t) => ({
            ...t,
            isCompSelection: t.id === takeId,
          })),
        };
      }),
    );
  }

  /** Mute/unmute a take in its comp group */
  toggleTakeMute(groupId: string, takeId: string) {
    this.compGroups.update((groups) =>
      groups.map((g) => {
        if (g.id !== groupId) return g;
        return {
          ...g,
          takes: g.takes.map((t) =>
            t.id === takeId ? { ...t, isMuted: !t.isMuted } : t,
          ),
        };
      }),
    );
  }

  /** Delete a take from its comp group */
  deleteTake(groupId: string, takeId: string) {
    const removed = this.compGroups()
      .find((g) => g.id === groupId)
      ?.takes.find((t) => t.id === takeId);
    // Release the object URL for takes this service created, otherwise every
    // deleted take leaks its audio for the life of the session.
    if (removed?.url && this.ownedTakeUrls.has(removed.url)) {
      try {
        URL.revokeObjectURL(removed.url);
      } catch {
        // best-effort
      }
      this.ownedTakeUrls.delete(removed.url);
    }
    this.compGroups.update((groups) =>
      groups.map((g) => {
        if (g.id !== groupId) return g;
        const takes = g.takes.filter((t) => t.id !== takeId);
        return {
          ...g,
          takes,
          selectedTakeId: g.selectedTakeId === takeId ? null : g.selectedTakeId,
        };
      }),
    );
  }

  /** Delete an entire comp group */
  deleteCompGroup(groupId: string) {
    this.compGroups.update((groups) => groups.filter((g) => g.id !== groupId));
    if (this.activeCompGroupId() === groupId) {
      this.activeCompGroupId.set(null);
    }
  }

  // ── Feeding comp groups from other recording surfaces ──────

  /** Object URLs this service created for comp takes (revoked on delete). */
  private readonly ownedTakeUrls = new Set<string>();

  /**
   * Attach a finished recording to the active comp group as a new take.
   *
   * The Vocal Suite and the Audio Recorder used to drop their takes on the
   * floor: comp groups could only ever be filled from the Comp-mode panel, so
   * the comp view's "record takes in the vocal suite, then comp them here"
   * promise was empty. A group is created on demand the first time a take
   * arrives, so the flow works without a manual setup step.
   *
   * @returns the take that was added, or null when there is no audio to add.
   */
  async addTakeFromRecording(
    input: RecordingTakeInput,
  ): Promise<CompTake | null> {
    if (!input.blob || input.blob.size === 0) return null;

    if (!this.activeCompGroup()) {
      this.startNewCompGroup(
        input.trackId,
        input.trackName,
        input.sectionLabel,
      );
    }
    const groupId = this.activeCompGroupId();
    if (!groupId) return null;

    const measured = await this.measureTake(input.blob, input.durationMs);
    const takeNumber = this.currentTakeNumber();
    const now = Date.now();
    const url = URL.createObjectURL(input.blob);
    this.ownedTakeUrls.add(url);

    // Bars are derived from the measured length at the current tempo so the
    // region is real rather than a placeholder span. The bar length follows
    // the song meter at the take's start, so a 3/4 or 6/8 take is not sized
    // as four quarter notes.
    const regionStartBar = Math.max(1, input.regionStartBar ?? 1);
    const bars = this.barsForDuration(measured.durationMs, regionStartBar);

    const take: CompTake = {
      id: `take_${now}_${takeNumber}`,
      takeNumber,
      label: input.label || `Take ${takeNumber}`,
      blob: input.blob,
      url,
      durationMs: measured.durationMs,
      recordedAt: now,
      regionStartBar,
      regionEndBar: regionStartBar + bars,
      isMuted: false,
      isCompSelection: false,
      peakDbL: measured.peakDbL,
      peakDbR: measured.peakDbR,
    };

    this.compGroups.update((groups) =>
      groups.map((g) =>
        g.id === groupId
          ? { ...g, takes: [...g.takes, take], selectedTakeId: take.id }
          : g,
      ),
    );
    this.currentTakeNumber.update((n) => n + 1);

    try {
      await this.storage.saveItem("comp_groups", this.compGroups());
    } catch {
      // best-effort
    }

    this.logger.info(
      `SmartRecording: ${take.label} added to comp group "${input.sectionLabel ?? "active"}".`,
    );
    return take;
  }

  /** Frames in one 0-based bar, using the meter and tempo at that bar. */
  private framesPerBarAt(zeroBasedBar: number, sampleRate: number): number {
    const engine = this.audioEngine as Partial<AudioEngineService>;
    const stepAtBar = engine.stepAtBar;
    const stepsPerBarAt = engine.stepsPerBarAt;
    const step =
      typeof stepAtBar === "function"
        ? Math.max(0, stepAtBar.call(this.audioEngine, zeroBasedBar))
        : Math.max(0, zeroBasedBar) * 16;
    const stepsPerBar =
      typeof stepsPerBarAt === "function"
        ? Math.max(1, stepsPerBarAt.call(this.audioEngine, step))
        : 16;
    const tempoAtStep = engine.tempoAtStep;
    const bpm =
      typeof tempoAtStep === "function"
        ? Math.max(1, tempoAtStep.call(this.audioEngine, step))
        : this.tempo();
    // One step is a 16th note, so four steps make one quarter-note beat.
    return ((stepsPerBar * (60 / bpm)) / 4) * sampleRate;
  }

  /** Whole bars a measured take spans, using the meter at its start bar. */
  private barsForDuration(durationMs: number, startBar: number): number {
    const engine = this.audioEngine as Partial<AudioEngineService>;
    const stepAtBar = engine.stepAtBar;
    const stepsPerBarAt = engine.stepsPerBarAt;
    const startStep =
      typeof stepAtBar === "function"
        ? Math.max(0, stepAtBar.call(this.audioEngine, Math.max(0, startBar - 1)))
        : Math.max(0, startBar - 1) * 16;
    const stepsPerBar =
      typeof stepsPerBarAt === "function"
        ? Math.max(1, stepsPerBarAt.call(this.audioEngine, startStep))
        : 16;
    // One step is a 16th note, so four steps make one quarter-note beat.
    const secondsPerBar = (stepsPerBar * (60 / this.tempo())) / 4;
    return Math.max(1, Math.ceil(durationMs / 1000 / secondsPerBar));
  }

  /** Current project tempo, defaulting to 120 when the engine cannot answer. */
  private tempo(): number {
    try {
      const bpm = this.audioEngine.tempo?.();
      return typeof bpm === "number" && isFinite(bpm) && bpm > 0 ? bpm : 120;
    } catch {
      return 120;
    }
  }

  /**
   * Measure a take's real length + peaks. WAV takes are read in bounded
   * slices; compressed takes read bounded packets. Other blobs fall back to
   * one decode. Falls back to the caller's wall-clock length (and silence)
   * when the blob cannot be measured. The samples are never retained — only
   * the derived numbers are.
   */
  private async measureTake(
    blob: Blob,
    fallbackDurationMs = 0,
  ): Promise<{ durationMs: number; peakDbL: number; peakDbR: number }> {
    const summary =
      (await measureWavSignalFromBlob(blob)) ??
      (await measureCompressedSignalFromBlob(blob));
    if (summary) {
      return {
        durationMs: Math.round(summary.durationSeconds * 1000),
        peakDbL: peakDbFs(summary.peakLeft),
        peakDbR: peakDbFs(summary.peakRight),
      };
    }
    const decoded = await this.decodeTake(blob);
    if (!decoded) {
      return {
        durationMs: Math.max(0, Math.round(fallbackDurationMs)),
        peakDbL: -60,
        peakDbR: -60,
      };
    }
    return {
      durationMs: Math.round(decoded.duration * 1000),
      peakDbL: this.peakDbOf(decoded.left),
      peakDbR: this.peakDbOf(decoded.right),
    };
  }

  /**
   * Open a take for comp rendering. WAV blobs read frames from bounded slices;
   * compressed takes read bounded MediaBunny windows. Both are resampled to
   * the session rate with a bounded wrapper, so mismatched rates stay windowed.
   * Other blobs fall back to a full decode because the bounded readers cannot
   * parse their container.
   */
  private async openCompSource(
    blob: Blob,
    sampleRate: number,
  ): Promise<CompAudioSource | null> {
    const reader = await openWavPcmReader(blob);
    if (reader) {
      return this.resampleCompSource(
        {
          length: reader.totalFrames,
          readFrames: (start, count) => reader.readFrames(start, count),
        },
        reader.sampleRate,
        sampleRate,
      );
    }

    const compressed = await this.openCompressedCompSource(blob, sampleRate);
    if (compressed) return compressed;

    const decoded = await this.decodeTake(blob);
    if (!decoded) return null;
    return {
      length: decoded.left.length,
      readFrames: async (start, count) => {
        const from = Math.max(0, Math.floor(start));
        const to = Math.min(
          decoded.left.length,
          from + Math.max(0, Math.floor(count)),
        );
        if (to <= from) {
          return { left: new Float32Array(0), right: new Float32Array(0) };
        }
        return {
          left: decoded.left.subarray(from, to),
          right: decoded.right.subarray(from, to),
        };
      },
    };
  }

  /**
   * Map a native-rate frame source onto the session sample rate with bounded
   * linear interpolation. Each target read fetches only the source frames it
   * needs, so a mismatched take never decodes or holds full PCM.
   */
  private resampleCompSource(
    source: CompAudioSource,
    sourceRate: number,
    targetRate: number,
  ): CompAudioSource {
    if (
      !(sourceRate > 0) ||
      !(targetRate > 0) ||
      Math.abs(sourceRate - targetRate) < 1e-6
    ) {
      return source;
    }
    const ratio = sourceRate / targetRate;
    const length = Math.max(1, Math.round(source.length / ratio));
    return {
      length,
      async readFrames(start, count) {
        const from = Math.max(0, Math.floor(start));
        const to = Math.min(length, from + Math.max(0, Math.floor(count)));
        if (to <= from) {
          return { left: new Float32Array(0), right: new Float32Array(0) };
        }
        const outCount = to - from;
        const sourceStart = Math.max(0, Math.floor(from * ratio));
        const sourceEnd = Math.min(
          source.length,
          Math.floor((to - 1) * ratio) + 2,
        );
        if (sourceEnd <= sourceStart) return null;
        const pcm = await source.readFrames(
          sourceStart,
          sourceEnd - sourceStart,
        );
        if (!pcm || pcm.left.length === 0 || pcm.right.length === 0) {
          return null;
        }
        const left = new Float32Array(outCount);
        const right = new Float32Array(outCount);
        const leftLength = pcm.left.length;
        const rightLength = pcm.right.length;
        for (let i = 0; i < outCount; i++) {
          const position = (from + i) * ratio - sourceStart;
          const l0 = Math.max(0, Math.min(leftLength - 1, Math.floor(position)));
          const l1 = Math.min(leftLength - 1, l0 + 1);
          const lFrac = Math.max(0, Math.min(1, position - l0));
          left[i] = pcm.left[l0] + (pcm.left[l1] - pcm.left[l0]) * lFrac;
          const r0 = Math.max(0, Math.min(rightLength - 1, Math.floor(position)));
          const r1 = Math.min(rightLength - 1, r0 + 1);
          const rFrac = Math.max(0, Math.min(1, position - r0));
          right[i] = pcm.right[r0] + (pcm.right[r1] - pcm.right[r0]) * rFrac;
        }
        return { left, right };
      },
      dispose() {
        source.dispose?.();
      },
    };
  }

  /**
   * Open a compressed comp take at its native rate. Only the current 10 s
   * window is decoded; adjacent blocks reuse it so the render never holds the
   * full decoded take. The returned source is resampled to the session rate.
   */
  private async openCompressedCompSource(
    blob: Blob,
    sampleRate: number,
  ): Promise<CompAudioSource | null> {
    let source: Awaited<ReturnType<typeof openCompressedAudioSource>>;
    try {
      source = await openCompressedAudioSource(blob);
    } catch {
      return null;
    }
    if (!source) return null;
    const sourceRate = source.sampleRate;
    if (!(sourceRate > 0) || !(source.duration > 0)) {
      source.dispose();
      return null;
    }
    const totalFrames = Math.max(1, Math.round(source.duration * sourceRate));
    const windowFrames = Math.max(1, Math.floor(10 * sourceRate));
    const cache = new Map<
      number,
      { left: Float32Array; right: Float32Array }
    >();
    const pending = new Map<
      number,
      Promise<{ left: Float32Array; right: Float32Array } | null>
    >();
    let disposed = false;

    const loadWindow = (
      startFrame: number,
    ): Promise<{ left: Float32Array; right: Float32Array } | null> => {
      const cached = cache.get(startFrame);
      if (cached) return Promise.resolve(cached);
      const waiting = pending.get(startFrame);
      if (waiting) return waiting;
      const windowPromise = (async () => {
        try {
          const endFrame = Math.min(totalFrames, startFrame + windowFrames);
          const frameCount = Math.max(0, endFrame - startFrame);
          if (!frameCount) return null;
          const left = new Float32Array(frameCount);
          const right = new Float32Array(frameCount);
          const startSeconds = startFrame / sourceRate;
          const endSeconds = endFrame / sourceRate;
          let received = false;
          for await (const item of source.buffers(startSeconds, endSeconds)) {
            if (disposed) return null;
            const itemBuffer = item.buffer;
            if (!itemBuffer || itemBuffer.numberOfChannels <= 0) continue;
            const itemRate = itemBuffer.sampleRate || sourceRate;
            const offset = Math.round((item.timestamp - startSeconds) * itemRate);
            const sourceChannelL = itemBuffer.getChannelData(0);
            const sourceChannelR =
              itemBuffer.numberOfChannels > 1
                ? itemBuffer.getChannelData(1)
                : sourceChannelL;
            const copyStart = Math.max(0, -offset);
            const outStart = Math.max(0, offset);
            const count = Math.min(
              sourceChannelL.length - copyStart,
              frameCount - outStart,
            );
            if (count <= 0) continue;
            left.set(sourceChannelL.subarray(copyStart, copyStart + count), outStart);
            right.set(
              sourceChannelR.subarray(copyStart, copyStart + count),
              outStart,
            );
            received = true;
          }
          if (!received || disposed) return null;
          const window = { left, right };
          cache.set(startFrame, window);
          while (cache.size > 2) {
            let removed = false;
            for (const key of cache.keys()) {
              if (key !== startFrame) {
                cache.delete(key);
                removed = true;
                break;
              }
            }
            if (!removed) break;
          }
          return window;
        } catch {
          return null;
        }
      })();
      pending.set(startFrame, windowPromise);
      return windowPromise.finally(() => {
        if (pending.get(startFrame) === windowPromise) {
          pending.delete(startFrame);
        }
      });
    };

    const nativeSource: CompAudioSource = {
      length: totalFrames,
      async readFrames(start, count) {
        const from = Math.max(0, Math.floor(start));
        const to = Math.min(totalFrames, from + Math.max(0, Math.floor(count)));
        if (to <= from) {
          return { left: new Float32Array(0), right: new Float32Array(0) };
        }
        const left = new Float32Array(to - from);
        const right = new Float32Array(to - from);
        let position = from;
        while (position < to) {
          const windowStart =
            Math.floor(position / windowFrames) * windowFrames;
          const window = await loadWindow(windowStart);
          if (!window) return null;
          const copyStart = position - windowStart;
          const frames = Math.min(to - position, window.left.length - copyStart);
          if (frames <= 0) return null;
          const outStart = position - from;
          left.set(window.left.subarray(copyStart, copyStart + frames), outStart);
          right.set(window.right.subarray(copyStart, copyStart + frames), outStart);
          position += frames;
        }
        return { left, right };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        cache.clear();
        pending.clear();
        source.dispose();
      },
    };
    return this.resampleCompSource(nativeSource, sourceRate, sampleRate);
  }

  /**
   * Decode a take blob into the per-channel samples a render reads from.
   * Returns null (with a warning) when the platform cannot decode it, so
   * callers can fall back instead of writing silence into a comp.
   */
  private async decodeTake(blob: Blob): Promise<{
    left: Float32Array;
    right: Float32Array;
    duration: number;
  } | null> {
    try {
      const decoded = await this.audioEngine.ctx.decodeAudioData(
        await blob.arrayBuffer(),
      );
      const left = decoded.getChannelData(0);
      return {
        left,
        right: decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : left,
        duration: decoded.duration,
      };
    } catch (error) {
      this.logger.warn(
        "SmartRecording: could not decode the take; using the reported length.",
        error,
      );
      return null;
    }
  }

  // ── Segment comping ──────────────────────────────────────
  /** Auto-record a fresh take on every loop pass (loop-recording comp). */
  autoTakeOnLoop = signal(false);

  /** Split the active comp group's region into fixed-length segments. */
  splitCompSegments(groupId: string, segmentBars: number) {
    const segBars = Math.max(1, segmentBars);
    this.compGroups.update((groups) =>
      groups.map((g) => {
        if (g.id !== groupId) return g;
        // Segment the span the takes actually cover. `Math.min(…, 1)` used to
        // pin every segment grid to bar 1 even when the take rolled later.
        const start = g.takes.length
          ? Math.min(...g.takes.map((t) => t.regionStartBar))
          : 1;
        const end = Math.max(
          start + segBars,
          ...g.takes.map((t) => t.regionEndBar),
        );
        const segments: CompSegment[] = [];
        for (let bar = start; bar < end; bar += segBars) {
          segments.push({
            id: `${groupId}_seg_${bar}`,
            startBar: bar,
            endBar: Math.min(bar + segBars, end),
            takeId: g.selectedTakeId,
          });
        }
        return { ...g, segments };
      }),
    );
  }

  /** Assign a take to a specific comp segment (null = use group comp take). */
  setSegmentTake(groupId: string, segmentId: string, takeId: string | null) {
    this.compGroups.update((groups) =>
      groups.map((g) => {
        if (g.id !== groupId || !g.segments) return g;
        return {
          ...g,
          segments: g.segments.map((s) =>
            s.id === segmentId ? { ...s, takeId } : s,
          ),
        };
      }),
    );
  }

  /** Comp segments for a group (empty when not split yet). */
  compSegmentsForGroup(groupId: string): CompSegment[] {
    return this.compGroups().find((g) => g.id === groupId)?.segments ?? [];
  }

  /** Which take should play at a given bar (segment assignment, else comp take). */
  activeTakeForBar(groupId: string, bar: number): string | null {
    const group = this.compGroups().find((g) => g.id === groupId);
    if (!group) return null;
    const seg = group.segments?.find(
      (s) => bar >= s.startBar && bar < s.endBar,
    );
    return seg?.takeId ?? group.selectedTakeId;
  }

  setAutoTakeOnLoop(enabled: boolean) {
    this.autoTakeOnLoop.set(enabled);
  }

  /**
   * Called when the transport wraps around a loop in comp mode:
   * finalizes the current take and immediately arms the next one.
   */
  async onLoopPass(): Promise<CompTake | null> {
    if (!this.autoTakeOnLoop()) return null;
    if (this.recordingMode() !== "comp") return null;
    if (!this.isCompRecording()) {
      // First loop pass — start take 1
      await this.startCompTake();
      return null;
    }
    // No post-roll hold here: the next take starts immediately so its audio
    // stays aligned with the bar it is stamped with.
    const finished = await this.finishCompTake(false);
    if (finished) {
      // Next take arms only after the previous one landed with real audio.
      await this.startCompTake();
    }
    return finished;
  }

  // ── Auto-split silence detection ─────────────────────────

  /**
   * Analyze audio data and return split points (silence boundaries).
   * Called from the audio input pipeline.
   */
  detectSilenceBoundaries(
    samples: Float32Array,
    sampleRate: number,
  ): Array<{ startSample: number; endSample: number }> {
    if (!this.autoSplitEnabled()) return [];

    const threshold = this.autoSplitThreshold();
    const minSilenceSamples = Math.floor(
      (this.autoSplitMinSilenceMs() / 1000) * sampleRate,
    );
    const thresholdLinear = Math.pow(10, threshold / 20);

    const boundaries: Array<{ startSample: number; endSample: number }> = [];
    let inSilence = false;
    let silenceStart = 0;

    for (let i = 0; i < samples.length; i++) {
      const amp = Math.abs(samples[i]);

      if (amp < thresholdLinear) {
        if (!inSilence) {
          inSilence = true;
          silenceStart = i;
        }
      } else {
        if (inSilence && i - silenceStart >= minSilenceSamples) {
          // This is a real silence gap — mark boundary
          const prevBoundary = boundaries[boundaries.length - 1];
          if (
            !prevBoundary ||
            silenceStart - prevBoundary.endSample > sampleRate * 0.1
          ) {
            boundaries.push({
              startSample: Math.max(
                0,
                silenceStart - Math.floor(sampleRate * 0.01),
              ),
              endSample: i + Math.floor(sampleRate * 0.01),
            });
          }
        }
        inSilence = false;
      }
    }

    return boundaries;
  }

  // ── Zero-crossing crossfade engine ───────────────────────

  /**
   * Find the nearest zero-crossing sample index in the given buffer,
   * searching within a lookahead window from the target index.
   * Returns the adjusted splice index for pop-free editing.
   */
  findZeroCrossing(
    buffer: Float32Array,
    targetIndex: number,
    _sampleRate: number,
  ): number {
    if (!this.zeroCrossingEnabled()) return targetIndex;

    const lookahead = this.zeroCrossingLookahead();
    const start = Math.max(0, targetIndex - lookahead);
    const end = Math.min(buffer.length - 1, targetIndex + lookahead);

    let bestIdx = targetIndex;
    let bestDist = lookahead + 1;

    for (let i = start; i < end - 1; i++) {
      // Detect zero crossing: sign change between consecutive samples
      if (
        (buffer[i] <= 0 && buffer[i + 1] >= 0) ||
        (buffer[i] >= 0 && buffer[i + 1] <= 0)
      ) {
        // Use the closer-to-zero sample
        const idx = Math.abs(buffer[i]) < Math.abs(buffer[i + 1]) ? i : i + 1;
        const dist = Math.abs(idx - targetIndex);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      }
    }

    return bestIdx;
  }

  /**
   * Apply a zero-crossing-aligned crossfade between two audio buffers.
   * Returns a new buffer with seamless transition at the splice point.
   *
   * @param bufferA First take buffer (plays first)
   * @param bufferB Second take buffer (plays after crossfade)
   * @param spliceSample The sample index in bufferA where the transition begins
   * @param sampleRate Audio sample rate
   * @returns Crossfaded interleaved result
   */
  applyCompCrossfade(
    bufferA: Float32Array,
    bufferB: Float32Array,
    spliceSample: number,
    sampleRate: number,
  ): Float32Array {
    const crossfadeSamples = Math.floor(
      (this.crossfadeMs() / 1000) * sampleRate,
    );

    // Align splice to nearest zero-crossing for pop-free edit
    const alignedSplice = this.findZeroCrossing(
      bufferA,
      spliceSample,
      sampleRate,
    );

    // A up to the splice, then all of B. The fade is clamped to whatever room
    // the two buffers leave (a take shorter than the crossfade, a splice close
    // to A's end); the output length and B's remainder must follow that clamped
    // length, or the tail of B is written past the end of the result and lost.
    const fadeStart = alignedSplice;
    const fadeEnd = Math.min(
      alignedSplice + crossfadeSamples,
      bufferA.length,
      bufferB.length + alignedSplice,
    );
    const fadeLength = Math.max(0, fadeEnd - fadeStart);

    const result = new Float32Array(alignedSplice + bufferB.length);

    // Copy bufferA up to the splice point
    for (let i = 0; i < alignedSplice; i++) {
      result[i] = bufferA[i];
    }

    // Crossfade region: equal-power fade A out, B in
    for (let i = 0; i < fadeLength; i++) {
      const t = i / Math.max(1, fadeLength);
      // Equal-power crossfade (constant power throughout transition)
      const gainA = Math.cos((t * Math.PI) / 2);
      const gainB = Math.sin((t * Math.PI) / 2);

      const sampleA =
        fadeStart + i < bufferA.length ? bufferA[fadeStart + i] : 0;
      const sampleB = i < bufferB.length ? bufferB[i] : 0;

      result[alignedSplice + i] = sampleA * gainA + sampleB * gainB;
    }

    // Copy the rest of bufferB contiguously after the (possibly short) fade.
    for (let i = Math.max(fadeLength, 0); i < bufferB.length; i++) {
      result[alignedSplice + i] = bufferB[i];
    }

    this.logger.info(
      `SmartRecording: Crossfade applied (${crossfadeSamples} samples, ` +
        `splice at zero-crossing offset ${alignedSplice - spliceSample})`,
    );

    return result;
  }

  /**
   * Compile all selected takes in a comp group into a single
   * crossfaded buffer using zero-crossing-aligned transitions.
   *
   * @param buffers Map of takeId → mono audio buffer
   * @param sampleRate Audio sample rate
   * @returns Interleaved crossfaded result
   */
  compileComp(
    buffers: Map<string, Float32Array>,
    sampleRate: number,
  ): Float32Array | null {
    const group = this.activeCompGroup();
    if (!group || group.takes.length === 0) return null;

    const nonMuted = group.takes.filter((t) => !t.isMuted);
    if (nonMuted.length === 0) return null;

    // If only one take, return it directly
    if (nonMuted.length === 1) {
      return buffers.get(nonMuted[0].id) ?? null;
    }

    // Crossfade consecutive takes
    let current = buffers.get(nonMuted[0].id);
    if (!current) return null;

    for (let i = 1; i < nonMuted.length; i++) {
      const next = buffers.get(nonMuted[i].id);
      if (!next) continue;

      // Crossfade at the boundary where current ends
      current = this.applyCompCrossfade(
        current,
        next,
        current.length - Math.floor((this.crossfadeMs() / 1000) * sampleRate),
        sampleRate,
      );
    }

    return current;
  }

  /**
   * Render the group's comp into one downloadable WAV.
   *
   * Each assigned segment is filled from the take that plays it, and every join
   * is an equal-power crossfade wherever the takes carry material for one —
   * which is what "Export Comp" needs to bounce bar-by-bar comping instead of
   * one take. The overlap is built from whatever material the takes actually
   * carry at the join, in this order:
   *   1. the outgoing take's post-roll past its segment (it keeps playing while
   *      the incoming take fades up in place),
   *   2. the incoming take's pre-roll before its segment (it fades up early),
   *   3. a fade-out/fade-in pair in place, when neither side has any,
   *   4. a plain splice into the incoming take at full level when that take is
   *      shorter than its own segment — it has no frames to spare for a fade,
   *      so nothing of it is swallowed and the rest of the segment stays silent.
   * The incoming take's content always lands on its own bar either way.
   *
   * @returns null when the group has no audible take or nothing to decode.
   */
  async renderCompAssembly(groupId?: string): Promise<Blob | null> {
    const group = groupId
      ? this.compGroups().find((g) => g.id === groupId)
      : this.activeCompGroup();
    if (!group) return null;

    const audible = group.takes.filter((t) => !t.isMuted);
    if (audible.length === 0) return null;

    const plan = this.compPlanFor(group, audible);
    if (plan.length === 0) return null;

    const sampleRate = this.audioEngine.ctx.sampleRate;

    // Bar positions in frames, following the song meter (and tempo map) at
    // each bar. A 3/4 or 6/8 bar is shorter than four quarter notes, so one
    // fixed frames-per-bar value would stretch the comp.
    const barFrames = new Map<number, number>();
    const framesPerBarAt = (bar: number): number => {
      const key = Math.max(0, Math.floor(bar));
      let frames = barFrames.get(key);
      if (frames === undefined) {
        frames = this.framesPerBarAt(key, sampleRate);
        barFrames.set(key, frames);
      }
      return frames;
    };
    /** Frames before a 1-based bar; a fraction stays inside that bar. */
    const framesAtBar = (bar: number): number => {
      const whole = Math.max(0, Math.floor(bar));
      const fraction = Math.max(0, bar - whole);
      let frames = 0;
      for (let index = 0; index < whole - 1; index++) {
        frames += framesPerBarAt(index);
      }
      if (whole > 0 && fraction > 0) {
        frames += fraction * framesPerBarAt(whole - 1);
      }
      return frames;
    };

    // The render spans exactly what the plan plays: an unsplit group renders
    // its comp take over that take's own region, a split group over the
    // segments' span.
    const spanStartBar = Math.min(...plan.map((s) => s.startBar));
    const spanEndBar = Math.max(...plan.map((s) => s.endBar));
    const totalFrames = Math.max(
      1,
      Math.round(framesAtBar(spanEndBar) - framesAtBar(spanStartBar)),
    );

    const spans = plan.map((span) => ({
      span,
      start: Math.max(
        0,
        Math.round(framesAtBar(span.startBar) - framesAtBar(spanStartBar)),
      ),
      end: Math.min(
        totalFrames,
        Math.round(framesAtBar(span.endBar) - framesAtBar(spanStartBar)),
      ),
    }));

    // One fade length for every join, clamped to half the shortest segment so a
    // narrow segment never fades over its own content.
    const shortest = Math.max(
      1,
      Math.min(...spans.map((s) => s.end - s.start)),
    );
    const fade = Math.max(
      1,
      Math.min(
        Math.floor((this.crossfadeMs() / 1000) * sampleRate),
        Math.floor(shortest / 2),
      ),
    );

    // Open each take once: a comp often reuses one take across segments, and
    // the join decision needs to know how much audio a take holds past the
    // segment it plays. Matching-rate WAV takes stay on disk and are read in
    // bounded slices during the render; other blobs fall back to one decode.
    const sources = new Map<string, CompAudioSource>();
    for (const span of plan) {
      if (!span.takeId || sources.has(span.takeId)) continue;
      const take = audible.find((t) => t.id === span.takeId);
      if (!take?.blob) continue;
      const source = await this.openCompSource(take.blob, sampleRate);
      if (source) sources.set(take.id, source);
    }
    if (sources.size === 0) return null;

    // Resolve the playable segments: where each one starts inside its take, how
    // much of its bar range that take really holds, and how much it keeps
    // rolling past the segment (its post-roll).
    const segments: Array<{
      source: CompAudioSource;
      base: number;
      start: number;
      end: number;
      playableOutStart: number;
      playableOutEnd: number;
      postRoll: number;
      coversSegment: boolean;
    }> = [];
    for (const { span, start, end } of spans) {
      if (end <= start || !span.takeId) continue;
      const take = audible.find((t) => t.id === span.takeId);
      const source = take ? sources.get(take.id) : undefined;
      if (!take || !source) continue;

      // Where the segment's first frame comes from inside the take.
      const base = Math.round(
        framesAtBar(span.startBar) - framesAtBar(take.regionStartBar),
      );
      // A take can be shorter than the segment it plays, or start after that
      // segment does. Only the frames it actually holds are written: the rest
      // of the segment stays silent instead of the render loop reading past the
      // buffer or leaving the tail of the comp under-filled.
      const sourceLength = source.length;
      const srcRangeStart = Math.max(0, base);
      const srcRangeEnd = Math.min(sourceLength, base + (end - start));
      if (srcRangeEnd <= srcRangeStart) continue;
      segments.push({
        source,
        base,
        start,
        end,
        playableOutStart: start + (srcRangeStart - base),
        playableOutEnd: start + (srcRangeEnd - base),
        postRoll: sourceLength - (base + (end - start)),
        coversSegment: base >= 0 && srcRangeEnd - srcRangeStart >= end - start,
      });
    }
    if (segments.length === 0) {
      for (const source of sources.values()) source.dispose?.();
      return null;
    }

    // Pick the join strategy between each pair from the material the two takes
    // really carry at the boundary:
    //   post   - the outgoing take keeps rolling while the incoming fades up in
    //            place (needs post-roll on the outgoing and an incoming take
    //            that covers its own segment, so the fade-in costs it nothing),
    //   pre    - the incoming take fades up early from its own pre-roll,
    //   none   - neither side has material, so both fade in place,
    //   splice - the incoming take is shorter than its segment and cannot spare
    //            frames for a fade, so it is dropped in at full level.
    const joins = segments.map((segment, index) => {
      if (index === segments.length - 1) return "last" as const;
      const incoming = segments[index + 1];
      if (segment.postRoll >= fade) {
        return incoming.coversSegment ? ("post" as const) : ("splice" as const);
      }
      return incoming.base >= fade ? ("pre" as const) : ("none" as const);
    });

    // Precompute each segment's gain envelope, then fill the comp in bounded
    // output blocks and stream each block to the WAV writer. Only one output
    // block is in memory at a time.
    const renderChunkFrames = 65536;
    const renderSegments = segments.map((segment, index) => {
      const { source, base, start, end, playableOutStart, playableOutEnd } =
        segment;
      const join = joins[index];
      const incoming = index > 0 ? joins[index - 1] : null;

      // A take fades up early only when the previous join handed it a pre-roll;
      // a take spliced in at full level never fades.
      const preRoll = incoming === "pre";
      const headFade = preRoll ? fade : 0;
      const inPlace =
        incoming !== null && !preRoll && incoming !== "splice" ? fade : 0;
      const extendTail = join === "post" ? fade : 0;
      // A post-roll join fades out past the boundary; the others fade out before
      // it (and must not double up with the extension).
      const tailFade = join === "pre" || join === "none" ? fade : 0;
      // Write only the frames this take holds: a take shorter than its segment
      // leaves the rest of that segment silent rather than reading past the end
      // of its buffer.
      const writeStart = Math.max(0, playableOutStart - headFade);
      const writeEnd = Math.min(totalFrames, playableOutEnd + extendTail);
      return {
        source,
        base,
        start,
        end,
        headFade,
        inPlace,
        extendTail,
        tailFade,
        writeStart,
        writeEnd,
        failed: false,
      };
    });

    const writer = new WavStreamWriter({ channelCount: 2, sampleRate });
    for (
      let blockStart = 0;
      blockStart < totalFrames;
      blockStart += renderChunkFrames
    ) {
      const blockFrames = Math.min(renderChunkFrames, totalFrames - blockStart);
      const blockEnd = blockStart + blockFrames;
      const left = new Float32Array(blockFrames);
      const right = new Float32Array(blockFrames);

      for (const segment of renderSegments) {
        if (segment.failed) continue;
        const {
          source,
          base,
          start,
          end,
          headFade,
          inPlace,
          extendTail,
          tailFade,
          writeStart,
          writeEnd,
        } = segment;
        const overlapStart = Math.max(blockStart, writeStart);
        const overlapEnd = Math.min(blockEnd, writeEnd);
        if (overlapEnd <= overlapStart) continue;

        const readStart = Math.max(0, base + (overlapStart - start));
        const readEnd = Math.min(
          source.length,
          base + (overlapEnd - start),
        );
        if (readEnd <= readStart) continue;
        const pcm = await source.readFrames(readStart, readEnd - readStart);
        if (!pcm) {
          this.logger.warn(
            "SmartRecording: could not read comp take frames; leaving them silent.",
          );
          segment.failed = true;
          continue;
        }

        for (let i = overlapStart; i < overlapEnd; i++) {
          const readIndex = base + (i - start);
          if (readIndex < 0 || readIndex >= source.length) continue;

          let gain = 1;
          if (headFade > 0 && i < start) {
            gain = Math.sin(
              ((i - (start - headFade)) / headFade) * (Math.PI / 2),
            );
          } else if (inPlace > 0 && i < start + inPlace) {
            gain = Math.sin(((i - start) / inPlace) * (Math.PI / 2));
          } else if (extendTail > 0 && i >= end) {
            gain = Math.cos(((i - end) / extendTail) * (Math.PI / 2));
          } else if (tailFade > 0 && i >= end - tailFade) {
            gain = Math.cos(((i - (end - tailFade)) / tailFade) * (Math.PI / 2));
          }

          const sourceIndex = readIndex - readStart;
          const outIndex = i - blockStart;
          left[outIndex] += pcm.left[sourceIndex] * gain;
          right[outIndex] += pcm.right[sourceIndex] * gain;
        }
      }

      writer.push([[left], [right]]);
    }

    const { blob } = writer.end();
    for (const source of sources.values()) source.dispose?.();
    this.logger.info(
      `SmartRecording: rendered comp "${group.sectionLabel}" from ${plan.length} segment${
        plan.length === 1 ? "" : "s"
      } (${(totalFrames / sampleRate).toFixed(2)}s).`,
    );
    return blob;
  }

  /**
   * What to render, in bar order: the group's per-segment assignments when it
   * has them, otherwise one span across the takes' region using the comp take.
   */
  private compPlanFor(
    group: CompGroup,
    audible: CompTake[],
  ): Array<{ startBar: number; endBar: number; takeId: string | null }> {
    const segments = group.segments;
    if (segments && segments.length > 0) {
      return segments
        .map((s) => ({
          startBar: s.startBar,
          endBar: s.endBar,
          takeId: s.takeId ?? group.selectedTakeId,
        }))
        .filter((s) => s.endBar > s.startBar)
        .sort((a, b) => a.startBar - b.startBar);
    }

    // Unsplit: the comp *is* the selected take, so render that take over its
    // own recorded region.
    const take =
      audible.find((t) => t.id === group.selectedTakeId) ??
      audible[audible.length - 1];
    return [
      {
        startBar: take.regionStartBar,
        endBar: take.regionEndBar,
        takeId: take.id,
      },
    ];
  }

  // ── Utility ───────────────────────────────────────────────

  /** Join worklet chunks into one channel, padding a short companion channel. */
  private joinChunks(chunks: Float32Array[], minimumLength = 0): Float32Array {
    const length = Math.max(
      minimumLength,
      chunks.reduce((total, chunk) => total + chunk.length, 0),
    );
    const result = new Float32Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      const writable = Math.min(chunk.length, result.length - offset);
      if (writable <= 0) break;
      result.set(chunk.subarray(0, writable), offset);
      offset += writable;
    }
    return result;
  }

  /**
   * Peak level of a captured channel in dBFS, floored at -60. Delegates the
   * mapping to the encoder so a take measured from buffers and a take measured
   * during the encode report the same number.
   */
  private peakDbOf(samples: Float32Array): number {
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const abs = Math.abs(samples[i]);
      if (abs > peak) peak = abs;
    }
    return peakDbFs(peak);
  }
}
