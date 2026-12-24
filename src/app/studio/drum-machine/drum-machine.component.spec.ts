import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { DrumMachineComponent } from "./drum-machine.component";
import { MusicManagerService } from "../../services/music-manager.service";
import { AudioSessionService } from "../audio-session.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { HistoryService } from "../../services/history.service";
import { AiService } from "../../services/ai.service";
import { InstrumentsService } from "../../services/instruments.service";
import { HapticService } from "../../services/haptic.service";
import { SnackbarService } from "../../services/snackbar.service";
import { signal } from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";

import {
  createMockHapticService,
  createMockAudioSession,
  createMockAudioEngine,
} from "../../testing/mocks/hardware.mock";

describe("DrumMachineComponent", () => {
  let component: DrumMachineComponent;
  let fixture: ComponentFixture<DrumMachineComponent>;

  const mockAudioSession = createMockAudioSession();
  const mockSnack = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
  };

  const mockMusicManager = {
    tracks: signal<any[]>([
      { id: MusicManagerService.DRUM_TRACK_ID, type: "drum", instrumentId: "synth-kit", name: "Drums", notes: [] },
    ]),
    selectedTrackId: signal<string | null>(MusicManagerService.DRUM_TRACK_ID),
    requestCrossLink: jest.fn(),
    stemAudioCache: new Map<string, AudioBuffer>(),
    currentStep: signal(0),
    drumStepAt: (track: any, step: number, patternStep = step) => patternStep % (track.drumPatternLength ?? 64),
    addTrack: jest.fn(),
    applyTrackPatch: jest.fn((trackId: string, patch: any) => {
      mockMusicManager.tracks.set(
        mockMusicManager.tracks().map((track: any) =>
          track.id === trackId ? { ...track, ...patch } : track,
        ),
      );
      return true;
    }),
    addNoteToTrack: jest.fn((trackId: string, note: any) => {
      const tracks = mockMusicManager.tracks();
      const track = tracks.find((t) => t.id === trackId);
      if (track) {
        track.notes.push(note);
        mockMusicManager.tracks.set([...tracks]);
      }
    }),
    removeNotes: jest.fn((trackId: string, noteIds: string[]) => {
      const tracks = mockMusicManager.tracks();
      const track = tracks.find((t) => t.id === trackId);
      if (track) {
        track.notes = track.notes.filter((n) => !noteIds.includes(n.id));
        mockMusicManager.tracks.set([...tracks]);
      }
    }),
    updateNote: jest.fn((trackId: string, noteId: string, patch: any) => {
      const tracks = mockMusicManager.tracks();
      const track = tracks.find((t) => t.id === trackId);
      if (track) {
        const note = track.notes.find((n) => n.id === noteId);
        if (note) Object.assign(note, patch);
        mockMusicManager.tracks.set([...tracks]);
      }
    }),
  };

  const mockAudioEngine = createMockAudioEngine();
  const mockHaptic = { ...createMockHapticService(), velocity: jest.fn() };
  const mockInstruments = {
    isSamplePreset: jest.fn(() => false),
    getPresetSample: jest.fn(),
    loadPresetSample: jest.fn(),
  };

  const mockAiService = {
    generateStrategicDecree: jest.fn(),
    roastComponent: jest.fn(),
  };

  beforeEach(async () => {
    mockMusicManager.tracks.set([
      { id: MusicManagerService.DRUM_TRACK_ID, type: "drum", instrumentId: "synth-kit", name: "Drums", notes: [] },
    ]);
    mockMusicManager.selectedTrackId.set(MusicManagerService.DRUM_TRACK_ID);
    mockMusicManager.stemAudioCache.clear();
    mockMusicManager.addTrack.mockReset();
    mockMusicManager.applyTrackPatch.mockClear();
    mockSnack.info.mockClear();
    mockSnack.success.mockClear();
    mockAudioSession.isPlaying.set(false);
    mockAudioSession.togglePlay.mockClear();
    mockAudioEngine.resume.mockClear();
    mockHaptic.light.mockClear();
    mockHaptic.medium.mockClear();
    mockInstruments.isSamplePreset.mockReturnValue(false);
    await TestBed.configureTestingModule({
      imports: [DrumMachineComponent, CommonModule, FormsModule],
      providers: [
        // The component reads its view from the route; without a router the
        // standalone component cannot resolve ActivatedRoute and every test
        // in this suite dies in construct.
        provideRouter([]),
        { provide: AudioSessionService, useValue: mockAudioSession },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: AudioEngineService, useValue: mockAudioEngine },
        {
          provide: HistoryService,
          useValue: { execute: jest.fn(), coalesce: jest.fn() },
        },
        { provide: InstrumentsService, useValue: mockInstruments },
        { provide: HapticService, useValue: mockHaptic },
        { provide: SnackbarService, useValue: mockSnack },
        { provide: AiService, useValue: mockAiService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DrumMachineComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("initializes with sixteen pads", () => {
    expect(component.pads().length).toBe(16);
    expect(component.pads().map((pad) => pad.midi)).toEqual(
      expect.arrayContaining([36, 38, 39, 42, 46, 41, 43, 49, 37, 44, 51, 54, 56, 60, 70, 75]),
    );
  });

  it("re-tunes the percussion lanes from the core voice of the same family", () => {
    const pads = component.pads();
    const kick = pads.find((pad) => pad.midi === 36)!;
    const rim = pads.find((pad) => pad.midi === 37)!;
    const ride = pads.find((pad) => pad.midi === 51)!;
    const crash = pads.find((pad) => pad.midi === 49)!;

    expect(rim.params.decay).toBe(kick.params.decay);
    expect(ride.params.decay).toBe(crash.params.decay);
  });

  it("selects a pad", () => {
    component.selectPad("pad-38");
    expect(component.selectedPadId()).toBe("pad-38");
  });

  it("toggles a step", () => {
    const padId = component.pads()[0].id;
    component.toggleStep(padId, 0);
    expect(component.getPadStep(padId, 0).active).toBe(true);
  });

  it("edits and auditions the chosen drum channel without changing the other kit", () => {
    const first = mockMusicManager.tracks()[0];
    const second = { id: "second-kit", type: "drum", instrumentId: "synth-kit", name: "Second kit", notes: [] };
    mockMusicManager.tracks.set([first, second]);
    component.selectDrumTrack(second.id);
    const pad = component.pads()[0];
    component.toggleStep(pad.id, 3);
    component.triggerPad(pad);
    component.crossLinkSelectedPad();

    expect(first.notes).toHaveLength(0);
    expect(second.notes).toEqual([expect.objectContaining({ midi: 36, step: 3 })]);
    expect(mockAudioEngine.triggerAttack).toHaveBeenLastCalledWith(second.id, expect.any(Number), 0, 1, expect.any(Number), 1, expect.any(Number), 0, 0, expect.any(Object));
    expect(mockMusicManager.requestCrossLink).toHaveBeenLastCalledWith(expect.objectContaining({ trackId: second.id }));
  });

  it("keeps imported one-shots isolated when switching kits", () => {
    const buffer = { duration: 0.4 } as AudioBuffer;
    mockMusicManager.stemAudioCache.set('first-sample', buffer);
    const first = { ...mockMusicManager.tracks()[0], drumPadSamples: [{ id: 'pad-36', sampleRefId: 'first-sample' }] };
    const second = { id: 'second-kit', type: 'drum', instrumentId: 'synth-kit', name: 'Second kit', notes: [] };
    mockMusicManager.tracks.set([first, second]);
    component.selectDrumTrack(first.id);
    expect(component.pads()[0].sampleBuffer).toBe(buffer);
    component.selectDrumTrack(second.id);
    expect(component.pads()[0].sampleBuffer).toBeUndefined();
    component.selectDrumTrack(first.id);
    expect(component.pads()[0].sampleBuffer).toBe(buffer);
  });

  it("uses the selected kit sample when auditioning a pad", () => {
    const buffer = { duration: 0.4 } as AudioBuffer;
    mockInstruments.isSamplePreset.mockReturnValue(true);
    mockInstruments.getPresetSample.mockReturnValue({ buffer, rate: 1, oneShot: true });
    component.triggerPad(component.pads()[0]);
    // Pad taps carry the full sampler shape now, including the trailing
    // choke group (undefined for a kick, 1 for the hats).
    expect(mockAudioEngine.triggerSampler).toHaveBeenLastCalledWith(
      MusicManagerService.DRUM_TRACK_ID, buffer, 0, 1, expect.any(Number), 0.4, 1,
      0, 0, 0, 0, 48000, 2, false, 0, [], "linear", undefined,
      "pad:pad-36", 0,
    );
  });

  it("stores swing on the selected kit and follows the selected channel", () => {
    const first = mockMusicManager.tracks()[0];
    const second = { id: 'second-kit', type: 'drum', instrumentId: 'synth-kit', name: 'Second kit', notes: [], drumSwing: 0.1 };
    mockMusicManager.tracks.set([first, second]);
    component.setSwing(55);
    expect(mockMusicManager.tracks()[0].drumSwing).toBe(0.55);
    component.selectDrumTrack(second.id);
    expect(component.swingPercent()).toBe(10);
    component.setSwing(25);
    expect(mockMusicManager.tracks()[1].drumSwing).toBe(0.25);
    expect(mockMusicManager.tracks()[0].drumSwing).toBe(0.55);
  });

  it("sets channel cycle length, preserves outside notes, and disables out-of-cycle steps", () => {
    const pad = component.pads()[0];
    component.toggleStep(pad.id, 20);
    component.currentBar.set(1);
    component.setPolymeter(5);
    expect(component.polymeter()).toBe(5);
    expect(component.currentBar()).toBe(0);
    expect(component.getPadStep(pad.id, 20).active).toBe(true);
    component.onStepClick(pad, 5);
    expect(component.getPadStep(pad.id, 5).active).toBe(false);
    fixture.detectChanges();
    const steps = fixture.nativeElement.querySelectorAll('.dm-step-row:first-child .dm-step');
    expect(steps[4].disabled).toBe(false);
    expect(steps[5].disabled).toBe(true);
    const tabs = fixture.nativeElement.querySelectorAll('.dm-bar-tab');
    expect(tabs[1].disabled).toBe(true);
    component.setPolymeter(64);
    expect(component.getPadStep(pad.id, 20).active).toBe(true);
  });

  it("follows the selected channel length and resets an inaccessible bar", () => {
    mockMusicManager.tracks.set([
      mockMusicManager.tracks()[0],
      { id: 'short', type: 'drum', name: 'Short', instrumentId: 'synth-kit', notes: [], drumPatternLength: 7 },
    ]);
    component.currentBar.set(3);
    component.selectDrumTrack('short');
    fixture.detectChanges();
    expect(component.polymeter()).toBe(7);
    expect(component.currentBar()).toBe(0);
    component.setPolymeter(9);
    expect(mockMusicManager.tracks()[0].drumPatternLength).toBeUndefined();
    expect(mockMusicManager.tracks()[1].drumPatternLength).toBe(9);
  });

  it("keeps variation accents inside the cycle and leaves hidden notes untouched", () => {
    component.toggleStep('pad-36', 20);
    component.setPolymeter(5);
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.9);
    try {
      component.generateVariation();
      expect(component.getPadStep('pad-36', 20).active).toBe(true);
      expect(mockMusicManager.tracks()[0].notes.filter((n: any) => n.step !== 20).every((n: any) => n.step < 5)).toBe(true);
      expect(mockMusicManager.tracks()[0].notes.some((n: any) => n.step === 4)).toBe(true);
    } finally { random.mockRestore(); }
  });

  it("edits the visible bar by tap and drag for velocity and probability", () => {
    component.currentBar.set(2);
    component.toggleStep('pad-36', 34);
    component.toggleStep('pad-36', 35);
    const strip = fixture.nativeElement.querySelector('.dm-vel-strip') as HTMLElement;
    jest.spyOn(strip, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 160, height: 100 } as DOMRect);
    const pointer = (x: number, y: number) => ({ currentTarget: strip, clientX: x, clientY: y, button: 0, pointerId: 1 }) as PointerEvent;
    component.onGraphPointerDown(pointer(35, 70));
    component.onGraphPointerMove(pointer(45, 45));
    component.onGraphPointerUp(pointer(45, 45));
    expect(component.getPadStep('pad-36', 34).velocity).toBe(0.5);
    expect(component.getPadStep('pad-36', 35).velocity).toBe(0.75);
    component.graphTarget.set('probability');
    component.onGraphPointerDown(pointer(35, 100));
    expect(component.getPadStep('pad-36', 34).probability).toBeCloseTo(0.2);
    expect(component.selectedPadSteps()).toHaveLength(16);
  });

  it("maps step taps to the selected bar even in high-density mode", () => {
    component.currentBar.set(2);
    component.padsCollapsed.set(true);
    component.inspectorCollapsed.set(true);
    component.onStepClick(component.pads()[0], 3);
    expect(component.getPadStep('pad-36', 35).active).toBe(true);
  });

  it("only opens step settings for an active hit and stores its ratchet", () => {
    const pad = component.pads()[0];
    component.openStepSheet(pad, 1);
    expect(component.stepSheetOpen()).toBe(false);
    component.toggleStep(pad.id, 1);
    component.openStepSheet(pad, 1);
    expect(component.stepSheetOpen()).toBe(true);
    component.updateSelectedStepRatchet(3);
    expect(component.getPadStep(pad.id, 1).ratchet).toBe(3);
  });

  it("handles collapsibility correctly", () => {
    expect(component.padsCollapsed()).toBe(false);
    expect(component.inspectorCollapsed()).toBe(false);
    expect(component.highDensity()).toBe(false);

    component.padsCollapsed.set(true);
    component.inspectorCollapsed.set(true);
    expect(component.highDensity()).toBe(true);
  });

  it("clearCurrentPad removes only notes for selected pad", () => {
    const pad1 = component.pads()[0];
    const pad2 = component.pads()[1];
    component.toggleStep(pad1.id, 0);
    component.toggleStep(pad2.id, 1);

    component.selectPad(pad1.id);
    component.clearCurrentPad();

    expect(component.getPadStep(pad1.id, 0).active).toBe(false);
    expect(component.getPadStep(pad2.id, 1).active).toBe(true);
  });

  it("doublePattern copies first 32 steps to last 32", () => {
    const padId = component.pads()[0].id;
    component.toggleStep(padId, 0);
    component.doublePattern();

    expect(component.getPadStep(padId, 32).active).toBe(true);
  });

  it("makes a tempo nudge undoable from the compact transport", () => {
    const history = TestBed.inject(HistoryService) as any;
    mockAudioEngine.tempo.set(120);
    try {
      component.nudgeTempo(4);

      expect(history.execute).toHaveBeenCalledTimes(1);
      const command = history.execute.mock.calls[0][0];
      expect(command.name).toBe("Set tempo · 124 BPM");

      command.undo();
      expect(mockAudioEngine.tempo()).toBe(120);
      command.execute();
      expect(mockAudioEngine.tempo()).toBe(124);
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
        fixture.nativeElement.querySelector(".dm-tempo-map"),
      ).not.toBeNull();

      component.nudgeTempo(4);

      expect(component.tempoLabel()).toBe("94");
      expect(
        component.tempoMap.markers().find((entry) => entry.id === marker.id)
          ?.bpm,
      ).toBe(94);
      expect(mockAudioEngine.tempo()).toBe(120);
    } finally {
      component.tempoMap.clear();
      mockAudioEngine.visualStep.set(0);
      mockAudioEngine.tempo.set(120);
    }
  });

  it("updates tempo and toggles metronome from the compact transport controls", () => {
    component.nudgeTempo(4);
    expect(mockAudioEngine.tempo()).toBe(124);

    component.toggleMetronome();
    expect(mockAudioEngine.resume).toHaveBeenCalled();
    expect(mockAudioEngine.toggleMetronome).toHaveBeenCalled();
  });

  it("renders an accessible metronome toggle in the compact transport", () => {
    mockAudioEngine.metronomeEnabled.set(false);
    mockAudioEngine.resume.mockClear();
    mockAudioEngine.toggleMetronome.mockClear();
    fixture.detectChanges();

    const toggle: HTMLButtonElement =
      fixture.nativeElement.querySelector(".dm-metronome-toggle");
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toContain("Turn ON metronome");

    toggle.click();
    fixture.detectChanges();

    expect(mockAudioEngine.resume).toHaveBeenCalled();
    expect(mockAudioEngine.toggleMetronome).toHaveBeenCalled();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps Play and Stop in sync across both transport controls", () => {
    fixture.detectChanges();
    const plays = fixture.nativeElement.querySelectorAll<HTMLButtonElement>(
      '.dm-play-toggle[aria-label="Play pattern"], .dm-mobile-play[aria-label="Play pattern"]',
    );
    expect(plays).toHaveLength(2);

    plays.forEach((play) => play.click());
    expect(mockAudioSession.togglePlay).toHaveBeenCalledTimes(2);
    expect(mockHaptic.light).toHaveBeenCalledTimes(2);

    mockAudioSession.isPlaying.set(true);
    fixture.detectChanges();
    const stops = fixture.nativeElement.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Stop pattern playback"]',
    );
    expect(stops).toHaveLength(2);
    stops.forEach((stop) => {
      expect(stop.classList.contains("is-playing")).toBe(true);
      expect(stop.textContent).toContain("Stop");
    });
  });

  it("prompts for a channel instead of starting an empty pattern", () => {
    mockMusicManager.tracks.set([]);
    mockMusicManager.selectedTrackId.set(null);
    fixture.detectChanges();

    const play: HTMLButtonElement =
      fixture.nativeElement.querySelector(".dm-mobile-play");
    play.click();

    expect(mockAudioEngine.resume).toHaveBeenCalled();
    expect(mockAudioSession.togglePlay).not.toHaveBeenCalled();
    expect(mockSnack.info).toHaveBeenCalledWith(
      "Add a drum channel before starting playback",
    );
  });

  it("creates and selects the first drum channel from the empty state", () => {
    mockMusicManager.tracks.set([]);
    mockMusicManager.selectedTrackId.set(null);
    fixture.detectChanges();

    mockMusicManager.addTrack.mockImplementation(
      (name: string, instrumentId: string, type: string) => {
        const id = "track_drums_1";
        mockMusicManager.tracks.set([
          { id, name, instrumentId, type, notes: [] },
        ]);
        return id;
      },
    );

    const add: HTMLButtonElement = fixture.nativeElement.querySelector(
      ".dm-no-channel-add",
    );
    expect(add.textContent).toContain("Add");
    add.click();
    fixture.detectChanges();

    expect(mockMusicManager.addTrack).toHaveBeenCalledWith(
      "Drums",
      "trap-808-elite",
      "drum",
    );
    expect(mockMusicManager.applyTrackPatch).toHaveBeenCalledWith(
      "track_drums_1",
      { drumPatternLength: 16 },
      "Add Drum Channel",
    );
    expect(mockMusicManager.selectedTrackId()).toBe("track_drums_1");
    expect(component.drumTracks()).toHaveLength(1);
    expect(mockSnack.success).toHaveBeenCalledWith(
      "Drum channel added · tap steps or generate a style",
    );
  });

  it("brings the inspector graph into view without scrolling the page", () => {
    fixture.detectChanges();
    const body: HTMLElement = fixture.nativeElement.querySelector(".dm-body");
    const strip: HTMLElement =
      fixture.nativeElement.querySelector(".dm-vel-strip");
    const scrollTo = jest.fn();
    const scrollIntoView = jest.fn();
    body.scrollTop = 120;
    (body as any).scrollTo = scrollTo;
    jest.spyOn(body, "getBoundingClientRect").mockReturnValue({
      top: 100,
      height: 400,
    } as DOMRect);
    jest.spyOn(body, "clientHeight", "get").mockReturnValue(400);
    jest.spyOn(strip, "getBoundingClientRect").mockReturnValue({
      top: 600,
      height: 40,
    } as DOMRect);
    (Element.prototype as any).scrollIntoView = scrollIntoView;

    try {
      const probability: HTMLButtonElement = fixture.nativeElement.querySelector(
        ".dm-mobile-actions .dm-mobile-action:nth-child(3)",
      );
      probability.click();
      fixture.detectChanges();

      expect(component.graphTarget()).toBe("probability");
      expect(scrollTo).toHaveBeenCalledWith({
        top: 440,
        behavior: "smooth",
      });
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(probability.getAttribute("aria-pressed")).toBe("true");
      expect(mockHaptic.light).toHaveBeenCalled();
    } finally {
      delete (Element.prototype as any).scrollIntoView;
    }
  });

  it("generateEuclidean creates patterns", () => {
    const padId = component.pads()[0].id;
    component.generateEuclidean(4, 16);
    const steps = Array.from(
      { length: 16 },
      (_, i) => component.getPadStep(padId, i).active,
    );
    const activeCount = steps.filter((s) => s).length;
    expect(activeCount).toBe(4);
  });

  describe("Stage 2.1 touch performance", () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it("auditions a pad on pointerdown at full velocity for neutral pressure", () => {
      const pad = component.pads()[0];
      component.onPadPress(pad, { pressure: 0.5 } as PointerEvent);

      expect(component.selectedPadId()).toBe(pad.id);
      expect(mockAudioEngine.triggerAttack).toHaveBeenCalledWith(
        MusicManagerService.DRUM_TRACK_ID,
        expect.any(Number),
        0,
        1,
        expect.any(Number),
        1,
        expect.any(Number),
        0,
        0,
        expect.any(Object),
      );
      expect(mockHaptic.drumHit).toHaveBeenCalledWith(1);
    });

    it("maps soft force-touch pressure to a softer strike velocity", () => {
      const pad = component.pads()[0];
      component.onPadPress(pad, { pressure: 0.25 } as PointerEvent);

      expect(mockHaptic.drumHit).toHaveBeenCalledWith(0.5);
      expect(mockAudioEngine.triggerAttack.mock.calls[0][3]).toBe(0.5);
    });

    it("does not double-audition when a pointer click follows pointerdown", () => {
      const pad = component.pads()[0];
      component.onPadClick(pad, { detail: 1 } as MouseEvent);

      expect(component.selectedPadId()).toBe(pad.id);
      expect(mockAudioEngine.triggerAttack).not.toHaveBeenCalled();
      expect(mockHaptic.drumHit).not.toHaveBeenCalled();
    });

    it("auditions a pad when activated from the keyboard (click detail 0)", () => {
      const pad = component.pads()[0];
      component.onPadClick(pad, { detail: 0 } as MouseEvent);

      expect(mockAudioEngine.triggerAttack).toHaveBeenCalled();
      expect(mockHaptic.drumHit).toHaveBeenCalledWith(1);
    });
  });
  it("imports a one-shot into the selected pad and reports its quality", async () => {
    const pad = component.pads()[0];
    const sample = {
      duration: 0.4,
      sampleRate: 48000,
      numberOfChannels: 2,
      getChannelData: jest.fn(() => new Float32Array(8)),
    } as unknown as AudioBuffer;
    (mockAudioEngine.ctx as any).decodeAudioData = jest
      .fn()
      .mockResolvedValue(sample);
    const input = {
      value: "kick.wav",
      files: [
        {
          name: "kick.wav",
          size: 1024,
          arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
        },
      ],
    } as any;

    await component.onSampleSelected({ target: input } as any);

    const updated = component.pads().find((candidate) => candidate.id === pad.id)!;
    expect(updated.sampleBuffer).toBe(sample);
    expect(updated.sampleRefId).toMatch(/^drum-sample-pad-36-/);
    expect(updated.sampleName).toBe("kick.wav");
    expect(updated.sampleMeta).toEqual({
      sampleRate: 48000,
      channels: 2,
      duration: 0.4,
      quality: "STUDIO",
    });
    expect(mockMusicManager.stemAudioCache.get(updated.sampleRefId!)).toBe(
      sample,
    );
    expect(
      (mockMusicManager.tracks()[0] as any).drumPadSamples,
    ).toEqual([
      expect.objectContaining({ id: pad.id, sampleRefId: updated.sampleRefId }),
    ]);
    expect(input.value).toBe("");
  });

  it("assigns a dropped audio file to the pad under the pointer and selects it", async () => {
    const snare = component.pads().find((pad) => pad.midi === 38)!;
    const sample = {
      duration: 0.35,
      sampleRate: 44100,
      numberOfChannels: 1,
      getChannelData: jest.fn(() => new Float32Array(8)),
    } as unknown as AudioBuffer;
    (mockAudioEngine.ctx as any).decodeAudioData = jest
      .fn()
      .mockResolvedValue(sample);
    const file = {
      name: "snare.wav",
      size: 2048,
      arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
    };
    const event = {
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
      relatedTarget: null,
      currentTarget: null,
      dataTransfer: { dropEffect: "none", files: [file] },
    } as any;

    component.onPadDragOver(snare, event);
    expect(component.dragOverPadId()).toBe(snare.id);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.dataTransfer.dropEffect).toBe("copy");

    await component.onPadDrop(snare, event);

    expect(component.dragOverPadId()).toBeNull();
    expect(component.selectedPadId()).toBe(snare.id);
    const updated = component.pads().find((pad) => pad.id === snare.id)!;
    expect(updated.sampleBuffer).toBe(sample);
    expect(updated.sampleName).toBe("snare.wav");
    expect(updated.sampleRefId).toMatch(/^drum-sample-pad-38-/);
    expect(
      (mockMusicManager.tracks()[0] as any).drumPadSamples,
    ).toEqual([
      expect.objectContaining({ id: snare.id, sampleRefId: updated.sampleRefId }),
    ]);
  });

  it("clears a drag highlight when the pointer leaves the pad", () => {
    const kick = component.pads()[0];
    component.dragOverPadId.set(kick.id);
    component.onPadDragLeave(kick, {
      relatedTarget: null,
      currentTarget: null,
    } as any);
    expect(component.dragOverPadId()).toBeNull();
  });

  it("clears an imported one-shot back to the pad synth", () => {
    const pad = component.pads()[0];
    component.pads.update((pads) =>
      pads.map((candidate) =>
        candidate.id === pad.id
          ? {
              ...candidate,
              sampleBuffer: { duration: 1 } as AudioBuffer,
              sampleName: "kick.wav",
              sampleMeta: {
                sampleRate: 48000,
                channels: 1,
                duration: 1,
                quality: "STUDIO" as const,
              },
            }
          : candidate,
      ),
    );

    component.clearSelectedPadSample();

    const updated = component.pads().find((candidate) => candidate.id === pad.id)!;
    expect(updated.sampleBuffer).toBeUndefined();
    expect(updated.sampleRefId).toBeUndefined();
    expect(updated.sampleName).toBeUndefined();
    expect(updated.sampleMeta).toBeUndefined();
  });
  it("gives every hat one choke group and leaves the kick unchoked", () => {
    const pads = component.pads();
    const kick = pads.find((pad) => pad.midi === 36)!;
    const hats = pads.filter((pad) => /HAT/i.test(pad.name));
    expect(hats.length).toBeGreaterThanOrEqual(2);
    const buffer = { duration: 1, sampleRate: 48000 } as AudioBuffer;
    kick.sampleBuffer = buffer;
    hats.forEach((pad) => (pad.sampleBuffer = buffer));

    const lastChoke = () => {
      const args = (mockAudioEngine.triggerSampler as jest.Mock).mock.calls;
      return args[args.length - 1]?.at(-3);
    };

    component.triggerPad(kick);
    expect(lastChoke()).toBeUndefined();

    component.triggerPad(hats[0]);
    expect(lastChoke()).toBe(1);

    component.triggerPad(hats[1]);
    expect(lastChoke()).toBe(1);
  });
});

