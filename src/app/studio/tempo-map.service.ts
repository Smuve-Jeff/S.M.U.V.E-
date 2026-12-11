import { Injectable, computed, inject, signal } from "@angular/core";
import { AudioEngineService } from "../services/audio-engine.service";
import { saveJson } from '../services/guarded-storage';

/** A tempo change pinned to an absolute song step (16 sixteenths in a 4/4 bar). */
export interface TempoMarker {
  /** Stable id for the marker list UI. */
  id: string;
  /** Absolute song step the new tempo takes effect on. */
  step: number;
  /** Beats per minute from this step onward. */
  bpm: number;
  /** `ramp` glides to the next marker; absent/`step` holds this tempo. */
  curve?: 'step' | 'ramp';
}

export const STEPS_PER_BAR = 16;
export const TEMPO_MIN_BPM = 20;
export const TEMPO_MAX_BPM = 300;
const STORAGE_KEY = "smuve_tempo_map_v1";

/**
 * Normalise a tempo to the range every BPM surface accepts.
 *
 * Exported so a control that edits a *marker* can show the value the map
 * actually accepted instead of echoing the raw keystroke.
 */
export function clampTempoBpm(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const bpm = Math.round(value * 10) / 10;
  if (bpm < TEMPO_MIN_BPM || bpm > TEMPO_MAX_BPM) return null;
  return bpm;
}

/**
 * Tempo map — multiple tempo changes across a song.
 *
 * FL Mobile, Cubasis and Logic all let a song speed up or slow down: a
 * half-time chorus, a ritardando outro, a double-time breakdown. The engine
 * had one global tempo, so none of that was expressible and every export
 * rendered at a single BPM.
 *
 * The map stores absolute steps rather than bars so a marker stays put if the
 * grid ever grows, and lookups are "the last marker at or before this step".
 * Both schedulers read it: the AudioWorklet gets the map pushed to it (it owns
 * the tick clock) and the setInterval fallback asks `tempoAtStep()` per step.
 */
@Injectable({ providedIn: "root" })
export class TempoMapService {
  /** Lazy: the engine injects a lot of graph; keep this service cheap to build. */
  private readonly engine = inject(AudioEngineService);

  readonly markers = signal<TempoMarker[]>(this.load());
  readonly markerCount = computed(() => this.markers().length);
  readonly hasMap = computed(() => this.markers().length > 0);

  constructor() {
    // A restored map must reach the transport before the first play press.
    this.syncToEngine();
  }

  /**
   * Push the current map to the engine and the durable store. Called from the
   * constructor and after every mutation, so the transport never runs one
   * edit behind the panel.
   */
  private syncToEngine(): void {
    const map = this.markers().map(({ step, bpm, curve }) =>
      curve === 'ramp' ? { step, bpm, curve } : { step, bpm },
    );
    const apply = (this.engine as Partial<AudioEngineService>).setTempoMap;
    if (typeof apply === "function") {
      apply.call(this.engine, map);
    }
    this.persist();
  }

  /** The marker governing a step, or null before the first marker. */
  markerAtStep(step: number): TempoMarker | null {
    let found: TempoMarker | null = null;
    for (const marker of this.markers()) {
      if (marker.step <= step) found = marker;
      else break;
    }
    return found;
  }

  /** Tempo in force at an absolute step. Falls back to the global tempo. */
  bpmAtStep(step: number): number {
    let bpm = this.engine.tempo();
    let index = -1;
    const markers = this.markers();
    for (let i = 0; i < markers.length; i++) {
      if (markers[i].step <= step) index = i;
      else break;
    }
    if (index < 0) return bpm;
    const marker = markers[index];
    const next = markers[index + 1];
    bpm = marker.bpm;
    if (marker.curve === 'ramp' && next && next.step > marker.step) {
      const progress = Math.max(0, Math.min(1, (step - marker.step) / (next.step - marker.step)));
      bpm = marker.bpm + (next.bpm - marker.bpm) * progress;
    }
    return bpm;
  }

  /**
   * Bar label for a marker, 1-based like the arrangement ruler. Follows the
   * meter map: a marker after a mid-song 4/4 → 3/4 change sits on the bar the
   * ruler shows, not on a fixed 16-step grid.
   */
  barOf(marker: TempoMarker): number {
    const barAt = (this.engine as Partial<AudioEngineService>).barAtStep;
    const index =
      typeof barAt === "function"
        ? barAt.call(this.engine, marker.step)
        : Math.floor(marker.step / STEPS_PER_BAR);
    return index + 1;
  }

