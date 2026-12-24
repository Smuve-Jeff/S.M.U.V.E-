/**
 * Live-performance opt-ins that outlive a reload.
 *
 * Scale Lock and Note Repeat change what a key press produces, so both ship
 * off. Once an artist turns one on, it should still be on after a reload —
 * they are per-artist habits, like the transport click, not just per-set
 * values. Kept as a pure record/parse pair so the storage format can be
 * pinned without constructing the live engine.
 */
export interface LivePerformancePrefs {
  scaleLock: boolean;
  noteRepeat: boolean;
}

export const LIVE_PERFORMANCE_PREFS_KEY = "smuve_studio_live_performance_prefs";

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

/** Read a stored record, dropping invalid fields so defaults stay opt-in. */
export function parseLivePerformancePrefs(
  raw: string | null | undefined,
): Partial<LivePerformancePrefs> {
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }

  if (!parsed || typeof parsed !== "object") return {};
  const record = parsed as Record<string, unknown>;
  const prefs: Partial<LivePerformancePrefs> = {};

  if (isBoolean(record["scaleLock"])) prefs.scaleLock = record["scaleLock"];
  if (isBoolean(record["noteRepeat"])) prefs.noteRepeat = record["noteRepeat"];

  return prefs;
}

/** Serialise the current opt-in state. `v` is the format version. */
export function serializeLivePerformancePrefs(
  prefs: LivePerformancePrefs,
): string {
  return JSON.stringify({
    v: 1,
    scaleLock: !!prefs.scaleLock,
    noteRepeat: !!prefs.noteRepeat,
  });
}
