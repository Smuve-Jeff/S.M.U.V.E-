/**
 * The artist's on-stage identity.
 *
 * The built-in performer is deliberately procedural so every part of it can be
 * styled: the suit, the panel work, the glow trim, the visor, the aura and the
 * body proportions. A design is small, flat and wire-safe so it can travel to
 * another artist's live room inside a presence packet.
 */

export type AvatarAccessory = "none" | "antenna" | "halo" | "crown" | "headphones";

export interface AvatarDesign {
  /** Name plate shown above the performer. Empty hides the plate. */
  name: string;
  suitColor: string;
  panelColor: string;
  /** Emissive trim: chest bars, cuffs, collar, antenna tip. */
  glowColor: string;
  /** Secondary glow: belt buckle, ear rings, shin lights, mic head. */
  accentColor: string;
  visorColor: string;
  /** Body height multiplier (1 = the stage's default performer). */
  height: number;
  /** Shoulder/hip width multiplier. */
  build: number;
  /** How hard the trim and accessories glow, 0–1. */
  aura: number;
  accessory: AvatarAccessory;
}

export const DEFAULT_AVATAR_DESIGN: AvatarDesign = {
  name: "",
  suitColor: "#151b2c",
  panelColor: "#222b45",
  glowColor: "#2ba09c",
  accentColor: "#ff4fd8",
  visorColor: "#65f4ff",
  height: 1,
  build: 1,
  aura: 0.6,
  accessory: "antenna",
};

export const AVATAR_ACCESSORIES: readonly {
  id: AvatarAccessory;
  label: string;
}[] = [
  { id: "none", label: "None" },
  { id: "antenna", label: "Antenna" },
  { id: "halo", label: "Halo" },
  { id: "crown", label: "Crown" },
  { id: "headphones", label: "Headphones" },
];

export interface AvatarPreset {
  id: string;
  label: string;
  swatch: string;
  design: Partial<AvatarDesign>;
}

/** Starting points that are still fully editable; nothing here is locked. */
export const AVATAR_PRESETS: readonly AvatarPreset[] = [
  {
    id: "neon-teal",
    label: "Neon Teal",
    swatch: "#2ba09c",
    design: { ...DEFAULT_AVATAR_DESIGN },
  },
  {
    id: "violet-pulse",
    label: "Violet Pulse",
    swatch: "#8b5cf6",
    design: {
      suitColor: "#1a1030",
      panelColor: "#2b1a4d",
      glowColor: "#8b5cf6",
      accentColor: "#22d3ee",
      visorColor: "#d8b4fe",
      accessory: "halo",
      aura: 0.8,
    },
  },
  {
    id: "ember-diva",
    label: "Ember Diva",
    swatch: "#f97316",
    design: {
      suitColor: "#2a1108",
      panelColor: "#3f1c0c",
      glowColor: "#f97316",
      accentColor: "#fbbf24",
      visorColor: "#ffe8d1",
      accessory: "crown",
      aura: 0.9,
    },
  },
  {
    id: "ice-monk",
    label: "Ice Monk",
    swatch: "#7dd3fc",
    design: {
      suitColor: "#0d1c24",
      panelColor: "#15303d",
      glowColor: "#7dd3fc",
      accentColor: "#a5f3fc",
      visorColor: "#e0f7ff",
      accessory: "headphones",
      aura: 0.5,
    },
  },
  {
    id: "gold-icon",
    label: "Gold Icon",
    swatch: "#fde047",
    design: {
      suitColor: "#241a05",
      panelColor: "#3a2b0c",
      glowColor: "#fde047",
      accentColor: "#fb923c",
      visorColor: "#fff7cc",
      accessory: "crown",
      aura: 1,
    },
  },
];

export const AVATAR_DESIGN_STORAGE_KEY = "smuve:avatar-design:v1";

const HEX_COLOR = /^#?([0-9a-f]{6})$/i;
const MAX_NAME = 24;
const ACCESSORY_IDS = AVATAR_ACCESSORIES.map((entry) => entry.id);

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.max(minimum, Math.min(maximum, value));

const readColor = (value: unknown, fallback: string): string => {
  if (typeof value !== "string") return fallback;
  const match = HEX_COLOR.exec(value.trim());
  return match ? `#${match[1].toLowerCase()}` : fallback;
};

const readNumber = (
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
): number => {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return clamp(numeric, minimum, maximum);
};

/**
 * Accept anything that claims to be a design — stored JSON, a preset patch or
 * a peer's presence packet — and return a complete, bounded design. A hostile
 * or corrupt packet can only ever produce a valid performer.
 */
export function normalizeAvatarDesign(
  input: unknown,
  base: AvatarDesign = DEFAULT_AVATAR_DESIGN,
): AvatarDesign {
  const raw = (input ?? {}) as Partial<Record<keyof AvatarDesign, unknown>>;
  const name =
    typeof raw.name === "string" ? raw.name.trim().slice(0, MAX_NAME) : base.name;
  const accessory = ACCESSORY_IDS.includes(raw.accessory as AvatarAccessory)
    ? (raw.accessory as AvatarAccessory)
    : base.accessory;

  return {
    name,
    suitColor: readColor(raw.suitColor, base.suitColor),
    panelColor: readColor(raw.panelColor, base.panelColor),
    glowColor: readColor(raw.glowColor, base.glowColor),
    accentColor: readColor(raw.accentColor, base.accentColor),
    visorColor: readColor(raw.visorColor, base.visorColor),
    height: readNumber(raw.height, 0.85, 1.15, base.height),
    build: readNumber(raw.build, 0.85, 1.2, base.build),
    aura: readNumber(raw.aura, 0, 1, base.aura),
    accessory,
  };
}

/** Merge a partial change (a preset or one control) over a known design. */
export function patchAvatarDesign(
  base: AvatarDesign,
  patch: Partial<AvatarDesign>,
): AvatarDesign {
  return normalizeAvatarDesign({ ...base, ...patch }, base);
}

/** Colour controls, in the order the designer shows them. */
export const AVATAR_COLOR_FIELDS: readonly {
  key: "suitColor" | "panelColor" | "glowColor" | "accentColor" | "visorColor";
  label: string;
}[] = [
  { key: "suitColor", label: "Suit" },
  { key: "panelColor", label: "Panels" },
  { key: "glowColor", label: "Glow" },
  { key: "accentColor", label: "Accent" },
  { key: "visorColor", label: "Visor" },
];
