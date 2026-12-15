import { Injectable, effect, signal, inject } from "@angular/core";
import {
  AudioEngineService,
  type VoiceControlPoint,
} from "../services/audio-engine.service";
import { PluginStoreService } from "../services/plugin-store.service";
import { AutomationLaneGuardService } from "../services/automation-lane-guard.service";
import { VcaBusService } from "./vca-bus.service";
import { bezierInterpolate, BezierPresets } from "./automation/bezier-utils";
import { saveJson } from '../services/guarded-storage';

export interface AutomationPoint {
  time: number;
  value: number;
  /** Bezier control handles (only used when interpolation is 'bezier') */
  bezierHandles?: {
    cpIn: { t: number; value: number };
    cpOut: { t: number; value: number };
  };
}

export type AutomationInterpolation = "linear" | "step" | "smooth" | "bezier";
export type AutomationWriteMode = "touch" | "latch";

export interface AutomationTarget {
  trackId: string;
  parameter: string; // e.g., 'volume', 'pan', 'cutoff'
  min?: number;
  max?: number;
}

export interface AutomationLane {
  id: string;
  target: AutomationTarget;
  points: AutomationPoint[];
  enabled: boolean;
  interpolation: AutomationInterpolation;
  /** Additional scalar applied to macro bias for this lane. Typical range: 0..1. */
  modulationDepth: number;
  macroId?: string;
}

export type ModulationType = "lfo" | "envelope-follower";

export interface ModulationSource {
  id: string;
  type: ModulationType;
  enabled: boolean;
  amount: number;
  rateHz?: number;
  phaseOffset?: number;
  attack?: number;
  release?: number;
  mappedLaneIds: string[];
}

export interface PerformanceMacro {
  id: string;
  name: string;
  value: number;
  mappings: Array<{
    laneId: string;
    depth: number;
  }>;
}

