import { ComponentFixture, TestBed } from "@angular/core/testing";
import { signal } from "@angular/core";

import { SessionViewComponent } from "./session-view.component";
import { AudioSessionService } from "../audio-session.service";
import { MusicManagerService } from "../../services/music-manager.service";
import { HapticService } from "../../services/haptic.service";
import { SnackbarService } from "../../services/snackbar.service";
import { MidiClockSyncService } from "../midi-clock-sync.service";
import { LinkPhaseService } from "../link-phase.service";

/**
 * Session View is a projection now: every scene and clip in the grid has to
 * come from the real channels/patterns and every launch has to go through the
 * manager. These tests pin that (and the absence of a local mock store).
 */
describe("SessionViewComponent", () => {
  let component: SessionViewComponent;
  let fixture: ComponentFixture<SessionViewComponent>;

  const isPlaying = signal(false);
  const isRecording = signal(false);
  const togglePlay = jest.fn(() => isPlaying.update((v) => !v));
  const scenePlaybackActive = signal(false);
  const activeSceneColumn = signal<number | null>(null);
  const sceneFollowEnabled = signal(false);
  const sceneFollowBars = signal(4);
  const sceneFollowRules = signal<Record<string, any>>({});
  const selectedTrackId = signal<string | null>(null);
  const tempo = signal(120);
  /** Base meter the mocked engine reports; 4/4 unless a test overrides it. */
  const meter = signal({ beats: 4, unit: 4 });
  /** Meter changes, mirroring the engine's meter map. */
  const meterMap = signal<Array<{ step: number; beats: number; unit: number }>>(
    [],
  );
  const visualStep = signal(0);
  const stepsFor = (signature: { beats: number; unit: number }) =>
    Math.max(1, Math.round(signature.beats)) *
    Math.max(1, Math.round(16 / Math.max(1, Math.round(signature.unit))));
  const meterAtStep = (step: number) => {
    let found = meter();
    for (const marker of meterMap()) {
      if (marker.step <= step) found = marker;
      else break;
    }
    return found;
  };
  const stepsPerBarAt = (step: number) => stepsFor(meterAtStep(step));
  const stepAtBar = (bar: number) => {
    let step = 0;
    for (let index = 0; index < Math.max(0, Math.round(bar)); index++) {
      step += stepsPerBarAt(step);
    }
    return step;
  };
  const barAtStep = (step: number) => {
    let bar = 0;
    let start = 0;
    while (start + stepsPerBarAt(start) <= step) {
      start += stepsPerBarAt(start);
      bar++;
    }
    return bar;
  };

  const tracks = signal<any[]>([
    {
      id: "t1",
      name: "Keys",
      type: "midi",
      color: "#2ba09c",
      muted: false,
      notes: [],
      steps: Array.from({ length: 16 }, (_, i) => i % 4 === 0),
      clips: [],
      activePatternSlotId: "slot-a",
      patternSlots: [
        { id: "slot-a", name: "Verse Keys", activeVersionId: "v1", versions: [] },
        {
          id: "slot-b",
          name: "Chorus Keys",
          activeVersionId: "v2",
          versions: [
            {
              id: "v2",
              name: "captured",
              steps: Array.from({ length: 16 }, () => true),
              notes: [],
            },
          ],
        },
      ],
    },
    {
      id: "t2",
      name: "Bass",
      type: "midi",
      color: "#8b5cf6",
      muted: false,
      notes: [],
      steps: Array.from({ length: 16 }, () => false),
      clips: [],
      activePatternSlotId: "slot-c",
      patternSlots: [
        { id: "slot-c", name: "Verse Bass", activeVersionId: "v3", versions: [] },
      ],
    },
    {
      id: "a1",
      name: "Vocal",
      type: "audio",
      color: "#111",
      muted: false,
      notes: [],
      steps: [],
      clips: [],
      patternSlots: [],
    },
  ]);

  const patternSlotHasContent = jest.fn(
    (track: any, slot: any) =>
      track.activePatternSlotId === slot.id
        ? (track.steps ?? []).some(Boolean)
        : (slot.versions?.at(-1)?.steps ?? []).some(Boolean),
  );

  const launchSceneColumn = jest.fn((column: number) => {
    let switched = 0;
    tracks.update((list) =>
      list.map((track) => {
        if (track.type === "audio") return track;
        const slot = track.patternSlots?.[column];
        if (!slot || !patternSlotHasContent(track, slot)) return track;
        switched++;
        return { ...track, activePatternSlotId: slot.id };
      }),
    );
    if (switched > 0) {
      scenePlaybackActive.set(true);
      activeSceneColumn.set(column);
    }
    return switched;
  });

  const launchClipPattern = jest.fn((trackId: string, slotId: string) => {
    tracks.update((list) =>
      list.map((track) =>
        track.id === trackId ? { ...track, activePatternSlotId: slotId } : track,
      ),
    );
    scenePlaybackActive.set(true);
    return true;
  });

  const stopScenePlayback = jest.fn(() => {
    scenePlaybackActive.set(false);
    activeSceneColumn.set(null);
  });
  const backToArrangement = jest.fn(() => stopScenePlayback());

  const createPatternSlot = jest.fn((trackId: string, name?: string) => {
    const id = `slot-new-${trackId}`;
    tracks.update((list) =>
      list.map((track) =>
        track.id === trackId
          ? {
              ...track,
              activePatternSlotId: id,
              patternSlots: [
                ...(track.patternSlots ?? []),
                {
                  id,
                  name: name ?? "Pattern new",
                  activeVersionId: "v-new",
                  versions: [],
                },
              ],
            }
          : track,
      ),
    );
    return id;
  });
  const renamePatternSlot = jest.fn(
    (trackId: string, slotId: string, name: string) => {
      tracks.update((list) =>
        list.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patternSlots: track.patternSlots.map((slot: any) =>
                  slot.id === slotId ? { ...slot, name } : slot,
                ),
              }
            : track,
        ),
      );
      return true;
    },
  );
  const setPatternSlotLaunchQuantize = jest.fn(
    (trackId: string, slotId: string, value: any) => {
      tracks.update((list) =>
        list.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patternSlots: (track.patternSlots ?? []).map((slot: any) =>
                  slot.id === slotId ? { ...slot, launchQuantize: value } : slot,
                ),
              }
            : track,
        ),
      );
      return true;
    },
  );
  const setPatternSlotLoopBars = jest.fn(
    (trackId: string, slotId: string, value: number | null) => {
      tracks.update((list) =>
        list.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patternSlots: (track.patternSlots ?? []).map((slot: any) =>
                  slot.id === slotId ? { ...slot, loopBars: value } : slot,
                ),
              }
            : track,
        ),
      );
      return true;
    },
  );
  const setPatternSlotLaunchMode = jest.fn(
    (trackId: string, slotId: string, value: any) => {
      tracks.update((list) =>
        list.map((track) =>
          track.id === trackId
            ? {
                ...track,
                patternSlots: (track.patternSlots ?? []).map((slot: any) =>
                  slot.id === slotId ? { ...slot, launchMode: value } : slot,
                ),
              }
            : track,
        ),
      );
      return true;
    },
  );
  const patternSlotLaunchMode = jest.fn((track: any, slotId: string) => {
    const mode = track.patternSlots?.find((slot: any) => slot.id === slotId)
      ?.launchMode;
    return mode === "trigger" || mode === "toggle" ? mode : "repeat";
  });
  const liveStoppedSlots = signal<Record<string, string>>({});
  const stopClipPattern = jest.fn((trackId: string, slotId: string) => {
    liveStoppedSlots.update((stopped) => ({ ...stopped, [trackId]: slotId }));
    return true;
  });
  const isClipLaunchStopped = jest.fn(
    (trackId: string, slotId: string) =>
      liveStoppedSlots()[trackId] === slotId,
  );
  const sceneTempoOverrides = signal<Record<string, number>>({});
  const sceneBaseTempo = signal(120);
  const sceneTempoOverride = jest.fn(
    (column: number) => sceneTempoOverrides()[String(column)] ?? null,
  );
  const setSceneTempoOverride = jest.fn(
    (column: number, bpm: number | null) => {
      const next = { ...sceneTempoOverrides() };
      if (bpm === null) {
        delete next[String(column)];
        sceneTempoOverrides.set(next);
        return null;
      }
      const saved = Math.min(300, Math.max(20, Math.round(bpm * 10) / 10));
      next[String(column)] = saved;
      sceneTempoOverrides.set(next);
      return saved;
    },
  );
  const pruneSceneTempoOverrides = jest.fn(() => sceneTempoOverrides());
  const duplicatePatternSlot = jest.fn(() => "slot-copy");
  const deletePatternSlot = jest.fn(() => null);
  const pruneSceneFollowRules = jest.fn();
  const toggleMute = jest.fn((id: string) =>
    tracks.update((list) =>
      list.map((track) =>
        track.id === id ? { ...track, muted: !track.muted } : track,
      ),
    ),
  );

  const launchQuantize = signal<"none" | "1bar" | "2bar" | "4bar">("none");

  const clockWaiters: Array<{
    bars: number;
    run: () => void;
    cancel: () => void;
    off: jest.Mock;
  }> = [];
  const mockMidiClock = {
    enabled: signal(false),
    status: signal<"off" | "waiting" | "locked" | "unsupported">("off"),
    pulseCount: signal(0),
    waitForBar: jest.fn((bars: number, run: () => void, cancel: () => void) => {
      const waiter = { bars, run, cancel, off: jest.fn() };
      clockWaiters.push(waiter);
      return () => {
        const index = clockWaiters.indexOf(waiter);
        if (index >= 0) clockWaiters.splice(index, 1);
      };
    }),
  };

  const linkWaiters: Array<{
    bars: number;
    run: () => void;
    cancel: () => void;
  }> = [];
  const mockLinkPhase = {
    enabled: signal(false),
    status: signal<"off" | "offline" | "waiting" | "synced">("off"),
    quantum: signal(4),
    bpm: signal(120),
    waitForBar: jest.fn((bars: number, run: () => void, cancel: () => void) => {
      const waiter = { bars, run, cancel };
      linkWaiters.push(waiter);
      return () => {
        const index = linkWaiters.indexOf(waiter);
        if (index >= 0) linkWaiters.splice(index, 1);
      };
    }),
  };

  const mockMusicManager = {
    tracks,
    launchQuantize,
    setLaunchQuantize: jest.fn((value: any) => {
      launchQuantize.set(value);
      return value;
    }),
    selectedTrackId,
    scenePlaybackActive,
    activeSceneColumn,
    sceneFollowEnabled,
    sceneFollowBars,
    sceneFollowRules,
    sceneTempoOverrides,
    sceneBaseTempo,
    sceneTempoOverride,
    setSceneTempoOverride,
    pruneSceneTempoOverrides,
    setSceneFollowEnabled: jest.fn((enabled: boolean) => {
      sceneFollowEnabled.set(!!enabled);
      return sceneFollowEnabled();
    }),
    setSceneFollowBars: jest.fn((bars: number) => {
      const next = Math.min(32, Math.max(1, Math.floor(Number(bars) || 1)));
      sceneFollowBars.set(next);
      return next;
    }),
    sceneFollowRule: jest.fn((column: number) => {
      const rule = sceneFollowRules()[String(column)];
      return rule ? { ...rule } : null;
    }),
    setSceneFollowRule: jest.fn((column: number, rule: any) => {
      const next = { ...sceneFollowRules() };
      if (!rule) {
        delete next[String(column)];
        sceneFollowRules.set(next);
        return null;
      }
      const saved =
        rule.mode === "advance"
          ? {
              mode: "advance",
              bars: Math.min(
                32,
                Math.max(1, Math.floor(Number(rule.bars) || sceneFollowBars())),
              ),
            }
          : { mode: "loop" as const };
      next[String(column)] = saved;
      sceneFollowRules.set(next);
      return saved;
    }),
    sceneColumnCount: () =>
      tracks()
        .filter((track) => track.type !== "audio")
        .reduce(
          (widest: number, track: any) =>
            Math.max(widest, track.patternSlots?.length ?? 0),
          0,
        ),
    patternSlotHasContent,
    launchSceneColumn,
    launchClipPattern,
    stopScenePlayback,
    backToArrangement,
    createPatternSlot,
    renamePatternSlot,
    duplicatePatternSlot,
    deletePatternSlot,
    pruneSceneFollowRules,
    setPatternSlotLaunchQuantize,
    setPatternSlotLoopBars,
    setPatternSlotLaunchMode,
    patternSlotLaunchMode,
    stopClipPattern,
    isClipLaunchStopped,
    toggleMute,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    localStorage.clear();
    launchQuantize.set("none");
    isPlaying.set(false);
    isRecording.set(false);
    scenePlaybackActive.set(false);
    activeSceneColumn.set(null);
    sceneFollowEnabled.set(false);
    sceneFollowBars.set(4);
    sceneFollowRules.set({});
    sceneTempoOverrides.set({});
    sceneBaseTempo.set(120);
    liveStoppedSlots.set({});
    tempo.set(120);
    meter.set({ beats: 4, unit: 4 });
    meterMap.set([]);
    visualStep.set(0);
    tracks.set([
      {
        id: "t1",
        name: "Keys",
        type: "midi",
        color: "#2ba09c",
        muted: false,
        notes: [],
        steps: Array.from({ length: 16 }, (_, i) => i % 4 === 0),
        clips: [],
        activePatternSlotId: "slot-a",
        patternSlots: [
          { id: "slot-a", name: "Verse Keys", activeVersionId: "v1", versions: [] },
          {
            id: "slot-b",
            name: "Chorus Keys",
            activeVersionId: "v2",
            versions: [
              {
                id: "v2",
                name: "captured",
                steps: Array.from({ length: 16 }, () => true),
                notes: [],
              },
            ],
          },
        ],
      },
      {
        id: "t2",
        name: "Bass",
        type: "midi",
        color: "#8b5cf6",
        muted: false,
        notes: [],
        steps: Array.from({ length: 16 }, () => false),
        clips: [],
        activePatternSlotId: "slot-c",
        patternSlots: [
          { id: "slot-c", name: "Verse Bass", activeVersionId: "v3", versions: [] },
        ],
      },
      {
        id: "a1",
        name: "Vocal",
        type: "audio",
        color: "#111",
        muted: false,
        notes: [],
        steps: [],
        clips: [],
        patternSlots: [],
      },
    ]);

    await TestBed.configureTestingModule({
      imports: [SessionViewComponent],
      providers: [
        {
          provide: AudioSessionService,
          useValue: {
            isPlaying,
            isRecording,
            togglePlay,
            engine: {
              tempo,
              visualStep,
              stepsPerBarAt,
              barAtStep,
              stepAtBar,
            },
          },
        },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: MidiClockSyncService, useValue: mockMidiClock },
        { provide: LinkPhaseService, useValue: mockLinkPhase },
        { provide: HapticService, useValue: { light: jest.fn(), medium: jest.fn() } },
        {
          provide: SnackbarService,
          useValue: {
            info: jest.fn(),
            success: jest.fn(),
            warning: jest.fn(),
            error: jest.fn(),
          },
        },
      ],
    }).compileComponents();

    clockWaiters.length = 0;
    mockMidiClock.enabled.set(false);
    mockMidiClock.status.set("off");
    mockMidiClock.waitForBar.mockClear();
    linkWaiters.length = 0;
    mockLinkPhase.enabled.set(false);
    mockLinkPhase.status.set("off");
    mockLinkPhase.waitForBar.mockClear();

    fixture = TestBed.createComponent(SessionViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("projects scenes from the real pattern columns", () => {
    // Widest channel has two patterns → two scenes; names come from the slots.
    expect(component.scenes().map((scene) => scene.name)).toEqual([
      "Verse Keys",
      "Chorus Keys",
    ]);
    expect(component.scenes()[0].index).toBe(0);
  });

  it("projects clips from channels × patterns and excludes audio channels", () => {
    const clips = component.clips();
    expect(clips.map((clip) => clip.id)).toEqual([
      "t1@slot-a",
      "t1@slot-b",
      "t2@slot-c",
    ]);
    expect(clips.find((clip) => clip.slotId === "slot-b")?.hasContent).toBe(true);
    expect(component.getClipsForScene("scene-0")).toHaveLength(2);
    expect(component.getClipsForScene("scene-1")).toHaveLength(1);
    expect(component.tracks().map((track) => track.id)).toEqual(["t1", "t2"]);
  });

  it("launches a scene through the manager and starts the transport", () => {
    component.launchScene(component.scenes()[1]);

    expect(launchSceneColumn).toHaveBeenCalledWith(1);
    expect(togglePlay).toHaveBeenCalledTimes(1);
    expect(component.isSceneActive(component.scenes()[1])).toBe(true);
    expect(component.sceneStateLabel(component.scenes()[1])).toBe("Playing");
  });

  it("does not restart a running transport and stops a launched scene", () => {
    isPlaying.set(true);
    component.launchScene(component.scenes()[1]);
    expect(togglePlay).not.toHaveBeenCalled();

    component.launchScene(component.scenes()[1]); // same scene = stop
    expect(stopScenePlayback).toHaveBeenCalled();
  });

  it("launches a single clip through the manager", () => {
    const clip = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    component.triggerClip(clip);
    expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");
    expect(togglePlay).toHaveBeenCalledTimes(1);
  });

  it("queues a cell launch on the grid quantization boundary", () => {
    jest.useFakeTimers();
    try {
      isPlaying.set(true);
      component.setLaunchQuantize("1bar");
      const clip = component
        .clips()
        .find((candidate) => candidate.slotId === "slot-b")!;

      component.triggerClip(clip);
      expect(launchClipPattern).not.toHaveBeenCalled();
      expect(component.isCellQueued(clip)).toBe(true);

      jest.advanceTimersByTime(2000);
      expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");
      expect(component.isCellQueued(clip)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("queues the next bar by the project meter, not a fixed 4/4 bar", () => {
    jest.useFakeTimers();
    try {
      isPlaying.set(true);
      // 3/4: a bar is 12 steps (1.5 s at 120 BPM), not 16 (2 s).
      meter.set({ beats: 3, unit: 4 });
      visualStep.set(6); // half-way through the first bar
      component.setLaunchQuantize("1bar");
      const clip = component
        .clips()
        .find((candidate) => candidate.slotId === "slot-b")!;

      component.triggerClip(clip);
      expect(component.isCellQueued(clip)).toBe(true);

      // 4/4 would wait 10 steps (1.25 s); 3/4 waits 6 (0.75 s).
      jest.advanceTimersByTime(800);
      expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");

      jest.advanceTimersByTime(1000);
      expect(launchClipPattern).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("queues across a mid-song meter change from the meter map", () => {
    jest.useFakeTimers();
    try {
      isPlaying.set(true);
      // Two 4/4 bars, then 3/4 from step 32; step 36 is inside bar 3.
      meterMap.set([
        { step: 0, beats: 4, unit: 4 },
        { step: 32, beats: 3, unit: 4 },
      ]);
      visualStep.set(36);
      component.setLaunchQuantize("1bar");
      const clip = component
        .clips()
        .find((candidate) => candidate.slotId === "slot-b")!;

      component.triggerClip(clip);
      expect(component.isCellQueued(clip)).toBe(true);

      // The next bar starts at step 44: 8 steps = 1.0 s. A fixed 16-step
      // reading would have waited for step 48 (1.5 s).
      jest.advanceTimersByTime(1000);
      expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");

      jest.advanceTimersByTime(700);
      expect(launchClipPattern).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("queues scene and clip launches on the external MIDI clock bar", () => {
    isPlaying.set(true);
    mockMidiClock.enabled.set(true);
    mockMidiClock.status.set("locked");
    component.setLaunchQuantize("1bar");
    const scene = component.scenes()[1];

    component.launchScene(scene);
    expect(launchSceneColumn).not.toHaveBeenCalled();
    expect(component.isSceneQueued(scene)).toBe(true);
    expect(mockMidiClock.waitForBar).toHaveBeenCalledWith(
      1,
      expect.any(Function),
      expect.any(Function),
    );
    expect(component.nextLaunchBoundaryLabel()).toContain("external clock");
    expect(component.externalClockLocked()).toBe(true);

    clockWaiters.shift()!.run();
    expect(launchSceneColumn).toHaveBeenCalledWith(1);
    expect(component.isSceneQueued(scene)).toBe(false);

    const clip = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    component.triggerClip(clip);
    expect(launchClipPattern).not.toHaveBeenCalled();
    expect(component.isCellQueued(clip)).toBe(true);
    clockWaiters.shift()!.run();
    expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");
  });

  it("clears a queued launch when the external clock stops", () => {
    isPlaying.set(true);
    mockMidiClock.enabled.set(true);
    mockMidiClock.status.set("locked");
    component.setLaunchQuantize("2bar");
    const scene = component.scenes()[1];

    component.launchScene(scene);
    expect(mockMidiClock.waitForBar).toHaveBeenCalledWith(
      2,
      expect.any(Function),
      expect.any(Function),
    );
    expect(component.isSceneQueued(scene)).toBe(true);

    clockWaiters.shift()!.cancel();
    expect(component.isSceneQueued(scene)).toBe(false);
    expect(launchSceneColumn).not.toHaveBeenCalled();
  });

  it("queues scene and clip launches on the Link-style phase grid", () => {
    isPlaying.set(true);
    mockLinkPhase.enabled.set(true);
    mockLinkPhase.status.set("synced");
    component.setLaunchQuantize("1bar");
    const scene = component.scenes()[1];

    component.launchScene(scene);
    expect(launchSceneColumn).not.toHaveBeenCalled();
    expect(component.isSceneQueued(scene)).toBe(true);
    expect(mockLinkPhase.waitForBar).toHaveBeenCalledWith(
      1,
      expect.any(Function),
      expect.any(Function),
    );
    expect(component.nextLaunchBoundaryLabel()).toContain("Link grid");
    expect(component.linkGridLocked()).toBe(true);

    linkWaiters.shift()!.run();
    expect(launchSceneColumn).toHaveBeenCalledWith(1);
    expect(component.isSceneQueued(scene)).toBe(false);

    const clip = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    component.triggerClip(clip);
    expect(launchClipPattern).not.toHaveBeenCalled();
    expect(component.isCellQueued(clip)).toBe(true);
    linkWaiters.shift()!.run();
    expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");
  });

  it("clears a queued launch when the Link grid turns off", () => {
    isPlaying.set(true);
    mockLinkPhase.enabled.set(true);
    mockLinkPhase.status.set("synced");
    component.setLaunchQuantize("2bar");
    const scene = component.scenes()[1];

    component.launchScene(scene);
    expect(component.isSceneQueued(scene)).toBe(true);
    linkWaiters.shift()!.cancel();
    expect(component.isSceneQueued(scene)).toBe(false);
    expect(launchSceneColumn).not.toHaveBeenCalled();
  });

  it("lets a cell override the grid with immediate launch", () => {
    isPlaying.set(true);
    component.setLaunchQuantize("1bar");
    const clip = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;

    component.setCellQuantize(clip, "none");
    // The override is stored on the pattern slot, not in a side table, so a
    // project save and the undo stack both carry it.
    const updated = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    expect(updated.launchQuantize).toBe("none");
    expect(component.cellQuantizeSetting(updated)).toBe("none");
    expect(component.cellQuantizeLabel(updated)).toBe("Q OFF");

    component.triggerClip(updated);
    expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");
    expect(setPatternSlotLaunchQuantize).toHaveBeenCalledWith(
      "t1",
      "slot-b",
      "none",
    );

    // Global clears the override instead of storing a second default.
    component.setCellQuantize(updated, "global");
    expect(setPatternSlotLaunchQuantize).toHaveBeenLastCalledWith(
      "t1",
      "slot-b",
      null,
    );
    expect(
      component
        .clips()
        .find((candidate) => candidate.slotId === "slot-b")?.launchQuantize,
    ).toBeNull();
  });

  it("stores per-cell loop length on the pattern slot and shows it on the cell", () => {
    const clip = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;

    component.setCellLoopBars(clip, 2);
    expect(setPatternSlotLoopBars).toHaveBeenCalledWith("t1", "slot-b", 2);
    const updated = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    expect(updated.loopBars).toBe(2);
    expect(component.cellLoopSetting(updated)).toBe(2);
    expect(component.cellLoopLabel(updated)).toBe("2 bars");
    expect(component.cellQuantizeBadge(updated)).toContain("↻2B");

    component.setCellLoopBars(updated, null);
    expect(setPatternSlotLoopBars).toHaveBeenLastCalledWith(
      "t1",
      "slot-b",
      null,
    );
    const cleared = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    expect(cleared.loopBars).toBeNull();
    expect(component.cellLoopLabel(cleared)).toBe("Full pattern");
  });

  it("creates a pattern when an empty cell is launched", () => {
    const scene = component.scenes()[1];
    const missing = {
      id: "t2@none",
      trackId: "t2",
      sceneId: scene.id,
      sceneIndex: scene.index,
      name: "",
      isPlaying: false,
      color: "#fff",
      hasContent: false,
      slotId: null,
    };
    component.triggerClip(missing);
    expect(createPatternSlot).toHaveBeenCalledWith("t2", scene.name);
    expect(launchClipPattern).not.toHaveBeenCalled();
  });

  it("stops the session and returns to the arrangement", () => {
    component.launchScene(component.scenes()[0]);
    component.stopAll();
    expect(stopScenePlayback).toHaveBeenCalled();
    expect(isPlaying()).toBe(false);

    component.backToSong();
    expect(backToArrangement).toHaveBeenCalled();
  });

  it("arms follow actions and clamps the bar count", () => {
    component.toggleFollow();
    expect(sceneFollowEnabled()).toBe(true);
    component.setFollowBars(1);
    expect(sceneFollowBars()).toBe(5);
    component.setFollowBars(-99);
    expect(sceneFollowBars()).toBe(1);
    component.setFollowBars(99);
    expect(sceneFollowBars()).toBe(32);
  });

  it("sets a scene to loop, advance on its own bars, or inherit", () => {
    const scene = component.scenes()[0];

    component.setSceneRule(scene, "loop");
    expect(sceneFollowRules()).toEqual({ "0": { mode: "loop" } });
    expect(component.scenes()[0].followLabel).toBe("LOOP");
    expect(component.sceneRuleMode(component.scenes()[0])).toBe("loop");

    component.setSceneRule(scene, "advance");
    expect(component.sceneRuleMode(component.scenes()[0])).toBe("advance");
    expect(component.sceneRuleBars(component.scenes()[0])).toBe(4);
    expect(component.scenes()[0].followLabel).toBe("4B");

    component.adjustSceneRuleBars(component.scenes()[0], 2);
    expect(sceneFollowRules()[0]).toEqual({ mode: "advance", bars: 6 });
    expect(component.scenes()[0].followLabel).toBe("6B");

    component.setSceneRule(component.scenes()[0], "inherit");
    expect(sceneFollowRules()).toEqual({});
    expect(component.scenes()[0].followLabel).toBe("");
    expect(component.sceneRuleMode(component.scenes()[0])).toBe("inherit");
  });

  it("surfaces the launched scene's rule so a loop is never a surprise", () => {
    component.setSceneRule(component.scenes()[1], "loop");
    expect(component.activeSceneRule()).toBeNull();

    activeSceneColumn.set(1);
    scenePlaybackActive.set(true);

    expect(component.activeSceneRule()?.followLabel).toBe("LOOP");
    component.openActiveSceneActions();
    expect(component.sceneActionSceneId()).toBe(component.scenes()[1].id);
  });

  it("stores and shows per-scene tempo overrides", () => {
    const scene = component.scenes()[1];
    expect(scene.tempoOverride).toBeNull();
    expect(scene.tempoLabel).toBe("");

    component.adjustSceneTempo(scene, 20);
    expect(setSceneTempoOverride).toHaveBeenCalledWith(1, 140);
    expect(component.scenes()[1].tempoOverride).toBe(140);
    expect(component.scenes()[1].tempoLabel).toBe("140 BPM");

    component.launchScene(component.scenes()[1]);
    expect(component.activeSceneTempo()?.tempoOverride).toBe(140);

    component.clearSceneTempo(component.scenes()[1]);
    expect(sceneTempoOverrides()).toEqual({});
    expect(component.scenes()[1].tempoOverride).toBeNull();
    expect(component.activeSceneTempo()).toBeNull();

    component.toggleSceneTempo(component.scenes()[1]);
    expect(component.scenes()[1].tempoOverride).toBe(120);
    component.toggleSceneTempo(component.scenes()[1]);
    expect(component.scenes()[1].tempoOverride).toBeNull();
  });

  it("stores per-clip launch mode and toggle stops the playing channel", () => {
    isPlaying.set(true);
    scenePlaybackActive.set(true);
    activeSceneColumn.set(1);
    const clip = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    expect(clip.launchMode).toBe("repeat");
    expect(component.triggerLabelFor("t1", "scene-1")).toBe(
      "Chorus Keys is playing",
    );

    component.setCellLaunchMode(clip, "toggle");
    const toggled = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    expect(setPatternSlotLaunchMode).toHaveBeenCalledWith(
      "t1",
      "slot-b",
      "toggle",
    );
    expect(toggled.launchMode).toBe("toggle");
    expect(component.cellQuantizeBadge(toggled)).toContain("TGL");
    expect(component.triggerLabelFor("t1", "scene-1")).toBe(
      "Stop Chorus Keys",
    );

    component.triggerClip(toggled);
    expect(stopClipPattern).toHaveBeenCalledWith("t1", "slot-b");
    expect(launchClipPattern).not.toHaveBeenCalled();
    expect(
      component.clips().find((candidate) => candidate.slotId === "slot-b")
        ?.isPlaying,
    ).toBe(false);

    const retrigger = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    component.setCellLaunchMode(retrigger, "trigger");
    const triggered = component
      .clips()
      .find((candidate) => candidate.slotId === "slot-b")!;
    expect(component.cellQuantizeBadge(triggered)).toContain("1×");
    component.triggerClip(triggered);
    expect(launchClipPattern).toHaveBeenCalledWith("t1", "slot-b");
  });

  it("renames a scene across every channel that owns it", () => {
    component.openSceneActions(component.scenes()[0]);
    component.sceneNameInput.set("Intro");
    component.renameSelectedScene();

    expect(renamePatternSlot).toHaveBeenCalledWith("t1", "slot-a", "Intro");
    expect(renamePatternSlot).toHaveBeenCalledWith("t2", "slot-c", "Intro");
    expect(component.sceneActionSceneId()).toBeNull();
  });

  it("adds a scene by adding a pattern to every pattern channel", () => {
    component.addScene();
    expect(createPatternSlot).toHaveBeenCalledTimes(2);
    expect(createPatternSlot).toHaveBeenCalledWith("t1", "Scene 3");
  });

  it("mutes a real channel", () => {
    component.toggleMute(component.tracks()[0], new MouseEvent("click"));
    expect(toggleMute).toHaveBeenCalledWith("t1");
  });

  it("copies a scene's follow rule onto its duplicate", () => {
    component.setSceneRule(component.scenes()[0], "loop");
    component.openSceneActions(component.scenes()[0]);
    component.duplicateSelectedScene();

    // The copy is the last scene column the manager reports.
    expect(sceneFollowRules()[1]).toEqual({ mode: "loop" });
    expect(component.scenes()[1].followLabel).toBe("LOOP");
  });

  it("prunes rules for a deleted scene", () => {
    component.openSceneActions(component.scenes()[0]);
    component.deleteSelectedScene();

    expect(pruneSceneFollowRules).toHaveBeenCalled();
  });

  it("renders the grid from the real channels", () => {
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll(".sv-row").length).toBe(3); // header + 2 channels
    expect(host.querySelectorAll(".sv-scene-launch").length).toBe(2);
    expect(host.querySelectorAll(".sv-cell").length).toBe(4); // 2 channels × 2 scenes
    expect(host.textContent).toContain("Keys");
    expect(host.textContent).not.toContain("Vocal"); // audio channels have no grid
  });
});
