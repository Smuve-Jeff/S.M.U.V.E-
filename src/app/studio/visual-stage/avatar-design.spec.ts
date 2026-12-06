import {
  AVATAR_PRESETS,
  DEFAULT_AVATAR_DESIGN,
  normalizeAvatarDesign,
  patchAvatarDesign,
} from "./avatar-design";

describe("avatar design", () => {
  it("returns the default performer for absent or junk input", () => {
    expect(normalizeAvatarDesign(null)).toEqual(DEFAULT_AVATAR_DESIGN);
    expect(normalizeAvatarDesign("not a design")).toEqual(DEFAULT_AVATAR_DESIGN);
    expect(normalizeAvatarDesign({})).toEqual(DEFAULT_AVATAR_DESIGN);
  });

  it("clamps proportions and aura into the stage's safe range", () => {
    const design = normalizeAvatarDesign({
      height: 5,
      build: -2,
      aura: 42,
    });
    expect(design.height).toBe(1.15);
    expect(design.build).toBe(0.85);
    expect(design.aura).toBe(1);
  });

  it("rejects malformed colours and unknown accessories", () => {
    const design = normalizeAvatarDesign({
      suitColor: "red",
      glowColor: "#GGGGGG",
      visorColor: "#ABC",
      accessory: "jetpack",
    });
    expect(design.suitColor).toBe(DEFAULT_AVATAR_DESIGN.suitColor);
    expect(design.glowColor).toBe(DEFAULT_AVATAR_DESIGN.glowColor);
    expect(design.visorColor).toBe(DEFAULT_AVATAR_DESIGN.visorColor);
    expect(design.accessory).toBe(DEFAULT_AVATAR_DESIGN.accessory);
  });

  it("accepts colours without a leading hash and normalises case", () => {
    const design = normalizeAvatarDesign({ glowColor: "FF00AA" });
    expect(design.glowColor).toBe("#ff00aa");
  });

  it("keeps the name plate short and trimmed", () => {
    const design = normalizeAvatarDesign({ name: "   NOVA SUPERNOVA OF THE NIGHT   " });
    expect(design.name).toBe("NOVA SUPERNOVA OF THE NI");
    expect(design.name).toHaveLength(24);
  });

  it("merges a partial change without dropping other choices", () => {
    const base = normalizeAvatarDesign({ name: "KAI", accessory: "halo" });
    const next = patchAvatarDesign(base, { glowColor: "#123abc" });
    expect(next.name).toBe("KAI");
    expect(next.accessory).toBe("halo");
    expect(next.glowColor).toBe("#123abc");
  });

  it("ships presets that are all valid, distinct starting looks", () => {
    expect(AVATAR_PRESETS.length).toBeGreaterThan(2);
    const looks = new Set(AVATAR_PRESETS.map((preset) => preset.swatch));
    expect(looks.size).toBe(AVATAR_PRESETS.length);
    for (const preset of AVATAR_PRESETS) {
      const design = patchAvatarDesign(DEFAULT_AVATAR_DESIGN, preset.design);
      expect(design.glowColor).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});
