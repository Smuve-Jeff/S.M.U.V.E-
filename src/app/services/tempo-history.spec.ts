import { TestBed } from "@angular/core/testing";
import { signal } from "@angular/core";
import { AudioEngineService } from "./audio-engine.service";
import { HistoryService } from "./history.service";
import { TempoMapService } from "../studio/tempo-map.service";
import {
  commitTempoMarkerEdit,
  type TempoMapEditContext,
} from "./tempo-history";

describe("commitTempoMarkerEdit", () => {
  let tempoMap: TempoMapService;
  let history: HistoryService;
  let context: TempoMapEditContext;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AudioEngineService,
          useValue: { tempo: signal(120), setTempoMap: jest.fn() },
        },
      ],
    });
    tempoMap = TestBed.inject(TempoMapService);
    history = new HistoryService();
    context = { tempoMap, history };
  });

  afterEach(() => localStorage.clear());

  it("coalesces a typed tempo inside a ramp into one undoable step", () => {
    tempoMap.addMarker(0, 120, "ramp");
    tempoMap.addMarker(16, 60);
    expect(tempoMap.bpmAtStep(8)).toBe(90);

    // Two keystrokes: the first pins a step at the playhead, the second sees
    // that pin (not the ramp) and must join the same history step.
    expect(commitTempoMarkerEdit(context, 8, 91, "tempo:entry")).toBe(91);
    expect(commitTempoMarkerEdit(context, 8, 92, "tempo:entry")).toBe(92);

    expect(tempoMap.bpmAtStep(8)).toBe(92);
    expect(history.undoCount()).toBe(1);

    history.undo();
    expect(tempoMap.markers().some((marker) => marker.step === 8)).toBe(false);
    expect(tempoMap.bpmAtStep(8)).toBe(90);

    history.redo();
    expect(tempoMap.markers().find((marker) => marker.step === 8)?.bpm).toBe(
      92,
    );
    expect(tempoMap.bpmAtStep(8)).toBe(92);
  });

  it("coalesces typed edits to a step marker and restores its old BPM", () => {
    tempoMap.addMarker(0, 120);

    commitTempoMarkerEdit(context, 0, 121, "tempo:entry");
    commitTempoMarkerEdit(context, 0, 122, "tempo:entry");

    expect(tempoMap.bpmAtStep(0)).toBe(122);
    expect(history.undoCount()).toBe(1);

    history.undo();
    expect(tempoMap.bpmAtStep(0)).toBe(120);

    history.redo();
    expect(tempoMap.bpmAtStep(0)).toBe(122);
  });
});
