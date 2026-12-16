export const STUDIO_RELEASE_SEEN_KEY = "smuve_studio_release_seen";

export interface StudioReleaseNote {
  id: string;
  title: string;
  summary: string;
  highlights: string[];
}

/** The current Studio release note shown once after an update. */
export const STUDIO_RELEASE: StudioReleaseNote = {
  id: "2026-12-16",
  title: "What's new",
  summary: "Recent fixes and features in Studio.",
  highlights: [
    "Cloud conflicts stay visible. If a resolve upload fails, Studio keeps the conflict on screen and only pushes again when you tap Retry.",
    "New first-visit tips on Pro surfaces point out the main controls the first time you open them.",
    "Export jobs now show live progress in one panel, with cancel and share controls.",
  ],
};

export function readSeenStudioRelease(): string {
  try {
    if (typeof localStorage === "undefined") return "";
    return localStorage.getItem(STUDIO_RELEASE_SEEN_KEY) || "";
  } catch {
    return "";
  }
}

export function writeSeenStudioRelease(id: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STUDIO_RELEASE_SEEN_KEY, id);
  } catch {
    // Storage may be blocked. The badge still hides for this visit.
  }
}
