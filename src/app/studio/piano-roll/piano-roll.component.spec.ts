import { ComponentFixture, TestBed } from "@angular/core/testing";
import { PianoRollComponent } from "./piano-roll.component";
import { MusicManagerService } from "../../services/music-manager.service";
import { AudioSessionService } from "../audio-session.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { signal, computed, Component } from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { EnhancedTouchGestureService } from "../../services/enhanced-touch-gesture.service";
import { HapticService } from "../../services/haptic.service";
import { DjMidiService } from "../../services/dj-midi.service";
import { HardwareService } from "../../services/hardware.service";
import { HistoryService } from "../../services/history.service";
import { AutomationService } from "../automation.service";
import { Subject } from "rxjs";
import { QuantizationService } from "../quantization.service";
import { MidiImportService } from "../midi-import.service";
import { StudioFocusService } from "../shared/studio-focus.service";
import { MeterMapService } from "../meter-map.service";

@Component({
  selector: "app-channel-rack",
  standalone: true,
  template: '<div data-testid="channel-rack"></div>',
})
class StubChannelRackComponent {}

describe("PianoRollComponent", () => {
  let component: PianoRollComponent;
  let fixture: ComponentFixture<PianoRollComponent>;

  const mockAudioSession = {
    isPlaying: signal(false),
    isRecording: signal(false),
    togglePlay: jest.fn(),
    toggleRecord: jest.fn(),
    engine: { outputLufs: signal(-14) },
  };

  const mockTracks = signal([
    {
      id: "1",
      name: "Lead",
      instrumentId: "synth",
      notes: [],
      clips: [],
      fxSlots: [],
      gain: 1,
      pan: 0,
      sendA: 0,
      sendB: 0,
      mute: false,
      solo: false,
      steps: [],
      color: "#fff",
    },
  ]);

  const mockMusicManager = {
    tracks: mockTracks,
    selectedTrackId: signal("1"),
    currentStep: signal(0),
    crossLinkRequest: signal(null),
    livePerformance: signal({ octave: 0, chordType: "minor" }),
    setLivePerformance: jest.fn(),
    updateNote: jest.fn(
      (trackId: string, noteId: string, patch: Record<string, unknown>) => {
        mockTracks.update((list) =>
          list.map((t) =>
            t.id === trackId
              ? {
                  ...t,
                  notes: (t.notes ?? []).map((n) =>
                    n.id === noteId ? { ...n, ...patch } : n,
                  ),
                }
              : t,
          ),
        );
      },
    ),
    updateNotes: jest.fn(
      (
        trackId: string,
        updates: Array<{ id: string; patch: Record<string, unknown> }>,
      ) => {
        const byId = new Map(updates.map((u) => [u.id, u.patch]));
        mockTracks.update((list) =>
          list.map((t) =>
            t.id === trackId
              ? {
                  ...t,
                  notes: (t.notes ?? []).map((n) =>
                    byId.has(n.id) ? { ...n, ...byId.get(n.id) } : n,
                  ),
                }
              : t,
          ),
        );
      },
    ),
    addNoteToTrack: jest.fn(),
    applyChordStamp: jest.fn(
      (
        _trackId: string,
        baseMidi: number,
        step: number,
        chordType: string,
        length: number,
        velocity: number,
      ) => {
        const id = `qa-chord-${chordType}`;
        const intervals =
          component?.getChordIntervals?.() ?? [0, 4, 7];
        mockTracks.update((list) =>
          list.map((t: any) => ({
            ...t,
            notes: [
              ...t.notes,
              ...intervals.map((interval, index) => ({
                id: `${id}_${index}`,
                midi: baseMidi + interval,
                step,
                length,
                velocity: index === 0 ? velocity : Math.round(velocity * 0.84 * 100) / 100,
                chordId: id,
              })),
            ],
            chordStamps: [
              ...(t.chordStamps ?? []),
              { id, rootMidi: baseMidi, step, length, quality: chordType, velocity },
            ],
          })) as any,
        );
        return id;
      },
    ),
    updateChordStampQuality: jest.fn(
      (_trackId: string, chordId: string, chordType: string) => {
        const intervals = component?.getChordIntervals?.() ?? [0, 4, 7];
        mockTracks.update((list) =>
          list.map((t: any) => {
            const stamp = t.chordStamps?.find((s: any) => s.id === chordId);
            if (!stamp) return t;
            return {
              ...t,
              chordStamps: t.chordStamps?.map((s: any) =>
                s.id === chordId ? { ...s, quality: chordType } : s,
              ),
              notes: [
                ...t.notes.filter((n: any) => n.chordId !== chordId),
                ...intervals.map((interval, index) => ({
                  id: `${chordId}_${index}`,
                  midi: stamp.rootMidi + interval,
                  step: stamp.step,
                  length: stamp.length,
                  velocity: stamp.velocity,
                  chordId,
                })),
              ],
            };
          }) as any,
        );
        return true;
      },
    ),
    removeNotes: jest.fn(),
    quantizeTrack: jest.fn(),
    duplicateNotes: jest.fn(),
    copyNotes: jest.fn(() => 0),
    pasteNotes: jest.fn(() => ["n-pasted"]),
    noteClipboard: signal<Array<Record<string, unknown>>>([]),
    hasNoteClipboard: jest.fn(() => false),
    strumTrack: jest.fn(),
    getNoteSlideSemitones: jest.fn((n) =>
      n?.isSlide ? (n.pitchBend ?? 0) : 0,
    ),
    humanizeTrack: jest.fn(),
    arpeggiateTrack: jest.fn(),
    repeatTrack: jest.fn(),
    randomizeTrack: jest.fn(() => true),
    rampNoteVelocity: jest.fn(() => true),
    legatoNotes: jest.fn(() => true),
    clipNotesToScale: jest.fn(() => true),
    invertNotes: jest.fn(() => true),
    mirrorNotes: jest.fn(() => true),
    transposeNotes: jest.fn(() => true),
    selectedTrack: computed(() => mockTracks()[0] ?? null),
    engine: { scaleMode: signal("major"), scaleLock: signal(false) },
  };

  const mockMeterMap = {
    markers: signal<
      Array<{ id: string; step: number; beats: number; unit: number }>
    >([]),
  };

  const mockAudioEngine = {
    tempo: signal(120),
    visualStep: signal(0),
    stepsPerBarAt: jest.fn((_step: number) => 16),
    stepsPerNotatedBeatAt: jest.fn((_step: number) => 4),
    stepAtBar: jest.fn((bar: number) => bar * 16),
    metronomeEnabled: signal(false),
    resume: jest.fn(),
    toggleMetronome: jest.fn(() => {
      mockAudioEngine.metronomeEnabled.update((value) => !value);
      return mockAudioEngine.metronomeEnabled();
    }),
  };

  const mockEnhancedTouchGestures = {
    zoomLevel: signal(1),
    verticalZoomLevel: signal(1),
    handlePinch: jest.fn(),
    setZoom: jest.fn((level: number) =>
      mockEnhancedTouchGestures.zoomLevel.set(level),
    ),
    adjustZoom: jest.fn(),
    resetZoom: jest.fn(),
    resetPinch: jest.fn(),
  };

  const mockHaptic = {
    light: jest.fn(),
    medium: jest.fn(),
    drumHit: jest.fn(),
    preset: jest.fn(),
    velocity: jest.fn(),
  };

  const performerCC = new Subject<{
    controller: number;
    value: number;
    channel: number;
  }>();
  const performerPitchBend = new Subject<{ value: number; channel: number }>();
  const performerNoteOn = new Subject<{
    note: number;
    velocity: number;
    channel: number;
  }>();
  const performerNoteOff = new Subject<{
    note: number;
    velocity: number;
    channel: number;
  }>();

  const mockDjMidi = {
    sendCC: jest.fn(),
    sendPitchBend: jest.fn(),
    setCcOutput: jest.fn(),
    ccOutputIndex: signal(0),
    ccOutputNames: signal(["MIDI Output 1", "MIDI Output 2"]),
    performerNoteOn,
    performerNoteOff,
    performerCC,
    performerPitchBend,
    performerCCMap: signal([]),
    startPerformerLearn: jest.fn(),
    cancelPerformerLearn: jest.fn(),
    midiActivityPulse: signal(false),
    lastMidiMessage: signal(null),
    connectedDevices: signal([]),
    midiOutputs: signal([]),
  };

  const mockAutomation = {
    lanes: signal([]),
    ensureLane: jest.fn(() => ({ id: "auto-lane-test" })),
    addPoint: jest.fn(),
    setPoints: jest.fn(),
  };

  const mockHardware = {
    sustainActive: signal(false),
    sustainHalfPedal: signal(false),
    sustainAmount: signal(127),
    lastSustainReleaseCount: signal(0),
  };

  const mockHistory = {
    execute: jest.fn(),
  };
  const mockMidiImport = {
    importFileToTrack: jest.fn(async () => ({
      trackCount: 1,
      noteCount: 0,
      skippedNotes: 0,
      noteIds: [] as string[],
      lastStep: 0,
    })),
  };

  const mockQuantization = {
    presets: [{ id: "straight_1_16", name: "Straight 1/16" }],
    selectedPresetId: signal("straight_1_16"),
    quantizeNotes: jest.fn((notes: any[]) => ({
      quantized: notes.map((n) => ({ ...n, step: Math.round(n.step) })),
      changedCount: notes.length,
      averageOffset: 0.25,
    })),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    await TestBed.configureTestingModule({
      imports: [
        PianoRollComponent,
        CommonModule,
        FormsModule,
        StubChannelRackComponent,
      ],
      providers: [
        { provide: AudioSessionService, useValue: mockAudioSession },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: AudioEngineService, useValue: mockAudioEngine },
        {
          provide: EnhancedTouchGestureService,
          useValue: mockEnhancedTouchGestures,
        },
        { provide: HapticService, useValue: mockHaptic },
        { provide: DjMidiService, useValue: mockDjMidi },
        { provide: AutomationService, useValue: mockAutomation },
        { provide: HardwareService, useValue: mockHardware },
        { provide: HistoryService, useValue: mockHistory },
        { provide: QuantizationService, useValue: mockQuantization },
        { provide: MidiImportService, useValue: mockMidiImport },
        { provide: MeterMapService, useValue: mockMeterMap },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PianoRollComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    // Reset shared mock state between tests
    mockAutomation.addPoint.mockClear();
    mockAutomation.ensureLane.mockClear();
    mockAutomation.setPoints.mockClear();
    mockDjMidi.sendCC.mockClear();
    mockDjMidi.sendPitchBend.mockClear();
    mockDjMidi.setCcOutput.mockClear();
    mockDjMidi.startPerformerLearn.mockClear();
    mockDjMidi.cancelPerformerLearn.mockClear();
    mockHistory.execute.mockClear();
    mockQuantization.quantizeNotes.mockClear();
    mockHardware.sustainActive.set(false);
    mockHardware.sustainHalfPedal.set(false);
    mockHardware.sustainAmount.set(127);
    mockHardware.lastSustainReleaseCount.set(0);
    mockEnhancedTouchGestures.zoomLevel.set(1);
    mockEnhancedTouchGestures.verticalZoomLevel.set(1);
    component.ccRecordArmed.set(false);
    component.ccLaneLearnTarget.set(null);
    mockMusicManager.currentStep.set(0);
    mockMidiImport.importFileToTrack.mockClear();
    mockAudioEngine.stepsPerBarAt.mockReturnValue(16);
    mockAudioEngine.stepsPerNotatedBeatAt.mockReturnValue(4);
    mockAudioEngine.stepAtBar.mockImplementation((bar: number) => bar * 16);
    mockMeterMap.markers.set([]);
  });

  it("routes a window keydown to both the shortcut and selection handlers", () => {
    const shortcuts = jest.spyOn(component, "onKey");
    const selection = jest.spyOn(component, "onSelectionKeydown");
    const event = new KeyboardEvent("keydown", { key: "d" });

    component.onWindowKeydown(event);

    expect(shortcuts).toHaveBeenCalledWith(event);
    expect(selection).toHaveBeenCalledWith(event);
  });

  it("keeps the tool when a letter arrives with a modifier", () => {
    component.setEditMode("select");
    component.onWindowKeydown(new KeyboardEvent("keydown", { key: "d", ctrlKey: true }));
    expect(component.editMode()).toBe("select");
  });

  it("offers a chord-type picker once the chord stamp is active", () => {
    component.setEditMode("chord");
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector(
      ".pr-chord-select",
    ) as HTMLSelectElement;
    expect(select).toBeTruthy();
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      "major",
      "minor",
      "min7",
      "maj7",
      "dom7",
      "sus4",
      "dim",
    ]);

    select.value = "maj7";
    select.dispatchEvent(new Event("change"));
    fixture.detectChanges();

    expect(component.selectedChordType()).toBe("maj7");
    expect(component.getChordIntervals()).toEqual([0, 4, 7, 11]);
  });

  it("stamps a chord as one chord object and changes its quality in place", () => {
    const original = mockTracks();
    mockTracks.set([{ ...original[0], notes: [], chordStamps: [] } as any]);
    try {
      component.setEditMode("chord");
      component.selectedChordType.set("major");
      (component as any).createNoteAt(0, 60);

      expect(mockMusicManager.applyChordStamp).toHaveBeenCalledWith(
        "1",
        60,
        0,
        "major",
        expect.any(Number),
        0.9,
      );
      expect(mockMusicManager.addNoteToTrack).not.toHaveBeenCalled();
      let track = mockTracks()[0] as any;
      expect(track.notes.map((n: any) => n.midi)).toEqual([60, 64, 67]);
      expect(track.notes.every((n: any) => n.chordId === "qa-chord-major")).toBe(
        true,
      );
      expect(track.chordStamps[0].quality).toBe("major");

      component.selectedChordType.set("min7");
      (component as any).createNoteAt(0, 60);

      expect(mockMusicManager.updateChordStampQuality).toHaveBeenCalledWith(
        "1",
        "qa-chord-major",
        "min7",
      );
      track = mockTracks()[0] as any;
      expect(track.notes.map((n: any) => n.midi)).toEqual([60, 63, 67, 70]);
      expect(track.chordStamps[0].quality).toBe("min7");
    } finally {
      mockTracks.set(original);
    }
  });

  it("records a tempo preset or nudge as one undoable step", () => {
    mockAudioEngine.tempo.set(120);
    try {
      component.setTempo(140);

      expect(mockAudioEngine.tempo()).toBe(140);
      const command = mockHistory.execute.mock.calls[0][0];
      expect(command.name).toBe("Set tempo · 140 BPM");

      command.undo();
      expect(mockAudioEngine.tempo()).toBe(120);
      command.execute();
      expect(mockAudioEngine.tempo()).toBe(140);
    } finally {
      // The suite shares one engine mock; leave the tempo where it started.
      mockAudioEngine.tempo.set(120);
    }
  });

  it("edits the tempo marker in force while a tempo map plays", () => {
    expect(component.tempoFromMap()).toBe(false);
    const marker = component.tempoMap.addMarker(32, 90)!;
    mockAudioEngine.visualStep.set(32);
    try {
      fixture.detectChanges();
      expect(component.tempoLabel()).toBe("90");
      expect(component.tempoFromMap()).toBe(true);
      expect(
        fixture.nativeElement.querySelector(".pr-tempo-map"),
      ).not.toBeNull();

      component.nudgeTempo(1);

      expect(component.tempoLabel()).toBe("91");
      expect(
        component.tempoMap.markers().find((entry) => entry.id === marker.id)
          ?.bpm,
      ).toBe(91);
      expect(mockAudioEngine.tempo()).toBe(120);

      const command = mockHistory.execute.mock.calls.at(-1)![0];
      command.undo();
      expect(component.tempoLabel()).toBe("90");
    } finally {
      component.tempoMap.clear();
      mockAudioEngine.visualStep.set(0);
      mockAudioEngine.tempo.set(120);
    }
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("should call fitToPage", () => {
    const spy = jest.spyOn(component, "fitToPage");
    component.fitToPage();
    expect(spy).toHaveBeenCalled();
  });

  it("should toggle CC record arm", () => {
    expect(component.ccRecordArmed()).toBe(false);
    component.toggleCcRecord();
    expect(component.ccRecordArmed()).toBe(true);
    component.toggleCcRecord();
    expect(component.ccRecordArmed()).toBe(false);
  });

  it("should send CC via the dedicated CC output selector", () => {
    component.djMidi.setCcOutput(1);
    expect(mockDjMidi.setCcOutput).toHaveBeenCalledWith(1);
    component.updateCcLaneValue("pan", 64);
    expect(mockDjMidi.sendCC).toHaveBeenCalledWith(10, 64, 0);
  });

  it("should record a CC keyframe when armed and playing", () => {
    mockAudioSession.isPlaying.set(true);
    component.toggleCcRecord();
    component.updateCcLaneValue("cut", 90);
    expect(mockAutomation.ensureLane).toHaveBeenCalledWith(
      "1",
      "cc_cutoff",
      expect.objectContaining({ min: 0, max: 127 }),
    );
    expect(mockAutomation.addPoint).toHaveBeenCalledWith(
      "auto-lane-test",
      expect.any(Number),
      90,
    );
  });

  it("should not record keyframes when transport is stopped", () => {
    mockAudioSession.isPlaying.set(false);
    component.toggleCcRecord();
    component.updateCcLaneValue("mod", 20);
    expect(mockAutomation.addPoint).not.toHaveBeenCalled();
  });

  it("should reflect incoming MIDI CC on the matching lane", () => {
    performerCC.next({ controller: 74, value: 0.5, channel: 0 });
    expect(component.ccLaneValues()["cut"]).toBe(64);
  });

  it("should record incoming MIDI CC when armed and playing", () => {
    mockAudioSession.isPlaying.set(true);
    component.toggleCcRecord();
    performerCC.next({ controller: 11, value: 1.0, channel: 0 });
    expect(mockAutomation.ensureLane).toHaveBeenCalledWith(
      "1",
      "cc_expression",
      expect.anything(),
    );
    expect(mockAutomation.addPoint).toHaveBeenCalledWith(
      "auto-lane-test",
      expect.any(Number),
      127,
    );
  });

  it("should route the bend lane through MIDI pitch bend (0xE0)", () => {
    component.updateCcLaneValue("bend", 96);
    expect(mockDjMidi.sendPitchBend).toHaveBeenCalledWith(
      expect.closeTo(0.51, 0.01),
      0,
    );
    expect(mockDjMidi.sendCC).not.toHaveBeenCalledWith(0, 96, 0);
  });

  it("should reflect incoming MIDI pitch bend on the bend lane", () => {
    performerPitchBend.next({ value: 0.5, channel: 0 });
    expect(component.ccLaneValues()["bend"]).toBe(95);
  });

  it("should hold sustained notes while the sustain pedal is engaged", () => {
    mockHardware.sustainActive.set(true);
    // Simulate an external note-on → preview + sustained tracking
    performerNoteOn.next({ note: 60, velocity: 0.8, channel: 0 });
    performerNoteOff.next({ note: 60, velocity: 0, channel: 0 });
    expect(component["sustainedNotes"].has(60)).toBe(true);
    // Releasing the pedal clears held notes
    mockHardware.sustainActive.set(false);
    performerNoteOn.next({ note: 61, velocity: 0.8, channel: 0 });
    performerNoteOff.next({ note: 61, velocity: 0, channel: 0 });
    expect(component["sustainedNotes"].has(61)).toBe(false);
  });

  it("should build a CC lane readout from recorded automation keyframes", () => {
    mockAutomation.lanes.set([
      {
        id: "l1",
        target: { trackId: "1", parameter: "cc_cutoff" },
        points: [
          { time: 0, value: 0 },
          { time: 8, value: 127 },
        ],
      },
    ]);
    const readout = component.ccLaneReadouts();
    expect(readout["cut"]).toHaveLength(2);
    expect(readout["cut"][0]).toEqual({ x: 0, y: 0 });
    expect(readout["cut"][1]).toEqual({ x: expect.any(Number), y: 100 });
  });

  it("should commit one undoable step when CC recording stops", () => {
    mockAudioSession.isPlaying.set(true);
    component.toggleCcRecord();
    component.updateCcLaneValue("pan", 80);
    component.toggleCcRecord();
    expect(mockHistory.execute).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Record CC automation" }),
    );
    // Undo restores the snapshot through setPoints
    const call = mockHistory.execute.mock.calls[0][0];
    call.undo();
    expect(mockAutomation.setPoints).toHaveBeenCalled();
  });

  it("should send CC on the per-lane MIDI channel", () => {
    component.setCcLaneChannel("pan", 3);
    component.updateCcLaneValue("pan", 64);
    expect(mockDjMidi.sendCC).toHaveBeenCalledWith(10, 64, 3);
  });

  it("should only match incoming CC on the lane channel", () => {
    // CC10 on channel 0 does not match the pan lane now routed to CH3
    component.setCcLaneChannel("pan", 3);
    performerCC.next({ controller: 10, value: 0.5, channel: 0 });
    expect(component.ccLaneValues()["pan"]).toBe(64);
    performerCC.next({ controller: 10, value: 0.25, channel: 3 });
    expect(component.ccLaneValues()["pan"]).toBe(32);
  });

  it("should start MIDI Learn for a lane and adopt the captured mapping", () => {
    component.startCcLaneLearn("cut");
    expect(mockDjMidi.startPerformerLearn).toHaveBeenCalledWith("cc_lane_cut");
    expect(component.isCcLaneLearning("cut")).toBe(true);
    // Simulate the DJ service recording a capture for this target
    mockDjMidi.performerCCMap.set([
      { controller: 73, channel: 5, target: "cc_lane_cut" },
    ]);
    // Let the effect flush
    TestBed.flushEffects();
    expect(component.ccLaneController()["cut"]).toBe(73);
    expect(component.ccLaneChannel()["cut"]).toBe(5);
    expect(component.isCcLaneLearning("cut")).toBe(false);
  });

  it("should cancel MIDI Learn", () => {
    component.startCcLaneLearn("mod");
    component.cancelCcLaneLearn();
    expect(mockDjMidi.cancelPerformerLearn).toHaveBeenCalled();
    expect(component.isCcLaneLearning("mod")).toBe(false);
  });

  it("should surface half-pedal + release count from the hardware layer", () => {
    mockHardware.sustainHalfPedal.set(true);
    mockHardware.sustainAmount.set(40);
    mockHardware.lastSustainReleaseCount.set(3);
    expect(component.sustainHalfPedal()).toBe(true);
    expect(component.sustainAmount()).toBe(40);
    expect(component.sustainReleaseCount()).toBe(3);
  });

  it("should open the bezier editor with the real automation lane id", () => {
    const emitSpy = jest.spyOn(component.openBezierEditor, "emit");
    component.openBezierForCcLane("cut");
    expect(mockAutomation.ensureLane).toHaveBeenCalledWith(
      "1",
      "cc_cutoff",
      expect.anything(),
    );
    expect(emitSpy).toHaveBeenCalledWith("auto-lane-test");
  });

  it("should auto-open the bezier editor for the last recorded lane on disarm", () => {
    const emitSpy = jest.spyOn(component.openBezierEditor, "emit");
    mockAudioSession.isPlaying.set(true);
    component.toggleCcRecord();
    component.updateCcLaneValue("cut", 90);
    component.toggleCcRecord();
    expect(emitSpy).toHaveBeenCalledWith("auto-lane-test");
  });

  it("should toggle slide on the selected notes", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [{ id: "n1", midi: 60, step: 0, length: 1, velocity: 0.8 }],
      },
    ]);
    component.selectedNoteIds.set(new Set(["n1"]));
    component.toggleSlideOnSelection();
    expect(mockMusicManager.updateNote).toHaveBeenCalledWith(
      "1",
      "n1",
      expect.objectContaining({ isSlide: true, pitchBend: 2 }),
    );
    expect(component.selectedNoteIsSlide()).toBe(true);
  });

  it("should un-toggle slide on the selected notes", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          {
            id: "n2",
            midi: 62,
            step: 0,
            length: 1,
            velocity: 0.8,
            isSlide: true,
          },
        ],
      },
    ]);
    component.selectedNoteIds.set(new Set(["n2"]));
    component.toggleSlideOnSelection();
    expect(mockMusicManager.updateNote).toHaveBeenCalledWith(
      "1",
      "n2",
      expect.objectContaining({ isSlide: false }),
    );
  });

  it("should do nothing when no notes are selected", () => {
    component.selectedNoteIds.set(new Set());
    component.toggleSlideOnSelection();
    expect(mockMusicManager.updateNote).not.toHaveBeenCalled();
  });

  it("should quantize selected notes through history", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [{ id: "n1", midi: 60, step: 1.4, length: 1, velocity: 0.8 }],
      },
    ]);
    component.selectedNoteIds.set(new Set(["n1"]));
    component.quantizeSelection();
    expect(mockQuantization.quantizeNotes).toHaveBeenCalled();
    expect(mockHistory.execute).toHaveBeenCalledWith(
      expect.objectContaining({ name: expect.stringContaining("Quantize") }),
    );
    const cmd = mockHistory.execute.mock.calls[0][0];
    cmd.execute();
    expect(mockMusicManager.tracks()[0].notes[0].step).toBe(1);
  });

  it("should duplicate selected notes", () => {
    component.selectedNoteIds.set(new Set(["n1", "n2"]));
    component.duplicateSelection();
    expect(mockMusicManager.duplicateNotes).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      1,
    );
  });

  it("duplicates the selection one bar later and selects the copies", () => {
    mockMusicManager.tracks.update((tracks) => [
      {
        ...tracks[0],
        notes: [
          { id: "n1", midi: 60, step: 2, length: 1, velocity: 0.8 },
          { id: "n2", midi: 64, step: 6, length: 1, velocity: 0.8 },
        ],
      },
    ]);
    mockMusicManager.duplicateNotes.mockClear();
    mockMusicManager.duplicateNotes.mockReturnValueOnce([
      "copy-n1",
      "copy-n2",
    ]);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.duplicateSelectionToNextBar();

    expect(mockMusicManager.duplicateNotes).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      16,
    );
    expect(component.selectedNoteIds()).toEqual(
      new Set(["copy-n1", "copy-n2"]),
    );
  });

  it("duplicates one meter-aware bar later in 3/4", () => {
    mockMusicManager.tracks.update((tracks) => [
      {
        ...tracks[0],
        notes: [
          { id: "n1", midi: 60, step: 2, length: 1, velocity: 0.8 },
          { id: "n2", midi: 64, step: 6, length: 1, velocity: 0.8 },
        ],
      },
    ]);
    mockMusicManager.duplicateNotes.mockClear();
    mockMusicManager.duplicateNotes.mockReturnValueOnce([
      "copy-n1",
      "copy-n2",
    ]);
    // A 3/4 bar is 12 sixteenth steps, not 16.
    mockAudioEngine.stepsPerBarAt.mockReturnValue(12);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.duplicateSelectionToNextBar();

    expect(mockAudioEngine.stepsPerBarAt).toHaveBeenCalledWith(2);
    expect(mockMusicManager.duplicateNotes).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      12,
    );
    expect(component.selectedNoteIds()).toEqual(
      new Set(["copy-n1", "copy-n2"]),
    );
  });

  it("labels 3/4 bars with three beats", () => {
    mockAudioEngine.stepsPerBarAt.mockReturnValue(12);
    component.gridSteps.set(24);

    expect(component.beatLabels().map((label) => label.label)).toEqual([
      "1.1",
      "1.2",
      "1.3",
      "2.1",
      "2.2",
      "2.3",
    ]);
  });

  it("labels 6/8 bars with six eighth-note beats", () => {
    mockAudioEngine.stepsPerBarAt.mockReturnValue(12);
    mockAudioEngine.stepsPerNotatedBeatAt.mockReturnValue(2);
    component.gridSteps.set(24);

    expect(component.beatLabels().map((label) => label.label)).toEqual([
      "1.1",
      "1.2",
      "1.3",
      "1.4",
      "1.5",
      "1.6",
      "2.1",
      "2.2",
      "2.3",
      "2.4",
      "2.5",
      "2.6",
    ]);
  });

  it("redraws the grid when a mid-song meter marker is added or changed", () => {
    const dirty = jest.spyOn(component as any, "markDirty");
    dirty.mockClear();

    mockMeterMap.markers.set([
      { id: "meter-mid", step: 16, beats: 3, unit: 4 },
    ]);
    TestBed.flushEffects();
    expect(dirty).toHaveBeenCalledTimes(1);

    mockMeterMap.markers.update((markers) =>
      markers.map((marker) => ({ ...marker, beats: 6, unit: 8 })),
    );
    TestBed.flushEffects();
    expect(dirty).toHaveBeenCalledTimes(2);
  });

  it("draws the meter-aware beat labels on the grid", () => {
    mockAudioEngine.stepsPerBarAt.mockReturnValue(12);
    component.gridSteps.set(24);
    fixture.detectChanges();

    const labels = Array.from(
      fixture.nativeElement.querySelectorAll(".pr-beat-label"),
    ).map((label) => (label as HTMLElement).textContent?.trim());

    expect(labels).toEqual(["1.1", "1.2", "1.3", "2.1", "2.2", "2.3"]);
  });

  it("fits the page using the meter-aware clip end", () => {
    mockAudioEngine.stepsPerBarAt.mockReturnValue(12);
    mockAudioEngine.stepAtBar.mockImplementation((bar: number) => bar * 12);
    mockTracks.update((t) => [
      {
        ...t[0],
        notes: [],
        clips: [{ id: "c1", start: 2, length: 1 } as any],
      },
    ]);
    const zoom = jest.spyOn(component as any, "applyZoom");

    component.fitToPage();

    // Bar 3 ends at step 36; one 12-step pad gives 48 → 200%.
    expect(zoom).toHaveBeenCalledWith(2);
  });

  it("expands the grid by one meter-aware bar", () => {
    mockAudioEngine.stepsPerBarAt.mockReturnValue(12);
    component.gridSteps.set(24);

    component.expandGrid();

    expect(component.gridSteps()).toBe(36);
  });

  it("scopes Humanize, Strum, Arp and Repeat to the selected notes", () => {
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.humanizeNotes();
    expect(mockMusicManager.humanizeTrack).toHaveBeenCalledWith("1", [
      "n1",
      "n2",
    ]);

    component.strumNotes();
    expect(mockMusicManager.strumTrack).toHaveBeenCalledWith("1", [
      "n1",
      "n2",
    ]);

    component.arpeggiateNotes();
    expect(mockMusicManager.arpeggiateTrack).toHaveBeenCalledWith("1", [
      "n1",
      "n2",
    ]);

    component.repeatNotes();
    expect(mockMusicManager.repeatTrack).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      1,
    );
  });

  it("cycles note repeat rates and passes the selected rate", () => {
    mockMusicManager.repeatTrack.mockClear();
    component.selectedNoteIds.set(new Set(["n1"]));

    expect(component.noteRepeatRateLabel()).toBe("1/16");
    component.cycleNoteRepeatRate();
    expect(component.noteRepeatRateLabel()).toBe("1/4");

    component.repeatNotes();
    expect(mockMusicManager.repeatTrack).toHaveBeenCalledWith("1", ["n1"], 4);
  });

  it("generates a random scale-locked pattern in the current bar", () => {
    mockMusicManager.randomizeTrack.mockClear();
    mockMusicManager.currentStep.set(24);
    component.focusedMidi.set(64);
    component.snap.set("1/8");
    component.selectedNoteIds.set(new Set(["n1"]));

    component.randomizeNotes();

    expect(mockMusicManager.randomizeTrack).toHaveBeenCalledWith(
      "1",
      expect.objectContaining({
        startStep: 16,
        steps: 16,
        grid: 2,
        baseMidi: 64,
        pitchClasses: [0, 2, 4, 5, 7, 9, 11],
      }),
    );
    expect(component.selectedNoteIds().size).toBe(0);
  });

  it("passes the selected curve to the velocity ramp", () => {
    mockMusicManager.rampNoteVelocity.mockClear();
    mockMusicManager.rampNoteVelocity.mockReturnValue(true);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));
    component.setVelocityCurve("s-curve");

    component.rampSelectedVelocity("up");

    expect(mockMusicManager.rampNoteVelocity).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      "up",
      "s-curve",
    );
  });

  it("ramps the selected velocities in either direction", () => {
    mockMusicManager.rampNoteVelocity.mockClear();
    mockMusicManager.rampNoteVelocity.mockReturnValue(true);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.rampSelectedVelocity("up");
    expect(mockMusicManager.rampNoteVelocity).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      "up",
      "linear",
    );

    mockMusicManager.rampNoteVelocity.mockClear();
    component.rampSelectedVelocity("down");
    expect(mockMusicManager.rampNoteVelocity).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      "down",
      "linear",
    );
  });

  it("legato-joins the selected notes", () => {
    mockMusicManager.legatoNotes.mockClear();
    mockMusicManager.legatoNotes.mockReturnValue(true);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.legatoSelection();

    expect(mockMusicManager.legatoNotes).toHaveBeenCalledWith("1", [
      "n1",
      "n2",
    ]);
  });

  it("transposes the selection by octave in either direction", () => {
    mockMusicManager.transposeNotes.mockClear();
    mockMusicManager.transposeNotes.mockReturnValue(true);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.transposeSelection(12);
    expect(mockMusicManager.transposeNotes).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      12,
    );

    mockMusicManager.transposeNotes.mockClear();
    component.transposeSelection(-12);
    expect(mockMusicManager.transposeNotes).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      -12,
    );
  });

  it("inverts the selected pitches around their centre", () => {
    mockMusicManager.invertNotes.mockClear();
    mockMusicManager.invertNotes.mockReturnValue(true);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.invertSelection();

    expect(mockMusicManager.invertNotes).toHaveBeenCalledWith("1", [
      "n1",
      "n2",
    ]);
  });

  it("mirrors the selected timing across the selection", () => {
    mockMusicManager.mirrorNotes.mockClear();
    mockMusicManager.mirrorNotes.mockReturnValue(true);
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.mirrorSelection();

    expect(mockMusicManager.mirrorNotes).toHaveBeenCalledWith("1", [
      "n1",
      "n2",
    ]);
  });


  it("shows and snaps micro-offset on the PPQ tick grid", () => {
    mockTracks.update((list) =>
      list.map((track) => ({
        ...track,
        notes: [
          { id: "micro", midi: 60, step: 4, length: 1, velocity: 0.8 },
        ],
      })) as any,
    );
    component.selectedNoteIds.set(new Set(["micro"]));

    component.setSelectedMicroOffset(1 / 3);

    const saved = (mockTracks()[0].notes?.[0] as any)?.microOffset;
    expect(saved).toBeCloseTo(80 / 240, 12);
    expect(component.selectedNoteMicroOffsetTicks()).toBe(80);
  });

  it("clips the selection to the current key and scale", () => {
    mockMusicManager.clipNotesToScale.mockClear();
    mockMusicManager.clipNotesToScale.mockReturnValue(true);
    component.selectedKey.set("C");
    component.selectedScale.set("major");
    component.selectedNoteIds.set(new Set(["n1", "n2"]));

    component.clipSelectionToScale();

    expect(mockMusicManager.clipNotesToScale).toHaveBeenCalledWith(
      "1",
      ["n1", "n2"],
      [0, 2, 4, 5, 7, 9, 11],
    );
  });

  it("does not legato-join fewer than two selected notes", () => {
    mockMusicManager.legatoNotes.mockClear();
    component.selectedNoteIds.set(new Set(["n1"]));

    component.legatoSelection();

    expect(mockMusicManager.legatoNotes).not.toHaveBeenCalled();
  });

  it("does not ramp fewer than two selected notes", () => {
    mockMusicManager.rampNoteVelocity.mockClear();
    component.selectedNoteIds.set(new Set(["n1"]));

    component.rampSelectedVelocity("up");

    expect(mockMusicManager.rampNoteVelocity).not.toHaveBeenCalled();
  });

  it("falls back to the whole track for Humanize but requires a selection for Strum/Arp/Repeat", () => {
    mockMusicManager.humanizeTrack.mockClear();
    mockMusicManager.strumTrack.mockClear();
    mockMusicManager.arpeggiateTrack.mockClear();
    mockMusicManager.repeatTrack.mockClear();
    component.selectedNoteIds.set(new Set());

    component.humanizeNotes();
    component.strumNotes();
    component.arpeggiateNotes();
    component.repeatNotes();

    expect(mockMusicManager.humanizeTrack).toHaveBeenCalledWith("1", undefined);
    expect(mockMusicManager.strumTrack).not.toHaveBeenCalled();
    expect(mockMusicManager.arpeggiateTrack).not.toHaveBeenCalled();
    expect(mockMusicManager.repeatTrack).not.toHaveBeenCalled();
  });

  it("should delete selected notes and clear selection", () => {
    component.selectedNoteIds.set(new Set(["n1"]));
    component.deleteSelection();
    expect(mockMusicManager.removeNotes).toHaveBeenCalledWith("1", ["n1"]);
    expect(component.selectedNoteIds().size).toBe(0);
  });

  it("imports a dropped MIDI file at the playhead and reveals the notes", async () => {
    mockMusicManager.currentStep.set(12);
    const file = { name: "phrase.mid", type: "audio/midi" } as File;
    mockMidiImport.importFileToTrack.mockResolvedValueOnce({
      trackCount: 1,
      noteCount: 2,
      skippedNotes: 0,
      noteIds: ["m1", "m2"],
      lastStep: 80,
    });

    await component.onGridDrop({
      preventDefault: jest.fn(),
      dataTransfer: { files: [file] },
    } as unknown as DragEvent);

    expect(mockMidiImport.importFileToTrack).toHaveBeenCalledWith(
      file,
      "1",
      12,
    );
    expect(component.selectedNoteIds()).toEqual(new Set(["m1", "m2"]));
    expect(component.gridSteps()).toBe(96);
  });

  it("pads a dropped MIDI import to a whole 3/4 bar", async () => {
    mockAudioEngine.stepsPerBarAt.mockReturnValue(12);
    mockMidiImport.importFileToTrack.mockResolvedValueOnce({
      trackCount: 1,
      noteCount: 2,
      skippedNotes: 0,
      noteIds: ["m1", "m2"],
      lastStep: 100,
    });
    component.gridSteps.set(64);

    await component.onGridDrop({
      preventDefault: jest.fn(),
      dataTransfer: {
        files: [{ name: "phrase.mid", type: "audio/midi" } as File],
      },
    } as unknown as DragEvent);

    // 101 steps need nine 12-step bars, not seven 16-step bars.
    expect(component.gridSteps()).toBe(108);
  });

  it("rejects a non-MIDI file dropped on the roll", async () => {
    const file = { name: "notes.txt", type: "text/plain" } as File;
    await component.onGridDrop({
      preventDefault: jest.fn(),
      dataTransfer: { files: [file] },
    } as unknown as DragEvent);

    expect(mockMidiImport.importFileToTrack).not.toHaveBeenCalled();
  });

  it("selects an existing note from the WebGL grid hit-test path", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          { id: "hit-note", midi: 60, step: 4, length: 1, velocity: 0.7 },
        ],
      },
    ]);

    component.setEditMode("select");
    (component as any).handleGridInteraction(4, 60, { previewExisting: true });

    expect(component.selectedNoteIds()).toEqual(new Set(["hit-note"]));
  });

  it("supports keyboard selection and deletion on the grid", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          { id: "grid-note", midi: 60, step: 2, length: 1, velocity: 0.8 },
        ],
      },
    ]);
    component.focusedStep.set(2);
    component.focusedMidi.set(60);
    component.setEditMode("select");

    component.onGridKeydown({
      key: "Enter",
      preventDefault: jest.fn(),
      target: document.createElement("div"),
    } as any);
    expect(component.selectedNoteIds()).toEqual(new Set(["grid-note"]));

    component.onGridKeydown({
      key: "Delete",
      preventDefault: jest.fn(),
      target: document.createElement("div"),
    } as any);
    expect(mockMusicManager.removeNotes).toHaveBeenCalledWith("1", [
      "grid-note",
    ]);
  });

  it("updates tempo and toggles metronome from the compact transport controls", () => {
    component.nudgeTempo(2);
    expect(mockAudioEngine.tempo()).toBe(122);

    component.toggleMetronome();
    expect(mockAudioEngine.resume).toHaveBeenCalled();
    expect(mockAudioEngine.toggleMetronome).toHaveBeenCalled();
  });

  // ── Sprint A2 — slide-note data path ─────────────────────
  it("getNoteSlideSemitones returns 0 for non-slide notes", () => {
    mockMusicManager.getNoteSlideSemitones.mockReturnValue(0);
    expect(mockMusicManager.getNoteSlideSemitones({ midi: 60 })).toBe(0);
  });

  it("getNoteSlideSemitones returns the clamped bend for slide notes", () => {
    mockMusicManager.getNoteSlideSemitones.mockImplementation((n) =>
      n.isSlide ? 5 : 0,
    );
    expect(
      mockMusicManager.getNoteSlideSemitones({
        midi: 62,
        isSlide: true,
        pitchBend: 5,
      }),
    ).toBe(5);
  });

  it("snaps a dragged note to the active grid instead of leaving fractions", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          { id: "drag-note", midi: 60, step: 4, length: 1, velocity: 0.8 },
        ],
      },
    ]);
    component.selectedNoteIds.set(new Set(["drag-note"]));
    component.setSnap("1/16");

    // Arm the drag the same way a note press does, then move 1.6 steps right
    // and 1 row up (cell 32px, row 22px at default zoom).
    (component as any).startDraggingSelection(0, 0);
    component.onPointerMove({
      clientX: 32 * 1.6,
      clientY: -22,
      pointerType: "mouse",
    } as PointerEvent);

    const note = mockMusicManager.tracks()[0].notes[0];
    // 4 + 1.6 snaps to 6 (1/16 grid), not 5.6; midi moves up one row.
    expect(note.step).toBe(6);
    expect(note.midi).toBe(61);
    component.onPointerUp({ pointerType: "mouse" } as PointerEvent);
  });

  it("preserves relative spacing inside a multi-note drag", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          { id: "a", midi: 60, step: 0, length: 1, velocity: 0.8 },
          { id: "b", midi: 64, step: 3, length: 1, velocity: 0.8 },
        ],
      },
    ]);
    component.selectedNoteIds.set(new Set(["a", "b"]));
    component.setSnap("1/16");

    (component as any).startDraggingSelection(0, 0);
    component.onPointerMove({
      clientX: 32 * 2.4,
      clientY: 0,
      pointerType: "mouse",
    } as PointerEvent);

    const notes = mockMusicManager.tracks()[0].notes;
    const a = notes.find((n) => n.id === "a")!;
    const b = notes.find((n) => n.id === "b")!;
    // Anchor snaps 0 + 2.4 → 2, and the 3-step gap between the notes survives.
    expect(a.step).toBe(2);
    expect(b.step).toBe(5);
    component.onPointerUp({ pointerType: "mouse" } as PointerEvent);
  });

  it("keeps a usable move zone on short notes at the touch resize slop", () => {
    const note = {
      id: "short-note",
      midi: 60,
      step: 0,
      length: 1,
      velocity: 0.8,
    } as any;
    component.selectedNoteIds.set(new Set([note.id]));
    const width = component.cellWidth();

    // Centre press moves; the right-edge band still resizes.
    expect(component.isNoteResizeEdge(note, width / 2, 20)).toBe(false);
    expect(component.isNoteResizeEdge(note, width - 4, 20)).toBe(true);

    // A wide note keeps the full finger-sized edge band.
    expect(
      component.isNoteResizeEdge({ ...note, length: 4 }, 4 * width - 12, 20),
    ).toBe(true);
  });

  it("drag/resize touch gestures are owned by the touch path, not pointermove", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          { id: "touch-note", midi: 60, step: 4, length: 1, velocity: 0.8 },
        ],
      },
    ]);
    component.selectedNoteIds.set(new Set(["touch-note"]));
    component.setSnap("1/16");
    (component as any).startDraggingSelection(0, 0);

    // A compatibility pointermove from a touch screen must not double-apply
    // the drag on top of the touch handlers.
    component.onPointerMove({
      clientX: 32 * 3,
      clientY: 0,
      pointerType: "touch",
    } as PointerEvent);
    expect(mockMusicManager.tracks()[0].notes[0].step).toBe(4);

    component.onPointerUp({ pointerType: "touch" } as PointerEvent);
    // The touch pointerup must NOT clear the drag either — touchend owns it.
    expect((component as any).draggingNotes).not.toBeNull();
    (component as any).draggingNotes = null;
  });

  it("arms a note drag from a touch press and moves it on touchmove", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          { id: "touch-move", midi: 60, step: 4, length: 1, velocity: 0.8 },
        ],
      },
    ]);
    component.setEditMode("select");
    component.setSnap("1/16");
    // Point the ViewChild at a real container so getGridPosition resolves.
    const container = document.createElement("div");
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 400, bottom: 400, right: 400, x: 0, y: 0 }) as DOMRect;
    Object.defineProperty(container, "scrollLeft", { value: 0, writable: true });
    Object.defineProperty(container, "scrollTop", { value: 0, writable: true });
    (component as any).scrollContainer = { nativeElement: container };

    // Press on the note at step 4 / row for midi 60 (32px per cell, 22px rows).
    const rowFor60 = (96 - 1 - (60 - 24)) * 22;
    component.onGridTouchStart({
      touches: [{ clientX: 4 * 32 + 4, clientY: rowFor60 + 4 }],
    } as any);
    expect((component as any).draggingNotes).not.toBeNull();

    // Drag right by two cells and up one row.
    component.onGridTouchMove({
      preventDefault: jest.fn(),
      touches: [
        { clientX: 4 * 32 + 4 + 64, clientY: rowFor60 + 4 - 22 },
      ],
    } as any);
    const note = mockMusicManager.tracks()[0].notes[0];
    expect(note.step).toBe(6);
    expect(note.midi).toBe(61);

    component.onGridTouchEnd({
      changedTouches: [{ clientX: 0, clientY: 0 }],
      touches: [],
    } as any);
    expect((component as any).draggingNotes).toBeNull();
  });

  it("treats an unmoved touch on a resize edge as a tap on the note", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          { id: "edge-note", midi: 60, step: 4, length: 4, velocity: 0.8 },
        ],
      },
    ]);
    component.setEditMode("select");
    component.setSnap("1/16");
    component.selectedNoteIds.set(new Set(["edge-note"]));
    const container = document.createElement("div");
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 400, bottom: 400, right: 400, x: 0, y: 0 }) as DOMRect;
    Object.defineProperty(container, "scrollLeft", { value: 0, writable: true });
    Object.defineProperty(container, "scrollTop", { value: 0, writable: true });
    (component as any).scrollContainer = { nativeElement: container };

    const rowFor60 = (96 - 1 - (60 - 24)) * component.rowHeight();
    const edgeX = 4 * component.cellWidth() + 4 * component.cellWidth() - 6;
    component.onGridTouchStart({
      touches: [{ clientX: edgeX, clientY: rowFor60 + 4 }],
    } as any);
    expect((component as any).resizingNote).not.toBeNull();

    // Release without moving: the tap path must run, not an empty return.
    component.onGridTouchEnd({
      changedTouches: [{ clientX: edgeX, clientY: rowFor60 + 4 }],
      touches: [],
    } as any);

    expect((component as any).resizingNote).toBeNull();
    expect((component as any).drawFromTouch).toBe(true);
    expect(mockMusicManager.tracks()[0].notes).toHaveLength(1);
  });

  it("does not create a stray note after a pinch released one finger at a time", () => {
    mockMusicManager.tracks.update((t) => [{ ...t[0], notes: [] }]);
    component.setEditMode("draw");
    const container = document.createElement("div");
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 400, bottom: 400, right: 400, x: 0, y: 0 }) as DOMRect;
    Object.defineProperty(container, "scrollLeft", { value: 0, writable: true });
    Object.defineProperty(container, "scrollTop", { value: 0, writable: true });
    (component as any).scrollContainer = { nativeElement: container };

    component.onGridTouchStart({
      touches: [
        { clientX: 100, clientY: 100 },
        { clientX: 200, clientY: 100 },
      ],
    } as any);
    // First finger lifts while the second stays down.
    component.onGridTouchEnd({
      changedTouches: [{ clientX: 100, clientY: 100 }],
      touches: [{ clientX: 200, clientY: 100 }],
    } as any);
    expect(mockMusicManager.addNoteToTrack).not.toHaveBeenCalled();

    // Second finger lifts last — still no note.
    component.onGridTouchEnd({
      changedTouches: [{ clientX: 200, clientY: 100 }],
      touches: [],
    } as any);
    expect(mockMusicManager.addNoteToTrack).not.toHaveBeenCalled();
  });

  it("snaps a velocity press to the nearest short-note bar", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [{ id: "v-near", midi: 60, step: 4, length: 1, velocity: 0.8 }],
      },
    ]);
    const lane = {
      scrollLeft: 0,
      getBoundingClientRect: () =>
        ({ left: 0, top: 0, width: 1024, height: 90, right: 1024, bottom: 90 }) as DOMRect,
    };

    component.onVelocityPointerDown({
      currentTarget: lane,
      clientX: 4 * component.cellWidth() - 8,
      clientY: 45,
      pointerType: "touch",
    } as unknown as PointerEvent);

    expect(mockMusicManager.updateNotes).toHaveBeenCalledWith(
      expect.any(String),
      [
        {
          id: "v-near",
          patch: expect.objectContaining({ velocity: expect.any(Number) }),
        },
      ],
      "Set Velocity",
      expect.any(String),
    );
  });

  it("maps a velocity-lane drag against the lane's real height", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [{ id: "v1", midi: 60, step: 0, length: 1, velocity: 0.8 }],
      },
    ]);
    // 90px lane: a press at the vertical midpoint must read ~0.5. The old
    // hardcoded /60 mapping turned that same press into 0.25.
    const lane = {
      scrollLeft: 0,
      getBoundingClientRect: () =>
        ({ left: 0, top: 0, width: 1024, height: 90, right: 1024, bottom: 90 }) as DOMRect,
    };
    component.onVelocityPointerDown({
      clientX: 5,
      clientY: 45,
      currentTarget: lane,
    } as any);

    const velocity = (
      mockMusicManager.updateNotes.mock.calls[0][1] as Array<{
        patch: { velocity: number };
      }>
    )[0].patch.velocity;
    expect(velocity).toBeGreaterThan(0.45);
    expect(velocity).toBeLessThan(0.55);
  });

  it("does not pan the render camera by the scroll offset (native scroll owns the pan)", () => {
    const renderSpy = jest.fn();
    (component as any).isGlInitialized = true;
    (component as any).glRenderer = {
      resize: jest.fn(),
      clear: jest.fn(),
      markDirty: jest.fn(),
      destroy: jest.fn(),
    };
    (component as any).prRenderer = {
      setPixelsPerStep: jest.fn(),
      setRowHeight: jest.fn(),
      setMidiRange: jest.fn(),
      render: renderSpy,
      renderVelocityLane: jest.fn(),
    };
    (component as any).glVelRenderer = {
      resize: jest.fn(),
      clear: jest.fn(),
      destroy: jest.fn(),
    };
    (component as any).scrollContainer = {
      nativeElement: {
        clientWidth: 400,
        clientHeight: 300,
        scrollLeft: 512,
        scrollTop: 128,
      },
    };

    (component as any).renderPianoRoll();

    const camera = renderSpy.mock.calls[0][3];
    expect(camera).toEqual({ scrollX: 0, scrollY: 0, zoom: 1 });
    (component as any).isGlInitialized = false;
  });

  it("zoom buttons actually resize the grid (single zoom source)", () => {
    const before = component.cellWidth();
    component.zoomIn();
    expect(component.cellWidth()).toBeGreaterThan(before);
    expect(component.zoomPercent()).toBe(125);
    expect(mockEnhancedTouchGestures.setZoom).toHaveBeenCalled();

    component.zoomOut();
    expect(component.cellWidth()).toBe(before);
    expect(component.zoomPercent()).toBe(100);
  });

  it("opens the velocity drawer with the Velocity tool and closes it on its own button", () => {
    expect(component.velocityDrawerOpen()).toBe(false);

    component.toggleVelocityTool();
    expect(component.editMode()).toBe("velocity");
    expect(component.velocityDrawerOpen()).toBe(true);

    // The close button lowers the panel but leaves the tool selected. A second
    // tap on the tool re-opens it, and a third lowers it again.
    component.closeVelocityDrawer();
    expect(component.editMode()).toBe("velocity");
    expect(component.velocityDrawerOpen()).toBe(false);

    component.toggleVelocityTool();
    expect(component.velocityDrawerOpen()).toBe(true);
    component.toggleVelocityTool();
    expect(component.velocityDrawerOpen()).toBe(false);
  });

  it("picking another tool lowers the velocity drawer", () => {
    component.setEditMode("velocity");
    expect(component.velocityDrawerOpen()).toBe(true);

    component.setEditMode("draw");
    expect(component.velocityDrawerOpen()).toBe(false);
  });

  it("draws the velocity lane into its own GL canvas", () => {
    const laneRender = jest.fn();
    (component as any).isGlInitialized = true;
    (component as any).glRenderer = {
      resize: jest.fn(),
      clear: jest.fn(),
      markDirty: jest.fn(),
      destroy: jest.fn(),
    };
    (component as any).prRenderer = {
      setPixelsPerStep: jest.fn(),
      setRowHeight: jest.fn(),
      setMidiRange: jest.fn(),
      render: jest.fn(),
      // Drawing through the grid's renderer painted the bars onto the note
      // canvas at lane coordinates instead of the lane, leaving the lane blank.
      renderVelocityLane: laneRender,
    };
    const velRenderer = {
      resize: jest.fn(),
      clear: jest.fn(),
      markDirty: jest.fn(),
      destroy: jest.fn(),
    };
    (component as any).glVelRenderer = velRenderer;
    (component as any).scrollContainer = {
      nativeElement: {
        clientWidth: 400,
        clientHeight: 300,
        scrollLeft: 0,
        scrollTop: 0,
      },
    };

    (component as any).renderPianoRoll();

    expect(laneRender).toHaveBeenCalled();
    expect(laneRender.mock.calls[0][0]).toBe(velRenderer);
    (component as any).isGlInitialized = false;
  });

  it("selectedNoteIsSlide stays true after re-selecting the same notes", () => {
    mockMusicManager.tracks.update((t) => [
      {
        ...t[0],
        notes: [
          {
            id: "n3",
            midi: 60,
            step: 0,
            length: 1,
            velocity: 0.8,
            isSlide: true,
            pitchBend: 3,
          },
        ],
      },
    ]);
    component.selectedNoteIds.set(new Set(["n3"]));
    expect(component.selectedNoteIsSlide()).toBe(true);
  });

  it("pins the key toolbar beneath the measured header height", () => {
    // Default 0px keeps the fallback safe (the bar pins at the top) and the
    // measured value is what the sticky offset actually uses.
    expect(component.headerHeightCss()).toBe("0px");
    component.headerHeight.set(112);
    expect(component.headerHeightCss()).toBe("112px");
    component.headerHeight.set(0);
  });

  it("lets the artist trade row density and remembers the choice", () => {
    localStorage.removeItem("smuve_piano_roll_rows");
    component.rowSize.set("compact");
    const compact = component.rowHeight();

    component.toggleRowSize();

    expect(component.rowSize()).toBe("tall");
    expect(component.rowHeight()).toBeGreaterThanOrEqual(44);
    expect(component.rowHeight()).toBeGreaterThanOrEqual(compact);
    expect(localStorage.getItem("smuve_piano_roll_rows")).toBe("tall");

    component.toggleRowSize();
    expect(component.rowSize()).toBe("compact");
    expect(localStorage.getItem("smuve_piano_roll_rows")).toBe("compact");
    localStorage.removeItem("smuve_piano_roll_rows");
  });


  it("duplicates the selection from the keyboard", () => {
    const duplicate = jest.spyOn(component, "duplicateSelection").mockImplementation(() => undefined);
    component.selectedNoteIds.set(new Set(["note-1"]));

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );

    expect(duplicate).toHaveBeenCalledTimes(1);
    duplicate.mockRestore();
  });

  it("ignores Ctrl+D with no selection and while typing", () => {
    const duplicate = jest.spyOn(component, "duplicateSelection").mockImplementation(() => undefined);
    component.selectedNoteIds.set(new Set());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );

    const input = document.createElement("input");
    document.body.appendChild(input);
    component.selectedNoteIds.set(new Set(["note-1"]));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );
    input.remove();

    expect(duplicate).not.toHaveBeenCalled();
    duplicate.mockRestore();
  });


  it("copies the selection and pastes it at the playhead", () => {
    component.selectedNoteIds.set(new Set(["n1"]));

    component.copySelection();
    expect(mockMusicManager.copyNotes).toHaveBeenCalledWith("1", ["n1"]);

    mockMusicManager.currentStep.set(16);
    mockMusicManager.hasNoteClipboard.mockReturnValue(true);
    component.selectedNoteIds.set(new Set());
    component.pasteNotes();
    expect(mockMusicManager.pasteNotes).toHaveBeenCalledWith("1", 16);
    expect(mockMusicManager.pasteNotes).toHaveBeenCalledTimes(1);
    // The paste becomes the selection so the phrase can be moved right away.
    expect(Array.from(component.selectedNoteIds())).toEqual(["n-pasted"]);
  });

  it("refuses to paste before anything has been copied", () => {
    // Mocks are shared across tests, so the clipboard state left by the copy
    // test has to be reset explicitly.
    mockMusicManager.hasNoteClipboard.mockReturnValue(false);
    mockMusicManager.pasteNotes.mockClear();

    component.pasteNotes();

    expect(mockMusicManager.pasteNotes).not.toHaveBeenCalled();
    expect(component.canPasteNotes()).toBe(false);
  });


  it("offers a paste whenever the service still holds a clipboard", () => {
    // The clipboard lives on the singleton, so a copy taken before the editor
    // was torn down still enables Paste after it is rebuilt.
    mockMusicManager.hasNoteClipboard.mockReturnValue(true);
    expect(component.canPasteNotes()).toBe(true);
  });


  it("shows a six-string fretboard view and adds a note at the focused step", () => {
    mockTracks.update((list) => [{ ...list[0], notes: [] }]);
    mockMusicManager.addNoteToTrack.mockClear();
    component.snap.set("1/16");
    component.scaleLockEnabled.set(false);
    component.focusedStep.set(4);
    component.toggleFretboardView();
    fixture.detectChanges();

    try {
      const panel = fixture.nativeElement.querySelector(
        ".pr-fretboard",
      ) as HTMLElement;
      expect(panel).toBeTruthy();
      expect(
        panel.querySelectorAll(".pr-fretboard-row:not(.pr-fretboard-frets)"),
      ).toHaveLength(6);
      expect(panel.querySelectorAll(".pr-fret-cell")).toHaveLength(78);

      const cell = panel.querySelector(
        '[aria-label="E4 string fret 0: E4"]',
      ) as HTMLButtonElement;
      expect(cell).toBeTruthy();
      cell.click();

      expect(mockMusicManager.addNoteToTrack).toHaveBeenCalledWith(
        "1",
        expect.objectContaining({ midi: 64, step: 4, velocity: 0.8 }),
      );
      expect(component.selectedNoteIds().size).toBe(1);
    } finally {
      component.fretboardOpen.set(false);
      try {
        localStorage.removeItem("smuve_piano_roll_fretboard");
      } catch {
        /* storage unavailable */
      }
    }
  });

  it("marks notes already at the focused step and selects one on fret tap", () => {
    mockTracks.update((list) => [
      {
        ...list[0],
        notes: [
          { id: "fret-note", midi: 45, step: 8, length: 1, velocity: 0.7 },
        ],
      },
    ]);
    mockMusicManager.addNoteToTrack.mockClear();
    component.snap.set("1/16");
    component.focusedStep.set(8);
    component.selectedNoteIds.set(new Set());
    component.fretboardOpen.set(true);
    fixture.detectChanges();

    try {
      const cell = fixture.nativeElement.querySelector(
        '[aria-label="A2 string fret 0: A2, note present"]',
      ) as HTMLButtonElement;
      expect(cell).toBeTruthy();
      expect(cell.classList.contains("active")).toBe(true);
      cell.click();
      fixture.detectChanges();
      expect(component.selectedNoteIds().has("fret-note")).toBe(true);
      expect(mockMusicManager.addNoteToTrack).not.toHaveBeenCalled();
    } finally {
      component.fretboardOpen.set(false);
      component.selectedNoteIds.set(new Set());
      mockTracks.update((list) => [{ ...list[0], notes: [] }]);
    }
  });

  it("stands down while another view owns the shortcuts", () => {
    const focus = TestBed.inject(StudioFocusService);
    const duplicate = jest
      .spyOn(component, "duplicateSelection")
      .mockImplementation(() => undefined);
    component.selectedNoteIds.set(new Set(["n1"]));

    focus.noteActivity("arrangement");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );
    expect(duplicate).not.toHaveBeenCalled();

    component.onPointerActivity();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );
    expect(duplicate).toHaveBeenCalledTimes(1);

    // Focus alone also hands it back: keyboard-only use never clicks here.
    focus.noteActivity("arrangement");
    component.onFocusActivity();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );
    expect(duplicate).toHaveBeenCalledTimes(2);

    duplicate.mockRestore();
    focus.noteActivity("piano-roll");
  });

});
