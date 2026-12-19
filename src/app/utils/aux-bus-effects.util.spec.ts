import {
  AUX_BUS_EFFECTS,
  AUX_BUS_IDS,
  DEFAULT_AUX_BUS_EFFECTS,
  isAuxBusEffect,
  isAuxBusId,
  normalizeAuxBusEffects,
} from "./aux-bus-effects.util";

describe("aux-bus-effects.util", () => {
  it("defines eight buses and eight effect processors", () => {
    expect(AUX_BUS_IDS).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
    expect(AUX_BUS_EFFECTS).toHaveLength(8);
    expect(Object.keys(DEFAULT_AUX_BUS_EFFECTS)).toEqual([...AUX_BUS_IDS]);
    expect(new Set(Object.values(DEFAULT_AUX_BUS_EFFECTS)).size).toBe(8);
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
    expect(isAuxBusId("I")).toBe(false);
    expect(isAuxBusId(3)).toBe(false);
    expect(isAuxBusEffect("pingPong")).toBe(true);
    expect(isAuxBusEffect("delay")).toBe(false);
  });
});