@Injectable({
  providedIn: "root",
})
export class AutomationService {
  private readonly engine = inject(AudioEngineService);
  private readonly pluginStore = inject(PluginStoreService, { optional: true });
  private readonly vcaBuses = inject(VcaBusService, { optional: true });
  private readonly laneGuard = inject(AutomationLaneGuardService);
  private idCounter = 0;

  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}-${Date.now().toString(36)}-${this.idCounter.toString(36)}`;
  }

  /** Registered by MusicManagerService so disabled lanes can restore live values. */
  registerTrackFallbackHandler(
    handler: (trackId: string, parameter: string) => void,
  ): void {
    this.trackFallbackHandler = handler;
  }

  private isActiveLane(lane: AutomationLane): boolean {
    return lane.enabled && lane.points.length > 0;
  }

  private laneKey(targetId: string, parameter: string): string {
    // Plugin params are shared across tracks; VCA and aux ignores the
    // parameter name and drives the whole target.
    if (parameter.startsWith("plugin:")) return parameter;
    if (targetId.startsWith("vca:") || targetId.startsWith("aux:")) {
      return targetId;
    }
    const canonical =
      targetId === "master"
        ? parameter === "gain"
          ? "volume"
          : parameter
        : parameter === "volume"
          ? "gain"
          : parameter === "reverb"
            ? "sendA"
            : parameter;
    return `${targetId}\u0000${canonical}`;
  }

  /** Restore the stored fallback for lanes that are active before but not now. */
  private restoreInactiveLanes(before: readonly AutomationLane[]): void {
    const activeKeys = new Set(
      this.lanes()
        .filter((lane) => this.isActiveLane(lane))
        .map((lane) => this.laneKey(lane.target.trackId, lane.target.parameter)),
    );
    const restored = new Set<string>();
    for (const lane of before) {
      if (!this.isActiveLane(lane)) continue;
      const { trackId, parameter } = lane.target;
      const key = this.laneKey(trackId, parameter);
      if (activeKeys.has(key) || restored.has(key)) continue;
      restored.add(key);
      if (parameter.startsWith("plugin:")) {
        this.restorePluginFallback(parameter);
      } else if (trackId.startsWith("vca:")) {
        this.restoreVcaFallback(trackId.slice(4));
      } else if (trackId === "master" || trackId.startsWith("aux:")) {
        this.engine.restoreAutomationFallback(trackId, parameter);
      } else {
        this.trackFallbackHandler?.(trackId, parameter);
      }
    }
  }

  private restorePluginFallback(parameter: string): void {
    const [, pluginId, paramId] = parameter.split(":");
    if (pluginId && paramId) {
      this.pluginStore?.restoreParamFallback(pluginId, paramId);
    }
  }

  private restoreVcaFallback(busId: string): void {
    if (!this.vcaBuses) return;
    const bus = this.vcaBuses.buses().find((candidate) => candidate.id === busId);
    if (!bus) return;
    const level = bus.muted ? 0 : Math.max(0, Math.min(1.5, bus.faderValue));
    for (const assignedTrackId of this.vcaBuses.trackIdsForBus(busId)) {
      this.engine.setVcaMultiplier(assignedTrackId, level);
    }
  }

  lanes = signal<AutomationLane[]>([]);
  modulationSources = signal<ModulationSource[]>([]);
  macros = signal<PerformanceMacro[]>([]);

  /**
   * Automation write. Armed from the arrangement's AUTO button: while it is on
   * and the transport runs, fader and pan moves are captured as keyframes.
   */
  writeEnabled = signal(false);
  /** Touch writes only while the control moves; latch holds the last value. */
  writeMode = signal<AutomationWriteMode>("touch");
  /** 0..1 smoothing coefficient used by VCA / plugin knob writes. */
  writeSmoothing = signal(0.35);
  private readonly writePrefsKey = "smuve.automation.write-prefs";

  /** Last step the curves were evaluated at (the transport repeats steps). */
  private lastAutomationStep = -1;
  /** Last captured value per lane, used by latch mode and write smoothing. */
  private readonly heldWrites = new Map<
    string,
    { trackId: string; parameter: string; value: number }
  >();
  /** Restores a stored channel fallback when its lane stops owning the value. */
  private trackFallbackHandler: ((trackId: string, parameter: string) => void) | null = null;

  constructor() {
    this.laneGuard.registerSource(() => this.lanes());
    this.restoreWritePreferences();
    effect(() => {
      const mode = this.writeMode();
      const smoothing = this.writeSmoothing();
      if (typeof localStorage === "undefined") return;
      saveJson(this.writePrefsKey, { mode, smoothing }, 'localStorage');
    });
    /**
     * Read the curves while the song plays.
     *
     * The lanes, their curves, macros, modulation and the engine bridge all
     * existed, but nothing ever drove them from the transport —
     * `applyAutomation` was only reached by its own spec, so automation was a
     * drawing studio rather than playback. Following the engine's visual step
     * keeps this on the audio clock's schedule (and, in pattern mode, loops the
     * automation with the pattern, the way a DAW does).
     */
    effect(() => {
      const step = this.transportStep();
      if (step === null) {
        this.lastAutomationStep = -1;
        this.heldWrites.clear();
        return;
      }
      if (step === this.lastAutomationStep) return;
      // First step after stop: snap width to the lane before sound starts
      // instead of gliding away from the static control value.
      const immediate = this.lastAutomationStep === -1;
      this.lastAutomationStep = step;
      if (this.lanes().length === 0) return;
      this.applyAutomation(this.timeAtStep(step), this.stepDurationSeconds(), immediate);
      this.extendLatchedWrites(step);
    });
  }

  /** Seconds per 16th-note step at the current tempo. */
  private stepDurationSeconds(): number {
    const bpm = this.currentTempo();
    return 60 / bpm / 4;
  }

  /** Song position in seconds for a step, following the engine tempo map. */
  timeAtStep(step: number): number {
    const safeStep = Math.max(0, step);
    const secondsBetween = (this.engine as any).secondsBetweenSteps;
    if (typeof secondsBetween === "function") {
      const seconds = secondsBetween.call(this.engine, 0, safeStep);
      if (typeof seconds === "number" && Number.isFinite(seconds)) {
        return seconds;
      }
    }
    return safeStep * this.stepDurationSeconds();
  }

  private currentTempo(): number {
    const tempo = (this.engine as any).tempo;
    const bpm = typeof tempo === "function" ? tempo() : 120;
    return Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  }

  /**
   * The transport step, or null when nothing is running. Guarded because
   * AutomationService is also reached from non-transport hosts (project
   * import/export, tests) that have no playback state.
   */
  private transportStep(): number | null {
    const isPlaying = (this.engine as any).isPlaying;
    const visualStep = (this.engine as any).visualStep;
    if (typeof isPlaying !== "function" || typeof visualStep !== "function") {
      return null;
    }
    if (!isPlaying()) return null;
    const step = visualStep();
    return Number.isFinite(step) ? step : null;
  }

  /**
   * Write a keyframe at the current transport position. Returns true when one
   * was captured. Only records while write is armed *and* the transport runs:
   * moving a fader while stopped is a mix decision, not automation.
   */
  captureWrite(
    trackId: string,
    parameter: string,
    value: number,
    options?: {
      interpolation?: AutomationInterpolation;
      min?: number;
      max?: number;
      /** 0..1 coefficient for touch-write smoothing; 0 disables it. */
      smoothing?: number;
    },
  ): boolean {
    if (!this.writeEnabled()) return false;
    const step = this.transportStep();
    if (step === null || !Number.isFinite(value)) return false;

    const key = `${trackId}\u0000${parameter}`;
    const previous = this.heldWrites.get(key);
    const smoothing = Math.max(0, Math.min(1, options?.smoothing ?? 0));
    const smoothed = previous && smoothing > 0
      ? previous.value + (value - previous.value) * smoothing
      : value;

    // Range must be supplied on the first write; otherwise a -60 dB threshold
    // would create a 0..1 lane and clamp the captured value.
    const lane = this.ensureLane(trackId, parameter, options);
    const time = this.timeAtStep(step);
    const min = lane.target.min ?? -Infinity;
    const max = lane.target.max ?? Infinity;
    const clamped = Math.min(max, Math.max(min, smoothed));
    // One keyframe per step: a drag emits dozens of moves, and baking every
    // one would leave a staircase of near-identical points in the lane.
    const points = lane.points.filter(
      (point) => Math.abs(point.time - time) > 0.001,
    );
    points.push({ time, value: clamped });
    this.setPoints(lane.id, points);
    this.heldWrites.set(key, { trackId, parameter, value: clamped });
    return true;
  }

  /** Latch keeps writing the last touched value on every transport step. */
  private extendLatchedWrites(step: number): void {
    if (!this.writeEnabled() || this.writeMode() !== "latch") return;
    if (this.heldWrites.size === 0) return;
    const time = this.timeAtStep(step);
    for (const held of this.heldWrites.values()) {
      const lane = this.ensureLane(held.trackId, held.parameter);
      const points = lane.points.filter(
        (point) => Math.abs(point.time - time) > 0.001,
      );
      points.push({ time, value: held.value });
      this.setPoints(lane.id, points);
    }
  }

  addLane(
    trackId: string,
    parameter: string,
    options?: {
      interpolation?: AutomationInterpolation;
      min?: number;
      max?: number;
      modulationDepth?: number;
      macroId?: string;
    },
  ) {
    const lane: AutomationLane = {
      id: this.nextId("auto-lane"),
      target: {
        trackId,
        parameter,
        min: options?.min,
        max: options?.max,
      },
      points: [],
      enabled: true,
      interpolation: options?.interpolation ?? "linear",
      modulationDepth: options?.modulationDepth ?? 0,
      macroId: options?.macroId,
    };
    this.lanes.update((lanes) => [...lanes, lane]);
    return lane;
  }

  /**
   * Find an existing lane for (trackId, parameter) or create it lazily.
   * Used by CC automation recording so repeated keyframes land on the same lane.
   */
  ensureLane(
    trackId: string,
    parameter: string,
    options?: {
      interpolation?: AutomationInterpolation;
      min?: number;
      max?: number;
      modulationDepth?: number;
      macroId?: string;
    },
  ): AutomationLane {
    const existing = this.lanes().find(
      (lane) =>
        lane.target.trackId === trackId && lane.target.parameter === parameter,
    );
    if (existing) return existing;
    return this.addLane(trackId, parameter, options);
  }

  removeLane(laneId: string) {
    const before = this.lanes();
    this.lanes.update((lanes) => lanes.filter((lane) => lane.id !== laneId));
    this.restoreInactiveLanes(before);
    this.modulationSources.update((sources) =>
      sources.map((source) => ({
        ...source,
        mappedLaneIds: source.mappedLaneIds.filter((id) => id !== laneId),
      })),
    );
    this.macros.update((macros) =>
      macros.map((macro) => ({
        ...macro,
        mappings: macro.mappings.filter((mapping) => mapping.laneId !== laneId),
      })),
    );
  }

  /** Arm/disarm automation write (the arrangement's AUTO button). */
  setWriteEnabled(enabled: boolean) {
    this.writeEnabled.set(!!enabled);
    if (!enabled) this.heldWrites.clear();
  }

  setWriteMode(mode: AutomationWriteMode) {
    this.writeMode.set(mode);
    if (mode === "touch") this.heldWrites.clear();
  }

  setWriteSmoothing(value: number) {
    if (!Number.isFinite(value)) return;
    this.writeSmoothing.set(Math.max(0, Math.min(0.95, value)));
  }

  private restoreWritePreferences(): void {
    if (typeof localStorage === "undefined") return;
    try {
      const raw = localStorage.getItem(this.writePrefsKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { mode?: unknown; smoothing?: unknown };
      if (parsed.mode === "touch" || parsed.mode === "latch") {
        this.writeMode.set(parsed.mode);
      }
      if (typeof parsed.smoothing === "number" && Number.isFinite(parsed.smoothing)) {
        this.setWriteSmoothing(parsed.smoothing);
      }
    } catch {
      // Corrupt preferences are ignored; defaults remain usable.
    }
  }

  setLaneEnabled(laneId: string, enabled: boolean) {
    const before = this.lanes();
    this.lanes.update((lanes) =>
      lanes.map((lane) => (lane.id === laneId ? { ...lane, enabled } : lane)),
    );
    this.restoreInactiveLanes(before);
  }

  setLaneInterpolation(laneId: string, interpolation: AutomationInterpolation) {
    this.lanes.update((lanes) =>
      lanes.map((lane) =>
        lane.id === laneId ? { ...lane, interpolation } : lane,
      ),
    );
  }

  addPoint(laneId: string, time: number, value: number) {
    this.lanes.update((lanes) => {
      const lane = lanes.find((l) => l.id === laneId);
      if (lane) {
        lane.points.push({ time, value });
        lane.points.sort((a, b) => a.time - b.time);
      }
      return [...lanes];
    });
  }

  removePoint(laneId: string, pointIndex: number) {
    // The update below mutates the lane's point list in place, so keep a
    // snapshot of the active lanes before it runs.
    const before = this.lanes().map((lane) => ({
      ...lane,
      points: [...lane.points],
    }));
    this.lanes.update((lanes) => {
      const lane = lanes.find((l) => l.id === laneId);
      if (lane) {
        lane.points.splice(pointIndex, 1);
      }
      return [...lanes];
    });
    this.restoreInactiveLanes(before);
  }

  /** Replace the full point list of a lane (used for undo/redo snapshots). */
  setPoints(laneId: string, points: AutomationPoint[]) {
    const before = this.lanes();
    this.lanes.update((lanes) =>
      lanes.map((lane) =>
        lane.id === laneId
          ? {
              ...lane,
              points: [...points].sort((a, b) => a.time - b.time),
            }
          : lane,
      ),
    );
    this.restoreInactiveLanes(before);
  }

  /**
   * Move a keyframe in one update (drag edits). Re-sorts the lane and returns
   * the point's new index so the caller can keep dragging it after crossings.
   */
  movePoint(
    laneId: string,
    pointIndex: number,
    time: number,
    value: number,
  ): number {
    let newIndex = -1;
    this.lanes.update((lanes) =>
      lanes.map((lane) => {
        if (lane.id !== laneId) return lane;
        const existing = lane.points[pointIndex];
        if (!existing) return lane;
        const moved = { ...existing, time, value };
        const points = lane.points.filter((_, index) => index !== pointIndex);
        points.push(moved);
        points.sort((a, b) => a.time - b.time);
        newIndex = points.indexOf(moved);
        return { ...lane, points };
      }),
    );
    return newIndex;
  }

  updatePoint(
    laneId: string,
    pointIndex: number,
    patch: Partial<AutomationPoint>,
  ) {
    this.lanes.update((lanes) => {
      const lane = lanes.find((l) => l.id === laneId);
      if (lane && lane.points[pointIndex]) {
        lane.points[pointIndex] = { ...lane.points[pointIndex], ...patch };
        lane.points.sort((a, b) => a.time - b.time);
      }
      return [...lanes];
    });
  }

  getValueAtTime(laneId: string, time: number, macroBias = 0): number | null {
    const lane = this.lanes().find((l) => l.id === laneId);
    if (!lane || lane.points.length === 0) return null;

    const points = lane.points;
    let base: number | null = null;
    if (time <= points[0].time) {
      base = points[0].value;
    } else if (time >= points[points.length - 1].time) {
      base = points[points.length - 1].value;
    } else {
      for (let i = 0; i < points.length - 1; i++) {
        if (time >= points[i].time && time < points[i + 1].time) {
          const ratio =
            (time - points[i].time) / (points[i + 1].time - points[i].time);
          base = this.interpolate(
            points[i].value,
            points[i + 1].value,
            ratio,
            lane.interpolation,
            points[i].time,
            points[i + 1].time,
            points[i].bezierHandles,
          );
          break;
        }
      }
    }

    if (base === null) return null;
    const modulation = this.getModulationContribution(lane, time);
    let value = base + modulation + macroBias * lane.modulationDepth;
    if (typeof lane.target.min === "number") {
      value = Math.max(lane.target.min, value);
    }
    if (typeof lane.target.max === "number") {
      value = Math.min(lane.target.max, value);
    }
    return value;
  }

  /**
   * Read a lane as the transport would have applied it at `time`, including
   * its macro bias and modulation. Used by the offline bounce, which has no
   * transport steps to hang automation off: it samples the same curve the
   * playback engine would have evaluated there.
   */
  sampleLane(laneId: string, time: number): number | null {
    const lane = this.lanes().find((l) => l.id === laneId);
    if (!lane) return null;
    return this.getValueAtTime(laneId, time, this.getMacroBiasForLane(lane));
  }

  /**
   * Sample the track's MIDI CC lanes into the curve a voice consumes.
   *
   * The piano roll stores CC1/10/11/74 and pitch bend as `cc_*` automation
   * lanes. Before this, those curves were drawn, persisted and displayed but
   * no audio path read them. The voice builder receives this curve and
   * schedules the values across the note, so both live playback and the
   * offline bounce follow the same controller movement.
   */
  sampleCcCurve(
    trackId: string,
    startStep: number,
    endStep: number,
    stepSeconds: number,
  ): VoiceControlPoint[] {
    const definitions: Array<{
      key: keyof Omit<VoiceControlPoint, "at">;
      parameter: string;
      map: (value: number) => number;
    }> = [
      {
        key: "modulation",
        parameter: "cc_modulation",
        map: (value) => Math.max(0, Math.min(1, value / 127)),
      },
      {
        key: "expression",
        parameter: "cc_expression",
        map: (value) => Math.max(0, Math.min(1, value / 127)),
      },
      {
        key: "pan",
        parameter: "cc_pan",
        map: (value) => Math.max(-1, Math.min(1, (value / 127) * 2 - 1)),
      },
      {
        key: "cutoff",
        parameter: "cc_cutoff",
        // CC74 is a 0..127 sweep; map it logarithmically onto the audible
        // band so the middle of the lane is not bunched at the top.
        map: (value) => 20 * Math.pow(1000, Math.max(0, Math.min(127, value)) / 127),
      },
      {
        key: "pitchBend",
        parameter: "cc_pitchbend",
        map: (value) => Math.max(-1, Math.min(1, (value / 127) * 2 - 1)),
      },
    ];

    const active = definitions.flatMap((definition) => {
      const lane = this.lanes().find(
        (candidate) =>
          candidate.enabled &&
          candidate.target.trackId === trackId &&
          candidate.target.parameter === definition.parameter,
      );
      return lane ? [{ ...definition, lane }] : [];
    });
    if (active.length === 0) return [];

    // CC keyframes are written in transport-step units by the piano roll
    // (`recordCcKeyframe` stores the playhead step). Sample in that same
    // domain, then convert each point's offset to seconds for the voice.
    const start = Math.max(0, Number.isFinite(startStep) ? startStep : 0);
    const end = Math.max(start, Number.isFinite(endStep) ? endStep : start);
    const secondsPerStep = Number.isFinite(stepSeconds) && stepSeconds > 0
      ? stepSeconds
      : 0.125;
    const times = new Set<number>([start, end]);
    for (const definition of active) {
      for (const point of definition.lane.points) {
        if (point.time > start && point.time < end) times.add(point.time);
      }
    }
    // Half-step resolution: enough for a smooth sweep without one point per
    // audio frame for every sustained note.
    for (let time = start; time < end; time += 0.5) {
      times.add(Math.round(time * 1000) / 1000);
    }

    return [...times]
      .sort((a, b) => a - b)
      .map((time) => {
        const point: VoiceControlPoint = { at: (time - start) * secondsPerStep };
        for (const definition of active) {
          const value = this.sampleLane(definition.lane.id, time);
          if (value !== null && Number.isFinite(value)) {
            point[definition.key] = definition.map(value);
          }
        }
        return point;
      });
  }

  private interpolate(
    start: number,
    end: number,
    ratio: number,
    interpolation: AutomationInterpolation,
    startTime?: number,
    endTime?: number,
    bezierHandles?: AutomationPoint["bezierHandles"],
  ): number {
    if (interpolation === "step") {
      return start;
    }
    if (
      interpolation === "bezier" &&
      startTime !== undefined &&
      endTime !== undefined
    ) {
      return bezierInterpolate(
        startTime,
        start,
        endTime,
        end,
        ratio,
        bezierHandles ?? BezierPresets.easeInOut,
      );
    }
    if (interpolation === "smooth") {
      const t = ratio * ratio * (3 - 2 * ratio);
      return start + t * (end - start);
    }
    return start + ratio * (end - start);
  }

  createModulationSource(
    type: ModulationType,
    config?: Partial<ModulationSource>,
  ): ModulationSource {
    const source: ModulationSource = {
      id: this.nextId("auto-mod"),
      type,
      enabled: true,
      amount: config?.amount ?? 0.25,
      rateHz: config?.rateHz ?? 1,
      phaseOffset: config?.phaseOffset ?? 0,
      attack: config?.attack ?? 0.01,
      release: config?.release ?? 0.2,
      mappedLaneIds: config?.mappedLaneIds ?? [],
    };
    this.modulationSources.update((sources) => [...sources, source]);
    return source;
  }

  mapModulationToLane(sourceId: string, laneId: string) {
    this.modulationSources.update((sources) =>
      sources.map((source) =>
        source.id !== sourceId || source.mappedLaneIds.includes(laneId)
          ? source
          : { ...source, mappedLaneIds: [...source.mappedLaneIds, laneId] },
      ),
    );
  }

  unmapModulationFromLane(sourceId: string, laneId: string) {
    this.modulationSources.update((sources) =>
      sources.map((source) =>
        source.id === sourceId
          ? {
              ...source,
              mappedLaneIds: source.mappedLaneIds.filter((id) => id !== laneId),
            }
          : source,
      ),
    );
  }

  createMacro(name: string): PerformanceMacro {
    const macro: PerformanceMacro = {
      id: this.nextId("auto-macro"),
      name,
      value: 0,
      mappings: [],
    };
    this.macros.update((macros) => [...macros, macro]);
    return macro;
  }

  mapMacroToLane(macroId: string, laneId: string, depth = 0.2) {
    this.macros.update((macros) =>
      macros.map((macro) =>
        macro.id !== macroId || macro.mappings.some((m) => m.laneId === laneId)
          ? macro
          : {
              ...macro,
              mappings: [...macro.mappings, { laneId, depth }],
            },
      ),
    );
  }

  setMacroValue(macroId: string, value: number) {
    const clamped = Math.max(-1, Math.min(1, value));
    this.macros.update((macros) =>
      macros.map((macro) =>
        macro.id === macroId ? { ...macro, value: clamped } : macro,
      ),
    );
  }

  private getMacroBiasForLane(lane: AutomationLane): number {
    if (!lane.macroId) return 0;
    const macro = this.macros().find((m) => m.id === lane.macroId);
    if (!macro) return 0;
    const mapping = macro.mappings.find((m) => m.laneId === lane.id);
    if (!mapping) return 0;
    return macro.value * mapping.depth;
  }

  private getModulationContribution(
    lane: AutomationLane,
    time: number,
  ): number {
    let total = 0;
    for (const source of this.modulationSources()) {
      if (!source.enabled || !source.mappedLaneIds.includes(lane.id)) continue;
      if (source.type === "lfo") {
        const phase = (source.phaseOffset ?? 0) + time * (source.rateHz ?? 1);
        total += Math.sin(phase * Math.PI * 2) * source.amount;
        continue;
      }
      if (source.type === "envelope-follower") {
        const atk = Math.max(0.001, source.attack ?? 0.01);
        const rel = Math.max(0.001, source.release ?? 0.2);
        const pulse = ((time % (atk + rel)) / (atk + rel)) * 2 - 1;
        total += Math.max(0, 1 - Math.abs(pulse)) * source.amount;
      }
    }
    return total;
  }

  applyAutomation(time: number, duration: number, immediate = false) {
    const lanes = this.lanes();
    // The lanes own these live values; playback must pass through the same
    // engine/store guards that block static controls.
    this.laneGuard.withoutGuard(() => {
      lanes.forEach((lane) => {
        if (!lane.enabled) return;
        const value = this.getValueAtTime(
          lane.id,
          time,
          this.getMacroBiasForLane(lane),
        );
        if (value !== null) {
          // CC lanes are consumed by the voice builder from `sampleCcCurve`;
          // sending `cc_pan` to the mixer bridge would be a no-op field update.
          if (lane.target.parameter.startsWith("cc_")) return;
          if (this.applyPluginParameter(lane.target.parameter, value)) return;
          if (this.applyVcaParameter(lane.target.trackId, value)) return;
          if (lane.target.trackId.startsWith("aux:")) {
            this.engine.captureAutomationFallback(
              lane.target.trackId,
              lane.target.parameter,
            );
            if (lane.target.trackId === "aux:reverb") {
              this.engine.setMasterReverbWet(Math.max(0, Math.min(1, value)));
            } else if (lane.target.trackId === "aux:echo") {
              this.engine.setMasterEchoWet(Math.max(0, Math.min(1, value)));
            }
            return;
          }
          if (lane.target.trackId === "master") {
            this.engine.captureAutomationFallback(
              "master",
              lane.target.parameter,
            );
            this.engine.applyProductionParameter("master", lane.target.parameter, value, duration);
            return;
          }
          this.engine.applyProductionParameter(
            lane.target.trackId,
            lane.target.parameter,
            value,
            duration,
            immediate,
          );
        }
      });
    });
  }

  /**
   * VCA lanes use `vca:<busId>` and drive every assigned track's engine VCA
   * multiplier. The bus's own fader is a mix control, not a live write target:
   * automation must not overwrite the saved fader while playback is running.
   */
  private applyVcaParameter(trackId: string, value: number): boolean {
    if (!trackId.startsWith("vca:") || !this.vcaBuses) return false;
    const busId = trackId.slice(4);
    const bus = this.vcaBuses.buses().find((candidate) => candidate.id === busId);
    if (!bus) return true;
    const level = bus.muted ? 0 : Math.max(0, Math.min(1.5, value));
    for (const assignedTrackId of this.vcaBuses.trackIdsForBus(busId)) {
      this.engine.setVcaMultiplier(assignedTrackId, level);
    }
    return true;
  }

  /**
   * Plugin lanes use `plugin:<pluginId>:<paramId>` so they live in the same
   * lane list, curve editor and macro/modulation system as mixer parameters.
   * They are applied through the plugin store, which the engine already polls
   * into the live chain — no second audio path is introduced.
   */
  private applyPluginParameter(parameter: string, value: number): boolean {
    if (!parameter.startsWith("plugin:") || !this.pluginStore) return false;
    const [, pluginId, paramId] = parameter.split(":");
    if (!pluginId || !paramId) return false;
    this.pluginStore.rememberParamFallback(pluginId, paramId);
    this.pluginStore.setParam(pluginId, paramId, value);
    return true;
  }

  scheduleAutomation(startTime: number, duration: number, slices = 16) {
    const step = duration / Math.max(1, slices);
    for (let i = 0; i <= slices; i++) {
      this.applyAutomation(startTime + i * step, step);
    }
  }

  getSnapshot() {
    return {
      lanes: this.lanes(),
      modulationSources: this.modulationSources(),
      macros: this.macros(),
    };
  }

  hydrateSnapshot(snapshot: {
    lanes?: AutomationLane[];
    modulationSources?: ModulationSource[];
    macros?: PerformanceMacro[];
  }) {
    const before = this.lanes();
    this.lanes.set(snapshot.lanes ?? []);
    this.restoreInactiveLanes(before);
    this.modulationSources.set(snapshot.modulationSources ?? []);
    this.macros.set(snapshot.macros ?? []);
  }
}