  /**
   * Add a marker. A second marker on the same step would be ambiguous — the
   * later one would silently win — so an existing marker is retuned instead.
   */
  addMarker(step: number, bpm: number, curve: 'step' | 'ramp' = 'step'): TempoMarker | null {
    const safeStep = Math.max(0, Math.round(step));
    const safeBpm = this.clampBpm(bpm);
    if (safeBpm === null) return null;
    const existing = this.markers().find((marker) => marker.step === safeStep);
    if (existing) {
      this.updateMarker(existing.id, { bpm: safeBpm, curve });
      return { ...existing, bpm: safeBpm, curve };
    }
    const marker: TempoMarker = {
      id: `tempo_${Date.now()}_${Math.round(Math.random() * 1e6)}`,
      step: safeStep,
      bpm: safeBpm,
      ...(curve === 'ramp' ? { curve } : {}),
    };
    this.markers.update((list) => this.sorted([...list, marker]));
    this.syncToEngine();
    return marker;
  }

  updateMarker(id: string, patch: Partial<Pick<TempoMarker, "step" | "bpm" | "curve">>) {
    const next: Partial<TempoMarker> = {};
    if (patch.bpm !== undefined) {
      const bpm = this.clampBpm(patch.bpm);
      if (bpm !== null) next.bpm = bpm;
    }
    if (patch.curve !== undefined) {
      next.curve = patch.curve === 'ramp' ? 'ramp' : 'step';
    }
    if (patch.step !== undefined) next.step = Math.max(0, Math.round(patch.step));
    if (Object.keys(next).length === 0) return;
    this.markers.update((list) =>
      this.sorted(list.map((marker) => (marker.id === id ? { ...marker, ...next } : marker))),
    );
    this.syncToEngine();
  }

  removeMarker(id: string) {
    this.markers.update((list) => list.filter((marker) => marker.id !== id));
    this.syncToEngine();
  }

  /** Toggle one marker between a hard change and a tempo glide. */
  toggleCurve(id: string): void {
    const marker = this.markers().find((candidate) => candidate.id === id);
    if (!marker) return;
    this.updateMarker(id, { curve: marker.curve === 'ramp' ? 'step' : 'ramp' });
  }

  /**
   * Replace the whole map from a saved project. Invalid entries are dropped
   * rather than failing the load, and the engine is re-synced exactly once so
   * a reopened song runs the saved tempo changes from the first play press.
   */
  replaceAll(markers: readonly TempoMarker[]): void {
    const next = Array.isArray(markers)
      ? this.sorted(
          markers
            .filter(
              (marker) =>
                marker &&
                Number.isFinite(marker.step) &&
                Number.isFinite(marker.bpm) &&
                this.clampBpm(marker.bpm) !== null,
            )
            .map((marker, index) => ({
              id: String(marker.id || `tempo_restored_${index}`),
              step: Math.max(0, Math.round(marker.step)),
              bpm: this.clampBpm(marker.bpm)!,
              ...(marker.curve === 'ramp' ? { curve: 'ramp' as const } : {}),
            })),
        )
      : [];
    this.markers.set(next);
    this.syncToEngine();
  }

  /** Drop the whole map — the song returns to one tempo. */
  clear() {
    this.markers.set([]);
    this.syncToEngine();
  }

  /** A copy of the map for the undo stack. */
  snapshot(): TempoMarker[] {
    return this.markers().map((marker) => ({ ...marker }));
  }

  /** Put a snapshot back and re-sync the transport exactly once. */
  restore(markers: readonly TempoMarker[]): void {
    this.markers.set(
      this.sorted((markers ?? []).map((marker) => ({ ...marker }))),
    );
    this.syncToEngine();
  }

  private clampBpm(value: number): number | null {
    return clampTempoBpm(value);
  }

  private sorted(list: TempoMarker[]): TempoMarker[] {
    return [...list].sort((a, b) => a.step - b.step || a.bpm - b.bpm);
  }

  private load(): TempoMarker[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as TempoMarker[];
      if (!Array.isArray(parsed)) return [];
      return this.sorted(
        parsed
          .filter(
            (marker) =>
              marker &&
              Number.isFinite(marker.step) &&
              Number.isFinite(marker.bpm),
          )
          .map((marker) => ({
            id: String(marker.id ?? `tempo_${marker.step}`),
            step: Math.max(0, Math.round(marker.step)),
            bpm: marker.bpm,
            ...(marker.curve === "ramp" ? { curve: "ramp" as const } : {}),
          })),
      );
    } catch {
      return [];
    }
  }

  private persist(): void {
    try {
      saveJson(STORAGE_KEY, this.markers(), 'localStorage');
    } catch { /* ignore */ }
  }
}
