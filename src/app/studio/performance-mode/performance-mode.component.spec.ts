import { ComponentFixture, TestBed } from "@angular/core/testing";
import {
  PerformanceModeComponent,
  PerformancePad,
} from "./performance-mode.component";
import { ActivatedRoute } from "@angular/router";
import { HapticService } from "../../services/haptic.service";
import { HardwareService } from "../../services/hardware.service";

describe("PerformanceModeComponent", () => {
  let component: PerformanceModeComponent;
  let fixture: ComponentFixture<PerformanceModeComponent>;
  let haptic: jest.Mocked<HapticService>;
  let hardware: jest.Mocked<HardwareService>;

  const mockPads: PerformancePad[] = [
    { id: 1, name: "KICK", type: "one-shot", isPlaying: false },
    { id: 2, name: "SNARE", type: "one-shot", isPlaying: false },
    { id: 3, name: "HAT", type: "one-shot", isPlaying: false },
    { id: 4, name: "CLAP", type: "one-shot", isPlaying: false },
    { id: 5, name: "BASS", type: "loop", isPlaying: false },
    { id: 6, name: "CHORD", type: "loop", isPlaying: false },
    { id: 7, name: "LEAD", type: "loop", isPlaying: false },
    { id: 8, name: "FX", type: "one-shot", isPlaying: false },
  ];

  beforeEach(async () => {
    localStorage.clear();
    haptic = {
      light: jest.fn(),
      medium: jest.fn(),
      heavy: jest.fn(),
      preset: jest.fn(),
      velocity: jest.fn(),
    } as any;

    hardware = {
      midiInputs: jest.fn().mockReturnValue([]),
      onMidiNoteOn: undefined,
      onMidiNoteOff: undefined,
      onMidiCC: undefined,
      sustainActive: jest.fn().mockReturnValue(false),
      sustainHalfPedal: jest.fn().mockReturnValue(false),
      sustainAmount: jest.fn().mockReturnValue(127),
    } as any;

    await TestBed.configureTestingModule({
      imports: [PerformanceModeComponent],
      providers: [
        { provide: HapticService, useValue: haptic },
        { provide: HardwareService, useValue: hardware },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: { get: () => null } } },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PerformanceModeComponent);
    component = fixture.componentInstance;
    component.pads = mockPads;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("should initialize default MIDI note map for 8 pads", () => {
    const map = component.midiNoteMap();
    expect(Object.keys(map)).toHaveLength(8);
    expect(map[1]).toBe(36); // C2
    expect(map[2]).toBe(37); // C#2
    expect(map[8]).toBe(43); // G2
  });

  it("should trigger pad and emit padClicked", () => {
    const emitSpy = jest.spyOn(component.padClicked, "emit");
    component.triggerPad(mockPads[0]);
    expect(haptic.medium).toHaveBeenCalled();
    expect(emitSpy).toHaveBeenCalledWith(mockPads[0]);
  });

  it("should not trigger pad if long-press is active on same pad", () => {
    component.longPressPadId.set(1);
    const emitSpy = jest.spyOn(component.padClicked, "emit");
    component.triggerPad(mockPads[0]);
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("should set velocity and compute correct zone", () => {
    component.setVelocity(0.3);
    expect(component.activeVelocity()).toBe(0.3);
    expect(component.currentVelocityZone()).toBe("soft");

    component.setVelocity(0.55);
    expect(component.currentVelocityZone()).toBe("medium");

    component.setVelocity(0.85);
    expect(component.currentVelocityZone()).toBe("hard");
  });

  it("should toggle MIDI mapping panel", () => {
    expect(component.showMidiMapping()).toBe(false);
    component.toggleMidiMapping();
    expect(component.showMidiMapping()).toBe(true);
    component.toggleMidiMapping();
    expect(component.showMidiMapping()).toBe(false);
  });

  it("should set MIDI note for a pad", () => {
    component.setMidiNoteForPad(1, 60); // C4
    expect(component.midiNoteMap()[1]).toBe(60);
    expect(haptic.light).toHaveBeenCalled();
  });

  it("should clamp MIDI note to 0–127 range", () => {
    component.setMidiNoteForPad(1, 200);
    expect(component.midiNoteMap()[1]).toBe(127);

    component.setMidiNoteForPad(1, -10);
    expect(component.midiNoteMap()[1]).toBe(0);
  });

  it("persists pad MIDI mappings and reloads them", () => {
    component.setMidiNoteForPad(1, 60);

    const stored = JSON.parse(
      localStorage.getItem("smuve_performance_pad_midi_map_v1")!,
    );
    expect(stored.version).toBe(1);
    expect(stored.pads["1"]).toBe(60);

    const secondFixture = TestBed.createComponent(PerformanceModeComponent);
    secondFixture.componentInstance.pads = mockPads;
    secondFixture.detectChanges();
    expect(secondFixture.componentInstance.midiNoteMap()[1]).toBe(60);
    expect(secondFixture.componentInstance.midiNoteMap()[2]).toBe(37);
  });

  it("builds a portable MIDI map export payload", () => {
    component.setMidiNoteForPad(1, 60);
    const payload = component.midiMapExportPayload();
    expect(payload.version).toBe(1);
    expect(payload.pads["1"]).toBe(60);
    expect(payload.pads["8"]).toBe(43);
  });

  it("imports pad MIDI map JSON and rejects invalid files", () => {
    const ok = component.importMidiMapJson(
      JSON.stringify({ version: 1, pads: { "1": 60, "2": 62 } }),
    );
    expect(ok).toBe(true);
    expect(component.midiNoteMap()[1]).toBe(60);
    expect(component.midiNoteMap()[2]).toBe(62);
    expect(component.midiNoteMap()[3]).toBe(38);
    expect(component.midiMapMessage()).toContain("Loaded 2");
    expect(localStorage.getItem("smuve_performance_pad_midi_map_v1")).toContain(
      '"1":60',
    );

    expect(component.importMidiMapJson("not json")).toBe(false);
    expect(component.midiNoteMap()[1]).toBe(60);
    expect(component.midiMapMessage()).toContain("not valid JSON");

    expect(
      component.importMidiMapJson(JSON.stringify({ pads: { "1": "nope" } })),
    ).toBe(false);
    expect(component.midiNoteMap()[1]).toBe(60);

    expect(component.importMidiMapJson(JSON.stringify({ "1": 72 }))).toBe(true);
    expect(component.midiNoteMap()[1]).toBe(72);
  });

  it("reads an imported map file and clears the file input", async () => {
    const file = {
      text: jest
        .fn()
        .mockResolvedValue(JSON.stringify({ version: 1, pads: { "2": 50 } })),
    };
    const input = { files: [file], value: "C:\\fakepath\\map.json" };
    component.onMidiMapFileSelected({ target: input } as any);
    await Promise.resolve();
    await Promise.resolve();
    expect(input.value).toBe("");
    expect(component.midiNoteMap()[2]).toBe(50);
    expect(component.midiMapMessage()).toContain("Loaded 1");
  });

  it("resets the pad MIDI map to defaults and persists it", () => {
    component.setMidiNoteForPad(1, 60);
    component.resetMidiMap();
    expect(component.midiNoteMap()[1]).toBe(36);
    expect(component.midiMapMessage()).toContain("Reset");
    const stored = JSON.parse(
      localStorage.getItem("smuve_performance_pad_midi_map_v1")!,
    );
    expect(stored.pads["1"]).toBe(36);
  });

  it("exports the pad MIDI map as a JSON download", () => {
    const createObjectURL = jest.fn(() => "blob:map");
    const revokeObjectURL = jest.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    (URL as any).createObjectURL = createObjectURL;
    (URL as any).revokeObjectURL = revokeObjectURL;
    const click = jest
      .spyOn(HTMLElement.prototype, "click")
      .mockImplementation(() => {});

    component.setMidiNoteForPad(1, 60);
    component.exportPerformanceMidiMap();

    expect(createObjectURL).toHaveBeenCalled();
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe("application/json");
    expect(click).toHaveBeenCalled();

    click.mockRestore();
    (URL as any).createObjectURL = originalCreate;
    (URL as any).revokeObjectURL = originalRevoke;
  });

  it("should convert MIDI note to readable name", () => {
    expect(component.midiNoteName(36)).toBe("C2");
    expect(component.midiNoteName(60)).toBe("C4");
    expect(component.midiNoteName(69)).toBe("A4");
    expect(component.midiNoteName(48)).toBe("C3");
  });

  it("should handle MIDI note-on and trigger mapped pad", () => {
    const emitSpy = jest.spyOn(component.padClicked, "emit");
    component.midiNoteMap.set({ 1: 36, 2: 38 });
    // Call the hardware callback directly
    component["handleMidiNoteOn"](36, 100);
    expect(emitSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, name: "KICK" }),
    );
  });

  it("should not trigger pad for unmapped MIDI note", () => {
    const emitSpy = jest.spyOn(component.padClicked, "emit");
    component["handleMidiNoteOn"](99, 100); // Not in map
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it("should wire hardware.onMidiNoteOn on init", () => {
    expect(hardware.onMidiNoteOn).toBeDefined();
    // Should be an actual function
    expect(typeof hardware.onMidiNoteOn).toBe("function");
  });

  it("should dismiss long press context menu", () => {
    component.longPressPadId.set(3);
    component.dismissLongPress();
    expect(component.longPressPadId()).toBeNull();
  });

  it("should handle pointer down and start long-press timer", () => {
    jest.useFakeTimers();
    const pad = mockPads[0];
    const preventDefault = jest.fn();
    component.onPointerDown(pad, { preventDefault } as any);
    expect(preventDefault).toHaveBeenCalled();
    expect(component.longPressPadId()).toBeNull();

    // Fast-forward 500ms
    jest.advanceTimersByTime(500);
    expect(haptic.heavy).toHaveBeenCalled();
    expect(component.longPressPadId()).toBe(1);
    jest.useRealTimers();
  });

  it("should handle pointer up before long-press threshold", () => {
    jest.useFakeTimers();
    const pad = mockPads[0];
    const emitSpy = jest.spyOn(component.padClicked, "emit");

    component.onPointerDown(pad, { preventDefault: jest.fn() } as any);
    component.onPointerUp(pad, { preventDefault: jest.fn() } as any);
    expect(emitSpy).toHaveBeenCalledWith(pad);
    jest.useRealTimers();
  });

  it("retriggers a held pad while note repeat is on and stops on release", () => {
    jest.useFakeTimers();
    const hits: PerformancePad[] = [];
    const sub = component.padHit.subscribe((pad) => hits.push(pad));
    component.bpm = 120;
    component.toggleNoteRepeat();
    const pad = mockPads[0];
    const down = {
      preventDefault: jest.fn(),
      pressure: 0.5,
      pointerId: 1,
      currentTarget: { setPointerCapture: jest.fn() },
    } as any;

    component.onPointerDown(pad, down);
    jest.advanceTimersByTime(320 + 250 * 2 + 10);
    expect(hits.length).toBeGreaterThanOrEqual(3);
    expect(hits[0]).toBe(pad);

    component.onPointerUp(pad, { preventDefault: jest.fn() } as any);
    const count = hits.length;
    jest.advanceTimersByTime(1000);
    expect(hits.length).toBe(count);

    sub.unsubscribe();
    jest.useRealTimers();
  });

  it("accepts 1/4, 1/8 and 1/16 repeat divisions", () => {
    component.setRepeatDivision(4);
    expect(component.repeatDivision()).toBe(4);
    component.setRepeatDivision(2);
    expect(component.repeatDivision()).toBe(2);
    component.setRepeatDivision(99);
    expect(component.repeatDivision()).toBe(1);
  });

  it("should cancel trigger if pointer up after long-press", () => {
    jest.useFakeTimers();
    const pad = mockPads[0];
    const emitSpy = jest.spyOn(component.padClicked, "emit");

    component.onPointerDown(pad, { preventDefault: jest.fn() } as any);
    jest.advanceTimersByTime(500);
    component.onPointerUp(pad, { preventDefault: jest.fn() } as any);
    // Should not trigger pad because it's in long-press state
    expect(emitSpy).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it("should toggle long-press context menu on context menu", () => {
    component.onContextMenu(mockPads[0]);
    expect(component.longPressPadId()).toBe(1);
    component.onContextMenu(mockPads[0]);
    expect(component.longPressPadId()).toBeNull();
  });
});
