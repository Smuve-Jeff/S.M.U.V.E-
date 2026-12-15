import { EffectPresetService } from "./effect-preset.service";
import { FX_PARAM_SPECS } from "./fx-param-specs";

const STORAGE_KEY = "smuve_fx_insert_presets_v1";

describe("EffectPresetService", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  it("saves a named preset with only finite numeric parameters", () => {
    const service = new EffectPresetService();

    const preset = service.save("  Wide Hall  ", "Reverb", {
      wet: 72,
      decay: 3.5,
      zero: 0,
      label: "not-a-number",
      missing: undefined,
      infinite: Infinity,
      notANumber: Number.NaN,
    });

    expect(preset).toMatchObject({
      name: "Wide Hall",
      type: "Reverb",
      params: { wet: 72, decay: 3.5, zero: 0 },
    });
    expect(service.presets()).toEqual([preset]);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([preset]);
  });

  it("rejects an unnamed or untyped preset", () => {
    const service = new EffectPresetService();

    expect(service.save("   ", "Reverb", { wet: 50 })).toBeNull();
    expect(service.save("Hall", "", { wet: 50 })).toBeNull();
    expect(service.presets()).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("trims a long name to the stored limit", () => {
    const service = new EffectPresetService();

    const preset = service.save("x".repeat(80), "Delay", { wet: 10 });

    expect(preset?.name).toHaveLength(48);
  });

  it("browses only presets for the requested effect type, newest first", () => {
    const now = jest.spyOn(Date, "now");
    now.mockReturnValue(1_000);
    const service = new EffectPresetService();
    const older = service.save("Tight room", "Reverb", { wet: 20 })!;
    now.mockReturnValue(2_000);
    const newer = service.save("Cathedral", "Reverb", { wet: 90 })!;
    now.mockReturnValue(3_000);
    service.save("Slapback", "Delay", { wet: 30 });

    expect(service.presetsFor("Reverb")).toEqual([newer, older]);
    expect(service.presetsFor("Delay").map((preset) => preset.name)).toEqual([
      "Slapback",
    ]);
    expect(service.presetsFor(undefined)).toEqual([]);
  });

  it("offers factory presets per macro effect type with valid in-range params", () => {
    const service = new EffectPresetService();

    for (const type of Object.keys(FX_PARAM_SPECS)) {
      const factory = service.factoryPresetsFor(type);
      expect(factory.length).toBeGreaterThan(0);
      for (const preset of factory) {
        expect(preset.factory).toBe(true);
        expect(preset.type).toBe(type);
        for (const [paramId, value] of Object.entries(preset.params)) {
          const spec = FX_PARAM_SPECS[type].find((item) => item.id === paramId);
          expect(spec).toBeDefined();
          expect(value).toBeGreaterThanOrEqual(spec!.min);
          expect(value).toBeLessThanOrEqual(spec!.max);
        }
      }
      // Factory sounds never appear as saved user presets.
      expect(service.presetsFor(type)).toEqual([]);
      expect(service.browsePresetsFor(type)).toEqual(factory);
    }
    expect(service.factoryPresetsFor("Mystery")).toEqual([]);
    expect(service.factoryPresetsFor(undefined)).toEqual([]);
  });

  it("browses factory presets before saved user presets", () => {
    const service = new EffectPresetService();
    const saved = service.save("My Room", "Reverb", { wet: 50 })!;

    const browsed = service.browsePresetsFor("Reverb");

    expect(browsed[0].factory).toBe(true);
    expect(browsed[browsed.length - 1]).toEqual(saved);
  });

  it("keeps factory presets out of storage and refuses to delete them", () => {
    const service = new EffectPresetService();
    const factory = service.factoryPresetsFor("Reverb")[0];

    service.remove(factory.id);

    expect(service.presets()).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(service.factoryPresetsFor("Reverb")[0]).toEqual(factory);
  });

  it("deletes only the requested preset and persists the removal", () => {
    const service = new EffectPresetService();
    const keep = service.save("Keep", "Compressor", { wet: 40 })!;
    const remove = service.save("Remove", "Compressor", { wet: 60 })!;

    service.remove(remove.id);

    expect(service.presets()).toEqual([keep]);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([keep]);
  });

  it("reloads saved presets from storage", () => {
    const preset = new EffectPresetService().save("Saved", "EQ", {
      low: -2,
      high: 3,
    })!;

    const reloaded = new EffectPresetService();

    expect(reloaded.presets()).toEqual([preset]);
  });

  it("ignores malformed persisted data instead of breaking the browser", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");

    expect(new EffectPresetService().presets()).toEqual([]);

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { id: "bad", name: "Missing type", params: {}, createdAt: 1 },
        {
          id: "good",
          name: "Keep",
          type: "Reverb",
          params: { wet: 50 },
          createdAt: 1,
        },
      ]),
    );

    expect(new EffectPresetService().presets().map((preset) => preset.id)).toEqual(
      ["good"],
    );
  });

  it("keeps a corrupt preset list instead of replacing it with an empty one", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    const service = new EffectPresetService();
    const setItem = jest.spyOn(Storage.prototype, "setItem");

    try {
      // The session still uses the new preset...
      expect(service.presets()).toEqual([]);
      expect(service.save("Wide Hall", "Reverb", { wet: 50 })).not.toBeNull();
      expect(service.presets()).toHaveLength(1);
      // ...but the unreadable stored list is not replaced by that view.
      expect(setItem).not.toHaveBeenCalledWith(STORAGE_KEY, expect.any(String));
    } finally {
      setItem.mockRestore();
    }

    expect(localStorage.getItem(STORAGE_KEY)).toBe("{not json");
  });
});
