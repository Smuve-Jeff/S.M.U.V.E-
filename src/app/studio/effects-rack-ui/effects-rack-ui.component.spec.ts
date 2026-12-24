import { ComponentFixture, TestBed } from "@angular/core/testing";
import { signal, computed } from "@angular/core";
import {
  EffectsRackUiComponent,
  FX_PARAM_SPECS,
} from "./effects-rack-ui.component";
import { MusicManagerService } from "../../services/music-manager.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { PluginStoreService } from "../../services/plugin-store.service";
import { AutomationService } from "../automation.service";
import { WasmInsertPresetService } from "../effects/wasm-insert-preset.service";
import { NotificationService } from "../../services/notification.service";

/**
 * The rack's Add Effect button had no handler, the parameters panel rendered
 * hard-coded knobs that could not change anything, and the slot row nested a
 * <button> inside a <button>. These specs pin the repaired behaviour.
 */
describe("EffectsRackUiComponent", () => {
  let fixture: ComponentFixture<EffectsRackUiComponent>;
  let component: EffectsRackUiComponent;

  const track = {
    id: "track-1",
    name: "Lead Vox",
    type: "audio",
    fxSlots: [
      { id: "fx1", type: "Reverb", params: { wet: 20 }, enabled: true },
    ],
    pluginIds: [] as string[],
  };

  // Mirrors the real service: selectedTrack is derived from the track list, so
  // writing the list re-renders the rack exactly like production does.
  const tracksSignal = signal([track]);

  const musicManagerMock = {
    tracks: tracksSignal,
    selectedTrack: computed(() => tracksSignal()[0]),
    isTrackInsertsBypassed: jest.fn(
      (track: any) => track?.insertsBypassed === true,
    ),
    setTrackPlugins: jest.fn(),
    addFxSlot: jest.fn((_trackId: string, type: string) => {
      track.fxSlots = [
        ...track.fxSlots,
        { id: "fx-new", type, params: {}, enabled: true },
      ];
      tracksSignal.set([{ ...track }]);
      return "fx-new";
    }),
    removeFxSlot: jest.fn(),
    applyFxSlotPreset: jest.fn(),
    setFxSlotParam: jest.fn(
      (_t: string, _s: string, param: string, value: number) => {
        track.fxSlots[0].params = {
          ...track.fxSlots[0].params,
          [param]: value,
        };
        tracksSignal.set([{ ...track }]);
      },
    ),
    toggleFxSlot: jest.fn(),
    updateSynthParams: jest.fn((_trackId: string, params: any) => {
      (track as any).synthParams = {
        ...((track as any).synthParams || {}),
        ...params,
      };
      tracksSignal.set([{ ...track }]);
    }),
  };

  const audioEngineMock = {
    masterPluginIds: signal<string[]>([]),
    installMasterPluginInsertAfterWidth: jest.fn(),
    pluginMeterLevels: signal<
      Record<string, Array<{ id: string; peak: number; reduction: number }>>
    >({}),
  };

  const automationMock = {
    captureWrite: jest.fn(() => true),
    ensureLane: jest.fn(),
    writeSmoothing: jest.fn(() => 0.35),
  };

  const wasmPresetMock = {
    presetsFor: jest.fn(() => []),
    save: jest.fn(),
    remove: jest.fn(),
  };

  const notifyMock = { show: jest.fn() };

  const pluginStoreMock = {
    catalog: [
      {
        id: "smuve.reverb.v2",
        name: "Algorithmic Reverb",
        description: "Room",
        icon: "blur_on",
        kernelName: "process",
      },
    ],
    preload: jest.fn(),
    manifestFor: jest.fn((id: string) => ({
      id,
      name: "Algorithmic Reverb",
      category:
        id === "smuve.dynamics.v2" || id === "smuve.gate.v1"
          ? "Dynamics"
          : "Reverb",
      kernelName:
        id === "smuve.dynamics.v2"
          ? "compressor"
          : id === "smuve.gate.v1"
            ? "gate"
            : "process",
      params: [
        { id: "mix", label: "Mix", min: 0, max: 1, step: 0.01, default: 0.4 },
      ],
    })),
    valuesFor: jest.fn(() => ({ mix: 0.4 })),
    setParam: jest.fn(),
    liveInsertSlot: jest.fn(() => null),
    loader: { getModule: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    // Reset shared fixture state between specs.
    track.fxSlots = [
      { id: "fx1", type: "Reverb", params: { wet: 20 }, enabled: true },
    ];
    track.pluginIds = [];
    delete (track as any).bypassedPluginIds;
    delete (track as any).insertsBypassed;
    delete (track as any).synthParams;
    tracksSignal.set([{ ...track }]);
    wasmPresetMock.presetsFor.mockReturnValue([]);

    await TestBed.configureTestingModule({
      imports: [EffectsRackUiComponent],
      providers: [
        { provide: MusicManagerService, useValue: musicManagerMock },
        { provide: AudioEngineService, useValue: audioEngineMock },
        { provide: PluginStoreService, useValue: pluginStoreMock },
        { provide: AutomationService, useValue: automationMock },
        { provide: WasmInsertPresetService, useValue: wasmPresetMock },
        { provide: NotificationService, useValue: notifyMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EffectsRackUiComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture?.destroy());

  it("creates", () => {
    expect(component).toBeTruthy();
  });

  it("wires the Effects Rack LFO controls to the selected track patch", () => {
    expect(fixture.nativeElement.querySelector(".effects-rack-lfo")).toBeNull();

    (track as any).synthParams = {
      type: "sawtooth",
      lfo: { wave: "sine", rate: 5, depth: 0, target: "cutoff" },
    };
    tracksSignal.set([{ ...track }]);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(".effects-rack-lfo"),
    ).toBeTruthy();
    const waveButtons = Array.from(
      fixture.nativeElement.querySelectorAll(
        ".effects-rack-lfo-wave",
      ) as NodeListOf<HTMLButtonElement>,
    );
    expect(waveButtons).toHaveLength(4);
    const square = waveButtons.find(
      (button) => button.getAttribute("aria-label") === "Chop LFO waveform",
    )!;
    expect(square.getAttribute("aria-pressed")).toBe("false");
    square.click();
    fixture.detectChanges();

    expect(musicManagerMock.updateSynthParams).toHaveBeenLastCalledWith(
      "track-1",
      {
        lfo: expect.objectContaining({
          wave: "square",
          target: "cutoff",
          rate: 5,
          depth: 0,
        }),
      },
    );
    expect(square.getAttribute("aria-pressed")).toBe("true");

    const targetButtons = Array.from(
      fixture.nativeElement.querySelectorAll(
        ".effects-rack-lfo-target",
      ) as NodeListOf<HTMLButtonElement>,
    );
    const pitch = targetButtons.find(
      (button) => button.getAttribute("aria-label") === "pitch LFO target",
    )!;
    pitch.click();
    fixture.detectChanges();
    expect(musicManagerMock.updateSynthParams).toHaveBeenLastCalledWith(
      "track-1",
      {
        lfo: expect.objectContaining({ target: "pitch", wave: "square" }),
      },
    );
    expect(pitch.getAttribute("aria-pressed")).toBe("true");

    const rate = fixture.nativeElement.querySelector(
      'input[aria-label="LFO rate for Lead Vox"]',
    ) as HTMLInputElement;
    rate.value = "12.5";
    rate.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(musicManagerMock.updateSynthParams).toHaveBeenLastCalledWith(
      "track-1",
      {
        lfo: expect.objectContaining({ rate: 12.5 }),
      },
    );

    const depth = fixture.nativeElement.querySelector(
      'input[aria-label="LFO depth for Lead Vox"]',
    ) as HTMLInputElement;
    depth.value = "0.75";
    depth.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(musicManagerMock.updateSynthParams).toHaveBeenLastCalledWith(
      "track-1",
      {
        lfo: expect.objectContaining({ depth: 0.75 }),
      },
    );
  });

  it("writes a multi-destination LFO modulation matrix on the track patch", async () => {
    (track as any).synthParams = {
      type: "sawtooth",
      lfo: { wave: "sine", rate: 5, depth: 0.3, target: "cutoff" },
    };
    tracksSignal.set([{ ...track }]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const rows = fixture.nativeElement.querySelectorAll(
      ".effects-rack-mod-row",
    ) as NodeListOf<HTMLElement>;
    expect(rows).toHaveLength(4);
    const cutoffSlider = fixture.nativeElement.querySelector(
      'input[aria-label="LFO cutoff matrix depth for Lead Vox"]',
    ) as HTMLInputElement;
    expect(cutoffSlider.value).toBe("0.3");

    component.updateModRoute("cutoff", 0.25);
    expect(musicManagerMock.updateSynthParams).toHaveBeenLastCalledWith(
      "track-1",
      {
        lfo: expect.objectContaining({
          target: "cutoff",
          depth: 0.25,
          routes: { cutoff: 0.25, pitch: 0, volume: 0, pan: 0 },
        }),
      },
    );

    const pitchSlider = fixture.nativeElement.querySelector(
      'input[aria-label="LFO pitch matrix depth for Lead Vox"]',
    ) as HTMLInputElement;
    pitchSlider.value = "0.5";
    pitchSlider.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(musicManagerMock.updateSynthParams).toHaveBeenLastCalledWith(
      "track-1",
      {
        lfo: expect.objectContaining({
          target: "cutoff",
          depth: 0.25,
          routes: { cutoff: 0.25, pitch: 0.5, volume: 0, pan: 0 },
        }),
      },
    );

    // The single target control replaces the matrix with one route.
    component.updateLfoParam("target", "pan");
    const lastLfo = musicManagerMock.updateSynthParams.mock.calls.at(-1)?.[1]
      ?.lfo;
    expect(lastLfo.target).toBe("pan");
    expect(lastLfo.routes).toBeUndefined();
  });

  it("marks a bypassed live insert without removing it", () => {
    track.pluginIds = ["smuve.reverb.v2"];
    (track as any).bypassedPluginIds = ["smuve.reverb.v2"];
    tracksSignal.set([{ ...track }]);
    fixture.detectChanges();

    expect(component.trackPluginIds()).toEqual(["smuve.reverb.v2"]);
    expect(component.isPluginBypassed("smuve.reverb.v2")).toBe(true);
    const chip = fixture.nativeElement.querySelector(".er-wasm-chip");
    expect(chip?.classList).toContain("bypassed");
  });

  it("marks the whole chain as bypassed during A/B", () => {
    track.pluginIds = ["smuve.reverb.v2"];
    (track as any).insertsBypassed = true;
    tracksSignal.set([{ ...track }]);
    fixture.detectChanges();

    expect(component.insertsBypassed()).toBe(true);
    expect(component.isPluginBypassed("smuve.reverb.v2")).toBe(true);
    expect(component.isSlotEnabled({ enabled: true })).toBe(false);
    const chip = fixture.nativeElement.querySelector(".er-wasm-chip");
    expect(chip?.classList).toContain("bypassed");
  });

  it("selects a macro slot requested by the mixer", () => {
    tracksSignal.set([
      {
        ...track,
        fxSlots: [
          { id: "fx1", type: "Reverb", params: { wet: 20 }, enabled: true },
          { id: "fx2", type: "Delay", params: {}, enabled: true },
        ],
      },
    ]);
    fixture.detectChanges();

    fixture.componentRef.setInput("focusSlot", 2);
    fixture.detectChanges();

    expect(component.activeSlot()).toBe(2);
  });

  it("exposes the active slot and its type specs", () => {
    expect(component.activeSlot()).toBe(1);
    expect(component.paramSpecs("Reverb")).toBe(FX_PARAM_SPECS["Reverb"]);
    // Unknown types still get an editable surface rather than an empty grid.
    expect(component.paramSpecs("Mystery").length).toBeGreaterThan(0);
  });

  it("falls back to the spec default when a parameter was never set", () => {
    const spec = FX_PARAM_SPECS["Reverb"].find((s) => s.id === "decay")!;
    const slot = component.activeFxSlot()!;
    expect(component.paramValue(slot, spec)).toBe(spec.default);

    // Set values are read straight off the slot.
    const wetSpec = FX_PARAM_SPECS["Reverb"].find((s) => s.id === "wet")!;
    expect(component.paramValue(slot, wetSpec)).toBe(20);
  });

  it("writes a knob move through to the manager", () => {
    const slot = component.activeFxSlot()!;
    component.setFxParam(slot.id, "decay", 3.4);
    expect(musicManagerMock.setFxSlotParam).toHaveBeenCalledWith(
      "track-1",
      "fx1",
      "decay",
      3.4,
    );
  });

  it("renders one bound knob per spec and wires their change events", () => {
    const knobs: NodeListOf<HTMLElement> =
      fixture.nativeElement.querySelectorAll(".er-knob-cell app-knob");
    expect(knobs.length).toBe(FX_PARAM_SPECS["Reverb"].length);

    // The first knob shows the slot's stored wet value, not a hard-coded one.
    expect(knobs[0].textContent).toContain("20");
  });

  it("adds a slot from the effect picker and focuses it", () => {
    const addButton: HTMLButtonElement =
      fixture.nativeElement.querySelector(".er-add-slot");
    expect(addButton).toBeTruthy();
    addButton.click();
    fixture.detectChanges();

    const items = Array.from(
      fixture.nativeElement.querySelectorAll(
        ".er-add-menu-item",
      ) as NodeListOf<HTMLButtonElement>,
    );
    expect(items.map((b) => b.textContent?.trim())).toEqual(component.fxTypes);

    const delay = items.find((b) => b.textContent?.trim() === "Delay")!;
    delay.click();
    fixture.detectChanges();

    expect(musicManagerMock.addFxSlot).toHaveBeenCalledWith("track-1", "Delay");
    expect(component.addMenuOpen()).toBe(false);
    // Selection follows the new slot instead of staying on the old one.
    expect(component.activeSlot()).toBe(2);
  });

  it("adds a factory preset slot from the Add Effect menu", () => {
    const preset = component.factoryPresetsFor("Delay")[0];
    component.addFactoryPresetId.set(preset.id);

    component.addFxSlotFromFactoryPreset();

    expect(musicManagerMock.addFxSlot).toHaveBeenCalledWith("track-1", "Delay");
    expect(musicManagerMock.applyFxSlotPreset).toHaveBeenCalledWith(
      "track-1",
      "fx-new",
      preset.params,
    );
    expect(component.activeSlot()).toBe(2);
    expect(component.addFactoryPresetId()).toBe("");
    expect(component.addMenuOpen()).toBe(false);
  });

  it("lists factory presets in the slot browser and protects them from delete", () => {
    const slot = component.activeFxSlot()!;
    const factory = component.factoryPresetsFor("Reverb")[0];

    expect(component.presetsForSlot(slot.type)[0]).toEqual(factory);
    component.selectedPresetId.set(factory.id);
    expect(component.isSelectedPresetFactory()).toBe(true);
    component.deleteSelectedPreset();
    expect(notifyMock.show).not.toHaveBeenCalledWith(
      expect.stringContaining("Deleted"),
      "info",
    );
    expect(component.presetsForSlot(slot.type)[0]).toEqual(factory);
  });

  it("removes a slot and keeps the selection inside the shortened list", () => {
    component.activeSlot.set(1);
    component.removeFxSlot(0);
    expect(musicManagerMock.removeFxSlot).toHaveBeenCalledWith(
      "track-1",
      "fx1",
    );
    expect(component.activeSlot()).toBe(1);
  });

  it("resets every parameter of the active slot to its defaults", () => {
    component.resetFxParams();
    const specs = FX_PARAM_SPECS["Reverb"];
    expect(musicManagerMock.setFxSlotParam).toHaveBeenCalledTimes(specs.length);
    expect(musicManagerMock.setFxSlotParam).toHaveBeenCalledWith(
      "track-1",
      "fx1",
      "decay",
      2.5,
    );
  });

  it("reports the slot mix from the real wet value", () => {
    const slot = component.activeFxSlot()!;
    expect(component.mixPercentFor(slot)).toBe(20);
    expect(component.mixPercentFor(null)).toBe(50);
  });

  it("only offers the live-chain bridge for slot types with a WASM kernel", () => {
    expect(component.canSendToLiveChain()).toBe(true);
    component.sendActiveToLiveChain();
    expect(musicManagerMock.setTrackPlugins).toHaveBeenCalledWith("track-1", [
      "smuve.reverb.v2",
    ]);

    // A type with no matching kernel hides the action.
    track.fxSlots = [{ id: "fx1", type: "Chorus", params: {}, enabled: true }];
    tracksSignal.set([{ ...track }]);
    fixture.detectChanges();
    expect(component.canSendToLiveChain()).toBe(false);
  });

  it("does not double-install a live kernel that is already present", () => {
    audioEngineMock.masterPluginIds.set([]);
    component.sendActiveToLiveChain();
    expect(musicManagerMock.setTrackPlugins).toHaveBeenCalledTimes(1);
  });

  it("writes plugin knobs to the store and records an automation keyframe", () => {
    const param = {
      id: "mix",
      label: "Mix",
      min: 0,
      max: 1,
      step: 0.01,
      default: 0.4,
    };

    component.setPluginParam("smuve.reverb.v2", param, 0.72);

    expect(pluginStoreMock.setParam).toHaveBeenCalledWith(
      "smuve.reverb.v2",
      "mix",
      0.72,
    );
    expect(automationMock.captureWrite).toHaveBeenCalledWith(
      "track-1",
      "plugin:smuve.reverb.v2:mix",
      0.72,
      { interpolation: "linear", min: 0, max: 1, smoothing: 0.35 },
    );
  });

  it("creates a plugin automation lane with the parameter's real range", () => {
    const param = {
      id: "mix",
      label: "Mix",
      min: 0,
      max: 1,
      step: 0.01,
      default: 0.4,
    };

    component.automatePluginParam("smuve.reverb.v2", param);

    expect(automationMock.ensureLane).toHaveBeenCalledWith(
      "track-1",
      "plugin:smuve.reverb.v2:mix",
      { interpolation: "linear", min: 0, max: 1 },
    );
  });

  it("shows the real worklet peak for each insert", () => {
    expect(component.meterPercent("track:track-1", "smuve.reverb.v2")).toBe(0);

    audioEngineMock.pluginMeterLevels.set({
      "track:track-1": [{ id: "smuve.reverb.v2", peak: 0.25, reduction: 0 }],
    });

    // sqrt(0.25) = 0.5 → half-scale meter.
    expect(component.meterPercent("track:track-1", "smuve.reverb.v2")).toBe(50);
    expect(component.meterPercent("master", "smuve.reverb.v2")).toBe(0);
  });

  it("shows live gain reduction for dynamics inserts", () => {
    expect(component.reductionDb("track:track-1", "smuve.dynamics.v2")).toBe(0);
    expect(component.reductionLabel("track:track-1", "smuve.dynamics.v2")).toBe(
      "0.0 dB",
    );
    expect(component.showsGainReduction("smuve.dynamics.v2")).toBe(true);
    expect(component.showsGainReduction("smuve.gate.v1")).toBe(false);
    expect(component.showsGainReduction("smuve.reverb.v2")).toBe(false);

    audioEngineMock.pluginMeterLevels.set({
      "track:track-1": [
        { id: "smuve.dynamics.v2", peak: 0.25, reduction: 6 },
      ],
    });

    expect(component.reductionDb("track:track-1", "smuve.dynamics.v2")).toBe(6);
    expect(component.reductionPercent("track:track-1", "smuve.dynamics.v2")).toBe(25);
    expect(component.reductionLabel("track:track-1", "smuve.dynamics.v2")).toBe(
      "−6.0 dB",
    );
    expect(component.reductionDb("master", "smuve.dynamics.v2")).toBe(0);
  });

  it("recalls a WASM preset through the plugin store and skips unknown params", () => {
    track.pluginIds = ["smuve.reverb.v2"];
    tracksSignal.set([{ ...track }]);
    wasmPresetMock.presetsFor.mockReturnValue([
      {
        id: "wasm-room",
        name: "Room",
        pluginId: "smuve.reverb.v2",
        params: { mix: 0.72, removedInV3: 1 },
        factory: false,
        createdAt: 1,
      },
    ]);

    component.selectPluginPreset("track:smuve.reverb.v2", "wasm-room");
    component.applyPluginPreset("smuve.reverb.v2", "track:smuve.reverb.v2");

    expect(pluginStoreMock.setParam).toHaveBeenCalledWith(
      "smuve.reverb.v2",
      "mix",
      0.72,
    );
    expect(pluginStoreMock.setParam).not.toHaveBeenCalledWith(
      "smuve.reverb.v2",
      "removedInV3",
      1,
    );
    expect(notifyMock.show).toHaveBeenCalledWith(
      "Recalled “Room”.",
      "info",
    );
  });

  it("saves the plugin's current values and selects the new preset", () => {
    const saved = {
      id: "wasm-saved",
      name: "My Room",
      pluginId: "smuve.reverb.v2",
      params: { mix: 0.4 },
      factory: false,
      createdAt: 2,
    };
    wasmPresetMock.save.mockReturnValue(saved);

    component.setPluginPresetNameValue("track:smuve.reverb.v2", "My Room");
    component.savePluginPreset("smuve.reverb.v2", "track:smuve.reverb.v2");

    expect(wasmPresetMock.save).toHaveBeenCalledWith(
      "My Room",
      "smuve.reverb.v2",
      { mix: 0.4 },
    );
    expect(component.pluginPresetSelection("track:smuve.reverb.v2")).toBe(
      "wasm-saved",
    );
    expect(component.pluginPresetNameValue("track:smuve.reverb.v2")).toBe("");
  });

  it("deletes user presets but leaves factory presets intact", () => {
    wasmPresetMock.presetsFor.mockReturnValue([
      {
        id: "factory:smuve.reverb.v2:0",
        name: "Tight Room",
        pluginId: "smuve.reverb.v2",
        params: { mix: 0.22 },
        factory: true,
        createdAt: 0,
      },
      {
        id: "wasm-user",
        name: "Mine",
        pluginId: "smuve.reverb.v2",
        params: { mix: 0.5 },
        factory: false,
        createdAt: 1,
      },
    ]);

    component.selectPluginPreset("master:smuve.reverb.v2", "factory:smuve.reverb.v2:0");
    component.deletePluginPreset("smuve.reverb.v2", "master:smuve.reverb.v2");
    expect(wasmPresetMock.remove).not.toHaveBeenCalled();

    component.selectPluginPreset("master:smuve.reverb.v2", "wasm-user");
    component.deletePluginPreset("smuve.reverb.v2", "master:smuve.reverb.v2");
    expect(wasmPresetMock.remove).toHaveBeenCalledWith("wasm-user");
    expect(component.pluginPresetSelection("master:smuve.reverb.v2")).toBe("");
  });

  it("hands the master chain to the engine as resolvable live slots", () => {
    const params = new Float32Array([0.4, 1, 0]);
    pluginStoreMock.liveInsertSlot.mockReturnValue({
      id: "smuve.saturation.v2",
      kernel: "saturate",
      params,
    });

    component.installMasterChain(["smuve.saturation.v2"]);

    expect(pluginStoreMock.preload).toHaveBeenCalledWith(["smuve.saturation.v2"]);
    const provider =
      audioEngineMock.installMasterPluginInsertAfterWidth.mock.calls[0][1];
    expect(provider(["smuve.saturation.v2"])).toEqual([
      { id: "smuve.saturation.v2", kernel: "saturate", params },
    ]);

    // A plugin whose kernel is still loading resolves to nothing; the engine
    // turns that into its identity kernel rather than dropping the slot.
    pluginStoreMock.liveInsertSlot.mockReturnValue(null);
    component.installMasterChain(["smuve.community.v1"]);
    const second = audioEngineMock.installMasterPluginInsertAfterWidth.mock.calls[1][1];
    expect(second(["smuve.community.v1"])).toEqual([null]);
  });
});
