import { TestBed } from "@angular/core/testing";
import { signal } from "@angular/core";
import { MasteringSuiteComponent } from "./mastering-suite.component";
import { AudioEngineService } from "../../services/audio-engine.service";
import { ExportService } from "../../services/export.service";
import { AiService } from "../../services/ai.service";
import { UIService } from "../../services/ui.service";
import { HapticService } from "../../services/haptic.service";
import { SnackbarService } from "../../services/snackbar.service";
import { AiMixAssistantService } from "../effects/ai-mix-assistant.service";
import { PluginStoreService } from "../../services/plugin-store.service";
import { MusicManagerService } from "../../services/music-manager.service";
import { makeWavBlob } from "../../testing/mocks/wav-fixture";

/** BS.1770-style stats `ExportService.analyzeBuffer` returns. */
const refStats = {
  peakDb: -0.2,
  truePeakDb: -0.1,
  rmsDb: -16,
  lufs: -14,
  lra: 6.5,
  correlation: 1,
  durationSec: 180,
  sampleCount: 180 * 44100,
};

function fakeFile(name = "ref.wav"): File {
  return {
    name,
    arrayBuffer: async () => new ArrayBuffer(8),
  } as unknown as File;
}

function fakeInputEvent(file: File): Event {
  const input: any = { files: [file], value: "C:\\fake\\ref.wav" };
  return { target: input } as unknown as Event;
}

