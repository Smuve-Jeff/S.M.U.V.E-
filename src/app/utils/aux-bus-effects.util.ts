/** Up to sixteen global auxiliary send buses (A-P). */
export const AUX_BUS_IDS = [
  "A", "B", "C", "D", "E", "F", "G", "H",
  "I", "J", "K", "L", "M", "N", "O", "P",
] as const;
export type AuxBusId = (typeof AUX_BUS_IDS)[number];

/** The eight buses shown by default, matching the original console. */
export const DEFAULT_AUX_BUS_COUNT = 8;
export const MAX_AUX_BUS_COUNT = AUX_BUS_IDS.length;
export const AUX_BUS_COUNT_STORAGE_KEY = "smuve_aux_bus_count_v1";

export function normalizeAuxBusCount(value: unknown): number {
  const count = Math.round(Number(value));
  if (!Number.isFinite(count)) return DEFAULT_AUX_BUS_COUNT;
  return Math.max(1, Math.min(MAX_AUX_BUS_COUNT, count));
}

export function auxBusIdsForCount(count: unknown): readonly AuxBusId[] {
  return AUX_BUS_IDS.slice(0, normalizeAuxBusCount(count));
}

/** Effect processors an auxiliary bus can feed. */
export const AUX_BUS_EFFECTS = [
  "reverb",
  "echo",
  "chorus",
  "room",
  "plate",
  "pingPong",
  "flanger",
  "spring",
] as const;
export type AuxBusEffect = (typeof AUX_BUS_EFFECTS)[number];

export const AUX_BUS_EFFECT_LABELS: Record<AuxBusEffect, string> = {
  reverb: "Reverb",
  echo: "Echo",
  chorus: "Chorus",
  room: "Room",
  plate: "Plate",
  pingPong: "Ping-pong",
  flanger: "Flanger",
  spring: "Spring",
};

/** Default mapping: A-H keep their shipped effect, I-P repeat the cycle. */
export const DEFAULT_AUX_BUS_EFFECTS: Record<AuxBusId, AuxBusEffect> = {
  A: "reverb",
  B: "echo",
  C: "chorus",
  D: "room",
  E: "plate",
  F: "pingPong",
  G: "flanger",
  H: "spring",
  I: "reverb",
  J: "echo",
  K: "chorus",
  L: "room",
  M: "plate",
  N: "pingPong",
  O: "flanger",
  P: "spring",
};

export const AUX_BUS_EFFECTS_STORAGE_KEY = "smuve_aux_bus_effects_v1";

export function isAuxBusId(value: unknown): value is AuxBusId {
  return (
    typeof value === "string" &&
    (AUX_BUS_IDS as readonly string[]).includes(value)
  );
}

export function isAuxBusEffect(value: unknown): value is AuxBusEffect {
  return (
    typeof value === "string" &&
    (AUX_BUS_EFFECTS as readonly string[]).includes(value)
  );
}

/** Normalize stored or partial routing back to a complete, valid map. */
export function normalizeAuxBusEffects(
  input: unknown,
): Record<AuxBusId, AuxBusEffect> {
  const result = { ...DEFAULT_AUX_BUS_EFFECTS };
  if (!input || typeof input !== "object") return result;
  const record = input as Record<string, unknown>;
  for (const bus of AUX_BUS_IDS) {
    const value = record[bus];
    if (isAuxBusEffect(value)) result[bus] = value;
  }
  return result;
}
