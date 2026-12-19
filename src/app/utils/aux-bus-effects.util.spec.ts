import {
  AUX_BUS_EFFECTS,
  AUX_BUS_IDS,
  DEFAULT_AUX_BUS_COUNT,
  DEFAULT_AUX_BUS_EFFECTS,
  auxBusIdsForCount,
  isAuxBusEffect,
  isAuxBusId,
  normalizeAuxBusCount,
  normalizeAuxBusEffects,
} from "./aux-bus-effects.util";

describe("aux-bus-effects.util", () => {
  it("defines sixteen possible buses and eight effect processors", () => {
    expect(AUX_BUS_IDS).toEqual([
      "A", "B", "C", "D", "E", "F", "G", "H",
      "I", "J", "K", "L", "M", "N", "O", "P",
    ]);
    expect(AUX_BUS_EFFECTS).toHaveLength(8);
    expect(Object.keys(DEFAULT_AUX_BUS_EFFECTS)).toEqual([...AUX_BUS_IDS]);
    expect(new Set(Object.values(DEFAULT_AUX_BUS_EFFECTS)).size).toBe(8);
  });

  it("normalizes a user-defined bus count to 1-16", () => {
    expect(DEFAULT_AUX_BUS_COUNT).toBe(8);
    expect(normalizeAuxBusCount(undefined)).toBe(8);
    expect(normalizeAuxBusCount(0)).toBe(1);
    expect(normalizeAuxBusCount(99)).toBe(16);
    expect(auxBusIdsForCount(3)).toEqual(["A", "B", "C"]);
    expect(auxBusIdsForCount(12)).toHaveLength(12);
  });

  it("keeps valid stored choices and fills the rest with defaults", () => {
    expect(normalizeAuxBusEffects({ A: "spring", B: "room", C: "bogus" })).toEqual(
      {
        ...DEFAULT_AUX_BUS_EFFECTS,
        A: "spring",
        B: "room",
      },
    );
  });

  it("falls back to all defaults for missing or malformed input", () => {
    expect(normalizeAuxBusEffects(null)).toEqual(DEFAULT_AUX_BUS_EFFECTS);
    expect(normalizeAuxBusEffects("bad")).toEqual(DEFAULT_AUX_BUS_EFFECTS);
    expect(normalizeAuxBusEffects({ Z: "reverb" })).toEqual(
      DEFAULT_AUX_BUS_EFFECTS,
    );
  });

  it("guards bus and effect identifiers", () => {
    expect(isAuxBusId("A")).toBe(true);
    expect(isAuxBusId("I")).toBe(true);
    expect(isAuxBusId("P")).toBe(true);
    expect(isAuxBusId("Q")).toBe(false);
    expect(isAuxBusId(3)).toBe(false);
    expect(isAuxBusEffect("pingPong")).toBe(true);
    expect(isAuxBusEffect("delay")).toBe(false);
  });
});
