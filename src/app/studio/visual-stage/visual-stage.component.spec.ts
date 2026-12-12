import { signal, type WritableSignal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MusicManagerService } from "../../services/music-manager.service";
import {
  CharacterLibraryService,
  type SavedCharacterModel,
} from "./character-library.service";
import { DEFAULT_AVATAR_DESIGN } from "./avatar-design";
import { AvatarDesignService } from "./avatar-design.service";
import {
  STAGE_INTERPOLATION_SECONDS,
  defaultStagePose,
} from "./stage-motion";
import { StageRoomService } from "./stage-room.service";
import { StageVoiceService } from "./stage-voice.service";
import { StageSessionRecorderService } from "./stage-session-recorder.service";
import { VisualStageComponent } from "./visual-stage.component";

describe("VisualStageComponent", () => {
  let component: VisualStageComponent;
  let fixture: ComponentFixture<VisualStageComponent>;
  let library: {
    models: WritableSignal<SavedCharacterModel[]>;
    available: WritableSignal<boolean>;
    refresh: jest.Mock;
    save: jest.Mock;
    load: jest.Mock;
    remove: jest.Mock;
  };
  const engine = {
    tempo: signal(128),
    isPlaying: signal(false),
    masterAnalyser: null,
  };
  const avatarDesign = {
    design: signal(DEFAULT_AVATAR_DESIGN),
    update: jest.fn(),
    applyPreset: jest.fn(),
    reset: jest.fn(),
    serialize: () => DEFAULT_AVATAR_DESIGN,
  };
  const room = {
    joined: signal(false),
    roomId: signal(""),
    artists: signal([]),
    hosting: signal(false),
    nowPlayingTitle: signal("LIVE SET"),
    status: signal(""),
    messages: signal([]),
    peerCount: signal(0),
    broadcast: signal(null),
    join: jest.fn(),
    leave: jest.fn(),
    setLocalPose: jest.fn(),
    toggleHosting: jest.fn(),
    setNowPlayingTitle: jest.fn(),
    sendChat: jest.fn(),
    setMood: jest.fn(),
    shareGesture: jest.fn(),
    role: signal("performer"),
    audience: signal(false),
    roomState: signal(null),
    locked: signal(false),
    isHost: signal(false),
    muted: signal(false),
    rooms: signal([]),
    recentRooms: signal([]),
    stats: signal({ rttMs: null, received: 0, applied: 0, dropped: 0 }),
    beat: signal({ bpm: 120, phase: 0, synced: false }),
    announcement: signal({ text: "", at: 0 }),
    reconnecting: signal(false),
    inviteLink: signal(""),
    visibleMessages: signal([]),
    isBlocked: jest.fn(() => false),
    resumeLastRoom: jest.fn(() => false),
    refreshRooms: jest.fn(),
    setAudience: jest.fn(),
    setLocked: jest.fn(),
    setMuted: jest.fn(),
    removeArtist: jest.fn(),
    copyInviteLink: jest.fn().mockResolvedValue(false),
    beatPosition: jest.fn(() => 0),
  };
  const voice = {
    enabled: signal(false),
    busy: signal(false),
    peers: signal(0),
    muted: signal(false),
    error: signal(""),
    enable: jest.fn().mockResolvedValue(undefined),
    disable: jest.fn(),
    toggleMute: jest.fn(),
  };
  const recorder = {
    recording: signal(false),
    replayRunning: signal(false),
    frameCount: signal(0),
    hasRecording: signal(false),
    replayMessage: signal(""),
    replayMessages: signal([]),
    start: jest.fn(),
    stop: jest.fn(),
    exportRecording: jest.fn(),
    beginReplay: jest.fn(),
    endReplay: jest.fn(),
    replayNow: jest.fn(() => 0),
    poseAt: jest.fn(() => null),
  };

  beforeEach(async () => {
    library = {
      models: signal<SavedCharacterModel[]>([]),
      available: signal(true),
      refresh: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(null),
      load: jest.fn().mockResolvedValue(null),
      remove: jest.fn().mockResolvedValue(undefined),
    };

    await TestBed.configureTestingModule({
      imports: [VisualStageComponent],
      providers: [
        {
          provide: MusicManagerService,
          useValue: { engine },
        },
        {
          provide: CharacterLibraryService,
          useValue: library,
        },
        { provide: AvatarDesignService, useValue: avatarDesign },
        { provide: StageRoomService, useValue: room },
        { provide: StageVoiceService, useValue: voice },
        { provide: StageSessionRecorderService, useValue: recorder },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(VisualStageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it("keeps the HUD usable and explains when WebGL is unavailable", async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(component.ready()).toBe(false);
    expect(component.fallbackReason()).toContain("WebGL");
    expect(fixture.nativeElement.querySelector("canvas")).toBeTruthy();
  });

  it("cycles the stage look and triggers a full-body move", () => {
    component.cycleMood();
    expect(component.mood()).toBe("hype");
    expect(component.lastGesture()).toBe("jump");

    component.cyclePalette();
    expect(component.palette()).toBe("violet");

    component.toggleParticles();
    expect(component.particlesOn()).toBe(false);

    component.triggerMove("spin");
    expect(component.lastGesture()).toBe("spin");
    expect(component.gestureLabel()).toBe("Spinning");
  });

  it("resizes the drawing buffer when the canvas box changes", () => {
    const stage = component as unknown as {
      surfaceRef: { nativeElement: HTMLCanvasElement };
      renderer: { setSize: jest.Mock };
      camera: { aspect: number; updateProjectionMatrix: jest.Mock };
      refitStageToViewport: jest.Mock;
      lastCanvasWidth: number;
      lastCanvasHeight: number;
      ensureCanvasSize: () => void;
    };
    const canvas = stage.surfaceRef.nativeElement;
    stage.renderer = {
      setSize: jest.fn(),
      dispose: jest.fn(),
      forceContextLoss: jest.fn(),
    };
    stage.camera = { aspect: 1, updateProjectionMatrix: jest.fn() };
    stage.refitStageToViewport = jest.fn();
    stage.lastCanvasWidth = 0;
    stage.lastCanvasHeight = 0;

    Object.defineProperty(canvas, "clientWidth", {
      configurable: true,
      value: 300,
    });
    Object.defineProperty(canvas, "clientHeight", {
      configurable: true,
      value: 150,
    });
    stage.ensureCanvasSize();
    expect(stage.renderer.setSize).toHaveBeenCalledWith(300, 150, false);

    // A phone rotation or a dialog resize must update the buffer, not leave
    // the 300×150 default that renders a black stage.
    Object.defineProperty(canvas, "clientWidth", {
      configurable: true,
      value: 1440,
    });
    Object.defineProperty(canvas, "clientHeight", {
      configurable: true,
      value: 900,
    });
    stage.ensureCanvasSize();
    expect(stage.renderer.setSize).toHaveBeenLastCalledWith(1440, 900, false);
  });

  it("remembers the stage look settings for the next visit", () => {
    localStorage.removeItem("smuve.stage.view");
    const particles = component.particlesOn();
    const orbit = component.autoOrbit();
    component.cycleMood();
    component.cyclePalette();
    component.toggleParticles();
    component.toggleAutoOrbit();
    TestBed.tick();

    const saved = JSON.parse(
      localStorage.getItem("smuve.stage.view") ?? "{}",
    );
    expect(saved).toEqual({
      mood: component.mood(),
      palette: component.palette(),
      autoOrbit: !orbit,
      particles: !particles,
    });
  });

  it("rejects non-GLB files with guidance before loading", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "performer.gltf", {
      type: "model/gltf+json",
    });

    await component.importCharacter(file);

    expect(component.importedCharacter()).toBe(false);
    expect(component.characterError()).toBe(true);
    expect(component.characterStatus()).toContain(".glb");
  });

  it("rejects an empty GLB and restores the built-in performer state", async () => {
    await component.importCharacter(
      new File([], "empty.glb", { type: "model/gltf-binary" }),
    );
    expect(component.characterError()).toBe(true);
    expect(component.characterStatus()).toContain("empty");

    component.restoreBuiltIn();
    expect(component.importedCharacter()).toBe(false);
    expect(component.characterLoading()).toBe(false);
    expect(component.characterName()).toBe("");
    expect(component.characterStatus()).toBe("BUILT-IN PERFORMER");
  });

  it("highlights a drag target and imports the dropped performer", () => {
    const importSpy = jest
      .spyOn(component, "importCharacter")
      .mockResolvedValue(undefined);
    const dragEvent = (file?: File) =>
      ({
        preventDefault: jest.fn(),
        dataTransfer: {
          types: ["Files"],
          files: file ? [file] : [],
          dropEffect: "none",
        },
      }) as unknown as DragEvent;

    component.onDragEnter(dragEvent());
    expect(component.dragActive()).toBe(true);

    component.onDragLeave(dragEvent());
    expect(component.dragActive()).toBe(false);

    const file = new File([new Uint8Array([1, 2, 3])], "Nova.glb", {
      type: "model/gltf-binary",
    });
    const drop = dragEvent(file);
    component.onDragEnter(drop);
    component.onDrop(drop);

    expect(drop.preventDefault).toHaveBeenCalled();
    expect(component.dragActive()).toBe(false);
    expect(importSpy).toHaveBeenCalledWith(file);
  });

  it("loads a saved performer from the library onto the stage", async () => {
    const model: SavedCharacterModel = {
      id: "abc",
      name: "Nova",
      fileName: "Nova.glb",
      size: 2048,
      clips: 3,
      addedAt: 1,
    };
    const file = new File([new Uint8Array([1, 2, 3])], "Nova.glb", {
      type: "model/gltf-binary",
    });
    library.models.set([model]);
    library.load.mockResolvedValue(file);
    const importSpy = jest
      .spyOn(component, "importCharacter")
      .mockResolvedValue(undefined);

    component.toggleLibrary();
    expect(component.libraryOpen()).toBe(true);
    expect(component.savedCount()).toBe(1);

    await component.useSavedCharacter(model);

    expect(library.load).toHaveBeenCalledWith("abc");
    expect(importSpy).toHaveBeenCalledWith(file);
    expect(component.libraryOpen()).toBe(false);
  });

  it("shows the saved portrait in the library list", () => {
    library.models.set([
      {
        id: "abc",
        name: "Nova",
        fileName: "Nova.glb",
        size: 2048,
        clips: 3,
        addedAt: 1,
        thumbnail: "data:image/webp;base64,AAAA",
      },
    ]);

    component.toggleLibrary();
    fixture.detectChanges();

    const image = fixture.nativeElement.querySelector(
      ".stage-library-thumb",
    ) as HTMLImageElement | null;
    expect(image?.getAttribute("src")).toBe("data:image/webp;base64,AAAA");
  });

  it("removes one saved performer and reports it", async () => {
    await component.removeSavedCharacter({
      id: "abc",
      name: "Nova",
      fileName: "Nova.glb",
      size: 2048,
      clips: 0,
      addedAt: 1,
    });

    expect(library.remove).toHaveBeenCalledWith("abc");
    expect(component.characterStatus()).toContain("Nova");
  });

  it("formats saved model sizes for the library list", () => {
    expect(component.formatSize(512)).toBe("1 KB");
    expect(component.formatSize(2048)).toBe("2 KB");
    expect(component.formatSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });

  it("parks the auto-orbit while the artist walks so holding W cannot curve", () => {
    // The walk direction is camera-relative, so an orbit that keeps turning
    // while a direction is held bends the path into an arc. This pins the
    // rule that walking owns the camera: the orbit resumes on release.
    const stage = component as unknown as {
      camera: { position: { set: jest.Mock }; lookAt: jest.Mock };
      orbit: { azimuth: number };
      smoothOrbit: { azimuth: number };
      reducedMotion: boolean;
      autoOrbit: { set: (value: boolean) => void };
      localPose: { heading: number; speed: number };
      updateLocalMovement: (delta: number) => void;
      updateOrbit: (delta: number) => void;
    };
    stage.camera = { position: { set: jest.fn() }, lookAt: jest.fn() };
    stage.reducedMotion = false;
    stage.autoOrbit.set(true);
    stage.orbit.azimuth = 0.4;
    stage.smoothOrbit.azimuth = 0.4;
    room.joined.set(true);

    // Idle: auto-orbit turns the camera.
    for (let frame = 0; frame < 30; frame += 1) stage.updateOrbit(1 / 60);
    expect(stage.orbit.azimuth).toBeGreaterThan(0.4);

    component.onKeydown({
      key: "w",
      preventDefault: () => undefined,
    } as unknown as KeyboardEvent);
    const parkedAzimuth = stage.orbit.azimuth;
    const headings: number[] = [];
    for (let frame = 0; frame < 60; frame += 1) {
      stage.updateLocalMovement(1 / 60);
      stage.updateOrbit(1 / 60);
      headings.push(stage.localPose.heading);
    }

    expect(stage.localPose.speed).toBeGreaterThan(0);
    // The orbit itself never turns while a direction is held.
    expect(stage.orbit.azimuth).toBe(parkedAzimuth);
    // The camera settles in a few frames, then the bearing holds. Without the
    // pause the orbit turns 0.13 rad/s, which would blow far past this bound.
    expect(Math.abs(headings[59] - headings[20])).toBeLessThan(0.002);
    expect(Math.abs(headings[59] - headings[0])).toBeLessThan(0.02);

    // Releasing the key hands the camera back to the orbit.
    component.onKeyup({ key: "w" } as KeyboardEvent);
    stage.updateLocalMovement(1 / 60);
    stage.updateOrbit(1 / 60);
    expect(stage.orbit.azimuth).toBeGreaterThan(parkedAzimuth);
  });

  it("places a restored peer on its saved pose instead of easing off the ring", () => {
    const stage = component as unknown as {
      elapsed: number;
      three: object;
      scene: { add: jest.Mock; remove: jest.Mock };
      createRemotePerformer: (artist: unknown, three: unknown) => unknown;
      applyRemoteDesign: jest.Mock;
      updateRemoteLabel: jest.Mock;
      syncRemotePerformers: (artists: unknown[]) => void;
    };
    const ring = defaultStagePose("peer-9");
    const performer = {
      userId: "peer-9",
      group: { traverse: jest.fn() },
      pose: { ...ring },
      poseFrom: { ...ring },
      poseTo: { ...ring },
      poseStart: 0,
      poseSeq: 0,
      hasRemotePose: false,
      gesture: "idle",
      gestureSeq: 0,
      gestureStart: 0,
    };
    const saved = { x: -1.35, z: 0.62, heading: 2.1, speed: 0, seq: 12 };
    const artist = (pose: typeof saved) => ({
      userId: "peer-9",
      artistName: "PEER 9",
      design: DEFAULT_AVATAR_DESIGN,
      gesture: "idle",
      gestureSeq: 0,
      mood: "groove",
      hosting: false,
      lastSeen: Date.now(),
      pose,
    });

    stage.elapsed = 6;
    stage.three = {};
    stage.scene = { add: jest.fn(), remove: jest.fn() };
    stage.createRemotePerformer = jest.fn(() => performer);
    stage.applyRemoteDesign = jest.fn();
    stage.updateRemoteLabel = jest.fn();

    stage.syncRemotePerformers([artist(saved)]);

    // The restored pose is already the target and the ease clock starts
    // finished, so the next frame draws the peer exactly where it stood.
    expect(performer.poseFrom).toEqual(saved);
    expect(performer.poseTo).toEqual(saved);
    expect(stage.elapsed - performer.poseStart).toBeCloseTo(
      STAGE_INTERPOLATION_SECONDS,
    );
    expect(performer.poseSeq).toBe(12);
    expect(performer.hasRemotePose).toBe(true);

    // Once the peer is placed, later packets still ease so movement is smooth.
    stage.syncRemotePerformers([artist({ ...saved, x: -1, seq: 13 })]);
    expect(performer.poseStart).toBe(6);
    expect(performer.poseTo.x).toBe(-1);
    expect(performer.poseSeq).toBe(13);
  });

  it("emits dismiss only in the dismissible full-screen presentation", () => {
    const dismiss = jest.spyOn(component.dismiss, "emit");

    component.onEscape();
    expect(dismiss).not.toHaveBeenCalled();

    component.dismissible = true;
    component.onEscape();
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});
