import { Injectable, computed, signal } from "@angular/core";
import {
  AVATAR_DESIGN_STORAGE_KEY,
  AVATAR_PRESETS,
  DEFAULT_AVATAR_DESIGN,
  normalizeAvatarDesign,
  patchAvatarDesign,
  type AvatarDesign,
} from "./avatar-design";

/**
 * The saved look of the artist's performer.
 *
 * The design is a tiny preference rather than project data, so it lives in
 * localStorage: it must be available synchronously when the stage boots, and a
 * browser that refuses storage still gets a working default.
 */
@Injectable({ providedIn: "root" })
export class AvatarDesignService {
  private readonly state = signal<AvatarDesign>(this.read());

  readonly design = this.state.asReadonly();
  readonly name = computed(() => this.state().name);
  /** False when this browser refused to remember the design. */
  readonly available = signal(true);

  update(patch: Partial<AvatarDesign>): AvatarDesign {
    const next = patchAvatarDesign(this.state(), patch);
    this.state.set(next);
    this.write(next);
    return next;
  }

  applyPreset(id: string): AvatarDesign {
    const preset = AVATAR_PRESETS.find((entry) => entry.id === id);
    if (!preset) return this.state();
    // A preset restyles the performer but never renames the artist.
    const next = patchAvatarDesign(this.state(), {
      ...preset.design,
      name: this.state().name,
    });
    this.state.set(next);
    this.write(next);
    return next;
  }

  reset(): AvatarDesign {
    const next = normalizeAvatarDesign(
      { name: this.state().name },
      DEFAULT_AVATAR_DESIGN,
    );
    this.state.set(next);
    this.write(next);
    return next;
  }

  /** Wire-safe copy for a presence packet: always complete and bounded. */
  serialize(): AvatarDesign {
    return normalizeAvatarDesign(this.state());
  }

  private read(): AvatarDesign {
    try {
      const stored = localStorage.getItem(AVATAR_DESIGN_STORAGE_KEY);
      if (!stored) return { ...DEFAULT_AVATAR_DESIGN };
      return normalizeAvatarDesign(JSON.parse(stored));
    } catch {
      this.available.set(false);
      return { ...DEFAULT_AVATAR_DESIGN };
    }
  }

  private write(design: AvatarDesign): void {
    try {
      localStorage.setItem(AVATAR_DESIGN_STORAGE_KEY, JSON.stringify(design));
      this.available.set(true);
    } catch {
      this.available.set(false);
    }
  }
}
