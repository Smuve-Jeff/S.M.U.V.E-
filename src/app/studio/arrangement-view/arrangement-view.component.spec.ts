import { ComponentFixture, TestBed } from "@angular/core/testing";
import { ArrangementViewComponent } from "./arrangement-view.component";
import { MusicManagerService } from "../../services/music-manager.service";
import { StemSeparationService } from "../../services/stem-separation.service";
import {
  IndexedDbStemCacheStore,
  StemCacheService,
  StemCacheStore,
} from "../stem-cache.service";
import { AudioSessionService } from "../audio-session.service";
import { AudioImportService } from "../audio-import.service";
import { AudioEngineService } from "../../services/audio-engine.service";
import { signal } from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HistoryService } from "../../services/history.service";
import { ArrangementMarkersService } from "../arrangement-markers.service";
import { EnhancedTouchGestureService } from "../../services/enhanced-touch-gesture.service";
import { HapticService } from "../../services/haptic.service";
import { AiService } from "../../services/ai.service";
import { SnackbarService } from "../../services/snackbar.service";
import { StudioFocusService } from "../shared/studio-focus.service";
import { InteractionDialogService } from "../../services/interaction-dialog.service";
import { RecordingStatusService } from "../recording-status.service";

import { TempoMapService } from "../tempo-map.service";
import { MeterMapService } from "../meter-map.service";
import { WebGLRenderer } from "../webgl/webgl-renderer";

const originalMatchMedia = window.matchMedia;

const setCoarsePointer = (coarse: boolean) => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query === "(pointer: coarse)" ? coarse : false,
      media: query,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }),
  });
};

const restoreMatchMedia = () => {
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  } else {
    delete (window as any).matchMedia;
  }
};

