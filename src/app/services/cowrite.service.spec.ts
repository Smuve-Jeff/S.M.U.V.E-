import { TestBed } from "@angular/core/testing";
import { CoWriteService } from "./cowrite.service";
import { SongwritingAssistantService } from "./songwriting-assistant.service";
import { SmuveStyleMimicService } from "./smuve-style-mimic.service";
import { AiService } from "./ai.service";
import { AuxAudioContextService } from "./aux-audio-context.service";

describe("CoWriteService.saveProject", () => {
  let service: CoWriteService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        CoWriteService,
        { provide: SongwritingAssistantService, useValue: {} },
        { provide: SmuveStyleMimicService, useValue: {} },
        { provide: AiService, useValue: {} },
      ],
    });
    service = TestBed.inject(CoWriteService);
    service.currentSession.set({
      id: "s1",
      title: "Night drive",
      topic: "Night drive",
      style: "trap",
      mood: "dark",
      artist: null,
      artists: [],
      genre: "trap",
      bpm: 140,
      key: "Am",
      turns: [],
      completedSections: [],
      currentSection: null,
      sectionOrder: [],
      sectionIndex: 0,
      startedAt: 0,
      lastActivityAt: 0,
    } as any);
  });

  afterEach(() => localStorage.clear());

  it("reports a refused write instead of claiming a saved project", () => {
    const setItem = jest
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    try {
      const saved = service.saveProject("Take 1");

      expect(saved).toBeNull();
      expect(service.lastSaveError()).toContain(
        "could not be saved on this device",
      );
      // Nothing was stored, so the saved list must not gain an entry either.
      expect(service.savedProjects()).toHaveLength(0);
    } finally {
      setItem.mockRestore();
    }
  });

  it("clears a previous failure once a save succeeds", () => {
    const setItem = jest
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    service.saveProject("Take 1");
    expect(service.lastSaveError()).not.toBeNull();
    setItem.mockRestore();

    const saved = service.saveProject("Take 2");

    expect(saved?.title).toBe("Take 2");
    expect(service.lastSaveError()).toBeNull();
    expect(service.savedProjects()).toHaveLength(1);
  });

  it("reports a refused write and keeps the project when a delete cannot persist", () => {
    const saved = service.saveProject("Take 1");
    expect(saved).not.toBeNull();
    const setItem = jest
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

    let result: string | null = null;
    try {
      expect(() => {
        result = service.deleteProject(saved!.id);
      }).not.toThrow();
    } finally {
      setItem.mockRestore();
    }

    expect(result).toBe("refused");
    expect(service.lastSaveError()).toContain("could not be deleted");
    // The project is still on disk, so it must still be listed.
    expect(service.savedProjects().map((p) => p.id)).toEqual([saved!.id]);
    expect(JSON.parse(localStorage.getItem("smuve_cowrite_projects") ?? "[]"))
      .toHaveLength(1);
  });

  it("reports an already-gone project as missing without flagging the store", () => {
    const saved = service.saveProject("Take 1");
    expect(saved).not.toBeNull();
    const setItem = jest.spyOn(Storage.prototype, "setItem");

    let result: string | null = null;
    try {
      result = service.deleteProject("project_that_is_gone");
    } finally {
      setItem.mockRestore();
    }

    expect(result).toBe("missing");
    // No write was attempted, so there is no storage failure to report.
    expect(setItem).not.toHaveBeenCalled();
    expect(service.lastSaveError()).toBeNull();
    expect(service.savedProjects().map((p) => p.id)).toEqual([saved!.id]);
  });

  it("refuses a delete when the stored list cannot be read", () => {
    const saved = service.saveProject("Take 1");
    expect(saved).not.toBeNull();
    const getItem = jest
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage blocked");
      });
    const setItem = jest.spyOn(Storage.prototype, "setItem");

    let result: string | null = null;
    try {
      result = service.deleteProject(saved!.id);
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }

    // An unreadable list is not proof the project is gone.
    expect(result).toBe("refused");
    expect(service.lastSaveError()).toContain("could not be deleted");
    expect(setItem).not.toHaveBeenCalled();
    expect(
      JSON.parse(localStorage.getItem("smuve_cowrite_projects") ?? "[]"),
    ).toHaveLength(1);
  });
});

describe("CoWriteService audio preview", () => {
  let service: CoWriteService;
  let engineCtx: any;

  const makeNode = () => ({
    connect: jest.fn(),
    disconnect: jest.fn(),
    start: jest.fn(),
    stop: jest.fn(),
    type: "",
    frequency: { setValueAtTime: jest.fn() },
    gain: {
      setValueAtTime: jest.fn(),
      linearRampToValueAtTime: jest.fn(),
    },
    delayTime: { setValueAtTime: jest.fn() },
  });

  beforeEach(() => {
    engineCtx = {
      state: "running",
      currentTime: 0,
      destination: {},
      createOscillator: jest.fn(() => makeNode()),
      createGain: jest.fn(() => makeNode()),
      createBiquadFilter: jest.fn(() => makeNode()),
      createDelay: jest.fn(() => makeNode()),
      close: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        CoWriteService,
        { provide: SongwritingAssistantService, useValue: {} },
        { provide: SmuveStyleMimicService, useValue: {} },
        { provide: AiService, useValue: {} },
      ],
    });
    TestBed.inject(AuxAudioContextService).registerEngineContext(engineCtx);
    service = TestBed.inject(CoWriteService);
  });

  it("borrows the engine graph and releases its nodes without closing it", () => {
    jest.useFakeTimers();
    try {
      service.playAudioPreview(
        [
          {
            pitch: 69,
            noteName: "A4",
            startBeat: 0,
            duration: 1,
            velocity: 100,
            type: "melody",
          },
        ],
        [],
        120,
      );

      expect(engineCtx.createOscillator).toHaveBeenCalledTimes(1);
      expect(service.isPlayingAudio()).toBe(true);
      const osc = engineCtx.createOscillator.mock.results[0].value;

      service.stopAudioPreview();

      expect(osc.stop).toHaveBeenCalled();
      expect(osc.disconnect).toHaveBeenCalled();
      expect(engineCtx.close).not.toHaveBeenCalled();
      expect(service.isPlayingAudio()).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});
