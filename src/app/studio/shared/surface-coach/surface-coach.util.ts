/**
 * Coach-mark dismissals share the creation sheet's local memory key, so the
 * Studio does not need a second storage key or an account write to remember
 * which surfaces an artist has already learned.
 */
export const SURFACE_COACH_STORAGE_KEY = "smuve_smart_sheet_memory";

export function readSurfaceCoachSeen(): Record<string, number> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(SURFACE_COACH_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const tips = (parsed as { surfaceTips?: unknown }).surfaceTips;
    if (!tips || typeof tips !== "object" || Array.isArray(tips)) return {};
    const seen: Record<string, number> = {};
    for (const [key, value] of Object.entries(tips)) {
      if (typeof value === "number" && Number.isFinite(value)) seen[key] = value;
    }
    return seen;
  } catch {
    return {};
  }
}

export function writeSurfaceCoachSeen(seen: Record<string, number>): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(SURFACE_COACH_STORAGE_KEY);
    let memory: Record<string, unknown> = {};
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        memory = { ...(parsed as Record<string, unknown>) };
      }
    }
    memory.surfaceTips = { ...seen };
    localStorage.setItem(SURFACE_COACH_STORAGE_KEY, JSON.stringify(memory));
  } catch {
    // Storage may be blocked (private mode). The tip still closes this visit.
  }
}