describe("DrumMachineComponent 808 slides, tune, kits and styles", () => {
  let component: DrumMachineComponent;
  let fixture: ComponentFixture<DrumMachineComponent>;

  const mockAudioSession = createMockAudioSession();
  const mockSnack = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
  };

  const mockMusicManager = {
    tracks: signal<any[]>([
      { id: MusicManagerService.DRUM_TRACK_ID, type: "drum", instrumentId: "synth-kit", name: "Drums", notes: [] },
    ]),
    selectedTrackId: signal<string | null>(MusicManagerService.DRUM_TRACK_ID),
    requestCrossLink: jest.fn(),
    stemAudioCache: new Map<string, AudioBuffer>(),
    currentStep: signal(0),
    drumStepAt: (track: any, step: number, patternStep = step) => patternStep % (track.drumPatternLength ?? 64),
    addTrack: jest.fn(),
    applyTrackPatch: jest.fn(),
    addNoteToTrack: jest.fn((trackId: string, note: any) => {
      const tracks = mockMusicManager.tracks();
      const track = tracks.find((t) => t.id === trackId);
      if (track) {
        track.notes.push(note);
        mockMusicManager.tracks.set([...tracks]);
      }
    }),
    removeNotes: jest.fn((trackId: string, noteIds: string[]) => {
      const tracks = mockMusicManager.tracks();
      const track = tracks.find((t) => t.id === trackId);
      if (track) {
        track.notes = track.notes.filter((n) => !noteIds.includes(n.id));
        mockMusicManager.tracks.set([...tracks]);
      }
    }),
    updateNote: jest.fn((trackId: string, noteId: string, patch: any) => {
      const tracks = mockMusicManager.tracks();
      const track = tracks.find((t) => t.id === trackId);
      if (track) {
        const note = track.notes.find((n) => n.id === noteId);
        if (note) Object.assign(note, patch);
        mockMusicManager.tracks.set([...tracks]);
      }
    }),
  };

  const mockAudioEngine = createMockAudioEngine();
  const mockHaptic = { ...createMockHapticService(), velocity: jest.fn() };
  const mockInstruments = {
    isSamplePreset: jest.fn(() => false),
    getPresetSample: jest.fn(),
    loadPresetSample: jest.fn(),
  };
  const mockAiService = { generateStrategicDecree: jest.fn(), roastComponent: jest.fn() };

  beforeEach(async () => {
    mockMusicManager.tracks.set([
      { id: MusicManagerService.DRUM_TRACK_ID, type: "drum", instrumentId: "synth-kit", name: "Drums", notes: [] },
    ]);
    mockMusicManager.selectedTrackId.set(MusicManagerService.DRUM_TRACK_ID);
    mockMusicManager.stemAudioCache.clear();
    (mockAudioEngine.triggerAttack as jest.Mock)?.mockClear?.();
    await TestBed.configureTestingModule({
      imports: [DrumMachineComponent, CommonModule, FormsModule],
      providers: [
        provideRouter([]),
        { provide: AudioSessionService, useValue: mockAudioSession },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: AudioEngineService, useValue: mockAudioEngine },
        { provide: HistoryService, useValue: { execute: jest.fn(), coalesce: jest.fn() } },
        { provide: InstrumentsService, useValue: mockInstruments },
        { provide: HapticService, useValue: mockHaptic },
        { provide: SnackbarService, useValue: mockSnack },
        { provide: AiService, useValue: mockAiService },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(DrumMachineComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("ships jersey club and amapiano styles with drill 808 slides", () => {
    const ids = component.drumStyles.map((style) => style.id);
    expect(ids).toEqual(expect.arrayContaining(["trap", "drill", "jersey", "amapiano"]));
    const drill = component.drumStyles.find((style) => style.id === "drill")!;
    expect(drill.slides?.[36]).toEqual([3, 11]);
    expect(drill.slideSemitones).toBe(-2);
    const amapiano = component.drumStyles.find((style) => style.id === "amapiano")!;
    expect(amapiano.slides?.[36]).toEqual([8, 12]);
  });

  it("marks drill kick pickups as slides across all four bars", () => {
    component.setDrumStyle(component.drumStyles.find((style) => style.id === "drill")!);
    component.applyDrumStyle();

    const track = mockMusicManager.tracks()[0];
    const slides = track.notes.filter((n) => n.midi === 36 && n.isSlide);
    expect(slides.map((n) => n.step).sort((a, b) => a - b)).toEqual(
      [3, 11, 19, 27, 35, 43, 51, 59],
    );
    slides.forEach((n) => expect(n.pitchBend).toBe(-2));
    // Non-slide kick steps stay straight.
    expect(track.notes.find((n) => n.midi === 36 && n.step === 0).isSlide).toBeFalsy();
  });

  it("sets a pad choke group from the inspector and updates existing steps", () => {
    const kick = component.pads().find((pad) => pad.midi === 36)!;
    const snare = component.pads().find((pad) => pad.midi === 38)!;
    component.toggleStep(kick.id, 0);
    component.toggleStep(snare.id, 0);

    component.setPadChokeGroup(kick.id, 2);
    component.setPadChokeGroup(snare.id, 2);
    expect(component.padChokeGroupNumber(component.pads().find((pad) => pad.id === kick.id)!)).toBe(2);

    const buffer = { duration: 1, sampleRate: 48000 } as AudioBuffer;
    const pads = component.pads();
    pads.forEach((pad) => (pad.sampleBuffer = buffer));
    const lastChoke = () => {
      const args = (mockAudioEngine.triggerSampler as jest.Mock).mock.calls;
      return args[args.length - 1]?.at(-3);
    };
    const updatedKick = component.pads().find((pad) => pad.id === kick.id)!;
    const updatedSnare = component.pads().find((pad) => pad.id === snare.id)!;
    component.triggerPad(updatedKick);
    expect(lastChoke()).toBe(2);
    component.triggerPad(updatedSnare);
    expect(lastChoke()).toBe(2);

    const notes = mockMusicManager.tracks()[0].notes;
    expect(notes.find((n: any) => n.midi === 36 && n.step === 0).params.chokeGroup).toBe(2);
    expect(notes.find((n: any) => n.midi === 38 && n.step === 0).params.chokeGroup).toBe(2);

    component.setPadChokeGroup(kick.id, 0);
    expect(component.padChokeGroupNumber(component.pads().find((pad) => pad.id === kick.id)!)).toBe(0);
    expect(notes.find((n: any) => n.midi === 36 && n.step === 0).params.chokeGroup).toBeUndefined();
    component.triggerPad(component.pads().find((pad) => pad.id === kick.id)!);
    expect(lastChoke()).toBeUndefined();
  });

  it("caps pad polyphony and stamps existing steps", () => {
    const kick = component.pads().find((pad) => pad.midi === 36)!;
    component.toggleStep(kick.id, 0);
    component.setPadVoiceCap(kick.id, 2);
    expect(component.padVoiceCap(component.pads().find((pad) => pad.id === kick.id)!)).toBe(2);

    const buffer = { duration: 1, sampleRate: 48000 } as AudioBuffer;
    component.pads().forEach((pad) => (pad.sampleBuffer = buffer));
    const updatedKick = component.pads().find((pad) => pad.id === kick.id)!;
    component.triggerPad(updatedKick);
    const args = (mockAudioEngine.triggerSampler as jest.Mock).mock.calls.at(-1)!;
    expect(args.at(-2)).toBe(`pad:${kick.id}`);
    expect(args.at(-1)).toBe(2);

    const note = mockMusicManager.tracks()[0].notes.find(
      (n: any) => n.midi === 36 && n.step === 0,
    );
    expect(note.params.maxVoices).toBe(2);
    expect(note.params.voiceKey).toBe(`pad:${kick.id}`);

    component.setPadVoiceCap(kick.id, 0);
    expect(component.padVoiceCap(component.pads().find((pad) => pad.id === kick.id)!)).toBe(0);
    expect(note.params.maxVoices).toBeUndefined();
    expect(note.params.voiceKey).toBeUndefined();
    component.triggerPad(component.pads().find((pad) => pad.id === kick.id)!);
    expect((mockAudioEngine.triggerSampler as jest.Mock).mock.calls.at(-1)!.at(-1)).toBe(0);
  });

  it("toggles an 808 slide from the step sheet and clears the bend when off", () => {
    component.toggleStep("pad-36", 0);
    component.openStepSheet(component.pads().find((p) => p.id === "pad-36")!, 0);
    expect(component.stepSheetOpen()).toBe(true);

    component.updateSelectedStepSlide(true);
    let note = mockMusicManager.tracks()[0].notes.find((n) => n.midi === 36 && n.step === 0);
    expect(note.isSlide).toBe(true);
    expect(note.pitchBend).toBe(2);

    component.updateSelectedStepSlideSemitones(-5);
    note = mockMusicManager.tracks()[0].notes.find((n) => n.midi === 36 && n.step === 0);
    expect(note.pitchBend).toBe(-5);

    component.updateSelectedStepSlide(false);
    note = mockMusicManager.tracks()[0].notes.find((n) => n.midi === 36 && n.step === 0);
    expect(note.isSlide).toBe(false);
    expect(note.pitchBend).toBe(0);
    expect(component.getPadStep("pad-36", 0).slide).toBe(false);
  });

  it("carries the per-pad tune into new steps and the pad audition", () => {
    component.updatePadParam("pad-36", "tune", 12);
    component.toggleStep("pad-36", 0);
    const note = mockMusicManager.tracks()[0].notes.find((n) => n.midi === 36 && n.step === 0);
    expect(note.params.tune).toBe(12);

    const kick = component.pads().find((pad) => pad.midi === 36)!;
    component.triggerPad(kick);
    const calls = (mockAudioEngine.triggerAttack as jest.Mock).mock.calls;
    const last = calls[calls.length - 1];
    expect(last[1]).toBeCloseTo(65.406 * 2, 1);
  });

  it("stamps pad parameter edits and kit changes onto existing steps", () => {
    component.toggleStep("pad-36", 0);
    component.updatePadParam("pad-36", "saturation", 0.55);
    let note = mockMusicManager.tracks()[0].notes.find(
      (n: any) => n.midi === 36 && n.step === 0,
    );
    expect(note.params.saturation).toBe(0.55);

    component.applyKit("phonk");
    const kick = component.pads().find((pad) => pad.midi === 36)!;
    note = mockMusicManager.tracks()[0].notes.find(
      (n: any) => n.midi === 36 && n.step === 0,
    );
    expect(note.params.saturation).toBe(kick.params.saturation);
    expect(note.params.cutoff).toBe(kick.params.cutoff);
  });

  it("applies the drill 808 and phonk kits", () => {
    component.applyKit("drill808");
    expect(component.selectedKitId()).toBe("drill808");
    const kick = component.pads().find((pad) => pad.midi === 36)!;
    expect(kick.params.decay).toBe(0.7);

    component.applyKit("phonk");
    expect(component.selectedKitId()).toBe("phonk");
    const clap = component.pads().find((pad) => pad.midi === 39)!;
    expect(clap.params.saturation).toBe(0.7);
  });

  it("carries slides through copy and paste", () => {
    component.toggleStep("pad-36", 0);
    component.openStepSheet(component.pads().find((p) => p.id === "pad-36")!, 0);
    component.updateSelectedStepSlide(true);
    component.copyPattern();
    component.toggleStep("pad-36", 0);
    component.pastePattern();

    const note = mockMusicManager.tracks()[0].notes.find((n) => n.midi === 36 && n.step === 0);
    expect(note.isSlide).toBe(true);
    expect(note.pitchBend).toBe(2);
  });
});
