import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { AutomationService } from "./automation.service";
import { AudioEngineService } from "../services/audio-engine.service";
import { PluginStoreService } from "../services/plugin-store.service";
import { AutomationLaneGuardService } from "../services/automation-lane-guard.service";
import { VcaBusService } from "./vca-bus.service";

describe("AutomationService", () => {
  let service: AutomationService;
  const isPlaying = signal(false);
  const visualStep = signal(0);
  const tempo = signal(120);
  const engineMock = {
    applyProductionParameter: jest.fn(),
    captureAutomationFallback: jest.fn(),
    restoreAutomationFallback: jest.fn(),
    setMasterReverbWet: jest.fn(),
    setMasterEchoWet: jest.fn(),
    setVcaMultiplier: jest.fn(),
    isPlaying,
    visualStep,
    tempo,
  };
  const pluginStoreMock = {
    setParam: jest.fn(),
    rememberParamFallback: jest.fn(),
    restoreParamFallback: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    isPlaying.set(false);
    visualStep.set(0);
    tempo.set(120);
    TestBed.configureTestingModule({
      providers: [
        AutomationService,
        { provide: AudioEngineService, useValue: engineMock },
        { provide: PluginStoreService, useValue: pluginStoreMock },
        VcaBusService,
      ],
    });
    service = TestBed.inject(AutomationService);
  });

  it("interpolates with smooth mode and applies to engine", () => {
    const lane = service.addLane("1", "gain", { interpolation: "smooth" });
    service.addPoint(lane.id, 0, 0.2);
    service.addPoint(lane.id, 1, 0.8);

    service.applyAutomation(0.5, 0.1);

    expect(engineMock.applyProductionParameter).toHaveBeenCalled();
    const [, , value] = engineMock.applyProductionParameter.mock.calls[0];
    expect(value).toBeGreaterThan(0.2);
    expect(value).toBeLessThan(0.8);
  });

  it("eases a bezier lane across the whole segment", () => {
    const lane = service.addLane("1", "gain", { interpolation: "bezier" });
    service.addPoint(lane.id, 0, 0);
    service.addPoint(lane.id, 4, 1);

    const at = (time: number) => service.getValueAtTime(lane.id, time)!;

    expect(at(0)).toBeCloseTo(0, 5);
    expect(at(4)).toBeCloseTo(1, 5);
    // The lookup used to mix a normalised time into an absolute-time curve,
    // pinning the lane to its start value until the endpoint snapped.
    expect(at(2)).toBeCloseTo(0.5, 1);
    expect(at(1)).toBeGreaterThan(0.1);
    expect(at(1)).toBeLessThan(0.35);
    expect(at(3)).toBeGreaterThan(0.65);
    expect(at(3)).toBeLessThan(0.9);
    expect(at(1)).toBeLessThan(at(2));
    expect(at(2)).toBeLessThan(at(3));
  });

  it("samples CC lanes into the normalized curve a voice consumes", () => {
    for (const parameter of [
      "cc_modulation",
      "cc_expression",
      "cc_pan",
      "cc_cutoff",
      "cc_pitchbend",
    ]) {
      const lane = service.addLane("1", parameter, { min: 0, max: 127 });
      service.addPoint(lane.id, 0, 0);
      service.addPoint(lane.id, 1, 127);
    }

    const curve = service.sampleCcCurve("1", 0, 1, 0.25);
    expect(curve.length).toBeGreaterThan(2);
    expect(curve[0]).toMatchObject({
      modulation: 0,
      expression: 0,
      pan: -1,
      cutoff: 20,
      pitchBend: -1,
    });
    expect(curve[curve.length - 1].modulation).toBeCloseTo(1, 5);
    expect(curve[curve.length - 1].expression).toBeCloseTo(1, 5);
    expect(curve[curve.length - 1].pan).toBeCloseTo(1, 5);
    expect(curve[curve.length - 1].cutoff).toBeCloseTo(20000, 3);
    expect(curve[curve.length - 1].pitchBend).toBeCloseTo(1, 5);
  });

  it("keeps cc_ lane names off the mixer bridge", () => {
    const lane = service.addLane("1", "cc_cutoff", { min: 0, max: 127 });
    service.addPoint(lane.id, 0, 64);

    service.applyAutomation(0, 0.1);

    expect(engineMock.applyProductionParameter).not.toHaveBeenCalled();
  });

  it("routes plugin lanes to the plugin store, not the mixer", () => {
    const lane = service.addLane("1", "plugin:smuve.reverb.v2:mix", {
      min: 0,
      max: 1,
    });
    service.addPoint(lane.id, 0, 0);
    service.addPoint(lane.id, 1, 1);

    service.applyAutomation(0.5, 0.05);

    expect(pluginStoreMock.setParam).toHaveBeenCalledWith(
      "smuve.reverb.v2",
      "mix",
      expect.closeTo(0.5, 2),
    );
    // The mixer bridge must not also receive a parameter named
    // `plugin:smuve.reverb.v2:mix`; that would be a no-op at best.
    expect(engineMock.applyProductionParameter).not.toHaveBeenCalled();
  });

  it("supports macro + modulation mapped to lane", () => {
    const lane = service.addLane("2", "pan", {
      min: -1,
      max: 1,
      modulationDepth: 0.3,
    });
    service.addPoint(lane.id, 0, 0);
    service.addPoint(lane.id, 1, 0.5);

    const lfo = service.createModulationSource("lfo", {
      amount: 0.2,
      rateHz: 2,
    });
    service.mapModulationToLane(lfo.id, lane.id);

    const macro = service.createMacro("Build");
    service.mapMacroToLane(macro.id, lane.id, 0.5);
    service.setLaneEnabled(lane.id, true);
    service.setLaneInterpolation(lane.id, "linear");
    service.lanes.update((lanes) =>
      lanes.map((l) => (l.id === lane.id ? { ...l, macroId: macro.id } : l)),
    );
    service.setMacroValue(macro.id, 1);

    service.applyAutomation(0.25, 0.05);
    const call = engineMock.applyProductionParameter.mock.calls[0];
    expect(call[0]).toBe("2");
    expect(call[1]).toBe("pan");
    expect(call[2]).toBeLessThanOrEqual(1);
    expect(call[2]).toBeGreaterThanOrEqual(-1);
  });

  it("samples a lane with its macro bias for the offline bounce", () => {
    const lane = service.addLane("3", "volume", {
      min: 0,
      max: 1,
      modulationDepth: 1,
    });
    service.addPoint(lane.id, 0, 0.4);
    service.addPoint(lane.id, 2, 0.4);

    // The bounce has no transport steps to hang automation off, so it reads
    // the same curve playback would have evaluated at that song time.
    expect(service.sampleLane(lane.id, 1)).toBeCloseTo(0.4, 5);
    expect(service.sampleLane("missing-lane", 1)).toBeNull();

    const macro = service.createMacro("Bias");
    service.mapMacroToLane(macro.id, lane.id, 0.5);
    service.lanes.update((lanes) =>
      lanes.map((l) => (l.id === lane.id ? { ...l, macroId: macro.id } : l)),
    );
    service.setMacroValue(macro.id, 1);

    expect(service.sampleLane(lane.id, 1)).toBeCloseTo(0.9, 5);
  });

  it("reads the curves as the transport advances", () => {
    const lane = service.addLane("1", "gain");
    service.addPoint(lane.id, 0, 0.2);
    service.addPoint(lane.id, 1, 0.8);

    // Stopped: no writes to the engine.
    TestBed.tick();
    expect(engineMock.applyProductionParameter).not.toHaveBeenCalled();

    isPlaying.set(true);
    // 120 BPM, 4 steps per beat → step 4 is half a second in.
    visualStep.set(4);
    TestBed.tick();
    expect(engineMock.applyProductionParameter).toHaveBeenCalledTimes(1);
    const [trackId, parameter, value] = engineMock.applyProductionParameter.mock
      .calls[0];
    expect(trackId).toBe("1");
    expect(parameter).toBe("gain");
    expect(value).toBeCloseTo(0.5, 2);

    // Advancing repeats on the same step must not re-fire the whole curve.
    TestBed.tick();
    expect(engineMock.applyProductionParameter).toHaveBeenCalledTimes(1);
  });

  it("snaps the first width lane value when playback starts", () => {
    const lane = service.addLane("1", "stereoWidth", { min: -1, max: 1 });
    service.addPoint(lane.id, 0, -1);
    service.addPoint(lane.id, 2, 1);

    isPlaying.set(true);
    visualStep.set(0);
    TestBed.tick();

    expect(engineMock.applyProductionParameter).toHaveBeenCalledWith(
      "1",
      "stereoWidth",
      -1,
      0.125,
      true,
    );
  });

  it("maps transport steps to seconds at the current tempo", () => {
    tempo.set(120);
    expect(service.timeAtStep(16)).toBeCloseTo(2, 5);
    tempo.set(60);
    expect(service.timeAtStep(16)).toBeCloseTo(4, 5);
  });

  it("follows the engine tempo map when mapping steps to seconds", () => {
    tempo.set(120);
    (engineMock as any).secondsBetweenSteps = (start: number, end: number) =>
      (end - start) * 0.25;
    try {
      expect(service.timeAtStep(16)).toBeCloseTo(4, 5);
    } finally {
      delete (engineMock as any).secondsBetweenSteps;
    }
  });

  it("switches a step-interpolated lane exactly at the next keyframe", () => {
    const lane = service.addLane("1", "stereoWidth", {
      interpolation: "step",
      min: -1,
      max: 1,
    });
    service.addPoint(lane.id, 0, -1);
    service.addPoint(lane.id, 2, 1);

    expect(service.getValueAtTime(lane.id, 1.99)).toBeCloseTo(-1, 5);
    expect(service.getValueAtTime(lane.id, 2)).toBeCloseTo(1, 5);
    expect(service.sampleLane(lane.id, 2)).toBeCloseTo(1, 5);
  });

  it("only records automation while write is armed and playing", () => {
    isPlaying.set(true);
    visualStep.set(4);

    expect(service.captureWrite("t1", "gain", 0.5)).toBe(false);
    expect(service.lanes()).toHaveLength(0);

    service.setWriteEnabled(true);
    expect(service.captureWrite("t1", "gain", 0.5)).toBe(true);

    const lane = service.lanes()[0];
    expect(lane.target).toMatchObject({ trackId: "t1", parameter: "gain" });
    expect(lane.points).toHaveLength(1);
    expect(lane.points[0].time).toBeCloseTo(service.timeAtStep(4), 5);
    expect(lane.points[0].value).toBe(0.5);
  });

  it("captures the first plugin write with the parameter's real range", () => {
    isPlaying.set(true);
    visualStep.set(2);
    service.setWriteEnabled(true);

    expect(
      service.captureWrite("t1", "plugin:smuve.dynamics.v2:thresholdDb", -36, {
        min: -60,
        max: 0,
      }),
    ).toBe(true);

    const lane = service.lanes()[0];
    expect(lane.target).toMatchObject({
      parameter: "plugin:smuve.dynamics.v2:thresholdDb",
      min: -60,
      max: 0,
    });
    // The value must survive instead of being clamped into a 0..1 default.
    expect(lane.points[0].value).toBe(-36);
  });

  it("collapses a drag inside one step and clamps to the lane range", () => {
    isPlaying.set(true);
    visualStep.set(8);
    service.setWriteEnabled(true);

    service.captureWrite("t1", "gain", 0.4);
    service.captureWrite("t1", "gain", 0.9);
    const lane = service.lanes()[0];
    // Same step → one keyframe, holding the latest value.
    expect(lane.points).toHaveLength(1);
    expect(lane.points[0].value).toBe(0.9);

    visualStep.set(9);
    service.captureWrite("t1", "gain", 5);
    expect(service.lanes()[0].points).toHaveLength(2);
    expect(service.lanes()[0].points[1].value).toBe(5);
  });

  it("does not record while the transport is stopped", () => {
    service.setWriteEnabled(true);
    expect(service.captureWrite("t1", "gain", 0.7)).toBe(false);
    expect(service.lanes()).toHaveLength(0);
  });

  it("routes VCA lanes to every assigned channel and honors bus mute", () => {
    const vca = TestBed.inject(VcaBusService);
    vca.replaceRouting([], {});
    const bus = vca.createBus("Drums");
    vca.assignTrack("track-1", bus.id);
    const lane = service.addLane(`vca:${bus.id}`, "vca", {
      min: 0,
      max: 1.5,
    });
    service.addPoint(lane.id, 0, 0.25);
    service.addPoint(lane.id, 1, 1.25);

    try {
      service.applyAutomation(0.5, 0.05);
      expect(engineMock.setVcaMultiplier).toHaveBeenCalledWith(
        "track-1",
        expect.closeTo(0.75, 2),
      );

      engineMock.setVcaMultiplier.mockClear();
      vca.toggleBusMute(bus.id);
      service.applyAutomation(0.5, 0.05);
      expect(engineMock.setVcaMultiplier).toHaveBeenCalledWith("track-1", 0);
    } finally {
      vca.replaceRouting([], {});
    }
  });

  it("routes aux-return trim lanes to the live wet returns", () => {
    const reverb = service.addLane("aux:reverb", "volume", {
      min: 0,
      max: 1,
    });
    service.addPoint(reverb.id, 0, 0.2);
    service.addPoint(reverb.id, 1, 0.8);
    const echo = service.addLane("aux:echo", "volume", { min: 0, max: 1 });
    service.addPoint(echo.id, 0, 0.2);
    service.addPoint(echo.id, 1, 0.8);

    service.applyAutomation(0.5, 0.05);

    expect(engineMock.setMasterReverbWet).toHaveBeenCalledWith(
      expect.closeTo(0.5, 2),
    );
    expect(engineMock.setMasterEchoWet).toHaveBeenCalledWith(
      expect.closeTo(0.5, 2),
    );
    // Aux lanes are a return-trim bridge, not a no-op track parameter.
    expect(engineMock.applyProductionParameter).not.toHaveBeenCalled();
  });

  it("bypasses the live guard while applying its own lanes", () => {
    const guard = TestBed.inject(AutomationLaneGuardService);
    const lane = service.addLane("master", "volume", { min: 0, max: 1 });
    service.addPoint(lane.id, 0, 0.5);
    expect(guard.hasActiveMasterLane("volume")).toBe(true);
    let guardSeenInside = true;
    engineMock.applyProductionParameter.mockImplementationOnce(() => {
      guardSeenInside = guard.hasActiveMasterLane("volume");
    });

    service.applyAutomation(0, 0.05);

    expect(engineMock.applyProductionParameter).toHaveBeenCalledWith(
      "master",
      "volume",
      0.5,
      0.05,
    );
    expect(guardSeenInside).toBe(false);
    expect(guard.hasActiveMasterLane("volume")).toBe(true);
  });

  it("restores a track fallback when its lane stops owning the value", () => {
    const fallback = jest.fn();
    service.registerTrackFallbackHandler(fallback);
    const lane = service.addLane("track-1", "gain", { min: 0, max: 1 });
    service.addPoint(lane.id, 0, 0.5);
    const sendLane = service.addLane("track-1", "sendA", { min: 0, max: 1 });
    service.addPoint(sendLane.id, 0, 0.2);

    service.removeLane(lane.id);
    expect(fallback).toHaveBeenCalledWith("track-1", "gain");

    fallback.mockClear();
    service.hydrateSnapshot({ lanes: [] });
    expect(fallback).toHaveBeenCalledWith("track-1", "sendA");
  });

  it("routes master and aux fallbacks to the engine only when no lane owns them", () => {
    const volume = service.addLane("master", "volume", { min: 0, max: 1 });
    service.addPoint(volume.id, 0, 0.5);
    const gain = service.addLane("master", "gain", { min: 0, max: 1 });
    service.addPoint(gain.id, 0, 0.4);
    const reverb = service.addLane("aux:reverb", "volume", { min: 0, max: 1 });
    service.addPoint(reverb.id, 0, 0.8);
    const echo = service.addLane("aux:echo", "volume", { min: 0, max: 1 });
    service.addPoint(echo.id, 0, 0.6);

    service.applyAutomation(0, 0.05);
    expect(engineMock.captureAutomationFallback).toHaveBeenCalledWith(
      "master",
      "volume",
    );
    expect(engineMock.captureAutomationFallback).toHaveBeenCalledWith(
      "master",
      "gain",
    );
    expect(engineMock.captureAutomationFallback).toHaveBeenCalledWith(
      "aux:reverb",
      "volume",
    );
    expect(engineMock.captureAutomationFallback).toHaveBeenCalledWith(
      "aux:echo",
      "volume",
    );

    service.removeLane(volume.id);
    expect(engineMock.restoreAutomationFallback).not.toHaveBeenCalled();

    service.removeLane(gain.id);
    expect(engineMock.restoreAutomationFallback).toHaveBeenCalledWith(
      "master",
      "gain",
    );

    service.setLaneEnabled(reverb.id, false);
    expect(engineMock.restoreAutomationFallback).toHaveBeenCalledWith(
      "aux:reverb",
      "volume",
    );
    service.setPoints(echo.id, []);
    expect(engineMock.restoreAutomationFallback).toHaveBeenCalledWith(
      "aux:echo",
      "volume",
    );
  });

  it("routes plugin fallback restore only after the last owning lane stops", () => {
    const parameter = "plugin:smuve.reverb.v2:mix";
    const laneA = service.addLane("track-1", parameter, { min: 0, max: 1 });
    service.addPoint(laneA.id, 0, 0.4);
    const laneB = service.addLane("track-2", parameter, { min: 0, max: 1 });
    service.addPoint(laneB.id, 0, 0.7);

    service.applyAutomation(0, 0.05);
    expect(pluginStoreMock.rememberParamFallback).toHaveBeenCalledWith(
      "smuve.reverb.v2",
      "mix",
    );
    expect(pluginStoreMock.setParam).toHaveBeenCalled();

    service.removeLane(laneA.id);
    expect(pluginStoreMock.restoreParamFallback).not.toHaveBeenCalled();
    service.removeLane(laneB.id);
    expect(pluginStoreMock.restoreParamFallback).toHaveBeenCalledWith(
      "smuve.reverb.v2",
      "mix",
    );
  });

  it("restores the saved VCA bus fader when its lane is disabled or removed", () => {
    const vca = TestBed.inject(VcaBusService);
    vca.replaceRouting([], {});
    const bus = vca.createBus("Drums");
    vca.assignTrack("track-1", bus.id);
    vca.setBusFader(bus.id, 0.65);
    const lane = service.addLane(`vca:${bus.id}`, "vca", {
      min: 0,
      max: 1.5,
    });
    service.addPoint(lane.id, 0, 0.25);
    service.addPoint(lane.id, 1, 1.25);

    try {
      service.applyAutomation(0.5, 0.05);
      engineMock.setVcaMultiplier.mockClear();
      service.setLaneEnabled(lane.id, false);
      expect(engineMock.setVcaMultiplier).toHaveBeenCalledWith(
        "track-1",
        0.65,
      );

      service.setLaneEnabled(lane.id, true);
      vca.toggleBusMute(bus.id);
      engineMock.setVcaMultiplier.mockClear();
      service.removeLane(lane.id);
      expect(engineMock.setVcaMultiplier).toHaveBeenCalledWith("track-1", 0);
    } finally {
      vca.replaceRouting([], {});
    }
  });

  it("supports snapshot hydration", () => {
    const lane = service.addLane("3", "tempo");
    service.addPoint(lane.id, 0, 120);
    const snapshot = service.getSnapshot();

    service.removeLane(lane.id);
    expect(service.lanes().length).toBe(0);

    service.hydrateSnapshot(snapshot);
    expect(service.lanes().length).toBe(1);
    expect(service.lanes()[0].target.parameter).toBe("tempo");
  });
});