describe("MasteringSuite reference A/B", () => {
  let component: MasteringSuiteComponent;
  let engineMock: any;
  let analyzeBuffer: jest.Mock;
  let snack: any;
  let haptic: any;

  beforeEach(() => {
    engineMock = {
      ctx: {
        decodeAudioData: jest
          .fn()
          .mockResolvedValue({ duration: 180 } as unknown as AudioBuffer),
      },
      outputLufs: signal(-12),
      outputTruePeak: signal(-1),
      masterWorkletTruePeak: signal(-0.8),
      masterWorkletTruePeakOver: signal(true),
      outputLra: signal(4),
      outputCorrelation: signal(1),
      auditionPlaying: signal(false),
      auditionProgress: signal(0),
      auditionDuration: signal(0),
      playAudition: jest.fn(),
      stopAudition: jest.fn(),
      setMasterMakeupDb: jest.fn(),
      getMasterMakeupDb: jest.fn(() => 0),
      setMasteringTargets: jest.fn(),
      getMasteringTargets: jest.fn(() => ({ lufs: -14, truePeak: -1 })),
      getCompressorSettings: jest.fn(() => ({ threshold: -16, ratio: 3 })),
      configureCompressor: jest.fn(),
      setMasteringBands: jest.fn(),
    };
    analyzeBuffer = jest.fn().mockReturnValue(refStats);
    snack = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
    haptic = { light: jest.fn(), medium: jest.fn(), heavy: jest.fn() };

    TestBed.configureTestingModule({
      imports: [MasteringSuiteComponent],
      providers: [
        { provide: AudioEngineService, useValue: engineMock },
        {
          provide: ExportService,
          useValue: { analyzeBuffer },
        },
        { provide: AiService, useValue: {} },
        { provide: UIService, useValue: {} },
        { provide: HapticService, useValue: haptic },
        { provide: SnackbarService, useValue: snack },
        { provide: AiMixAssistantService, useValue: {} },
        { provide: PluginStoreService, useValue: {} },
        { provide: MusicManagerService, useValue: {} },
      ],
    });
    component = TestBed.createComponent(MasteringSuiteComponent).componentInstance;
  });

  it("exposes the master worklet 4x true-peak readout and over-ceiling flag", () => {
    expect(component.masterWorkletTruePeak()).toBe(-0.8);
    expect(component.masterWorkletTruePeakOver()).toBe(true);
  });

  it("decodes and measures a picked reference with the shared meter", async () => {
    await component.onReferenceChosen(fakeInputEvent(fakeFile()));

    expect(component.isReferenceLoaded()).toBe(true);
    expect(component.referenceName()).toBe("ref.wav");
    expect(component.referenceStats()).toEqual({
      peakDb: -0.2,
      truePeakDb: -0.1,
      rmsDb: -16,
      lufs: -14,
      lra: 6.5,
      durationSec: 180,
    });
    expect(analyzeBuffer).toHaveBeenCalledTimes(1);
    expect(snack.success).toHaveBeenCalled();
    expect(component.referenceBusy()).toBe(false);
  });

  it("clears stale state and reports when decoding fails", async () => {
    engineMock.ctx.decodeAudioData.mockRejectedValueOnce(
      new Error("Not a wave file"),
    );
    await component.onReferenceChosen(fakeInputEvent(fakeFile("broken.mp3")));

    expect(component.isReferenceLoaded()).toBe(false);
    expect(component.referenceName()).toBeNull();
    expect(snack.error).toHaveBeenCalledWith("Reference import failed · not a wave file");
    expect(component.referenceBusy()).toBe(false);
  });

  it("reports the loudness delta from the same meter that grades the master", async () => {
    expect(component.referenceDeltaDb()).toBeNull(); // no reference yet

    await component.onReferenceChosen(fakeInputEvent(fakeFile()));

    // Reference −14 LUFS, master measured −12 → the master is 2 dB too loud.
    expect(component.referenceDeltaDb()).toBe(-2);
    engineMock.outputLufs.set(-17);
    expect(component.referenceDeltaDb()).toBe(3);
  });

  it("matches loudness through the master makeup stage and clears it on reset", async () => {
    await component.onReferenceChosen(fakeInputEvent(fakeFile()));

    // Master −12, reference −14 → apply −2 dB.
    component.matchReferenceLoudness();
    expect(engineMock.setMasterMakeupDb).toHaveBeenCalledWith(-2);

    component.clearReference();
    expect(engineMock.setMasterMakeupDb).toHaveBeenLastCalledWith(0);
    expect(component.isReferenceLoaded()).toBe(false);
    expect(component.referenceName()).toBeNull();
  });

  it("refuses to match against an unmeasured master", async () => {
    engineMock.outputLufs.set(-70); // meter has not rolled yet
    await component.onReferenceChosen(fakeInputEvent(fakeFile()));

    component.matchReferenceLoudness();
    expect(engineMock.setMasterMakeupDb).not.toHaveBeenCalled();
    expect(snack.info).toHaveBeenCalledWith(expect.stringContaining("Roll the transport"));
  });

  it("A/B auditions the reference through the existing audition path", async () => {
    await component.onReferenceChosen(fakeInputEvent(fakeFile()));
    component.toggleReferenceAudition();
    expect(engineMock.playAudition).toHaveBeenCalledTimes(1);
    expect(engineMock.playAudition.mock.calls[0][0]).toBeTruthy();

    engineMock.auditionPlaying.set(true);
    component.toggleReferenceAudition();
    expect(engineMock.stopAudition).toHaveBeenCalledTimes(1);
  });

  it("measures and auditions a readable WAV reference without decoding it", async () => {
    const blob = makeWavBlob(1, 8000, 1);
    const arrayBuffer = jest.fn(async () => new ArrayBuffer(8));
    const file = {
      name: "ref.wav",
      size: blob.size,
      slice: blob.slice.bind(blob),
      arrayBuffer,
    } as unknown as File;
    const decodeAudioData = jest
      .fn()
      .mockRejectedValue(new Error("readable reference must not decode"));
    engineMock.ctx.decodeAudioData = decodeAudioData;
    engineMock.ctx.destination = {};
    engineMock.ctx.currentTime = 0;
    engineMock.ctx.state = "running";
    const gainNode = {
      gain: { value: 0 },
      connect: jest.fn(),
      disconnect: jest.fn(),
    };
    engineMock.ctx.createGain = jest.fn(() => gainNode);
    engineMock.ctx.createBuffer = jest.fn(
      (channels: number, length: number, sampleRate: number) => ({
        numberOfChannels: channels,
        length,
        sampleRate,
        getChannelData: () => new Float32Array(length),
      }),
    );
    const created: any[] = [];
    engineMock.ctx.createBufferSource = jest.fn(() => {
      const node: any = {
        buffer: null,
        connect: jest.fn(),
        disconnect: jest.fn(),
        onended: null,
        start: jest.fn(),
        stop: jest.fn(),
      };
      created.push(node);
      return node;
    });

    await component.onReferenceChosen(fakeInputEvent(file));

    expect(decodeAudioData).not.toHaveBeenCalled();
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(analyzeBuffer).not.toHaveBeenCalled();
    expect(component.isReferenceLoaded()).toBe(true);
    expect(component.referenceName()).toBe("ref.wav");
    const stats = component.referenceStats()!;
    expect(stats.durationSec).toBeCloseTo(1, 2);
    expect(stats.peakDb).toBeCloseTo(-10.5, 1);
    expect(stats.lufs).toBeLessThan(0);
    expect(stats.lufs).toBeGreaterThan(-40);
    expect(Number.isFinite(stats.truePeakDb)).toBe(true);
    expect(stats.truePeakDb).toBeGreaterThanOrEqual(stats.peakDb);
    expect(component.referenceSpectrum()).toHaveLength(9);

    await component.toggleReferenceAudition();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(decodeAudioData).not.toHaveBeenCalled();
    expect(engineMock.playAudition).not.toHaveBeenCalled();
    expect(engineMock.auditionPlaying()).toBe(true);
    expect(engineMock.ctx.createBufferSource).toHaveBeenCalled();
    expect(created[0].start).toHaveBeenCalled();

    await component.toggleReferenceAudition();

    expect(engineMock.auditionPlaying()).toBe(false);
    expect(created[0].stop).toHaveBeenCalled();
    expect(gainNode.disconnect).toHaveBeenCalled();
  });

  describe("delivery targets", () => {
    it("options cover the platforms that bill masters against LUFS", () => {
      expect(
        component.deliveryTargets.map((t) => [t.id, t.targetLufs, t.ceilingDbtp]),
      ).toEqual([
        ["spotify", -14, -1],
        ["apple", -16, -1],
        ["youtube", -14, -1],
        ["podcast", -16, -1.5],
        ["club", -9, -0.3],
        ["cd", -9, -0.1],
      ]);
    });

    it("conforms a target carried in from the export review", () => {
      const fixture = TestBed.createComponent(MasteringSuiteComponent);

      fixture.componentRef.setInput("deliveryTargetRequest", {
        targetId: "cd",
        at: 1,
      });

      expect(fixture.componentInstance.activeDeliveryTargetId()).toBe("cd");
      expect(fixture.componentInstance.targetLufs()).toBe(-9);
      expect(fixture.componentInstance.safeCeiling()).toBe(-0.1);
      expect(engineMock.setMasteringTargets).toHaveBeenCalledWith({
        lufs: -9,
        truePeak: -0.1,
      });
    });

    it("conforms the target, the ceiling, and highlights the chip", () => {
      component.applyDeliveryTarget("apple");

      expect(component.targetLufs()).toBe(-16);
      expect(component.safeCeiling()).toBe(-1);
      expect(engineMock.setMasteringTargets).toHaveBeenCalledWith({
        lufs: -16,
        truePeak: -1,
      });
      expect(component.activeDeliveryTargetId()).toBe("apple");
      // platform spec beats a genre preset
      expect(component.activePresetId()).toBeNull();
    });

    it("applies the measured shortfall as makeup once a render exists", () => {
      component.renderedLufs.set(-11.4);
      component.applyDeliveryTarget("spotify"); // −14 target

      expect(engineMock.setMasterMakeupDb).toHaveBeenCalledWith(-2.6);
      expect(snack.success).toHaveBeenCalledWith(
        expect.stringContaining("makeup -2.6 dB"),
      );
    });

    it("asks for a render instead of guessing when nothing is measured", () => {
      component.applyDeliveryTarget("club");
      expect(engineMock.setMasterMakeupDb).not.toHaveBeenCalled();
      expect(snack.success).toHaveBeenCalledWith(
        expect.stringContaining("render to measure the delta"),
      );
    });

    it("ignores unknown ids silently (defence against stale bindings)", () => {
      component.applyDeliveryTarget("napster");
      expect(engineMock.setMasteringTargets).not.toHaveBeenCalled();
      expect(component.activeDeliveryTargetId()).toBeNull();
    });
  });

  describe("mastering presets", () => {
    const bandGains = () => component.bands().map((b) => b.gain);
    const preset = (id: string) =>
      component.presets.find((p) => p.id === id)!;

    it("applies a preset as an absolute shape over the pre-preset EQ", () => {
      component.applyPreset(preset("streaming"));

      // Initial bands: -1.2 / -0.5 / 0 / +0.8 / +1.5 dB.
      expect(bandGains()).toEqual([-1.8, -0.8, 0, 1.2, 2.1]);
      expect(component.targetLufs()).toBe(-14);
      expect(component.safeCeiling()).toBe(-1);
      expect(component.activePresetId()).toBe("streaming");
    });

    it("is idempotent when the same preset is tapped again", () => {
      component.applyPreset(preset("streaming"));
      const once = bandGains();

      component.applyPreset(preset("streaming"));

      expect(bandGains()).toEqual(once);
    });

    it("switches presets without stacking the previous shape", () => {
      component.applyPreset(preset("streaming"));
      component.applyPreset(preset("club"));

      // Club deltas over the same anchor, not over the streaming result.
      expect(bandGains()).toEqual([-0.2, -0.5, -0.4, 1.6, 2.7]);
      expect(component.activePresetId()).toBe("club");
    });

    it("resets the EQ and compressor to the pre-preset anchor", () => {
      component.applyPreset(preset("streaming"));
      component.applyPreset(preset("club"));
      expect(component.presetEqActive()).toBe(true);

      component.resetPresetEq();

      expect(bandGains()).toEqual([-1.2, -0.5, 0, 0.8, 1.5]);
      expect(component.bands().map((b) => [b.threshold, b.ratio])).toEqual([
        [-12.4, 4.1],
        [-8.1, 2.5],
        [-2.4, 1.8],
        [-4.2, 2.1],
        [-1.2, 1.5],
      ]);
      // The second preset must not overwrite the compressor anchor.
      expect(engineMock.configureCompressor).toHaveBeenLastCalledWith({
        threshold: -16,
        ratio: 3,
      });
      expect(component.activePresetId()).toBeNull();
      expect(component.presetEqActive()).toBe(false);
      expect(snack.info).toHaveBeenCalledWith(
        "Mastering EQ and compressor reset to pre-preset settings",
      );
      // The engine expands a global compressor call across all bands, so the
      // per-band state must be pushed last.
      const setOrder =
        engineMock.setMasteringBands.mock.invocationCallOrder;
      const compOrder =
        engineMock.configureCompressor.mock.invocationCallOrder;
      expect(setOrder[setOrder.length - 1]).toBeGreaterThan(
        compOrder[compOrder.length - 1],
      );
    });

    it("restores the pre-preset knee on reset", () => {
      component.applyPreset(preset("streaming"));
      component.updateBandCompressor(3, "knee", "18.5");
      expect(component.bands().find((b) => b.id === 3)!.knee).toBe(18.5);

      component.resetPresetEq();

      const band = component.bands().find((b) => b.id === 3)!;
      expect(band.knee).toBe(6);
      expect(engineMock.setMasteringBands).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 3, knee: 6 }),
        ]),
      );
    });

    it("does nothing when no preset has shaped the EQ", () => {
      component.resetPresetEq();

      expect(bandGains()).toEqual([-1.2, -0.5, 0, 0.8, 1.5]);
      expect(engineMock.configureCompressor).not.toHaveBeenCalled();
      expect(snack.info).not.toHaveBeenCalled();
    });

    it("edits a band compressor and keeps the reset anchor", () => {
      component.applyPreset(preset("club"));

      component.updateBandCompressor(4, "threshold", "-18.26");
      component.updateBandCompressor(4, "ratio", "7.44");

      let band = component.bands().find((b) => b.id === 4)!;
      expect(band.threshold).toBe(-18.3);
      expect(band.ratio).toBe(7.4);
      expect(component.activePresetId()).toBeNull();
      expect(component.presetEqActive()).toBe(true);

      component.resetPresetEq();
      band = component.bands().find((b) => b.id === 4)!;
      expect(band.threshold).toBe(-4.2);
      expect(band.ratio).toBe(2.1);
    });

    it("clamps manual compressor edits and ignores blank input", () => {
      component.updateBandCompressor(1, "threshold", "5");
      component.updateBandCompressor(1, "ratio", "0");

      let band = component.bands().find((b) => b.id === 1)!;
      expect(band.threshold).toBe(0);
      expect(band.ratio).toBe(1);

      component.updateBandCompressor(1, "threshold", "");
      band = component.bands().find((b) => b.id === 1)!;
      expect(band.threshold).toBe(0);
    });

    it("restores the input when a blank edit is rejected", () => {
      const input = { value: "" } as HTMLInputElement;

      component.onBandCompressorChange(2, "ratio", {
        target: input,
      } as unknown as Event);

      expect(input.value).toBe("2.5");
    });

    it("edits per-band attack and release in milliseconds", () => {
      const attack = { value: "25" } as HTMLInputElement;
      const release = { value: "180" } as HTMLInputElement;

      component.onBandTimeChange(1, "attack", { target: attack } as unknown as Event);
      component.onBandTimeChange(1, "release", { target: release } as unknown as Event);

      const band = component.bands().find((b) => b.id === 1)!;
      expect(band.attack).toBe(0.025);
      expect(band.release).toBe(0.18);
      expect(attack.value).toBe("25");
      expect(release.value).toBe("180");
      expect(engineMock.setMasteringBands).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 1, attack: 0.025, release: 0.18 }),
        ]),
      );
    });

    it("edits per-band compressor knee", () => {
      const input = { value: "12.5" } as HTMLInputElement;

      component.onBandCompressorChange(2, "knee", {
        target: input,
      } as unknown as Event);

      const band = component.bands().find((b) => b.id === 2)!;
      expect(band.knee).toBe(12.5);
      expect(input.value).toBe("12.5");
      expect(engineMock.setMasteringBands).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 2, knee: 12.5 }),
        ]),
      );
    });

    it("pushes band compressor edits into the live master chain", () => {
      component.updateBandCompressor(3, "threshold", "-9.24");

      expect(engineMock.setMasteringBands).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 3, threshold: -9.2, ratio: 1.8 }),
        ]),
      );
    });
  });
});