describe("ArrangementViewComponent", () => {
  let component: ArrangementViewComponent;
  let fixture: ComponentFixture<ArrangementViewComponent>;

  const mockDialog = {
    confirm: jest.fn().mockResolvedValue(true),
  };
  const mockAudioImport = {
    addDroppedFilesToArrangement: jest.fn().mockResolvedValue(1),
  };

  const tempoMarkers = signal([
    { id: "tempo-1", step: 16, bpm: 90 },
  ]);
  const meterMarkers = signal([
    { id: "meter-1", step: 0, beats: 4, unit: 4 },
  ]);
  const mockMeterMap = {
    markers: meterMarkers,
    snapshot: jest.fn(() => meterMarkers().map((marker) => ({ ...marker }))),
    restore: jest.fn((list: any[]) => meterMarkers.set([...list])),
    addMarker: jest.fn((step: number, beats: number, unit: number) => {
      const marker = { id: "meter-new", step, beats, unit };
      meterMarkers.update((list) => [...list, marker]);
      return marker;
    }),
    updateMarker: jest.fn((id: string, patch: Record<string, unknown>) => {
      meterMarkers.update((list) =>
        list.map((marker) =>
          marker.id === id ? ({ ...marker, ...patch } as any) : marker,
        ),
      );
    }),
    removeMarker: jest.fn((id: string) =>
      meterMarkers.update((list) => list.filter((marker) => marker.id !== id)),
    ),
    meterAtStep: jest.fn((step: number) => {
      const matches = meterMarkers().filter((marker) => marker.step <= step);
      return matches[matches.length - 1] ?? null;
    }),
  };

  const mockTempoMap = {
    markers: tempoMarkers,
    snapshot: jest.fn(() => tempoMarkers().map((marker) => ({ ...marker }))),
    restore: jest.fn((list: any[]) => tempoMarkers.set([...list])),
    addMarker: jest.fn((step: number, bpm: number) => {
      const marker = { id: "tempo-new", step, bpm };
      tempoMarkers.update((list) => [...list, marker]);
      return marker;
    }),
    updateMarker: jest.fn((id: string, patch: Record<string, unknown>) => {
      tempoMarkers.update((list) =>
        list.map((marker) =>
          marker.id === id ? ({ ...marker, ...patch } as any) : marker,
        ),
      );
    }),
    removeMarker: jest.fn((id: string) =>
      tempoMarkers.update((list) => list.filter((marker) => marker.id !== id)),
    ),
    toggleCurve: jest.fn(),
    bpmAtStep: jest.fn(() => 118),
    barOf: jest.fn((marker: { step: number }) =>
      Math.floor(marker.step / 16) + 1,
    ),
  };

  const mockAudioSession = {
    isPlaying: signal(false),
    isRecording: signal(false),
    togglePlay: jest.fn(),
    toggleRecord: jest.fn(),
    engine: { ctx: { createAnalyser: jest.fn() } },
    musicManager: { addAutomationLane: jest.fn() },
  };

  const seekToStep = jest.fn((step: number) => Math.min(63, Math.max(0, step)));

  // The engine's meter-map helpers, mirrored here so the component's bar
  // maths can be exercised across a mid-song meter change.
  const engineStepsFor = (signature: { beats: number; unit: number }) =>
    Math.max(1, Math.round(signature.beats)) *
    Math.max(1, Math.round(16 / Math.max(1, Math.round(signature.unit))));
  const engineMeterAt = (step: number) => {
    const matches = meterMarkers().filter((marker) => marker.step <= step);
    return matches[matches.length - 1] ?? { beats: 4, unit: 4 };
  };
  const engineStepsPerBarAt = (step: number) => engineStepsFor(engineMeterAt(step));
  const engineStepAtBar = (bar: number) => {
    let step = 0;
    const whole = Math.max(0, Math.floor(bar));
    for (let index = 0; index < whole; index++) {
      step += engineStepsPerBarAt(step);
    }
    return Math.round(step + (bar > whole ? engineStepsPerBarAt(step) * (bar - whole) : 0));
  };
  const engineBarAtStep = (step: number) => {
    let bar = 0;
    let start = 0;
    while (start + engineStepsPerBarAt(start) <= step) {
      start += engineStepsPerBarAt(start);
      bar++;
    }
    return bar;
  };
  const engineBarPositionAtStep = (step: number) => {
    if (!(step > 0)) return 0;
    const bar = engineBarAtStep(step);
    const start = engineStepAtBar(bar);
    const next = engineStepAtBar(bar + 1);
    return bar + (step - start) / Math.max(1, next - start);
  };
  const engineBarCountForStep = (step: number) =>
    step > 0 ? engineBarAtStep(step - 1) + 1 : 1;
  const mockMusicManager = {
    tracks: signal([
      { id: "1", name: "Lead", clips: [], mute: false, solo: false },
    ]),
    selectedTrackId: signal("1"),
    currentStep: signal(0),
    ensureTrack: jest.fn(),
    addClipToTrack: jest.fn(),
    splitClip: jest.fn(),
    removeTrack: jest.fn(),
    removeClip: jest.fn(),
    toggleMute: jest.fn(),
    toggleSolo: jest.fn(),
    takesExpanded: signal({}),
    structure: signal([] as any[]),
    stemAudioCache: new Map<string, any>(),
    addTrack: jest.fn(),
    addStreamedStemsAsAudioTracks: jest.fn(async () => undefined),
    updateClip: jest.fn(),
    insertTimeRange: jest.fn(() => 2),
    copyClips: jest.fn(() => 1),
    pasteClips: jest.fn(() => ["clip_pasted"]),
    hasClipClipboard: jest.fn(() => false),
    duplicateTrack: jest.fn(() => "track_copy"),
    glueClips: jest.fn(),
    bounceTrack: jest.fn(),
  };

  const mockHistory = {
    execute: jest.fn((command: { execute: () => void }) => command.execute()),
    coalesce: jest.fn((command: { execute: () => void }) => command.execute()),
    undo: jest.fn(),
    redo: jest.fn(),
    canUndo: signal(false),
    canRedo: signal(false),
    lastActionName: signal(""),
  };

  const mockEnhancedGestures = {
    handlePinch: jest.fn(),
    resetPinch: jest.fn(),
    zoomLevel: signal(1.0),
    verticalZoomLevel: signal(1.0),
  };

  const mockHaptic = {
    light: jest.fn(),
    medium: jest.fn(),
    impact: jest.fn(),
  };

  const mockAiService = {
    getProductionSmartAssist: jest.fn(),
  };

  const mockSnackbar = {
    info: jest.fn(),
    show: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
  };

  const receivingTrackIds = signal(new Set<string>());
  const mockRecordingStatus = {
    recordingDetail: signal(""),
    recordDestinations: signal([] as { trackId: string; trackName: string }[]),
    isTrackReceivingTake: (id: string) => receivingTrackIds().has(id),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    tempoMarkers.set([{ id: "tempo-1", step: 16, bpm: 90 }]);
    meterMarkers.set([{ id: "meter-1", step: 0, beats: 4, unit: 4 }]);
    mockMusicManager.structure.set([]);
    mockMusicManager.tracks.set([
      { id: "1", name: "Lead", clips: [], mute: false, solo: false },
    ]);
    mockMusicManager.glueClips.mockReturnValue("clip-glued");
    await TestBed.configureTestingModule({
      imports: [ArrangementViewComponent, CommonModule, FormsModule],
      providers: [
        StemCacheService,
        { provide: StemCacheStore, useClass: IndexedDbStemCacheStore },
        { provide: AudioSessionService, useValue: mockAudioSession },
        { provide: AudioImportService, useValue: mockAudioImport },
        { provide: TempoMapService, useValue: mockTempoMap },
        { provide: MeterMapService, useValue: mockMeterMap },
        { provide: RecordingStatusService, useValue: mockRecordingStatus },
        {
          provide: MusicManagerService,
          useValue: {
            ...mockMusicManager,
            engine: {
              tempo: signal(124),
              timeSignature: signal({ beats: 4, unit: 4 }),
              seekToStep,
              stepsPerBar: () => engineStepsPerBarAt(0),
              stepsPerBarAt: engineStepsPerBarAt,
              stepAtBar: engineStepAtBar,
              barAtStep: engineBarAtStep,
              barPositionAtStep: engineBarPositionAtStep,
              barCountForStep: engineBarCountForStep,
              effectiveLoopLength: signal(1024),
            },
          },
        },
        {
          provide: AudioEngineService,
          useValue: { tempo: signal(124), visualStep: signal(0) },
        },
        { provide: HistoryService, useValue: mockHistory },
        {
          provide: EnhancedTouchGestureService,
          useValue: mockEnhancedGestures,
        },
        { provide: HapticService, useValue: mockHaptic },
        { provide: AiService, useValue: mockAiService },
        { provide: SnackbarService, useValue: mockSnackbar },
        { provide: InteractionDialogService, useValue: mockDialog },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ArrangementViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("keeps a 32px lane floor in landscape instead of compressing rows", () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const height = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const setSize = (w: number, h: number) => {
      Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
    };
    const anyComponent = component as unknown as {
      playlistContent: { nativeElement: { clientHeight: number } } | undefined;
      gridViewport: { nativeElement: { clientWidth: number } } | undefined;
      fitPhoneTimeline: () => void;
    };
    const savedContent = anyComponent.playlistContent;
    const savedGrid = anyComponent.gridViewport;
    const tracks = component.visibleTracks();
    const threeTracks = jest
      .spyOn(component, "visibleTracks")
      .mockReturnValue([...tracks, ...tracks, ...tracks].slice(0, 3));

    try {
      setCoarsePointer(true);
      setSize(844, 390);
      anyComponent.gridViewport = { nativeElement: { clientWidth: 604 } };

      // The tightest band the studio can give: three comfortable rows do not
      // fit, so the comfort floor holds and the lanes scroll rather than
      // squeezing every track into a 32px strip.
      anyComponent.playlistContent = { nativeElement: { clientHeight: 100 } };
      anyComponent.fitPhoneTimeline();
      // The rows keep 36 and the ruler stays whole, because shrinking it could
      // not make three touch rows fit either.
      expect(component.rulerHeight).toBe(20);
      expect(component.laneHeight()).toBe(48);

      // A touch landscape band caps rows at the 48px side-on header.
      anyComponent.playlistContent = { nativeElement: { clientHeight: 300 } };
      anyComponent.fitPhoneTimeline();
      expect(component.rulerHeight).toBe(20);
      expect(component.laneHeight()).toBe(48);
    } finally {
      threeTracks.mockRestore();
      restoreMatchMedia();
      if (savedContent) anyComponent.playlistContent = savedContent;
      if (savedGrid) anyComponent.gridViewport = savedGrid;
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (height) Object.defineProperty(window, "innerHeight", height);
    }
  });

  it("re-fits the timeline when the viewport changes size or rotates", () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const height = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const setSize = (w: number, h: number) => {
      Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
    };
    const anyComponent = component as unknown as {
      playlistContent: { nativeElement: { clientHeight: number } } | undefined;
      fitPhoneTimeline: () => void;
    };
    const savedContent = anyComponent.playlistContent;
    const fit = () => anyComponent.fitPhoneTimeline();
    const band = (clientHeight: number) => {
      anyComponent.playlistContent = { nativeElement: { clientHeight } };
    };
    // The fit only needs the lane count from this list.
    const threeTracks = jest
      .spyOn(component, "visibleTracks")
      .mockReturnValue([{}, {}, {}] as never);

    try {
      setCoarsePointer(true);
      // A portrait phone with a tall band fits rows that hold its touch header.
      setSize(390, 844);
      band(600);
      fit();
      expect(component.laneHeight()).toBe(126);
      expect(component.rulerHeight).toBe(32);

      // Landscape gets the tight band: rows come from what is measured.
      setSize(844, 390);
      band(150);
      fit();
      expect(component.laneHeight()).toBe(48);
      expect(component.rulerHeight).toBe(16);

      // An unmeasured scroller keeps the last real fit instead of falling back.
      anyComponent.playlistContent = { nativeElement: { clientHeight: 0 } };
      fit();
      expect(component.laneHeight()).toBe(48);

      // A band that cannot hold even one floor-height row keeps the comfort
      // row and scrolls; it must not invent a size of its own.
      band(40);
      fit();
      expect(component.laneHeight()).toBe(48);
      expect(component.rulerHeight).toBe(20);

      // Portrait has its own touch header floor for the same branch, so rows
      // stay out of the compact-lanes side-on header that widens to 284px.
      setSize(390, 844);
      band(60);
      fit();
      expect(component.laneHeight()).toBe(126);
      expect(component.rulerHeight).toBe(32);
      setSize(844, 390);
      band(150);
      fit();

      // Leaving phone territory restores the desktop rows.
      setSize(1440, 900);
      fit();
      expect(component.laneHeight()).toBe(80);
      expect(component.barWidth()).toBe(200);
      expect(component.rulerHeight).toBe(32);

      // A manual zoom survives later fits.
      setSize(390, 844);
      band(600);
      component.setOverviewZoom({ target: { value: "1.5" } } as unknown as Event);
      fit();
      expect(component.barWidth()).toBe(300);
    } finally {
      threeTracks.mockRestore();
      restoreMatchMedia();
      if (savedContent) anyComponent.playlistContent = savedContent;
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (height) Object.defineProperty(window, "innerHeight", height);
    }
  });

  it("matches the CSS phone tiers instead of keying the fit only on height", () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const height = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const setSize = (w: number, h: number, coarse = false) => {
      Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
      setCoarsePointer(coarse);
    };
    const anyComponent = component as unknown as {
      playlistContent: { nativeElement: { clientHeight: number } } | undefined;
      fitPhoneTimeline: () => void;
    };
    const savedContent = anyComponent.playlistContent;
    const fit = () => anyComponent.fitPhoneTimeline();
    const band = (clientHeight: number) => {
      anyComponent.playlistContent = { nativeElement: { clientHeight } };
    };
    const threeTracks = jest
      .spyOn(component, "visibleTracks")
      .mockReturnValue([{}, {}, {}] as never);

    try {
      // A short but wide desktop Chrome window is not a phone: the old
      // height <= 500 rule squeezed its rows to 36px.
      setSize(1280, 480);
      band(600);
      fit();
      expect(component.laneHeight()).toBe(80);
      expect(component.rulerHeight).toBe(32);

      // A 700px portrait window is in the CSS width <= 768 phone tier.
      setSize(700, 1000);
      band(600);
      fit();
      expect(component.laneHeight()).toBe(64);
      expect(component.rulerHeight).toBe(32);

      // 769-932px in landscape is the CSS phone-landscape tier.
      setSize(900, 600);
      band(150);
      fit();
      expect(component.laneHeight()).toBe(80);
      expect(component.rulerHeight).toBe(32);

      // The same size on a touch phone takes the phone-landscape tier.
      setSize(900, 600, true);
      fit();
      expect(component.laneHeight()).toBe(48);
      expect(component.rulerHeight).toBe(16);
    } finally {
      threeTracks.mockRestore();
      restoreMatchMedia();
      if (savedContent) anyComponent.playlistContent = savedContent;
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (height) Object.defineProperty(window, "innerHeight", height);
    }
  });

  it("mirrors the timeline's horizontal scroll into the automation lanes", () => {
    const viewport = document.createElement("div");
    viewport.className = "grid-viewport";
    Object.defineProperty(viewport, "scrollLeft", { value: 240, writable: true });
    const previousGl = (component as any).glRenderer;
    const markDirty = jest.fn();
    (component as any).glRenderer = { markDirty };
    try {
      component.onGridScroll({ target: viewport } as unknown as Event);
      expect(component.gridScrollLeft()).toBe(240);
      expect(markDirty).toHaveBeenCalled();

      // Scroll events from anything else must not move the lanes.
      component.onGridScroll({ target: document.createElement("div") } as unknown as Event);
      expect(component.gridScrollLeft()).toBe(240);
    } finally {
      (component as any).glRenderer = previousGl;
    }
  });

  it("ends a clip drag on the window release of the pointer that owns it", () => {
    const internal = component as unknown as {
      activeClipGesture: { pointerId: number } | null;
    };
    internal.activeClipGesture = { pointerId: 7 };

    component.onWindowPointerRelease({ pointerId: 9 } as PointerEvent);
    expect(internal.activeClipGesture).not.toBeNull();

    component.onWindowPointerRelease({ pointerId: 7 } as PointerEvent);
    expect(internal.activeClipGesture).toBeNull();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("shows an actionable error instead of a blank grid when WebGL is unavailable", () => {
    component.glError.set("Timeline rendering is unavailable on this device.");
    fixture.detectChanges();

    const fallback = fixture.nativeElement.querySelector(
      ".gl-fallback",
    ) as HTMLElement;
    expect(fallback).toBeTruthy();
    expect(fallback.getAttribute("role")).toBe("alert");
    expect(fallback.textContent).toContain("Timeline rendering is unavailable");
    expect(fallback.textContent).toContain("Retry rendering");
    expect(fallback.textContent).toContain("Open Piano Roll");
  });

  it("turns a real renderer init failure into the fallback and clears it on retry", () => {
    const internal = component as any;
    internal.glCanvas = { nativeElement: document.createElement("canvas") };
    const initialize = jest
      .spyOn(WebGLRenderer.prototype, "initialize")
      .mockImplementation(() => {
        throw new Error("WebGL2 not available");
      });
    const destroy = jest
      .spyOn(WebGLRenderer.prototype, "destroy")
      .mockImplementation(() => {});
    try {
      component.glError.set("");
      internal.isGlInitialized = false;
      internal.initWebGL();
      fixture.detectChanges();

      // The catch path, not a hand-set signal, must produce the alert.
      expect(component.glError()).toContain("could not start");
      expect(internal.isGlInitialized).toBe(false);
      const fallback = fixture.nativeElement.querySelector(
        ".gl-fallback",
      ) as HTMLElement;
      expect(fallback).toBeTruthy();
      expect(fallback.getAttribute("role")).toBe("alert");

      initialize.mockImplementation(() => {});
      component.retryWebGL();
      fixture.detectChanges();

      expect(component.glError()).toBe("");
      expect(internal.isGlInitialized).toBe(true);
      expect(fixture.nativeElement.querySelector(".gl-fallback")).toBeNull();
    } finally {
      initialize.mockRestore();
      destroy.mockRestore();
    }
  });

  it("routes overview and ruler clicks to the transport and shows the clamped position", () => {
    const overview = { getBoundingClientRect: () => ({ left: 100, width: 200 }) };
    component.seekFromOverview({ currentTarget: overview, clientX: 300 } as any);
    expect(seekToStep).toHaveBeenCalledWith(1024);
    expect(mockMusicManager.currentStep()).toBe(63);
    (component as any).isGlInitialized = true;
    (component as any).glCanvas = { nativeElement: { getBoundingClientRect: () => ({}) } };
    (component as any).gridViewport = { nativeElement: {} };
    (component as any).glRenderer = { screenToWorld: () => ({ x: 250, y: 0 }), markDirty: jest.fn(), destroy: jest.fn() };
    component.onGridPointerDown({ clientX: 0, clientY: 0 } as any);
    expect(seekToStep).toHaveBeenLastCalledWith(20);
    expect(mockMusicManager.currentStep()).toBe(20);
  });

  it("refuses to seek while recording", () => {
    mockAudioSession.isRecording.set(true);
    try {
      component.seekFromOverview({ currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) }, clientX: 50 } as any);
      expect(seekToStep).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(expect.stringContaining('Stop recording'));
    } finally { mockAudioSession.isRecording.set(false); }
  });

  it("reports a failed track bounce instead of letting the rejection escape", async () => {
    mockMusicManager.bounceTrack.mockRejectedValueOnce(
      new Error("render exploded"),
    );

    await expect(component.bounceSelected()).resolves.toBeUndefined();

    expect(mockSnackbar.show).toHaveBeenCalledWith(
      "🎚 Bounce failed — the track could not be rendered",
    );
    expect(mockSnackbar.show).not.toHaveBeenCalledWith(
      expect.stringContaining("Bounced"),
    );
  });

  it("hands the bounce off through its own object URL and releases it", async () => {
    const createUrl = jest
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:bounce");
    const revokeUrl = jest
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    const blob = new Blob(["audio"]);
    mockMusicManager.bounceTrack.mockResolvedValueOnce({
      blob,
      url: "blob:service",
      format: "wav-32-float",
    } as any);

    jest.useFakeTimers();
    try {
      await component.bounceSelected();

      expect(createUrl).toHaveBeenCalledWith(blob);
      expect(click).toHaveBeenCalledTimes(1);
      // Released only after the browser has had a chance to read the file.
      expect(revokeUrl).not.toHaveBeenCalled();
      jest.runAllTimers();
      expect(revokeUrl).toHaveBeenCalledWith("blob:bounce");
      // The bounce result's own URL stays valid for whoever reads it next.
      expect(revokeUrl).not.toHaveBeenCalledWith("blob:service");
    } finally {
      jest.useRealTimers();
      click.mockRestore();
      createUrl.mockRestore();
      revokeUrl.mockRestore();
    }
  });

  it("marks the track header whose take is actually being written", () => {
    receivingTrackIds.set(new Set(["1"]));
    mockAudioSession.isRecording.set(true);
    mockRecordingStatus.recordingDetail.set("Track: Lead · Microphone input");
    fixture.detectChanges();

    const header = fixture.nativeElement.querySelector(
      ".track-header",
    ) as HTMLElement;
    expect(header.classList).toContain("rec-capture");
    expect(header.querySelector(".track-rec-badge")?.textContent).toContain(
      "REC",
    );
    expect(
      fixture.nativeElement.querySelector(".module-transport-target")
        ?.textContent,
    ).toContain("Track: Lead");

    receivingTrackIds.set(new Set());
    mockAudioSession.isRecording.set(false);
    mockRecordingStatus.recordingDetail.set("");
  });

  it("does not pan the render camera by the scroll offset (native scroll owns the pan)", () => {
    const renderSpy = jest.fn();
    (component as any).isGlInitialized = true;
    (component as any).glRenderer = {
      resize: jest.fn(),
      clear: jest.fn(),
      screenToWorld: jest.fn(),
      destroy: jest.fn(),
    };
    (component as any).timelineRenderer = {
      setPixelsPerBar: jest.fn(),
      render: renderSpy,
    };
    (component as any).gridViewport = {
      nativeElement: {
        clientWidth: 400,
        clientHeight: 300,
        scrollLeft: 480,
        scrollTop: 64,
      },
    };

    (component as any).renderTimeline();

    const camera = renderSpy.mock.calls[0][4];
    expect(camera).toEqual({ scrollX: 0, scrollY: 0, zoom: 1 });
    expect(renderSpy.mock.calls[0][7]).toEqual(
      expect.objectContaining({ left: 480, right: 880 }),
    );
    (component as any).isGlInitialized = false;
  });

  it("marks the end of the song on the timeline overlay", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [{ id: "clip-end", name: "Outro", start: 10, length: 4, type: "midi" }],
        mute: false,
        solo: false,
      } as any,
    ]);
    fixture.detectChanges();

    expect(component.songEndBar()).toBe(14);
    expect(component.songEndMarkerPx()).toBe(14 * component.barWidth());
    const marker = fixture.nativeElement.querySelector(
      ".song-end-marker",
    ) as HTMLElement;
    expect(marker).toBeTruthy();
    expect(marker.style.left).toBe(`${14 * component.barWidth()}px`);
    expect(marker.textContent).toContain("END");
    expect(marker.textContent).toContain("14");

    mockMusicManager.tracks.set([
      { id: "1", name: "Lead", clips: [], mute: false, solo: false } as any,
    ]);
  });

  it("moves, trims and slips clips using the selected edit tool", () => {
    const clip: any = {
      id: "clip-drag",
      name: "Audio",
      start: 1,
      length: 4,
      type: "audio",
      offset: 0,
    };
    mockMusicManager.tracks.set([
      { id: "1", name: "Audio", clips: [clip], mute: false, solo: false },
    ]);
    const capture = { setPointerCapture: jest.fn() } as any;
    (component as any).gridViewport = {
      nativeElement: { getBoundingClientRect: () => ({ width: 200 }) },
    };
    (component as any).glCanvas = {
      nativeElement: { getBoundingClientRect: () => ({ width: 200 }) },
    };
    const down = {
      stopPropagation: jest.fn(),
      button: 0,
      shiftKey: false,
      pointerId: 8,
      clientX: 100,
      currentTarget: capture,
    } as any;
    component.setEditMode("select");
    component.onClipPointerDown(down, "1", clip, 2);
    expect(capture.setPointerCapture).toHaveBeenCalledWith(8);
    component.onGridPointerMove({ pointerId: 8, clientX: 150 } as any);
    expect(mockMusicManager.updateClip).toHaveBeenLastCalledWith(
      "1",
      "clip-drag",
      { start: 1.25 },
    );
    component.onGridPointerUp({ pointerId: 8 } as any);

    mockMusicManager.updateClip.mockClear();
    component.setEditMode("trim");
    component.onClipPointerDown(
      { ...down, clientX: 100 } as any,
      "1",
      clip,
      1.5,
    );
    component.onGridPointerMove({ pointerId: 8, clientX: 150 } as any);
    expect(mockMusicManager.updateClip).toHaveBeenLastCalledWith(
      "1",
      "clip-drag",
      {
        start: 1.25,
        length: 3.75,
        offset: 0.25 * (60 / 124) * 4,
      },
    );
    component.onGridPointerUp({ pointerId: 8 } as any);

    mockMusicManager.updateClip.mockClear();
    component.setEditMode("slip");
    component.onClipPointerDown({ ...down, clientX: 100 } as any, "1", clip, 2);
    component.onGridPointerMove({ pointerId: 8, clientX: 150 } as any);
    expect(mockMusicManager.updateClip).toHaveBeenLastCalledWith(
      "1",
      "clip-drag",
      {
        offset: 0.25 * (60 / 124) * 4,
      },
    );
    component.onGridPointerUp({ pointerId: 8 } as any);
  });

  it("splits clips from the split edit mode and duplicates from the duplicate mode", () => {
    const clip: any = {
      id: "clip-1",
      name: "Lead",
      start: 0,
      length: 4,
      type: "midi",
    };
    mockMusicManager.tracks.set([
      { id: "1", name: "Lead", clips: [clip], mute: false, solo: false },
    ]);
    const down = {
      stopPropagation: jest.fn(),
      button: 0,
      shiftKey: false,
      pointerId: 2,
      clientX: 100,
      currentTarget: null,
    } as any;
    component.setEditMode("split");
    component.onClipPointerDown(down, "1", clip, 2);
    expect(mockMusicManager.splitClip).toHaveBeenCalledWith("1", "clip-1", 2);
    component.setEditMode("duplicate");
    component.onClipPointerDown(down, "1", clip, 2);
    expect(mockMusicManager.addClipToTrack).toHaveBeenCalledWith(
      "1",
      expect.objectContaining({
        start: 4,
        length: 4,
        id: expect.not.stringMatching("clip-1"),
      }),
    );
  });

  it("grows the timeline from the song structure and clips, not a 64-bar floor", () => {
    const engine = component.engine as any;
    engine.effectiveLoopLength.set(16);
    expect(component.totalBars()).toBe(8);

    mockMusicManager.structure.set([
      { id: 'section-1', name: 'Verse', start: 0, length: 12 },
    ]);
    expect(component.totalBars()).toBe(12);
    mockMusicManager.structure.set([]);
    engine.effectiveLoopLength.set(1024);

    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-90", start: 90, length: 4, name: "Outro", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);

    expect(component.songEndBar()).toBe(94);
    expect(component.totalBars()).toBeGreaterThanOrEqual(102);
    expect(component.gridWidth()).toBe(
      component.totalBars() * component.barWidth(),
    );

    component.extendTimeline(16);
    expect(component.totalBars()).toBeGreaterThanOrEqual(118);
  });

  it("extends the timeline when a clip is drawn past the end", () => {
    component.setEditMode("draw");
    component.onLanePointerDownWorld({ id: "1", type: "midi" } as any, 70);

    expect(mockMusicManager.addClipToTrack).toHaveBeenCalled();
    expect(component.totalBars()).toBeGreaterThanOrEqual(78);
  });

  it("applies a two-finger pinch to the timeline zoom", () => {
    const preventDefault = jest.fn();
    const barWidthBefore = component.barWidth();
    mockEnhancedGestures.zoomLevel.set(1);

    (component as any).onGridTouchStart({ touches: [{}, {}] } as any);
    // The gesture service accumulates the zoom; the view must fold it into
    // barWidth or the pinch zooms nothing.
    mockEnhancedGestures.zoomLevel.set(1.5);
    (component as any).onGridTouchMove({
      touches: [{}, {}],
      preventDefault,
    } as any);

    expect(component.barWidth()).toBe(Math.round(barWidthBefore * 1.5));
    expect(preventDefault).toHaveBeenCalled();
    (component as any).onGridTouchEnd();
  });

  it("should call removeTrack once the in-app confirm is accepted", async () => {
    // window.confirm froze the Android WebView (and returned false where the
    // host does not implement it), so the prompt must be the app's own dialog.
    mockDialog.confirm.mockResolvedValueOnce(true);
    await component.removeTrack("1", new MouseEvent("click") as any);
    expect(mockDialog.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "danger" }),
    );
    expect(mockMusicManager.removeTrack).toHaveBeenCalledWith("1");
  });

  it("should keep the track when the delete confirm is dismissed", async () => {
    mockDialog.confirm.mockResolvedValueOnce(false);
    await component.removeTrack("1", new MouseEvent("click") as any);
    expect(mockMusicManager.removeTrack).not.toHaveBeenCalled();
  });

  it("quantizes selected clip starts to the grid", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 1.18, length: 4, name: "Clip", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.quantizeSelected();

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      start: 1.25,
    });
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Quantized 1 clip to the grid",
    );
  });

  it("reports when selected clips are already on the grid", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 1.25, length: 4, name: "Clip", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.quantizeSelected();

    expect(mockMusicManager.updateClip).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Selected clips are already on the grid",
    );
  });

  it("glues selected clips on one track into a single clip workflow", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 4, name: "Clip A", type: "midi" },
          { id: "clip-2", start: 4, length: 4, name: "Clip B", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1", "clip-2"]));

    component.consolidateSelected();

    expect(mockMusicManager.glueClips).toHaveBeenCalledWith("1", [
      "clip-1",
      "clip-2",
    ]);
    expect(component.selectedClipIds()).toEqual(new Set(["clip-glued"]));
    expect(mockSnackbar.info).toHaveBeenCalledWith("Glued 2 clips into 1");
  });

  it("requires selected clips to stay on one track before gluing", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Clip A",
            type: "midi",
          },
        ],
        mute: false,
        solo: false,
      },
      {
        id: "2",
        name: "Bass",
        clips: [
          {
            id: "clip-2",
            start: 4,
            length: 4,
            name: "Clip B",
            type: "midi",
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1", "clip-2"]));

    component.consolidateSelected();

    expect(mockMusicManager.glueClips).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Select 2+ clips on one track to glue",
    );
  });

  it("uses the glue tool to consolidate the clicked clip with the current selection", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 4, name: "Clip A", type: "midi" },
          { id: "clip-2", start: 4, length: 4, name: "Clip B", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.activeTool.set("glue");
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.onClipPointerDown(
      { stopPropagation: jest.fn(), shiftKey: false } as any,
      "1",
      mockMusicManager.tracks()[0].clips[1] as any,
    );

    expect(mockMusicManager.glueClips).toHaveBeenCalledWith("1", [
      "clip-1",
      "clip-2",
    ]);
    expect(component.selectedClipIds()).toEqual(new Set(["clip-glued"]));
  });

  // ── Phase F2: Clip Trim / Fade / Delete ────────────────────

  it("trims the left edge of a selected clip (start later, shorter)", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 1, length: 4, name: "Clip", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.trimSelected("start", 0.25);

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      start: 1.25,
      length: 3.75,
    });
    expect(mockHaptic.light).toHaveBeenCalled();
  });

  it("trims the right edge of a selected clip (shorter)", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 4, name: "Clip", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.trimSelected("end", -0.25);

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      start: 0,
      length: 3.75,
    });
  });

  it("trims an audio clip's content instead of sliding it", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Vox",
        clips: [
          {
            id: "clip-1",
            start: 4,
            length: 4,
            name: "Vocal Take 1",
            type: "audio",
            offset: 3,
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.trimSelected("start", 0.5);

    // 124 BPM: half a bar is ~0.968 s, so the read position advances by that
    // much and the sung audio keeps its place in the song.
    const secondsPerBar = (60 / 124) * 4;
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      start: 4.5,
      length: 3.5,
      offset: 3 + 0.5 * secondsPerBar,
    });
  });

  it("uses a 3/4 bar when trimming audio content", () => {
    meterMarkers.set([{ id: "meter-1", step: 0, beats: 3, unit: 4 }]);
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Vox",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Vocal Take 1",
            type: "audio",
            offset: 0,
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.trimSelected("start", 0.5);

    // A 3/4 bar at 124 BPM, not four quarter notes.
    const patch = mockMusicManager.updateClip.mock.calls[0][2];
    expect(patch).toEqual(expect.objectContaining({ start: 0.5, length: 3.5 }));
    expect(patch.offset).toBeCloseTo(0.5 * 3 * (60 / 124), 6);
  });

  it("uses a 6/8 bar when trimming audio content", () => {
    meterMarkers.set([{ id: "meter-1", step: 0, beats: 6, unit: 8 }]);
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Vox",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Vocal Take 1",
            type: "audio",
            offset: 0,
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.trimSelected("start", 1);

    // Six eighth notes: one bar is 6 × (60 / 124) × (4 / 8) seconds.
    const patch = mockMusicManager.updateClip.mock.calls[0][2];
    expect(patch).toEqual(expect.objectContaining({ start: 1, length: 3 }));
    expect(patch.offset).toBeCloseTo(6 * (60 / 124) * (4 / 8), 6);
  });

  it("slips an audio clip by a 3/4 bar", () => {
    meterMarkers.set([{ id: "meter-1", step: 0, beats: 3, unit: 4 }]);
    const clip = {
      id: "clip-1",
      start: 4,
      length: 4,
      name: "Vocal Take 1",
      type: "audio",
      offset: 3,
    };
    mockMusicManager.tracks.set([
      { id: "1", name: "Vox", clips: [clip], mute: false, solo: false },
    ]);
    component.barWidth.set(100);
    component.setEditMode("slip");

    component.onClipPointerDown(
      {
        stopPropagation: jest.fn(),
        shiftKey: false,
        button: 0,
        clientX: 400,
        pointerId: 7,
        currentTarget: null,
      } as any,
      "1",
      clip as any,
      4.1,
    );
    component.onGridPointerMove({
      pointerId: 7,
      clientX: 450,
    } as any);

    const patch = mockMusicManager.updateClip.mock.calls[0][2];
    expect(patch.offset).toBeCloseTo(3 + 0.5 * 3 * (60 / 124), 6);
  });

  it("starts a trim when a pointer lands on a clip edge and drags it", () => {
    const clip = {
      id: "clip-1",
      start: 0,
      length: 4,
      name: "Vocal Take 1",
      type: "audio",
      offset: 0,
    };
    mockMusicManager.tracks.set([
      { id: "1", name: "Vox", clips: [clip], mute: false, solo: false },
    ]);
    component.barWidth.set(100);

    component.onClipPointerDown(
      {
        stopPropagation: jest.fn(),
        shiftKey: false,
        button: 0,
        clientX: 400,
        pointerId: 7,
        currentTarget: null,
      } as any,
      "1",
      clip as any,
      3.99,
    );

    expect((component as any).activeClipGesture.mode).toBe("trim-end");

    component.onGridPointerMove({
      pointerId: 7,
      clientX: 350,
    } as any);

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      start: 0,
      length: 3.5,
    });
  });

  it("never trims a clip below a quarter bar", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 0.5, name: "Clip", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.trimSelected("end", -10);

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      start: 0,
      length: 0.25,
    });
  });

  it("cycles fade-in on an audio clip: 0 → ½ bar", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Audio",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Clip",
            type: "audio",
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.cycleFade("in");

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      fadeIn: 0.5,
    });
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("½ bar"),
    );
  });

  it("cycles fade-out forward through presets on an audio clip", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Audio",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Clip",
            type: "audio",
            fadeOut: 1,
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.cycleFade("out");

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      fadeOut: 2,
    });
  });

  it("cycles clip gain through dB presets on an audio clip", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Audio",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Clip",
            type: "audio",
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    expect(component.firstSelectedClipGainLabel()).toBe("0 dB");
    component.cycleClipGain();

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      clipGain: 0.708,
    });
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("−3 dB"),
    );
  });

  it("keeps gain consistent across multiple selected audio clips", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Audio",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Clip A",
            type: "audio",
            clipGain: 0.708,
          },
          {
            id: "clip-2",
            start: 4,
            length: 4,
            name: "Clip B",
            type: "audio",
            clipGain: 1,
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1", "clip-2"]));

    component.cycleClipGain();

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      clipGain: 0.501,
    });
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-2", {
      clipGain: 0.501,
    });
  });

  it("hints that clip gain applies to audio clips only", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 4, name: "Clip", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.cycleClipGain();

    expect(mockMusicManager.updateClip).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Clip gain applies to audio clips only",
    );
  });

  it("toggles clip reverse on a buffered audio clip", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Audio",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Clip",
            type: "audio",
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    expect(component.firstSelectedClipReversed()).toBe(false);
    component.toggleClipReverse();

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      reversed: true,
    });
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("Reverse on"),
    );
  });

  it("skips reverse on streamed audio clips with a hint", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Audio",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Long import",
            type: "audio",
            clipStreamer: {},
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.toggleClipReverse();

    expect(mockMusicManager.updateClip).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Reverse applies to buffered audio clips only",
    );
  });

  it("turning reverse off clears the reversed flag", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Audio",
        clips: [
          {
            id: "clip-1",
            start: 0,
            length: 4,
            name: "Clip",
            type: "audio",
            reversed: true,
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.toggleClipReverse();

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-1", {
      reversed: false,
    });
  });

  it("hints that fades apply to audio clips only when a MIDI clip is selected", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 4, name: "Clip", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.cycleFade("in");

    expect(mockMusicManager.updateClip).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Fades apply to audio clips only",
    );
  });

  it("deletes all selected clips and clears the selection", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 4, name: "Clip A", type: "midi" },
          { id: "clip-2", start: 4, length: 4, name: "Clip B", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1", "clip-2"]));

    component.deleteSelected();

    expect(mockMusicManager.removeClip).toHaveBeenCalledWith("1", "clip-1");
    expect(mockMusicManager.removeClip).toHaveBeenCalledWith("1", "clip-2");
    expect(component.selectedClipIds()).toEqual(new Set());
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("Deleted 2 clips"),
    );
  });

  it("records a tempo change as one undoable step that restores the map", () => {
    const commands: Array<{ name: string; undo: () => void }> = [];
    (mockHistory.execute as jest.Mock).mockImplementation((command: any) => {
      commands.push(command);
      command.execute();
    });
    mockMusicManager.currentStep.set(32);

    component.addTempoHere();

    expect(commands).toHaveLength(1);
    expect(commands[0].name).toContain("Tempo");
    expect(mockTempoMap.markers().some((marker) => marker.step === 32)).toBe(true);

    commands[0].undo();
    expect(mockTempoMap.markers()).toEqual([
      { id: "tempo-1", step: 16, bpm: 90 },
    ]);
  });

  it("folds a marker drag into one undo step instead of one per move", () => {
    const track = { getBoundingClientRect: () => ({ left: 0, width: 1024 }) };
    const handle = { closest: () => track, setPointerCapture: jest.fn() };
    component.startTempoDrag(
      {
        button: 0,
        pointerId: 11,
        clientX: 100,
        currentTarget: handle,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as any,
      { id: "tempo-1", step: 16, bpm: 90 },
    );
    component.onTempoDragMove({
      pointerId: 11,
      clientX: 164,
      preventDefault: jest.fn(),
    } as any);
    component.onTempoDragMove({
      pointerId: 11,
      clientX: 228,
      preventDefault: jest.fn(),
    } as any);

    // Every move retimes the map; only the coalesced key reaches history.
    expect(mockHistory.execute).not.toHaveBeenCalled();
    const keys = (mockHistory.coalesce as jest.Mock).mock.calls.map(
      ([command]) => command.mergeKey,
    );
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys)).toEqual(new Set(["tempo-move:tempo-1"]));
  });

  it("records a cue marker and a meter change as one step each", () => {
    const markers = TestBed.inject(ArrangementMarkersService);
    markers.replaceAll([]);
    const commands: Array<{ name: string; undo: () => void }> = [];
    (mockHistory.execute as jest.Mock).mockImplementation((command: any) => {
      commands.push(command);
      command.execute();
    });

    component.addMarker("Verse");
    expect(commands).toHaveLength(1);
    expect(markers.markerCount()).toBe(1);
    commands[0].undo();
    expect(markers.markerCount()).toBe(0);

    component.addMeterHere();
    expect(commands).toHaveLength(2);
    commands[1].undo();
    expect(mockMeterMap.markers()).toEqual([
      { id: "meter-1", step: 0, beats: 4, unit: 4 },
    ]);
  });

  it("pins the tempo map at the playhead bar", () => {
    mockMusicManager.currentStep.set(32);
    component.addTempoHere();
    expect(mockTempoMap.addMarker).toHaveBeenCalledWith(32, 124);
  });

  it("adds a meter change at the playhead and from the lane", () => {
    mockMusicManager.currentStep.set(32);
    component.addMeterHere();
    expect(mockMeterMap.addMarker).toHaveBeenCalledWith(32, 4, 4);

    const track = { getBoundingClientRect: () => ({ left: 0, width: 1024 }) };
    component.onMeterLanePointerDown({
      clientX: 512,
      currentTarget: track,
      target: { closest: () => null },
    } as any);
    expect(mockMeterMap.addMarker).toHaveBeenCalledWith(512, 4, 4);
  });

  it("shows the saved signature in each meter select", () => {
    meterMarkers.set([
      { id: "meter-1", step: 0, beats: 3, unit: 4 },
      { id: "meter-2", step: 48, beats: 6, unit: 8 },
    ]);
    fixture.detectChanges();

    const selects = fixture.nativeElement.querySelectorAll(
      ".arrangement-meter-select",
    ) as NodeListOf<HTMLSelectElement>;
    expect(selects[0].value).toBe("3/4");
    expect(selects[1].value).toBe("6/8");
  });

  it("edits a meter point inline", () => {
    component.setMeterMarkerSignature(
      { id: "meter-1", step: 0, beats: 4, unit: 4 },
      { target: { value: "3/4" } } as any,
    );
    expect(mockMeterMap.updateMarker).toHaveBeenCalledWith("meter-1", {
      beats: 3,
      unit: 4,
    });
  });

  it("retimes a meter point by dragging it", () => {
    const track = { getBoundingClientRect: () => ({ left: 0, width: 1024 }) };
    const handle = {
      closest: () => track,
      setPointerCapture: jest.fn(),
    };
    component.startMeterDrag(
      {
        button: 0,
        pointerId: 9,
        clientX: 100,
        currentTarget: handle,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as any,
      { id: "meter-1", step: 0, beats: 4, unit: 4 },
    );
    component.onMeterDragMove({
      pointerId: 9,
      clientX: 164,
      preventDefault: jest.fn(),
    } as any);

    expect(mockMeterMap.updateMarker).toHaveBeenCalledWith("meter-1", {
      step: 64,
    });
  });

  it("adds a tempo point on a lane tap and retimes it by dragging", () => {
    const track = { getBoundingClientRect: () => ({ left: 0, width: 1024 }) };
    component.onTempoLanePointerDown({
      clientX: 512,
      currentTarget: track,
      target: { closest: () => null },
    } as any);
    expect(mockTempoMap.addMarker).toHaveBeenCalledWith(512, 118);

    const marker = { id: "tempo-1", step: 16, bpm: 90 };
    const handle = {
      closest: () => track,
      setPointerCapture: jest.fn(),
    };
    component.startTempoDrag(
      {
        button: 0,
        pointerId: 7,
        clientX: 100,
        currentTarget: handle,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as any,
      marker,
    );
    component.onTempoDragMove({
      pointerId: 7,
      clientX: 164,
      preventDefault: jest.fn(),
    } as any);

    expect(mockTempoMap.updateMarker).toHaveBeenCalledWith("tempo-1", {
      step: 80,
    });
  });

  it("edits a tempo point's BPM inline", () => {
    component.setTempoMarkerBpm(
      { id: "tempo-1", step: 16, bpm: 90 },
      { target: { value: "132.4" } } as any,
    );
    expect(mockTempoMap.updateMarker).toHaveBeenCalledWith("tempo-1", {
      bpm: 132.4,
    });

    // A typed BPM is a tempo-map edit like a retime or a curve toggle, so it
    // has to be one undo step that restores the point's previous BPM.
    const command = mockHistory.execute.mock.calls.at(-1)![0] as any;
    expect(command.name).toBe("Set Tempo Change · 132.4 BPM");
    command.undo();
    expect(mockTempoMap.restore).toHaveBeenCalled();
  });

  it("draws step and ramp tempo automation across the lane", () => {
    const original = tempoMarkers();
    tempoMarkers.set([
      { id: "tempo-0", step: 0, bpm: 90, curve: "ramp" },
      { id: "tempo-2", step: 32, bpm: 140 },
    ]);
    try {
      const path = component.tempoLanePath();
      expect(path).toContain("M 0");
      expect(path).toContain("L 3.125");
      expect(component.tempoMarkerTop(90)).toBeGreaterThan(
        component.tempoMarkerTop(140),
      );
    } finally {
      tempoMarkers.set(original);
    }
  });

  it("crossfades two overlapping audio clips on the same track", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          {
            id: "clip-a",
            start: 0,
            length: 4,
            name: "Verse",
            type: "audio",
          },
          {
            id: "clip-b",
            start: 3,
            length: 4,
            name: "Chorus",
            type: "audio",
          },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-a", "clip-b"]));

    component.crossfadeSelected();

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-a", {
      fadeOut: 1,
      fadeCurve: "equalPower",
    });
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-b", {
      fadeIn: 1,
      fadeCurve: "equalPower",
    });
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("Crossfade"),
    );
  });

  it("draws a shorter crossfade across an overlap with the X-Fade tool", () => {
    const left = {
      id: "clip-a",
      start: 0,
      length: 4,
      name: "Verse",
      type: "audio" as const,
    };
    const right = {
      id: "clip-b",
      start: 3,
      length: 4,
      name: "Chorus",
      type: "audio" as const,
    };
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [left, right],
        mute: false,
        solo: false,
      },
    ]);
    const capture = { setPointerCapture: jest.fn() };
    component.setEditMode("crossfade");

    component.onClipPointerDown(
      {
        stopPropagation: jest.fn(),
        button: 0,
        shiftKey: false,
        pointerId: 9,
        clientX: 100,
        currentTarget: capture,
      } as any,
      "1",
      left,
      3.5,
    );
    expect(capture.setPointerCapture).toHaveBeenCalledWith(9);
    expect(component.selectedClipIds()).toEqual(new Set(["clip-a", "clip-b"]));

    component.onGridPointerMove({
      pointerId: 9,
      clientX: 100 + component.barWidth() * 0.25,
    } as any);
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-a", {
      fadeOut: 0.75,
      fadeCurve: "equalPower",
    });
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-b", {
      fadeIn: 0.75,
      fadeCurve: "equalPower",
    });

    component.onGridPointerUp({ pointerId: 9 } as any);
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("Crossfade 0.75 bars"),
    );
  });

  it("pulls two touching audio clips into an overlap with the X-Fade drag", () => {
    const left = {
      id: "clip-a",
      start: 0,
      length: 4,
      name: "Verse",
      type: "audio" as const,
    };
    const right = {
      id: "clip-b",
      start: 4,
      length: 4,
      name: "Chorus",
      type: "audio" as const,
    };
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [left, right],
        mute: false,
        solo: false,
      },
    ]);
    const capture = { setPointerCapture: jest.fn() };
    component.setEditMode("crossfade");

    component.onClipPointerDown(
      {
        stopPropagation: jest.fn(),
        button: 0,
        shiftKey: false,
        pointerId: 11,
        clientX: 100,
        currentTarget: capture,
      } as any,
      "1",
      left,
      4,
    );
    component.onGridPointerMove({
      pointerId: 11,
      clientX: 100 - component.barWidth() * 0.75,
    } as any);

    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-b", {
      start: 3.25,
    });
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-a", {
      fadeOut: 0.75,
      fadeCurve: "equalPower",
    });
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-b", {
      fadeIn: 0.75,
      fadeCurve: "equalPower",
    });

    component.onGridPointerUp({ pointerId: 11 } as any);
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("Crossfade 0.75 bars"),
    );
  });

  it("refuses to crossfade clips that do not overlap", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-a", start: 0, length: 2, type: "audio" },
          { id: "clip-b", start: 3, length: 2, type: "audio" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-a", "clip-b"]));

    component.crossfadeSelected();

    expect(mockMusicManager.updateClip).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      expect.stringContaining("overlap"),
    );
  });

  it("ripple delete closes the removed range and pulls later clips left", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 0, length: 4, name: "Clip A", type: "midi" },
          { id: "clip-2", start: 4, length: 4, name: "Clip B", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.deleteSelectedRippled();

    expect(mockMusicManager.removeClip).toHaveBeenCalledWith("1", "clip-1");
    expect(mockMusicManager.updateClip).toHaveBeenCalledWith("1", "clip-2", {
      start: 0,
    });
    expect(component.selectedClipIds()).toEqual(new Set());
  });

  it("inserts time at the selected range start across all tracks", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        clips: [
          { id: "clip-1", start: 4, length: 4, name: "Hook", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
      {
        id: "2",
        name: "Bass",
        clips: [
          { id: "clip-2", start: 8, length: 2, name: "Bass", type: "midi" },
        ],
        mute: false,
        solo: false,
      },
    ]);
    component.selectedClipIds.set(new Set(["clip-1"]));

    component.insertTimeAtSelection();

    expect(mockMusicManager.insertTimeRange).toHaveBeenCalledWith(4, 4);
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("Inserted 4 bars"),
    );
    expect(component.selectedClipIds()).toEqual(new Set(["clip-1"]));
  });

  it("asks for a selection before inserting time", () => {
    component.selectedClipIds.set(new Set());

    component.insertTimeAtSelection();

    expect(mockMusicManager.insertTimeRange).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      expect.stringContaining("Select a clip"),
    );
  });

  it("copies the selected clips without their ids", () => {
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        mute: false,
        solo: false,
        clips: [
          { id: "c1", start: 0, length: 4, name: "Verse", type: "midi" },
        ],
      },
    ]);
    component.selectedClipIds.set(new Set(["c1"]));

    component.copyClips();

    const entries = mockMusicManager.copyClips.mock.calls[0][0];
    expect(entries).toHaveLength(1);
    expect(entries[0].sourceTrackId).toBe("1");
    expect(entries[0].clip.name).toBe("Verse");
    expect(entries[0].clip.id).toBeUndefined();
  });

  it("pastes at the playhead bar and selects the new clips", () => {
    mockMusicManager.hasClipClipboard.mockReturnValue(true);
    mockMusicManager.currentStep.set(32); // 2 bars at 16 steps per bar
    mockMusicManager.selectedTrackId.set("1");

    component.pasteClips();

    expect(mockMusicManager.pasteClips).toHaveBeenCalledWith("1", 2);
    expect(Array.from(component.selectedClipIds())).toEqual(["clip_pasted"]);
  });

  it("follows a mid-song meter change for the playhead, paste bar and song end", () => {
    meterMarkers.set([
      { id: "meter-1", step: 0, beats: 4, unit: 4 },
      { id: "meter-2", step: 32, beats: 3, unit: 4 },
    ]);
    const clip = {
      id: "clip-1",
      name: "Lead",
      start: 0,
      length: 4,
      type: "midi",
    };
    mockMusicManager.tracks.set([
      {
        id: "1",
        name: "Lead",
        mute: false,
        solo: false,
        clips: [clip],
        notes: [{ id: "n1", midi: 60, step: 42, length: 4 }],
      },
    ]);
    // Step 42 is 10 steps into the 3/4 bar that starts at step 32.
    mockMusicManager.currentStep.set(42);

    expect(component.currentBar()).toBe(2);
    expect(component.playheadPos()).toBeCloseTo(
      (2 + 10 / 12) * component.barWidth(),
    );
    // A fixed 16-step bar would round step 42 to bar 3 and end the song at 3.
    expect(component.songEndBar()).toBe(4);

    component.selectedClipIds.set(new Set(["clip-1"]));
    component.splitAtPlayhead();
    expect(mockMusicManager.splitClip).toHaveBeenCalledWith(
      "1",
      "clip-1",
      2 + 10 / 12,
    );

    mockMusicManager.hasClipClipboard.mockReturnValue(true);
    component.pasteClips();
    expect(mockMusicManager.pasteClips).toHaveBeenCalledWith("1", 2);
  });

  it("duplicates the selected clips from the keyboard", () => {
    const duplicate = jest
      .spyOn(component, "duplicateSelected")
      .mockImplementation(() => undefined);
    component.selectedClipIds.set(new Set(["c1"]));

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );

    expect(duplicate).toHaveBeenCalledTimes(1);
    duplicate.mockRestore();
  });


  it("offers copy and paste from the clip actions sheet", () => {
    mockMusicManager.hasClipClipboard.mockReturnValue(false);
    component.selectedClipIds.set(new Set(["c1"]));
    component.openClipActions();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    expect(
      host.querySelector('button[aria-label="Copy selected clips"]'),
    ).toBeTruthy();
    const paste = host.querySelector(
      'button[aria-label="Paste clips at the playhead"]',
    ) as HTMLButtonElement | null;
    expect(paste).toBeTruthy();
    // Nothing copied yet, so Paste must be visibly unavailable.
    expect(paste?.disabled).toBe(true);
  });

  it("enables Paste on the sheet once a clipboard exists", () => {
    mockMusicManager.hasClipClipboard.mockReturnValue(true);
    component.selectedClipIds.set(new Set(["c1"]));
    component.openClipActions();
    fixture.detectChanges();

    const paste = (fixture.nativeElement as HTMLElement).querySelector(
      'button[aria-label="Paste clips at the playhead"]',
    ) as HTMLButtonElement | null;
    expect(paste?.disabled).toBe(false);
  });


  it("stands down while another view owns the shortcuts", () => {
    const focus = TestBed.inject(StudioFocusService);
    const duplicate = jest
      .spyOn(component, "duplicateSelected")
      .mockImplementation(() => undefined);
    component.selectedClipIds.set(new Set(["c1"]));

    focus.noteActivity("piano-roll");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );
    expect(duplicate).not.toHaveBeenCalled();

    // Touching the arrangement hands the shortcut back.
    component.onPointerActivity();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );
    expect(duplicate).toHaveBeenCalledTimes(1);

    // Focus alone also hands it back: keyboard-only use never clicks here.
    focus.noteActivity("piano-roll");
    component.onFocusActivity();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true }),
    );
    expect(duplicate).toHaveBeenCalledTimes(2);

    duplicate.mockRestore();
    focus.noteActivity("arrangement");
  });


  it("auditions the upload and each stem in place, stopping the previous source", () => {
    const audios: any[] = [];
    const make = () =>
      new AudioBuffer({ length: 100, sampleRate: 44100, numberOfChannels: 1 });
    const stems = TestBed.inject(StemCacheService).encodeStems({
      vocals: make(),
      drums: make(),
      bass: make(),
      instrumental: make(),
      other: make(),
    });
    const originalBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3]).buffer;
    const createObjectURL = jest
      .spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:stem-original")
      .mockReturnValueOnce("blob:stem-vocals");
    const revokeObjectURL = jest
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const originalAudio = globalThis.Audio;
    (globalThis as any).Audio = jest.fn(() => {
      const audio: any = {
        preload: "",
        onended: null,
        onerror: null,
        play: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn(),
      };
      audios.push(audio);
      return audio;
    });
    try {
      component.stemSourceBlob.set(new Blob([originalBytes], { type: "audio/wav" }));
      component.stemStems.set(stems);

      component.toggleStemAudition("original");
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(audios[0].play).toHaveBeenCalled();
      expect(component.stemAudition()).toBe("original");

      component.toggleStemAudition("vocals");
      expect(audios[0].pause).toHaveBeenCalled();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:stem-original");
      expect(audios[1].play).toHaveBeenCalled();
      expect(component.stemAudition()).toBe("vocals");

      // Clicking the sounding stem again stops it instead of restarting.
      component.toggleStemAudition("vocals");
      expect(audios[1].pause).toHaveBeenCalled();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:stem-vocals");
      expect(component.stemAudition()).toBeNull();
    } finally {
      (globalThis as any).Audio = originalAudio;
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
    }
  });

  it("keeps only the original bytes for A/B after a split", async () => {
    const make = () =>
      new AudioBuffer({ length: 100, sampleRate: 44100, numberOfChannels: 1 });
    const source = make();
    const stems = {
      vocals: make(),
      drums: make(),
      bass: make(),
      instrumental: make(),
      other: make(),
    };
    const wavBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]).buffer;
    const ctx = {
      state: "running",
      decodeAudioData: jest.fn().mockResolvedValue(source),
    };
    (TestBed.inject(MusicManagerService) as any).engine.ctx = ctx;
    jest
      .spyOn(TestBed.inject(StemSeparationService), "separate")
      .mockResolvedValue(stems as any);
    const file: any = {
      name: "song.wav",
      size: 4096,
      lastModified: 1234,
      type: "audio/wav",
      arrayBuffer: jest.fn().mockResolvedValue(wavBytes.slice(0)),
    };
    const audios: any[] = [];
    const createObjectURL = jest
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:stem-a");
    const revokeObjectURL = jest
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const originalAudio = globalThis.Audio;
    (globalThis as any).Audio = jest.fn(() => {
      const audio: any = {
        preload: "",
        onended: null,
        onerror: null,
        play: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn(),
      };
      audios.push(audio);
      return audio;
    });
    try {
      await component.onStemFile({ target: { files: [file], value: "" } } as any);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);
      // The decoded source is not retained; only the original bytes remain.
      expect((component as any).stemSourceBuffer).toBeUndefined();
      expect(component.stemSourceBlob()).toBeTruthy();
      const entry = TestBed.inject(StemCacheService).mostRecent!;
      expect(entry.source).toBeInstanceOf(ArrayBuffer);
      expect(new Uint8Array(entry.source)).toEqual(new Uint8Array(wavBytes));
      expect(entry.sourceMime).toBe("audio/wav");
      expect(entry.stems.vocals.wav).toBeInstanceOf(ArrayBuffer);
      expect((entry.stems.vocals as any).getChannelData).toBeUndefined();

      component.toggleStemAudition("original");
      expect(audios[0].play).toHaveBeenCalled();
      expect(component.stemAudition()).toBe("original");
      expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);
      component.stopStemAudition();
      expect(audios[0].pause).toHaveBeenCalled();
    } finally {
      (globalThis as any).Audio = originalAudio;
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
    }
  });

  it("splits a readable WAV in bounded chunks without decoding the whole file", async () => {
    const sampleRate = 8000;
    const frames = 4096;
    const channelCount = 1;
    const dataBytes = frames * channelCount * 2;
    const bytes = new Uint8Array(44 + dataBytes);
    const view = new DataView(bytes.buffer);
    const tag = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i += 1) {
        bytes[offset + i] = value.charCodeAt(i);
      }
    };
    tag(0, "RIFF");
    view.setUint32(4, 36 + dataBytes, true);
    tag(8, "WAVE");
    tag(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channelCount, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channelCount * 2, true);
    view.setUint16(32, channelCount * 2, true);
    view.setUint16(34, 16, true);
    tag(36, "data");
    view.setUint32(40, dataBytes, true);
    for (let i = 0; i < frames; i += 1) {
      const value =
        Math.sin((2 * Math.PI * 1000 * i) / sampleRate) * 0.3;
      view.setInt16(44 + i * 2, Math.round(value * 32767), true);
    }
    const blob = new Blob([bytes], { type: "audio/wav" });
    const file: any = {
      name: "bounded.wav",
      size: blob.size,
      lastModified: 1234,
      type: "audio/wav",
      slice: (...args: any[]) => (blob as any).slice(...args),
      arrayBuffer: () => blob.arrayBuffer(),
    };
    const ctx = { state: "running", decodeAudioData: jest.fn() };
    (TestBed.inject(MusicManagerService) as any).engine.ctx = ctx;
    const separate = jest.spyOn(
      TestBed.inject(StemSeparationService),
      "separate",
    );

    await component.onStemFile({ target: { files: [file], value: "" } } as any);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(ctx.decodeAudioData).not.toHaveBeenCalled();
    expect(separate).not.toHaveBeenCalled();
    const encoded = component.stemStems();
    expect(encoded).toBeTruthy();
    expect(encoded!.vocals.wav).toBeInstanceOf(ArrayBuffer);
    expect(encoded!.vocals.duration).toBeCloseTo(frames / sampleRate, 5);
    expect(encoded!.vocals.channels).toBe(channelCount);
    expect((encoded!.vocals as any).getChannelData).toBeUndefined();
    expect(component.stemSourceBlob()).toBeTruthy();
    expect(TestBed.inject(StemCacheService).mostRecent?.source).toBeInstanceOf(
      ArrayBuffer,
    );
  });

  it("stops stem audition and releases its source when the splitter closes", () => {
    const source = { stop: jest.fn(), disconnect: jest.fn(), onended: jest.fn() };
    (component as any).auditionSource = source;
    component.stemAudition.set("instrumental");

    component.closeStemSplit();

    expect(source.stop).toHaveBeenCalled();
    expect(source.disconnect).toHaveBeenCalled();
    expect(component.stemAudition()).toBeNull();
  });



  it("reuses a file's cached stems instead of separating it twice", async () => {
    const make = () =>
      new AudioBuffer({ length: 100, sampleRate: 44100, numberOfChannels: 1 });
    const source = make();
    const stems = {
      vocals: make(),
      drums: make(),
      bass: make(),
      instrumental: make(),
      other: make(),
    };
    const ctx = {
      state: "running",
      decodeAudioData: jest.fn().mockResolvedValue(source),
    };
    (TestBed.inject(MusicManagerService) as any).engine.ctx = ctx;
    const separate = jest
      .spyOn(TestBed.inject(StemSeparationService), "separate")
      .mockResolvedValue(stems as any);
    const file: any = {
      name: "cached.wav",
      size: 4096,
      lastModified: 1234,
      type: "audio/wav",
      arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(16)),
    };

    await component.onStemFile({ target: { files: [file], value: "" } } as any);
    expect(separate).toHaveBeenCalledTimes(1);
    const encoded = component.stemStems();
    expect(encoded?.vocals.wav).toBeInstanceOf(ArrayBuffer);
    expect((encoded?.vocals as any).getChannelData).toBeUndefined();

    component.closeStemSplit();
    component.openStemSplit();
    expect(component.stemStems()).toBe(encoded);
    expect(component.stemCached()).toBe(true);

    await component.onStemFile({ target: { files: [file], value: "" } } as any);
    expect(separate).toHaveBeenCalledTimes(1);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(component.stemStems()).toBe(encoded);
    expect(mockSnackbar.show).toHaveBeenCalledWith(
      expect.stringContaining("restored from cache"),
    );
  });

  it("evicts old cached stems when the budget no longer fits", async () => {
    const make = () =>
      new AudioBuffer({ length: 100, sampleRate: 44100, numberOfChannels: 1 });
    const stems = {
      vocals: make(),
      drums: make(),
      bass: make(),
      instrumental: make(),
      other: make(),
    };
    const ctx = { state: "running", decodeAudioData: jest.fn() };
    (TestBed.inject(MusicManagerService) as any).engine.ctx = ctx;
    jest
      .spyOn(TestBed.inject(StemSeparationService), "separate")
      .mockResolvedValue(stems as any);
    (TestBed.inject(StemCacheService) as any).budgetBytes = 1;
    const file = (name: string) => {
      ctx.decodeAudioData.mockResolvedValue(make());
      return {
        name,
        size: 4096,
        lastModified: 1,
        type: "audio/wav",
        arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(16)),
      } as any;
    };

    await component.onStemFile({ target: { files: [file("a.wav")], value: "" } } as any);
    await component.onStemFile({ target: { files: [file("b.wav")], value: "" } } as any);
    expect(TestBed.inject(StemCacheService).size).toBe(1);

    component.closeStemSplit();
    component.openStemSplit();
    expect(component.stemFileName()).toBe("b.wav");
  });



  it("restores the last saved split when the splitter opens", async () => {
    const make = () =>
      new AudioBuffer({ length: 100, sampleRate: 44100, numberOfChannels: 1 });
    const entry = {
      key: "saved",
      fileName: "saved.wav",
      source: new Uint8Array([82, 73, 70, 70]).buffer,
      sourceMime: "audio/wav",
      stems: TestBed.inject(StemCacheService).encodeStems({
        vocals: make(),
        drums: make(),
        bass: make(),
        instrumental: make(),
        other: make(),
      }),
      bytes: 1,
    };
    jest
      .spyOn(TestBed.inject(StemCacheService), "loadMostRecent")
      .mockResolvedValue(entry);

    component.openStemSplit();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(component.stemStems()).toBe(entry.stems);
    expect(component.stemFileName()).toBe("saved.wav");
    expect(component.stemCached()).toBe(true);
    expect(component.stemBusy()).toBe(false);
  });



  it("loads a saved split and starts its instrumental preview", async () => {
    const make = () =>
      new AudioBuffer({ length: 100, sampleRate: 44100, numberOfChannels: 1 });
    const entry = {
      key: "saved",
      fileName: "saved.wav",
      source: new Uint8Array([82, 73, 70, 70]).buffer,
      sourceMime: "audio/wav",
      stems: TestBed.inject(StemCacheService).encodeStems({
        vocals: make(),
        drums: make(),
        bass: make(),
        instrumental: make(),
        other: make(),
      }),
      bytes: 1,
    };
    const cache = TestBed.inject(StemCacheService);
    jest.spyOn(cache, "load").mockResolvedValue(entry);
    jest.spyOn(cache, "savedSplits").mockResolvedValue([]);
    const audition = jest
      .spyOn(component, "toggleStemAudition")
      .mockImplementation(() => undefined);

    await component.loadSavedSplit(
      { key: "saved", fileName: "saved.wav", bytes: 2048, lastUsed: 1 },
      true,
    );

    expect(component.stemStems()).toBe(entry.stems);
    expect(component.stemFileName()).toBe("saved.wav");
    expect(audition).toHaveBeenCalledWith("instrumental");
    expect(component.stemBusy()).toBe(false);
  });

  it("applies cached stem WAV blobs through the streamed track path", async () => {
    const make = () =>
      new AudioBuffer({ length: 100, sampleRate: 44100, numberOfChannels: 1 });
    const cache = TestBed.inject(StemCacheService);
    const stems = cache.encodeStems({
      vocals: make(),
      drums: make(),
      bass: make(),
      instrumental: make(),
      other: make(),
    });
    const entry = {
      key: "saved",
      fileName: "saved.wav",
      source: new Uint8Array([82, 73, 70, 70]).buffer,
      sourceMime: "audio/wav",
      stems,
      bytes: 1,
    };
    jest.spyOn(cache, "load").mockResolvedValue(entry);
    jest.spyOn(cache, "savedSplits").mockResolvedValue([]);

    await component.loadSavedSplit({
      key: "saved",
      fileName: "saved.wav",
      bytes: 2048,
      lastUsed: 1,
    });
    await component.applyStems();

    expect(mockMusicManager.addStreamedStemsAsAudioTracks).toHaveBeenCalledWith(
      stems,
    );
    expect(stems.vocals.wav).toBeInstanceOf(ArrayBuffer);
    expect((stems.vocals as any).getChannelData).toBeUndefined();
  });

  it("deletes a saved split and drops it from the panel", async () => {
    const saved = {
      key: "saved",
      fileName: "saved.wav",
      bytes: 2048,
      lastUsed: 1,
    };
    const cache = TestBed.inject(StemCacheService);
    const forget = jest.spyOn(cache, "forget").mockResolvedValue();
    jest.spyOn(cache, "savedSplits").mockResolvedValue([]);
    component.stemSaved.set([saved]);

    await component.deleteSavedSplit(saved);

    expect(forget).toHaveBeenCalledWith("saved");
    expect(component.stemSaved()).toEqual([]);
  });



  it("confirms before clearing saved stems and can undo the clear", async () => {
    const saved = {
      key: "saved",
      fileName: "saved.wav",
      bytes: 2048,
      lastUsed: 1,
    };
    component.stemSaved.set([saved]);
    const cache = TestBed.inject(StemCacheService);
    const schedule = jest
      .spyOn(cache, "scheduleClearSaved")
      .mockImplementation(() => undefined);
    const cancel = jest
      .spyOn(cache, "cancelScheduledClearSaved")
      .mockReturnValue(true);
    jest.spyOn(cache, "savedSplits").mockResolvedValue([saved]);

    mockDialog.confirm.mockResolvedValueOnce(false);
    await component.clearSavedSplits();
    expect(schedule).not.toHaveBeenCalled();
    expect(component.stemSaved()).toEqual([saved]);

    mockDialog.confirm.mockResolvedValueOnce(true);
    await component.clearSavedSplits();
    expect(schedule).not.toHaveBeenCalled();
    expect(component.stemSaved()).toEqual([]);

    const toast = mockSnackbar.show.mock.calls.at(-1)?.[0] as any;
    expect(toast.action).toBe("Undo");
    toast.onShown();
    expect(schedule).toHaveBeenCalledWith(6000);
    toast.onAction();
    expect(cancel).toHaveBeenCalled();
    expect(component.stemSaved()).toEqual([saved]);
  });

  /**
   * The real MusicManagerService selects the track addTrack() returns. A mock
   * that skips that side effect "passes" adoption while the app parents the
   * new group to itself, so every group test installs the side effect too.
   */
  const addTrackSelecting = (id: string) => {
    mockMusicManager.addTrack.mockImplementationOnce(() => {
      mockMusicManager.tracks.update((tracks) => [
        ...tracks,
        { id, name: "New Group", clips: [], type: "bus" } as any,
      ]);
      mockMusicManager.selectedTrackId.set(id);
      return id;
    });
  };

  it("gives a new group the selected track, directly above it", () => {
    mockMusicManager.tracks.set([
      { id: "1", name: "Lead", clips: [], mute: false, solo: false },
      { id: "2", name: "Pad", clips: [], mute: false, solo: false },
    ] as any);
    mockMusicManager.selectedTrackId.set("2");
    addTrackSelecting("group-1");

    component.createGroup();

    expect(mockMusicManager.addTrack).toHaveBeenCalledWith(
      "New Group",
      "none",
      "bus",
    );
    expect(mockMusicManager.tracks().map((t) => t.id)).toEqual([
      "1",
      "group-1",
      "2",
    ]);
    expect(mockMusicManager.tracks().find((t) => t.id === "2")?.parentId).toBe(
      "group-1",
    );
    // Captured before addTrack(): the group never becomes its own parent.
    expect(
      mockMusicManager.tracks().find((t) => t.id === "group-1")?.parentId,
    ).toBeUndefined();
    expect(component.groupIds().has("group-1")).toBe(true);
  });

  it("leaves a track that already belongs to a group where it is", () => {
    mockMusicManager.tracks.set([
      { id: "1", name: "Lead", clips: [], parentId: "group-1" },
    ] as any);
    mockMusicManager.selectedTrackId.set("1");
    addTrackSelecting("group-2");

    component.createGroup();

    expect(mockMusicManager.tracks().find((t) => t.id === "1")?.parentId).toBe(
      "group-1",
    );
    expect(
      mockMusicManager.tracks().find((t) => t.id === "group-2")?.parentId,
    ).toBeUndefined();
  });

  it("does nothing when the track budget refuses to create the group", () => {
    mockMusicManager.addTrack.mockReturnValueOnce(null);
    const before = mockMusicManager.tracks();

    component.createGroup();

    expect(mockMusicManager.tracks()).toBe(before);
  });

  it("toggles a group closed and open without rewriting its children", () => {
    mockMusicManager.tracks.set([
      { id: "group-1", name: "New Group", clips: [], collapsed: false },
      {
        id: "child",
        name: "Lead",
        clips: [],
        parentId: "group-1",
        collapsed: false,
      },
    ] as any);
    const click = { stopPropagation: jest.fn() } as any;

    component.toggleGroup("group-1", click);
    expect(
      mockMusicManager.tracks().find((t) => t.id === "group-1")?.collapsed,
    ).toBe(true);
    // The child keeps its own state: only the group's flag decides visibility.
    expect(
      mockMusicManager.tracks().find((t) => t.id === "child")?.collapsed,
    ).toBe(false);
    // The caret sits inside the row's click target, so it must not also select.
    expect(click.stopPropagation).toHaveBeenCalled();

    component.toggleGroup("group-1");
    expect(
      mockMusicManager.tracks().find((t) => t.id === "group-1")?.collapsed,
    ).toBe(false);
  });

  it("folds grandchildren when an outer group closes", () => {
    mockMusicManager.tracks.set([
      { id: "outer", name: "Outer", clips: [], collapsed: true },
      { id: "inner", name: "Inner", clips: [], parentId: "outer" },
      { id: "leaf", name: "Leaf", clips: [], parentId: "inner" },
      { id: "outside", name: "Outside", clips: [] },
    ] as any);

    // The leaf's direct parent is open; only the chain above it is folded.
    expect(component.visibleTracks().map((t) => t.id)).toEqual([
      "outer",
      "outside",
    ]);
  });

  it("folds only a nested group's own members when that group closes", () => {
    mockMusicManager.tracks.set([
      { id: "outer", name: "Outer", clips: [], collapsed: false },
      {
        id: "inner",
        name: "Inner",
        clips: [],
        parentId: "outer",
        collapsed: true,
      },
      { id: "leaf", name: "Leaf", clips: [], parentId: "inner" },
    ] as any);

    expect(component.visibleTracks().map((t) => t.id)).toEqual([
      "outer",
      "inner",
    ]);
  });

  it("draws a self-parented or cyclic project without hiding the row or looping", () => {
    mockMusicManager.tracks.set([
      {
        id: "self",
        name: "Self",
        clips: [],
        parentId: "self",
        collapsed: true,
      },
      { id: "a", name: "A", clips: [], parentId: "b", collapsed: true },
      { id: "b", name: "B", clips: [], parentId: "a" },
    ] as any);

    // A self-parented row would otherwise hide itself on the first fold; a
    // cycle that reaches a visited row ends the walk instead of hanging.
    expect(component.visibleTracks().map((t) => t.id)).toEqual(["self", "a"]);
    // Depth is cycle-safe too: a corrupted row is never indented by its own id.
    expect(component.trackDepths().get("self")).toBe(0);
    expect(component.trackDepths().get("a")).toBe(1);
  });

  it("renders the collapse caret only for groups that hold tracks", () => {
    mockMusicManager.tracks.set([
      { id: "group-1", name: "New Group", clips: [], collapsed: false },
      { id: "child", name: "Lead", clips: [], parentId: "group-1" },
      { id: "solo", name: "Vox", clips: [] },
    ] as any);
    fixture.detectChanges();

    const carets: NodeListOf<HTMLElement> =
      fixture.nativeElement.querySelectorAll(".track-group-toggle");
    expect(carets).toHaveLength(1);
    expect(carets[0].getAttribute("aria-expanded")).toBe("true");
  });

  it("drops a collapsed group's tracks from the timeline and brings them back", () => {
    mockMusicManager.tracks.set([
      { id: "group-1", name: "New Group", clips: [], collapsed: false },
      { id: "child", name: "Lead", clips: [], parentId: "group-1" },
      { id: "solo", name: "Vox", clips: [] },
    ] as any);
    fixture.detectChanges();
    const headers = () =>
      fixture.nativeElement.querySelectorAll(".track-header");
    expect(headers()).toHaveLength(3);

    component.toggleGroup("group-1");
    fixture.detectChanges();
    expect(headers()).toHaveLength(2);
    expect(fixture.nativeElement.textContent).not.toContain("LEAD");

    component.toggleGroup("group-1");
    fixture.detectChanges();
    expect(headers()).toHaveLength(3);
  });

  it("routes dropped audio through the shared streaming import path", async () => {
    mockAudioImport.addDroppedFilesToArrangement.mockClear();
    const file = new File(["RIFF"], "long-drop.wav", { type: "audio/wav" });
    const event = {
      preventDefault: jest.fn(),
      dataTransfer: { files: [file] },
    } as unknown as DragEvent;

    await component.onAudioDrop(event);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(mockAudioImport.addDroppedFilesToArrangement).toHaveBeenCalledWith(
      [file],
      0,
    );
    expect(mockSnackbar.success).toHaveBeenCalledWith("Audio added at bar 1");
  });

  it("indents each nested row by its depth without narrowing the controls row", () => {
    mockMusicManager.tracks.set([
      { id: "outer", name: "Outer", clips: [] },
      { id: "inner", name: "Inner", clips: [], parentId: "outer" },
      { id: "leaf", name: "Leaf", clips: [], parentId: "inner" },
      { id: "deep", name: "Deep", clips: [], parentId: "leaf" },
    ] as any);
    fixture.detectChanges();

    const headers: HTMLElement[] = Array.from(
      fixture.nativeElement.querySelectorAll(".track-header"),
    );
    const nameRow = (row: HTMLElement) =>
      row.querySelector(".track-top") as HTMLElement;
    const controlsRow = (row: HTMLElement) =>
      row.querySelector(".track-controls") as HTMLElement | null;
    const indentOf = (row: HTMLElement) =>
      parseFloat(nameRow(row).style.marginLeft || "0");

    expect(headers.map((row) => row.getAttribute("data-depth"))).toEqual([
      "0",
      "1",
      "2",
      "2",
    ]);
    expect(headers.map(indentOf)).toEqual([0, 10, 20, 20]);
    // Only the name line moves: the M/S/copy/delete row keeps the full column
    // width, so its four 32px targets and the caret's 44px box are untouched.
    expect(
      headers.map((row) => parseFloat(controlsRow(row)?.style.marginLeft || "0")),
    ).toEqual([0, 0, 0, 0]);
  });
});
