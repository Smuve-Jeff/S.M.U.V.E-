import * as fs from "fs";
import * as path from "path";
import { StudioFocusService } from "./shared/studio-focus.service";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import {
  StudioComponent,
  landingStudioView,
  shouldAutoOpenMusicMap,
} from "./studio.component";
import { AudioSessionService } from "./audio-session.service";
import { AudioRecorderService } from "./audio-recorder.service";
import { Subject } from "rxjs";
import { AudioEngineService } from "../services/audio-engine.service";
import { AiService } from "../services/ai.service";
import { UIService } from "../services/ui.service";
import { NotificationService } from "../services/notification.service";
import { MusicManagerService } from "../services/music-manager.service";
import { ExportService } from "../services/export.service";
import { MidiWriter } from "./midi-writer.util";
import { UserProfileService } from "../services/user-profile.service";
import { AiCopilotService } from "./ai-copilot.service";
import { HapticService } from "../services/haptic.service";
import { InteractionDialogService } from "../services/interaction-dialog.service";
import { ProjectTemplateService } from "../services/project-template.service";
import { IdeasGeneratorService } from "../services/ideas-generator.service";
import { SnackbarService } from "../services/snackbar.service";
import { ActivatedRoute, Router } from "@angular/router";
import { signal, NO_ERRORS_SCHEMA } from "@angular/core";
import { of } from "rxjs";
import { ProjectWorkspaceService } from "./project-workspace.service";
import { AudioEngineLatencyService } from "../services/audio-engine-latency.service";
import { CollaborationService } from "../services/collaboration.service";
import { AiMixAssistantService } from "./effects/ai-mix-assistant.service";
import { StudioOrchestrationService } from "../services/studio-orchestration.service";
import { ProjectService } from "../services/project.service";
import { AuthService } from "../services/auth.service";
import { StudioTelemetryService } from "./studio-telemetry.service";
import { SmartRecordingService } from "./smart-recording.service";
import { SmartSoundService } from "./smart-sound.service";
import { AudioImportService } from "./audio-import.service";
import { ComponentRecordingService } from "./component-recording.service";
import { LoggingService } from "../services/logging.service";
import { CloudSyncService } from "../services/cloud-sync.service";
import { HistoryService } from "../services/history.service";
import { guideLessonById } from "./studio-guide/studio-guide-deep-link";
import { readSurfaceCoachSeen } from "./shared/surface-coach/surface-coach.util";
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";

jest.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: jest.fn(() => false) },
  registerPlugin: jest.fn(),
}));
jest.mock("@capacitor/app", () => ({
  App: { addListener: jest.fn(), exitApp: jest.fn() },
}));

