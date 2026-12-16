import { TestBed } from "@angular/core/testing";
import { LibraryService } from "./library.service";
import { LoggingService } from "./logging.service";
import { AiService } from "./ai.service";

describe("LibraryService deck metadata", () => {
  const configure = () => {
    TestBed.configureTestingModule({
      providers: [
        LibraryService,
        {
          provide: LoggingService,
          useValue: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
        },
        { provide: AiService, useValue: { studyTrack: jest.fn() } },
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
});
