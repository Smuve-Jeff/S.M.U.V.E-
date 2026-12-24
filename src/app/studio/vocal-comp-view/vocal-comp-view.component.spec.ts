import { ComponentFixture, TestBed } from "@angular/core/testing";
import { signal, WritableSignal } from "@angular/core";
import { VocalCompViewComponent } from "./vocal-comp-view.component";
import {
  SmartRecordingService,
  CompGroup,
  CompTake,
} from "../smart-recording.service";
import { VocalCompSuggesterService } from "../vocal-comp-suggester.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { MusicManagerService } from "../../services/music-manager.service";
import { SnackbarService } from "../../services/snackbar.service";
import { LoggingService } from "../../services/logging.service";
import { makeWavBlob } from "../../testing/mocks/wav-fixture";
import { openCompressedAudioSource } from "../../services/compressed-audio-source";

jest.mock("../../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

describe("VocalCompViewComponent", () => {
  let component: VocalCompViewComponent;
  let fixture: ComponentFixture<VocalCompViewComponent>;
  let smartRecording: jest.Mocked<SmartRecordingService>;
  let snackbar: jest.Mocked<SnackbarService>;
  let suggester: any;
  let audioEngine: any;
  let musicManager: any;
  /** Real signal, like the service exposes, so the view's computeds update. */
  let mockCompGroups: WritableSignal<CompGroup[]>;

  /**
   * jsdom's Blob has no `arrayBuffer()` in this setup, so the takes carry a
   * minimal stand-in: the component only ever reads bytes through it.
   */
  const audioBlob = (bytes = 8) =>
    ({ size: bytes, arrayBuffer: async () => new ArrayBuffer(bytes) }) as Blob;

  const mockTakes: CompTake[] = [
    {
      id: "take-1",
      takeNumber: 1,
      label: "Take 1",
      blob: audioBlob(),
      url: "blob:mock-url-1",
      durationMs: 5000,
      peakDbL: -6,
      peakDbR: -7,
      isCompSelection: false,
      isMuted: false,
      regions: [],
    },
    {
      id: "take-2",
      takeNumber: 2,
      label: "Take 2",
      blob: audioBlob(),
      url: "blob:mock-url-2",
      durationMs: 4200,
      peakDbL: -8,
      peakDbR: -9,
      isCompSelection: true,
      isMuted: false,
      regions: [],
    },
  ];

  const mockGroup: CompGroup = {
    id: "group-1",
    sectionLabel: "Verse 1",
    trackName: "Vocal Track",
    trackId: "vocal-track",
    takes: mockTakes,
    createdAt: Date.now() - 60000,
    selectedTakeId: "take-2",
    fxSlots: [],
    activeRegionId: null,
    baseStartBeat: 0,
    compRegions: [],
  };

  beforeEach(async () => {
    mockCompGroups = signal<CompGroup[]>([mockGroup]);

    smartRecording = {
      compGroups: mockCompGroups,
      activeCompGroupId: jest.fn().mockReturnValue("group-1"),
      startNewCompGroup: jest.fn(),
      setActiveCompGroup: jest.fn(() => true),
      deleteCompGroup: jest.fn(),
      selectCompTake: jest.fn(),
      toggleTakeMute: jest.fn(),
      deleteTake: jest.fn(),
      createEmptyGroup: jest.fn(),
    } as any;

    snackbar = {
      info: jest.fn(),
      success: jest.fn(),
      warning: jest.fn(),
      error: jest.fn(),
    } as any;

    // One loud sample among quiet ones: the strip must be drawn from the take's
    // own audio, so a decoded peak of 0.9 has to reach the bars.
    const decodedSamples = Float32Array.from([0, 0.5, -0.9, 0.1]);
    audioEngine = {
      ctx: {
        decodeAudioData: jest.fn(async () => ({
          numberOfChannels: 1,
          getChannelData: () => decodedSamples,
        })),
      },
      isPlaying: jest.fn().mockReturnValue(false),
    };

    const logging = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as any;

    suggester = {
      suggestBestTake: jest.fn(() => null),
      suggestActiveGroup: jest.fn(() => null),
      applySuggestion: jest.fn(() => null),
    };

    musicManager = {
      addAudioTrack: jest.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [VocalCompViewComponent],
      providers: [
        { provide: SmartRecordingService, useValue: smartRecording },
        { provide: AudioEngineService, useValue: audioEngine },
        { provide: MusicManagerService, useValue: musicManager },
        { provide: SnackbarService, useValue: snackbar },
        { provide: LoggingService, useValue: logging },
        { provide: VocalCompSuggesterService, useValue: suggester },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(VocalCompViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("should auto-select first group on init", () => {
    expect(component.selectedGroup()).toBeDefined();
    expect(component.selectedGroup()?.sectionLabel).toBe("Verse 1");
  });

  it("should return takes from the selected group", () => {
    expect(component.takes()).toHaveLength(2);
  });

  it("should find the comp-selected take", () => {
    const comp = component.compTake();
    expect(comp).toBeDefined();
    expect(comp?.id).toBe("take-2");
  });

  it("should report correct take count", () => {
    expect(component.takeCount()).toBe(2);
    expect(component.hasTakes()).toBe(true);
  });

  it("should set selectedGroupId when selecting a group", () => {
    component.selectGroup("group-1");
    expect(component.selectedGroupId()).toBe("group-1");
    expect(component.compareMode()).toBe("off");
  });

  it("should create new comp group", () => {
    component.createNewGroup();
    expect(smartRecording.startNewCompGroup).toHaveBeenCalledWith(
      "vocal-track",
      "Vocal Track",
      "Section 2",
    );
    expect(snackbar.info).toHaveBeenCalledWith("New comp group created");
  });

  it("should delete a group", () => {
    smartRecording.deleteCompGroup.mockImplementation((id: string) => {
      mockCompGroups.update((groups) => groups.filter((g) => g.id !== id));
    });

    component.deleteGroup("group-1");

    expect(smartRecording.deleteCompGroup).toHaveBeenCalledWith("group-1");
    expect(mockCompGroups()).toHaveLength(0);
    expect(snackbar.info).toHaveBeenCalledWith('Group "Verse 1" deleted');
  });

  it("should rename a group", () => {
    component.renameGroup("group-1", "Chorus 1");

    expect(mockCompGroups().find((g) => g.id === "group-1")?.sectionLabel).toBe(
      "Chorus 1",
    );
  });

  it("should select a take as comp", () => {
    component.selectTake("take-1");
    expect(smartRecording.selectCompTake).toHaveBeenCalledWith(
      "group-1",
      "take-1",
    );
    expect(component.compareMode()).toBe("off");
  });

  it("should toggle mute on a take", () => {
    component.toggleMute("group-1", "take-1");
    expect(smartRecording.toggleTakeMute).toHaveBeenCalledWith(
      "group-1",
      "take-1",
    );
  });

  it("should delete a take", () => {
    component.deleteTake("group-1", "take-1");
    expect(smartRecording.deleteTake).toHaveBeenCalledWith("group-1", "take-1");
    expect(snackbar.info).toHaveBeenCalledWith("Take deleted");
  });

  it("should cycle through compare modes", () => {
    expect(component.compareMode()).toBe("off");
    component.toggleCompare();
    expect(component.compareMode()).toBe("a-b");
    component.toggleCompare();
    expect(component.compareMode()).toBe("all");
    component.toggleCompare();
    expect(component.compareMode()).toBe("off");
  });

  it("should set reference take for A/B comparison", () => {
    component.setReferenceTake("take-1");
    expect(component.abReferenceTakeId()).toBe("take-1");
    expect(snackbar.info).toHaveBeenCalledWith(
      "Reference take set for A/B comparison",
    );
  });

  it("should assemble comp URL from selected take", () => {
    const url = component.assembleComp();
    expect(url).toBe("blob:mock-url-2"); // comp-selected take
  });

  it("should return empty string if no comp group selected", () => {
    component.selectGroup("nonexistent");
    const result = component.assembleComp();
    expect(result).toBe("");
  });

  it("should format duration in M:SS format", () => {
    expect(component.formatDuration(5000)).toBe("0:05");
    expect(component.formatDuration(65000)).toBe("1:05");
    expect(component.formatDuration(120000)).toBe("2:00");
  });

  it("should return distinct colors for take numbers", () => {
    const color1 = component.getTakeColor(1);
    const color2 = component.getTakeColor(2);
    expect(color1).toBeDefined();
    expect(color2).toBeDefined();
    expect(color1).not.toBe(color2);
  });

  it("draws each take from its own decoded peaks", async () => {
    // Let the effect's decode land.
    for (let i = 0; i < 4; i++) await Promise.resolve();

    const peaks = component.takePeaks(mockTakes[0]);

    expect(audioEngine.ctx.decodeAudioData).toHaveBeenCalledTimes(
      mockTakes.length,
    );
    expect(peaks).toHaveLength(48);
    expect(Math.max(...peaks)).toBeCloseTo(0.9, 5);
    // Peaks are not invented: every bar exists because the decode produced it.
    expect(peaks.some((bar) => bar === 0)).toBe(true);
  });

  it("draws a recorded WAV take in bounded slices without full decoding", async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    audioEngine.ctx.decodeAudioData.mockClear();

    const frames = 8;
    const bytes = new Uint8Array(44 + frames * 2);
    const view = new DataView(bytes.buffer);
    const tag = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) {
        view.setUint8(offset + i, text.charCodeAt(i));
      }
    };
    const samples = [0, 0.5, -0.9, 0.1, 0, 0, 0, 0];
    tag(0, "RIFF");
    view.setUint32(4, 36 + frames * 2, true);
    tag(8, "WAVE");
    tag(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 48000, true);
    view.setUint32(28, 96000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, "data");
    view.setUint32(40, frames * 2, true);
    samples.forEach((sample, index) => {
      const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(44 + index * 2, value, true);
    });
    const wavBlob = {
      size: bytes.byteLength,
      slice(start = 0, end = bytes.byteLength) {
        const part = bytes.slice(start, end);
        return {
          arrayBuffer: async () =>
            part.buffer.slice(
              part.byteOffset,
              part.byteOffset + part.byteLength,
            ) as ArrayBuffer,
        };
      },
    } as unknown as Blob;
    const wavTake: CompTake = {
      ...mockTakes[0],
      id: "take-wav",
      blob: wavBlob,
      url: "blob:mock-wav",
    };
    mockCompGroups.set([{ ...mockGroup, takes: [wavTake], selectedTakeId: "take-wav" }]);
    fixture.detectChanges();
    for (let i = 0; i < 12; i++) await Promise.resolve();

    const peaks = component.takePeaks(wavTake);

    expect(audioEngine.ctx.decodeAudioData).not.toHaveBeenCalled();
    expect(peaks).toHaveLength(48);
    expect(Math.max(...peaks)).toBeCloseTo(0.9, 3);
    expect(peaks.some((bar) => bar === 0)).toBe(true);
  });

  it("draws a compressed take in bounded packets without full decoding", async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    audioEngine.ctx.decodeAudioData.mockClear();
    const sampleRate = 96;
    const frames = 96;
    const left = new Float32Array(frames);
    left[10] = 0.1;
    const right = new Float32Array(frames);
    right[10] = -0.9;
    const dispose = jest.fn();
    const buffers = jest.fn(async function* () {
      for (let start = 0; start < frames; start += 32) {
        const end = Math.min(frames, start + 32);
        const partL = left.slice(start, end);
        const partR = right.slice(start, end);
        yield {
          timestamp: start / sampleRate,
          duration: (end - start) / sampleRate,
          buffer: {
            numberOfChannels: 2,
            sampleRate,
            length: end - start,
            duration: (end - start) / sampleRate,
            getChannelData: (channel: number) =>
              channel === 0 ? partL : partR,
          } as unknown as AudioBuffer,
        };
      }
    });
    openCompressedMock.mockResolvedValue({
      duration: 1,
      sampleRate,
      channels: 2,
      buffers,
      dispose,
    });
    const compressedBlob = {
      size: 10,
      arrayBuffer: jest.fn(),
    } as unknown as Blob;
    const compressedTake: CompTake = {
      ...mockTakes[0],
      id: "take-compressed",
      blob: compressedBlob,
      url: "blob:mock-compressed",
    };
    mockCompGroups.set([
      { ...mockGroup, takes: [compressedTake], selectedTakeId: "take-compressed" },
    ]);
    fixture.detectChanges();
    try {
      for (let i = 0; i < 12; i++) await Promise.resolve();

      const peaks = component.takePeaks(compressedTake);

      expect(audioEngine.ctx.decodeAudioData).not.toHaveBeenCalled();
      expect(compressedBlob.arrayBuffer).not.toHaveBeenCalled();
      expect(buffers).toHaveBeenCalledWith(0, 1);
      expect(peaks).toHaveLength(48);
      expect(peaks[5]).toBeCloseTo(0.9, 3);
      expect(peaks.some((bar) => bar === 0)).toBe(true);
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      openCompressedMock.mockReset();
    }
  });

  it("keeps a take with no stored blob flat instead of inventing a shape", () => {
    const withoutAudio: CompTake = {
      ...mockTakes[0],
      id: "take-3",
      blob: null,
    };

    expect(component.takePeaks(withoutAudio)).toEqual([]);
  });

  it("should filter groups by search query", () => {
    component.searchQuery.set("Verse");
    expect(component.filteredGroups()).toHaveLength(1);
    component.searchQuery.set("Nonexistent");
    expect(component.filteredGroups()).toHaveLength(0);
  });

  it("should stop playback when stopPlayback is called", () => {
    const audioMock = { pause: jest.fn() } as any;
    (component as any)._currentAudio = audioMock;
    component.stopPlayback();
    expect(audioMock.pause).toHaveBeenCalled();
    expect((component as any)._currentAudio).toBeNull();
    expect(component.playingTakeId()).toBeNull();
  });

  it("toggles a take off when its play button is tapped while playing", () => {
    const pause = jest.fn();
    const play = jest.fn().mockReturnValue(Promise.resolve());
    const original = (globalThis as any).Audio;
    (globalThis as any).Audio = class {
      onended: (() => void) | null = null;
      play = play;
      pause = pause;
    };
    try {
      component.playTake("take-1");
      expect(play).toHaveBeenCalledTimes(1);
      expect(component.playingTakeId()).toBe("take-1");

      component.playTake("take-1");
      expect(pause).toHaveBeenCalledTimes(1);
      expect(play).toHaveBeenCalledTimes(1);
      expect(component.playingTakeId()).toBeNull();
    } finally {
      (globalThis as any).Audio = original;
    }
  });

  it("clears the playback highlight when the browser blocks playback", async () => {
    const play = jest
      .fn()
      .mockReturnValue(Promise.reject(new Error("blocked")));
    const original = (globalThis as any).Audio;
    (globalThis as any).Audio = class {
      onended: (() => void) | null = null;
      play = play;
      pause = jest.fn();
    };
    try {
      component.playTake("take-1");
      await Promise.resolve();
      await Promise.resolve();
      expect(component.playingTakeId()).toBeNull();
      expect((component as any)._currentAudio).toBeNull();
      expect(snackbar.error).toHaveBeenCalled();
    } finally {
      (globalThis as any).Audio = original;
    }
  });

  it("stops playback on destroy", () => {
    const pause = jest.fn();
    const original = (globalThis as any).Audio;
    (globalThis as any).Audio = class {
      onended: (() => void) | null = null;
      play = jest.fn().mockReturnValue(Promise.resolve());
      pause = pause;
    };
    try {
      component.playTake("take-1");
      component.ngOnDestroy();
      expect(pause).toHaveBeenCalled();
      expect(component.playingTakeId()).toBeNull();
    } finally {
      (globalThis as any).Audio = original;
    }
  });

  it("points recording at the section the artist selects", () => {
    component.selectGroup("group-1");

    expect(smartRecording.setActiveCompGroup).toHaveBeenCalledWith("group-1");
  });

  it("hands recording to the next section after a delete", () => {
    const chorus = { ...mockGroup, id: "group-2", sectionLabel: "Chorus" };
    mockCompGroups.set([mockGroup, chorus]);
    smartRecording.deleteCompGroup.mockImplementation((id: string) => {
      mockCompGroups.update((groups) => groups.filter((g) => g.id !== id));
    });
    component.selectedGroupId.set("group-1");

    component.deleteGroup("group-1");

    expect(component.selectedGroupId()).toBe("group-2");
    expect(smartRecording.setActiveCompGroup).toHaveBeenCalledWith("group-2");
  });

  it("should run a suggestion and populate the suggestion signal", () => {
    suggester.suggestBestTake.mockReturnValue({
      takeId: "take-1",
      takeNumber: 1,
      score: 88,
      reasons: ["Clean headroom", "Length matches median"],
      excludedMuted: 0,
    });
    component.suggestBestTake();
    expect(suggester.suggestBestTake).toHaveBeenCalledWith("group-1");
    expect(component.suggestion()?.takeNumber).toBe(1);
    expect(component.suggestion()?.score).toBe(88);
    expect(snackbar.info).toHaveBeenCalled();
  });

  it("should warn when nothing usable to suggest from", () => {
    component.suggestBestTake();
    expect(component.suggestion()).toBeNull();
    expect(snackbar.warning).toHaveBeenCalled();
  });

  it("should apply the suggested take to the comp selection", () => {
    component.suggestion.set({
      takeId: "take-2",
      takeNumber: 2,
      score: 90,
      reasons: ["x"],
      excludedMuted: 0,
    });
    component.applySuggestedTake();
    expect(smartRecording.selectCompTake).toHaveBeenCalledWith(
      "group-1",
      "take-2",
    );
    expect(snackbar.success).toHaveBeenCalled();
  });

  it("should not apply without a suggestion", () => {
    component.suggestion.set(null);
    component.applySuggestedTake();
    expect(smartRecording.selectCompTake).not.toHaveBeenCalled();
  });

  it("should clear a suggestion", () => {
    component.suggestion.set({
      takeId: "take-2",
      takeNumber: 2,
      score: 90,
      reasons: ["x"],
      excludedMuted: 0,
    });
    component.clearSuggestion();
    expect(component.suggestion()).toBeNull();
  });

  describe("comp export", () => {
    /** Bound before any spy is installed, so re-entering a test cannot recurse. */
    const realCreateElement = document.createElement.bind(document);

    beforeEach(() => {
      (URL as any).createObjectURL = jest.fn(() => "blob:assembled");
      (URL as any).revokeObjectURL = jest.fn();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Capture the anchors the component clicks to start a download. */
    const captureDownloads = (): HTMLAnchorElement[] => {
      const anchors: HTMLAnchorElement[] = [];
      jest
        .spyOn(document, "createElement")
        .mockImplementation((tag: string) => {
          const element = realCreateElement(tag) as any;
          if (tag === "a") {
            element.click = jest.fn();
            anchors.push(element);
          }
          return element;
        });
      return anchors;
    };

    const splitGroup = () => ({
      ...mockGroup,
      segments: [{ id: "s1", startBar: 1, endBar: 3, takeId: "take-1" }],
    });

    it("downloads a rendered comp for a split section", async () => {
      const assemble = jest.fn().mockResolvedValue(new Blob(["comp"]));
      (smartRecording as any).renderCompAssembly = assemble;
      mockCompGroups.set([splitGroup()]);
      const anchors = captureDownloads();

      await component.exportComp();

      expect(assemble).toHaveBeenCalledWith("group-1");
      expect(anchors).toHaveLength(1);
      expect(anchors[0].href).toContain("blob:assembled");
      expect(anchors[0].download).toMatch(/^SMUVE_Comp_Verse_1_\d+\.wav$/);
      expect(snackbar.success).toHaveBeenCalled();
      expect(component.isExporting()).toBe(false);
    });

    it("keeps the lossless take download for an unsplit section", async () => {
      const assemble = jest.fn();
      (smartRecording as any).renderCompAssembly = assemble;
      const anchors = captureDownloads();

      await component.exportComp();

      expect(assemble).not.toHaveBeenCalled();
      expect(anchors[0].href).toBe("blob:mock-url-2");
    });

    it("warns when a split section has nothing to assemble", async () => {
      const assemble = jest.fn().mockResolvedValue(null);
      (smartRecording as any).renderCompAssembly = assemble;
      mockCompGroups.set([splitGroup()]);
      const anchors = captureDownloads();

      await component.exportComp();

      expect(anchors).toHaveLength(0);
      expect(snackbar.warning).toHaveBeenCalledWith(
        "No comp selection to export",
      );
    });

    it("flattens a split comp into a normal audio track", async () => {
      const assembled = new Blob(["comp"]);
      (smartRecording as any).renderCompAssembly = jest
        .fn()
        .mockResolvedValue(assembled);
      mockCompGroups.set([splitGroup()]);

      await component.flattenCompToClip();

      expect(musicManager.addAudioTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Verse 1 Comp",
          color: "#c084fc",
          offset: 0,
        }),
      );
      expect(snackbar.success).toHaveBeenCalledWith(
        "Comp flattened to audio clip · Verse 1 Comp",
      );
      expect(component.isFlattening()).toBe(false);
    });

    it("flattens a WAV comp as a bounded streamed clip without full decode", async () => {
      const wav = makeWavBlob(4, 8000, 1);
      (smartRecording as any).renderCompAssembly = jest
        .fn()
        .mockResolvedValue(wav);
      mockCompGroups.set([splitGroup()]);
      audioEngine.ctx.decodeAudioData.mockClear();

      await component.flattenCompToClip();

      expect(audioEngine.ctx.decodeAudioData).not.toHaveBeenCalled();
      const opts = musicManager.addAudioTrack.mock.calls.at(-1)?.[0];
      expect(opts.clipStreamer).toBeTruthy();
      expect(opts.clipLengthSeconds).toBeCloseTo(4, 3);
      expect(opts.clipSampleRate).toBe(8000);
      expect(opts.clipChannels).toBe(1);
      expect(opts.buffer.duration).toBeCloseTo(4, 3);
    });

    it("flattens a compressed comp as a bounded streamed clip without full decode", async () => {
      const sampleRate = 8000;
      const frames = 32000;
      const dispose = jest.fn();
      const buffers = jest.fn(async function* (
        startSeconds: number,
        endSeconds: number,
      ) {
        const start = Math.round(startSeconds * sampleRate);
        const end = Math.min(frames, Math.round(endSeconds * sampleRate));
        if (end <= start) return;
        const part = new Float32Array(end - start).fill(0.25);
        yield {
          timestamp: start / sampleRate,
          duration: part.length / sampleRate,
          buffer: {
            numberOfChannels: 1,
            sampleRate,
            length: part.length,
            duration: part.length / sampleRate,
            getChannelData: () => part,
          } as unknown as AudioBuffer,
        };
      });
      openCompressedMock.mockResolvedValue({
        duration: frames / sampleRate,
        sampleRate,
        channels: 1,
        buffers,
        dispose,
      });
      (smartRecording as any).renderCompAssembly = jest
        .fn()
        .mockResolvedValue(new Blob(["compressed-comp"]));
      mockCompGroups.set([splitGroup()]);
      audioEngine.ctx.decodeAudioData.mockClear();

      try {
        await component.flattenCompToClip();

        expect(audioEngine.ctx.decodeAudioData).not.toHaveBeenCalled();
        expect(buffers).toHaveBeenCalled();
        const opts = musicManager.addAudioTrack.mock.calls.at(-1)?.[0];
        expect(opts.clipStreamer).toBeTruthy();
        expect(opts.clipStreamer.isAsyncWindowed()).toBe(true);
        expect(opts.clipLengthSeconds).toBeCloseTo(4, 3);
        expect(opts.clipSampleRate).toBe(sampleRate);
        expect(opts.clipChannels).toBe(1);
        expect(opts.buffer.duration).toBeCloseTo(4, 3);
        opts.clipStreamer.destroy();
        expect(dispose).toHaveBeenCalledTimes(1);
      } finally {
        openCompressedMock.mockReset();
      }
    });

    it("flattens an unsplit comp from the selected take", async () => {
      const assemble = jest.fn();
      (smartRecording as any).renderCompAssembly = assemble;

      await component.flattenCompToClip();

      expect(assemble).not.toHaveBeenCalled();
      expect(musicManager.addAudioTrack).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Verse 1 Comp" }),
      );
    });
  });
});