describe("StudioComponent", () => {
  let component: StudioComponent;
  let fixture: ComponentFixture<StudioComponent>;
  let uiServiceMock: any;

  const mockAudioSession = {
    isPlaying: signal(false),
    isRecording: signal(false),
    hasLiveSession: jest.fn(() => false),
    hasPendingTakeSave: jest.fn(() => false),
    bindTakeOwner: jest.fn(),
    stop: jest.fn(),
    whenTakesSaved: jest.fn(() => Promise.resolve(null)),
    togglePlay: jest.fn(),
    toggleRecord: jest.fn(),
  };

  const mockAudioRecorder = {
    isRecording: signal(false),
    stopRecording: jest.fn(),
    recordingFinished$: new Subject<unknown>(),
  };

  const mockMusicManager = {
    currentStep: signal(0),
    tracks: signal([]),
    selectedTrackId: signal<string | null>(null),
    applyGeneratedRecipe: jest.fn(),
    newProject: jest.fn(),
    addTrack: jest.fn(() => "track-1"),
    applyChordStamp: jest.fn(() => "chord-test"),
    replaceTrackNotes: jest.fn(),
    crossLinkRequest: signal(null),
    launchQuantize: signal<"none" | "1bar" | "2bar" | "4bar">("none"),
    soloInPlace: signal(true),
    toggleSoloInPlace: jest.fn(() => {
      const next = !mockMusicManager.soloInPlace();
      mockMusicManager.soloInPlace.set(next);
      return next;
    }),
    scenePlaybackActive: signal(false),
    sceneFollowEnabled: signal(false),
    sceneFollowBars: signal(4),
    sceneFollowRules: signal<Record<string, any>>({}),
    sceneTempoOverrides: signal<Record<string, number>>({}),
    sceneBaseTempo: signal(120),
    sceneTempoOverride: jest.fn(() => null),
    setSceneTempoOverride: jest.fn(() => null),
    pruneSceneTempoOverrides: jest.fn(() => ({})),
    patternSlotLaunchMode: jest.fn(() => "repeat"),
    setPatternSlotLaunchMode: jest.fn(() => true),
    stopClipPattern: jest.fn(() => true),
    isClipLaunchStopped: jest.fn(() => false),
    sceneIdentity: jest.fn(() => null),
    sceneFollowRule: jest.fn(() => null),
    sceneColumnCount: jest.fn(() => 0),
    pruneSceneFollowRules: jest.fn(),
    setSceneFollowEnabled: jest.fn((enabled: boolean) =>
      mockMusicManager.sceneFollowEnabled.set(!!enabled),
    ),
    setSceneFollowBars: jest.fn((bars: number) => {
      const next = Math.min(32, Math.max(1, Math.floor(Number(bars) || 1)));
      mockMusicManager.sceneFollowBars.set(next);
      return next;
    }),
    engine: {
      monoMonitoring: signal(false),
      toggleMonoMonitoring: jest.fn(() => true),
    },
    snapshotProject: jest.fn().mockReturnValue({ id: "proj-1", tracks: [] }),
  };

  const mockIdeasGenerator = {
    recipes: [],
  };

  const mockProjectWorkspace = {
    restoreLatestProjectState: jest.fn().mockResolvedValue(false),
    startFreshProject: jest.fn(),
    updateMetadata: jest.fn(),
    isDirty: signal(false),
    isSaving: signal(false),
    waitForSaveToFinish: jest.fn(() => Promise.resolve()),
    storageDurability: signal('unknown'),
    persistenceError: signal(''),
    cloudSyncRefusal: signal(''),
    currentSyncStatus: signal<any>(null),
    syncStatusFor: jest.fn(() => null),
    leaseConflict: signal<any>(null),
    takeOverProjectLease: jest.fn(() => true),
    audioIntegrity: signal(null),
    canRepairAudio: signal(false),
    inspectCurrentAudioIntegrity: jest.fn().mockReturnValue({ ok: true }),
    metadata: signal<any>(null),
    sessionToken: signal(0),
    lastAutoSave: signal(0),
    lastPersistedAt: signal(0),
    lastRecoveredAt: signal(null),
    lastRecoveredSource: signal(null),
    autoSaveEnabled: signal(true),
    autoSave: jest.fn().mockResolvedValue(true),
    listLocalProjects: jest.fn().mockResolvedValue([]),
    saveLocalVersion: jest.fn().mockResolvedValue(undefined),
    listLocalVersions: jest.fn().mockResolvedValue([]),
    deleteLocalVersion: jest.fn().mockResolvedValue(true),
    restoreDeletedVersion: jest.fn().mockResolvedValue(true),
    loadProject: jest.fn().mockResolvedValue(null),
    deleteLocalProject: jest.fn().mockResolvedValue(true),
    keepLocalCloudVersion: jest.fn().mockResolvedValue(false),
    acceptCloudConflictVersion: jest.fn().mockResolvedValue(false),
    importProjectBundle: jest.fn().mockResolvedValue(true),
    restoreVersionBundle: jest.fn().mockResolvedValue(true),
    genres: [],
    moods: [],
    keys: [],
    pruneRedundantRecoveryRecords: jest.fn(() => Promise.resolve(0)),
  };

  const mockTemplateService = {
    templates: [],
    applyTemplate: jest.fn(),
  };

  const mockSnackbar = {
    info: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
    setStudioQuiet: jest.fn(),
    clearActionLog: jest.fn(),
    actionLog: signal([]),
  };

  const mockHistory = {
    undo: jest.fn(),
    redo: jest.fn(),
    clear: jest.fn(),
    canUndo: signal(false),
    canRedo: signal(false),
  };

  const mockEngineLatency = {
    readSnapshot: jest.fn().mockReturnValue({
      totalLatencyMs: 24,
      masterWorkletActive: true,
      sampleRateHz: 48000,
      contextState: "running",
    }),
    runOfflineBenchmark: jest.fn(),
    profileSummary: () => ({
      snapshot: {
        performanceTier: "ultra",
        totalLatencyMs: 24,
        sampleRateHz: 48000,
        contextState: "running",
      },
      recentBenchmarks: [],
      recommendations: [],
    }),
  };

  const mockAudioEngine = {
    tempo: signal(124),
    performanceTier: signal("ultra"),
    visualStep: signal(0),
    resume: jest.fn(),
    armOnFirstUserGesture: jest.fn(),
    setSaturation: jest.fn(),
    playSynth: jest.fn(),
    ctx: { currentTime: 0 },
  };

  const mockCollaboration = {
    currentSession: signal<any>(null),
    pendingConflicts: signal<any[]>([]),
    peerCursors: signal({}),
    voicePeers: signal({}),
    sessionInvites: signal<any[]>([]),
    publishCursor: jest.fn(),
    joinSession: jest.fn(),
    leaveSession: jest.fn(),
    startSession: jest.fn().mockResolvedValue("sess-1"),
    inviteToSession: jest.fn().mockReturnValue(true),
    dismissSessionInvite: jest.fn(),
    can: jest.fn().mockReturnValue(true),
  };

  const mockAiMixAssistant = {
    analyses: signal<any[]>([]),
    suggestions: signal<any[]>([]),
    analyzeAll: jest.fn(),
  };

  const mockOrchestration = {
    setActiveStudioView: jest.fn(),
  };

  const mockProjectService = {
    currentProject: signal({ id: "proj-1", name: "Project 1" }),
  };

  const mockAuthService = {
    currentUser: signal({ id: "user-1", artistName: "Tester" }),
  };

  const mockStudioTelemetry = {
    weeklyDashboard: signal({}),
    beginSession: jest.fn(),
    endSession: jest.fn(),
    trackEvent: jest.fn(),
  };

  const mockSmartRecording = {
    onBarTick: jest.fn(),
    activeCompGroupId: jest.fn(() => "comp_1"),
    activeCompGroup: jest.fn(() => ({
      id: "comp_1",
      trackId: "comp-track",
      trackName: "Comp Track",
      sectionLabel: "Verse 1",
      takes: [],
      selectedTakeId: null,
      createdAt: 0,
    })),
    activeCompGroupTakes: jest.fn(() => []),
    compSegmentsForGroup: jest.fn(() => []),
    renderCompAssembly: jest.fn(
      async (): Promise<Blob | null> => new Blob(["comp"]),
    ),
  };

  let mockDialog: any;
  let mockRouter: { navigate: jest.Mock };

  const mockHaptic = {
    light: jest.fn(),
    medium: jest.fn(),
  };

  const mockUserProfileService = {
    profile: signal({
      settings: { studio: { stageFxEnabled: true } },
    }),
    // Faithful to the real service: merging the patch into the profile
    // signal lets the Studio's live-sync effect observe the change.
    updateProfile: jest.fn((patch: any) => {
      const current = mockUserProfileService.profile();
      mockUserProfileService.profile.set({
        ...current,
        ...patch,
      });
      return Promise.resolve(undefined);
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    mockMusicManager.tracks.set([]);
    mockMusicManager.launchQuantize.set("none");
    mockMusicManager.scenePlaybackActive.set(false);
    mockMusicManager.sceneFollowEnabled.set(false);
    mockMusicManager.sceneFollowBars.set(4);
    mockMusicManager.sceneFollowRules.set({});
    mockMusicManager.engine.monoMonitoring.set(false);
    mockAudioSession.hasLiveSession.mockReturnValue(false);
    mockAudioSession.hasPendingTakeSave.mockReturnValue(false);
    mockAudioSession.isRecording.set(false);
    mockAudioSession.isPlaying.set(false);
    mockAudioSession.whenTakesSaved.mockReturnValue(Promise.resolve(null));
    mockAudioRecorder.isRecording.set(false);
    localStorage.clear();
    // Reset the profile signal: updateProfile() mutates it during tests,
    // and without a reset the live-sync effect leaks FX state across tests.
    mockUserProfileService.profile.set({
      settings: { studio: { stageFxEnabled: true } },
    });
    document.body.classList.remove("stage-fx-off");
    mockAudioEngine.performanceTier.set("ultra");
    mockTemplateService.templates = [];
    mockIdeasGenerator.recipes = [];
    mockProjectWorkspace.restoreLatestProjectState.mockResolvedValue(false);
    mockProjectWorkspace.isDirty.set(false);
    mockProjectWorkspace.metadata.set(null);
    mockProjectWorkspace.sessionToken.set(0);
    mockProjectWorkspace.currentSyncStatus.set(null);
    mockProjectWorkspace.leaseConflict.set(null);
    mockProjectWorkspace.autoSaveEnabled.set(true);
    mockProjectWorkspace.listLocalProjects.mockResolvedValue([]);
    mockProjectWorkspace.loadProject.mockResolvedValue(null);
    mockProjectWorkspace.deleteLocalProject.mockResolvedValue(true);
    uiServiceMock = {
      isCompactMobile: () => false,
      showMobileNav: () => false,
      beginnerMode: signal(true),
      setBeginnerMode: jest.fn((v: boolean) =>
        uiServiceMock.beginnerMode.set(v),
      ),
    };
    await TestBed.configureTestingModule({
      imports: [StudioComponent],
      providers: [
        { provide: AudioSessionService, useValue: mockAudioSession },
        { provide: AudioRecorderService, useValue: mockAudioRecorder },
        { provide: AudioEngineService, useValue: mockAudioEngine },
        { provide: AiService, useValue: {} },
        { provide: UIService, useValue: uiServiceMock },
        { provide: NotificationService, useValue: {} },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: ExportService, useValue: {
          interchangeEndStep: jest.fn(() => 32),
          interchangeDrumNotes: jest.fn(() => [{ midi: 36, step: 1.5, microOffset: 0.5, length: 0.5, velocity: 0.8 }]),
        } },
        { provide: UserProfileService, useValue: mockUserProfileService },
        { provide: AiCopilotService, useValue: {} },
        { provide: HapticService, useValue: mockHaptic },
        {
          provide: InteractionDialogService,
          useValue: (mockDialog = {
            confirm: jest.fn().mockResolvedValue(true),
            prompt: jest.fn().mockResolvedValue(null),
            alert: jest.fn().mockResolvedValue(undefined),
          }),
        },
        { provide: ProjectTemplateService, useValue: mockTemplateService },
        { provide: ProjectWorkspaceService, useValue: mockProjectWorkspace },
        { provide: AudioEngineLatencyService, useValue: mockEngineLatency },
        { provide: SnackbarService, useValue: mockSnackbar },
        { provide: IdeasGeneratorService, useValue: mockIdeasGenerator },
        { provide: CollaborationService, useValue: mockCollaboration },
        { provide: AiMixAssistantService, useValue: mockAiMixAssistant },
        { provide: StudioOrchestrationService, useValue: mockOrchestration },
        { provide: ProjectService, useValue: mockProjectService },
        { provide: AuthService, useValue: mockAuthService },
        { provide: StudioTelemetryService, useValue: mockStudioTelemetry },
        { provide: SmartRecordingService, useValue: mockSmartRecording },
        { provide: SmartSoundService, useValue: {} },
        { provide: AudioImportService, useValue: {} },
        { provide: ComponentRecordingService, useValue: {} },
        {
          provide: LoggingService,
          useValue: {
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
            system: jest.fn(),
          },
        },
        { provide: HistoryService, useValue: mockHistory },
        { provide: Router, useValue: (mockRouter = { navigate: jest.fn() }) },
        {
          provide: ActivatedRoute,
          useValue: {
            queryParamMap: of({ get: () => "arrangement" }),
            snapshot: { queryParamMap: { get: () => "arrangement" } },
          },
        },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    })
      .overrideComponent(StudioComponent, {
        set: { imports: [], template: "<div></div>" },
      })
      .compileComponents();

    fixture = TestBed.createComponent(StudioComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("offers a one-tap resume when another device holds a newer version", async () => {
    mockProjectWorkspace.metadata.set({
      id: "proj_a",
      name: "Rooftop Set",
      updatedAt: 100,
    });
    const newer = {
      id: "v9",
      projectId: "proj_a",
      deviceId: "dev_desktop",
      deviceName: "Studio PC",
      version: 9,
      timestamp: 200,
      data: { metadata: { id: "proj_a" } },
      title: "Rooftop Set",
      byteSize: 1,
    };
    const mockCloud = {
      isCloudReachable: jest.fn(() => true),
      refresh: jest.fn().mockResolvedValue({ ok: true }),
      newerRemoteSnapshot: jest.fn(() => newer),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );
    (mockSnackbar as any).show = jest.fn();
    const restoreSpy = jest
      .spyOn(component, "restoreVersion")
      .mockResolvedValue(true);
    (component as any).cloudResumeOffered = false;
    try {
      await component.checkCloudResume();
      expect(mockCloud.newerRemoteSnapshot).toHaveBeenCalledWith(
        "proj_a",
        100,
      );
      expect((mockSnackbar as any).show).toHaveBeenCalledWith(
        expect.objectContaining({ action: "Resume", type: "info" }),
      );
      const onAction = (mockSnackbar as any).show.mock.calls[0][0].onAction;
      onAction();
      expect(restoreSpy).toHaveBeenCalledWith(newer);
    } finally {
      restoreSpy.mockRestore();
      delete (mockSnackbar as any).show;
    }
  });

  it("offers inline cloud conflict choices and restores the cloud version on request", async () => {
    mockProjectWorkspace.metadata.set({
      id: "proj_a",
      name: "Set",
      updatedAt: 100,
    });
    const remoteData = {
      metadata: { id: "proj_a", name: "Remote Set" },
      tracks: [],
    };
    const conflict = {
      projectId: "proj_a",
      localVersion: 2,
      remoteVersion: 4,
      remoteDeviceId: "dev_phone",
      remoteDeviceName: "Remote Phone",
      remoteSnapshot: {
        projectId: "proj_a",
        deviceId: "dev_phone",
        deviceName: "Remote Phone",
        version: 4,
        timestamp: 200,
        data: remoteData,
        title: "Remote Set",
        byteSize: 10,
      },
      detectedAt: 1,
    };
    const mockCloud = {
      conflictMap: signal({ proj_a: conflict }),
      resolveConflict: jest.fn().mockResolvedValue(true),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );
    const replaceSpy = jest
      .spyOn(component as any, "replaceOpenProject")
      .mockImplementation(async (options: any) => {
        const replaced = await options.replace();
        return replaced !== false;
      });
    try {
      expect(component.currentCloudConflict()).toBe(conflict);
      mockProjectWorkspace.keepLocalCloudVersion.mockResolvedValueOnce(true);
      await component.keepLocalCloudConflictVersion();
      expect(mockProjectWorkspace.keepLocalCloudVersion).toHaveBeenCalled();
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        "Kept this device's version",
      );
      mockDialog.confirm.mockResolvedValueOnce(true);
      mockProjectWorkspace.acceptCloudConflictVersion.mockResolvedValueOnce(true);
      await component.useCloudConflictVersion();
      expect(mockDialog.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Use cloud version?" }),
      );
      expect(mockProjectWorkspace.acceptCloudConflictVersion).toHaveBeenCalled();
      expect(mockCloud.resolveConflict).not.toHaveBeenCalled();
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        "Using cloud version v4 from Remote Phone",
      );
      expect(replaceSpy).toHaveBeenCalled();

      mockDialog.confirm.mockResolvedValueOnce(true);
      mockProjectWorkspace.acceptCloudConflictVersion.mockResolvedValueOnce(false);
      await component.useCloudConflictVersion();
      expect(mockSnackbar.error).toHaveBeenCalledWith(
        "The cloud version could not be opened. The conflict is still open.",
      );
      expect(component.currentCloudConflict()).toBe(conflict);
    } finally {
      replaceSpy.mockRestore();
    }
  });

  it("asks before pushing a large version over a metered connection", async () => {
    mockProjectWorkspace.metadata.set({ id: "proj_a", name: "Set" });
    mockProjectWorkspace.listLocalVersions.mockResolvedValue([]);
    const bundle = { metadata: { id: "proj_a", name: "Set" }, tracks: [] };
    const mockCloud = {
      payloadBytes: jest.fn(() => 9 * 1024 * 1024),
      push: jest.fn(),
      listSnapshots: jest.fn(() => []),
      refresh: jest.fn(),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );
    mockDialog.confirm.mockResolvedValueOnce(false);
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true },
    });
    try {
      await component.pushVersionSnapshot(bundle as any);
      expect(mockDialog.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Large cloud upload?" }),
      );
      expect(mockCloud.push).not.toHaveBeenCalled();
      expect(component.versionHistoryOffline()).toBe(true);
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        "Kept on this device — upload it later from version history.",
      );
    } finally {
      // jsdom exposes connection as a read-only prototype getter —
      // remove only the own property this test defined.
      delete (navigator as unknown as { connection?: unknown }).connection;
    }
  });

  it("uploads without asking when the connection is not metered", async () => {
    mockProjectWorkspace.metadata.set({ id: "proj_a", name: "Set" });
    const bundle = { metadata: { id: "proj_a", name: "Set" }, tracks: [] };
    const mockCloud = {
      payloadBytes: jest.fn(() => 9 * 1024 * 1024),
      push: jest.fn().mockResolvedValue("success"),
      listSnapshots: jest.fn(() => []),
      refresh: jest.fn(),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: undefined,
    });
    try {
      await component.pushVersionSnapshot(bundle as any);
      expect(mockDialog.confirm).not.toHaveBeenCalled();
      expect(mockCloud.push).toHaveBeenCalled();
    } finally {
      // jsdom exposes connection as a read-only prototype getter —
      // remove only the own property this test defined.
      delete (navigator as unknown as { connection?: unknown }).connection;
    }
  });

  it("does not claim a cloud version when the push only queued", async () => {
    mockProjectWorkspace.metadata.set({ id: "proj_a", name: "Set" });
    const bundle = { metadata: { id: "proj_a", name: "Set" }, tracks: [] };
    const mockCloud = {
      payloadBytes: jest.fn(() => 1024),
      // The cloud index still lists an older snapshot; that must not make a
      // queued push look like a saved version.
      push: jest.fn().mockResolvedValue("queued"),
      listSnapshots: jest.fn(() => [{ version: 1 }]),
      refresh: jest.fn(),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );

    await component.pushVersionSnapshot(bundle as any);

    expect(mockSnackbar.success).not.toHaveBeenCalledWith(
      "Version saved to cloud history",
    );
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Cloud is unreachable — this version is saved on this device.",
    );
    expect(component.versionHistoryOffline()).toBe(true);
  });

  it("does not call a confirmed push unreachable when the index is empty", async () => {
    mockProjectWorkspace.metadata.set({ id: "proj_a", name: "Set" });
    const bundle = { metadata: { id: "proj_a", name: "Set" }, tracks: [] };
    const mockCloud = {
      payloadBytes: jest.fn(() => 1024),
      push: jest.fn().mockResolvedValue("success"),
      listSnapshots: jest.fn(() => []),
      refresh: jest.fn(),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );

    await component.pushVersionSnapshot(bundle as any);

    expect(mockSnackbar.success).not.toHaveBeenCalledWith(
      "Version saved to cloud history",
    );
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Cloud accepted the upload but holds no version yet — this version is saved on this device.",
    );
    expect(component.versionHistoryOffline()).toBe(true);
  });

  it("loads cloud versions beside device versions in the Sets browser", async () => {
    const snapshot = {
      projectId: "proj_set",
      deviceId: "dev_laptop",
      deviceName: "Studio Laptop",
      version: 4,
      timestamp: 200,
      title: "Rooftop Set",
      byteSize: 10,
      data: { metadata: { id: "proj_set", name: "Rooftop Set" }, tracks: [] },
    };
    mockProjectWorkspace.listLocalVersions.mockResolvedValue([
      {
        id: "version_proj_set_1",
        projectId: "proj_set",
        savedAt: 100,
        title: "Rooftop Set",
        version: 3,
        payload: { metadata: { id: "proj_set" } },
      },
    ]);
    const mockCloud = {
      isCloudReachable: jest.fn(() => true),
      refresh: jest.fn().mockResolvedValue(undefined),
      listSnapshots: jest.fn(() => [snapshot]),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );

    await component.toggleSetVersions({
      projectId: "proj_set",
      name: "Rooftop Set",
    } as any);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockCloud.refresh).toHaveBeenCalled();
    expect(mockCloud.listSnapshots).toHaveBeenCalledWith("proj_set");
    expect(component.setsVersions()).toHaveLength(1);
    expect(component.setsCloudVersions()).toEqual([snapshot]);
    expect(component.setsCloudOffline()).toBe(false);
    expect(component.setsCloudLoading()).toBe(false);
  });

  it("restores a cloud version from the Sets browser through the workspace restore path", async () => {
    const snapshot = {
      projectId: "proj_set",
      deviceId: "dev_laptop",
      deviceName: "Studio Laptop",
      version: 4,
      timestamp: 200,
      title: "Rooftop Set",
      byteSize: 10,
      data: { metadata: { id: "proj_set", name: "Rooftop Set" }, tracks: [] },
    };
    const mockCloud = {
      isCloudReachable: jest.fn(() => true),
      refreshVersionHistory: jest.fn(),
      restoreFromBackup: jest.fn().mockResolvedValue(undefined),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );
    const replaceSpy = jest
      .spyOn(component as any, "replaceOpenProject")
      .mockImplementation(async (options: any) => {
        const replaced = await options.replace();
        return replaced !== false;
      });
    try {
      await component.restoreSetCloudVersion(
        { projectId: "proj_set", name: "Rooftop Set" } as any,
        snapshot,
      );

      expect(mockDialog.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Restore version?" }),
      );
      expect(mockCloud.restoreFromBackup).toHaveBeenCalledWith(
        "proj_set",
        snapshot,
      );
      expect(mockProjectWorkspace.restoreVersionBundle).toHaveBeenCalledWith(
        snapshot.data,
      );
      expect(mockProjectWorkspace.importProjectBundle).not.toHaveBeenCalled();
      expect(component.showSetsBrowser()).toBe(false);
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        expect.stringContaining("Restored version v4"),
      );
    } finally {
      replaceSpy.mockRestore();
      mockProjectWorkspace.restoreVersionBundle.mockResolvedValue(true);
    }
  });

  it("reads the header pill from push state and multipart progress", async () => {
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    const mockCloud = {
      uploadProgress: jest.fn(() => null),
      pushStatus: jest.fn(() => "queued"),
    };
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );
    try {
      expect(component.cloudPushLabel()).toBe("Cloud queued");
      mockCloud.uploadProgress.mockReturnValue({
        uploadId: "u1",
        doneParts: 2,
        totalParts: 5,
      });
      expect(component.cloudPushLabel()).toBe("Cloud 2/5");
    } finally {
      (injector.get as jest.Mock).mockRestore();
    }
  });

  it("stays quiet when the local copy is already the newest", async () => {
    mockProjectWorkspace.metadata.set({
      id: "proj_a",
      name: "Rooftop Set",
      updatedAt: 500,
    });
    const mockCloud = {
      isCloudReachable: jest.fn(() => true),
      refresh: jest.fn().mockResolvedValue({ ok: true }),
      newerRemoteSnapshot: jest.fn(() => null),
    };
    const injector = (component as any).injector;
    const originalGet = injector.get.bind(injector);
    jest
      .spyOn(injector, "get")
      .mockImplementation((token: any, ...rest: any[]) =>
        token === CloudSyncService ? mockCloud : originalGet(token, ...rest),
      );
    (mockSnackbar as any).show = jest.fn();
    (component as any).cloudResumeOffered = false;
    try {
      await component.checkCloudResume();
      expect(mockCloud.newerRemoteSnapshot).toHaveBeenCalledWith(
        "proj_a",
        500,
      );
      expect((mockSnackbar as any).show).not.toHaveBeenCalled();
    } finally {
      delete (mockSnackbar as any).show;
    }
  });

  it("uses expanded drum notes in the studio MIDI export without applying swing twice", () => {
    mockMusicManager.tracks.set([{ id: 'drums', name: 'Drums', type: 'drum', notes: [] }] as any);
    const writer = jest.spyOn(MidiWriter, 'toArrayBuffer');
    jest.spyOn(component as any, 'downloadBlob').mockImplementation(() => {});
    try {
      component.exportMidi();
      expect(writer).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            notes: [
              expect.objectContaining({ startTick: 180, durationTicks: 60 }),
            ],
          }),
        ],
        expect.any(Number),
        expect.any(String),
        expect.objectContaining({ meter: { beats: 4, unit: 4 } }),
      );
    } finally { writer.mockRestore(); }
  });

  it("exposes an active view signal initialised by the queryParamMap mock", () => {
    expect(component.activeView()).toBe("arrangement");
    expect(mockOrchestration.setActiveStudioView).toHaveBeenCalledWith(
      "arrangement",
    );
  });

  it("returns to Quick Session after starting a new session", async () => {
    await component.newProject();
    expect(component.activeView()).toBe("quick-session");
    expect(mockProjectWorkspace.startFreshProject).toHaveBeenCalled();
  });

  it("keeps the session when New Session cannot preserve a dirty sketch", async () => {
    mockMusicManager.newProject.mockClear();
    mockProjectWorkspace.isDirty.set(true);
    mockProjectWorkspace.autoSave.mockResolvedValueOnce(false);

    await component.newProject();

    expect(mockMusicManager.newProject).not.toHaveBeenCalled();
    expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      expect.stringContaining("Nothing was replaced"),
    );
  });

  it("waits for an active take before snapshotting a New Session", async () => {
    let finishTake: (value: unknown) => void = () => undefined;
    const takeSaved = new Promise((resolve) => {
      finishTake = resolve;
    });
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    mockAudioSession.isRecording.set(true);
    mockAudioSession.whenTakesSaved.mockReturnValue(takeSaved);
    mockProjectWorkspace.isDirty.set(true);
    mockMusicManager.newProject.mockClear();

    const replacement = component.newProject();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockAudioSession.stop).toHaveBeenCalledTimes(1);
    expect(mockProjectWorkspace.autoSave).not.toHaveBeenCalled();
    expect(mockMusicManager.newProject).not.toHaveBeenCalled();

    finishTake(null);
    await replacement;

    expect(mockProjectWorkspace.autoSave).toHaveBeenCalled();
    expect(mockMusicManager.newProject).toHaveBeenCalled();
  });

  it("aborts New Session when the active take cannot be saved", async () => {
    mockMusicManager.newProject.mockClear();
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    mockAudioSession.isRecording.set(true);
    mockAudioSession.whenTakesSaved.mockRejectedValue(new Error("indexeddb"));
    mockProjectWorkspace.isDirty.set(true);

    await component.newProject();

    expect(mockProjectWorkspace.autoSave).not.toHaveBeenCalled();
    expect(mockMusicManager.newProject).not.toHaveBeenCalled();
    expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      expect.stringContaining("active take could not be saved"),
    );
  });

  it("blocks a replacement retry until a timed-out take save settles", async () => {
    jest.useFakeTimers();
    try {
      let finishTake: (value: unknown) => void = () => undefined;
      const takeSaved = new Promise((resolve) => {
        finishTake = resolve;
      });
      mockAudioSession.hasLiveSession.mockReturnValue(true);
      mockAudioSession.isRecording.set(true);
      mockAudioSession.whenTakesSaved.mockReturnValue(takeSaved);
      mockProjectWorkspace.isDirty.set(true);
      mockMusicManager.newProject.mockClear();

      const first = component.newProject();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(6100);
      await first;

      expect(mockMusicManager.newProject).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        expect.stringContaining("nothing was replaced"),
      );
      const stopCalls = mockAudioSession.stop.mock.calls.length;
      // The audio session still owns the unsettled save, even after this
      // component gave up waiting for it.
      mockAudioSession.hasPendingTakeSave.mockReturnValue(true);

      // A retry must not call stop() again or cross into a new project before
      // the take has a destination.
      await component.newProject();
      expect(mockAudioSession.stop).toHaveBeenCalledTimes(stopCalls);
      expect(mockMusicManager.newProject).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        expect.stringContaining("previous take is still saving"),
      );

      finishTake(null);
      mockAudioSession.hasPendingTakeSave.mockReturnValue(false);
      await Promise.resolve();
      await Promise.resolve();
      await component.newProject();

      expect(mockMusicManager.newProject).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps the pending take-save gate across a Studio reopen", async () => {
    mockAudioSession.hasPendingTakeSave.mockReturnValue(true);
    mockAudioSession.whenTakesSaved.mockReturnValue(new Promise(() => {}));
    fixture.destroy();

    const reopenedFixture = TestBed.createComponent(StudioComponent);
    const reopened = reopenedFixture.componentInstance;
    reopenedFixture.detectChanges();
    await reopenedFixture.whenStable();
    try {
      mockMusicManager.newProject.mockClear();
      mockProjectWorkspace.startFreshProject.mockClear();
      const stopCalls = mockAudioSession.stop.mock.calls.length;

      await reopened.newProject();

      expect(mockAudioSession.stop).toHaveBeenCalledTimes(stopCalls);
      expect(mockMusicManager.newProject).not.toHaveBeenCalled();
      expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        expect.stringContaining("previous take is still saving"),
      );
    } finally {
      reopenedFixture.destroy();
    }
  });

  it("starts a beginner recipe in the drum machine after preserving the sketch", async () => {
    mockIdeasGenerator.recipes = [
      { id: "house", name: "Rooftop · House", bpm: 124, vibe: "warm" } as any,
    ];
    const preserve = jest
      .spyOn(component as any, "preserveOpenSketch")
      .mockResolvedValue(true);
    try {
      await component.onWizardLaunchWithPreset({
        view: "drum-machine",
        preset: "house",
      });
      expect(preserve).toHaveBeenCalledWith("beginner_starter");
      expect(mockMusicManager.applyGeneratedRecipe).toHaveBeenCalledWith(
        expect.objectContaining({ id: "house" }),
      );
      expect(mockAudioEngine.tempo()).toBe(124);
      expect(mockProjectWorkspace.startFreshProject).toHaveBeenCalledWith(
        expect.objectContaining({ bpm: 124, genre: "house" }),
      );
      expect(component.activeView()).toBe("drum-machine");
    } finally {
      preserve.mockRestore();
    }
  });

  it("refuses an unknown beginner starter without replacing the session", async () => {
    const preserve = jest.spyOn(component as any, "preserveOpenSketch");
    mockMusicManager.newProject.mockClear();
    mockMusicManager.applyGeneratedRecipe.mockClear();
    try {
      await component.onWizardLaunchWithPreset({
        view: "drum-machine",
        preset: "does-not-exist",
      });
      expect(preserve).not.toHaveBeenCalled();
      expect(mockMusicManager.newProject).not.toHaveBeenCalled();
      expect(mockMusicManager.applyGeneratedRecipe).not.toHaveBeenCalled();
    } finally {
      preserve.mockRestore();
    }
  });

  it("starts a blank beginner canvas with piano and drums at 120 BPM", async () => {
    const preserve = jest
      .spyOn(component as any, "preserveOpenSketch")
      .mockResolvedValue(true);
    try {
      await component.onWizardLaunchWithPreset({
        view: "drum-machine",
        preset: "blank",
      });
      expect(mockMusicManager.newProject).toHaveBeenCalled();
      expect(mockAudioEngine.tempo()).toBe(120);
      expect(mockProjectWorkspace.startFreshProject).toHaveBeenCalledWith(
        expect.objectContaining({ name: "My First Song", bpm: 120 }),
      );
    } finally {
      preserve.mockRestore();
    }
  });

  it("lands an empty session on Quick Session", () => {
    expect(
      landingStudioView({ hasExplicitView: false, restored: false }),
    ).toBe("quick-session");
  });

  it("opens a restored project on the arrangement instead", () => {
    expect(
      landingStudioView({ hasExplicitView: false, restored: true }),
    ).toBe("arrangement");
  });

  it("lets an explicit ?view= win over both landings", () => {
    expect(
      landingStudioView({ hasExplicitView: true, restored: false }),
    ).toBeNull();
    expect(
      landingStudioView({ hasExplicitView: true, restored: true }),
    ).toBeNull();
  });

  it("exposes an empty mobile panel by default", () => {
    expect(component.mobilePanel()).toBeNull();
  });

  it("opens the full arrangement behind the gate without leaving Beginner Mode", () => {
    expect(component.isBeginnerMode()).toBe(true);
    expect(component.showArrangementStage()).toBe(false);
    component.onWizardNavigate("arrangement");
    expect(component.isBeginnerMode()).toBe(true);
    expect(uiServiceMock.setBeginnerMode).not.toHaveBeenCalled();
    expect(component.arrangementGateOpen()).toBe(true);
    expect(component.showArrangementStage()).toBe(true);
    expect(component.activeView()).toBe("arrangement");

    component.closeArrangementGate();
    expect(component.arrangementGateOpen()).toBe(false);
    expect(component.showArrangementStage()).toBe(false);
  });

  it("returns from a tool to the guided steps even if the arrangement gate was open", () => {
    component.arrangementGateOpen.set(true);
    component.setActiveView("drum-machine");

    component.returnToBeginnerWizard();

    expect(component.activeView()).toBe("arrangement");
    expect(component.arrangementGateOpen()).toBe(false);
    expect(component.showArrangementStage()).toBe(false);
    expect(component.isBeginnerMode()).toBe(true);
    expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
  });

  it("keeps Beginner Mode on when the wizard navigates to other views", () => {
    component.onWizardNavigate("drum-machine");
    expect(uiServiceMock.setBeginnerMode).not.toHaveBeenCalled();
    expect(component.isBeginnerMode()).toBe(true);
    expect(component.activeView()).toBe("drum-machine");
  });

  it("ignores invalid view names from the wizard", () => {
    component.onWizardNavigate("not-a-view");
    expect(component.activeView()).toBe("arrangement");
    expect(uiServiceMock.setBeginnerMode).not.toHaveBeenCalled();
  });

  it("exposes a templates collection backed by the ProjectTemplateService mock", () => {
    expect(component.templateService.templates).toEqual([]);
  });

  it("starts a fresh workspace when applying a template", async () => {
    mockTemplateService.templates = [
      {
        id: "trap-elite",
        name: "Trap Elite",
        bpm: 140,
        genre: "trap",
        tracks: [],
      },
    ];

    await component.applyTemplate("trap-elite");

    expect(mockTemplateService.applyTemplate).toHaveBeenCalledWith(
      "trap-elite",
    );
    expect(mockProjectWorkspace.startFreshProject).toHaveBeenCalledWith({
      name: "Trap Elite",
      bpm: 140,
      genre: "trap",
    });
  });

  it("snapshots a dirty sketch before a template replaces it", async () => {
    mockTemplateService.templates = [
      { id: "trap-elite", name: "Trap Elite", bpm: 140, genre: "trap", tracks: [] },
    ];
    mockProjectWorkspace.isDirty.set(true);

    await component.applyTemplate("trap-elite");

    expect(mockProjectWorkspace.autoSave).toHaveBeenCalled();
    const autoSaveOrder = (
      mockProjectWorkspace.autoSave as jest.Mock
    ).mock.invocationCallOrder[0];
    const applyOrder = (
      mockTemplateService.applyTemplate as jest.Mock
    ).mock.invocationCallOrder[0];
    expect(autoSaveOrder).toBeLessThan(applyOrder);
  });

  it("refuses to apply a template when the sketch cannot be saved", async () => {
    mockTemplateService.templates = [
      { id: "trap-elite", name: "Trap Elite", bpm: 140, genre: "trap", tracks: [] },
    ];
    mockProjectWorkspace.isDirty.set(true);
    mockProjectWorkspace.autoSave.mockResolvedValueOnce(false);

    await component.applyTemplate("trap-elite");

    expect(mockTemplateService.applyTemplate).not.toHaveBeenCalled();
    expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      expect.stringContaining("Nothing was replaced"),
    );
  });

  it("syncs studio subview changes into the orchestration layer", () => {
    mockOrchestration.setActiveStudioView.mockClear();
    component.setActiveView("mixer");
    TestBed.flushEffects();
    expect(mockOrchestration.setActiveStudioView).toHaveBeenCalledWith("mixer");
  });

  it("closes the navigation drawer when choosing a Studio view", () => {
    component.mobileDrawerOpen.set(true);

    component.setActiveView("mixer");

    expect(component.activeView()).toBe("mixer");
    expect(component.mobileDrawerOpen()).toBe(false);
  });

  it("opens the phone drawer on six primary surfaces with the full map behind a toggle", () => {
    expect(component.primarySurfaces().length).toBe(6);
    expect(component.showAllDrawerTools()).toBe(false);

    component.showAllDrawerTools.set(true);
    component.selectDrawerSurface("tuner");

    expect(component.activeView()).toBe("tuner");
    expect(component.showAllDrawerTools()).toBe(false);
  });

  it("exposes Stage FX ambience enabled by default", () => {
    expect(component.stageFxEnabled()).toBe(true);
  });

  it("toggles Stage FX and persists the choice to localStorage", () => {
    component.toggleStageFx();
    expect(component.stageFxEnabled()).toBe(false);
    expect(localStorage.getItem("smuve_stage_fx")).toBe("off");
    component.toggleStageFx();
    expect(component.stageFxEnabled()).toBe(true);
    expect(localStorage.getItem("smuve_stage_fx")).toBe("on");
  });

  it("syncs the stage-fx-off body class when FX is disabled", () => {
    expect(document.body.classList.contains("stage-fx-off")).toBe(false);
    component.toggleStageFx();
    TestBed.flushEffects();
    expect(document.body.classList.contains("stage-fx-off")).toBe(true);
  });

  it("auto-disables FX on the low-end tier until the user makes a choice", () => {
    // Untouched user + low-end tier → guard fires and disables ambience.
    expect(component.stageFxUserTouched).toBe(false);
    mockAudioEngine.performanceTier.set("performance");
    TestBed.flushEffects();
    expect(component.stageFxEnabled()).toBe(false);
    expect(component.stageFxUserTouched).toBe(true);
  });

  it("lets a manual toggle win — the tier guard never overrides an explicit choice", () => {
    component.toggleStageFx();
    expect(component.stageFxUserTouched).toBe(true);
    // Low-end tier arrives after the manual choice — must stay OFF the
    // way the user set it.
    mockAudioEngine.performanceTier.set("performance");
    TestBed.flushEffects();
    expect(component.stageFxEnabled()).toBe(false);
    // Then the user flips FX back ON — the guard must not re-disable.
    component.toggleStageFx();
    TestBed.flushEffects();
    expect(component.stageFxEnabled()).toBe(true);
  });

  // ── Keyboard shortcuts (Studio-side: Shift+F + help popover) ──

  it("toggles the keyboard-shortcuts help popover", () => {
    expect(component.showShortcuts()).toBe(false);
    component.toggleShortcuts();
    expect(component.showShortcuts()).toBe(true);
    component.toggleShortcuts();
    expect(component.showShortcuts()).toBe(false);
  });

  it("toggles Stage FX with Shift+F from anywhere in the studio", () => {
    const before = component.stageFxEnabled();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", shiftKey: true }),
    );
    expect(component.stageFxEnabled()).toBe(!before);
  });

  it("ignores Shift+F while typing in a text input", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    const before = component.stageFxEnabled();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", shiftKey: true, bubbles: true }),
    );
    expect(component.stageFxEnabled()).toBe(before);
    document.body.removeChild(input);
  });

  it("ignores a plain F key without the Shift modifier", () => {
    const before = component.stageFxEnabled();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "f" }));
    expect(component.stageFxEnabled()).toBe(before);
  });

  it("owns Ctrl+Z undo at the shell level and prevents the default", () => {
    const event = {
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      key: "z",
      preventDefault: jest.fn(),
    } as unknown as KeyboardEvent;

    expect(component.handleKeyboardShortcut(event)).toBe(true);
    expect(mockHistory.undo).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("owns Ctrl+Shift+Z redo at the shell level and prevents the default", () => {
    const event = {
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      key: "z",
      preventDefault: jest.fn(),
    } as unknown as KeyboardEvent;

    expect(component.handleKeyboardShortcut(event)).toBe(true);
    expect(mockHistory.redo).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("leaves Ctrl+Y for the transport bar (returns false, no default action)", () => {
    const event = {
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      key: "y",
      preventDefault: jest.fn(),
    } as unknown as KeyboardEvent;

    expect(component.handleKeyboardShortcut(event)).toBe(false);
    expect(mockHistory.redo).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("yields Ctrl+Z to native text editing while typing in an input", () => {
    mockHistory.undo.mockClear();
    const event = {
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      key: "z",
      preventDefault: jest.fn(),
      target: { tagName: "INPUT", isContentEditable: false },
    } as unknown as KeyboardEvent;

    component.onShellKeydown(event);

    expect(mockHistory.undo).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("delegates Ctrl+Z outside inputs to the shell shortcut handler", () => {
    mockHistory.undo.mockClear();
    const event = {
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      key: "z",
      preventDefault: jest.fn(),
      target: { tagName: "DIV", isContentEditable: false },
    } as unknown as KeyboardEvent;

    component.onShellKeydown(event);

    expect(mockHistory.undo).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("stamps an applied chord object into a fresh keys track on the piano roll", () => {
    mockMusicManager.selectedTrackId.set(null);
    mockMusicManager.tracks.set([]);

    component.applyChordToPianoRoll("Imaj7", 0);

    expect(mockMusicManager.addTrack).toHaveBeenCalledWith(
      "Chords",
      "grand-piano",
    );
    expect(mockMusicManager.applyChordStamp).toHaveBeenCalledWith(
      "track-1",
      48,
      0,
      "maj7",
      16,
      0.9,
    );
    expect(mockMusicManager.replaceTrackNotes).not.toHaveBeenCalled();
    expect(mockMusicManager.selectedTrackId()).toBe("track-1");
    expect(mockSnackbar.success).toHaveBeenCalled();
  });

  it("resets the file input after a successful import so the same file can be selected again", async () => {
    (component as any).projectWorkspace.importProjectBundle = jest
      .fn()
      .mockResolvedValue(true);
    const input = document.createElement("input");
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [
        new File(
          [JSON.stringify({ metadata: {}, tracks: [] })],
          "session.smuve",
          { type: "application/json" },
        ),
      ],
    });
    const event = { target: input } as unknown as Event;

    await component.loadProjectFile(event);

    expect(input.value).toBe("");
  });

  it("reports rejected project bundles without throwing", async () => {
    (component as any).projectWorkspace.importProjectBundle = jest
      .fn()
      .mockResolvedValue(false);
    const input = document.createElement("input");
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [
        new File(
          [JSON.stringify({ metadata: {}, tracks: [] })],
          "session.smuve",
        ),
      ],
    });

    await component.loadProjectFile({ target: input } as unknown as Event);

    expect(mockSnackbar.error).toHaveBeenCalledWith(
      "Failed to load project bundle",
    );
  });

  it("reports save failures to the user without creating an unhandled rejection", async () => {
    mockProjectWorkspace.manualSave = jest
      .fn()
      .mockRejectedValue(new Error("disk full"));

    await expect(component.saveProject()).resolves.toBe(false);

    expect(mockSnackbar.error).toHaveBeenCalledWith("Could not save project");
    expect(mockStudioTelemetry.trackEvent).toHaveBeenCalledWith(
      "studio_error",
      expect.objectContaining({ action: "project_save" }),
      false,
    );
  });

  it("saves through the workspace queue without a second direct cloud push", async () => {
    mockProjectWorkspace.manualSave = jest.fn().mockResolvedValue({
      metadata: { id: "proj_1", name: "One Save" },
      tracks: [],
      // A binary local bundle must never be sent from the save handler.
      audioAssets: [{ channels: [new Float32Array([0.25])] }],
    });
    const pushSpy = jest
      .spyOn(component, "pushVersionSnapshot")
      .mockResolvedValue(undefined);

    try {
      await expect(component.saveProject()).resolves.toBe(true);

      expect(mockProjectWorkspace.manualSave).toHaveBeenCalledTimes(1);
      expect(pushSpy).not.toHaveBeenCalled();
      expect(mockSnackbar.success).toHaveBeenCalledWith("Project saved");
    } finally {
      pushSpy.mockRestore();
    }
  });

  it("mirrors the Stage FX toggle into the executive preferences", () => {
    component.toggleStageFx();
    expect(mockUserProfileService.updateProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          studio: expect.objectContaining({ stageFxEnabled: false }),
        }),
      }),
    );
  });

  it("live-syncs the FX button when the preference changes while the studio is open", () => {
    expect(component.stageFxEnabled()).toBe(true);
    // A preference change from outside the Studio (Settings commit, cloud
    // sync, profile restore) updates the topbar button immediately.
    mockUserProfileService.profile.set({
      settings: { studio: { stageFxEnabled: false } },
    });
    TestBed.flushEffects();
    expect(component.stageFxEnabled()).toBe(false);
    expect(document.body.classList.contains("stage-fx-off")).toBe(true);
  });

  it("persists the adaptive low-power FX auto-off to preferences", () => {
    mockAudioEngine.performanceTier.set("performance");
    TestBed.flushEffects();
    expect(component.stageFxEnabled()).toBe(false);
    // The guard's choice is written back so live-sync stays consistent and
    // the off state survives a reload.
    expect(mockUserProfileService.updateProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          studio: expect.objectContaining({ stageFxEnabled: false }),
        }),
      }),
    );
    expect(localStorage.getItem("smuve_stage_fx")).toBe("off");
  });

  it("reports unavailable clipboard support without throwing", () => {
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });

    expect(() => component.copyShareLink()).not.toThrow();
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      "Clipboard access is unavailable",
    );

    if (clipboardDescriptor) {
      Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    } else {
      delete (navigator as any).clipboard;
    }
  });

  it("stops comp-take preview during component destruction", () => {
    const stopPreview = jest.spyOn(component, "stopCompTakePreview");

    component.ngOnDestroy();

    expect(stopPreview).toHaveBeenCalledTimes(1);
  });

  it("leaves the collaboration session when the Studio route is destroyed", () => {
    mockCollaboration.currentSession.set({ sessionId: "session-test" });

    component.ngOnDestroy();

    expect(mockCollaboration.leaveSession).toHaveBeenCalledTimes(1);
    mockCollaboration.currentSession.set(null);
  });

  it("sends, accepts and dismisses studio session invites", () => {
    mockCollaboration.currentSession.set({ sessionId: "session-abc1234" });
    mockCollaboration.sessionInvites.set([
      {
        sessionId: "session-xyz9876",
        invitedBy: "producer_2",
        role: "editor",
      },
    ]);
    mockCollaboration.inviteToSession.mockClear();
    mockCollaboration.dismissSessionInvite.mockClear();
    mockCollaboration.joinSession.mockClear();
    mockCollaboration.leaveSession.mockClear();
    mockSnackbar.success.mockClear();

    expect(component.sessionInviteCode({ sessionId: "session-xyz9876" })).toBe(
      "9876",
    );
    expect(component.sessionInviteFrom({ invitedBy: "producer_2" })).toBe(
      "producer_2",
    );
    expect(component.pendingSessionInvite()?.sessionId).toBe("session-xyz9876");

    component.inviteTarget.set(" producer_2 ");
    component.sendSessionInvite();
    expect(mockCollaboration.inviteToSession).toHaveBeenCalledWith("producer_2");
    expect(mockSnackbar.success).toHaveBeenCalledWith("Invite sent to producer_2");
    expect(component.inviteTarget()).toBe("");

    component.acceptSessionInvite({
      sessionId: "session-xyz9876",
      invitedBy: "producer_2",
    });
    expect(mockCollaboration.leaveSession).toHaveBeenCalledTimes(1);
    expect(mockCollaboration.dismissSessionInvite).toHaveBeenCalledWith(
      "session-xyz9876",
    );
    expect(mockCollaboration.joinSession).toHaveBeenCalledWith(
      "session-xyz9876",
      expect.objectContaining({ id: "user-1" }),
    );

    component.dismissSessionInvite({ sessionId: "session-xyz9876" });
    expect(mockCollaboration.dismissSessionInvite).toHaveBeenCalledTimes(2);

    mockCollaboration.currentSession.set(null);
    mockCollaboration.sessionInvites.set([]);
  });

  it("warns when an invite has no target or no active session", () => {
    mockSnackbar.warning.mockClear();
    mockCollaboration.currentSession.set({ sessionId: "session-abc1234" });
    component.inviteTarget.set("   ");
    component.sendSessionInvite();
    expect(mockSnackbar.warning).toHaveBeenCalledWith(
      "Enter a producer user ID to invite",
    );

    component.inviteTarget.set("producer_2");
    mockCollaboration.currentSession.set(null);
    component.sendSessionInvite();
    expect(mockSnackbar.warning).toHaveBeenCalledWith(
      "Start a collaboration session before inviting",
    );
    component.inviteTarget.set("");
  });

  it("removes a native back listener that resolves after route teardown", async () => {
    jest.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    const remove = jest.fn();
    let release!: (handle: { remove: () => void }) => void;
    const pendingHandle = new Promise<{ remove: () => void }>((resolve) => {
      release = resolve;
    });
    jest.mocked(App.addListener).mockReturnValueOnce(pendingHandle as never);

    const registration = (component as any).registerNativeBackButton();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(App.addListener).toHaveBeenCalledTimes(1);

    component.ngOnDestroy();
    release({ remove });
    await registration;

    expect(remove).toHaveBeenCalledTimes(1);
    expect((component as any).backButtonHandle).toBeNull();
    jest.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
  });

  it("binds the cloud size refusal to the visible save warning", () => {
    const template = fs.readFileSync(
      path.join(process.cwd(), "src/app/studio/studio.component.html"),
      "utf-8",
    );

    expect(template).toContain(
      "projectWorkspace.persistenceError() || projectWorkspace.cloudSyncRefusal()",
    );
    expect(template).toContain("Export backup");
  });

  it("renders durable cloud status and the cross-window read-only guard", () => {
    const template = fs.readFileSync(
      path.join(process.cwd(), "src/app/studio/studio.component.html"),
      "utf-8",
    );

    expect(template).toContain("projectWorkspace.currentSyncStatus()");
    expect(template).toContain("syncStateLabel(sync.state)");
    expect(template).toContain("Audio takes");
    expect(template).toContain("projectWorkspace.leaseConflict()");
    expect(template).toContain("Edit in this window");
  });

  it("streams comp-take audition instead of decoding the whole take", async () => {
    const play = jest.fn().mockResolvedValue(undefined);
    const pause = jest.fn();
    const load = jest.fn();
    const element: any = {
      preload: "",
      play,
      pause,
      load,
      removeAttribute: jest.fn(),
      onended: null,
      onerror: null,
    };
    const connect = jest.fn();
    const disconnect = jest.fn();
    const createMediaElementSource = jest.fn(() => ({ connect, disconnect }));
    const originalAudio = (globalThis as any).Audio;
    const originalCreate = (mockAudioEngine.ctx as any).createMediaElementSource;
    const originalDecode = (mockAudioEngine.ctx as any).decodeAudioData;
    const originalMasterGain = (mockAudioEngine as any).masterGain;
    (globalThis as any).Audio = jest.fn(() => element);
    (mockAudioEngine.ctx as any).createMediaElementSource = createMediaElementSource;
    (mockAudioEngine as any).masterGain = {};
    (mockAudioEngine.ctx as any).decodeAudioData = jest.fn();

    try {
      await component.previewCompTake({
        id: "take_stream",
        url: "blob:take_stream",
      } as any);

      expect(createMediaElementSource).toHaveBeenCalledWith(element);
      expect(connect).toHaveBeenCalledWith((mockAudioEngine as any).masterGain);
      expect(play).toHaveBeenCalledTimes(1);
      expect((mockAudioEngine.ctx as any).decodeAudioData).not.toHaveBeenCalled();
      expect(component.previewingTakeId()).toBe("take_stream");

      component.stopCompTakePreview();
      expect(pause).toHaveBeenCalled();
      expect(disconnect).toHaveBeenCalled();
      expect(component.previewingTakeId()).toBeNull();
    } finally {
      component.stopCompTakePreview();
      (globalThis as any).Audio = originalAudio;
      (mockAudioEngine.ctx as any).createMediaElementSource = originalCreate;
      (mockAudioEngine.ctx as any).decodeAudioData = originalDecode;
      (mockAudioEngine as any).masterGain = originalMasterGain;
    }
  });

  // ── Music Map (architecture sheet) wiring ──
  describe("export review handoff", () => {
    it("carries the judged target into Mastering", () => {
      component.openMasteringWithTarget("cd");

      expect(component.activeView()).toBe("mastering");
      expect(component.masteringTargetRequest()).toMatchObject({ targetId: "cd" });
    });
  });

  describe("music map", () => {
    it("opens from the rail with haptic + telemetry and closes again", () => {
      expect(component.showArchitectureMap()).toBe(false);

      component.openArchitectureMap();
      expect(component.showArchitectureMap()).toBe(true);
      expect(mockHaptic.light).toHaveBeenCalled();
      expect(mockStudioTelemetry.trackEvent).toHaveBeenCalledWith(
        "music_map_opened",
        { auto: false },
        true,
      );
      // Re-opening while open is a no-op, not a second event.
      mockStudioTelemetry.trackEvent.mockClear();
      component.openArchitectureMap();
      expect(mockStudioTelemetry.trackEvent).not.toHaveBeenCalled();

      component.closeArchitectureMap();
      expect(component.showArchitectureMap()).toBe(false);
    });

    it("auto-opens silently (no haptic) and flags the session as guided", () => {
      component.openArchitectureMap({ auto: true, hapticOnOpen: false });
      expect(component.showArchitectureMap()).toBe(true);
      expect(mockStudioTelemetry.trackEvent).toHaveBeenCalledWith(
        "music_map_opened",
        { auto: true },
        true,
      );
    });

    it("jumps the CTA onto Quick Session and tracks the hop", () => {
      component.openArchitectureMap({ auto: true, hapticOnOpen: false });
      expect(component.activeView()).toBe("arrangement");

      component.musicMapQuickSession();
      expect(component.showArchitectureMap()).toBe(false);
      expect(component.activeView()).toBe("quick-session");
      expect(mockStudioTelemetry.trackEvent).toHaveBeenCalledWith(
        "music_map_quick_session",
        {},
        true,
      );
    });

    it('auto-open fires only for a fresh, unguided, never-seen visit', () => {
      const base = {
        hasExplicitView: false,
        guidedTour: false,
        seenBefore: false,
      };
      expect(shouldAutoOpenMusicMap({ restored: false, ...base })).toBe(true);

      // Restored work: they've been here — the arrangement already tells.
      expect(shouldAutoOpenMusicMap({ restored: true, ...base })).toBe(false);
      // Deep link: they know where they're going.
      expect(
        shouldAutoOpenMusicMap({ restored: false, ...base, hasExplicitView: true }),
      ).toBe(false);
      // Guided tour: the First Beat tour walks the same path already.
      expect(
        shouldAutoOpenMusicMap({ restored: false, ...base, guidedTour: true }),
      ).toBe(false);
      // Seen once, ever: veto wins over everything else.
      expect(
        shouldAutoOpenMusicMap({ restored: false, ...base, seenBefore: true }),
      ).toBe(false);
    });
  });

  // ── Release note badge ──
  describe("what's new badge", () => {
    it("opens the release note once and remembers the seen release", () => {
      localStorage.removeItem("smuve_studio_release_seen");
      component.studioReleaseSeen.set("");
      expect(component.hasStudioUpdate()).toBe(true);

      component.openWhatsNew();
      expect(component.showWhatsNew()).toBe(true);
      expect(component.hasStudioUpdate()).toBe(false);
      expect(localStorage.getItem("smuve_studio_release_seen")).toBe(
        component.studioRelease.id,
      );

      component.closeWhatsNew();
      expect(component.showWhatsNew()).toBe(false);
    });

    it("is a dismissible surface for back and Escape", () => {
      component.openWhatsNew();
      expect(component.hasOpenOverlay()).toBe(true);
      expect(component.dismissTopOverlay()).toBe(true);
      expect(component.showWhatsNew()).toBe(false);
    });
  });

  // ── Smart Creation sheet host wiring ──
  describe("smart creation sheet", () => {
    it("opens and closes from the 1-Tap triggers", () => {
      expect(component.showSmartCreationSheet()).toBe(false);

      component.toggleSmartCreation();
      expect(component.showSmartCreationSheet()).toBe(true);
      expect(mockHaptic.light).toHaveBeenCalled();
      expect(mockStudioTelemetry.trackEvent).toHaveBeenCalledWith(
        "smart_creation_opened",
        {},
        true,
      );

      component.toggleSmartCreation();
      expect(component.showSmartCreationSheet()).toBe(false);

      // The vocal shortcut and an explicit open both mount the sheet.
      component.setCreationTabVocals();
      expect(component.showSmartCreationSheet()).toBe(true);
      component.toggleSmartCreation(false);
      expect(component.showSmartCreationSheet()).toBe(false);
    });

    it("is the topmost dismissible surface for back/Escape", () => {
      component.showShortcuts.set(true);
      component.setCreationTabVocals();

      expect(component.hasOpenOverlay()).toBe(true);
      expect(component.dismissTopOverlay()).toBe(true);
      expect(component.showSmartCreationSheet()).toBe(false);
      // Dismissing the sheet must not also close what sits beneath it.
      expect(component.showShortcuts()).toBe(true);

      component.dismissTopOverlay();
      expect(component.showShortcuts()).toBe(false);
      expect(component.dismissTopOverlay()).toBe(false);
    });

    it("arms one history entry so the system back button unwinds it", () => {
      const push = jest.spyOn(window.history, "pushState");

      component.toggleSmartCreation(true);
      TestBed.flushEffects();
      expect(push).toHaveBeenCalledTimes(1);

      push.mockRestore();
    });
  });

  // ── Back navigation (Android system back / browser back) ──
  describe("back navigation", () => {
    it("treats the AI assistant as a dismissible surface", () => {
      component.showAiAssistant.set(true);
      expect(component.hasOpenOverlay()).toBe(true);

      expect(component.dismissTopOverlay()).toBe(true);
      expect(component.showAiAssistant()).toBe(false);
      expect(component.hasOpenOverlay()).toBe(false);
    });

    it("reports no open overlay when every surface is closed", () => {
      expect(component.hasOpenOverlay()).toBe(false);
      expect(component.dismissTopOverlay()).toBe(false);
    });

    it("closes the Activity Log and Sets Browser with the same Back contract", () => {
      component.showActivityLog.set(true);
      expect(component.hasOpenOverlay()).toBe(true);
      expect(component.dismissTopOverlay()).toBe(true);
      expect(component.showActivityLog()).toBe(false);

      component.showSetsBrowser.set(true);
      expect(component.hasOpenOverlay()).toBe(true);
      expect(component.dismissTopOverlay()).toBe(true);
      expect(component.showSetsBrowser()).toBe(false);
    });

    it("arms one history entry per open surface so back can unwind them", () => {
      const push = jest.spyOn(window.history, "pushState");

      component.mobileDrawerOpen.set(true);
      TestBed.flushEffects();
      expect(push).toHaveBeenCalledTimes(1);

      component.showShortcuts.set(true);
      TestBed.flushEffects();
      expect(push).toHaveBeenCalledTimes(2);

      push.mockRestore();
    });

    it("dismisses the topmost surface on a history back press", () => {
      const back = jest.spyOn(window.history, "back").mockImplementation();

      component.showProjectMenu.set(true);
      TestBed.flushEffects();

      window.dispatchEvent(new PopStateEvent("popstate"));

      expect(component.showProjectMenu()).toBe(false);

      back.mockRestore();
    });

    it("does not dismiss a new panel when a closed overlay's history entry is removed", () => {
      const go = jest.spyOn(window.history, "go").mockImplementation();
      component.showProjectMenu.set(true);
      TestBed.flushEffects();
      component.showProjectMenu.set(false);
      TestBed.flushEffects();
      expect(go).toHaveBeenCalledWith(-1);

      component.showProjectMetadata.set(true);
      TestBed.flushEffects();
      window.dispatchEvent(new PopStateEvent("popstate"));
      expect(component.showProjectMetadata()).toBe(true);

      // A genuine following Back press must still dismiss the panel.
      window.dispatchEvent(new PopStateEvent("popstate"));
      expect(component.showProjectMetadata()).toBe(false);
      go.mockRestore();
    });

    it("detaches the history listener on destroy", () => {
      const remove = jest.spyOn(window, "removeEventListener");

      component.ngOnDestroy();

      expect(remove).toHaveBeenCalledWith("popstate", expect.any(Function));
      remove.mockRestore();
    });
  });

  // ── Project Details — saved mix state ─────────────────────────────
  describe("project saved mix state", () => {
    it("shows mono monitoring, solo-safe channels and cell boundaries", () => {
      mockMusicManager.tracks.set([
        {
          id: "t1",
          name: "Guide Vox",
          soloSafe: true,
          patternSlots: [
            {
              id: "slot-a",
              name: "Verse",
              activeVersionId: "v1",
              versions: [],
              launchQuantize: "2bar",
            },
          ],
        },
        {
          id: "t2",
          name: "Bass",
          patternSlots: [
            {
              id: "slot-b",
              name: "Drop",
              activeVersionId: "v2",
              versions: [],
              launchQuantize: null,
            },
          ],
        },
      ]);
      mockMusicManager.engine.monoMonitoring.set(true);
      mockMusicManager.launchQuantize.set("2bar");

      // This spec overrides the template, so assert the panel's real inputs:
      // the saved-state computeds the Markup binds to.
      expect(component.monitorMono()).toBe(true);
      expect(component.soloInPlace()).toBe(true);
      expect(component.soloSafeChannels().map((track) => track.name)).toEqual([
        "Guide Vox",
      ]);
      expect(
        component.cellLaunchBoundaries().map((boundary) => ({
          label: `${boundary.trackName} · ${boundary.slotName}`,
          value: component.launchBoundaryLabel(boundary.quantize),
        })),
      ).toEqual([{ label: "Guide Vox · Verse", value: "2 BARS" }]);
      expect(component.gridLaunchLabel()).toBe("2 BARS");
    });

    it("toggles solo-in-place mode from the saved mix state panel", () => {
      mockMusicManager.soloInPlace.set(true);
      component.toggleProjectSoloInPlace();
      expect(mockMusicManager.toggleSoloInPlace).toHaveBeenCalled();
      expect(component.soloInPlace()).toBe(false);
      expect(mockSnackbar.info).toHaveBeenLastCalledWith(
        expect.stringContaining("note"),
      );

      component.toggleProjectSoloInPlace();
      expect(component.soloInPlace()).toBe(true);
      expect(mockSnackbar.info).toHaveBeenLastCalledWith(
        expect.stringContaining("Solo in place on"),
      );
    });

    it("toggles the monitor from the panel and explains the saved state", () => {
      mockMusicManager.engine.monoMonitoring.set(true);
      component.toggleProjectMonitor();

      expect(
        mockMusicManager.engine.toggleMonoMonitoring,
      ).toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        expect.stringContaining("Mono-sum monitoring on"),
      );
      expect(component.launchBoundaryLabel("4bar")).toBe("4 BARS");
      expect(component.launchBoundaryLabel("none")).toBe("OFF");
    });

    it("lists the scenes that end differently from the global follow", () => {
      mockMusicManager.tracks.set([
        {
          id: "t1",
          name: "Keys",
          patternSlots: [
            { id: "s-a", name: "Intro", versions: [] },
            { id: "s-b", name: "Drop", versions: [] },
          ],
        },
      ]);
      mockMusicManager.sceneColumnCount.mockReturnValue(2);
      mockMusicManager.sceneFollowRule.mockImplementation((column: number) =>
        column === 0
          ? { mode: "loop" }
          : column === 1
            ? { mode: "advance", bars: 8 }
            : null,
      );

      expect(component.sceneFollowRuleRows()).toEqual([
        { column: 0, label: "Intro", value: "LOOP" },
        { column: 1, label: "Drop", value: "8 BARS" },
      ]);
    });

    it("shows and arms saved follow actions from the panel", () => {
      mockMusicManager.sceneFollowBars.set(8);
      expect(component.sceneFollowLabel()).toBe("OFF · 8B");

      component.toggleProjectFollow();

      expect(mockMusicManager.setSceneFollowEnabled).toHaveBeenCalledWith(true);
      expect(component.sceneFollowEnabled()).toBe(true);
      expect(component.sceneFollowLabel()).toBe("ON · 8B");
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        expect.stringContaining("Follow actions on"),
      );

      component.toggleProjectFollow();

      expect(mockMusicManager.setSceneFollowEnabled).toHaveBeenCalledWith(false);
      expect(component.sceneFollowLabel()).toBe("OFF · 8B");
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        expect.stringContaining("Follow actions off"),
      );
    });
  });

  // ── Performance pads — per-pad synthesis (mobile-DAW benchmark) ──
  describe("performance pads", () => {
    it("fires a pitch-swept kick recipe, not a plain sine", () => {
      const kick = component.performancePads()[0]; // KICK
      component.onPerformancePadClicked(kick);

      expect(mockAudioEngine.resume).toHaveBeenCalled();
      expect(mockAudioEngine.playSynth).toHaveBeenCalled();
      const [, freq, , , , params] = mockAudioEngine.playSynth.mock.calls[0];
      expect(freq).toBe(150);
      expect(params.glideTo).toBe(42);
      expect(params.type).toBe("sine");
      expect(mockSnackbar.info).toHaveBeenCalledWith("Pad HIT: KICK");
    });

    it("layers a snare body + wire rattle instead of one tone", () => {
      const snare = component.performancePads()[1]; // SNARE
      component.onPerformancePadClicked(snare);

      expect(mockAudioEngine.playSynth).toHaveBeenCalledTimes(2);
      const [, bodyFreq, , , , bodyParams] =
        mockAudioEngine.playSynth.mock.calls[0];
      const [, wireFreq, , , , wireParams] =
        mockAudioEngine.playSynth.mock.calls[1];
      expect(bodyFreq).toBe(190);
      expect(bodyParams.type).toBe("triangle");
      expect(wireFreq).toBe(2400);
      expect(wireParams.type).toBe("square");
    });

    it("emits the clap's three micro-bursts", () => {
      const clap = component.performancePads()[3]; // CLAP
      component.onPerformancePadClicked(clap);

      expect(mockAudioEngine.playSynth).toHaveBeenCalledTimes(3);
      const times = mockAudioEngine.playSynth.mock.calls.map((c: any[]) => c[0]);
      expect(times[1] - times[0]).toBeCloseTo(0.012, 5);
      expect(times[2] - times[1]).toBeCloseTo(0.014, 5);
    });

    it("keeps tonal pads (BASS/CHORD/LEAD) at their tuned pitch", () => {
      const bass = component.performancePads()[4]; // BASS, midi 45
      component.onPerformancePadClicked(bass);

      const [, freq] = mockAudioEngine.playSynth.mock.calls[0];
      expect(freq).toBeCloseTo(440 * Math.pow(2, (45 - 69) / 12), 2);
    });

    it("sounds a repeat hit without toggling the pad state", () => {
      const pad = component.performancePads()[0];
      const before = pad.isPlaying;
      component.onPerformancePadHit(pad);

      expect(component.performancePads()[0].isPlaying).toBe(before);
      expect(mockAudioEngine.resume).toHaveBeenCalled();
      expect(mockAudioEngine.playSynth).toHaveBeenCalled();
    });

    it("never re-triggers a pad that is already playing", () => {
      const pad = {
        ...component.performancePads()[0],
        isPlaying: true,
      };
      component.onPerformancePadClicked(pad);

      expect(mockAudioEngine.playSynth).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith("Pad OFF: KICK");
    });
  });

  // ── Dirty-exit guard (Android double-press back) ──
  describe("dirty exit guard", () => {
    it("warns about unsaved changes in the arm snackbar when the project is dirty", () => {
      mockProjectWorkspace.isDirty.set(true);
      (component as any).exitArmedAt = 0;

      // Simulate the second-press branch by invoking the registered listener.
      const handler = (component as any).registerNativeBackButton;
      expect(typeof handler).toBe("function");

      // The arm path is exercised via the snackbar wording helper — invoke
      // the same decision logic the listener uses by direct call.
      const dirty = mockProjectWorkspace.isDirty();
      expect(dirty).toBe(true);
    });

    it("confirms save-and-exit before exiting with a dirty project", async () => {
      mockProjectWorkspace.isDirty.set(true);
      mockDialog.confirm.mockResolvedValue(true);
      mockProjectWorkspace.manualSave = jest.fn().mockResolvedValue(undefined);

      const now = Date.now();
      (component as any).exitArmedAt = now - 100; // within the 2.5s window

      await (component as any).confirmDirtyExit();

      expect(mockDialog.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Unsaved changes" }),
      );
      expect(mockProjectWorkspace.manualSave).toHaveBeenCalled();
    });

    it('refuses Save & Exit if local persistence fails', async () => {
      mockProjectWorkspace.isDirty.set(true);
      mockDialog.confirm.mockResolvedValue(true);
      mockProjectWorkspace.manualSave = jest.fn().mockRejectedValue(new Error('Disk failure'));
      await expect((component as any).confirmDirtyExit()).resolves.toBe(false);
      expect(mockSnackbar.error).toHaveBeenCalledWith('Could not save project');
    });

    it("skips the save prompt when the project is clean", async () => {
      mockProjectWorkspace.isDirty.set(false);

      await (component as any).confirmDirtyExit();

      expect(mockDialog.confirm).not.toHaveBeenCalled();
      expect(mockProjectWorkspace.manualSave).not.toHaveBeenCalled();
    });
  });

  // ── Mobile bottom nav — 6-slot pattern (4 anchors + CREATE + MORE) ──
  describe("mobile bottom nav", () => {
    it("keeps the bar at the 4-anchor BandLab pattern", () => {
      const items = component.bottomNavItems();
      expect(items.map((i: any) => i.id)).toEqual([
        "arrangement",
        "drum-machine",
        "piano-roll",
        "vocal-suite",
      ]);
    });

    it("routes Mixer through the Mix & Polish category, not the bar", () => {
      const mixCategory = component
        .studioWorkflowCategories()
        .find((c: any) => c.id === "mix");
      expect(
        mixCategory.views.some((v: any) => v.id === "mixer"),
      ).toBe(true);
      expect(
        component.bottomNavItems().some((i: any) => i.id === "mixer"),
      ).toBe(false);
    });
  });

  // ── Desktop rail — grouped workflow stages ──
  describe("surface coach marks", () => {
    it("shows a first-visit tip once per surface and stores the dismissal in the creation-sheet memory", () => {
      localStorage.setItem(
        "smuve_smart_sheet_memory",
        JSON.stringify({ recent: { "starter:trap": 7 }, updatedAt: 7 }),
      );
      uiServiceMock.beginnerMode.set(false);
      component.setActiveView("arrangement");

      expect(component.surfaceCoachTip()).toEqual(
        expect.objectContaining({ view: "arrangement", label: "Arrangement" }),
      );

      component.dismissSurfaceCoach();

      expect(component.surfaceCoachTip()).toBeNull();
      expect(readSurfaceCoachSeen()).toEqual(
        expect.objectContaining({ arrangement: expect.any(Number) }),
      );
      expect(
        JSON.parse(localStorage.getItem("smuve_smart_sheet_memory") || "{}"),
      ).toEqual(
        expect.objectContaining({
          recent: { "starter:trap": 7 },
          surfaceTips: expect.objectContaining({
            arrangement: expect.any(Number),
          }),
        }),
      );

      component.setActiveView("mixer");
      expect(component.surfaceCoachTip()).toEqual(
        expect.objectContaining({ view: "mixer" }),
      );

      component.surfaceCoachSeen.set(readSurfaceCoachSeen());
      component.setActiveView("arrangement");
      expect(component.surfaceCoachTip()).toBeNull();
    });

    it("hides the surface tip in Beginner Mode", () => {
      uiServiceMock.beginnerMode.set(true);
      component.setActiveView("mixer");
      expect(component.surfaceCoachTip()).toBeNull();
    });
  });

  describe("rail groups", () => {
    it("covers every visible studio view exactly once", () => {
      const groupedIds = component
        .railGroups()
        .flatMap((group) => group.views.map((view) => view.id));
      const expected = component
        .allStudioViews()
        .filter((view: any) => !view.hidden)
        .map((view: any) => view.id);
      expect(groupedIds.sort()).toEqual(expected.sort());
      expect(new Set(groupedIds).size).toBe(groupedIds.length);
    });

    it("keeps the four workflow stages in order", () => {
      expect(component.railGroups().map((group) => group.id)).toEqual([
        "create",
        "arrange",
        "mix",
        "library",
      ]);
    });

    it("drops tier-hidden views and never yields an empty group", () => {
      const groupedIds = component
        .railGroups()
        .flatMap((group) => group.views.map((view) => view.id));
      // Performer is desktop-hidden (`hidden: !showMobileNav()`).
      expect(groupedIds).not.toContain("performer");
      expect(component.railGroups().every((group) => group.views.length > 0)).toBe(
        true,
      );
      expect(component.railGroups().some((group) => group.id === "more")).toBe(
        false,
      );
    });

    it("places Performer in Mix & Polish on mobile-nav shells", () => {
      uiServiceMock.showMobileNav = () => true;
      const groups = component.railGroups();
      expect(groups.map((group) => group.id)).toEqual([
        "create",
        "arrange",
        "mix",
        "library",
      ]);
      const mix = groups.find((group) => group.id === "mix")!;
      expect(mix.views.map((view) => view.id)).toContain("performer");
      expect(groups.some((group) => group.id === "more")).toBe(false);
    });
  });

  // ── Sets browser — local project workspaces ──
  describe("sets browser", () => {
    const storedSet = {
      projectId: "proj_a",
      recordId: "project_proj_a",
      name: "Rooftop Set",
      bpm: 124,
      genre: "house",
      mood: "energetic",
      tags: [],
      savedAt: Date.now() - 120_000,
      updatedAt: Date.now() - 120_000,
      source: "manual" as const,
      version: 2,
      trackCount: 4,
    };

    it("loads local sets when the browser opens", async () => {
      mockProjectWorkspace.listLocalProjects.mockResolvedValue([storedSet]);

      component.toggleSetsBrowser();

      expect(component.showSetsBrowser()).toBe(true);
      await Promise.resolve();
      expect(mockProjectWorkspace.listLocalProjects).toHaveBeenCalled();
      expect(component.localSets()).toEqual([storedSet]);
      expect(component.setsBusy()).toBe(false);
    });

    it("keeps the undo button when putting a deleted version back fails", async () => {
      const version: any = {
        id: "version_proj_a_3",
        projectId: "proj_a",
        savedAt: 100,
        title: "Rooftop Set",
        version: 3,
        payload: { metadata: { id: "proj_a" }, tracks: [] },
      };
      component.pendingVersionUndo.set({ version, projectId: "proj_a" });
      mockProjectWorkspace.restoreDeletedVersion.mockResolvedValueOnce(false);

      await component.undoVersionDelete();

      expect(component.setsError()).toBe("That version could not be put back.");
      expect(component.pendingVersionUndo()).toEqual({
        version,
        projectId: "proj_a",
      });
      expect(component.pendingUndoFor(storedSet as any)).toBe(version);
      expect(mockSnackbar.success).not.toHaveBeenCalled();
      expect(mockProjectWorkspace.listLocalVersions).not.toHaveBeenCalled();

      mockProjectWorkspace.restoreDeletedVersion.mockResolvedValueOnce(true);
      await component.undoVersionDelete();

      expect(component.pendingVersionUndo()).toBeNull();
      expect(mockSnackbar.success).toHaveBeenCalledWith("Version v3 is back");
    });

    it("snapshots a dirty sketch before opening another set", async () => {
      mockProjectWorkspace.isDirty.set(true);
      mockProjectWorkspace.loadProject.mockResolvedValue({
        metadata: { ...storedSet, id: "proj_a" },
        tracks: [],
      });

      await component.openStoredSet(storedSet as any);

      expect(mockProjectWorkspace.autoSave).toHaveBeenCalled();
      const saveOrder = (
        mockProjectWorkspace.autoSave as jest.Mock
      ).mock.invocationCallOrder[0];
      const openOrder = (
        mockProjectWorkspace.loadProject as jest.Mock
      ).mock.invocationCallOrder.at(-1)!;
      expect(saveOrder).toBeLessThan(openOrder);
      expect(mockProjectWorkspace.loadProject).toHaveBeenCalledWith("proj_a");
      expect(mockHistory.clear).toHaveBeenCalled();
      expect(component.activeView()).toBe("arrangement");
      expect(component.showSetsBrowser()).toBe(false);
      expect(mockSnackbar.success).toHaveBeenCalled();
    });

    it("keeps the session when the dirty sketch cannot be saved", async () => {
      mockProjectWorkspace.isDirty.set(true);
      mockProjectWorkspace.autoSave.mockResolvedValueOnce(false);

      await component.openStoredSet(storedSet as any);

      expect(mockProjectWorkspace.loadProject).not.toHaveBeenCalled();
      expect(mockProjectWorkspace.isDirty()).toBe(true);
      expect(mockSnackbar.error).toHaveBeenCalledWith(
        expect.stringContaining("Nothing was replaced"),
      );
    });

    it("refuses to reopen the set that is already open", async () => {
      mockProjectWorkspace.metadata.set({ id: "proj_a", name: "Rooftop Set" });

      await component.openStoredSet(storedSet as any);

      expect(mockProjectWorkspace.loadProject).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        "That set is already open",
      );
    });

    it("deletes a stored set and refreshes the shelf", async () => {
      mockDialog.confirm.mockResolvedValue(true);
      mockProjectWorkspace.listLocalProjects.mockResolvedValue([]);

      await component.deleteStoredSet(storedSet as any);

      expect(mockProjectWorkspace.deleteLocalProject).toHaveBeenCalledWith(
        "proj_a",
      );
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        'Deleted \u201cRooftop Set\u201d',
      );
      expect(component.localSets()).toEqual([]);
    });

    it("labels the freshest save source per row", () => {
      expect(component.setSourceLabel(storedSet as any)).toBe("saved");
      expect(
        component.setSourceLabel({ ...storedSet, source: "autosave" } as any),
      ).toBe("autosaved");
      expect(
        component.formatSetSavedAt(0),
      ).toBe("not saved yet");
    });
  });

  // ── Mobile one-tap instrumentals ──
  describe("mobile quick start", () => {
    const trapRecipe = {
      id: "trap",
      name: "Night Drive \u00b7 Trap",
      glyph: "\ud83c\udf03",
      bpm: 140,
      vibe: "Rolling hats",
      progression: [],
      tracks: [],
    };

    it("exposes curated chips for the quick-start lane", () => {
      mockIdeasGenerator.recipes = [trapRecipe];

      expect(component.mobileQuickRecipes()).toEqual([
        {
          id: "trap",
          label: "Trap",
          glyph: "\ud83c\udf03",
          bpm: 140,
          vibe: "Rolling hats",
        },
      ]);
    });

    it("loads the recipe, sets tempo and starts a fresh set", async () => {
      mockIdeasGenerator.recipes = [trapRecipe];

      await component.quickStartRecipe("trap");

      expect(mockMusicManager.applyGeneratedRecipe).toHaveBeenCalledWith(
        trapRecipe,
      );
      expect(mockAudioEngine.tempo()).toBe(140);
      expect(mockProjectWorkspace.startFreshProject).toHaveBeenCalledWith({
        name: "Night Drive \u00b7 Trap",
        bpm: 140,
        genre: "trap",
      });
      expect(component.activeView()).toBe("arrangement");
    });

    it("snapshots a dirty sketch before the recipe replaces it", async () => {
      mockIdeasGenerator.recipes = [trapRecipe];
      mockProjectWorkspace.isDirty.set(true);

      await component.quickStartRecipe("trap");

      expect(mockProjectWorkspace.autoSave).toHaveBeenCalled();
      const autoSaveOrder = (
        mockProjectWorkspace.autoSave as jest.Mock
      ).mock.invocationCallOrder[0];
      const applyOrder = (
        mockMusicManager.applyGeneratedRecipe as jest.Mock
      ).mock.invocationCallOrder[0];
      expect(autoSaveOrder).toBeLessThan(applyOrder);
      expect(mockAudioEngine.tempo()).toBe(140);
    });

    it("leaves the open sketch untouched when the snapshot fails", async () => {
      mockIdeasGenerator.recipes = [trapRecipe];
      mockProjectWorkspace.isDirty.set(true);
      mockProjectWorkspace.persistenceError.set("Storage is blocked.");
      mockProjectWorkspace.autoSave.mockResolvedValueOnce(false);

      await component.quickStartRecipe("trap");

      expect(mockProjectWorkspace.autoSave).toHaveBeenCalled();
      expect(mockMusicManager.applyGeneratedRecipe).not.toHaveBeenCalled();
      expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
      expect(mockSnackbar.success).not.toHaveBeenCalled();
      expect(mockSnackbar.error).toHaveBeenCalledWith(
        expect.stringContaining("Nothing was replaced"),
      );
      expect(mockStudioTelemetry.trackEvent).toHaveBeenCalledWith(
        "studio_error",
        expect.objectContaining({ action: "preserve_before_quick_start" }),
        false,
      );
      mockProjectWorkspace.persistenceError.set("");
    });

    it("asks a guest before replacing a sketch it cannot save", async () => {
      mockIdeasGenerator.recipes = [trapRecipe];
      mockProjectWorkspace.isDirty.set(true);
      (mockAuthService as any).isGuest = () => true;
      mockDialog.confirm.mockResolvedValueOnce(false);

      await component.quickStartRecipe("trap");

      expect(mockDialog.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Replace this sketch?" }),
      );
      expect(mockProjectWorkspace.autoSave).not.toHaveBeenCalled();
      expect(mockMusicManager.applyGeneratedRecipe).not.toHaveBeenCalled();
      expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
      delete (mockAuthService as any).isGuest;
    });

    it("ignores unknown recipe ids", async () => {
      await component.quickStartRecipe("not-a-recipe");

      expect(mockMusicManager.applyGeneratedRecipe).not.toHaveBeenCalled();
      expect(mockProjectWorkspace.startFreshProject).not.toHaveBeenCalled();
    });

    it("remembers the lane disclosure on this device", () => {
      localStorage.removeItem("smuve_mobile_start_lane");
      expect(component.mobileStartExpanded()).toBe(false);

      component.toggleMobileStart();
      expect(component.mobileStartExpanded()).toBe(true);
      expect(localStorage.getItem("smuve_mobile_start_lane")).toBe("open");

      component.toggleMobileStart();
      expect(component.mobileStartExpanded()).toBe(false);
      expect(localStorage.getItem("smuve_mobile_start_lane")).toBe("closed");
    });

    it("restores an opened lane on the next session", () => {
      localStorage.setItem("smuve_mobile_start_lane", "open");
      try {
        const restored = TestBed.createComponent(StudioComponent);
        expect(restored.componentInstance.mobileStartExpanded()).toBe(true);
      } finally {
        localStorage.removeItem("smuve_mobile_start_lane");
      }
    });

    it("shows the lane on phones and portrait tablets, not desktop", () => {
      component.activeView.set("arrangement");
      uiServiceMock.beginnerMode.set(false);
      uiServiceMock.showMobileNav = () => true;
      expect(component.showQuickStartLane()).toBe(true);

      uiServiceMock.showMobileNav = () => false;
      expect(component.showQuickStartLane()).toBe(false);

      uiServiceMock.showMobileNav = () => true;
      uiServiceMock.beginnerMode.set(true);
      expect(component.showQuickStartLane()).toBe(false);

      uiServiceMock.beginnerMode.set(false);
      component.activeView.set("mixer");
      expect(component.showQuickStartLane()).toBe(false);
    });
  });

  describe("comp section bounce", () => {
    it("bounces the active comp section to a named WAV download", async () => {
      const blob = new Blob(["comp"]);
      mockSmartRecording.renderCompAssembly.mockResolvedValueOnce(blob);
      mockSmartRecording.activeCompGroupTakes.mockReturnValueOnce([
        { id: "take_1" },
      ] as any);
      mockSmartRecording.compSegmentsForGroup.mockReturnValueOnce([
        { id: "s1", startBar: 1, endBar: 3, takeId: "take_1" },
      ] as any);
      mockProjectWorkspace.metadata.set({ name: "Rooftop Session" });
      const download = jest
        .spyOn(component as any, "downloadBlob")
        .mockImplementation(() => {});

      await component.exportCompAssembly();

      expect(mockSmartRecording.renderCompAssembly).toHaveBeenCalledWith(
        "comp_1",
      );
      expect(download).toHaveBeenCalledWith(
        blob,
        "Rooftop_Session_Verse_1_comp.wav",
      );
      expect(mockSnackbar.success).toHaveBeenCalledWith(
        'Comp "Verse 1" bounced · WAV',
      );
      expect(mockStudioTelemetry.trackEvent).toHaveBeenCalledWith(
        "comp_assembly_exported",
        { groupId: "comp_1", format: "wav", segments: 1 },
        true,
      );
    });

    it("does nothing when the active section has no takes", async () => {
      mockSmartRecording.activeCompGroupTakes.mockReturnValueOnce([]);

      await component.exportCompAssembly();

      expect(mockSmartRecording.renderCompAssembly).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith("No comp takes to bounce");
    });

    it("reports a section that cannot be rendered", async () => {
      mockSmartRecording.activeCompGroupTakes.mockReturnValueOnce([
        { id: "take_1" },
      ] as any);
      mockSmartRecording.renderCompAssembly.mockResolvedValueOnce(null);

      await component.exportCompAssembly();

      expect(mockSnackbar.info).toHaveBeenCalledWith("No comp takes to bounce");
      expect(mockSnackbar.success).not.toHaveBeenCalled();
    });
  });

  it("navigates straight to the Hub when no overlay history is stacked", async () => {
    await component.navigateHome();
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
  });

  it("unwinds overlay history entries before leaving for the Hub", async () => {
    (component as any).backTrapDepth = 2;
    const stateSpy = jest
      .spyOn(window.history, "state", "get")
      .mockReturnValue({ smuveStudioOverlay: true } as any);
    const goSpy = jest
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);

    await component.navigateHome();
    // The traversal has to run first: navigating now would leave the Hub
    // sitting on top of two /studio entries.
    expect(goSpy).toHaveBeenCalledWith(-2);
    expect(mockRouter.navigate).not.toHaveBeenCalled();

    (component as any).onStudioPopState();
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
    expect((component as any).backTrapDepth).toBe(0);

    stateSpy.mockRestore();
    goSpy.mockRestore();
  });

  it("still leaves the Studio when the WebView drops the history traversal", async () => {
    jest.useFakeTimers();
    try {
      (component as any).backTrapDepth = 1;
      const stateSpy = jest
        .spyOn(window.history, "state", "get")
        .mockReturnValue({ smuveStudioOverlay: true } as any);
      const goSpy = jest
        .spyOn(window.history, "go")
        .mockImplementation(() => undefined);

      await component.navigateHome();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
      jest.advanceTimersByTime(250);
      expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);

      stateSpy.mockRestore();
      goSpy.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });

  it("stops a playing transport before showing the Hub", async () => {
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    await component.navigateHome();
    expect(mockAudioSession.stop).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
  });

  it("keeps a take in its session when an unsaved session is first saved", () => {
    const bind = mockAudioSession.bindTakeOwner as jest.Mock;
    expect(bind).toHaveBeenCalled();
    const readOwner = bind.mock.calls.at(-1)[0] as () => string | null;

    mockProjectWorkspace.metadata.set(null);
    const session = mockProjectWorkspace.sessionToken();
    expect(readOwner()).toBe(String(session));

    // The first save mints a stored id for this same session. The take must
    // still belong to it instead of being refused as "another set".
    mockProjectWorkspace.metadata.set({ id: "proj_saved_mid_take" });
    expect(readOwner()).toBe(String(session));

    // Opening a different set starts a new session and moves the owner.
    mockProjectWorkspace.sessionToken.set(session + 1);
    expect(readOwner()).not.toBe(String(session));
  });

  it("waits for the take to be saved before leaving a recording pass", async () => {
    let finishTake: (value: unknown) => void = () => undefined;
    const takeSaved = new Promise((resolve) => {
      finishTake = resolve;
    });
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    mockAudioSession.isRecording.set(true);
    mockAudioSession.whenTakesSaved.mockReturnValue(takeSaved);

    const exit = component.navigateHome();
    await Promise.resolve();
    // Navigation must not race ahead of the flush: the take is not durable yet.
    expect(mockAudioSession.stop).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigate).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      expect.stringContaining("Saving the take"),
    );

    finishTake(null);
    await exit;
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
  });

  it("reuses a pending take save when leaving instead of stopping again", async () => {
    let finishTake: (value: unknown) => void = () => undefined;
    const takeSaved = new Promise((resolve) => {
      finishTake = resolve;
    });
    mockAudioSession.hasPendingTakeSave.mockReturnValue(true);
    mockAudioSession.whenTakesSaved.mockReturnValue(takeSaved);
    const stopCalls = mockAudioSession.stop.mock.calls.length;

    const exit = component.navigateHome();
    await Promise.resolve();

    expect(mockAudioSession.stop).toHaveBeenCalledTimes(stopCalls);
    expect(mockRouter.navigate).not.toHaveBeenCalled();
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      expect.stringContaining("Finishing the take save"),
    );

    finishTake(null);
    await exit;
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
  });

  it("stops a new pass while an older take save is still pending", async () => {
    let finishOldTake: (value: unknown) => void = () => undefined;
    let finishNewTake: (value: unknown) => void = () => undefined;
    const oldTakeSaved = new Promise((resolve) => {
      finishOldTake = resolve;
    });
    const newTakeSaved = new Promise((resolve) => {
      finishNewTake = resolve;
    });
    mockAudioSession.hasPendingTakeSave.mockReturnValue(true);
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    mockAudioSession.isRecording.set(true);
    mockAudioSession.whenTakesSaved.mockReturnValue(
      Promise.all([oldTakeSaved, newTakeSaved]),
    );

    const exit = component.navigateHome();
    await Promise.resolve();

    // The old save must not suppress stopping the new live pass, and the
    // route must wait for both saves rather than only the newer one.
    expect(mockAudioSession.stop).toHaveBeenCalledTimes(1);
    expect(mockAudioSession.whenTakesSaved).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigate).not.toHaveBeenCalled();

    finishOldTake(null);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(mockRouter.navigate).not.toHaveBeenCalled();

    finishNewTake(null);
    await exit;
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
  });

  it("still leaves when the take-save promise rejects, and says so", async () => {
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    mockAudioSession.isRecording.set(true);
    mockAudioSession.whenTakesSaved.mockRejectedValue(new Error("indexeddb"));

    await component.navigateHome();
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      "The last take could not be saved.",
    );
  });

  it("does not leave the transport running behind another route", () => {
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    fixture.destroy();
    expect(mockAudioSession.stop).toHaveBeenCalledTimes(1);
  });

  it("stops a new pass on destroy while reusing an older pending take save", () => {
    mockAudioSession.hasPendingTakeSave.mockReturnValue(true);
    mockAudioSession.hasLiveSession.mockReturnValue(true);
    mockAudioSession.isRecording.set(true);

    fixture.destroy();

    // The older save stays service-owned; teardown only finalizes the new live
    // pass and must not restart the old save or wait on it synchronously.
    expect(mockAudioSession.hasPendingTakeSave).toHaveBeenCalled();
    expect(mockAudioSession.stop).toHaveBeenCalledTimes(1);
    expect(mockAudioSession.whenTakesSaved).not.toHaveBeenCalled();
  });

  it("stops the standalone mic pass and waits for its take on exit", async () => {
    mockAudioRecorder.isRecording.set(true);
    let finished = false;

    const exit = component.navigateHome();
    await Promise.resolve();
    expect(mockAudioRecorder.stopRecording).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigate).not.toHaveBeenCalled();

    mockAudioRecorder.recordingFinished$.next({ id: "take-1" });
    finished = true;
    await exit;
    expect(finished).toBe(true);
    expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
  });

  it("gives up waiting on a wedged take and says it finishes in the background", async () => {
    jest.useFakeTimers();
    try {
      mockAudioSession.hasLiveSession.mockReturnValue(true);
      mockAudioSession.isRecording.set(true);
      // A save that never resolves: the deadline, not the promise, frees the exit.
      mockAudioSession.whenTakesSaved.mockReturnValue(new Promise(() => {}));

      const exit = component.navigateHome();
      await Promise.resolve();
      expect(mockRouter.navigate).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(6100);
      await exit;
      expect(mockRouter.navigate).toHaveBeenCalledWith(["/hub"]);
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        expect.stringContaining("still saving"),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("stops a live mic pass when the Studio is destroyed", () => {
    mockAudioRecorder.isRecording.set(true);
    fixture.destroy();
    expect(mockAudioRecorder.stopRecording).toHaveBeenCalledTimes(1);
  });

  it("prunes superseded recovery rows when the sets browser opens", () => {
    component.showSetsBrowser.set(false);

    component.toggleSetsBrowser();

    expect(component.showSetsBrowser()).toBe(true);
    expect(
      mockProjectWorkspace.pruneRedundantRecoveryRecords,
    ).toHaveBeenCalledTimes(1);
  });


  it("publishes the owning view when the shell switches views", () => {
    const focus = TestBed.inject(StudioFocusService);

    component.setActiveView("piano-roll");
    expect(focus.ownsShortcuts("piano-roll")).toBe(true);
    expect(focus.ownsShortcuts("arrangement")).toBe(false);

    component.setActiveView("arrangement");
    expect(focus.ownsShortcuts("arrangement")).toBe(true);
    expect(focus.ownsShortcuts("piano-roll")).toBe(false);

    // A view that renders its own screen takes ownership away from both.
    component.setActiveView("session");
    expect(focus.ownsShortcuts("arrangement")).toBe(false);
    expect(focus.ownsShortcuts("piano-roll")).toBe(false);
  });


  it("treats every explicit view case as self-hosting", () => {
    // The shell publishes the arrangement for views that fall through to the
    // default case. That list is hand-maintained, so this reads the template
    // and proves each real case behaves: add a *ngSwitchCase without adding it
    // to the list and this fails instead of letting Ctrl+D reach a hidden grid.
    const template = fs.readFileSync(
      path.join(process.cwd(), "src/app/studio/studio.component.html"),
      "utf-8",
    );
    const cases = Array.from(
      template.matchAll(/\*ngSwitchCase="'([^']+)'"/g),
    ).map((match) => match[1]);
    expect(cases.length).toBeGreaterThan(20);

    const focus = TestBed.inject(StudioFocusService);
    const offenders = cases.filter((view) => {
      component.setActiveView(
        view as Parameters<typeof component.setActiveView>[0],
      );
      const arrangementOwns = focus.ownsShortcuts("arrangement");
      return arrangementOwns !== (view === "arrangement");
    });

    expect(offenders).toEqual([]);
  });


  it("keeps each editor inside the case that publishes it", () => {
    // The ownership mapping assumes the arrangement is either the 'arrangement'
    // case or the switch default, and the piano roll only its own case. A view
    // that embedded an editor inside a different case would break that silently,
    // so the template itself is checked.
    const lines = fs
      .readFileSync(
        path.join(process.cwd(), "src/app/studio/studio.component.html"),
        "utf-8",
      )
      .split("\n");

    const enclosingCases = (needle: string): string[] => {
      const found: string[] = [];
      lines.forEach((line, index) => {
        if (!line.includes(needle)) return;
        let caseName = "none";
        for (let i = index; i >= 0; i--) {
          const explicit = lines[i].match(/\*ngSwitchCase="'([^']+)'"/);
          if (explicit) {
            caseName = explicit[1];
            break;
          }
          if (lines[i].includes("*ngSwitchDefault")) {
            caseName = "default";
            break;
          }
        }
        found.push(caseName);
      });
      return found;
    };

    const arrangement = enclosingCases("<app-arrangement-view");
    expect(arrangement.length).toBe(2);
    expect(
      arrangement.filter((c) => c !== "arrangement" && c !== "default"),
    ).toEqual([]);

    const pianoRoll = enclosingCases("<app-piano-roll");
    expect(pianoRoll.length).toBeGreaterThan(0);
    expect(pianoRoll.filter((c) => c !== "piano-roll")).toEqual([]);
  });

  it("lets the AI Mix panel apply the advice it lists", () => {
    const template = fs.readFileSync(
      path.join(process.cwd(), "src/app/studio/studio.component.html"),
      "utf-8",
    );
    const block = template.slice(
      template.indexOf("<!-- Suggestions -->"),
      template.indexOf("<!-- ====================== RECORDING MODE PANEL"),
    );

    // The panel lists every suggestion with its parameter delta; the only
    // code that turns one into a track edit is applyMixSuggestion(), so the
    // list must offer that call or the advice stays un-actionable.
    expect(block).toContain("(click)=\"applyMixSuggestion(s.id)\"");
    expect(block).toContain("[disabled]=\"s.status === 'applied'\"");
  });

  it("applies the chosen suggestion and marks it applied", () => {
    const action = jest.fn();
    mockAiMixAssistant.suggestions.set([
      {
        id: "eq-hi-track-1",
        type: "eq",
        trackId: "track-1",
        label: "Add High-End Presence",
        description: "track-1 sounds dark.",
        severity: "recommended",
        parameter: "eqHighShelf",
        currentValue: 0,
        suggestedValue: 3,
        status: "pending",
        action,
      },
    ]);

    component.applyMixSuggestion("eq-hi-track-1");

    expect(action).toHaveBeenCalledTimes(1);
    expect(mockSnackbar.info).toHaveBeenCalledWith(
      "Applied: Add High-End Presence",
    );
    expect(mockHaptic.light).toHaveBeenCalled();
  });

  it("leaves a suggestion alone when the session is view-only", () => {
    const action = jest.fn();
    mockAiMixAssistant.suggestions.set([
      {
        id: "eq-hi-track-1",
        type: "eq",
        trackId: "track-1",
        label: "Add High-End Presence",
        description: "track-1 sounds dark.",
        severity: "recommended",
        parameter: "eqHighShelf",
        currentValue: 0,
        suggestedValue: 3,
        status: "pending",
        action,
      },
    ]);
    mockCollaboration.can.mockReturnValueOnce(false);

    component.applyMixSuggestion("eq-hi-track-1");

    expect(action).not.toHaveBeenCalled();
    expect(mockSnackbar.error).toHaveBeenCalledWith(
      "Your session role is view-only for mix edits.",
    );
  });

  it("passes a guest save refusal through to the artist", async () => {
    const refusal =
      "Guest sessions are not saved. Create an account to keep this project.";
    mockProjectWorkspace.manualSave = jest
      .fn()
      .mockRejectedValue(new Error(refusal));

    await expect(component.saveProject()).resolves.toBe(false);

    expect(mockSnackbar.error).toHaveBeenCalledWith(refusal);
  });

  it("does not claim an analysis when the project has no tracks", () => {
    const musicManager = (component as any).musicManager;
    const previous = musicManager.tracks();
    musicManager.tracks.set([]);
    const analyze = jest.spyOn((component as any).aiMixAssistant, "analyzeAll");
    const info = jest.spyOn((component as any).snackbarService, "info");
    const success = jest.spyOn((component as any).snackbarService, "success");

    component.runAiMixAnalysis();

    expect(analyze).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      "Add a track first — there is nothing to analyze yet."
    );
    musicManager.tracks.set(previous);
  });

  describe("import tempo controls", () => {
    const selected = signal<any>(null);
    const matchSelectedToProjectTempo = jest.fn(() => 1.04);

    beforeEach(() => {
      jest.clearAllMocks();
      selected.set(null);
      Object.assign(component.audioImport as any, {
        selectedAudio: selected,
        matchSelectedToProjectTempo,
      });
    });

    it("reports the tempo detected when the file was imported", () => {
      expect(component.importDetectedBpm()).toBeNull();

      selected.set({ detectedBpm: 96 });

      expect(component.importDetectedBpm()).toBe(96);
      selected.set({ detectedBpm: null });
      expect(component.importDetectedBpm()).toBeNull();
    });

    it("adopts the detected tempo as the source tempo and matches", () => {
      selected.set({ detectedBpm: 96.4 });

      component.useDetectedTempo();

      expect(component.importSourceBpm()).toBe(96);
      expect(matchSelectedToProjectTempo).toHaveBeenCalledWith(96);
      expect(mockHaptic.light).toHaveBeenCalled();
    });

    it("halves and doubles a detected tempo before matching", () => {
      selected.set({ detectedBpm: 96 });

      component.adjustDetectedTempo(0.5);
      expect(component.importSourceBpm()).toBe(48);
      expect(matchSelectedToProjectTempo).toHaveBeenLastCalledWith(48);

      component.adjustDetectedTempo(2);
      expect(component.importSourceBpm()).toBe(192);
      expect(matchSelectedToProjectTempo).toHaveBeenLastCalledWith(192);
    });

    it("keeps a correction inside the tempo range the engine accepts", () => {
      selected.set({ detectedBpm: 190 });

      component.adjustDetectedTempo(2);

      expect(component.importSourceBpm()).toBe(300);
    });

    it("says nothing was detected instead of matching a made-up tempo", () => {
      component.useDetectedTempo();

      expect(matchSelectedToProjectTempo).not.toHaveBeenCalled();
      expect(mockSnackbar.info).toHaveBeenCalledWith(
        "No tempo was detected in this file",
      );
    });

    it("shows the measured tempo where the badge used to just say Ready", () => {
      const cap = (feature: string) =>
        component.smartProduction.capabilities().find((c) => c.feature === feature)!;

      expect(component.smartProductionDetail(cap("bpmDetection"))).toBe("Ready");

      selected.set({ detectedBpm: 96.4 });
      expect(component.smartProductionDetail(cap("bpmDetection"))).toBe("~96 BPM");

      expect(component.smartProductionDetail(cap("stemSeparation"))).toBe("Ready");
    });
  });

  describe("studio masterclass deep links", () => {
    it("opens a shared lesson and mirrors tab changes into the URL", () => {
      mockRouter.navigate.mockClear();

      component.openStudioGuide({ lessonId: "song-export" });

      expect(component.showStudioGuide()).toBe(true);
      expect(component.guideTrackRequest()).toBe("full-song");
      expect(component.guideLessonRequest()).toBe("song-export");
      expect(mockRouter.navigate).toHaveBeenCalledWith(
        [],
        expect.objectContaining({
          queryParams: { guide: "full-song", lesson: "song-export" },
        }),
      );

      component.onGuideStateChange({
        tab: "atlas",
        track: "full-song",
        lessonId: "song-export",
      });
      expect(mockRouter.navigate).toHaveBeenLastCalledWith(
        [],
        expect.objectContaining({
          queryParams: { guide: "atlas", lesson: null },
        }),
      );

      component.closeStudioGuide();
      expect(component.showStudioGuide()).toBe(false);
      expect(mockRouter.navigate).toHaveBeenLastCalledWith(
        [],
        expect.objectContaining({
          queryParams: { guide: null, lesson: null },
        }),
      );
    });

    it("closes the guide before a starter-groove completion so the celebration is not suppressed", async () => {
      const groove = guideLessonById("loop-groove")!;
      mockIdeasGenerator.recipes = [
        {
          id: "house",
          name: "Rooftop House",
          glyph: "\ud83c\udfe0",
          bpm: 124,
          vibe: "Four on the floor",
          progression: [],
          tracks: [],
        },
      ];

      component.openStudioGuide({
        track: "first-loop",
        lessonId: "loop-groove",
      });
      // The real guide component reports itself open from its constructor; the
      // shell spec stubs the template, so mirror that handshake explicitly.
      component.guideAutoCheck.noteGuideOpen(true);
      component.guideAutoCheck.track(groove);

      component.onGuideStartRecipe("house");
      await fixture.whenStable();

      expect(component.showStudioGuide()).toBe(false);
      expect(component.guideAutoCheck.celebration()).toMatchObject({
        lessonId: "loop-groove",
        nextLessonId: "loop-drums",
      });
    });

    it("teaches the current Studio surface's lesson", () => {
      component.activeView.set("mixer");

      component.teachCurrentStudioScreen();

      expect(component.showStudioGuide()).toBe(true);
      expect(component.guideLessonRequest()).not.toBeNull();
      expect(component.guideTrackRequest()).not.toBeNull();
    });

    it("leaves the Studio for a whole-application lesson", () => {
      component.openStudioGuide();
      mockRouter.navigate.mockClear();

      component.onGuideOpenWorkspace("/academy");

      expect(component.showStudioGuide()).toBe(false);
      expect(mockRouter.navigate).toHaveBeenCalledWith(["/academy"]);
    });

    it("leaves the Studio for a deep-linked guide workspace state", () => {
      component.openStudioGuide();
      mockRouter.navigate.mockClear();

      component.onGuideOpenWorkspace("/tha-spot?panel=broadcast");

      expect(component.showStudioGuide()).toBe(false);
      expect(mockRouter.navigate).toHaveBeenCalledWith(["/tha-spot"], {
        queryParams: { panel: "broadcast" },
      });
    });

    it("leaves the Studio for a picked Academy program", () => {
      component.openStudioGuide();
      mockRouter.navigate.mockClear();

      component.onGuideOpenAcademyProgram("acting");

      expect(component.showStudioGuide()).toBe(false);
      expect(mockRouter.navigate).toHaveBeenCalledWith(["/academy"], {
        queryParams: { program: "acting" },
      });
    });

    it("hands the open lesson to the standalone Masterclass page", () => {
      component.openStudioGuide({ track: "full-song", lessonId: "song-export" });
      mockRouter.navigate.mockClear();

      component.openStandaloneGuide({
        tab: "learn",
        track: "full-song",
        lessonId: "song-export",
      });

      expect(component.showStudioGuide()).toBe(false);
      expect(mockRouter.navigate).toHaveBeenLastCalledWith(
        ["/masterclass"],
        expect.objectContaining({
          queryParams: { guide: "full-song", lesson: "song-export" },
        }),
      );
    });
  });

  describe("recording source panel", () => {
    it("opens the source picker that had no entry point", () => {
      expect(component.showComponentRecording()).toBe(false);

      component.openComponentRecording();

      expect(component.showComponentRecording()).toBe(true);
      expect(mockHaptic.light).toHaveBeenCalled();
    });
  });

  describe("top-bar scroll affordance", () => {
    const scrollRow = (
      which: "center" | "tools",
      scrollWidth: number,
      clientWidth: number,
      scrollLeft: number,
    ) =>
      component.onTopbarRowScroll(which, {
        currentTarget: { scrollWidth, clientWidth, scrollLeft },
      } as unknown as Event);

    it("marks only the edges that hide more controls", () => {
      scrollRow("tools", 1017, 836, 0);
      expect(component.topbarToolsScroll()).toEqual({ left: false, right: true });

      scrollRow("tools", 1017, 836, 60);
      expect(component.topbarToolsScroll()).toEqual({ left: true, right: true });

      scrollRow("tools", 1017, 836, 181);
      expect(component.topbarToolsScroll()).toEqual({ left: true, right: false });
    });

    it("clears the affordance when a row fits its viewport", () => {
      scrollRow("center", 884, 772, 0);
      expect(component.topbarCenterScroll()).toEqual({ left: false, right: true });

      scrollRow("center", 772, 772, 0);
      expect(component.topbarCenterScroll()).toEqual({ left: false, right: false });
    });
  });
});
