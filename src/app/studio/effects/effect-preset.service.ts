import { Injectable, signal } from "@angular/core";

import { writeJsonStore } from "../../services/guarded-storage";
import { reportUnreadableStore } from "../../services/storage-notice";

/** A named snapshot of one macro insert's parameter surface. */
export interface EffectPreset {
  id: string;
  name: string;
  /** Macro effect type (Reverb, Delay, Compressor, ...). */
  type: string;
  params: Record<string, number>;
  /** Factory presets are built in and cannot be deleted. */
  factory?: boolean;
  createdAt: number;
}

const STORAGE_KEY = "smuve_fx_insert_presets_v1";

interface FactoryPreset {
  name: string;
  params: Record<string, number>;
}

/**
 * Built-in insert sounds keyed by macro effect type. Values stay inside the
 * ranges declared by FX_PARAM_SPECS so recalling one needs no second clamp.
 */
const FACTORY_PRESETS: Record<string, FactoryPreset[]> = {
  Reverb: [
    {
      name: "Vocal Air",
      params: { wet: 28, dry: 72, decay: 2.8, size: 62, preDelay: 28, damping: 38 },
    },
    {
      name: "Drum Room",
      params: { wet: 22, dry: 78, decay: 1.2, size: 35, preDelay: 8, damping: 55 },
    },
    {
      name: "Cathedral Wash",
      params: { wet: 46, dry: 54, decay: 7.5, size: 92, preDelay: 60, damping: 20 },
    },
  ],
  Delay: [
    {
      name: "Slapback",
      params: { wet: 22, dry: 78, time: 95, feedback: 12, tone: 55 },
    },
    {
      name: "Vocal Echo",
      params: { wet: 28, dry: 72, time: 320, feedback: 32, tone: 45 },
    },
    {
      name: "Dub Trail",
      params: { wet: 38, dry: 62, time: 500, feedback: 62, tone: 30 },
    },
  ],
  Compressor: [
    {
      name: "Vocal Glue",
      params: { threshold: -22, ratio: 3, attack: 8, release: 140, makeup: 2, mix: 100 },
    },
    {
      name: "Drum Punch",
      params: { threshold: -28, ratio: 4, attack: 12, release: 90, makeup: 3, mix: 100 },
    },
    {
      name: "808 Glue",
      params: { threshold: -20, ratio: 5, attack: 5, release: 160, makeup: 2.5, mix: 100 },
    },
    {
      name: "Parallel Smash",
      params: { threshold: -36, ratio: 12, attack: 2, release: 80, makeup: 6, mix: 35 },
    },
  ],
  EQ: [
    {
      name: "Vocal Air",
      params: { sub: -1, low: -1, mid: 1, high: 2, air: 4, q: 0.9 },
    },
    {
      name: "Bass Weight",
      params: { sub: 3, low: 2.5, mid: -1, high: 0, air: 0, q: 1 },
    },
    {
      name: "Warm Low End",
      params: { sub: 2, low: 2, mid: -0.5, high: -0.5, air: 0, q: 0.8 },
    },
    {
      name: "Telephone",
      params: { sub: -18, low: -12, mid: 6, high: -6, air: -12, q: 2.2 },
    },
  ],
  Saturation: [
    {
      name: "Tape Warmth",
      params: { drive: 28, tone: 42, mix: 65, output: -1 },
    },
    {
      name: "808 Glue",
      params: { drive: 38, tone: 38, mix: 55, output: -2 },
    },
    {
      name: "Console Drive",
      params: { drive: 52, tone: 55, mix: 70, output: -3 },
    },
  ],
  Chorus: [
    { name: "Vocal Doubler", params: { rate: 0.55, depth: 35, mix: 28 } },
    { name: "Wide Chorus", params: { rate: 0.85, depth: 65, mix: 45 } },
    { name: "Shimmer", params: { rate: 1.6, depth: 80, mix: 30 } },
  ],
  Filter: [
    { name: "Low-Pass Roll", params: { cutoff: 1800, resonance: 18, drive: 0 } },
    { name: "Telephone", params: { cutoff: 2400, resonance: 28, drive: 15 } },
    { name: "Air Open", params: { cutoff: 16000, resonance: 5, drive: 0 } },
  ],
  Limiter: [
    { name: "Safety Ceiling", params: { ceiling: -1, release: 100, gain: 0 } },
    { name: "Loud Master", params: { ceiling: -0.3, release: 60, gain: 9 } },
    { name: "Transparent", params: { ceiling: -0.5, release: 120, gain: 3 } },
  ],
};

function declareUnreadablePresets(): null {
  reportUnreadableStore("Your saved insert presets");
  return null;
}

/** Stored presets, or null when the record cannot be read. */
function readPresets(): EffectPreset[] | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return declareUnreadablePresets();
    return parsed.filter(isPreset);
  } catch {
    return declareUnreadablePresets();
  }
}

function isPreset(value: unknown): value is EffectPreset {
  if (!value || typeof value !== "object") return false;
  const preset = value as Partial<EffectPreset>;
  return (
    typeof preset.id === "string" &&
    typeof preset.name === "string" &&
    typeof preset.type === "string" &&
    typeof preset.createdAt === "number" &&
    !!preset.params &&
    typeof preset.params === "object"
  );
}

function numericParams(params: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!params || typeof params !== "object") return out;
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

/**
 * Insert presets are intentionally tied to the macro effect type, not to a
 * track: a Reverb preset can be recalled on any Reverb slot, while a Delay
 * preset never spills its parameters into a Compressor.
 */
@Injectable({ providedIn: "root" })
export class EffectPresetService {
  private readonly storedPresets = readPresets();
  private readonly presetsReadable = this.storedPresets !== null;
  readonly presets = signal<EffectPreset[]>(this.storedPresets ?? []);
  /** Cached factory objects so templates see stable identities. */
  private readonly factoryBanks = new Map<string, EffectPreset[]>();

  presetsFor(type: string | undefined): EffectPreset[] {
    if (!type) return [];
    return this.presets()
      .filter((preset) => preset.type === type)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Built-in sounds for one macro effect type. */
  factoryPresetsFor(type: string | undefined): EffectPreset[] {
    if (!type) return [];
    const cached = this.factoryBanks.get(type);
    if (cached) return cached;
    const bank = (FACTORY_PRESETS[type] ?? []).map((preset, index) => ({
      id: `factory:${type}:${index}`,
      name: preset.name,
      type,
      params: { ...preset.params },
      factory: true,
      createdAt: 0,
    }));
    this.factoryBanks.set(type, bank);
    return bank;
  }

  /** Factory bank first, then saved user presets newest first. */
  browsePresetsFor(type: string | undefined): EffectPreset[] {
    return [...this.factoryPresetsFor(type), ...this.presetsFor(type)];
  }

  save(
    name: string,
    type: string,
    params: Record<string, unknown> | null | undefined,
  ): EffectPreset | null {
    const trimmed = name.trim().slice(0, 48);
    if (!trimmed || !type) return null;
    const preset: EffectPreset = {
      id: `fx-preset-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`,
      name: trimmed,
      type,
      params: numericParams(params),
      createdAt: Date.now(),
    };
    this.write([preset, ...this.presets()]);
    return preset;
  }

  remove(id: string): void {
    if (!id || id.startsWith("factory:")) return;
    this.write(this.presets().filter((preset) => preset.id !== id));
  }

  private write(next: EffectPreset[]): void {
    this.presets.set(next);
    if (!this.presetsReadable) {
      // An unreadable preset list is not an empty one; never replace it.
      return;
    }
    writeJsonStore("Your saved insert presets", STORAGE_KEY, next);
  }
}
