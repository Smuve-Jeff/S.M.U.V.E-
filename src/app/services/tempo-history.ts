import type { Command, HistoryService } from "./history.service";
import { clampTempoBpm, type TempoMarker } from "../studio/tempo-map.service";

/**
 * Record a BPM change on the project history stack.
 *
 * Tempo is not stored in a track: it lives on the engine's shared signal, so
 * unlike a note or a clip edit every BPM control used to write that signal
 * directly and Ctrl+Z skipped it. Surfaces call this instead, which keeps the
 * undo label, the no-op check and the coalescing rule in one place.
 *
 * `mergeKey` is for typed entry: a number field fires on every keystroke, so
 * one typing burst has to collapse into a single step whose undo returns the
 * BPM the artist started from. Nudges, presets and tap tempo pass no key — each
 * press is its own intent and its own step.
 *
 * The caller applies the change first and passes the value the transport
 * actually accepted (after clamping), so a no-op nudge at the ceiling records
 * nothing and the stack cannot fill with empty steps.
 */
export function recordTempoChange(
  history: Pick<HistoryService, "execute" | "coalesce">,
  before: number,
  after: number,
  apply: (bpm: number) => void,
  mergeKey?: string,
): void {
  if (!Number.isFinite(after) || after === before) return;
  const label = Number.isInteger(after) ? String(after) : after.toFixed(1);
  const command: Command = {
    // HistoryService keeps the first label of a coalesced step, so a merged
    // entry has to stay tempo-agnostic instead of echoing one keystroke's BPM.
    name: mergeKey ? "Set tempo" : `Set tempo · ${label} BPM`,
    execute: () => apply(after),
    undo: () => apply(before),
    ...(mergeKey ? { mergeKey } : {}),
  };
  if (mergeKey) history.coalesce(command);
  else history.execute(command);
}

/** The map surface a tempo control needs to edit the marker in force. */
export interface TempoMapEditContext {
  tempoMap: {
    markerAtStep(step: number): TempoMarker | null;
    bpmAtStep(step: number): number;
    updateMarker(id: string, patch: { bpm: number }): void;
    addMarker(step: number, bpm: number): TempoMarker | null;
    snapshot(): TempoMarker[];
    restore(markers: readonly TempoMarker[]): void;
  };
  history: Pick<HistoryService, "execute" | "coalesce">;
}

/**
 * Edit the tempo the playhead is actually using.
 *
 * A song with a tempo map plays the marker's BPM, not the session tempo. A
 * dial that writes only the session value therefore changes a number nobody
 * hears. Every tempo control calls this first: when a marker governs `step`,
 * it is retuned (and recorded on the undo stack); when none does, the caller
 * falls through to the session tempo.
 *
 * Returns the accepted BPM, or null when no marker governs that step.
 */
export function commitTempoMarkerEdit(
  context: TempoMapEditContext,
  step: number,
  bpm: number,
  mergeKey?: string,
): number | null {
  const atStep = Math.max(0, Math.floor(Number.isFinite(step) ? step : 0));
  const marker = context.tempoMap.markerAtStep(atStep);
  if (!marker) return null;

  const committed = clampTempoBpm(bpm);
  if (committed === null) return marker.bpm;

  // A ramp has no single editable value at every step: changing its start BPM
  // would bend the whole glide. Pin a step change at the playhead instead, so
  // the number the artist asked for is the number from this bar onward.
  if (marker.curve === "ramp" && atStep > marker.step) {
    if (committed === context.tempoMap.bpmAtStep(atStep)) return committed;
    const before = context.tempoMap.snapshot();
    const pinned = context.tempoMap.addMarker(atStep, committed);
    if (!pinned) return marker.bpm;
    const after = context.tempoMap.snapshot();
    const command: Command = {
      name: mergeKey
        ? "Set tempo"
        : `Set tempo · ${
            Number.isInteger(committed) ? committed : committed.toFixed(1)
          } BPM`,
      execute: () => context.tempoMap.restore(after),
      undo: () => context.tempoMap.restore(before),
      // The pin sits at a step, so the next keystroke stops seeing a ramp.
      // The step, not the marker id, is the stable key for the typing burst.
      ...(mergeKey ? { mergeKey: `${mergeKey}:${atStep}` } : {}),
    };
    if (mergeKey) context.history.coalesce(command);
    else context.history.execute(command);
    return committed;
  }

  if (committed === marker.bpm) return marker.bpm;
  const before = context.tempoMap.snapshot();
  context.tempoMap.updateMarker(marker.id, { bpm: committed });
  const after = context.tempoMap.snapshot();
  const label = Number.isInteger(committed)
    ? String(committed)
    : committed.toFixed(1);
  const command: Command = {
    name: mergeKey ? "Set tempo" : `Set tempo · ${label} BPM`,
    // Snapshot commands keep redo correct after a typed ramp pin: the first
    // coalesced step restores the ramp, and the last one puts the pin back.
    execute: () => context.tempoMap.restore(after),
    undo: () => context.tempoMap.restore(before),
    // Merge per step: typing must not merge edits to two different changes.
    ...(mergeKey ? { mergeKey: `${mergeKey}:${atStep}` } : {}),
  };
  if (mergeKey) context.history.coalesce(command);
  else context.history.execute(command);
  return committed;
}
