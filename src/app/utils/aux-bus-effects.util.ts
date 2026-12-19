/** The eight global auxiliary send buses. */
export const AUX_BUS_IDS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type AuxBusId = (typeof AUX_BUS_IDS)[number];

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

/** Default mapping: each bus starts on the effect it shipped with. */
export const DEFAULT_AUX_BUS_EFFECTS: Record<AuxBusId, AuxBusEffect> = {
  A: "reverb",
  B: "echo",
  C: "chorus",
  D: "room",
  E: "plate",
  F: "pingPong",
  G: "flanger",
  H: "spring",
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
