import { TestBed } from "@angular/core/testing";
import { LibraryService } from "./library.service";
import { LoggingService } from "./logging.service";
import { AiService } from "./ai.service";
import { AuxAudioContextService } from "./aux-audio-context.service";

describe("LibraryService deck metadata", () => {
  const configure = () => {
    TestBed.configureTestingModule({
      providers: [
        LibraryService,
        {
          provide: LoggingService,
          useValue: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
        },
        {
          provide: AiService,
          useValue: {
            studyTrack: jest.fn(),
            studyTrackFromBlob: jest.fn().mockResolvedValue(null),
          },
        },
      ],
    });
  };

  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
    configure();
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it("persists BPM and key metadata across service instances", async () => {
    const service = TestBed.inject(LibraryService);
    await service.saveDeckTrack({
      id: "deck:groove.wav",
      name: "groove.wav",
      blob: new Blob(["audio"]),
      bpm: 120,
      musicalKey: "C major",
      durationSec: 4,
    });

    expect(service.deckItems()).toHaveLength(1);
    expect(service.deckItems()[0]).toMatchObject({
      id: "deck:groove.wav",
      bpm: 120,
      musicalKey: "C major",
      source: "deck",
    });
    expect(localStorage.getItem("smuve-deck-library-v1")).toContain(
      "groove.wav",
    );

    TestBed.resetTestingModule();
    configure();
    const restored = TestBed.inject(LibraryService);
    expect(restored.deckItems()).toHaveLength(1);
    expect(restored.deckItems()[0]).toMatchObject({
      id: "deck:groove.wav",
      name: "groove.wav",
      bpm: 120,
      musicalKey: "C major",
    });
  });

  it("updates a saved track's analysis by name and persists it", async () => {
    const service = TestBed.inject(LibraryService);
    await service.saveDeckTrack({
      id: "deck:track.wav",
      name: "Track.wav",
      blob: new Blob(["audio"]),
      bpm: 120,
      musicalKey: "C major",
    });

    expect(service.updateDeckAnalysis("track.wav", { bpm: 128 })).toBe(true);
    expect(service.deckItems()[0].bpm).toBe(128);
    expect(localStorage.getItem("smuve-deck-library-v1")).toContain('"bpm":128');
    expect(service.updateDeckAnalysis("missing.wav", { bpm: 90 })).toBe(false);
  });

  it("decodes a saved deck track on the shared analysis context", async () => {
    const decoded = { duration: 1, numberOfChannels: 2 } as AudioBuffer;
    const decodeAudioData = jest.fn().mockResolvedValue(decoded);
    const analysisContext = { decodeAudioData } as unknown as AudioContext;
    const analysisContextSpy = jest.fn(() => analysisContext);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        LibraryService,
        {
          provide: LoggingService,
          useValue: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
        },
        {
          provide: AiService,
          useValue: {
            studyTrack: jest.fn(),
            studyTrackFromBlob: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: AuxAudioContextService,
          useValue: { analysisContext: analysisContextSpy },
        },
      ],
    });
    const service = TestBed.inject(LibraryService);
    const ai = TestBed.inject(AiService) as any;
    service.addOrUpdate({
      id: "deck:shared",
      name: "Shared.wav",
      addedAt: 1,
    });
    (service as any).writeOfflineBlob = jest.fn().mockResolvedValue(undefined);

    await service.putOffline("deck:shared", {
      arrayBuffer: async () => new ArrayBuffer(8),
    } as any);

    expect(analysisContextSpy).toHaveBeenCalledTimes(1);
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    expect(ai.studyTrack).toHaveBeenCalledWith(decoded, "Shared.wav");
  });

  it("studies a WAV deck track through bounded slices without decoding", async () => {
    const studyTrack = jest.fn();
    const studyTrackFromBlob = jest.fn().mockResolvedValue({
      durationSeconds: 2,
      estimatedBpm: 120,
    });
    const analysisContext = jest.fn();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        LibraryService,
        {
          provide: LoggingService,
          useValue: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
        },
        { provide: AiService, useValue: { studyTrack, studyTrackFromBlob } },
        {
          provide: AuxAudioContextService,
          useValue: { analysisContext },
        },
      ],
    });
    const service = TestBed.inject(LibraryService);
    service.addOrUpdate({
      id: "deck:wav",
      name: "Wav Track.wav",
      addedAt: 1,
    });
    (service as any).writeOfflineBlob = jest.fn().mockResolvedValue(undefined);
    const blob = {
      size: 8,
      slice: jest.fn(),
      arrayBuffer: jest.fn(),
    } as unknown as Blob;

    await service.putOffline("deck:wav", blob);

    expect(studyTrackFromBlob).toHaveBeenCalledWith(blob, "Wav Track.wav");
    expect(analysisContext).not.toHaveBeenCalled();
    expect(studyTrack).not.toHaveBeenCalled();
  });
});
