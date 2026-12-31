import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { TestBed } from '@angular/core/testing';
import { AI_VFX_PRESETS } from '../../services/ai-vfx';
import { DirectorCoachService } from '../../services/director-coach.service';
import { computed, signal } from '@angular/core';

import {
  ImageVideoLabComponent,
  TRANSPARENT_EXPORT_STORAGE_KEY,
} from './image-video-lab.component';
import { LoggingService } from '../../services/logging.service';
import { AiService } from '../../services/ai.service';
import { UserContextService } from '../../services/user-context.service';
import {
  VIEWER_HEALTH_STORAGE_KEY,
  VIEWER_HEALTH_UNDO_STORAGE_KEY,
} from '../../services/viewer-health-settings.service';
import {
  VideoClip,
  VideoEngineService,
} from '../../services/video-engine.service';
import { ExportService } from '../../services/export.service';
import { FfmpegVideoExportService } from '../../services/ffmpeg-video-export.service';
import {
  CameraAngle,
  CameraCaptureService,
} from '../../services/camera-capture.service';
import { CinemaProjectService } from '../../services/cinema-project.service';
import { InteractionDialogService } from '../../services/interaction-dialog.service';
import { CinemaEngineService } from '../../services/cinema-engine.service';
import { SpeechSynthesisService } from '../../services/speech-synthesis.service';
import { SocialNetworkingService } from '../../services/social-networking.service';
import {
  createDefaultCgiScene,
  type CgiObject,
  type CgiSceneSettings,
} from '../../services/cgi-scene';

/** The real preflight panel, mounted with the component for DOM tests. */
const LAB_PREVIEW_TEMPLATE = (() => {
  const full = readFileSync(
    join(__dirname, 'image-video-lab.component.html'),
    'utf8',
  );
  const start = full.indexOf('<div class="broadcast-preview-panel">');
  const end = full.indexOf('<div class="broadcast-input-grid">', start);
  if (start < 0 || end < 0) {
    throw new Error('Lab preview controls are missing from the template');
  }
  return full.slice(start, end);
})();

describe('ImageVideoLabComponent', () => {
  /** Shared 2D context stub so render assertions can inspect the draw calls. */
  let ctxStub: Record<string, jest.Mock | string | number>;
  /** Prototype media spies — jsdom implements neither play() nor pause(). */
  let pauseSpy: jest.SpyInstance;

  /** Clip factory for the render and scrub assertions. */
  const createVideoClip = (overrides: Partial<VideoClip> = {}): VideoClip => ({
    id: 'clip-v',
    name: 'take.webm',
    url: 'blob:take',
    startTime: 0,
    duration: 10,
    offset: 0,
    trackId: 't1',
    type: 'video',
    source: 'camera',
    effects: {
      upscale: false,
      bgRemoval: false,
      noiseReduction: false,
      brightness: 1,
      contrast: 1,
      filter: 'none',
      transition: 'cut',
      transitionDuration: 0,
      trimStart: 0,
      trimEnd: 0,
    },
    ...overrides,
  });

  /**
   * Collect every <video> the component creates so tests can drive a real
   * element through the decoder-dependent render paths.
   */
  const installVideoElement = (): HTMLVideoElement[] => {
    const videos: HTMLVideoElement[] = [];
    const realCreate = document.createElement.bind(document);
    jest
      .spyOn(document, 'createElement')
      .mockImplementation((tag: string, options?: any) => {
        const element = realCreate(tag, options);
        if (tag === 'video') videos.push(element as HTMLVideoElement);
        return element;
      });
    return videos;
  };

  /**
   * Give an element the decoder surface the scrub logic reads, and record every
   * `currentTime` write so seeks can be asserted and counted.
   */
  const decodeVideo = (
    video: HTMLVideoElement,
    options: { currentTime?: number; duration?: number } = {}
  ) => {
    let time = options.currentTime ?? 0;
    const writes: number[] = [];
    Object.defineProperty(video, 'readyState', { configurable: true, value: 4 });
    Object.defineProperty(video, 'duration', {
      configurable: true,
      value: options.duration ?? 30,
    });
    Object.defineProperty(video, 'paused', {
      configurable: true,
      writable: true,
      value: true,
    });
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => time,
      set: (next: number) => {
        writes.push(next);
        time = next;
      },
    });
    Object.defineProperty(video, 'videoWidth', {
      configurable: true,
      value: 1280,
    });
    Object.defineProperty(video, 'videoHeight', {
      configurable: true,
      value: 720,
    });
    return {
      writes,
      setPaused: (paused: boolean) => {
        (video as unknown as { paused: boolean }).paused = paused;
      },
    };
  };

  const createComponent = async () => {
    const videoEngine = {
      isPlaying: signal(false),
      currentTime: signal(0),
      duration: signal(7200),
      bpm: signal(120),
      beatSeconds: signal(0.5),
      barSeconds: signal(2),
      beatTicks: jest.fn((from: number, to: number, maxTicks = 200) => {
        const beat = 0.5;
        const start = Math.max(0, Math.min(from, to));
        const end = Math.max(from, to);
        if (end <= start || (end - start) / beat > maxTicks) return [];
        const ticks: { time: number; index: number; isBar: boolean }[] = [];
        let index = Math.ceil(start / beat);
        for (let t = index * beat; t <= end + 1e-6; t += beat, index += 1) {
          ticks.push({ time: t, index, isBar: index % 4 === 0 });
        }
        return ticks;
      }),
      musicBarsPerPart: signal(16),
      productionMode: signal<'movie' | 'music' | 'stream' | 'vlog'>('movie'),
      deliveryPreset: signal({
        id: 'movie-cinema-4k',
        mode: 'movie',
        name: 'CinemaScope 4K',
        aspectRatio: '2.39:1',
        width: 4096,
        height: 1716,
        duration: 7200,
        target: 'Full-Length Film',
        description:
          'Built for long-form scenes, theatrical pacing, and soundtrack-driven storytelling.',
        health: {
          rttFairMs: 150,
          rttPoorMs: 300,
          kbpsFair: 4000,
          kbpsPoor: 1200,
        },
      }),
      tracks: signal([
        {
          id: 't1',
          name: 'Visuals',
          clips: [],
          muted: false,
          locked: false,
          type: 'visual',
        },
        {
          id: 't2',
          name: 'Overlays',
          clips: [],
          muted: false,
          locked: false,
          type: 'overlay',
        },
        {
          id: 't3',
          name: 'AI Voiceovers',
          clips: [],
          muted: false,
          locked: false,
          type: 'voiceover',
        },
        {
          id: 't4',
          name: 'Global Score',
          clips: [],
          muted: false,
          locked: false,
          type: 'score',
        },
      ]),
      safeZoneEnabled: signal(true),
      // Audio overlay surface: the bed, its fader, its loop switch.
      audioOverlay: signal<{ name: string; url: string; duration: number } | null>(
        null
      ),
      audioOverlayVolume: signal(0.8),
      audioOverlayLoop: signal(true),
      audioTransients: jest.fn(() => null),
      aiVfxTransientTrack: jest.fn(() => null),
      loadAudioOverlay: jest.fn(),
      clearAudioOverlay: jest.fn(),
      setAudioOverlayVolume: jest.fn(),
      setAudioOverlayLoop: jest.fn(),
      lowerThird: signal({ enabled: false, title: '', subtitle: '' }),
      countdownRemaining: signal<number | null>(null),
      countdownLabel: jest.fn().mockReturnValue(null),
      cueFired: signal(0),
      getActiveClips: jest.fn().mockReturnValue([]),
      findClip: jest.fn().mockReturnValue(null),
      // Touch-drag surface: the component resolves the owning lane and moves
      // clips through these, gated by the beat-snap signal.
      trackOfClip: jest.fn().mockReturnValue({ id: 't1', name: 'Visuals', locked: false }),
      moveClip: jest.fn(),
      setClipTrim: jest.fn(() => true),
      snapToBeat: signal(false),
      snapTime: jest.fn((time: number) => time),
      // Marker surface for the ruler chips (tap = jump, double-tap = remove).
      addMarker: jest.fn(() => 'mk-1'),
      markers: signal<unknown[]>([]),
      sortedMarkers: signal<unknown[]>([]),
      removeMarker: jest.fn(),
      seekToMarker: jest.fn(() => true),
      // Two seconds per bar is 120 BPM in 4/4, matching the engine's own maths.
      barsForDuration: jest.fn((seconds: number) =>
        Math.max(1, Math.round(seconds / 2))
      ),
      // Source-time mapping now scales by trimStart and speed, so the mock has
      // to model the real service's arithmetic rather than a bare offset add.
      resolveSourceTime: jest.fn(
        (clip: { offset?: number; effects?: { trimStart?: number; speed?: number } }, localTime: number) =>
          Math.max(
            0,
            (clip.offset || 0) +
              Math.max(0, clip.effects?.trimStart || 0) +
              localTime * (clip.effects?.speed ?? 1)
          )
      ),
      togglePlay: jest.fn(),
      play: jest.fn(),
      pause: jest.fn(),
      seek: jest.fn(),
      addClip: jest.fn(),
      addClipKeyframe: jest.fn(() => true),
      findClip: jest.fn(),
      captions: signal([]),
      captionAt: jest.fn(() => null),
      resolveClipRate: jest.fn((_clip: unknown, _t: number) => 1),
      addCaption: jest.fn(() => true),
      generateCaptionsFromVoiceovers: jest.fn(() => 0),
      setMulticamAngle: jest.fn(),
      clearClipKeyframes: jest.fn(() => true),
      removeClip: jest.fn(),
      updateClip: jest.fn(),
      getAllDeliveryPresets: jest.fn().mockReturnValue([
        {
          id: 'movie-cinema-4k',
          mode: 'movie',
          name: 'CinemaScope 4K',
          aspectRatio: '2.39:1',
          width: 4096,
          height: 1716,
          duration: 7200,
          target: 'Full-Length Film',
          description:
            'Built for long-form scenes, theatrical pacing, and soundtrack-driven storytelling.',
        },
        {
          id: 'music-video-master',
          mode: 'music',
          name: 'Music Video Master',
          aspectRatio: '16:9',
          width: 1920,
          height: 1080,
          duration: 180,
          target: 'YouTube / Vevo',
          description:
            'Built for beat-locked performance cuts and vertical cutdowns.',
        },
        {
          id: 'stream-live-landscape',
          mode: 'stream',
          name: 'Live Stream Landscape',
          aspectRatio: '16:9',
          width: 1920,
          height: 1080,
          duration: 14400,
          target: 'YouTube / Twitch / Stage Broadcast',
          description:
            'Optimized for long broadcasts, overlays, chat-safe composition, and live switching.',
        },
        {
          id: 'vlog-mobile-story',
          mode: 'vlog',
          name: 'Mobile Story Cut',
          aspectRatio: '9:16',
          width: 1080,
          height: 1920,
          duration: 900,
          target: 'Reels / Stories / Clips',
          description:
            'Tuned for quick vertical edits, teaser cuts, and mobile-native updates.',
        },
      ]),
      setProductionMode: jest.fn(
        (mode: 'movie' | 'music' | 'stream' | 'vlog') => {
        const presetMap = {
          movie: {
            id: 'movie-cinema-4k',
            mode: 'movie',
            name: 'CinemaScope 4K',
            aspectRatio: '2.39:1',
            width: 4096,
            height: 1716,
            duration: 7200,
            target: 'Full-Length Film',
            description:
              'Built for long-form scenes, theatrical pacing, and soundtrack-driven storytelling.',
          },
          music: {
            id: 'music-video-master',
            mode: 'music',
            name: 'Music Video Master',
            aspectRatio: '16:9',
            width: 1920,
            height: 1080,
            duration: 180,
            target: 'YouTube / Vevo',
            description:
              'Built for beat-locked performance cuts and vertical cutdowns.',
          },
          stream: {
            id: 'stream-live-landscape',
            mode: 'stream',
            name: 'Live Stream Landscape',
            aspectRatio: '16:9',
            width: 1920,
            height: 1080,
            duration: 14400,
            target: 'YouTube / Twitch / Stage Broadcast',
            description:
              'Optimized for long broadcasts, overlays, chat-safe composition, and live switching.',
          },
          vlog: {
            id: 'vlog-mobile-story',
            mode: 'vlog',
            name: 'Mobile Story Cut',
            aspectRatio: '9:16',
            width: 1080,
            height: 1920,
            duration: 900,
            target: 'Reels / Stories / Clips',
            description:
              'Tuned for quick vertical edits, teaser cuts, and mobile-native updates.',
          },
        } as const;

        videoEngine.productionMode.set(mode);
        videoEngine.deliveryPreset.set(presetMap[mode] as any);
        videoEngine.duration.set(presetMap[mode].duration);
        },
      ),
      applyDeliveryPreset: jest.fn((presetId: string) => {
        if (presetId === 'vlog-mobile-story') {
          videoEngine.productionMode.set('vlog');
          videoEngine.deliveryPreset.set({
            id: 'vlog-mobile-story',
            mode: 'vlog',
            name: 'Mobile Story Cut',
            aspectRatio: '9:16',
            width: 1080,
            height: 1920,
            duration: 900,
            target: 'Reels / Stories / Clips',
            description:
              'Tuned for quick vertical edits, teaser cuts, and mobile-native updates.',
          });
          videoEngine.duration.set(900);
        }
      }),
      // Undo/redo restore through the same snapshot path a project uses.
      restore: jest.fn(),
      // The component fingerprints this with the Director plan to decide
      // whether replacing the open project would lose unsaved edits.
      snapshot: jest.fn(() => ({
        version: 3,
        productionMode: videoEngine.productionMode(),
        deliveryPresetId: videoEngine.deliveryPreset().id,
        duration: videoEngine.duration(),
        currentTime: videoEngine.currentTime(),
        safeZoneEnabled: videoEngine.safeZoneEnabled(),
        snapToBeat: videoEngine.snapToBeat(),
        musicBarsPerPart: videoEngine.musicBarsPerPart(),
        lowerThird: videoEngine.lowerThird(),
        audioOverlay: videoEngine.audioOverlay()
          ? {
              name: videoEngine.audioOverlay()!.name,
              volume: videoEngine.audioOverlayVolume(),
              loop: videoEngine.audioOverlayLoop(),
            }
          : null,
        markers: videoEngine.markers(),
        captions: videoEngine.captions(),
        tracks: videoEngine.tracks(),
      })),
    };

    const cameraStream = signal<MediaStream | null>(null);
    const cameraStatus = signal<'off' | 'live' | 'denied' | 'embedded'>('off');
    const cameraSource = signal<'camera' | 'screen'>('camera');
    const cameraFacing = signal<'user' | 'environment'>('user');
    const cameraRecording = signal(false);
    const cameraRecordingSeconds = signal(0);
    /**
     * The service's exact wall-clock take length. Separate from
     * `recordingSeconds`, which is the rounded stopwatch the deck displays.
     */
    const cameraRecordingDuration = signal(0);
    const cameraLastError = signal<string | null>(null);
    const cameraWarning = signal<string | null>(null);
    const cameraRetrying = signal(false);
    const cameraRetryAttempt = signal(0);
    /** The angles the deck's rail renders; the active one holds the picture. */
    const cameraAngles = signal<CameraAngle[]>([
      {
        id: 'user',
        label: 'Front',
        facing: 'user',
        deviceId: null,
        isActive: true,
      },
      {
        id: 'environment',
        label: 'Rear',
        facing: 'environment',
        deviceId: null,
        isActive: false,
      },
    ]);
    const cameraFrameSettings = signal<{
      width: number;
      height: number;
    } | null>(null);
    /** Hardware lamp state, mirroring the capture service's own signals. */
    const cameraFlash = signal(false);
    const cameraTorchAvailable = signal(true);
    const cameraTorchLit = signal(false);
    const camera = {
      stream: cameraStream,
      status: cameraStatus,
      lastError: cameraLastError,
      previewWarning: cameraWarning,
      isRetrying: cameraRetrying,
      retryAttempt: cameraRetryAttempt,
      devices: signal<
        { deviceId: string; label: string; isDefault: boolean }[]
      >([]),
      selectedDeviceId: signal<string | null>('cam-1'),
      facingMode: cameraFacing,
      sourceType: cameraSource,
      mirrored: signal(true),
      isRecording: cameraRecording,
      recordingSeconds: cameraRecordingSeconds,
      /** Test handle for the exact take clock (the service's wall clock). */
      recordingDuration: cameraRecordingDuration,
      recordingDurationSeconds: () => cameraRecordingDuration(),
      isLive: computed(
        () => cameraStatus() === 'live' && cameraStream() !== null
      ),
      isStarting: computed(() => false),
      isSupported: computed(() => true),
      isFramed: signal(false),
      canSwitchDevice: computed(() => !cameraRecording()),
      // Mirrors the service contract: a retry is offered for any failed
      // acquisition or a live feed that never painted a frame.
      canRetry: computed(
        () => !cameraRetrying() && (!!cameraLastError() || !!cameraWarning())
      ),
      screenShareSupported: computed(() => true),
      deviceName: computed(() =>
        cameraSource() === 'screen' ? 'Screen share' : 'Front Camera'
      ),
      angles: cameraAngles,
      activeAngleLabel: computed(() => {
        const active = cameraAngles().find((angle) => angle.isActive);
        if (active) return active.label;
        return cameraSource() === 'screen' ? 'Screen share' : 'Front Camera';
      }),
      statusLabel: computed(() => {
        if (cameraStatus() === 'live' && cameraSource() === 'screen') {
          return 'SCREEN LIVE';
        }
        const labels: Record<string, string> = {
          off: 'CAMERA OFF',
          requesting: 'REQUESTING ACCESS…',
          live: 'LIVE',
          denied: 'ACCESS DENIED',
          unavailable: 'NO CAMERA',
          unsupported: 'CAMERA UNSUPPORTED',
          insecure: 'NEEDS HTTPS',
        };
        return labels[cameraStatus()] ?? 'CAMERA OFF';
      }),
      statusDetail: computed(() => 'Front Camera · 1280×720 @ 30fps'),
      start: jest.fn(async () => {
        cameraStream.set({ id: 'mock-stream' } as unknown as MediaStream);
        cameraStatus.set('live');
        cameraSource.set('camera');
        return true;
      }),
      startScreenShare: jest.fn(async () => {
        cameraStream.set({ id: 'screen-stream' } as unknown as MediaStream);
        cameraStatus.set('live');
        cameraSource.set('screen');
        return true;
      }),
      stop: jest.fn(() => {
        cameraStream.set(null);
        cameraStatus.set('off');
        cameraSource.set('camera');
      }),
      setDevice: jest.fn(async () => true),
      selectAngle: jest.fn(async (angle: CameraAngle) => {
        cameraAngles.update((list) =>
          list.map((entry) => ({ ...entry, isActive: entry.id === angle.id }))
        );
        if (angle.facing !== 'unknown') cameraFacing.set(angle.facing);
        return true;
      }),
      frameSettings: cameraFrameSettings,
      flash: cameraFlash,
      torchAvailable: cameraTorchAvailable,
      torchLit: cameraTorchLit,
      setFlash: jest.fn(async (on: boolean) => {
        cameraFlash.set(on && cameraTorchAvailable());
        return cameraTorchAvailable();
      }),
      switchFacing: jest.fn(async () => {
        cameraFacing.update((mode) =>
          mode === 'user' ? 'environment' : 'user'
        );
        return true;
      }),
      startRecording: jest.fn(() => {
        cameraRecording.set(true);
        return true;
      }),
      stopRecording: jest.fn(async () => {
        cameraRecording.set(false);
        return new Blob(['camera-take'], { type: 'video/webm' });
      }),
      captureFrame: jest.fn(
        () => 'data:image/jpeg;base64,camera-frame'
      ),
      markPreviewReady: jest.fn(),
      recordingSupported: computed(() => true),
      quality: signal<'auto' | '720p' | '1080p' | '1440p' | '2160p'>('auto'),
      qualityLabel: computed(() => '1280×720 @ 30fps · 6 Mbps'),
      maxResolutionLabel: computed(() => 'Up to 3840×2160 @ 30fps'),
      setQuality: jest.fn(async () => true),
      capturePhoto: jest.fn(async () => ({
        blob: new Blob(['hq-photo'], { type: 'image/jpeg' }),
        width: 3840,
        height: 2160,
        mimeType: 'image/jpeg',
        source: 'image-capture' as const,
      })),
      retry: jest.fn(async () => {
        cameraRetrying.set(true);
        cameraStream.set({ id: 'mock-stream' } as unknown as MediaStream);
        cameraStatus.set('live');
        cameraSource.set('camera');
        cameraLastError.set(null);
        cameraWarning.set(null);
        cameraRetrying.set(false);
        return true;
      }),
    };

    const exportService = {
      startVideoExport: jest.fn(),
      downloadBlob: jest.fn(),
      connectClipAudio: jest.fn(() => false),
      setClipAudioLevel: jest.fn(),
    };

    const ffmpegExport = {
      transcodeToMp4: jest.fn(async (blob: Blob) => blob),
      stitchToMp4: jest.fn(
        async () => new Blob(['stitched'], { type: 'video/mp4' })
      ),
    };

    /**
     * Project persistence stand-in. `activeProject` is derived from the list and
     * the active id exactly as the real service derives it, so a test can drive
     * "which project is open" the way the app does.
     */
    const projectList = signal<Array<{ id: string; name: string }>>([]);
    const activeProjectId = signal<string | null>(null);
    const pendingResumeId = signal<string | null>(null);
    const projectDialog = {
      confirm: jest.fn(
        async (_request: { title?: string; message?: string }) => true
      ),
      confirmWithAlternate: jest.fn(
        async (_request: {
          title?: string;
          message?: string;
        }): Promise<'confirm' | 'alternate' | 'cancel'> => 'confirm'
      ),
    };
    const cinemaProjects = {
      projects: projectList,
      activeProjectId,
      activeProject: computed(
        () =>
          projectList().find((project) => project.id === activeProjectId()) ??
          null
      ),
      pendingResumeId,
      pendingResumeProject: computed(
        () =>
          projectList().find((project) => project.id === pendingResumeId()) ??
          null
      ),
      hasProjects: computed(() => projectList().length > 0),
      storageAvailable: computed(() => true),
      storageNotice: signal<string | null>(null),
      isBusy: signal(false),
      lastError: signal<string | null>(null),
      save: jest.fn(async () => ({
        ok: true,
        id: 'p1',
        message: 'PROJECT SAVED: FEATURE CUT.',
      })),
      open: jest.fn(async () => ({
        ok: true,
        message: 'PROJECT OPENED: FEATURE CUT.',
      })),
      remove: jest.fn(async () => true),
      saveDraft: jest.fn(async () => undefined),
      readDraft: jest.fn(async () => null),
      mediaForSnapshot: jest.fn(async () => new Map<string, Blob>()),
      clearDraft: jest.fn(async () => undefined),
      startNew: jest.fn(),
      refresh: jest.fn(async () => []),
      hasResumableProject: jest.fn(() => false),
      takeResumableProjectId: jest.fn(
        async (): Promise<string | null> => null
      ),
    };

    const cinemaEngine = {
      measureVideo: jest.fn(async () => null),
      capturePoster: jest.fn(async () => null),
    };

    const coach = {
      coach: jest.fn(async () => ({
        headline: 'Style the shots',
        narration: 'Two concepts need a still before anything moves.',
        nextAction: 'Style the remaining shot.',
        steps: [],
      })),
    };

    const speechSynthesis = {
      speak: jest.fn(),
      cancel: jest.fn(),
      isSpeaking: signal(false),
      liveVoice: signal(null),
      setArchetype: jest.fn(),
      getArchetypeNames: jest.fn(() => [
        'Deep Bass (Male)',
        'Ominous Protocol',
        'Soprano Elite (Female)',
      ]),
    };

    await TestBed.configureTestingModule({
      imports: [ImageVideoLabComponent],
      providers: [
        { provide: LoggingService, useValue: { error: jest.fn(), warn: jest.fn() } },
        { provide: AiService, useValue: {
          getAIResponse: jest.fn().mockResolvedValue(JSON.stringify({
            title: 'Auto Video',
            logline: 'One bed, one night, one cut.',
            shots: [
              { title: 'Opener', description: 'Wide', size: 'wide', bars: 4 },
            ],
          })),
          generateImage: jest.fn(),
          analyzeFrame: jest.fn().mockResolvedValue('Tighten the frame on the face.'),
          enhancePhoto: jest.fn().mockResolvedValue('https://cdn.example.test/enhanced.png'),
          cutoutPhoto: jest.fn().mockResolvedValue('https://cdn.example.test/cutout.png'),
          generateShotVideo: jest.fn().mockResolvedValue({
            url: 'https://cdn.example.test/shot.mp4',
            duration: 5,
          }),
          lipSync: jest.fn().mockResolvedValue({
            url: 'https://cdn.example.test/talking-head.mp4',
            duration: 8,
          }),
          getQuota: jest.fn().mockResolvedValue({
            image: { used: 3, limit: 100, remaining: 97, resetsAt: '2026-11-10T00:00:00.000Z' },
            video: { used: 1, limit: 20, remaining: 19, resetsAt: '2026-11-10T00:00:00.000Z' },
          }),
          isFailureNotice: jest.fn(() => false),
          lastAiCall: jest.fn(() => null),
        } },
        { provide: UserContextService, useValue: {} },
        { provide: VideoEngineService, useValue: videoEngine },
        { provide: ExportService, useValue: exportService },
        { provide: FfmpegVideoExportService, useValue: ffmpegExport },
        { provide: CameraCaptureService, useValue: camera },
        { provide: CinemaProjectService, useValue: cinemaProjects },
        { provide: InteractionDialogService, useValue: projectDialog },
        { provide: SpeechSynthesisService, useValue: speechSynthesis },
        { provide: CinemaEngineService, useValue: cinemaEngine },
        { provide: DirectorCoachService, useValue: coach },
      ],
    })
      .overrideComponent(ImageVideoLabComponent, {
        set: {
          template:
            '<canvas #previewCanvas></canvas><video #cameraFeed></video>' +
            LAB_PREVIEW_TEMPLATE,
        },
      })
      .compileComponents();

    const fixture = TestBed.createComponent(ImageVideoLabComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();

    const video = fixture.nativeElement.querySelector(
      'video'
    ) as HTMLVideoElement;

    return {
      component,
      coach,
      videoEngine,
      cinemaEngine,
      camera,
      exportService,
      ffmpegExport,
      cinemaProjects,
      projectDialog,
      speechSynthesis,
      projectList,
      activeProjectId,
      pendingResumeId,
      fixture,
      video,
      /** Render one preview frame on demand (the rAF loop is stubbed out). */
      renderFrame: () => {
        (
          component as unknown as { renderPreview: () => void }
        ).renderPreview();
      },
    };
  };

  /**
   * jsdom ships no media implementation at all, so a bare `pause()` reaches
   * jsdom's "not implemented" reporter and logs an error. `afterEach` restores
   * the per-test spies *before* Angular tears the fixture down, so the
   * prototype needs a durable no-op underneath them or every teardown of a
   * fixture holding a playing element prints a stack trace.
   */
  beforeAll(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      writable: true,
      value: () => Promise.resolve(),
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
  });

  beforeEach(() => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: jest.fn(() => 'blob:test'),
    });
    const mockGradient = { addColorStop: jest.fn() };
    ctxStub = {
      fillRect: jest.fn(),
      clearRect: jest.fn(),
      createLinearGradient: jest.fn(() => mockGradient),
      createRadialGradient: jest.fn(() => mockGradient),
      createPattern: jest.fn(() => ({})),
      createImageData: jest.fn((w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      getImageData: jest.fn((_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      })),
      putImageData: jest.fn(),
      beginPath: jest.fn(),
      rect: jest.fn(),
      clip: jest.fn(),
      moveTo: jest.fn(),
      lineTo: jest.fn(),
      stroke: jest.fn(),
      fillText: jest.fn(),
      measureText: jest.fn(() => ({ width: 10 })),
      strokeRect: jest.fn(),
      setLineDash: jest.fn(),
      save: jest.fn(),
      restore: jest.fn(),
      drawImage: jest.fn(),
      translate: jest.fn(),
      scale: jest.fn(),
      setTransform: jest.fn(),
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      filter: 'none',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
    };
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ctxStub as unknown as CanvasRenderingContext2D
    );
    jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation(() => 1 as unknown as number);
    // jsdom implements neither play() nor pause(); the component tolerates the
    // former, and the scrub tests assert on the latter.
    jest
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => Promise.resolve());
    pauseSpy = jest
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds a full-length movie blueprint by default', async () => {
    const { component } = await createComponent();

    expect(component.productionBlueprint()).toEqual(
      expect.objectContaining({
        runtimeLabel: '2h 0m',
        targetLabel: 'Full-Length Film',
        formatLabel: '2.39:1 · 4096×1716',
      })
    );
  });

  it('switches production mode and updates feedback', async () => {
    const { component, videoEngine } = await createComponent();

    component.selectProductionMode('stream');

    expect(videoEngine.setProductionMode).toHaveBeenCalledWith('stream');
    expect(component.aiFeedback()).toContain('STREAM PRODUCTION MODE ACTIVE');
    expect(component.activePreset().name).toBe('Live Stream Landscape');
  });

  it('applies, scopes, and persists per-preset viewer health limits', async () => {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(VIEWER_HEALTH_STORAGE_KEY);
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(VIEWER_HEALTH_UNDO_STORAGE_KEY);
    }
    const { component, videoEngine, fixture } = await createComponent();
    expect(component.liveVideo.viewerHealthThresholds()).toEqual({
      rttFairMs: 150,
      rttPoorMs: 300,
      kbpsFair: 4000,
      kbpsPoor: 1200,
    });
    expect(component.liveVideo.viewerHealthLabel()).toBe('CinemaScope 4K');

    const vertical = {
      id: 'stream-vertical-social',
      mode: 'stream',
      name: 'Live Vertical Social',
      aspectRatio: '9:16',
      width: 1080,
      height: 1920,
      duration: 1800,
      target: 'Vertical Live',
      description: 'Vertical social broadcast.',
      health: { rttFairMs: 100, rttPoorMs: 200, kbpsFair: 1000, kbpsPoor: 350 },
    };
    videoEngine.deliveryPreset.set(vertical as any);
    fixture.detectChanges();
    expect(component.liveVideo.viewerHealthThresholds()).toEqual(
      vertical.health
    );
    expect(component.liveVideo.viewerHealthLabel()).toBe('Live Vertical Social');

    component.updateViewerHealthLimit('rttFairMs', 140);
    fixture.detectChanges();
    expect(component.liveVideo.viewerHealthThresholds().rttFairMs).toBe(140);
    expect(component.viewerHealthCustomized()).toBe(true);
    expect(component.viewerHealthAnnouncement()).toContain('updated');
    expect(component.liveVideo.viewerHealthLabel()).toBe(
      'Live Vertical Social · custom'
    );
    const stored = JSON.parse(
      localStorage.getItem(VIEWER_HEALTH_STORAGE_KEY) ?? '{}'
    );
    expect(stored['stream-vertical-social']).toEqual({
      rttFairMs: 140,
      rttPoorMs: 200,
      kbpsFair: 1000,
      kbpsPoor: 350,
    });

    // The override is scoped to that preset: another preset keeps its own
    // limits, and switching back brings the tuned values with it.
    const landscape = {
      ...vertical,
      id: 'stream-live-landscape',
      name: 'Live Stream Landscape',
      aspectRatio: '16:9',
      health: {
        rttFairMs: 100,
        rttPoorMs: 200,
        kbpsFair: 1500,
        kbpsPoor: 500,
      },
    };
    videoEngine.deliveryPreset.set(landscape as any);
    fixture.detectChanges();
    expect(component.liveVideo.viewerHealthThresholds()).toEqual(
      landscape.health
    );
    expect(component.viewerHealthCustomized()).toBe(false);
    expect(component.viewerHealthCustomizedFor(vertical.id)).toBe(true);
    expect(component.viewerHealthCustomizedFor(landscape.id)).toBe(false);

    videoEngine.deliveryPreset.set(vertical as any);
    fixture.detectChanges();
    expect(component.liveVideo.viewerHealthThresholds().rttFairMs).toBe(140);

    component.resetViewerHealthLimits();
    fixture.detectChanges();
    expect(component.liveVideo.viewerHealthThresholds()).toEqual(
      vertical.health
    );
    expect(component.liveVideo.viewerHealthLabel()).toBe('Live Vertical Social');
    expect(component.viewerHealthCustomized()).toBe(false);
    expect(component.viewerHealthCustomizedFor(vertical.id)).toBe(false);

    component.updateViewerHealthLimit('rttFairMs', 140);
    fixture.detectChanges();
    expect(component.viewerHealthHasOverrides()).toBe(true);
    expect(component.viewerHealthOverrideCount()).toBe(1);
    expect(component.viewerHealthBadgeNote(vertical)).toContain('140 ms');
    expect(component.viewerHealthBadgeNote(vertical)).toContain(
      'poor above 200 ms'
    );
    expect(component.viewerHealthBadgeDetail(vertical)).toContain('140 ms');

    component.resetAllViewerHealthLimits();
    fixture.detectChanges();
    expect(component.liveVideo.viewerHealthThresholds()).toEqual(
      vertical.health
    );
    expect(component.viewerHealthHasOverrides()).toBe(false);
    expect(component.viewerHealthOverrideCount()).toBe(0);
    expect(component.viewerHealthUndoAvailable()).toBe(true);
    expect(component.viewerHealthAnnouncement()).toContain(
      'All viewer health overrides cleared'
    );

    component.undoResetAllViewerHealthLimits();
    fixture.detectChanges();
    expect(component.viewerHealthOverrideCount()).toBe(1);
    expect(component.liveVideo.viewerHealthThresholds().rttFairMs).toBe(140);
    expect(component.viewerHealthCustomizedFor(vertical.id)).toBe(true);
    expect(component.viewerHealthUndoAvailable()).toBe(false);
    expect(component.viewerHealthAnnouncement()).toContain('restored');

    component.resetViewerHealthLimits();
    fixture.detectChanges();
    expect(component.viewerHealthOverrideCount()).toBe(0);
    expect(component.viewerHealthAnnouncement()).toContain(
      'reset to the preset values'
    );
    expect(
      JSON.parse(localStorage.getItem(VIEWER_HEALTH_STORAGE_KEY) ?? '{}')
    ).toEqual({});
    expect(
      sessionStorage.getItem(VIEWER_HEALTH_UNDO_STORAGE_KEY)
    ).toBeNull();
  });

  it('routes uploaded images into overlays with mode-aware duration', async () => {
    const { component, videoEngine } = await createComponent();

    component.selectProductionMode('vlog');
    await component.onFileUpload({
      target: {
        files: [{ name: 'thumb.png', type: 'image/png' }],
      },
    });

    expect(videoEngine.addClip).toHaveBeenCalledWith(
      't2',
      expect.objectContaining({
        name: 'thumb.png',
        type: 'image',
        duration: 8,
        effects: expect.objectContaining({
          filter: 'cinematic',
          transition: 'fade',
          transitionDuration: 0.5,
          trimStart: 0,
          trimEnd: 0,
        }),
      })
    );
  });

  it('uses the still hold for images and leaves video ingest length alone', async () => {
    const { component, videoEngine } = await createComponent();
    component.selectProductionMode('vlog');
    component.stillHold.set(5);

    await component.onFileUpload({
      target: {
        files: [{ name: 'still.png', type: 'image/png' }],
      },
    });

    expect(videoEngine.addClip).toHaveBeenCalledWith(
      't2',
      expect.objectContaining({ name: 'still.png', duration: 5 })
    );
    videoEngine.addClip.mockClear();

    await component.onFileUpload({
      target: {
        files: [{ name: 'take.mp4', type: 'video/mp4' }],
      },
    });

    expect(videoEngine.addClip).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ name: 'take.mp4', duration: 8 })
    );
  });

  it('places a phone video on the visual lane', async () => {
    const { component, videoEngine } = await createComponent();

    await component.onFileUpload({
      target: { files: [{ name: 'take.mp4', type: 'video/mp4' }] },
    });

    expect(videoEngine.addClip).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({
        name: 'take.mp4',
        type: 'video',
        source: 'upload',
      })
    );
    expect(component.aiFeedback()).toContain('UPLOAD SUCCESS');
  });

  it('classifies a gallery take that arrives with no MIME type', async () => {
    const { component, videoEngine } = await createComponent();

    // Android's document provider hands over an empty type for many gallery
    // videos; the suffix is the only signal the file carries.
    await component.onFileUpload({
      target: { files: [{ name: 'camera-roll.MOV', type: '' }] },
    });

    expect(videoEngine.addClip).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ name: 'camera-roll.MOV', type: 'video' })
    );
  });

  it('re-arms the picker so the same take can be chosen twice', async () => {
    const { component } = await createComponent();
    const input = {
      files: [{ name: 'take.mp4', type: 'video/mp4' }],
      value: 'C:\\fakepath\\take.mp4',
    };

    await component.onFileUpload({ target: input });

    // A picker left holding its previous value emits no second change event,
    // which is indistinguishable from a dead upload button on a phone.
    expect(input.value).toBe('');
  });

  it('names a file that is neither a video nor an image', async () => {
    const { component, videoEngine } = await createComponent();

    await component.onFileUpload({
      target: { files: [{ name: 'contract.pdf', type: 'application/pdf' }] },
    });

    expect(videoEngine.addClip).not.toHaveBeenCalled();
    expect(component.aiFeedback()).toContain('UNSUPPORTED FILE: CONTRACT.PDF');
  });

  it('reports a bed the browser cannot decode instead of failing silently', async () => {
    const { component, videoEngine } = await createComponent();
    videoEngine.loadAudioOverlay.mockRejectedValueOnce(
      new Error('EncodingError')
    );

    await component.onAudioOverlayUpload({
      target: { files: [{ name: 'take.flac', type: 'audio/flac' }], value: 'x' },
    });

    expect(component.audioOverlayError()).toContain('Could not read take.flac');
    expect(component.aiFeedback()).toContain('AUDIO OVERLAY FAILED');
  });

  it('drives the bed fader and loop switch through the engine', async () => {
    const { component, videoEngine } = await createComponent();

    component.setAudioOverlayLevel('42');
    expect(videoEngine.setAudioOverlayVolume).toHaveBeenCalledWith(0.42);

    component.toggleAudioOverlayLoop();
    expect(videoEngine.setAudioOverlayLoop).toHaveBeenCalledWith(false);

    component.removeAudioOverlay();
    expect(videoEngine.clearAudioOverlay).toHaveBeenCalled();
  });

  it('takes the measured length of a phone video from the cinema engine', async () => {
    const { component, videoEngine, cinemaEngine } = await createComponent();
    videoEngine.addClip.mockReturnValue('clip-measured');
    videoEngine.findClip.mockReturnValue({
      id: 'clip-measured',
      effects: { trimStart: 0, trimEnd: 0, speed: 1 },
    } as never);
    cinemaEngine.measureVideo.mockResolvedValueOnce({
      duration: 47.2,
      width: 1920,
      height: 1080,
      aspectRatio: 1.7778,
      type: 'video/mp4',
      size: 1024,
      filename: 'camera-roll.mp4',
    });

    await component.onFileUpload({
      target: { files: [{ name: 'camera-roll.mp4', type: 'video/mp4' }] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A two-minute take must not land as the preset's few seconds.
    expect(videoEngine.updateClip).toHaveBeenCalledWith(
      'clip-measured',
      expect.objectContaining({ duration: 47.2 })
    );
    expect(component.aiFeedback()).toContain('0:47');
    expect(component.aiFeedback()).toContain('1920×1080');
  });

  it('assesses a measured take for upscale and long-form delivery risk', async () => {
    const { component, videoEngine, cinemaEngine } = await createComponent();
    videoEngine.addClip.mockReturnValue('clip-assessed');
    videoEngine.findClip.mockReturnValue({
      id: 'clip-assessed',
      effects: { trimStart: 0, trimEnd: 0, speed: 1 },
    } as never);
    cinemaEngine.measureVideo.mockResolvedValueOnce({
      duration: 7200,
      width: 1280,
      height: 720,
      aspectRatio: 1.7778,
      type: 'video/mp4',
      size: 1_500_000_000,
      filename: 'feature-cut.mp4',
    });

    await component.onFileUpload({
      target: { files: [{ name: 'feature-cut.mp4', type: 'video/mp4' }] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const assessment = component.sourceQuality();
    expect(assessment?.tier).toBe('hd');
    expect(assessment?.runtimeClass).toBe('feature');
    expect(assessment?.longForm).toBe(true);
    expect(assessment?.warnings.join(' ')).toContain('section by section');
    expect(component.aiFeedback()).toContain('HD SOURCE');
  });

  it('puts the captured frame on the clip it belongs to', async () => {
    const { component, videoEngine, cinemaEngine } = await createComponent();
    videoEngine.addClip.mockReturnValue('clip-postered');
    videoEngine.findClip.mockReturnValue({ id: 'clip-postered' } as never);
    cinemaEngine.capturePoster.mockResolvedValueOnce({
      url: 'blob:poster',
      width: 240,
      height: 135,
    });

    await component.onFileUpload({
      target: { files: [{ name: 'take.mp4', type: 'video/mp4' }] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(cinemaEngine.capturePoster).toHaveBeenCalled();
    expect(component.clipPoster('clip-postered')).toBe('blob:poster');
    // A clip with no frame keeps the plain bar it always had.
    expect(component.clipPoster('another-clip')).toBeNull();
  });

  it('releases a frame whose clip was deleted while it decoded', async () => {
    const { component, videoEngine, cinemaEngine } = await createComponent();
    const revoke = jest.spyOn(URL, 'revokeObjectURL');
    videoEngine.addClip.mockReturnValue('clip-gone');
    // The clip vanished between the pick and the decode finishing.
    videoEngine.findClip.mockReturnValue(null);
    cinemaEngine.capturePoster.mockResolvedValueOnce({
      url: 'blob:orphan',
      width: 240,
      height: 135,
    });

    await component.onFileUpload({
      target: { files: [{ name: 'take.mp4', type: 'video/mp4' }] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(revoke).toHaveBeenCalledWith('blob:orphan');
    expect(component.clipPoster('clip-gone')).toBeNull();
  });

  it('keeps the preset length when the engine cannot read the file', async () => {
    const { component, videoEngine, cinemaEngine } = await createComponent();
    videoEngine.addClip.mockReturnValue('clip-fallback');
    cinemaEngine.measureVideo.mockResolvedValueOnce(null);

    await component.onFileUpload({
      target: { files: [{ name: 'take.mkv', type: 'video/x-matroska' }] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(cinemaEngine.measureVideo).toHaveBeenCalled();
    expect(videoEngine.updateClip).not.toHaveBeenCalled();
  });

  it('clicks on the timeline seek the playhead proportionally', async () => {
    const { component, videoEngine } = await createComponent();
    videoEngine.duration.set(900);

    const rect = { left: 100, width: 900, top: 0, height: 40 };
    component.seekFromTimelineEvent({
      currentTarget: { getBoundingClientRect: () => rect },
      clientX: 550,
    } as unknown as MouseEvent);

    expect(videoEngine.seek).toHaveBeenCalledWith(45);
  });

  it('clamps timeline clicks outside the lane bounds', async () => {
    const { component, videoEngine } = await createComponent();
    videoEngine.duration.set(900);

    const rect = { left: 100, width: 900, top: 0, height: 40 };
    component.seekFromTimelineEvent({
      currentTarget: { getBoundingClientRect: () => rect },
      clientX: 50,
    } as unknown as MouseEvent);
    expect(videoEngine.seek).toHaveBeenCalledWith(0);

    component.seekFromTimelineEvent({
      currentTarget: { getBoundingClientRect: () => rect },
      clientX: 5000,
    } as unknown as MouseEvent);
    expect(videoEngine.seek).toHaveBeenCalledWith(490);
  });

  it('clamps timeline zoom between 25% and 400%', async () => {
    const { component } = await createComponent();
    for (let i = 0; i < 40; i += 1) component.zoomOut();
    expect(component.zoomLevel()).toBe(0.25);
    for (let i = 0; i < 40; i += 1) component.zoomIn();
    expect(component.zoomLevel()).toBe(4);
  });

  describe('pinch-to-zoom (two-finger timeline scale)', () => {
    /**
     * Contact point on the timeline surface. `id` is the pointer id (must be
     * stable across a finger's down/move/up sequence); `x`/`y` are the live
     * client coordinates.
     */
    const contact = (id: number, x: number, y = 0): PointerEvent =>
      ({
        pointerId: id,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX: x,
        clientY: y,
        currentTarget: {
          releasePointerCapture: jest.fn(),
        },
        stopPropagation: jest.fn(),
        preventDefault: jest.fn(),
      } as unknown as PointerEvent);

    /**
     * Ruler-surface pointer (same shape as the touch describe's `onRuler`,
     * re-declared here because that helper lives inside the other describe).
     */
    const ruler = (clientX: number, pointerId = 1): PointerEvent =>
      ({
        pointerId,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX,
        clientY: 0,
        currentTarget: {
          getBoundingClientRect: () => ({
            left: 100,
            width: 900,
            top: 0,
            height: 24,
          }),
          setPointerCapture: jest.fn(),
          releasePointerCapture: jest.fn(),
        },
        stopPropagation: jest.fn(),
        preventDefault: jest.fn(),
      } as unknown as PointerEvent);

    it('scales the timeline with finger spread', async () => {
      const { component } = await createComponent();

      // Fingers 20px and 120px apart: 100px spread at start.
      component.onTimelinePointerDown(contact(1, 20, 10));
      component.onTimelinePointerDown(contact(2, 120, 10));
      // Spread to 200px: doubles the zoom from the 1.0 start.
      component.onTimelinePointerMove(contact(1, -30, 10));
      component.onTimelinePointerMove(contact(2, 170, 10));
      expect(component.zoomLevel()).toBeCloseTo(2, 5);

      component.onTimelinePointerUp(contact(1, -30, 10));
      component.onTimelinePointerUp(contact(2, 170, 10));
    });

    it('does not pinch from a single finger', async () => {
      const { component } = await createComponent();

      component.onTimelinePointerDown(contact(1, 200, 10));
      component.onTimelinePointerMove(contact(1, 400, 10));
      component.onTimelinePointerUp(contact(1, 400, 10));

      expect(component.zoomLevel()).toBe(1);
    });

    it('does not engage a pinch before the minimum spread', async () => {
      const { component } = await createComponent();

      // 20px apart: under the 24px pinch threshold.
      component.onTimelinePointerDown(contact(1, 200, 10));
      component.onTimelinePointerDown(contact(2, 220, 10));
      component.onTimelinePointerMove(contact(1, 190, 10));
      component.onTimelinePointerMove(contact(2, 230, 10));

      expect(component.zoomLevel()).toBe(1);

      component.onTimelinePointerUp(contact(1, 190, 10));
      component.onTimelinePointerUp(contact(2, 230, 10));
    });

    it('recovers when one finger lifts mid-pinch', async () => {
      const { component } = await createComponent();

      component.onTimelinePointerDown(contact(1, 200, 10));
      component.onTimelinePointerDown(contact(2, 300, 10));
      component.onTimelinePointerMove(contact(1, 100, 10));
      component.onTimelinePointerMove(contact(2, 300, 10));
      const zoomed = component.zoomLevel();
      expect(zoomed).toBeGreaterThan(1);

      // One finger lifts: pinch ends, remaining moves do nothing.
      component.onTimelinePointerUp(contact(2, 300, 10));
      component.onTimelinePointerMove(contact(1, 50, 10));
      expect(component.zoomLevel()).toBe(zoomed);

      component.onTimelinePointerUp(contact(1, 50, 10));
    });

    it('cancels an in-flight scrub when a second finger lands', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      // Start a ruler scrub with finger 1. The ruler lives inside the
      // scroller, so its pointerdown bubbles: both handlers fire.
      component.onRulerPointerDown(ruler(100));
      component.onTimelinePointerDown(contact(1, 100, 0));

      // Finger 2 lands → pinch takes over; the scrub and time bubble release.
      component.onTimelinePointerDown(contact(2, 300, 10));
      expect(component.scrubBubble()).toBeNull();

      // Finger 1's moves now only feed pinch tracking, not the scrub.
      const seeksBefore = (videoEngine.seek as jest.Mock).mock.calls.length;
      component.onRulerPointerMove(ruler(500));
      expect(videoEngine.seek).toHaveBeenCalledTimes(seeksBefore);

      component.onTimelinePointerUp(contact(2, 300, 10));
      component.onRulerPointerUp(ruler(500));
    });

    it('discharges the pinch suppression when no click follows (stale-marker guard)', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);
      const laneTarget = {
        getBoundingClientRect: () => ({ left: 100, width: 900, top: 0, height: 480 }),
      } as unknown as HTMLElement;
      const clickEvent = (x: number) =>
        ({
          clientX: x,
          currentTarget: laneTarget,
          preventDefault: jest.fn(),
          stopPropagation: jest.fn(),
        } as unknown as MouseEvent);

      // Pinch that zooms — arms suppression on release (Chromium does fire
      // a click in this harness, so the first tap IS suppressed).
      component.onTimelinePointerDown(contact(1, 100, 10));
      component.onTimelinePointerDown(contact(2, 300, 10));
      component.onTimelinePointerMove(contact(1, 50, 10));
      component.onTimelinePointerMove(contact(2, 350, 10));
      component.onTimelinePointerUp(contact(1, 50, 10));
      component.onTimelinePointerUp(contact(2, 350, 10));
      expect(component.zoomLevel()).toBeGreaterThan(1);

      // Chromium's synthetic click: consumed by the suppression.
      component.onTimelineClick(clickEvent(550));
      const seeksAfterSuppressedTap = (videoEngine.seek as jest.Mock).mock
        .calls.length;

      // Android Chrome frequently fires NO click after a two-finger gesture.
      // The next contact must discharge the stale marker so this tap seeks.
      component.onTimelinePointerDown(contact(3, 550, 10));
      component.onTimelinePointerUp(contact(3, 550, 10));

      component.onTimelineClick(clickEvent(550));
      expect(videoEngine.seek).toHaveBeenCalledTimes(seeksAfterSuppressedTap + 1);
      // The pinch zoomed to 1.5x, so 10px/s became 15px/s: x=550 with the
      // lane at left=100 is (550-100)/15 = 30s, not the 1x value of 45s.
      expect(videoEngine.seek).toHaveBeenLastCalledWith(30);
    });
  });

  describe('markers, ticks, zoom and transport (touch ergonomics)', () => {
    const click = (): MouseEvent =>
      ({
        stopPropagation: jest.fn(),
        preventDefault: jest.fn(),
      }) as unknown as MouseEvent;

    const key = (name: string, shiftKey = false): KeyboardEvent =>
      ({
        key: name,
        shiftKey,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      }) as unknown as KeyboardEvent;

    /** Minimal touch pointer with capture-capable currentTarget. */
    const touch = (clientX: number, pointerId = 1): PointerEvent =>
      ({
        pointerId,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX,
        clientY: 0,
        currentTarget: {
          setPointerCapture: jest.fn(),
          releasePointerCapture: jest.fn(),
        },
        stopPropagation: jest.fn(),
        preventDefault: jest.fn(),
      } as unknown as PointerEvent);

    /** Touch pointer positioned against a 900px-wide ruler rect at left 100. */
    const onRuler = (clientX: number, pointerId = 1): PointerEvent =>
      ({
        pointerId,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX,
        clientY: 0,
        currentTarget: {
          getBoundingClientRect: () => ({
            left: 100,
            width: 900,
            top: 0,
            height: 24,
          }),
          setPointerCapture: jest.fn(),
          releasePointerCapture: jest.fn(),
        },
        stopPropagation: jest.fn(),
        preventDefault: jest.fn(),
      } as unknown as PointerEvent);

    const laneClick = (clientX: number): MouseEvent =>
      ({
        clientX,
        currentTarget: {
          getBoundingClientRect: () => ({
            left: 100,
            width: 900,
            top: 0,
            height: 480,
          }),
        },
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as unknown as MouseEvent);

    it('jumps to a marker on tap', async () => {
      const { component, videoEngine } = await createComponent();

      component.onMarkerClick(click(), 'mk-1');
      expect(videoEngine.seekToMarker).toHaveBeenCalledWith('mk-1');
    });

    it('removes a marker via the double-tap affordance', async () => {
      const { component, videoEngine } = await createComponent();

      component.removeMarker('mk-1');
      expect(videoEngine.removeMarker).toHaveBeenCalledWith('mk-1');
      expect(component.aiFeedback()).toContain('MARKER REMOVED');
    });

    it('a post-drag synthetic click on the ruler consumes suppression without seeking', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      component.onRulerPointerDown(onRuler(100));
      component.onRulerPointerMove(onRuler(300));
      component.onRulerPointerUp(onRuler(300));
      const seeksAfterDrag = (videoEngine.seek as jest.Mock).mock.calls.length;

      // The synthetic click after the drag lands on the ruler, not a button.
      component.onTimelineClick(laneClick(700));
      expect(videoEngine.seek).toHaveBeenCalledTimes(seeksAfterDrag);

      // Suppression is consumed: the next lane tap seeks normally.
      component.onTimelineClick(laneClick(550));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(45);
    });

    it('a static ruler tap does not arm suppression against the lane', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      component.onRulerPointerDown(onRuler(100));
      component.onRulerPointerUp(onRuler(100));

      // The lane tap right after must seek, not be eaten by stale state.
      component.onTimelineClick(laneClick(550));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(45);
    });

    it('lets the focused ruler seek with arrows, Shift, Home and End', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(120);
      videoEngine.currentTime.set(10);

      const right = key('ArrowRight');
      component.onRulerKeydown(right);
      expect(videoEngine.seek).toHaveBeenLastCalledWith(10 + 1 / 30);
      expect(right.preventDefault).toHaveBeenCalled();
      expect(right.stopPropagation).toHaveBeenCalled();

      const backSecond = key('ArrowLeft', true);
      component.onRulerKeydown(backSecond);
      expect(videoEngine.seek).toHaveBeenLastCalledWith(9);

      component.onRulerKeydown(key('Home'));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(0);
      component.onRulerKeydown(key('End'));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(120);

      // Other keys stay available to the window transport map.
      const play = key(' ');
      component.onRulerKeydown(play);
      expect(play.preventDefault).not.toHaveBeenCalled();
    });

    it('exposes the ruler as a slider with a spoken time value', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(125.5);
      videoEngine.currentTime.set(10.03);

      expect(component.rulerTimeMax()).toBe(125.5);
      expect(component.rulerTimeNow()).toBe(10.03);
      expect(component.rulerValueText()).toBe('10.03 seconds');

      videoEngine.currentTime.set(65.5);
      expect(component.rulerValueText()).toBe('1 minute 5.50 seconds');

      videoEngine.duration.set(7200);
      videoEngine.currentTime.set(3661.5);
      expect(component.rulerValueText()).toBe(
        '1 hour 1 minute 1.50 seconds'
      );

      videoEngine.duration.set(125.5);
      videoEngine.currentTime.set(999);
      expect(component.rulerTimeNow()).toBe(125.5);
    });

    it('shows and moves a time bubble while scrubbing, then hides it', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      component.onRulerPointerDown(onRuler(300));
      const started = component.scrubBubble();
      expect(started).not.toBeNull();
      expect(started?.time).toBeCloseTo(20, 5);
      expect(started?.below).toBe(true);
      expect(started?.top).toBe(34);
      expect(component.formatScrubTime(started?.time ?? 0)).toBe('0:20.00');

      component.onRulerPointerMove(onRuler(500));
      const moved = component.scrubBubble();
      expect(moved?.time).toBeCloseTo(40, 5);
      expect(moved?.left).toBe(500);

      component.onRulerPointerUp(onRuler(500));
      expect(component.scrubBubble()).toBeNull();
    });

    it('keeps beat lines but thins ruler numbers to readable gaps at default zoom', async () => {
      const { component } = await createComponent();
      component.onTimelineScroll({
        target: { scrollLeft: 0, clientWidth: 390 },
      } as unknown as Event);

      const ticks = component.rulerTicks();
      const labels = ticks.filter((tick) => tick.showLabel);

      expect(ticks.length).toBeGreaterThan(60);
      expect(ticks.some((tick) => !tick.isBar)).toBe(true);
      expect(labels.length).toBeGreaterThan(5);
      expect(labels.length).toBeLessThan(15);
      expect(labels.every((tick) => tick.isBar)).toBe(true);
      for (let i = 1; i < labels.length; i += 1) {
        expect(
          (labels[i].time - labels[i - 1].time) * component.pxPerSecond()
        ).toBeGreaterThanOrEqual(32 - 1e-6);
      }
      // Default 120 BPM: 2s bars are 20px apart, so every second bar prints.
      expect(labels[0].time).toBe(0);
      expect(labels[1].time).toBe(4);
      expect(ticks.filter((tick) => !tick.showLabel).length).toBeGreaterThan(50);
    });

    it('labels every bar once zoom makes room', async () => {
      const { component } = await createComponent();
      component.onTimelineScroll({
        target: { scrollLeft: 0, clientWidth: 390 },
      } as unknown as Event);
      component.zoomLevel.set(2);

      const labels = component.rulerTicks().filter((tick) => tick.showLabel);

      expect(component.pxPerSecond()).toBe(20);
      expect(labels[1].time - labels[0].time).toBe(2);
      expect(labels.length).toBeGreaterThan(15);
    });

    it('thins bar labels in the zoomed-out fallback while keeping bar lines', async () => {
      const { component } = await createComponent();
      component.zoomLevel.set(0.25);
      component.onTimelineScroll({
        target: { scrollLeft: 0, clientWidth: 390 },
      } as unknown as Event);

      const ticks = component.rulerTicks();
      const labels = ticks.filter((tick) => tick.showLabel);

      expect(ticks.length).toBeGreaterThan(0);
      expect(ticks.every((tick) => tick.isBar)).toBe(true);
      expect(labels.length).toBeGreaterThan(2);
      expect(labels[1].time - labels[0].time).toBe(16);
      for (let i = 1; i < labels.length; i += 1) {
        expect(
          (labels[i].time - labels[i - 1].time) * component.pxPerSecond()
        ).toBeGreaterThanOrEqual(32 - 1e-6);
      }
    });

    it('lets a marker press clear stale scrub suppression before its tap', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      // A ruler drag arms suppression for the synthetic click. Android Chrome
      // can omit that click; the next marker press must not pay for it.
      component.onRulerPointerDown(onRuler(300));
      component.onRulerPointerMove(onRuler(500));
      component.onRulerPointerUp(onRuler(500));

      const pointerDown = {
        stopPropagation: jest.fn(),
      } as unknown as PointerEvent;
      component.onMarkerPointerDown(pointerDown);
      expect(pointerDown.stopPropagation).toHaveBeenCalled();

      component.onMarkerClick(click(), 'mk-1');
      expect(videoEngine.seekToMarker).toHaveBeenCalledWith('mk-1');
    });

    it('a post-drag synthetic click on a marker seeks nowhere', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      // Complete a clip drag so suppression is armed.
      const clip = createVideoClip({ startTime: 0 });
      videoEngine.findClip.mockReturnValue(clip);
      component.onClipPointerDown(touch(100), clip);
      component.onClipPointerMove(touch(400));
      component.onClipPointerUp(touch(400));
      const seeksAfterDrag = (videoEngine.seek as jest.Mock).mock.calls.length;

      // The synthetic click lands on a marker chip instead of the lane.
      component.onMarkerClick(click(), 'mk-1');
      expect(videoEngine.seekToMarker).not.toHaveBeenCalled();
      expect(videoEngine.seek).toHaveBeenCalledTimes(seeksAfterDrag);
    });

    it('keeps zoom within 25%-400% when driven from touch taps', async () => {
      const { component } = await createComponent();
      for (let i = 0; i < 40; i += 1) component.zoomOut();
      expect(component.zoomLevel()).toBe(0.25);
      for (let i = 0; i < 40; i += 1) component.zoomIn();
      expect(component.zoomLevel()).toBe(4);
    });
  });

  it('applies selected enhancements to clips under the playhead', async () => {
    const { component, videoEngine } = await createComponent();
    videoEngine.currentTime.set(4);
    videoEngine.getActiveClips.mockReturnValue([
      {
        id: 'clip-1',
        name: 'scene',
        url: 'blob:scene',
        startTime: 0,
        duration: 10,
        offset: 0,
        trackId: 't1',
        type: 'video',
        effects: {
          upscale: false,
          bgRemoval: false,
          noiseReduction: false,
          brightness: 1,
          contrast: 1,
          filter: 'none',
          transition: 'cut',
          transitionDuration: 0,
          trimStart: 0,
          trimEnd: 0,
        },
      },
    ]);

    component.selectedFilter.set('mono');
    component.selectedTransition.set('dissolve');
    component.transitionDuration.set(1.2);
    component.trimAmount.set(0.4);
    component.applyEnhancementsToActiveClips();

    expect(videoEngine.updateClip).toHaveBeenCalledWith(
      'clip-1',
      expect.objectContaining({
        effects: expect.objectContaining({
          filter: 'mono',
          transition: 'dissolve',
          transitionDuration: 1.2,
          trimStart: 0.4,
          trimEnd: 0.4,
        }),
      })
    );
  });

  describe('camera uplink', () => {
    it('starts the camera, reports the live device, and releases it again', async () => {
      const { component, camera } = await createComponent();

      await component.toggleCamera();

      expect(camera.start).toHaveBeenCalledTimes(1);
      expect(camera.isLive()).toBe(true);
      expect(component.aiFeedback()).toContain('CAMERA LIVE: FRONT CAMERA');

      await component.toggleCamera();

      expect(camera.stop).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain('UPLINK CLOSED');
    });

    it('binds the live stream to the preview video sink and clears it on stop', async () => {
      const { component, camera, video } = await createComponent();
      const sync = () =>
        (
          component as unknown as { syncCameraElement: () => void }
        ).syncCameraElement();

      await component.toggleCamera();
      sync();
      expect(video.srcObject).toBe(camera.stream());

      await component.toggleCamera();
      sync();
      expect(video.srcObject).toBeNull();
    });

    it('keeps a bound capture sink rolling instead of attaching it once', async () => {
      const { component, camera, video } = await createComponent();
      const sync = () =>
        (
          component as unknown as { syncCameraElement: () => void }
        ).syncCameraElement();
      await component.toggleCamera();
      sync();
      expect(video.srcObject).toBe(camera.stream());

      // A sink holding a stream but no longer playing paints nothing at all.
      Object.defineProperty(video, 'paused', { configurable: true, value: true });
      const playSpy = jest.spyOn(HTMLMediaElement.prototype, 'play');
      playSpy.mockClear();

      sync();

      expect(playSpy).toHaveBeenCalledTimes(1);
    });

    it('surfaces a camera failure instead of leaving a silent no-op', async () => {
      const { component, camera } = await createComponent();
      camera.start.mockResolvedValueOnce(false);
      camera.lastError.set('Camera permission denied.');

      await component.toggleCamera();

      expect(component.aiFeedback()).toContain('CAMERA PERMISSION DENIED');
    });

    it('retries a blocked capture and reports the restored feed', async () => {
      const { component, camera } = await createComponent();
      camera.status.set('denied');
      camera.lastError.set('Camera permission denied.');

      await component.retryCamera();

      expect(camera.retry).toHaveBeenCalledTimes(1);
      expect(camera.isLive()).toBe(true);
      expect(component.aiFeedback()).toContain('CAPTURE RESTORED');
    });

    it('surfaces the setting to change when a retry is still blocked', async () => {
      const { component, camera } = await createComponent();
      camera.status.set('denied');
      camera.retry.mockResolvedValueOnce(false);
      camera.lastError.set(
        'Camera access is blocked for this site. Re-enable it from the lock/camera icon in the address bar, then retry.'
      );

      await component.retryCamera();

      // The operator gets the instruction, not a silent second failure.
      expect(component.aiFeedback()).toContain('BLOCKED FOR THIS SITE');
      expect(component.aiFeedback()).toContain('ADDRESS BAR');
    });

    it('ignores a retry while one is already in flight', async () => {
      const { component, camera } = await createComponent();
      camera.isRetrying.set(true);

      await component.retryCamera();

      expect(camera.retry).not.toHaveBeenCalled();
    });

    it('opens the capture surface in its own tab when a frame blocks it', async () => {
      const { component, camera } = await createComponent();
      camera.isFramed.set(true);
      camera.status.set('embedded');
      const openSpy = jest
        .spyOn(window, 'open')
        .mockReturnValue({} as Window);

      component.openCaptureInNewTab();

      // A policy block cannot be granted from inside the frame, so leaving the
      // frame is the only action that can actually recover capture.
      expect(openSpy).toHaveBeenCalledWith(
        window.location.href,
        '_blank',
        'noopener'
      );
      expect(component.aiFeedback()).toContain('NEW TAB');

      openSpy.mockRestore();
    });

    it('cuts a camera frame into the overlays lane with mode-aware duration', async () => {
      const { component, videoEngine, camera } = await createComponent();
      await component.toggleCamera();
      component.selectProductionMode('vlog');

      component.captureCameraFrame();

      expect(camera.captureFrame).toHaveBeenCalledWith(
        expect.any(HTMLVideoElement),
        { maxWidth: 1920 }
      );
      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't2',
        expect.objectContaining({
          name: 'Camera Frame 1',
          url: 'data:image/jpeg;base64,camera-frame',
          type: 'image',
          source: 'camera',
          duration: 8,
        })
      );
      expect(component.aiFeedback()).toContain(
        'CAMERA FRAME 1 CUT INTO THE OVERLAYS LANE'
      );
    });

    it('refuses to capture a frame while the camera is off', async () => {
      const { component, videoEngine, camera } = await createComponent();

      component.captureCameraFrame();

      expect(camera.captureFrame).not.toHaveBeenCalled();
      expect(videoEngine.addClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('START THE CAMERA');
    });

    it('reports a feed that has not decoded a frame yet', async () => {
      const { component, videoEngine, camera } = await createComponent();
      await component.toggleCamera();
      camera.captureFrame.mockReturnValueOnce(null);

      component.captureCameraFrame();

      expect(videoEngine.addClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('NO CAMERA FRAME YET');
    });

    it('records a take and lands it in the visuals lane', async () => {
      const { component, videoEngine, camera } = await createComponent();
      await component.toggleCamera();
      camera.recordingSeconds.set(7);
      camera.recordingDuration.set(7);

      await component.toggleCameraTake();
      expect(camera.startRecording).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain('CAMERA TAKE ROLLING');

      await component.toggleCameraTake();

      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({
          name: 'Camera Take 1',
          url: 'blob:test',
          type: 'video',
          source: 'camera',
          duration: 7,
        })
      );
      expect(component.aiFeedback()).toContain('RECORDED');
    });

    it('lays the take at its real length, not the rounded stopwatch', async () => {
      const { component, videoEngine, camera } = await createComponent();
      await component.toggleCamera();
      // The deck's stopwatch reads whole seconds; the take ran 3.74s.
      camera.recordingSeconds.set(4);
      camera.recordingDuration.set(3.74);

      await component.toggleCameraTake();
      await component.toggleCameraTake();

      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({ duration: 3.74 })
      );
      // The readout is m:ss, so it truncates; the clip itself must not.
      expect(component.aiFeedback()).toContain('0:03');
    });

    it('discards a take that produced no frames', async () => {
      const { component, videoEngine, camera } = await createComponent();
      await component.toggleCamera();
      camera.stopRecording.mockResolvedValueOnce(null);

      await component.toggleCameraTake();
      await component.toggleCameraTake();

      expect(videoEngine.addClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('DISCARDED');
    });

    it('reports a take that could not start', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();
      camera.startRecording.mockReturnValueOnce(false);
      camera.lastError.set('Camera recording could not start on this device.');

      await component.toggleCameraTake();

      expect(component.aiFeedback()).toContain('COULD NOT START');
    });

    it('refuses to switch inputs mid-take', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();
      await component.toggleCameraTake();

      await component.selectCameraDevice('cam-2');
      await component.switchCameraFacing();

      expect(camera.setDevice).not.toHaveBeenCalled();
      expect(camera.switchFacing).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('FINISH THE CURRENT CAMERA TAKE');
    });

    it('switches inputs and flips the reported sensor', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();

      await component.selectCameraDevice('cam-2');
      expect(camera.setDevice).toHaveBeenCalledWith('cam-2');
      expect(component.aiFeedback()).toContain('CAMERA INPUT: FRONT CAMERA');

      await component.switchCameraFacing();
      expect(camera.switchFacing).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain('REAR');
    });

    it('moves the viewfinder to another angle from the rail', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();

      const rear = camera.angles().find((angle) => angle.id === 'environment')!;
      await component.selectCameraAngle(rear);

      expect(camera.selectAngle).toHaveBeenCalledWith(rear);
      expect(component.aiFeedback()).toContain('CAMERA ANGLE: REAR');
    });

    it('cycles angles from the flip button on the picture', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();

      await component.flipCameraAngle();
      expect(camera.selectAngle).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'environment' })
      );

      await component.flipCameraAngle();
      expect(camera.selectAngle).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'user' })
      );
    });

    it('reports an angle the device cannot open instead of going dark', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();
      camera.selectAngle.mockResolvedValueOnce(false);
      camera.lastError.set('No camera matched the request on this device.');

      const rear = camera.angles().find((angle) => angle.id === 'environment')!;
      await component.selectCameraAngle(rear);

      expect(component.aiFeedback()).toContain('NOT AVAILABLE HERE');
      expect(component.aiFeedback()).toContain('NO CAMERA MATCHED');
    });

    it('refuses an angle change mid-take', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();
      await component.toggleCameraTake();

      const rear = camera.angles().find((angle) => angle.id === 'environment')!;
      await component.selectCameraAngle(rear);
      await component.flipCameraAngle();

      expect(camera.selectAngle).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('FINISH THE CURRENT CAMERA TAKE');
    });

    it('toggles the viewfinder mirror', async () => {
      const { component, camera } = await createComponent();
      expect(camera.mirrored()).toBe(true);

      component.toggleCameraMirror();

      expect(camera.mirrored()).toBe(false);
      expect(component.aiFeedback()).toContain('MIRROR OFF');
    });

    it('shares a screen and reports the display feed', async () => {
      const { component, camera } = await createComponent();

      await component.captureScreen();

      expect(camera.startScreenShare).toHaveBeenCalledTimes(1);
      expect(camera.sourceType()).toBe('screen');
      expect(component.aiFeedback()).toContain('SCREEN LIVE');

      await component.captureScreen();
      expect(camera.stop).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain('SCREEN SHARE STOPPED');
    });

    it('surfaces a cancelled screen share and keeps the camera running', async () => {
      const { component, camera } = await createComponent();
      camera.startScreenShare.mockResolvedValueOnce(false);
      camera.lastError.set('Screen capture was cancelled or blocked.');

      await component.captureScreen();

      expect(component.aiFeedback()).toContain('CANCELLED OR BLOCKED');
    });

    it('labels screen captures so they are never mirrored as camera media', async () => {
      const { component, videoEngine, camera } = await createComponent();
      await component.captureScreen();
      camera.captureFrame.mockReturnValueOnce('data:image/jpeg;base64,screen');
      camera.stopRecording.mockResolvedValueOnce(new Blob(['screen-take']));

      component.captureCameraFrame();
      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't2',
        expect.objectContaining({ name: 'Screen Frame 1', source: 'screen' })
      );

      await component.toggleCameraTake();
      camera.recordingSeconds.set(4);
      await component.toggleCameraTake();
      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({ name: 'Camera Take 2', source: 'screen' })
      );
    });

    it('reports an honest transport badge for every capture state', async () => {
      const { component, videoEngine, camera } = await createComponent();
      expect(component.transportLabel()).toBe('Standby');
      expect(component.transportActive()).toBe(false);

      videoEngine.isPlaying.set(true);
      expect(component.transportLabel()).toBe('Playing');
      expect(component.transportActive()).toBe(true);

      await component.toggleCamera();
      expect(component.transportLabel()).toBe('Camera Live');

      camera.recordingSeconds.set(9);
      camera.isRecording.set(true);
      expect(component.transportLabel()).toBe('REC 9s');
    });
  });

  describe('program monitor and capture deck', () => {
    /** The mock engine keeps `tracks` as a signal, so tests can stage lanes. */
    const setTracks = (engine: { tracks: unknown }, tracks: unknown[]) =>
      (engine.tracks as { set: (value: unknown[]) => void }).set(tracks);

    const cameraTrack = () => ({
      id: 't1',
      name: 'Visuals',
      type: 'visual',
      muted: false,
      locked: false,
      clips: [createVideoClip({ name: 'Camera Take 1' })],
    });

    it('opens on the timeline composite', async () => {
      const { component } = await createComponent();

      expect(component.monitorSource()).toBe('program');
      expect(component.showProgramSurface()).toBe(true);
      expect(component.showCameraSurface()).toBe(false);
      expect(component.monitorResolutionLabel()).toBe('2.39:1 · 4096×1716');
    });

    it('switches the monitor to the live viewfinder on request', async () => {
      const { component } = await createComponent();

      component.setMonitorSource('camera');

      expect(component.showCameraSurface()).toBe(true);
      expect(component.showProgramSurface()).toBe(false);
      // The badge follows the surface: capture profile while on the viewfinder.
      expect(component.monitorResolutionLabel()).toBe(
        '1280×720 @ 30fps · 6 Mbps'
      );
    });

    it('shapes the monitor to the shot, not to a fixed frame', async () => {
      const { component, camera } = await createComponent();
      // PROGRAM follows the delivery preset so the composite is not padded.
      expect(component.monitorAspectRatio()).toBe('2.39');

      component.setMonitorSource('camera');
      expect(component.monitorAspectRatio()).toBe('16 / 9');

      // A portrait phone feed gets a portrait frame rather than a letterboxed
      // sliver inside a 16:9 card.
      camera.frameSettings.set({ width: 1080, height: 1920 });
      expect(component.monitorAspectRatio()).toBe('1080 / 1920');
    });

    it('follows the camera onto the viewfinder and hands the monitor back', async () => {
      const { component } = await createComponent();

      await component.toggleCamera();
      TestBed.flushEffects();
      expect(component.monitorSource()).toBe('camera');

      await component.toggleCamera();
      TestBed.flushEffects();
      expect(component.monitorSource()).toBe('program');
    });

    it('refits a tall PROGRAM monitor when the switch leaves a live camera', async () => {
      const { component } = await createComponent();
      const reveal = jest
        .spyOn(component as any, 'revealMonitorFit')
        .mockImplementation(() => {});

      component.setMonitorSource('camera');
      component.setMonitorSource('program');
      // Offline switches keep the tall page scroll where it is.
      expect(reveal).toHaveBeenLastCalledWith('program', false);

      await component.toggleCamera();
      TestBed.flushEffects();
      component.setMonitorSource('program');
      // Leaving a live camera aligns the shorter program card to the strip.
      expect(reveal).toHaveBeenLastCalledWith('program', true);
    });

    it('scrubs and stops the transport from the monitor', async () => {
      const { component, videoEngine } = await createComponent();

      component.onMonitorSeek({
        target: { value: '42.5' },
      } as unknown as Event);
      expect(videoEngine.seek).toHaveBeenCalledWith(42.5);

      component.stopTransport();
      expect(videoEngine.pause).toHaveBeenCalled();
      expect(videoEngine.seek).toHaveBeenLastCalledWith(0);
    });

    it('ignores a scrub readout that is not a number', async () => {
      const { component, videoEngine } = await createComponent();

      component.onMonitorSeek({
        target: { value: 'nope' },
      } as unknown as Event);

      expect(videoEngine.seek).not.toHaveBeenCalled();
    });

    it('unmutes the native player explicitly', async () => {
      const { component } = await createComponent();
      const player = document.createElement('video');
      player.muted = true;
      (
        component as unknown as { nativePlayerElement?: HTMLVideoElement }
      ).nativePlayerElement = player;

      component.togglePlayerAudio();
      expect(player.muted).toBe(false);
      expect(component.playerUnmuted()).toBe(true);
      expect(component.aiFeedback()).toContain('UNMUTED');

      component.togglePlayerAudio();
      expect(player.muted).toBe(true);
      expect(component.aiFeedback()).toContain('MUTED');
    });

    it("drives the native player at the clip's own speed", async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        {
          id: 'slow-1',
          name: 'Slow motion',
          url: 'blob:slow',
          startTime: 0,
          duration: 10,
          offset: 0,
          trackId: 't1',
          type: 'video',
          effects: { ...createVideoClip().effects, speed: 0.5 },
        },
      ]);
      // Nudge the clock so the active-clip computed resolves against the clip
      // this test just handed the engine.
      videoEngine.currentTime.set(1);
      const player = document.createElement('video');
      (
        component as unknown as { nativePlayerElement?: HTMLVideoElement }
      ).nativePlayerElement = player;

      // The staged dial is a different thing entirely: auditioning 2× for a
      // clip must not retime the shot the playhead is actually on.
      component.selectedSpeed.set(2);
      (
        component as unknown as { syncNativePlayer: () => void }
      ).syncNativePlayer();

      expect(player.playbackRate).toBe(0.5);
    });

    it("advances a clip's decoder at the speed the mapping assumes", async () => {
      const { component, videoEngine } = await createComponent();
      const video = document.createElement('video');
      Object.defineProperty(video, 'readyState', { value: 4 });
      videoEngine.isPlaying.set(true);
      const clip = createVideoClip({
        id: 'fast-1',
        duration: 10,
        effects: { ...createVideoClip().effects, speed: 3 },
      });

      (
        component as unknown as {
          syncVideoPlayback: (
            video: HTMLVideoElement,
            clip: unknown,
            local: number
          ) => void;
        }
      ).syncVideoPlayback(video, clip, 2);

      // resolveSourceTime multiplies by this rate, so a decoder left at 1×
      // drifts out of the window every few frames and gets dragged back.
      expect(video.playbackRate).toBe(3);
    });

    it('takes a sensor-resolution photo onto the lane and the deck', async () => {
      const { component, camera, videoEngine } = await createComponent();
      await component.toggleCamera();

      await component.captureCameraPhoto();

      expect(camera.capturePhoto).toHaveBeenCalledWith(
        expect.any(HTMLVideoElement),
        { maxWidth: 1920 }
      );
      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't2',
        expect.objectContaining({
          name: 'Camera Photo 1',
          type: 'image',
          source: 'camera',
        })
      );
      expect(component.captureCount()).toBe(1);
      expect(component.deckCaptures()[0]).toEqual(
        expect.objectContaining({
          kind: 'photo',
          name: 'Camera Photo 1',
          width: 3840,
          height: 2160,
        })
      );
      expect(component.aiFeedback()).toContain('SENSOR STILL');
    });

    it('grabs the still at the resolution the stream was granted', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();
      // A 4K take pinned at 3840 used to be photographed at 1920, so the shutter
      // returned half the detail of the recording beside it.
      camera.frameSettings.set({ width: 3840, height: 2160 });

      await component.captureCameraPhoto();

      expect(camera.capturePhoto).toHaveBeenCalledWith(
        expect.any(HTMLVideoElement),
        { maxWidth: 3840 }
      );
    });

    it('falls back to the canvas grab when no sensor still is available', async () => {
      const { component, camera, videoEngine } = await createComponent();
      await component.toggleCamera();
      camera.capturePhoto.mockResolvedValueOnce(null);

      await component.captureCameraPhoto();

      expect(camera.captureFrame).toHaveBeenCalled();
      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't2',
        expect.objectContaining({ name: 'Camera Frame 1' })
      );
    });

    it('arms the hardware flash when the camera has a torch', async () => {
      const { component, camera } = await createComponent();

      await component.toggleCameraFlash();

      expect(camera.setFlash).toHaveBeenCalledWith(true);
      expect(component.aiFeedback()).toContain('FLASH ARMED');
    });

    it('says the camera has no torch instead of arming nothing', async () => {
      const { component, camera } = await createComponent();
      camera.torchAvailable.set(false);

      await component.toggleCameraFlash();

      expect(camera.setFlash).toHaveBeenCalledWith(true);
      expect(camera.flash()).toBe(false);
      expect(component.aiFeedback()).toContain('NO HARDWARE FLASH');
    });

    it('bursts the viewfinder for a photo the torch lights, and only then', async () => {
      const { component, camera } = await createComponent();
      await component.toggleCamera();

      jest.useFakeTimers();
      camera.flash.set(true);
      await component.captureCameraPhoto();

      // The torch points away from the operator, so the monitor is the only
      // confirmation the light fired.
      expect(component.cameraFlashBurst()).toBe(true);
      jest.advanceTimersByTime(320);
      expect(component.cameraFlashBurst()).toBe(false);

      camera.flash.set(false);
      await component.captureCameraPhoto();
      expect(component.cameraFlashBurst()).toBe(false);
      jest.useRealTimers();
    });

    it('refuses a photo while the camera is off', async () => {
      const { component, camera, videoEngine } = await createComponent();

      await component.captureCameraPhoto();

      expect(camera.capturePhoto).not.toHaveBeenCalled();
      expect(videoEngine.addClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('START THE CAMERA');
    });

    it('retargets the capture quality and reports the new profile', async () => {
      const { component, camera } = await createComponent();

      await component.changeCaptureQuality('2160p');

      expect(camera.setQuality).toHaveBeenCalledWith('2160p');
      expect(component.aiFeedback()).toContain('CAPTURE QUALITY');
    });

    it('reports a quality change blocked by a rolling take', async () => {
      const { component, camera } = await createComponent();
      camera.setQuality.mockResolvedValueOnce(false);

      await component.changeCaptureQuality('1080p');

      expect(component.aiFeedback()).toContain(
        'BLOCKED WHILE A TAKE IS ROLLING'
      );
    });

    it('lists camera takes straight off the lanes', async () => {
      const { component, videoEngine } = await createComponent();
      setTracks(videoEngine, [cameraTrack()]);

      const captures = component.deckCaptures();

      expect(captures).toHaveLength(1);
      expect(captures[0]).toEqual(
        expect.objectContaining({
          kind: 'video',
          name: 'Camera Take 1',
          seconds: 10,
        })
      );
    });

    it('keeps an upload out of the capture deck', async () => {
      const { component, videoEngine } = await createComponent();
      setTracks(videoEngine, [
        {
          id: 't1',
          name: 'Visuals',
          type: 'visual',
          muted: false,
          locked: false,
          clips: [createVideoClip({ name: 'b-roll.webm', source: 'upload' })],
        },
      ]);

      expect(component.deckCaptures()).toEqual([]);
    });

    it('downloads a still at the bytes that were captured', async () => {
      const { component, exportService } = await createComponent();
      await component.toggleCamera();
      await component.captureCameraPhoto();

      await component.downloadCapture(component.deckCaptures()[0]);

      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        'Camera_Photo_1.jpg'
      );
      expect(component.aiFeedback()).toContain('DOWNLOAD STARTED');
      expect(component.aiFeedback()).toContain('WATERMARK APPLIED');
    });

    it('downloads a take through the url its clip carries', async () => {
      const { component, videoEngine, exportService } = await createComponent();
      setTracks(videoEngine, [cameraTrack()]);

      await component.downloadCapture(component.deckCaptures()[0]);

      expect(exportService.downloadBlob).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('Camera_Take_1.webm');
    });

    it('puts the playhead on the clip a take came from', async () => {
      const { component, videoEngine } = await createComponent();
      component.setMonitorSource('camera');
      setTracks(videoEngine, [
        {
          id: 't1',
          name: 'Visuals',
          type: 'visual',
          muted: false,
          locked: false,
          clips: [createVideoClip({ name: 'Camera Take 1', startTime: 12 })],
        },
      ]);

      component.locateCapture(component.deckCaptures()[0]);

      expect(videoEngine.seek).toHaveBeenCalledWith(12);
      expect(component.monitorSource()).toBe('program');
    });

    it('says so when there is no clip under the playhead to download', async () => {
      const { component } = await createComponent();

      component.downloadActiveClip();

      expect(component.aiFeedback()).toContain('NO CLIP UNDER THE PLAYHEAD');
    });
  });

  /**
   * Device-access contract.
   *
   * These read the template and the stylesheet directly, because the shared
   * harness stubs the template down to a canvas and a video sink — so the
   * layout and touch rules have no DOM to assert against. What is guarded here
   * is exactly what broke access on a phone: a scroll surface that never
   * unlocks, a toolbar that wraps the lanes out of reach, and controls that
   * shrink below the size a thumb can hit.
   */
  describe('device access contract', () => {
    const template = readFileSync(
      join(__dirname, 'image-video-lab.component.html'),
      'utf8'
    );
    /*
     * Comments stripped: these assertions are about declarations, and several
     * of them are negative (`not.toContain('overflow-x: auto')`) — prose that
     * explains why a rule was removed must not read as the rule itself.
     */
    const styles = readFileSync(
      join(__dirname, 'image-video-lab.component.css'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');

    /** Declaration blocks of every rule whose selector mentions `selector`. */
    const blocksFor = (selector: string): string[] => {
      const blocks: string[] = [];
      for (const rule of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (rule[1].includes(selector)) blocks.push(rule[2]);
      }
      return blocks;
    };

    /** 44px — the smallest target a thumb hits reliably on a phone. */
    const TOUCH_FLOOR_REM = 2.75;

    /**
     * Largest box dimension any rule pins on the selector, in rem. A square icon
     * button states `width`, a bar states `height`, a flexible one `min-height`.
     */
    const floorOf = (selector: string): number =>
      Math.max(
        0,
        ...blocksFor(selector).flatMap((block) =>
          [
            ...block.matchAll(
              /(?:min-height|min-width|height|width):\s*([\d.]+)rem/g
            ),
          ].map((match) => Number(match[1]))
        )
      );

    it('flows through the shell scroll surface instead of clipping its panels', () => {
      // The module used to declare an app-style fixed layout on the assumption
      // that an ancestor hands it a definite height. Nothing in the shell chain
      // does, so `height: 100%` resolved to `auto`, `overflow: hidden` clipped
      // nothing it was meant to, and the panels fought nested scrollers that
      // could not move. It flows now.
      for (const hook of [
        'cinema-shell',
        'cinema-workspace',
        'cinema-main',
        'cinema-aside',
      ]) {
        expect(template).toContain(hook);
      }

      for (const clipped of [
        'cinema-shell h-full flex flex-col bg-background animate-enter overflow-hidden',
        'lg:flex-row overflow-hidden',
        'overflow-y-auto custom-scrollbar',
      ]) {
        expect(template).not.toContain(clipped);
      }

      // Every panel is `overflow: visible; height: auto` at every viewport …
      expect(blocksFor('.cinema-main').join(' ')).toContain(
        'overflow: visible'
      );
      expect(blocksFor('.cinema-aside').join(' ')).toContain(
        'overflow: visible'
      );
      // … and the module keeps its own floor so a short page still fills.
      expect(blocksFor('.cinema-shell').join(' ')).toContain('min-height: 100%');
    });

    it('never stretches one column from the other column height', () => {
      // The side-panel stack is ~2.4k px. While the `lg` row stretched its
      // items, that height dragged the main column with it and the monitor's
      // `flex-grow` turned the leftover into ~1.1k px of dead space.
      expect(styles).toContain('align-items: flex-start');
      expect(styles).toContain('(min-width: 1024px)');
    });

    it('shapes the monitor from the shot ratio, never from a stretched parent', () => {
      const card = blocksFor('.monitor-card').join(' ');

      expect(card).toContain('width: 100%');
      expect(card).toContain('height: auto');
      // Height-driven sizing is what distorted the frame: `max-width` clamped a
      // box whose height had already been decided, so a 2.39:1 preset rendered
      // as 0.88:1 on a wide desktop.
      expect(card).not.toContain('height: 100%');
      // The width ceiling keeps a portrait ratio inside the viewport (68vh) and
      // reads the ratio the component publishes, so the two can never disagree.
      expect(card).toContain('calc(68vh * var(--monitor-ratio');
      expect(template).toContain('[style.aspect-ratio]="monitorAspectRatio()"');
      expect(template).toContain('[style.--monitor-ratio]="monitorAspectRatio()"');

      // The section and frame stay content-sized, so no dead space is created.
      expect(blocksFor('.monitor-section').join(' ')).toContain(
        'flex: 0 0 auto'
      );
      expect(blocksFor('.monitor-frame').join(' ')).toContain('flex: 0 0 auto');
    });

    it('wraps the timeline controls and lays out every lane in full', () => {
      expect(template).toContain('class="timeline-section');
      expect(template).toContain(
        'timeline-scroller-touch flex-grow overflow-auto'
      );

      const head = blocksFor('.timeline-head').join(' ');
      // A single nowrap row with `overflow-x: auto` parked CUT, DUPLICATE,
      // DELETE, MARK, PREV and NEXT outside the section box on a phone.
      expect(head).toContain('flex-wrap: wrap');
      expect(head).not.toContain('overflow-x: auto');
      expect(blocksFor('.timeline-toolbar').join(' ')).toContain(
        'flex-wrap: wrap'
      );

      // The lanes area is content-sized, so the ruler and all three lanes are
      // always laid out in full and a vertical drag chains to the page.
      expect(blocksFor('.timeline-scroller-touch').join(' ')).toContain(
        'flex: 0 0 auto'
      );
      expect(blocksFor('.timeline-section').join(' ')).toContain(
        'flex-direction: column'
      );
    });

    it('removes a marker from its own control, not a stray double-click', () => {
      // The chip deleted itself on double-click while the same press seeked,
      // so two quick taps could destroy a marker with no undo.
      expect(template).not.toMatch(/\(dblclick\)="\$event\.stopPropagation\(\); removeMarker/);
      expect(template).toContain('class="timeline-marker-remove"');
      expect(template).toContain('[attr.aria-label]="\'Remove marker \' + marker.label"');
      expect(template).toContain('[attr.aria-label]="\'Jump to marker \' + marker.label"');
    });

    it('keeps ruler marker controls pressable under the scrub pointer capture', () => {
      // Marker presses stop their own pointerdown so the ruler and pinch
      // handlers never see them, and clear stale post-drag click suppression.
      const ruler = template.slice(template.indexOf('class="timeline-ruler"'));
      const controls = ruler.slice(0, ruler.indexOf('director'));
      expect(controls.split('(pointerdown)="onMarkerPointerDown($event)"').length - 1).toBe(1);
      expect(controls).not.toContain('(pointerdown)="$event.stopPropagation()"');
    });

    it('keeps ruler ticks non-interactive and exposes one slider focus stop', () => {
      const start = template.indexOf('class="timeline-ruler"');
      const ruler = template.slice(
        start,
        template.indexOf('@for (track of videoEngine.tracks()', start)
      );
      const track = ruler.slice(0, ruler.indexOf('class="timeline-marker"'));

      expect(ruler).toContain('role="group"');
      expect(ruler).toContain('aria-label="Timeline beat ruler"');
      expect(track).toContain('class="timeline-ruler-track"');
      expect(track).toContain('role="slider"');
      expect(track).toContain('tabindex="0"');
      expect(track).toContain('aria-orientation="horizontal"');
      expect(track).toContain('aria-valuemin="0"');
      expect(track).toContain('[attr.aria-valuemax]="rulerTimeMax()"');
      expect(track).toContain('[attr.aria-valuenow]="rulerTimeNow()"');
      expect(track).toContain('[attr.aria-valuetext]="rulerValueText()"');
      expect(track).toContain('aria-describedby="ruler-keyboard-help"');
      expect(track).toContain('(keydown)="onRulerKeydown($event)"');
      expect(track).not.toContain('timeline-marker-jump');
      expect(track).not.toContain('onTickClick');
      expect(track).not.toMatch(/<button[^>]*timeline-tick/);
      expect(track).toMatch(/<span\s+class="timeline-tick"[\s\S]*aria-hidden="true"/);
      expect(track).toContain('[class.labelled]="tick.showLabel"');
      expect(track).toMatch(/@if \(tick\.showLabel\)/);
      expect(ruler).toContain('id="ruler-keyboard-help"');
      expect(ruler).toContain('timeline-marker-jump');
    });

    it('shows a floating time bubble only while a ruler scrub is active', () => {
      expect(template).toContain('@if (scrubBubble(); as bubble)');
      expect(template).toContain('class="timeline-scrub-bubble"');
      expect(template).toContain('[class.below]="bubble.below"');
      expect(template).toContain('[style.left.px]="bubble.left"');
      expect(template).toContain('{{ formatScrubTime(bubble.time) }}');
      expect(template).toMatch(/class="timeline-scrub-bubble"[\s\S]*aria-hidden="true"/);
    });

    it('keeps lane labels pinned to the lane viewport while panning', () => {
      expect(template).toContain('class="track-label');
      // The old absolutely positioned label travelled with the clips and left
      // the viewport on the first pan.
      expect(template).not.toContain(
        'absolute left-0 top-0 bottom-0 w-20 md:w-24'
      );

      const label = blocksFor('.track-label').join(' ');
      expect(label).toContain('position: sticky');
      expect(label).toContain('left: 0');
      // A vertical offset would pin the label to the scroller's top edge once
      // the lanes scroll vertically, detaching it from its own lane.
      expect(label).not.toMatch(/\btop:/);
    });

    it('gives truncated project names and relink filenames the full value in the title', () => {
      // The card name, active-project badge, resume button and relink
      // filename all ellipsize; the title must carry the full value.
      expect(template).toMatch(
        /class="project-open"[\s\S]*?\[attr\.title\]="project\.name"/
      );
      expect(template).toMatch(
        /class="[^"]*project-resume-last[^"]*"[\s\S]*?\[attr\.title\]="'Resume last project ' \+ pending\.name"/
      );
      expect(template).toMatch(
        /class="project-relink-name" \[attr\.title\]="clip\.name"/
      );
      expect(template).toMatch(
        /class="director-state"[\s\S]*?\[title\]="cinemaProjects\.activeProject\(\)\?\.name \|\| 'UNSAVED'"\n\s*>\{\{/
      );
      // A touch screen has no hover title, so the missing filename must wrap
      // there instead of staying cut off behind an ellipsis.
      expect(styles).toMatch(
        /@media \(hover: none\) \{\s*\.project-relink-name \{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/s
      );
    });

    it('holds every control at the touch floor', () => {
      const controls = [
        '.monitor-tab',
        '.monitor-transport-button',
        '.monitor-flip',
        '.monitor-empty-cta',
        '.monitor-scrub',
        '.zoom-button',
        '.timeline-tool',
        '.timeline-marker',
        '.timeline-ruler',
        '.timeline-toggle',
        '.capture-toggle',
        '.capture-angle',
        '.capture-select',
        '.capture-shutter',
        '.capture-card-actions button',
        '.export-window-select',
        '.safe-zone-toggle',
        '.director-button',
        '.command-row',
        '.project-open',
        '.project-delete',
        '.camera-retry-chip',
      ];

      const undersized = controls.filter(
        (selector) => floorOf(selector) < TOUCH_FLOOR_REM
      );

      expect(undersized).toEqual([]);
    });

    it('names the state of every toggle and picker instead of colour alone', () => {
      for (const binding of [
        '[attr.aria-pressed]="angle.isActive"',
        '[attr.aria-pressed]="camera.mirrored()"',
        '[attr.aria-pressed]="activePreset().id === preset.id"',
        '[attr.aria-pressed]="videoEngine.productionMode() === mode.id"',
      ]) {
        expect(template).toContain(binding);
      }

      // The deck rail and the on-picture flip are the angle controls themselves.
      expect(template).toContain('class="capture-angle"');
      expect(template).toContain('class="monitor-flip"');
    });

    it('replaces the remaining hover-only hints with visible help', () => {
      expect(template).not.toContain(
        'title="Click the monitor to drop Bezier anchors"'
      );
      expect(template).not.toContain('title="Velocity ramp:');
      expect(template).not.toContain(
        'title="Generate cues from every voiceover line"'
      );
      expect(template).not.toContain('title="Transcribe this clip');
      expect(template).not.toContain('needs the audio bed loaded');
      expect(template).not.toContain('Share a tab, window or display');
      expect(template).not.toContain(
        'Describe the concept below before synthesizing'
      );
      expect(template).not.toContain('[attr.title]="preset.description"');
      expect(template).not.toContain('[attr.title]="effect.hint"');

      expect(template).toContain('id="clip-tool-hint"');
      expect(template).toContain('id="ai-vfx-preset-hint"');
      expect(template).toContain('class="fx-dial-hint"');
      expect(template).toContain(
        'FLASH is available when a camera with a torch is on.'
      );
      expect(template).toContain(
        'Describe the concept below, then tap Synthesize.'
      );
      expect(template).toContain(
        'AUTO-DIRECT plans, stages, styles, animates and performs the whole'
      );
      expect(template).toContain('SCREEN shares a tab, window or display.');
      expect(template).toContain(
        'social.screenShareUnavailableReason(); as reason'
      );
    });
  });

  describe('preview rendering', () => {
    it('sizes the program monitor backing store from the delivery preset', async () => {
      const { component, fixture } = await createComponent();
      const canvas = fixture.nativeElement.querySelector(
        'canvas'
      ) as HTMLCanvasElement;
      // CinemaScope 4K is 2.39:1 — longest edge capped, ratio preserved.
      expect(canvas.width).toBe(1920);
      expect(canvas.height).toBe(803);

      component.selectProductionMode('vlog');
      fixture.detectChanges();

      // Mobile Story Cut is 9:16 — the backing store follows the preset.
      expect(canvas.width).toBe(1080);
      expect(canvas.height).toBe(1920);
    });

    it('paints the live camera feed and marks the first frame as ready', async () => {
      const { component, video, camera, renderFrame } =
        await createComponent();
      Object.defineProperty(video, 'videoWidth', {
        configurable: true,
        value: 1280,
      });
      Object.defineProperty(video, 'videoHeight', {
        configurable: true,
        value: 720,
      });
      await component.toggleCamera();
      (
        component as unknown as { syncCameraElement: () => void }
      ).syncCameraElement();
      (ctxStub.drawImage as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.drawImage).toHaveBeenCalledWith(
        video,
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
        expect.any(Number)
      );
      expect(camera.markPreviewReady).toHaveBeenCalled();
    });

    it('draws a decoded clip image instead of the signal placeholder', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const fakeImage = {
        complete: true,
        naturalWidth: 640,
        naturalHeight: 360,
      };
      jest
        .spyOn(globalThis as unknown as { Image: unknown }, 'Image')
        .mockImplementation(() => fakeImage as unknown as HTMLImageElement);
      videoEngine.getActiveClips.mockReturnValue([
        {
          id: 'clip-1',
          name: 'shot.png',
          url: 'blob:shot',
          startTime: 0,
          duration: 10,
          offset: 0,
          trackId: 't1',
          type: 'image',
          source: 'upload',
          effects: {
            upscale: false,
            bgRemoval: false,
            noiseReduction: false,
            brightness: 1,
            contrast: 1,
            filter: 'none',
            transition: 'cut',
            transitionDuration: 0,
            trimStart: 0,
            trimEnd: 0,
          },
        },
      ]);
      (ctxStub.drawImage as jest.Mock).mockClear();
      (ctxStub.createLinearGradient as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.drawImage).toHaveBeenCalledWith(
        fakeImage,
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
        expect.any(Number)
      );
      expect(ctxStub.createLinearGradient).not.toHaveBeenCalled();
    });

    it('loads AI concept art from a CORS-enabled provider URL', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const fakeImage = {
        complete: true,
        naturalWidth: 1024,
        naturalHeight: 576,
        crossOrigin: null as string | null,
      };
      jest
        .spyOn(globalThis as unknown as { Image: unknown }, 'Image')
        .mockImplementation(() => fakeImage as unknown as HTMLImageElement);
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          id: 'ai-frame',
          name: 'AI concept frame',
          url: 'https://cdn.example.test/concept.png',
          type: 'image',
          source: 'ai',
        }),
      ]);

      renderFrame();

      expect(fakeImage.crossOrigin).toBe('anonymous');
      expect(ctxStub.drawImage).toHaveBeenCalledWith(
        fakeImage,
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('scrubs a paused clip to the exact source frame', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({ offset: 2 }),
      ]);
      renderFrame();
      const video = decodeVideo(videos[0]);
      videoEngine.isPlaying.set(false);

      videoEngine.currentTime.set(3.5);
      renderFrame();
      expect(video.writes).toEqual([5.5]);

      // One frame of movement on the timeline must move the source by one frame.
      videoEngine.currentTime.set(3.54);
      renderFrame();
      expect(video.writes).toEqual([5.5, 5.54]);

      // Re-rendering the same instant is not a seek.
      renderFrame();
      expect(video.writes).toEqual([5.5, 5.54]);
    });

    it('parks the playhead inside the real media duration', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({ offset: 0, duration: 10 }),
      ]);
      renderFrame();
      const video = decodeVideo(videos[0], { duration: 4 });

      videoEngine.currentTime.set(9);
      renderFrame();

      expect(video.writes[0]).toBeCloseTo(3.999, 3);
      expect(video.writes[0]).toBeLessThan(4);
    });

    it('corrects drift only past the tolerance while playing', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([createVideoClip()]);
      renderFrame();
      const video = videos[0];
      const handle = decodeVideo(video, { currentTime: 5.5 });
      videoEngine.currentTime.set(5.5);
      videoEngine.isPlaying.set(true);

      renderFrame();
      expect(handle.writes).toEqual([]);

      video.currentTime = 6.4; // the element ran ahead of the playhead
      handle.writes.length = 0;
      renderFrame();
      expect(handle.writes).toEqual([5.5]);
    });

    it('taps a clip\u2019s own soundtrack so it reaches an exported master', async () => {
      const { videoEngine, renderFrame, exportService } =
        await createComponent();
      const videos = installVideoElement();
      exportService.connectClipAudio.mockReturnValue(true);
      videoEngine.getActiveClips.mockReturnValue([createVideoClip()]);

      renderFrame();

      expect(exportService.connectClipAudio).toHaveBeenCalledWith(videos[0]);
      // The source node owns the element's output once tapped, so leaving it
      // muted would silence the very track the master is meant to carry.
      expect(videos[0].muted).toBe(false);
    });

    it('parks clips that are no longer under the playhead', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({ id: 'a', url: 'blob:a' }),
      ]);
      renderFrame();
      const parked = decodeVideo(videos[0]);
      parked.setPaused(false);
      pauseSpy.mockClear();

      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({ id: 'b', url: 'blob:b', startTime: 20 }),
      ]);
      renderFrame();

      expect(pauseSpy).toHaveBeenCalled();
    });

    it('mirrors camera clips but never a screen share', async () => {
      const { videoEngine, fixture, renderFrame } = await createComponent();
      const canvas = fixture.nativeElement.querySelector(
        'canvas'
      ) as HTMLCanvasElement;
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({ source: 'camera' }),
      ]);
      renderFrame();
      decodeVideo(videos[0]);
      (ctxStub.translate as jest.Mock).mockClear();
      (ctxStub.drawImage as jest.Mock).mockClear();

      renderFrame();
      expect(ctxStub.translate).toHaveBeenCalledWith(canvas.width, 0);
      expect(ctxStub.drawImage).toHaveBeenCalled();

      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({ id: 'screen', url: 'blob:screen', source: 'screen' }),
      ]);
      renderFrame();
      decodeVideo(videos[1]);
      (ctxStub.translate as jest.Mock).mockClear();
      (ctxStub.drawImage as jest.Mock).mockClear();

      renderFrame();
      expect(ctxStub.drawImage).toHaveBeenCalled();
      expect(ctxStub.translate).not.toHaveBeenCalled();
    });

    it('names a blocked permission on the program monitor', async () => {
      const { camera, renderFrame } = await createComponent();
      camera.status.set('denied');
      camera.lastError.set('Camera permission denied.');
      (ctxStub.fillText as jest.Mock).mockClear();

      renderFrame();

      // The reason has to appear where the operator is looking, not only in the
      // sidebar — a black monitor is indistinguishable from a dead camera.
      expect(ctxStub.fillText).toHaveBeenCalledWith(
        'ACCESS DENIED',
        expect.any(Number),
        expect.any(Number)
      );
      expect(ctxStub.fillText).toHaveBeenCalledWith(
        'CAMERA PERMISSION DENIED.',
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('flags a live feed that never decodes a frame', async () => {
      const { component, renderFrame } = await createComponent();
      await component.toggleCamera();
      (ctxStub.fillText as jest.Mock).mockClear();

      renderFrame();

      // Authorized but frame-less is a distinct state from "permission denied".
      expect(ctxStub.fillText).toHaveBeenCalledWith(
        'LIVE FEED AUTHORIZED BUT NO FRAMES YET',
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('draws the free-tier brand watermark onto the program frame', async () => {
      const { renderFrame } = await createComponent();
      (ctxStub.fillText as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.fillText).toHaveBeenCalledWith(
        '©️ Smuve Jeff Presents',
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('leaves a decoding live feed unannotated', async () => {
      const { component, video, renderFrame } = await createComponent();
      Object.defineProperty(video, 'videoWidth', {
        configurable: true,
        value: 1280,
      });
      Object.defineProperty(video, 'videoHeight', {
        configurable: true,
        value: 720,
      });
      await component.toggleCamera();
      (ctxStub.fillText as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.fillText).not.toHaveBeenCalledWith(
        'LIVE FEED AUTHORIZED BUT NO FRAMES YET',
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('falls back to the signal placeholder while media is still decoding', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        {
          id: 'clip-2',
          name: 'take.webm',
          url: 'blob:take',
          startTime: 0,
          duration: 10,
          offset: 0,
          trackId: 't1',
          type: 'video',
          source: 'camera',
          effects: {
            upscale: false,
            bgRemoval: false,
            noiseReduction: false,
            brightness: 1,
            contrast: 1,
            filter: 'none',
            transition: 'cut',
            transitionDuration: 0,
            trimStart: 0,
            trimEnd: 0,
          },
        },
      ]);
      (ctxStub.drawImage as jest.Mock).mockClear();
      (ctxStub.createLinearGradient as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.createLinearGradient).toHaveBeenCalled();
      // The layer itself is composited every frame — that draw is the renderer's
      // own scratch canvas. What must never happen is decoded *media* reaching
      // the frame, so the assertion names that rather than banning drawImage.
      const drawnSources = (ctxStub.drawImage as jest.Mock).mock.calls.map(
        (call) => call[0]
      );
      expect(
        drawnSources.filter(
          (source) =>
            source instanceof HTMLVideoElement ||
            source instanceof HTMLImageElement
        )
      ).toEqual([]);
    });
  });

  describe('CGI stage', () => {
    it('adds a real Three.js overlay clip on the overlay lane', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.addClip.mockReturnValue('cgi-1');
      videoEngine.currentTime.set(4);

      component.addCgiLayer();

      const [trackId, clip] = videoEngine.addClip.mock.calls[0];
      expect(trackId).toBe('t2');
      expect(clip.type).toBe('overlay');
      expect(clip.effects.cgiScene.enabled).toBe(true);
      expect(clip.effects.cgiScene.objects[0].kind).toBe('torus');
      expect(component.selectedClipId()).toBe('cgi-1');
    });

    it('persists scene edits onto the selected CGI clip', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        url: '',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      const next = {
        ...createDefaultCgiScene(),
        cameraMove: 'push-in' as const,
        lightIntensity: 2.2,
      };
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');

      component.updateSelectedCgiScene(next);

      expect(videoEngine.updateClip).toHaveBeenCalledWith('cgi-1', {
        effects: { ...clip.effects, cgiScene: next },
      });
    });

    it('refuses a scene edit while the CGI lane is locked', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        url: '',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      videoEngine.trackOfClip.mockReturnValue({
        id: 't2',
        name: 'Overlays',
        locked: true,
      });
      component.selectedClipId.set('cgi-1');

      component.updateSelectedCgiScene({
        ...createDefaultCgiScene(),
        cameraMove: 'push-in',
      });

      expect(component.selectedCgiLaneLocked()).toBe(true);
      expect(videoEngine.updateClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('LOCKED');
    });

    it('shows the 3D surface status only while starting or failed', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');
      const renderer = (
        component as unknown as {
          cgiRenderer: { status: { set: (value: string) => void } };
        }
      ).cgiRenderer;

      renderer.status.set('ready');
      expect(component.cgiSurfaceStatus()).toBeNull();

      renderer.status.set('starting');
      expect(component.cgiSurfaceStatus()).toBe('starting');

      renderer.status.set('failed');
      expect(component.cgiSurfaceStatus()).toBe('failed');
    });

    it('lets the host retry a failed 3D surface', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');
      const renderer = (
        component as unknown as {
          cgiRenderer: {
            status: { set: (value: string) => void; (): string };
            statusDetail: { set: (value: string) => void };
          };
        }
      ).cgiRenderer;

      renderer.status.set('failed');
      renderer.statusDetail.set('The GPU could not create the 3D stage.');
      expect(component.cgiSurfaceStatus()).toBe('failed');

      component.retryCgiSurface();

      expect(renderer.status()).toBe('idle');
      expect(renderer.statusDetail()).toBe('');
      expect(component.cgiSurfaceStatus()).toBeNull();
    });

    it('unfolds the FX matrix so a failed surface note is reachable', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');
      component.isStackedLayout.set(true);
      expect(component.isSectionCollapsed('fx')).toBe(true);
      const renderer = (
        component as unknown as {
          cgiRenderer: { status: { set: (value: string) => void } };
        }
      ).cgiRenderer;

      renderer.status.set('failed');
      TestBed.flushEffects();

      expect(component.isSectionCollapsed('fx')).toBe(false);

      // The reveal is temporary: recovery puts the host's fold back.
      renderer.status.set('ready');
      TestBed.flushEffects();
      expect(component.isSectionCollapsed('fx')).toBe(true);
    });

    it('opens the failure reason from the monitor badge without hover', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');
      const renderer = (
        component as unknown as {
          cgiRenderer: {
            status: { set: (value: string) => void };
            statusDetail: { set: (value: string) => void };
          };
        }
      ).cgiRenderer;

      renderer.status.set('failed');
      renderer.statusDetail.set('The GPU dropped the 3D surface; rebuilding it.');

      component.toggleCgiReason();
      expect(component.cgiReasonOpen()).toBe(true);
      component.toggleCgiReason();
      expect(component.cgiReasonOpen()).toBe(false);

      // Retrying closes the line; a healthy stage ignores the tap entirely.
      component.toggleCgiReason();
      component.retryCgiSurface();
      expect(component.cgiReasonOpen()).toBe(false);
      renderer.status.set('ready');
      component.toggleCgiReason();
      expect(component.cgiReasonOpen()).toBe(false);
    });

    it('closes the failure reason on an outside tap or when the monitor leaves view', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');
      const renderer = (
        component as unknown as {
          cgiRenderer: { status: { set: (value: string) => void } };
        }
      ).cgiRenderer;
      renderer.status.set('failed');
      component.toggleCgiReason();
      expect(component.cgiReasonOpen()).toBe(true);

      // A tap inside the monitor readouts keeps the reason open.
      const inside = document.createElement('div');
      inside.className = 'monitor-badges';
      document.body.append(inside);
      inside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(component.cgiReasonOpen()).toBe(true);

      // Anywhere else on the page dismisses it.
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(component.cgiReasonOpen()).toBe(false);

      // Scrolling the reason out of the viewport dismisses it as well.
      component.toggleCgiReason();
      expect(component.cgiReasonOpen()).toBe(true);
      const line = document.createElement('p');
      line.id = 'cgi-surface-reason';
      line.getBoundingClientRect = () =>
        ({
          top: 900,
          bottom: 930,
          left: 0,
          right: 0,
          width: 0,
          height: 30,
          x: 0,
          y: 900,
          toJSON: () => ({}),
        }) as DOMRect;
      document.body.append(line);
      const originalHeight = window.innerHeight;
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: 500,
      });
      document.dispatchEvent(new Event('scroll'));
      expect(component.cgiReasonOpen()).toBe(false);

      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalHeight,
      });
      line.remove();
      inside.remove();

      // Switching the monitor away is a context change, so it dismisses too.
      component.toggleCgiReason();
      expect(component.cgiReasonOpen()).toBe(true);
      component.setMonitorSource('camera');
      expect(component.cgiReasonOpen()).toBe(false);
      component.setMonitorSource('program');

      // Escape closes it for keyboard users, even from a focused field.
      component.toggleCgiReason();
      expect(component.cgiReasonOpen()).toBe(true);
      const field = document.createElement('input');
      document.body.append(field);
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      expect(component.cgiReasonOpen()).toBe(false);
      field.remove();
    });

    it('leaves the FX matrix folded when the host folds it during a failure', async () => {
      const { component, videoEngine, fixture } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');
      component.isStackedLayout.set(true);
      const renderer = (
        component as unknown as {
          cgiRenderer: {
            status: { set: (value: string) => void; (): string };
          };
        }
      ).cgiRenderer;

      renderer.status.set('failed');
      TestBed.flushEffects();
      expect(component.isSectionCollapsed('fx')).toBe(false);

      // A host who folds it again keeps it folded, even while still failed.
      component.toggleSection('fx');
      fixture.detectChanges();
      TestBed.flushEffects();
      expect(component.isSectionCollapsed('fx')).toBe(true);

      // The header badge's action still reaches the renderer.
      component.retryCgiSurface();
      expect(renderer.status()).toBe('idle');
    });

    it('announces the 3D stage failure and recovery to screen readers', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');
      const renderer = (
        component as unknown as {
          cgiRenderer: {
            status: { set: (value: string) => void };
            statusDetail: { set: (value: string) => void };
          };
        }
      ).cgiRenderer;

      renderer.status.set('failed');
      renderer.statusDetail.set('The GPU dropped the 3D surface; rebuilding it.');
      TestBed.flushEffects();
      expect(component.cgiSurfaceAnnouncement()).toContain('3D stage failed');
      expect(component.cgiSurfaceAnnouncement()).toContain('GPU dropped');

      renderer.status.set('ready');
      TestBed.flushEffects();
      expect(component.cgiSurfaceAnnouncement()).toBe(
        'The 3D stage is rendering again.'
      );
    });

    it('parks the playhead on a CGI key time in the selected clip', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        startTime: 10,
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');

      component.seekToCgiKey(2.5);

      expect(videoEngine.seek).toHaveBeenCalledWith(12.5);
    });

    it('clamps the CGI playhead to the layer it authors', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        url: '',
        startTime: 10,
        duration: 6,
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');

      // Playhead past the layer: the label must not promise a key at 20s.
      videoEngine.currentTime.set(30);
      expect(component.cgiPlayheadInClip()).toBe(false);
      expect(component.cgiPlayhead()).toBe(6);

      videoEngine.currentTime.set(12.5);
      expect(component.cgiPlayheadInClip()).toBe(true);
      expect(component.cgiPlayhead()).toBe(2.5);

      // A key restored from a project that sat past the layer is reachable.
      component.seekToCgiKey(40);
      expect(videoEngine.seek).toHaveBeenLastCalledWith(16);
    });

    it('removes the CGI clip instead of leaving an empty placeholder', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({
        id: 'cgi-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        url: '',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('cgi-1');

      component.removeSelectedCgiLayer();

      expect(videoEngine.removeClip).toHaveBeenCalledWith('cgi-1');
      expect(videoEngine.updateClip).not.toHaveBeenCalled();
      expect(component.selectedClipId()).toBeNull();
    });

    it('does not mistake a CGI overlay for a storyboard shot card', async () => {
      const { component } = await createComponent();
      const clip = createVideoClip({
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        url: '',
        effects: {
          ...createVideoClip().effects,
          cgiScene: createDefaultCgiScene(),
        },
      });

      expect(component.isShotCard(clip)).toBe(false);
      expect(
        component.isShotCard({ ...clip, effects: createVideoClip().effects }),
      ).toBe(true);
    });

    it('composites the rendered WebGL canvas and skips the signal placeholder', async () => {
      const { component, videoEngine, renderFrame } = await createComponent();
      const scene = createDefaultCgiScene();
      const cgiCanvas = document.createElement('canvas');
      const renderSpy = jest
        .spyOn(
          (component as unknown as { cgiRenderer: { render: () => unknown } })
            .cgiRenderer as { render: () => HTMLCanvasElement },
          'render',
        )
        .mockReturnValue(cgiCanvas);
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          id: 'cgi-1',
          trackId: 't2',
          type: 'overlay',
          source: 'ai',
          url: '',
          effects: { ...createVideoClip().effects, cgiScene: scene },
        }),
      ]);
      (ctxStub.drawImage as jest.Mock).mockClear();
      (ctxStub.createLinearGradient as jest.Mock).mockClear();

      renderFrame();

      expect(renderSpy).toHaveBeenCalledWith(
        scene,
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
        expect.any(Number),
      );
      expect(ctxStub.drawImage).toHaveBeenCalledWith(cgiCanvas, 0, 0);
      expect(ctxStub.createLinearGradient).not.toHaveBeenCalled();
      renderSpy.mockRestore();
    });

    it('preloads a CGI layer model before the first master frame of the export', async () => {
      const { component, videoEngine, exportService } = await createComponent();
      const model: CgiObject = {
        id: 'hero',
        name: 'hero.glb',
        kind: 'model',
        color: '#94a3b8',
        position: [0, 0, 0],
        scale: 1,
        spin: 0.4,
        modelDataUrl: 'data:model/gltf-binary;base64,Z2xURgAAAAAAAAA=',
      };
      const scene: CgiSceneSettings = {
        ...createDefaultCgiScene(),
        objects: [model],
      };
      const clip = createVideoClip({
        id: 'cgi-model-1',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        url: '',
        duration: 5,
        effects: { ...createVideoClip().effects, cgiScene: scene },
      });
      videoEngine.tracks.set([
        {
          id: 't2',
          name: 'Overlays',
          type: 'overlay',
          muted: false,
          locked: false,
          clips: [clip],
        },
      ]);
      videoEngine.getActiveClips.mockReturnValue([clip]);
      component.exportCodec.set('webm');
      exportService.startVideoExport.mockResolvedValue({
        recorder: { stop: jest.fn() },
        result: Promise.resolve(new Blob(['frame'], { type: 'video/webm' })),
        mimeType: 'video/webm;codecs=vp9',
      });

      const renderer = (
        component as unknown as {
          cgiRenderer: {
            preload: (scenes: readonly CgiSceneSettings[]) => Promise<void>;
            render: (...args: unknown[]) => HTMLCanvasElement | null;
          };
        }
      ).cgiRenderer;
      const order: string[] = [];
      const preload = jest
        .spyOn(renderer, 'preload')
        .mockImplementation(async () => {
          order.push('preload');
        });
      const cgiCanvas = document.createElement('canvas');
      const render = jest.spyOn(renderer, 'render').mockImplementation(() => {
        order.push('render');
        return cgiCanvas;
      });
      (ctxStub.drawImage as jest.Mock).mockClear();

      const exported = await (
        component as unknown as {
          runExportRange: (start: number, seconds: number) => Promise<boolean>;
        }
      ).runExportRange(0, 0.5);

      expect(exported).toBe(true);
      // The scene is read off the timeline, so a model that is still parsing
      // cannot be encoded as an empty CGI slot. `runExportRange` paints its
      // pre-roll master frame before the recorder opens, so a skipped or
      // delayed read shows up here as a missing call or a flipped order.
      expect(preload).toHaveBeenCalledWith([scene]);
      expect(order[0]).toBe('preload');
      expect(order).toContain('render');
      const { width, height } = component.exportDimensions();
      expect(render).toHaveBeenCalledWith(scene, width, height, 0, 5);
      expect(ctxStub.drawImage).toHaveBeenCalledWith(cgiCanvas, 0, 0);
    });
  });

  describe('cinema engine room upgrades', () => {
    it('composites a clip through its transition instead of drawing straight in', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: { ...createVideoClip().effects, transition: 'wipe-right', transitionDuration: 2 },
        }),
      ]);
      (ctxStub.clip as jest.Mock).mockClear();

      renderFrame();

      // A wipe is a real clip region; an alpha ramp could never express it.
      expect(ctxStub.clip).toHaveBeenCalled();
    });

    it('slides a clip through a slide transition', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: { ...createVideoClip().effects, transition: 'slide-left', transitionDuration: 2 },
        }),
      ]);
      (ctxStub.translate as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.translate).toHaveBeenCalled();
    });

    it('carries every colour look into the canvas filter', async () => {
      const { component } = await createComponent();
      const resolve = (
        component as unknown as {
          resolveCanvasFilter: (effects: VideoClip['effects']) => string;
        }
      ).resolveCanvasFilter.bind(component);

      const looks = [
        'none',
        'cinematic',
        'vivid',
        'mono',
        'noir',
        'bleach-bypass',
        'teal-orange',
        'sepia',
        'dream',
        'cold-steel',
        'golden-hour',
        'neon-pulse',
      ] as const;

      looks.forEach((filter) => {
        const style = resolve(
          createVideoClip({ effects: { ...createVideoClip().effects, filter } }).effects
        );
        // Every look must produce a real filter chain, and the clip's own
        // brightness/contrast dials must survive the look being applied.
        expect(style).toContain('brightness(');
        expect(style).toContain('contrast(');
        if (filter === 'mono' || filter === 'noir') {
          expect(style).toContain('grayscale(1)');
        }
      });
    });

    it('erases a green screen when background removal is on', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      // A uniformly green frame: every pixel is the key colour.
      const green = new Uint8ClampedArray(1920 * 803 * 4);
      for (let i = 0; i < green.length; i += 4) { green[i] = 0; green[i + 1] = 255; green[i + 2] = 0; green[i + 3] = 255; }
      (ctxStub.getImageData as jest.Mock).mockReturnValue({
        width: 1920,
        height: 803,
        data: green,
      });
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: { ...createVideoClip().effects, bgRemoval: true },
        }),
      ]);
      (ctxStub.putImageData as jest.Mock).mockClear();

      renderFrame();

      const written = (ctxStub.putImageData as jest.Mock).mock.calls[0][0] as {
        data: Uint8ClampedArray;
      };
      expect(written.data[3]).toBe(0);
    });

    it('skips background removal when the canvas cannot be read', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      (ctxStub.getImageData as jest.Mock).mockImplementation(() => {
        throw new DOMException('tainted');
      });
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: { ...createVideoClip().effects, bgRemoval: true },
        }),
      ]);

      // A cross-origin frame that cannot be read must not take the whole
      // render down — the rest of the grade still ships.
      expect(() => renderFrame()).not.toThrow();
    });

    it('keys a green screen with explicit chroma settings and keeps the subject', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const data = new Uint8ClampedArray([0, 255, 0, 255, 255, 0, 0, 255]);
      (ctxStub.getImageData as jest.Mock).mockReturnValue({ width: 2, height: 1, data });
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: {
            ...createVideoClip().effects,
            bgRemoval: false,
            chromaKey: {
              enabled: true, preset: 'green', keyColor: [0, 255, 0],
              similarity: 0.32, smoothness: 0.28, spill: 0.6,
            },
          },
        }),
      ]);

      renderFrame();

      const written = (ctxStub.putImageData as jest.Mock).mock.calls[0][0] as { data: Uint8ClampedArray };
      expect(written.data[3]).toBe(0); // green backdrop keyed out
      expect(written.data[7]).toBe(255); // red subject kept
    });

    it('applies a mask to the clip layer', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: {
            ...createVideoClip().effects,
            mask: { shape: 'ellipse', x: 0.5, y: 0.5, w: 0.3, h: 0.3, angle: 0, feather: 0, invert: false },
          },
        }),
      ]);
      (ctxStub.drawImage as jest.Mock).mockClear();

      renderFrame();

      // The mask composites its erase layer with destination-out.
      const composites = (ctxStub.drawImage as jest.Mock).mock.calls;
      expect(composites.length).toBeGreaterThan(0);
    });

    it('scales an overlay clip down for picture-in-picture', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: {
            ...createVideoClip().effects,
            pip: { enabled: true, preset: 'bottom-right', size: 0.33 },
          },
        }),
      ]);
      renderFrame();
      decodeVideo(videos[0]);
      (ctxStub.scale as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.scale).toHaveBeenCalledWith(0.33, 0.33);
    });

    it('softens the frame when noise reduction is on', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: { ...createVideoClip().effects, noiseReduction: true },
        }),
      ]);

      renderFrame();

      // The denoise pass re-composites the frame through a blur.
      const filters = (ctxStub.drawImage as jest.Mock).mock.calls.length;
      expect(filters).toBeGreaterThan(1);
    });

    it('burns a title card into the feed', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          type: 'overlay',
          effects: {
            ...createVideoClip().effects,
            title: {
              text: 'ACT ONE',
              subtitle: 'The Setup',
              style: 'title-card',
              position: 'center',
            },
          },
        }),
      ]);
      (ctxStub.fillText as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.fillText).toHaveBeenCalledWith(
        'ACT ONE',
        expect.any(Number),
        expect.any(Number)
      );
      expect(ctxStub.fillText).toHaveBeenCalledWith(
        'The Setup',
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('draws a narration line as a subtitle on the monitor', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          type: 'overlay',
          effects: {
            ...createVideoClip().effects,
            voiceover: { text: 'Somewhere past midnight.', voice: 'Deep Bass (Male)', rendered: true },
          },
        }),
      ]);
      (ctxStub.fillText as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.fillText).toHaveBeenCalledWith(
        'Somewhere past midnight.',
        expect.any(Number),
        expect.any(Number)
      );
      // The voice identity is part of the readout.
      expect(ctxStub.fillText).toHaveBeenCalledWith(
        expect.stringContaining('DEEP BASS (MALE)'),
        expect.any(Number),
        expect.any(Number)
      );
    });

    it('applies the FX rack dials over the composited frame', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: {
            ...createVideoClip().effects,
            fx: [
              { id: 'vignette', value: 0.6 },
              { id: 'scanlines', value: 0.5 },
              { id: 'letterbox', value: 0.4 },
            ],
          },
        }),
      ]);
      (ctxStub.createRadialGradient as jest.Mock).mockClear();

      renderFrame();

      // Vignette is a radial falloff; scanlines and letterbox paint bars.
      expect(ctxStub.createRadialGradient).toHaveBeenCalled();
      expect(ctxStub.fillRect).toHaveBeenCalled();
    });

    it('paints the flash effect as a lighting look on the frame', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: {
            ...createVideoClip().effects,
            fx: [{ id: 'flash', value: 0.7 }],
          },
        }),
      ]);
      (ctxStub.createRadialGradient as jest.Mock).mockClear();
      (ctxStub.fillRect as jest.Mock).mockClear();

      renderFrame();

      // A hot core (radial falloff) plus a full-frame wash.
      expect(ctxStub.createRadialGradient).toHaveBeenCalled();
      expect(
        (ctxStub.fillRect as jest.Mock).mock.calls.length
      ).toBeGreaterThanOrEqual(2);
    });

    it('ignores FX rack entries that are not real effects', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          effects: {
            ...createVideoClip().effects,
            fx: [{ id: 'bogus', value: 0.5 }] as never,
          },
        }),
      ]);

      expect(() => renderFrame()).not.toThrow();
    });

    // An upload never mirrors, so `scale`/`translate` in these two tests can
    // only come from the clip's own camera move.
    const staticSource = { source: 'upload' as const };

    it('moves a clip with a Ken Burns push', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          ...staticSource,
          effects: { ...createVideoClip().effects, motion: 'ken-burns-in' },
        }),
      ]);
      renderFrame();
      // The element has to have decoded before a camera move means anything.
      decodeVideo(videos[0]);
      (ctxStub.scale as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.scale).toHaveBeenCalled();
    });

    it('wraps a long caption inside a vertical frame and lifts it off the chrome', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.captionAt.mockReturnValue({
        id: 'c1',
        start: 0,
        end: 5,
        text: 'A long vertical caption that has to wrap so every word stays inside the safe frame',
      });
      const drawn: { text: string; y: number }[] = [];
      const ctx = {
        font: '',
        textAlign: '',
        textBaseline: '',
        fillStyle: '',
        save: jest.fn(),
        restore: jest.fn(),
        fillRect: jest.fn(),
        fillText: jest.fn((text: string, _x: number, y: number) => {
          drawn.push({ text, y });
          return undefined;
        }),
        measureText: jest.fn((text: string) => ({ width: text.length * 12 })),
      };
      const canvas = { width: 540, height: 960 } as HTMLCanvasElement;

      (
        component as unknown as {
          drawCaptionCue: (
            context: unknown,
            surface: HTMLCanvasElement,
            time: number
          ) => void;
        }
      ).drawCaptionCue(ctx, canvas, 1);

      // One line would run past the scrim, so it wraps instead of overflowing.
      expect(drawn.length).toBeGreaterThan(1);
      expect(drawn.map((line) => line.text).join(' ')).toContain('safe frame');
      // Every line sits above the 18% band the platform's controls cover.
      expect(drawn.every((line) => line.y < 960 * 0.82 + 1)).toBe(true);
      expect(drawn.every((line) => line.y > 0)).toBe(true);
    });

    it('scales the lower third type with the frame instead of a fixed 16px', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.lowerThird.set({
        enabled: true,
        title: 'S.M.U.V.E Live',
        subtitle: 'Vlog studio check',
      });
      const fonts: string[] = [];
      let currentFont = '';
      const ctx = {
        get font() {
          return currentFont;
        },
        set font(value: string) {
          currentFont = value;
        },
        fillStyle: '',
        textAlign: '',
        save: jest.fn(),
        restore: jest.fn(),
        fillRect: jest.fn(),
        fillText: jest.fn(() => fonts.push(currentFont)),
        measureText: jest.fn((text: string) => ({ width: text.length * 10 })),
      };

      (
        component as unknown as {
          drawLowerThird: (context: unknown, surface: { width: number; height: number }) => void;
        }
      ).drawLowerThird(ctx, { width: 1920, height: 1080 });

      // 1920 design width -> ~35px title, ~23px subtitle, not 16/12.
      expect(fonts[0]).toContain('50px');
      expect(fonts[1]).toContain('31px');
    });

    it('reserves the platform chrome band in the vertical safe-zone guide', async () => {
      const { component } = await createComponent();
      const insets = (
        component as unknown as {
          frameInsets: (canvas: { width: number; height: number }) => {
            side: number;
            top: number;
            bottom: number;
          };
        }
      ).frameInsets;

      expect(insets.call(component, { width: 540, height: 960 })).toMatchObject({
        side: 0.08,
        top: 0.14,
        bottom: 0.18,
      });
      expect(insets.call(component, { width: 1920, height: 1080 })).toMatchObject({
        side: 0.12,
        top: 0.1,
        bottom: 0.1,
      });
    });

    it('burns the active caption cue into the feed', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      videoEngine.captionAt.mockReturnValue({ id: 'c1', start: 0, end: 5, text: 'Hello captions' });
      (ctxStub.fillText as jest.Mock).mockClear();

      renderFrame();

      const texts = (ctxStub.fillText as jest.Mock).mock.calls.map((c) => String(c[0]));
      expect(texts).toContain('Hello captions');
    });

    it('applies a clip template bundle to the selected clip', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ id: 'tpl-clip', duration: 10 });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('tpl-clip');
      component.templateId.set('vintage-film');
      videoEngine.updateClip.mockClear();

      component.applyClipTemplate();

      expect(videoEngine.updateClip).toHaveBeenCalledWith(
        'tpl-clip',
        expect.objectContaining({
          effects: expect.objectContaining({ filter: 'sepia' }),
        }),
      );
      expect(component.aiFeedback()).toContain('TEMPLATE APPLIED');
    });

    it('freezes the selected clip at the playhead', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ id: 'freeze-clip', startTime: 2, duration: 8 });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('freeze-clip');
      videoEngine.currentTime.set(5);

      component.toggleFreeze();

      expect(videoEngine.updateClip).toHaveBeenCalledWith(
        'freeze-clip',
        expect.objectContaining({
          effects: expect.objectContaining({ freezeAt: 3 }),
        }),
      );
    });

    it('applies a velocity speed ramp preset to the selected clip', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ id: 'ramp-clip', duration: 10 });
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('ramp-clip');

      component.applySpeedRamp('swoosh');

      expect(videoEngine.updateClip).toHaveBeenCalledWith(
        'ramp-clip',
        expect.objectContaining({
          effects: expect.objectContaining({
            speedCurve: expect.arrayContaining([
              expect.objectContaining({ speed: 4 }),
            ]),
          }),
        }),
      );
      expect(component.aiFeedback()).toContain('SPEED RAMP APPLIED');
    });

    it('applies a keyframe scale transform to the frame', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          ...staticSource,
          effects: {
            ...createVideoClip().effects,
            motion: 'none',
            keyframes: [
              { id: 'k1', time: 0, property: 'scale', value: 1, easing: 'linear' },
              { id: 'k2', time: 10, property: 'scale', value: 2, easing: 'linear' },
            ],
          },
        }),
      ]);
      videoEngine.currentTime.set(5); // halfway through the 10s clip
      renderFrame();
      decodeVideo(videos[0]);
      (ctxStub.scale as jest.Mock).mockClear();

      renderFrame();

      // Halfway through the clip the interpolated scale is 1.5.
      expect(ctxStub.scale).toHaveBeenCalledWith(1.5, 1.5);
    });

    it('adds a keyframe for the selected clip at the playhead', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ id: 'kf-clip', startTime: 2, duration: 6 });
      videoEngine.tracks.set([
        { id: 't1', name: 'Visuals', type: 'visual', muted: false, locked: false, clips: [clip] },
      ]);
      videoEngine.findClip.mockReturnValue(clip);
      component.selectedClipId.set('kf-clip');
      videoEngine.currentTime.set(4); // 2s into the clip
      component.keyframeProperty.set('opacity');
      component.keyframeValue.set(0.5);

      component.addKeyframeAtPlayhead();

      expect(videoEngine.addClipKeyframe).toHaveBeenCalledWith(
        'kf-clip',
        expect.objectContaining({ time: 2, property: 'opacity', value: 0.5 }),
      );
      expect(component.aiFeedback()).toContain('KEYFRAME ADDED');
      expect(component.selectedKeyframeCount()).toBeGreaterThanOrEqual(0);
    });

    it('leaves a static clip untransformed', async () => {
      const { videoEngine, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({
          ...staticSource,
          effects: { ...createVideoClip().effects, motion: 'none' },
        }),
      ]);
      renderFrame();
      decodeVideo(videos[0]);
      (ctxStub.scale as jest.Mock).mockClear();

      renderFrame();

      expect(ctxStub.scale).not.toHaveBeenCalled();
    });

    it('cuts a title card onto the overlays lane with its text intact', async () => {
      const { component, videoEngine } = await createComponent();
      component.titleText.set('Cold Open');
      component.titleSubtitle.set('Chapter One');
      component.titleStyle.set('lower-third');
      component.titleDuration.set(6);

      component.addTitleCard();

      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't2',
        expect.objectContaining({
          duration: 6,
          effects: expect.objectContaining({
            title: {
              text: 'Cold Open',
              subtitle: 'Chapter One',
              style: 'lower-third',
              position: 'center',
            },
          }),
        })
      );
      expect(component.aiFeedback()).toContain('TITLE CARD CUT IN');
    });

    it('refuses an empty title card', async () => {
      const { component, videoEngine } = await createComponent();
      component.titleText.set('   ');

      component.addTitleCard();

      expect(videoEngine.addClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('TYPE THE TITLE TEXT FIRST');
    });

    it('re-edits the selected card instead of re-cutting it', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.findClip.mockReturnValue({
        id: 'title-1',
        name: 'TITLE · Old',
        duration: 4,
        trackId: 't2',
        effects: {
          ...createVideoClip().effects,
          title: {
            text: 'Old',
            subtitle: '',
            style: 'title-card' as const,
            position: 'center' as const,
          },
        },
      });
      component.selectedClipId.set('title-1');
      component.titleText.set('New');

      component.updateSelectedTitle();

      expect(videoEngine.updateClip).toHaveBeenCalledWith(
        'title-1',
        expect.objectContaining({
          name: 'TITLE · New',
          effects: expect.objectContaining({
            title: expect.objectContaining({ text: 'New' }),
          }),
        })
      );
    });

    it('cuts narration onto the AI voiceovers lane and speaks it', async () => {
      const { component, videoEngine, speechSynthesis } =
        await createComponent();
      component.narrationText.set('The city never sleeps.');
      component.narrationVoice.set('Deep Bass (Male)');

      component.addNarrationLine();

      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't3',
        expect.objectContaining({
          effects: expect.objectContaining({
            voiceover: expect.objectContaining({
              text: 'The city never sleeps.',
              voice: 'Deep Bass (Male)',
            }),
          }),
        })
      );
      expect(speechSynthesis.speak).toHaveBeenCalledWith(
        'The city never sleeps.',
        expect.objectContaining({ forceArchetype: 'Deep Bass (Male)' })
      );
    });

    it('still cuts the narration when the browser has no speech engine', async () => {
      const { component, videoEngine, speechSynthesis } =
        await createComponent();
      speechSynthesis.speak.mockImplementation(() => {
        throw new Error('no speech engine');
      });
      component.narrationText.set('Transcript only.');

      component.addNarrationLine();

      // The transcript is the deliverable; the audio is a bonus.
      expect(videoEngine.addClip).toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('NARRATION CUT IN');
    });

    it('refuses an empty narration line', async () => {
      const { component, videoEngine } = await createComponent();
      component.narrationText.set('  ');

      component.addNarrationLine();

      expect(videoEngine.addClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('TYPE THE NARRATION LINE FIRST');
    });

    it('grades the whole timeline from one look', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.gradeAllClips = jest.fn().mockReturnValue(7);
      component.selectedFilter.set('noir');

      component.gradeWholeTimeline();

      expect(videoEngine.gradeAllClips).toHaveBeenCalledWith('noir');
      expect(component.aiFeedback()).toContain('7 CLIP(S) UPDATED');
    });

    it('arms a social cutdown by re-targeting the timeline length', async () => {
      const { component, videoEngine } = await createComponent();
      const cutdown = component.socialCutdowns[0];

      component.applySocialCutdown(cutdown);

      expect(videoEngine.duration()).toBe(cutdown.seconds);
      expect(component.cutdownAspect()?.ratio).toBe(cutdown.aspectRatio);
      expect(component.aiFeedback()).toContain('SOCIAL CUTDOWN ARMED');
    });

    it('releases onto the master chosen while a cutdown was armed', async () => {
      const { component, videoEngine } = await createComponent();
      component.applySocialCutdown(component.socialCutdowns[0]);

      component.selectDeliveryPreset('vlog-mobile-story');
      component.clearSocialCutdown();

      expect(videoEngine.applyDeliveryPreset).toHaveBeenLastCalledWith(
        'vlog-mobile-story'
      );
    });

    it('re-plans Film Maker ranges when a cutdown shortens the timeline', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(600);
      component.openFilmMaker();
      expect(component.availableExportRanges().length).toBeGreaterThan(1);
      expect(component.selectedRangeCount()).toBe(
        component.availableExportRanges().length
      );

      const cutdown = component.socialCutdowns[0];
      component.applySocialCutdown(cutdown);

      expect(component.availableExportRanges().length).toBeGreaterThan(0);
      expect(
        component
          .availableExportRanges()
          .every((range) => range.end <= cutdown.seconds)
      ).toBe(true);
      expect(component.selectedRangeCount()).toBe(
        component.availableExportRanges().length
      );
    });

    it('releases a cutdown back onto the delivery preset', async () => {
      const { component, videoEngine } = await createComponent();
      component.applySocialCutdown(component.socialCutdowns[0]);

      component.clearSocialCutdown();

      expect(component.cutdownAspect()).toBeNull();
      expect(videoEngine.applyDeliveryPreset).toHaveBeenCalledWith(
        'movie-cinema-4k'
      );
    });

    it('cuts the visuals lane into scene cards from the act structure', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.cutLaneIntoScenes = jest.fn().mockReturnValue(3);

      component.cutTimelineIntoScenes();

      expect(videoEngine.cutLaneIntoScenes).toHaveBeenCalledWith('t1', 'act');
      expect(component.aiFeedback()).toContain('3 ACTS');
    });

    it('falls back to any structure when no act markers exist', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.cutLaneIntoScenes = jest
        .fn()
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(5);

      component.cutTimelineIntoScenes();

      expect(videoEngine.cutLaneIntoScenes).toHaveBeenLastCalledWith('t1');
      expect(component.aiFeedback()).toContain('5 SECTIONS');
    });

    it('says so when there is no structure to cut into scenes', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.cutLaneIntoScenes = jest.fn().mockReturnValue(0);

      component.cutTimelineIntoScenes();

      expect(component.aiFeedback()).toContain('NO STRUCTURE MARKERS YET');
    });

    it('pushes the rack onto every clip under the playhead', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([
        createVideoClip({ id: 'clip-a' }),
        createVideoClip({ id: 'clip-b' }),
      ]);
      component.setFxValue('vignette', 0.5);

      component.applyFxRackToActiveClips();

      expect(videoEngine.updateClip).toHaveBeenCalledWith(
        'clip-a',
        expect.objectContaining({
          effects: expect.objectContaining({
            fx: [{ id: 'vignette', value: 0.5 }],
          }),
        })
      );
      expect(component.aiFeedback()).toContain('VIGNETTE 50%');
    });

    it('reports a rack applied with no clip under the playhead', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.getActiveClips.mockReturnValue([]);

      component.applyFxRackToActiveClips();

      expect(videoEngine.updateClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('NO ACTIVE CLIPS');
    });

    it('sets motion and speed on the selected clip', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.findClip.mockReturnValue(createVideoClip({ id: 'clip-m' }));
      component.selectedClipId.set('clip-m');
      component.selectedMotion.set('ken-burns-out');
      component.selectedSpeed.set(2);

      component.applyMotionToSelectedClip();

      expect(videoEngine.updateClip).toHaveBeenCalledWith(
        'clip-m',
        expect.objectContaining({
          effects: expect.objectContaining({
            motion: 'ken-burns-out',
            speed: 2,
          }),
        })
      );
    });

    it('asks for a selection before setting motion', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.findClip.mockReturnValue(null);

      component.applyMotionToSelectedClip();

      expect(videoEngine.updateClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('SELECT A CLIP FIRST');
    });

    it('loads the selected card back into the editor', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.findClip.mockReturnValue(
        createVideoClip({
          id: 'title-2',
          effects: {
            ...createVideoClip().effects,
            title: {
              text: 'Epilogue',
              subtitle: 'Ten Years Later',
              style: 'caption' as const,
              position: 'bottom' as const,
            },
          },
        })
      );
      component.selectedClipId.set('title-2');

      component.loadSelectedTitleIntoEditor();

      expect(component.titleText()).toBe('Epilogue');
      expect(component.titleSubtitle()).toBe('Ten Years Later');
      expect(component.titleStyle()).toBe('caption');
      expect(component.titlePosition()).toBe('bottom');
    });

    it('speaks the selected voiceover clip without re-cutting it', async () => {
      const { component, videoEngine, speechSynthesis } =
        await createComponent();
      videoEngine.findClip.mockReturnValue(
        createVideoClip({
          id: 'vox-1',
          effects: {
            ...createVideoClip().effects,
            voiceover: {
              text: 'Roll the tape.',
              voice: 'Ominous Protocol',
              rendered: true,
            },
          },
        })
      );
      component.selectedClipId.set('vox-1');

      component.speakSelectedVoiceover();

      expect(speechSynthesis.speak).toHaveBeenCalledWith(
        'Roll the tape.',
        expect.objectContaining({ forceArchetype: 'Ominous Protocol' })
      );
      expect(videoEngine.updateClip).not.toHaveBeenCalled();
    });
  });

  describe('edit history and beat fitting', () => {
    it('signs a large embedded model without serialising its bytes on every edit', async () => {
      const { component, videoEngine, fixture } = await createComponent();
      const sceneWith = (repeat: number): CgiSceneSettings => ({
        ...createDefaultCgiScene(),
        objects: [
          {
            id: 'hero',
            name: 'hero.glb',
            kind: 'model',
            color: '#94a3b8',
            position: [0, 0, 0],
            scale: 1,
            spin: 0.4,
            modelDataUrl:
              'data:model/gltf-binary;base64,glTF' + 'A'.repeat(repeat),
          },
        ],
      });
      const trackWith = (scene: CgiSceneSettings) => [
        {
          id: 't2',
          name: 'Overlays',
          type: 'overlay',
          muted: false,
          locked: false,
          clips: [
            createVideoClip({
              id: 'cgi-signature',
              trackId: 't2',
              type: 'overlay',
              source: 'ai',
              url: '',
              effects: { ...createVideoClip().effects, cgiScene: scene },
            }),
          ],
        },
      ];
      const signature = () =>
        (
          component as unknown as { projectContentSignature: () => string }
        ).projectContentSignature();

      videoEngine.tracks.set(trackWith(sceneWith(64)));
      const small = signature();

      // One real edit on a scene carrying a 12 MB model.
      videoEngine.tracks.set(trackWith(sceneWith(12_000_000)));
      const startedAt = performance.now();
      fixture.detectChanges();
      TestBed.flushEffects();
      const large = signature();
      const elapsed = performance.now() - startedAt;

      // The signature holds a fingerprint, never the payload, so its size does
      // not grow with the model.
      expect(small.length).toBeLessThan(20_000);
      expect(large.length).toBeLessThan(20_000);
      expect(large).not.toContain('A'.repeat(1024));
      // A replaced model is still an edit.
      expect(large).not.toBe(small);
      // The old signature serialised every base64 byte; this pass must stay a
      // fraction of that or a model import stalls every later edit.
      expect(elapsed).toBeLessThan(250);
    });

    it('undoes and redoes a timeline edit', async () => {
      const { component, videoEngine } = await createComponent();
      TestBed.flushEffects();
      expect(component.canUndo()).toBe(false);

      videoEngine.markers.set([
        { id: 'm1', time: 2, label: 'One', kind: 'scene' },
      ]);
      TestBed.flushEffects();
      await new Promise((resolve) => setTimeout(resolve, 360));
      expect(component.canUndo()).toBe(true);

      component.undoEdit();
      expect(videoEngine.restore).toHaveBeenCalledTimes(1);
      expect(component.canUndo()).toBe(false);
      expect(component.canRedo()).toBe(true);

      component.redoEdit();
      expect(videoEngine.restore).toHaveBeenCalledTimes(2);
      expect(component.canUndo()).toBe(true);
    });

    it('binds Ctrl+Z and Ctrl+Shift+Z to the history', async () => {
      const { component, videoEngine } = await createComponent();
      TestBed.flushEffects();
      videoEngine.markers.set([
        { id: 'm1', time: 2, label: 'One', kind: 'scene' },
      ]);
      TestBed.flushEffects();
      await new Promise((resolve) => setTimeout(resolve, 360));

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
      expect(videoEngine.restore).toHaveBeenCalledTimes(1);

      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })
      );
      expect(videoEngine.restore).toHaveBeenCalledTimes(2);
      expect(component.aiFeedback()).toContain('REDONE');
    });

    it('restores the audio bed on undo and removes it on redo', async () => {
      const { component, videoEngine } = await createComponent();
      TestBed.flushEffects();
      const bed = {
        name: 'bed.wav',
        url: 'blob:bed',
        duration: 30,
        buffer: {} as AudioBuffer,
      };

      videoEngine.audioOverlay.set(bed);
      TestBed.flushEffects();
      await new Promise((resolve) => setTimeout(resolve, 360));

      component.undoEdit();
      expect(videoEngine.audioOverlay()).toBeNull();

      component.redoEdit();
      expect(videoEngine.audioOverlay()).toMatchObject({
        name: 'bed.wav',
        url: 'blob:bed',
      });
    });

    it('fits every shot to its whole-bar slot so auto-cut leaves no black gap', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.bpm.set(120);
      videoEngine.tracks.set([
        {
          id: 't1',
          name: 'Visuals',
          type: 'visual',
          muted: false,
          locked: false,
          clips: [
            { id: 'c1', name: 'A', type: 'video', url: 'a', startTime: 0, duration: 5, offset: 0 },
            { id: 'c2', name: 'B', type: 'video', url: 'b', startTime: 5, duration: 4, offset: 0 },
          ],
        },
      ] as never);
      videoEngine.moveClip.mockReturnValue(true);

      component.autoCutToBeat();

      // 120 BPM is a 2s bar: the 5s shot owns three bars (6s), so it is
      // extended to the next cut instead of leaving 1s of black.
      expect(videoEngine.updateClip).toHaveBeenCalledWith('c1', { duration: 6 });
      expect(component.aiFeedback()).toContain('FITTED');
    });

    it('releases a cutdown onto the preset of a mode chosen while armed', async () => {
      const { component, videoEngine } = await createComponent();
      component.applySocialCutdown(component.socialCutdowns[0]);

      component.selectProductionMode('vlog');
      const modePreset = component.activePreset().id;
      component.clearSocialCutdown();

      expect(videoEngine.applyDeliveryPreset).toHaveBeenLastCalledWith(modePreset);
    });
  });

  describe('lab hardening', () => {
    it('refuses timeline edits while the master is recording', async () => {
      const { component, videoEngine } = await createComponent();
      const tracksBefore = videoEngine.tracks().length;
      component.isExporting.set(true);

      component.splitAtPlayhead();
      component.deleteSelectedClip();
      component.addCgiLayer();

      expect(videoEngine.tracks()).toHaveLength(tracksBefore);
      expect(component.aiFeedback()).toContain('MASTER IS RECORDING');
    });

    it('removes a capture from the deck and revokes its bytes', async () => {
      const { component } = await createComponent();
      const revoke = jest
        .spyOn(URL, 'revokeObjectURL')
        .mockImplementation(() => undefined);
      const url = 'blob:deck-still';
      component.captures.set([
        {
          id: 'shot-1',
          kind: 'photo',
          name: 'Still 1',
          fileName: 'still.png',
          url,
          blob: new Blob(),
          width: 1920,
          height: 1080,
          seconds: 0,
          sizeLabel: '1.2 MB',
          capturedAt: 1,
          ingested: false,
        },
      ]);
      (
        component as unknown as { ownedObjectUrls: Set<string> }
      ).ownedObjectUrls.add(url);
      expect(component.deckCaptures()).toHaveLength(1);

      component.removeCapture(component.deckCaptures()[0]);

      expect(component.deckCaptures()).toHaveLength(0);
      expect(revoke).toHaveBeenCalledWith(url);
      revoke.mockRestore();
    });

    it('traps focus, locks page scroll and restores both on close', async () => {
      const { component } = await createComponent();
      document.body.style.overflow = '';
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();

      component.openLearn();
      expect(component.learnOpen()).toBe(true);
      expect(document.body.style.overflow).toBe('hidden');

      // The spec's template override omits the Academy markup, so stand in for
      // the dialog shell the real template binds.
      const shell = document.createElement('div');
      const first = document.createElement('button');
      const last = document.createElement('button');
      shell.append(first, last);
      document.body.appendChild(shell);
      (
        component as unknown as { learnShell?: { nativeElement: HTMLElement } }
      ).learnShell = { nativeElement: shell };

      last.focus();
      const tab = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      component.trapLearnDialogFocus(tab);
      expect(tab.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(first);

      component.trapLearnDialogFocus(
        new KeyboardEvent('keydown', { key: 'Escape' }),
      );
      expect(component.learnOpen()).toBe(false);
      expect(document.activeElement).toBe(opener);
      expect(document.body.style.overflow).toBe('');
      shell.remove();
      opener.remove();
    });

    it('never seeks the tutorial for the written Display Lab reference', async () => {
      const { component } = await createComponent();
      const video = {
        currentTime: 42,
        play: jest.fn().mockResolvedValue(undefined),
        pause: jest.fn(),
      };
      (
        component as unknown as {
          tutorialVideo?: { nativeElement: typeof video };
        }
      ).tutorialVideo = { nativeElement: video };

      const reference = component.labLessons.find(
        (lesson) => lesson.id === 'display',
      );
      expect(reference).toBeDefined();
      expect(reference?.tutorialAt).toBeUndefined();

      component.selectLesson(reference!);

      // The reference has no chapter: the player keeps its current position.
      expect(component.activeLessonId()).toBe('display');
      expect(video.currentTime).toBe(42);
      expect(video.play).not.toHaveBeenCalled();

      // A lesson that does have a chapter still seeks to its mapping.
      const exportLesson = component.labLessons.find(
        (lesson) => lesson.id === 'export',
      );
      component.selectLesson(exportLesson!);
      expect(video.currentTime).toBe(247.89);
    });

    it('lists offline clips and relinks a chosen file for the next save', async () => {
      const { component, videoEngine } = await createComponent();
      const offline = createVideoClip({
        id: 'offline-1',
        name: 'Take A',
        url: '',
        mediaId: 'm1',
      });
      videoEngine.tracks.update((tracks) =>
        tracks.map((track) =>
          track.id === 't1' ? { ...track, clips: [offline] } : track
        )
      );

      expect(component.missingMediaClips()).toEqual([
        { id: 'offline-1', name: 'Take A', type: 'video' },
      ]);

      const file = new File(['take'], 'take.mp4', { type: 'video/mp4' });
      const input = document.createElement('input');
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [file],
      });

      component.relinkClipMedia(component.missingMediaClips()[0], {
        target: input,
      } as unknown as Event);

      const update = (videoEngine.updateClip as jest.Mock).mock.calls.at(-1)!;
      expect(update[0]).toBe('offline-1');
      expect(update[1].url).toBe('blob:test');
      // A fresh id makes the edit dirty, so the next save stores these bytes.
      expect(update[1].mediaId).not.toBe('m1');
      expect(
        (component as unknown as { mediaBlobs: Map<string, Blob> }).mediaBlobs.get(
          update[1].mediaId
        )
      ).toBe(file);
      expect(component.aiFeedback()).toContain('RELINKED TAKE A');
    });

    it('refuses to relink a picture clip with a video file', async () => {
      const { component, videoEngine } = await createComponent();
      const file = new File(['take'], 'take.mp4', { type: 'video/mp4' });
      const input = document.createElement('input');
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [file],
      });
      (videoEngine.updateClip as jest.Mock).mockClear();

      component.relinkClipMedia(
        { id: 'still-1', name: 'Still', type: 'image' },
        { target: input } as unknown as Event
      );

      expect(videoEngine.updateClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('RELINK FAILED');
    });

    it('carries scratch footage into the recovery copy', async () => {
      const { component, videoEngine, cinemaProjects } = await createComponent();
      const clip = createVideoClip({
        id: 'scratch-1',
        name: 'Scratch Take',
        url: 'blob:scratch',
        mediaId: undefined,
      });
      videoEngine.tracks.update((tracks) =>
        tracks.map((track) =>
          track.id === 't1' ? { ...track, clips: [clip] } : track
        )
      );

      await (
        component as unknown as { saveDraftSnapshot: () => Promise<void> }
      ).saveDraftSnapshot();

      expect(cinemaProjects.saveDraft).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Map)
      );
    });

    it('rehydrates stored footage before applying a recovery draft', async () => {
      const { component, videoEngine, cinemaProjects } = await createComponent();
      const offline = createVideoClip({
        id: 'offline-2',
        name: 'Take B',
        url: '',
        mediaId: 'm2',
      });
      videoEngine.tracks.update((tracks) =>
        tracks.map((track) =>
          track.id === 't1' ? { ...track, clips: [offline] } : track
        )
      );
      const blob = new Blob(['take-b'], { type: 'video/webm' });
      (cinemaProjects.mediaForSnapshot as jest.Mock).mockResolvedValue(
        new Map([['m2', blob]])
      );

      await (
        component as unknown as {
          applyDraft: (draft: unknown) => Promise<void>;
        }
      ).applyDraft({
        id: 'draft',
        projectId: 'p1',
        name: 'Recovered',
        savedAt: Date.now(),
        snapshot: { version: 1, tracks: [], markers: [], captions: [] },
      });

      expect(cinemaProjects.mediaForSnapshot).toHaveBeenCalledWith(
        'p1',
        expect.anything()
      );
      expect(videoEngine.updateClip).toHaveBeenCalledWith(
        'offline-2',
        expect.objectContaining({ url: 'blob:test' })
      );
      expect(component.aiFeedback()).toContain('UNSAVED EDITS');
    });

    it('does not clear the recovery draft when an opened project resets history', async () => {
      const { component, cinemaProjects } = await createComponent();
      (cinemaProjects.clearDraft as jest.Mock).mockClear();

      (
        component as unknown as { resetEditHistory: () => void }
      ).resetEditHistory();

      // Startup and open both reset history before the draft is read.
      expect(cinemaProjects.clearDraft).not.toHaveBeenCalled();
    });

    it('never applies a draft that belongs to a different active project', async () => {
      const { component, cinemaProjects, videoEngine, projectList } =
        await createComponent();
      projectList.set([{ id: 'p1', name: 'Feature Cut' }]);
      cinemaProjects.activeProjectId.set('p1');
      (cinemaProjects.readDraft as jest.Mock).mockResolvedValue({
        id: 'image-video-lab',
        projectId: 'p2',
        name: 'OTHER CUT',
        savedAt: Date.now(),
        snapshot: {},
      });
      (videoEngine.restore as jest.Mock).mockClear();

      await (
        component as unknown as { restoreUnsavedDraft: () => Promise<void> }
      ).restoreUnsavedDraft();

      expect(videoEngine.restore).not.toHaveBeenCalled();
      expect(component.projectName()).not.toBe('OTHER CUT');
    });

    it('adopts its own draft when that project finishes opening', async () => {
      const { component, cinemaProjects, videoEngine } = await createComponent();
      const snapshot = { version: 3, tracks: [] } as unknown as object;
      (cinemaProjects.readDraft as jest.Mock).mockResolvedValue({
        id: 'image-video-lab',
        projectId: 'p1',
        name: 'RECOVERED CUT',
        savedAt: Date.now(),
        snapshot,
      });

      await component.openProject('p1');

      expect(videoEngine.restore).toHaveBeenCalledWith(snapshot);
      expect(component.projectName()).toBe('RECOVERED CUT');
      expect(component.aiFeedback()).toContain('RESTORED');
    });

    it('drops a draft written for another project when a project opens', async () => {
      const { component, cinemaProjects, videoEngine } = await createComponent();
      (cinemaProjects.readDraft as jest.Mock).mockResolvedValue({
        id: 'image-video-lab',
        projectId: 'p2',
        name: 'OTHER CUT',
        savedAt: Date.now(),
        snapshot: {},
      });
      (cinemaProjects.clearDraft as jest.Mock).mockClear();
      (videoEngine.restore as jest.Mock).mockClear();

      await component.openProject('p1');

      expect(videoEngine.restore).not.toHaveBeenCalled();
      expect(cinemaProjects.clearDraft).toHaveBeenCalled();
    });

    it('restores a recovery draft that is newer than the saved project', async () => {
      const { component, cinemaProjects, videoEngine } = await createComponent();
      const snapshot = { version: 3, tracks: [] } as unknown as object;
      (cinemaProjects.readDraft as jest.Mock).mockResolvedValueOnce({
        id: 'image-video-lab',
        projectId: null,
        name: 'DRAFT CUT',
        savedAt: Date.now(),
        snapshot,
      });

      await (
        component as unknown as { restoreUnsavedDraft: () => Promise<void> }
      ).restoreUnsavedDraft();

      expect(videoEngine.restore).toHaveBeenCalledWith(snapshot);
      expect(component.projectName()).toBe('DRAFT CUT');
      expect(component.aiFeedback()).toContain('RESTORED');
    });
  });

  describe('timeline clip keyboard access', () => {
    const html = readFileSync(
      join(__dirname, 'image-video-lab.component.html'),
      'utf8'
    );

    // Only the fields `selectClip` reads from its own lookup.
    const clip = {
      id: 'clip-kb',
      name: 'Wide',
      duration: 4,
      trackId: 't1',
    } as unknown as VideoClip;

    it('renders each clip as a focusable control, not a bare box', () => {
      // A pointer-only box left selection — the gate to every clip edit —
      // unreachable from the keyboard.
      const start = html.indexOf('class="clip-block');
      // Long enough to cover the trim handles that follow the attribute list.
      const block = html.slice(start, start + 6000);

      expect(start).toBeGreaterThan(-1);
      // Roving tabindex: one clip is the tab stop, the rest are arrow-reachable.
      expect(block).toContain(
        '[attr.tabindex]="clip.id === tabbableClipId() ? 0 : -1"'
      );
      expect(block).toContain('[attr.data-clip-id]="clip.id"');
      expect(block).toContain('role="button"');
      expect(block).toContain('(keydown)="onClipKeydown($event, clip)"');
      expect(block).toContain(
        '[attr.aria-pressed]="selectedClipId() === clip.id"'
      );
      expect(block).toContain('[attr.aria-label]');
      // Both edges carry a grab handle, wired to the trim pointer path.
      expect(block).toContain('clip-trim-handle clip-trim-handle-start');
      expect(block).toContain('clip-trim-handle clip-trim-handle-end');
      expect(block).toContain(
        "(pointerdown)=\"onTrimPointerDown($event, clip, 'start')\""
      );
      expect(block).toContain(
        "(pointerdown)=\"onTrimPointerDown($event, clip, 'end')\""
      );
      // The handles must not join the Tab order the last pass just collapsed.
      expect(block).toContain('aria-hidden="true"');
    });

    it('selects the focused clip on Enter and on Space', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.findClip.mockReturnValue(clip);

      for (const key of ['Enter', ' ']) {
        component.selectedClipId.set(null);
        const event = new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
        });

        component.onClipKeydown(event, clip);

        expect(component.selectedClipId()).toBe('clip-kb');
        // Space and Enter are the activation keys; their default action (and
        // the window transport map) must not also fire.
        expect(event.defaultPrevented).toBe(true);
      }
      expect(component.aiFeedback()).toContain('CLIP SELECTED');
    });

    it('keeps one tab stop and walks it with the arrow keys', async () => {
      const { component, videoEngine } = await createComponent();
      const clips = [0, 4, 8].map((startTime, index) => ({
        id: `clip-${index}`,
        name: `Shot ${index}`,
        startTime,
      }));
      // The mock's lane array is inferred from its empty seed, not from the
      // service's VideoClip, so the write goes through the signal directly.
      (
        videoEngine.tracks as unknown as { set: (next: unknown) => void }
      ).set([{ ...videoEngine.tracks()[0], clips }]);

      // Thousands of pixels of clips must not mean hundreds of Tab stops.
      expect(component.tabbableClipId()).toBe('clip-0');
      component.selectedClipId.set(null);
      component.selectClip('clip-2');
      expect(component.tabbableClipId()).toBe('clip-2');

      // `focusClip` finds the clip by its data attribute, so a stand-in proves
      // the focus hand-off without mounting the full editor template.
      const stub = document.createElement('div');
      stub.tabIndex = -1;
      stub.setAttribute('data-clip-id', 'clip-1');
      document.body.appendChild(stub);

      try {
        component.onClipKeydown(
          new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }),
          { id: 'clip-0' } as VideoClip
        );
        expect(component.rovingClipId()).toBe('clip-1');
        expect(document.activeElement).toBe(stub);
        expect(component.tabbableClipId()).toBe('clip-1');

        component.onClipKeydown(
          new KeyboardEvent('keydown', { key: 'Home', cancelable: true }),
          { id: 'clip-1' } as VideoClip
        );
        expect(component.rovingClipId()).toBe('clip-0');
      } finally {
        stub.remove();
      }
    });

    it('nudges the focused clip one frame with Shift and an arrow', async () => {
      const { component, videoEngine } = await createComponent();
      const moving = {
        id: 'clip-kb',
        name: 'Wide',
        duration: 4,
        startTime: 2,
        trackId: 't1',
      } as unknown as VideoClip;
      videoEngine.findClip.mockReturnValue(moving);
      videoEngine.moveClip.mockReturnValue(true);

      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });

      component.onClipKeydown(event, moving);

      // A shift-arrow outside a clip steps the playhead a whole second; inside
      // one it must move the clip instead.
      expect(event.defaultPrevented).toBe(true);
      expect(videoEngine.moveClip).toHaveBeenCalledWith('clip-kb', {
        startTime: 2 + 1 / 30,
        snap: false,
      });
      expect(component.selectedClipId()).toBe('clip-kb');
      expect(component.aiFeedback()).toContain('NUDGED');
    });

    it('steps the focused clip between lanes with Alt and a vertical arrow', async () => {
      const { component, videoEngine } = await createComponent();
      const moving = {
        id: 'clip-kb',
        name: 'Wide',
        duration: 4,
        startTime: 2,
        trackId: 't1',
      } as unknown as VideoClip;
      videoEngine.findClip.mockReturnValue(moving);
      videoEngine.moveClip.mockReturnValue(true);
      videoEngine.trackOfClip.mockReturnValue({
        id: 't1',
        name: 'Visuals',
        locked: false,
      });
      videoEngine.tracks.set([
        { id: 't1', name: 'Visuals', locked: false, clips: [] },
        { id: 't2', name: 'Overlays', locked: true, clips: [] },
        { id: 't3', name: 'Voiceover', locked: false, clips: [] },
      ] as never);

      const event = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        altKey: true,
        cancelable: true,
      });

      component.onClipKeydown(event, moving);

      expect(event.defaultPrevented).toBe(true);
      // The locked overlay lane is stepped over rather than blocking the move.
      expect(videoEngine.moveClip).toHaveBeenCalledWith('clip-kb', {
        trackId: 't3',
      });
      expect(component.aiFeedback()).toContain('VOICEOVER');
    });

    it('trims the focused clip edges with the bracket keys', async () => {
      const { component, videoEngine } = await createComponent();
      const target = createVideoClip({ startTime: 2, duration: 10 });
      videoEngine.findClip.mockReturnValue(target);
      videoEngine.setClipTrim.mockReturnValue(true);

      const head = new KeyboardEvent('keydown', {
        key: '[',
        code: 'BracketLeft',
        bubbles: true,
        cancelable: true,
      });
      component.onClipKeydown(head, target);

      expect(head.defaultPrevented).toBe(true);
      expect(videoEngine.setClipTrim).toHaveBeenLastCalledWith(
        'clip-v',
        'start',
        1 / 30
      );
      expect(component.selectedClipId()).toBe('clip-v');

      const tail = new KeyboardEvent('keydown', {
        key: ']',
        code: 'BracketRight',
        cancelable: true,
      });
      component.onClipKeydown(tail, target);
      expect(videoEngine.setClipTrim).toHaveBeenLastCalledWith(
        'clip-v',
        'end',
        1 / 30
      );
      expect(component.aiFeedback()).toContain('TAIL TRIM');

      // Shift gives the footage back instead of taking more.
      const giveBack = new KeyboardEvent('keydown', {
        key: '{',
        code: 'BracketLeft',
        shiftKey: true,
        cancelable: true,
      });
      videoEngine.setClipTrim.mockClear();
      component.onClipKeydown(giveBack, target);
      const offset = videoEngine.setClipTrim.mock.calls[0][2] as number;
      expect(offset).toBeCloseTo(-1 / 30, 6);
    });

    it('keeps Space on a focused clip away from the window transport', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.findClip.mockReturnValue(clip);
      const onWindow = jest.fn();
      window.addEventListener('keydown', onWindow);
      const box = document.createElement('div');
      box.addEventListener('keydown', (event) =>
        component.onClipKeydown(event as KeyboardEvent, clip)
      );
      document.body.appendChild(box);

      try {
        box.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: ' ',
            bubbles: true,
            cancelable: true,
          })
        );
      } finally {
        box.remove();
        window.removeEventListener('keydown', onWindow);
      }

      expect(component.selectedClipId()).toBe('clip-kb');
      // The Lab's global map toggles playback on Space; picking a clip must win.
      expect(onWindow).not.toHaveBeenCalled();
    });
  });

  describe('clip edges and the scrolling clip strip', () => {
    const html = readFileSync(
      join(__dirname, 'image-video-lab.component.html'),
      'utf8'
    );
    const css = readFileSync(
      join(__dirname, 'image-video-lab.component.css'),
      'utf8'
    );

    it('keeps a narrow, zoomed-out clip draggable by its body', async () => {
      const { component } = await createComponent();
      const clip = createVideoClip({ duration: 20 });

      // 20s at the base 10px/s leaves plenty of body between the handles.
      expect(component.showsTrimHandles(clip)).toBe(true);

      // Zoomed out to 2px/s the clip is 40px: two handles would cover it and
      // there would be nothing left to grab and drag.
      component.zoomLevel.set(0.2);
      expect(component.showsTrimHandles(clip)).toBe(false);

      // Boundary: 96px is the last width that still carries both handles.
      component.zoomLevel.set(96 / 20 / 10);
      expect(component.showsTrimHandles(clip)).toBe(true);
    });

    it('guards the handles behind that check', () => {
      const start = html.indexOf('class="clip-block');
      const block = html.slice(start, start + 6500);

      expect(block).toContain('@if (showsTrimHandles(clip))');
      expect(block).toContain('clip-trim-handle-start');
      expect(block).toContain('clip-trim-handle-end');
    });

    it('says that the selected-clip strip scrolls', () => {
      // CHROMA KEY and the mask/PiP controls sit past the fold at 1440 too, so
      // the strip is scrollable — it has to look scrollable.
      expect(html).toContain('class="selected-clip-scroll"');
      expect(css).toContain('.selected-clip-scroll::after');
      expect(css).toContain('scrollbar-width: thin');
      expect(css).toContain('.selected-clip-toolbar::-webkit-scrollbar-thumb');
      expect(css).toContain('padding-inline-end: 2rem');
    });
  });

  describe('selected clip readout', () => {
    const selectClip = (
      videoEngine: { findClip: jest.Mock },
      component: { selectedClipId: { set: (id: string) => void } }
    ) => {
      videoEngine.findClip.mockReturnValue({
        id: 'clip-1',
        name: 'Shot',
        duration: 10,
        trackId: 't1',
      });
      component.selectedClipId.set('clip-1');
    };

    it('reports the shot length in bars next to the seconds', async () => {
      const { component, videoEngine } = await createComponent();
      selectClip(videoEngine, component);

      // A music-video cut is planned in bars, and 10s at 120 BPM is five.
      expect(component.selectedClipBars()).toBe('5 bars');
    });

    it('keeps a single bar singular', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.findClip.mockReturnValue({
        id: 'clip-1',
        name: 'Cut',
        duration: 1,
        trackId: 't1',
      });
      component.selectedClipId.set('clip-1');

      expect(component.selectedClipBars()).toBe('1 bar');
    });

    it('claims nothing about bars with no clip selected', async () => {
      const { component } = await createComponent();

      expect(component.selectedClipBars()).toBe('');
    });
  });

  /**
   * The persistence panel's wiring. The service itself is covered by its own
   * spec; what is tested here is the glue the user actually touches — which name
   * is passed, which name is seeded back, and what the director line says.
   */
  describe('projects', () => {
    const projectSummary = (overrides: Record<string, unknown> = {}) => ({
      id: 'p1',
      name: 'Neon Cut',
      createdAt: 1,
      updatedAt: 2,
      productionMode: 'music',
      presetName: 'Music Video Master',
      clipCount: 0,
      markerCount: 0,
      musicBarsPerPart: 32,
      needsMediaCount: 0,
      ...overrides,
    });

    it('opens a project card Maker at the saved bar choice', async () => {
      const {
        component,
        cinemaProjects,
        projectList,
        activeProjectId,
        videoEngine,
      } = await createComponent();
      const project = projectSummary();
      projectList.set([project as any]);
      videoEngine.duration.set(100);
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set(project.id);
        videoEngine.productionMode.set('music');
        return { ok: true, message: 'PROJECT OPENED: NEON CUT.' };
      });

      await component.openProjectMaker(project as any);

      expect(cinemaProjects.open).toHaveBeenCalledWith('p1');
      expect(component.showFilmMaker()).toBe(true);
      expect(component.musicBarsPerPart()).toBe(32);
      expect(component.isMusicVideoMode()).toBe(true);
      expect(component.aiFeedback()).toContain('MUSIC VIDEO MAKER READY');
    });

    it('leaves the Maker closed when the card project cannot open', async () => {
      const { component, cinemaProjects, projectList } = await createComponent();
      const project = projectSummary({ id: 'p2' });
      projectList.set([project as any]);
      cinemaProjects.open.mockResolvedValueOnce({
        ok: false,
        message: 'PROJECT COULD NOT BE OPENED.',
      });

      await component.openProjectMaker(project as any);

      expect(component.showFilmMaker()).toBe(false);
      expect(component.aiFeedback()).toContain('COULD NOT BE OPENED');
    });

    const openDirtyProject = async () => {
      const handles = await createComponent();
      const current = projectSummary();
      const next = projectSummary({
        id: 'p2',
        name: 'Second Cut',
        musicBarsPerPart: 8,
      });
      handles.projectList.set([current, next] as any);
      handles.activeProjectId.set(current.id);
      // Open it once so the clean fingerprint is the project's saved state.
      await handles.component.openProject(current.id);
      handles.cinemaProjects.open.mockClear();
      // A duration change stands in for any timeline edit.
      handles.videoEngine.duration.set(120);
      return { ...handles, current, next };
    };

    it('warns before replacing unsaved edits and keeps everything on cancel', async () => {
      const { component, cinemaProjects, projectDialog, next } =
        await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('cancel');

      await component.openProjectMaker(next as any);

      expect(projectDialog.confirmWithAlternate).toHaveBeenCalledTimes(1);
      const request = projectDialog.confirmWithAlternate.mock.calls[0][0];
      expect(request.title).toBe('Unsaved project changes');
      expect(request.message).toContain('Neon Cut');
      expect(request.message).toContain('Second Cut');
      expect(request.confirmLabel).toBe('Save & open');
      expect(request.alternateLabel).toBe('Discard & open');
      expect(cinemaProjects.save).not.toHaveBeenCalled();
      expect(cinemaProjects.open).not.toHaveBeenCalled();
      expect(component.showFilmMaker()).toBe(false);
      expect(component.aiFeedback()).toContain('OPEN CANCELLED');
    });

    it('keeps the Lab on cancel when a route change would discard edits', async () => {
      const { component, projectDialog, cinemaProjects } =
        await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('cancel');

      await expect(component.canLeaveLab()).resolves.toBe(false);

      const request = projectDialog.confirmWithAlternate.mock.calls[0][0];
      expect(request.message).toContain('before leaving the Lab');
      expect(request.confirmLabel).toBe('Save & leave');
      expect(request.alternateLabel).toBe('Discard & leave');
      expect(cinemaProjects.save).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('LEAVE CANCELLED');
    });

    it('allows a deliberate discard before leaving the Lab', async () => {
      const { component, projectDialog, cinemaProjects } =
        await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('alternate');

      await expect(component.canLeaveLab()).resolves.toBe(true);

      expect(cinemaProjects.save).not.toHaveBeenCalled();
    });

    it('saves before a route change when the host chooses to', async () => {
      const { component, projectDialog, cinemaProjects } =
        await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('confirm');

      await expect(component.canLeaveLab()).resolves.toBe(true);

      expect(cinemaProjects.save).toHaveBeenCalledTimes(1);
    });

    it('saves the current project before opening the chosen one', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        activeProjectId,
        videoEngine,
        next,
      } = await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('confirm');
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set(next.id);
        videoEngine.productionMode.set('music');
        return { ok: true, message: 'PROJECT OPENED: SECOND CUT.' };
      });

      await component.openProjectMaker(next as any);

      expect(cinemaProjects.save).toHaveBeenCalledTimes(1);
      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(cinemaProjects.save.mock.invocationCallOrder[0]).toBeLessThan(
        cinemaProjects.open.mock.invocationCallOrder[0]
      );
      expect(component.showFilmMaker()).toBe(true);
      expect(component.musicBarsPerPart()).toBe(8);
    });

    it('keeps the current project when new edits arrive during the save', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        videoEngine,
        next,
      } = await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('confirm');
      cinemaProjects.save.mockImplementationOnce(async () => {
        // The artist keeps working while the write is in flight.
        videoEngine.duration.set(130);
        return { ok: true, id: 'p1', message: 'PROJECT SAVED: NEON CUT.' };
      });

      await component.openProjectMaker(next as any);

      expect(cinemaProjects.open).not.toHaveBeenCalled();
      expect(component.showFilmMaker()).toBe(false);
      expect(component.aiFeedback()).toContain('NEW EDITS ARRIVED');
    });

    it('does not open when saving first fails', async () => {
      const { component, cinemaProjects, projectDialog, next } =
        await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('confirm');
      cinemaProjects.save.mockResolvedValueOnce({
        ok: false,
        id: null,
        message: 'Project storage is locked by another open tab.',
      });

      await component.openProjectMaker(next as any);

      expect(cinemaProjects.open).not.toHaveBeenCalled();
      expect(component.showFilmMaker()).toBe(false);
      expect(component.aiFeedback()).toContain('LOCKED BY ANOTHER OPEN TAB');
    });

    it('discards only when the artist explicitly chooses to', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        activeProjectId,
        videoEngine,
        next,
      } = await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('alternate');
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set(next.id);
        videoEngine.productionMode.set('music');
        return { ok: true, message: 'PROJECT OPENED: SECOND CUT.' };
      });

      await component.openProjectMaker(next as any);

      expect(cinemaProjects.save).not.toHaveBeenCalled();
      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.showFilmMaker()).toBe(true);
    });

    it('guards a normal project-card open with the same save-first choice', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        activeProjectId,
        videoEngine,
        next,
      } = await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('confirm');
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set(next.id);
        videoEngine.productionMode.set('music');
        return { ok: true, message: 'PROJECT OPENED: SECOND CUT.' };
      });

      await component.openProjectFromCard(next as any);

      expect(cinemaProjects.save).toHaveBeenCalledTimes(1);
      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(cinemaProjects.save.mock.invocationCallOrder[0]).toBeLessThan(
        cinemaProjects.open.mock.invocationCallOrder[0]
      );
      expect(component.projectName()).toBe('Second Cut');
    });

    it('leaves a normal card open untouched when the guard is cancelled', async () => {
      const { component, cinemaProjects, projectDialog, next } =
        await openDirtyProject();
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('cancel');

      await component.openProjectFromCard(next as any);

      expect(cinemaProjects.save).not.toHaveBeenCalled();
      expect(cinemaProjects.open).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('OPEN CANCELLED');
    });

    it('does not warn when a clean project only has its playhead moved', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        activeProjectId,
        videoEngine,
        next,
      } = await createComponent().then(async (handles) => {
        const current = projectSummary();
        const next = projectSummary({
          id: 'p2',
          name: 'Second Cut',
          musicBarsPerPart: 8,
        });
        handles.projectList.set([current, next] as any);
        handles.activeProjectId.set(current.id);
        await handles.component.openProject(current.id);
        handles.cinemaProjects.open.mockClear();
        // Scrubbing changes the pointer, not the edit.
        handles.videoEngine.currentTime.set(42);
        return { ...handles, next };
      });
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set(next.id);
        videoEngine.productionMode.set('music');
        return { ok: true, message: 'PROJECT OPENED: SECOND CUT.' };
      });

      await component.openProjectMaker(next as any);

      expect(projectDialog.confirmWithAlternate).not.toHaveBeenCalled();
      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.showFilmMaker()).toBe(true);
    });

    it('uses the last save as the clean point for the guard', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        activeProjectId,
        videoEngine,
        next,
      } = await createComponent().then(async (handles) => {
        const current = projectSummary();
        const next = projectSummary({
          id: 'p2',
          name: 'Second Cut',
          musicBarsPerPart: 8,
        });
        handles.projectList.set([current, next] as any);
        handles.activeProjectId.set(current.id);
        handles.videoEngine.duration.set(45);
        await handles.component.saveProject();
        handles.cinemaProjects.open.mockClear();
        return { ...handles, next };
      });
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set(next.id);
        videoEngine.productionMode.set('music');
        return { ok: true, message: 'PROJECT OPENED: SECOND CUT.' };
      });

      await component.openProjectMaker(next as any);

      expect(projectDialog.confirmWithAlternate).not.toHaveBeenCalled();
      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.showFilmMaker()).toBe(true);
    });

    it('saves under the typed name and reports the outcome', async () => {
      const { component, cinemaProjects } = await createComponent();
      component.projectName.set('Feature Cut');

      await component.saveProject();

      expect(cinemaProjects.save).toHaveBeenCalledWith(
        'Feature Cut',
        null,
        expect.any(Map),
        null,
        null
      );
      expect(component.aiFeedback()).toBe('PROJECT SAVED: FEATURE CUT.');
    });

    it('shouts a failed save rather than implying it worked', async () => {
      const { component, cinemaProjects } = await createComponent();
      cinemaProjects.save.mockResolvedValue({
        ok: false,
        id: null,
        message: 'Project storage is locked by another open tab.',
      });

      await component.saveProject();

      expect(component.aiFeedback()).toContain('LOCKED BY ANOTHER OPEN TAB');
    });

    it('stores the audio bed beside the footage it was mixed under', async () => {
      const { component, cinemaProjects, videoEngine } = await createComponent();
      component.projectName.set('Feature Cut');
      videoEngine.audioOverlay.set({
        name: 'score.wav',
        url: 'blob:bed',
        duration: 214,
      });
      const bedBlob = new Blob(['bed-bytes'], { type: 'audio/wav' });
      // jsdom ships no `fetch`; the component reads the bed back through the
      // blob url it already holds.
      const host = globalThis as unknown as { fetch?: unknown };
      const originalFetch = host.fetch;
      host.fetch = jest.fn(async () => ({ blob: async () => bedBlob }));

      try {
        await component.saveProject();
      } finally {
        host.fetch = originalFetch;
      }

      const [, , footage] = cinemaProjects.save.mock.calls.at(-1) as [
        string,
        string | null,
        Map<string, Blob>,
      ];
      // The engine only holds an object url for the bed, so saving has to read
      // the bytes back or the reopened project opens silent.
      expect(footage.get('audio-bed')).toBe(bedBlob);
    });

    it('re-attaches a stored bed when the project opens', async () => {
      const { component, cinemaProjects, videoEngine } = await createComponent();
      const bedBlob = new Blob(['bed-bytes'], { type: 'audio/mpeg' });
      cinemaProjects.open.mockResolvedValueOnce({
        ok: true,
        message: 'PROJECT OPENED: FEATURE CUT. Audio bed restored.',
        media: new Map(),
        audioBed: { blob: bedBlob, name: 'score.mp3' },
      });

      await component.openProject('p1');

      expect(videoEngine.loadAudioOverlay).toHaveBeenCalledTimes(1);
      const file = videoEngine.loadAudioOverlay.mock.calls[0][0] as File;
      expect(file.name).toBe('score.mp3');
      expect(file.type).toBe('audio/mpeg');
    });

    it('saves the Director section plan with the project', async () => {
      const { component, cinemaProjects } = await createComponent();
      const recipe = AI_VFX_PRESETS.find(
        (preset) => preset.id === 'neon-pulse'
      )!.recipe;
      component.director.restoreSectionVfxPlan({
        title: 'Saved FX',
        brief: 'neon performance',
        style: 'music-video',
        origin: 'ai',
        sections: [
          { section: 'Chorus', startTime: 0, endTime: 8, recipe, intensity: 0.9 },
        ],
      });

      await component.saveProject();

      const [, , , savedPlan] = cinemaProjects.save.mock.calls.at(-1) as [
        string,
        string | null,
        Map<string, Blob>,
        { title: string },
      ];
      expect(savedPlan.title).toBe('Saved FX');
    });

    it('restores the Director section plan when a project opens', async () => {
      const { component, cinemaProjects } = await createComponent();
      const recipe = AI_VFX_PRESETS.find(
        (preset) => preset.id === 'neon-pulse'
      )!.recipe;
      cinemaProjects.open.mockResolvedValueOnce({
        ok: true,
        message: 'PROJECT OPENED: FEATURE CUT. Section effects restored.',
        sectionVfxPlan: {
          title: 'Saved FX',
          brief: 'neon performance',
          style: 'music-video',
          origin: 'ai',
          sections: [
            { section: 'Chorus', startTime: 0, endTime: 8, recipe, intensity: 0.9 },
          ],
        },
      });

      await component.openProject('p1');

      expect(component.director.sectionVfxPlan()?.title).toBe('Saved FX');
      expect(component.director.sectionVfxPlan()?.sections).toHaveLength(1);
    });

    it('saves the Director shot list with the project', async () => {
      const { component, cinemaProjects } = await createComponent();
      component.director.restoreShotPlan({
        brief: 'A night drive',
        plan: {
          title: 'Night Drive',
          logline: 'A headlight-lit cut.',
          editorial: [],
          origin: 'smuve',
          shots: [
            {
              index: 1,
              title: 'Dashboard',
              description: 'Wide',
              size: 'wide',
              bars: 4,
              startTime: 0,
              durationSeconds: 8,
              section: 'Feature',
            },
          ],
        },
      });

      await component.saveProject();

      const [, , , , savedShotPlan] = cinemaProjects.save.mock.calls.at(-1) as [
        string,
        string | null,
        Map<string, Blob>,
        unknown,
        { brief: string; plan: { title: string; shots: unknown[] } },
      ];
      expect(savedShotPlan.brief).toBe('A night drive');
      expect(savedShotPlan.plan.title).toBe('Night Drive');
      expect(savedShotPlan.plan.shots).toHaveLength(1);
    });

    it('restores the Director shot list when a project opens', async () => {
      const { component, cinemaProjects } = await createComponent();
      cinemaProjects.open.mockResolvedValueOnce({
        ok: true,
        message: 'PROJECT OPENED: FEATURE CUT. Shot list restored.',
        directorShotPlan: {
          brief: 'A night drive',
          plan: {
            title: 'Night Drive',
            logline: 'A headlight-lit cut.',
            editorial: [],
            origin: 'smuve',
            shots: [
              {
                index: 1,
                title: 'Dashboard',
                description: 'Wide',
                size: 'wide',
                bars: 4,
                startTime: 0,
                durationSeconds: 8,
                section: 'Feature',
              },
            ],
          },
        },
      });

      await component.openProject('p1');

      expect(component.director.plan()?.title).toBe('Night Drive');
      expect(component.director.brief()).toBe('A night drive');
    });

    it('clears the closed project shot list when the opened one has none', async () => {
      const { component, cinemaProjects } = await createComponent();
      component.director.restoreShotPlan({
        brief: 'Previous project',
        plan: {
          title: 'Previous Cut',
          logline: 'A cut from another project.',
          editorial: [],
          origin: 'local',
          shots: [
            {
              index: 1,
              title: 'Old setup',
              description: 'Wide',
              size: 'wide',
              bars: 2,
              startTime: 0,
              durationSeconds: 4,
              section: 'Feature',
            },
          ],
        },
      });
      cinemaProjects.open.mockResolvedValueOnce({
        ok: true,
        message: 'PROJECT OPENED: FEATURE CUT.',
      });

      await component.openProject('p2');

      expect(component.director.plan()).toBeNull();
      expect(component.director.brief()).toBe('');
    });

    it('seeds the name field from the project that was actually saved', async () => {
      const { component, cinemaProjects: _cinemaProjects, projectList, activeProjectId } =
        await createComponent();
      projectList.set([{ id: 'p1', name: 'Feature Cut' }]);
      activeProjectId.set('p1');

      await component.saveProject();

      // Re-saving an open project must not fork a copy under a blank title.
      expect(component.projectName()).toBe('Feature Cut');
    });

    it('takes on the name of the project it opens', async () => {
      const { component, cinemaProjects, projectList, activeProjectId } =
        await createComponent();
      projectList.set([{ id: 'p2', name: 'Act Two' }]);
      activeProjectId.set('p2');

      await component.openProject('p2');

      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.projectName()).toBe('Act Two');
      expect(component.aiFeedback()).toBe('PROJECT OPENED: FEATURE CUT.');
    });

    it('resumes the last project with its Director plans', async () => {
      const { component, cinemaProjects, projectList, activeProjectId } =
        await createComponent();
      projectList.set([{ id: 'p2', name: 'Act Two' }]);
      cinemaProjects.takeResumableProjectId.mockResolvedValueOnce('p2');
      const recipe = AI_VFX_PRESETS.find(
        (preset) => preset.id === 'neon-pulse'
      )!.recipe;
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set('p2');
        return {
          ok: true,
          message: 'PROJECT OPENED: ACT TWO. Shot list restored.',
          directorShotPlan: {
            brief: 'Night drive',
            plan: {
              title: 'Night Drive',
              logline: 'A headlight-lit cut.',
              editorial: [],
              origin: 'smuve',
              shots: [
                {
                  index: 1,
                  title: 'Dashboard',
                  description: 'Wide',
                  size: 'wide',
                  bars: 4,
                  startTime: 0,
                  durationSeconds: 8,
                  section: 'Feature',
                },
              ],
            },
          },
          sectionVfxPlan: {
            title: 'Saved FX',
            brief: 'neon performance',
            style: 'music-video',
            origin: 'ai',
            sections: [
              {
                section: 'Chorus',
                startTime: 0,
                endTime: 8,
                recipe,
                intensity: 0.9,
              },
            ],
          },
        };
      });

      await component.resumeLastProject();

      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.projectName()).toBe('Act Two');
      expect(component.director.plan()?.title).toBe('Night Drive');
      expect(component.director.sectionVfxPlan()?.title).toBe('Saved FX');
    });

    it('warns before resume replaces an unsaved scratch timeline', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        projectList,
        videoEngine,
      } = await createComponent();
      projectList.set([{ id: 'p2', name: 'Act Two' }]);
      cinemaProjects.takeResumableProjectId.mockResolvedValueOnce('p2');
      videoEngine.markers.set([
        { id: 'm1', time: 1, label: 'Verse', color: '#fff' },
      ]);
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('cancel');

      await component.resumeLastProject();

      expect(projectDialog.confirmWithAlternate).toHaveBeenCalledTimes(1);
      expect(projectDialog.confirmWithAlternate.mock.calls[0][0].message).toContain(
        'This timeline has work that is not saved'
      );
      expect(cinemaProjects.open).not.toHaveBeenCalled();
      expect(component.resumingProject()).toBe(false);
      expect(component.aiFeedback()).toContain('OPEN CANCELLED');
    });

    it('resumes after the scratch timeline is explicitly discarded', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        projectList,
        activeProjectId,
        videoEngine,
      } = await createComponent();
      projectList.set([{ id: 'p2', name: 'Act Two' }]);
      cinemaProjects.takeResumableProjectId.mockResolvedValueOnce('p2');
      videoEngine.markers.set([
        { id: 'm1', time: 1, label: 'Verse', color: '#fff' },
      ]);
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('alternate');
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set('p2');
        return { ok: true, message: 'PROJECT OPENED: ACT TWO.' };
      });

      await component.resumeLastProject();

      expect(cinemaProjects.save).not.toHaveBeenCalled();
      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.projectName()).toBe('Act Two');
      expect(component.resumingProject()).toBe(false);
    });

    it('saves scratch work before resuming when asked', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        projectList,
        activeProjectId,
        videoEngine,
      } = await createComponent();
      projectList.set([{ id: 'p2', name: 'Act Two' }]);
      cinemaProjects.takeResumableProjectId.mockResolvedValueOnce('p2');
      videoEngine.markers.set([
        { id: 'm1', time: 1, label: 'Verse', color: '#fff' },
      ]);
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('confirm');
      cinemaProjects.save.mockImplementationOnce(async () => {
        activeProjectId.set('p-new');
        return { ok: true, id: 'p-new', message: 'PROJECT SAVED: SCRATCH.' };
      });
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set('p2');
        return { ok: true, message: 'PROJECT OPENED: ACT TWO.' };
      });

      await component.resumeLastProject();

      expect(cinemaProjects.save).toHaveBeenCalledTimes(1);
      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.projectName()).toBe('Act Two');
    });

    it('offers a manual resume after the automatic prompt is cancelled', async () => {
      const {
        component,
        cinemaProjects,
        projectDialog,
        projectList,
        activeProjectId,
        pendingResumeId,
        videoEngine,
      } = await createComponent();
      projectList.set([{ id: 'p2', name: 'Act Two' }]);
      cinemaProjects.takeResumableProjectId.mockImplementationOnce(async () => {
        pendingResumeId.set('p2');
        return 'p2';
      });
      videoEngine.markers.set([
        { id: 'm1', time: 1, label: 'Verse', color: '#fff' },
      ]);
      projectDialog.confirmWithAlternate.mockResolvedValueOnce('cancel');

      await component.resumeLastProject();

      // The automatic read is spent, but the target stays reachable manually.
      expect(cinemaProjects.open).not.toHaveBeenCalled();
      expect(pendingResumeId()).toBe('p2');
      expect(component.resumableLastProject()?.name).toBe('Act Two');

      projectDialog.confirmWithAlternate.mockResolvedValueOnce('alternate');
      cinemaProjects.open.mockImplementationOnce(async () => {
        activeProjectId.set('p2');
        pendingResumeId.set(null);
        return { ok: true, message: 'PROJECT OPENED: ACT TWO.' };
      });

      await component.resumePendingProject();

      expect(cinemaProjects.open).toHaveBeenCalledWith('p2');
      expect(component.projectName()).toBe('Act Two');
      expect(pendingResumeId()).toBeNull();
      expect(component.resumingProject()).toBe(false);
    });

    it('names the saved project and holds the resume state while it loads', async () => {
      const { component, cinemaProjects, projectList } = await createComponent();
      let finishOpen!: (outcome: { ok: boolean; message: string }) => void;
      projectList.set([{ id: 'p2', name: 'Act Two' }]);
      cinemaProjects.takeResumableProjectId.mockResolvedValueOnce('p2');
      cinemaProjects.open.mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean; message: string }>((resolve) => {
            finishOpen = resolve;
          })
      );

      const resuming = component.resumeLastProject();
      await Promise.resolve();
      await Promise.resolve();

      expect(component.resumingProject()).toBe(true);
      expect(component.resumingProjectName()).toBe('Act Two');

      finishOpen({ ok: true, message: 'PROJECT OPENED: ACT TWO.' });
      await resuming;

      expect(component.resumingProject()).toBe(false);
      expect(component.resumingProjectName()).toBe('');
    });

    it('deletes without also opening the project under the pointer', async () => {
      const { component, cinemaProjects, projectList } =
        await createComponent();
      projectList.set([{ id: 'p1', name: 'Feature Cut' }]);
      const event = { stopPropagation: jest.fn() } as unknown as Event;

      await component.deleteProject('p1', event);

      expect(event.stopPropagation).toHaveBeenCalled();
      expect(cinemaProjects.remove).toHaveBeenCalledWith('p1');
      expect(component.aiFeedback()).toBe('PROJECT DELETED: FEATURE CUT.');
    });

    it('surfaces why a deletion failed', async () => {
      const { component, cinemaProjects } = await createComponent();
      cinemaProjects.remove.mockResolvedValue(false);
      cinemaProjects.lastError.set('That project could not be deleted.');

      await component.deleteProject('p1');

      expect(component.aiFeedback()).toBe(
        'THAT PROJECT COULD NOT BE DELETED.'
      );
    });

    it('detaches for a new project without clearing the edit', async () => {
      const { component, cinemaProjects } = await createComponent();
      component.projectName.set('Feature Cut');

      component.startNewProject();

      // "New project" is a save-as-new, so the timeline must survive it.
      expect(cinemaProjects.startNew).toHaveBeenCalled();
      expect(component.projectName()).toBe('');
      expect(component.aiFeedback()).toContain('NEW PROJECT');
    });

    it('refuses to open another project while an export is active', async () => {
      const { component, cinemaProjects } = await createComponent();
      component.isExporting.set(true);

      await component.openProject('p1');

      expect(cinemaProjects.open).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('EXPORT IN PROGRESS');
    });

    it('refuses to start a new project while the export queue is active', async () => {
      const { component, cinemaProjects } = await createComponent();
      component.isQueueing.set(true);

      component.startNewProject();

      expect(cinemaProjects.startNew).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('EXPORT QUEUE ACTIVE');
    });

    it('drops the decoded media of the project it just closed', async () => {
      const { component, videoEngine, cinemaProjects, renderFrame } =
        await createComponent();
      jest
        .spyOn(globalThis as unknown as { Image: unknown }, 'Image')
        .mockImplementation(
          () =>
            ({
              complete: true,
              naturalWidth: 640,
              naturalHeight: 360,
            }) as unknown as HTMLImageElement
        );

      const clip = {
        id: 'clip-1',
        name: 'shot.png',
        url: 'data:image/jpeg;base64,shot',
        startTime: 0,
        duration: 10,
        offset: 0,
        trackId: 't1',
        type: 'image' as const,
        source: 'upload' as const,
        effects: {
          upscale: false,
          bgRemoval: false,
          noiseReduction: false,
          brightness: 1,
          contrast: 1,
          filter: 'none' as const,
          transition: 'cut' as const,
          transitionDuration: 0,
          trimStart: 0,
          trimEnd: 0,
        },
      };
      videoEngine.tracks.update((tracks) =>
        tracks.map((track) =>
          track.id === 't1' ? { ...track, clips: [clip] } : track
        )
      );
      videoEngine.getActiveClips.mockReturnValue([clip]);
      renderFrame();

      const cache = (
        component as unknown as { mediaCache: Map<string, unknown> }
      ).mediaCache;
      expect(cache.size).toBe(1);

      // Opening a project replaces every lane at once.
      videoEngine.tracks.update((tracks) =>
        tracks.map((track) => ({ ...track, clips: [] }))
      );
      videoEngine.getActiveClips.mockReturnValue([]);
      await component.openProject('p1');

      // The closed project's decoded media must not stay resident for the whole
      // session just because the url is still valid.
      expect(cache.size).toBe(0);
      expect(cinemaProjects.open).toHaveBeenCalledWith('p1');
    });
  });

  describe('interactive direction', () => {
    it('remembers, answers and recalls a typed direction', async () => {
      const { component, videoEngine } = await createComponent();

      component.commandInput.set('roll');
      component.runTypedCommand();

      expect(videoEngine.play).toHaveBeenCalled();
      expect(component.commandHistory()).toEqual(['roll']);
      expect(component.commandExchange()?.heard).toBe('roll');
      expect(component.commandExchange()?.reply).toContain('ROLLING');

      component.commandInput.set('cut');
      component.runTypedCommand();
      expect(component.commandHistory()).toEqual(['cut', 'roll']);

      component.recallCommand(-1);
      expect(component.commandInput()).toBe('cut');
      component.recallCommand(-1);
      expect(component.commandInput()).toBe('roll');
      component.recallCommand(1);
      expect(component.commandInput()).toBe('cut');
    });

    it('explains an unmatched direction in the exchange', async () => {
      const { component } = await createComponent();

      component.commandInput.set('dance');
      component.runTypedCommand();

      expect(component.commandExchange()?.heard).toBe('dance');
      expect(component.commandExchange()?.reply).toContain(
        'No cinema command matched'
      );
      expect(component.aiFeedback()).toContain('NO CINEMA COMMAND MATCHED');
    });
  });

  describe('video export', () => {
    it('refuses to undo or redo while the timeline is being captured', async () => {
      const { component, videoEngine } = await createComponent();
      component.isExporting.set(true);

      component.undoEdit();
      expect(videoEngine.restore).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('PAUSE OR CANCEL THE EXPORT');

      component.isExporting.set(false);
      component.isQueueing.set(true);
      component.redoEdit();
      expect(videoEngine.restore).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('PAUSE OR CANCEL THE EXPORT');
    });

    it('asks the browser to hold an unload when the edit is unsaved', async () => {
      const { component, videoEngine } = await createComponent();
      const event = {
        preventDefault: jest.fn(),
        returnValue: '',
      } as unknown as BeforeUnloadEvent;

      component.warnBeforeUnload(event);
      expect(event.preventDefault).not.toHaveBeenCalled();

      videoEngine.markers.set([
        { id: 'm1', time: 2, label: 'One', kind: 'scene' },
      ]);
      TestBed.flushEffects();
      component.warnBeforeUnload(event);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    });

    it('cancels a running export instead of forcing it to finish', async () => {
      const { component } = await createComponent();
      component.isExporting.set(true);

      component.cancelExport();

      expect(component.exportCancelRequested()).toBe(true);
      expect(component.aiFeedback()).toContain('CANCELLING EXPORT');
      component.isExporting.set(false);
    });

    /** Wire the export mock to a recorder the test can drive by hand. */
    const installRecorder = (exportService: {
      startVideoExport: jest.Mock;
      downloadBlob: jest.Mock;
    }) => {
      let completeExport: ((blob: Blob) => void) | null = null;
      const recorderStop = jest.fn();
      exportService.startVideoExport.mockImplementation(() => ({
        recorder: { stop: recorderStop },
        result: new Promise<Blob>((resolve) => {
          completeExport = resolve;
        }),
        mimeType: 'video/webm;codecs=vp9,opus',
      }));
      return {
        recorderStop,
        complete: (blob: Blob) => completeExport?.(blob),
      };
    };

    it('offers a two-minute capture window for long tutorials', async () => {
      const { component } = await createComponent();
      expect(component.exportWindowOptions).toContain(120);
      component.exportWindow.set(120);
      expect(component.exportWindow()).toBe(120);
    });

    it('walks the remaining timeline in 120-second sections', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      component.exportStart.set(0);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockResolvedValue(true);

      expect(component.queuedRangeCount()).toBe(3);
      await component.queueExportRanges();

      expect(run).toHaveBeenNthCalledWith(1, 0, 120, expect.any(String));
      expect(run).toHaveBeenNthCalledWith(2, 120, 120, expect.any(String));
      expect(run).toHaveBeenNthCalledWith(3, 240, 10, expect.any(String));
      expect(component.queueCompleted()).toBe(3);
      expect(component.queueTotal()).toBe(3);
      // The queue walks the start forward; it restores the operator's value.
      expect(component.exportStart()).toBe(0);
      expect(component.isQueueing()).toBe(false);
      expect(component.aiFeedback()).toContain('EXPORT QUEUE COMPLETE');
    });

    it('uses singular section wording when one section is queued', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(120);
      jest
        .spyOn(component as any, 'runExportRange')
        .mockResolvedValue(false);

      await component.queueExportRanges();

      expect(component.makerUnitFor(1)).toBe('SECTION');
      expect(component.makerUnitFor(2)).toBe('SECTIONS');
      expect(component.rangeGroupLabel(component.availableExportRanges()[0])).toBe(
        'SECTION 1'
      );
      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE ARMED: 1 SECTION OF'
      );
      expect(component.aiFeedback()).toContain(
        'EACH SECTION DOWNLOADS WHEN IT FINISHES.'
      );
      expect(component.aiFeedback()).not.toContain('1 SECTIONS');
    });

    it('uses singular section wording when one section completes or is cancelled', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(120);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementation(async () => {
          component.lastExportFileName.set('part-001.mp4');
          return true;
        });

      await component.queueExportRanges();
      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE COMPLETE: 1 SECTION DOWNLOADED.'
      );

      run.mockImplementation(async () => {
        component.cancelExportQueue();
        return true;
      });
      await component.queueExportRanges();
      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE STOPPED AFTER 1 OF 1 SECTION.'
      );
    });

    it('uses section wording for a movie retry summary', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockResolvedValue(false);

      await component.queueExportRanges();
      let retryMessage = '';
      run.mockReset().mockImplementation(async () => {
        if (!retryMessage) retryMessage = component.aiFeedback();
        component.lastExportFileName.set('section.mp4');
        return true;
      });
      await component.retryBlockingExportSections();

      expect(retryMessage).toContain(
        'RETRYING 3 SECTIONS. COMPLETED SECTIONS ARE KEPT.'
      );
    });

    it('uses section wording for the movie launcher title and part wording in music mode', async () => {
      const { component } = await createComponent();
      expect(component.makerLauncherTitle()).toBe(
        'Choose delivery sections, export a manifest, and stitch the master'
      );

      component.selectProductionMode('music');
      expect(component.makerLauncherTitle()).toBe(
        'Choose delivery parts, export a manifest, and stitch the master'
      );
    });

    it('uses section wording for the stitch panel in movie mode and part wording in music mode', async () => {
      const { component } = await createComponent();
      expect(component.stitchHelpText()).toBe(
        'Select the downloaded section files. They are ordered by section filename. MP4 sections are joined without re-encoding; mixed formats are re-encoded into one MP4. Browser stitching is capped at 1.5 GB.'
      );
      expect(component.stitchChooseLabel()).toBe('CHOOSE SECTION FILES');
      expect(component.stitchPanelLabel()).toBe('Stitch sections');

      component.selectProductionMode('music');
      expect(component.stitchHelpText()).toBe(
        'Select the downloaded part files. They are ordered by part filename. MP4 parts are joined without re-encoding; mixed formats are re-encoded into one MP4. Browser stitching is capped at 1.5 GB.'
      );
      expect(component.stitchChooseLabel()).toBe('CHOOSE PART FILES');
      expect(component.stitchPanelLabel()).toBe('Stitch parts');
    });

    it('uses section wording for the blocking retry title in movie mode and part wording in music mode', async () => {
      const { component } = await createComponent();
      const failed = {
        index: 0,
        start: 0,
        seconds: 120,
        end: 120,
        fileName: null,
        status: 'failed' as const,
      };
      const skipped = {
        index: 1,
        start: 120,
        seconds: 30,
        end: 150,
        fileName: null,
        status: 'skipped' as const,
      };
      component.exportSections.set([failed]);
      expect(component.retryBlockingTitle()).toBe(
        'Capture only failed, incomplete and skipped section; rendered files are kept'
      );
      component.exportSections.set([failed, skipped]);
      expect(component.retryBlockingTitle()).toBe(
        'Capture only failed, incomplete and skipped sections; rendered files are kept'
      );

      component.selectProductionMode('music');
      expect(component.retryBlockingTitle()).toBe(
        'Capture only failed, incomplete and skipped parts; rendered files are kept'
      );
      component.exportSections.set([failed]);
      expect(component.retryBlockingTitle()).toBe(
        'Capture only failed, incomplete and skipped part; rendered files are kept'
      );
    });

    it('uses part wording for music video queue, retry and skipped counts', async () => {
      const { component, videoEngine } = await createComponent();
      component.selectProductionMode('music');
      videoEngine.duration.set(40);
      component.openFilmMaker();
      expect(component.availableExportRanges()).toHaveLength(2);
      component.toggleExportRange(1);
      expect(component.makerUnitFor(1)).toBe('PART');
      expect(component.makerUnitFor(2)).toBe('PARTS');

      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockResolvedValue(false);
      await component.queueSelectedRanges();
      expect(component.aiFeedback()).toContain('EXPORT QUEUE ARMED: 1 PART OF');
      expect(component.aiFeedback()).toContain(
        'EACH PART DOWNLOADS WHEN IT FINISHES.'
      );
      expect(component.aiFeedback()).toContain(
        '1 UNCHECKED PART IS MARKED SKIPPED'
      );
      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE STOPPED AT PART 1 OF 1.'
      );
      expect(component.blockingExportSections()).toHaveLength(2);

      let retryMessage = '';
      run.mockReset().mockImplementation(async () => {
        if (!retryMessage) retryMessage = component.aiFeedback();
        component.lastExportFileName.set('part.mp4');
        return true;
      });
      await component.retryBlockingExportSections();
      expect(retryMessage).toContain(
        'RETRYING 2 PARTS. COMPLETED PARTS ARE KEPT.'
      );
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'rendered',
      ]);
    });

    it('keeps part wording when a music video queue is cancelled mid-part', async () => {
      const { component, videoEngine } = await createComponent();
      component.selectProductionMode('music');
      videoEngine.duration.set(80);
      let releaseFirst!: (ok: boolean) => void;
      jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementation(
          () =>
            new Promise<boolean>((resolve) => {
              releaseFirst = resolve;
            })
        );

      const queue = component.queueExportRanges();
      await Promise.resolve();
      component.cancelExportQueue();
      expect(component.aiFeedback()).toContain(
        'WILL STOP AFTER THE CURRENT PART.'
      );
      releaseFirst(true);
      await queue;

      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE STOPPED AFTER 1 OF 3 PARTS.'
      );
      expect(component.plannedSectionCount()).toBe(3);
    });

    it('keeps the failure reason when STOP is pressed during a failing section', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      jest.spyOn(component as any, 'runExportRange').mockImplementation(async () => {
        component.cancelExportQueue();
        return false;
      });

      await component.queueExportRanges();

      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE STOPPED AT SECTION 1 OF 3.'
      );
      expect(component.aiFeedback()).not.toContain('STOPPED AFTER');
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'failed',
        'skipped',
        'skipped',
      ]);
    });

    it('stops the queue at the first failed section', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      await component.queueExportRanges();

      expect(run).toHaveBeenCalledTimes(2);
      expect(component.queueCompleted()).toBe(1);
      expect(component.isQueueing()).toBe(false);
      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE STOPPED AT SECTION 2 OF 3'
      );
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'failed',
        'skipped',
      ]);
    });

    it('restarts a section paused by a hidden tab without losing completed parts', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      let attempts = 0;
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementation(async () => {
          attempts += 1;
          if (attempts === 2) {
            (component as any).exportPausedForHidden = true;
            return false;
          }
          return true;
        });
      jest
        .spyOn(component as any, 'waitForVisibleTab')
        .mockResolvedValue(undefined);

      await component.queueExportRanges();

      expect(run).toHaveBeenCalledTimes(4);
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'rendered',
        'rendered',
      ]);
      expect(component.queueCompleted()).toBe(3);
      expect(component.aiFeedback()).toContain('EXPORT QUEUE COMPLETE');
    });

    it('holds and releases a screen wake lock while queueing', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      jest.spyOn(component as any, 'runExportRange').mockResolvedValue(true);
      const release = jest.fn().mockResolvedValue(undefined);
      const request = jest.fn().mockResolvedValue({ release });
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: { request },
      });

      await component.queueExportRanges();

      expect(request).toHaveBeenCalledWith('screen');
      expect(release).toHaveBeenCalledTimes(1);
      delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    });

    it('captures failed and skipped sections while keeping the rendered ones', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementationOnce(async () => {
          component.lastExportFileName.set('part-001.mp4');
          return true;
        })
        .mockResolvedValueOnce(false);

      await component.queueExportRanges();
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'failed',
        'skipped',
      ]);
      // The stopped queue left section 3 skipped, but it was still planned.
      expect(component.plannedSectionCount()).toBe(3);

      run.mockReset().mockResolvedValue(true);
      await component.retryBlockingExportSections();

      expect(run).toHaveBeenCalledTimes(2);
      expect(run).toHaveBeenNthCalledWith(1, 120, 120, expect.any(String));
      expect(run).toHaveBeenNthCalledWith(2, 240, 10, expect.any(String));
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'rendered',
        'rendered',
      ]);
      expect(component.exportSections()[0].fileName).toBe('part-001.mp4');
    });

    it('captures an interrupted section without re-rendering completed parts', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      component.exportSections.set([
        {
          index: 0,
          start: 0,
          seconds: 120,
          end: 120,
          fileName: 'part-001.mp4',
          status: 'rendered',
        },
        {
          index: 1,
          start: 120,
          seconds: 120,
          end: 240,
          fileName: null,
          status: 'incomplete',
        },
        {
          index: 2,
          start: 240,
          seconds: 10,
          end: 250,
          fileName: null,
          status: 'skipped',
        },
      ]);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementation(async (_start, _seconds, hint) => {
          component.lastExportFileName.set(`${hint}.mp4`);
          return true;
        });

      await component.retryBlockingExportSections();

      expect(run).toHaveBeenCalledTimes(2);
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'rendered',
        'rendered',
      ]);
      expect(component.exportSections()[0].fileName).toBe('part-001.mp4');
    });

    it('pauses the active export while the tab is hidden', async () => {
      const { component } = await createComponent();
      const abort = jest.fn();
      (component as any).exportAbort = abort;
      component.isExporting.set(true);
      const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);

      component.onExportVisibilityChange();

      expect(abort).toHaveBeenCalledTimes(1);
      expect(component.exportPaused()).toBe(true);
      expect(component.aiFeedback()).toContain('EXPORT PAUSED');

      hidden.mockReturnValue(false);
      component.onExportVisibilityChange();

      expect(component.exportPaused()).toBe(false);
      expect(component.aiFeedback()).toContain('TAB VISIBLE');
      hidden.mockRestore();
      component.isExporting.set(false);
      (component as any).exportAbort = null;
    });

    it('uses section wording for hidden-tab pauses in a movie queue', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      const abort = jest.fn();
      (component as any).exportAbort = abort;
      component.isQueueing.set(true);
      const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);

      component.onExportVisibilityChange();
      expect(abort).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain(
        'THE ACTIVE SECTION WILL RESTART WHEN YOU RETURN; COMPLETED SECTIONS ARE KEPT.'
      );
      expect(component.aiFeedback()).not.toContain('PART');

      hidden.mockReturnValue(false);
      component.onExportVisibilityChange();
      expect(component.aiFeedback()).toContain(
        'TAB VISIBLE — RESTARTING THE PAUSED SECTION.'
      );
      hidden.mockRestore();
    });

    it('uses part wording for hidden-tab pauses in a music video queue', async () => {
      const { component, videoEngine } = await createComponent();
      component.selectProductionMode('music');
      videoEngine.duration.set(80);
      const abort = jest.fn();
      (component as any).exportAbort = abort;
      component.isQueueing.set(true);
      const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);

      component.onExportVisibilityChange();
      expect(abort).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain(
        'THE ACTIVE PART WILL RESTART WHEN YOU RETURN'
      );
      expect(component.aiFeedback()).not.toContain('SECTION');

      hidden.mockReturnValue(false);
      component.onExportVisibilityChange();
      expect(component.aiFeedback()).toContain(
        'TAB VISIBLE — RESTARTING THE PAUSED PART.'
      );

      component.isQueueing.set(false);
      (component as any).exportAbort = null;
      (component as any).exportPausedForHidden = false;
      jest.spyOn(component as any, 'runExportRange').mockImplementation(
        async () => {
          component.lastExportFileName.set('part.webm');
          return true;
        }
      );
      let pausedMessage = '';
      jest
        .spyOn(component as any, 'waitForVisibleTab')
        .mockImplementation(async () => {
          pausedMessage = component.aiFeedback();
          hidden.mockReturnValue(false);
        });
      hidden.mockReturnValue(true);

      await component.queueExportRanges();

      expect(pausedMessage).toContain(
        'PART 1 PAUSED — THE TAB IS HIDDEN. RETURN TO THIS TAB TO RESTART IT; COMPLETED PARTS ARE KEPT.'
      );
      expect(pausedMessage).not.toContain('SECTION');
      expect(component.aiFeedback()).toContain(
        'EXPORT QUEUE COMPLETE: 3 PARTS DOWNLOADED.'
      );
      hidden.mockRestore();
    });

    it('uses part wording when a hidden tab aborts a music video capture', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      component.selectProductionMode('music');
      videoEngine.duration.set(80);
      component.exportCodec.set('webm');
      let resolveBlob!: (blob: Blob) => void;
      exportService.startVideoExport.mockResolvedValue({
        recorder: { stop: jest.fn() },
        result: new Promise<Blob>((resolve) => {
          resolveBlob = resolve;
        }),
        mimeType: 'video/webm;codecs=vp9',
      });

      const pending = (
        component as unknown as {
          runExportRange: (start: number, seconds: number) => Promise<boolean>;
        }
      ).runExportRange(0, 0.2);
      for (
        let index = 0;
        index < 20 && exportService.startVideoExport.mock.calls.length === 0;
        index += 1
      ) {
        await Promise.resolve();
      }
      expect(exportService.startVideoExport).toHaveBeenCalled();

      (component as any).exportPausedForHidden = true;
      resolveBlob(new Blob(['frame'], { type: 'video/webm' }));

      expect(await pending).toBe(false);
      expect(component.aiFeedback()).toContain(
        'EXPORT PAUSED — THE TAB WENT HIDDEN. THE ACTIVE PART WILL RESTART WHEN YOU RETURN; COMPLETED PARTS ARE KEPT.'
      );
      expect(component.aiFeedback()).not.toContain('SECTION');
      expect(component.aiFeedback()).not.toContain('RETRY IT');
    });

    it('uses section wording when a hidden tab aborts a movie capture', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      videoEngine.duration.set(80);
      component.exportCodec.set('webm');
      let resolveBlob!: (blob: Blob) => void;
      exportService.startVideoExport.mockResolvedValue({
        recorder: { stop: jest.fn() },
        result: new Promise<Blob>((resolve) => {
          resolveBlob = resolve;
        }),
        mimeType: 'video/webm;codecs=vp9',
      });

      const pending = (
        component as unknown as {
          runExportRange: (start: number, seconds: number) => Promise<boolean>;
        }
      ).runExportRange(0, 0.2);
      for (
        let index = 0;
        index < 20 && exportService.startVideoExport.mock.calls.length === 0;
        index += 1
      ) {
        await Promise.resolve();
      }
      expect(exportService.startVideoExport).toHaveBeenCalled();

      (component as any).exportPausedForHidden = true;
      resolveBlob(new Blob(['frame'], { type: 'video/webm' }));

      expect(await pending).toBe(false);
      expect(component.aiFeedback()).toContain(
        'EXPORT PAUSED — THE TAB WENT HIDDEN. THE ACTIVE SECTION WILL RESTART WHEN YOU RETURN; COMPLETED SECTIONS ARE KEPT.'
      );
      expect(component.aiFeedback()).not.toContain('PART');
      expect(component.aiFeedback()).not.toContain('RETRY IT');
    });

    it('restarts a single capture when the tab returns', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(10);
      const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementationOnce(async () => {
          (component as any).exportPausedForHidden = true;
          return false;
        })
        .mockResolvedValue(true);

      await component.exportVideo();
      expect(run).toHaveBeenCalledTimes(1);

      hidden.mockReturnValue(false);
      component.onExportVisibilityChange();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(run).toHaveBeenCalledTimes(2);
      expect(component.exportPaused()).toBe(false);
      hidden.mockRestore();
    });

    it('restarts a single capture when the tab returns before the paused pass finishes', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(10);
      const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const release = jest.fn().mockResolvedValue(undefined);
      const request = jest.fn().mockResolvedValue({ release });
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: { request },
      });
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementationOnce(async () => {
          component.isExporting.set(true);
          component.onExportVisibilityChange();
          hidden.mockReturnValue(false);
          component.onExportVisibilityChange();
          component.isExporting.set(false);
          return false;
        })
        .mockResolvedValue(true);

      await component.exportVideo();

      expect(run).toHaveBeenCalledTimes(2);
      expect(component.exportPaused()).toBe(false);
      expect((component as any).pendingHiddenExport).toBeNull();
      expect(request).toHaveBeenCalledTimes(2);
      expect(release).toHaveBeenCalledTimes(1);
      delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
      hidden.mockRestore();
    });

    it('does not pause an idle tab', async () => {
      const { component } = await createComponent();
      const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);

      component.onExportVisibilityChange();

      expect(component.exportPaused()).toBe(false);
      hidden.mockRestore();
    });

    it('finishes the current section before cancelling the queue', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(250);
      let resolveFirst!: (ok: boolean) => void;
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementationOnce(
          () =>
            new Promise<boolean>((resolve) => {
              resolveFirst = resolve;
            })
        )
        .mockResolvedValue(true);

      const queue = component.queueExportRanges();
      await Promise.resolve();
      expect(component.isQueueing()).toBe(true);

      component.cancelExportQueue();
      expect(component.aiFeedback()).toContain(
        'WILL STOP AFTER THE CURRENT SECTION'
      );

      resolveFirst(true);
      await queue;

      expect(run).toHaveBeenCalledTimes(1);
      expect(component.isQueueing()).toBe(false);
      expect(component.aiFeedback()).toContain('STOPPED AFTER 1 OF 3 SECTIONS');
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'skipped',
        'skipped',
      ]);
      expect(component.plannedSectionCount()).toBe(3);
    });

    it('opens Film Maker with all sections selected and queues only checks', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      videoEngine.duration.set(250);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockResolvedValue(true);

      component.openFilmMaker();
      expect(component.showFilmMaker()).toBe(true);
      expect(component.selectedRangeCount()).toBe(3);

      component.toggleExportRange(1);
      expect(component.selectedRangeCount()).toBe(2);
      await component.queueSelectedRanges();

      expect(run).toHaveBeenNthCalledWith(1, 0, 120, expect.any(String));
      expect(run).toHaveBeenNthCalledWith(2, 240, 10, expect.any(String));
      // The unchecked section is still recorded, so the manifest accounts for
      // the whole timeline instead of silently omitting the gap.
      expect(component.exportSections().map((section) => section.status)).toEqual([
        'rendered',
        'skipped',
        'rendered',
      ]);
      expect(component.plannedSectionCount()).toBe(2);

      // The unchecked section stays explicit in the record as a gap, so it
      // cannot silently disappear from a delivery manifest.
      expect(component.exportManifestReady()).toBe(false);
      component.downloadExportManifest();
      expect(exportService.downloadBlob).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('MANIFEST NOT READY');
      expect(component.manifestReadiness().issues.join(' ')).toContain(
        'Section 2 was not captured (skipped)'
      );
    });

    it('lists every reason a manifest is not ready to download', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      videoEngine.duration.set(300);
      component.exportSections.set([
        {
          index: 0,
          start: 0,
          seconds: 120,
          end: 120,
          fileName: 'part-001.mp4',
          status: 'rendered',
        },
        {
          index: 1,
          start: 120,
          seconds: 120,
          end: 240,
          fileName: null,
          status: 'failed',
        },
        {
          index: 2,
          start: 260,
          seconds: 20,
          end: 280,
          fileName: 'part-001.mp4',
          status: 'rendered',
        },
        {
          index: 3,
          start: 280,
          seconds: 20,
          end: 300,
          fileName: null,
          status: 'rendered',
        },
      ]);

      const issues = component.manifestReadiness().issues.join(' ');
      expect(issues).toContain('Section 2');
      expect(issues).toContain('failed to render');
      expect(issues).toContain('Sections 1 and 3 share the file name');
      expect(issues).toContain(
        'Coverage gap: section 2 ends at 240s but section 3 starts at 260s'
      );
      expect(issues).toContain('Section 4 is marked rendered but has no file name');
      expect(issues).toContain('is missing from the export record');
      expect(component.manifestReadiness().ready).toBe(false);

      component.downloadExportManifest();
      expect(exportService.downloadBlob).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('MANIFEST NOT READY');

      component.exportSections.set([
        {
          index: 0,
          start: 0,
          seconds: 120,
          end: 120,
          fileName: 'part-001.mp4',
          status: 'rendered',
        },
        {
          index: 1,
          start: 120,
          seconds: 120,
          end: 240,
          fileName: 'part-002.mp4',
          status: 'rendered',
        },
        {
          index: 2,
          start: 240,
          seconds: 60,
          end: 300,
          fileName: 'part-003.mp4',
          status: 'rendered',
        },
      ]);
      expect(component.manifestReadiness().ready).toBe(true);
    });

    it('arms WebM, labels the master, and remembers alpha export', async () => {
      localStorage.removeItem(TRANSPARENT_EXPORT_STORAGE_KEY);
      const { component } = await createComponent();
      component.exportCodec.set('mp4');

      component.setTransparentExport(true);
      expect(component.transparentExport()).toBe(true);
      expect(component.exportCodec()).toBe('webm');
      expect(component.exportSummary()).toContain('ALPHA');
      expect(localStorage.getItem(TRANSPARENT_EXPORT_STORAGE_KEY)).toBe('1');

      component.setTransparentExport(false);
      expect(component.transparentExport()).toBe(false);
      expect(component.exportCodec()).toBe('webm');
      expect(localStorage.getItem(TRANSPARENT_EXPORT_STORAGE_KEY)).toBe('0');

      component.alphaExportSupport.set('unsupported');
      expect(component.alphaExportDisabled()).toBe(true);
      expect(component.alphaExportNotice()).toContain(
        'SAFARI DROPS WEBM ALPHA',
      );
      localStorage.removeItem(TRANSPARENT_EXPORT_STORAGE_KEY);
    });

    it('snaps a music-video start down to the bar it begins in', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(40);

      // Switching into music mode snaps an already-chosen mid-bar start too.
      component.setExportStart(5.5);
      expect(component.exportStart()).toBe(5.5);
      component.selectProductionMode('music');
      expect(component.exportStart()).toBe(4);

      component.setExportStart(5.5);

      // 120 BPM is a 2s bar: 5.5s belongs to the bar that starts at 4s.
      expect(component.exportStart()).toBe(4);
      expect(component.availableExportRanges()[0].start).toBe(4);

      component.setExportStart(0);
      expect(component.exportStart()).toBe(0);

      // A fracture bar length still shows a readable start, not 15 decimals.
      videoEngine.bpm.set(124);
      videoEngine.barSeconds.set((60 / 124) * 4);
      component.setExportStart(5.5);
      expect(component.exportStart()).toBe(3.871);
    });

    it('cuts music videos on bars and stamps the beat grid into the manifest', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      component.selectProductionMode('music');
      videoEngine.duration.set(100);
      component.exportStart.set(0);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementation(async (_start, _seconds, hint) => {
          component.lastExportFileName.set(`${hint}.mp4`);
          return true;
        });

      component.openFilmMaker();

      expect(component.isMusicVideoMode()).toBe(true);
      expect(component.makerButtonLabel()).toBe('MUSIC VIDEO MAKER');
      expect(component.makerTitle()).toContain('beat-locked');
      expect(component.musicBarsPerSection()).toBe(16);
      expect(component.availableExportRanges()).toEqual([
        { index: 0, start: 0, seconds: 32, end: 32 },
        { index: 1, start: 32, seconds: 32, end: 64 },
        { index: 2, start: 64, seconds: 32, end: 96 },
        { index: 3, start: 96, seconds: 4, end: 100 },
      ]);
      expect(component.rangeGroupLabel(component.availableExportRanges()[0])).toBe(
        'BAR 1–16'
      );

      await component.queueSelectedRanges();
      expect(run).toHaveBeenNthCalledWith(1, 0, 32, expect.any(String));
      expect(run).toHaveBeenNthCalledWith(4, 96, 4, expect.any(String));

      component.downloadExportManifest();
      const blob = exportService.downloadBlob.mock.calls[0][0] as Blob;
      const manifest = JSON.parse(
        new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()))
      );
      expect(manifest.productionMode).toBe('music');
      expect(manifest.sectionSeconds).toBe(32);
      expect(manifest.music).toEqual({
        bpm: 120,
        beatSeconds: 0.5,
        barSeconds: 2,
        barsPerSection: 16,
      });
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/^smuve_music_video_manifest_/)
      );
    });

    it('keeps a rounded bar-aligned part end inside its bar span and manifest bars', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      component.selectProductionMode('music');
      videoEngine.bpm.set(124);
      videoEngine.barSeconds.set((60 / 124) * 4);
      videoEngine.duration.set(15);
      component.exportStart.set(0);
      component.setMusicBarsPerPart(4);
      jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementation(async (_start, _seconds, hint) => {
          component.lastExportFileName.set(`${hint}.webm`);
          return true;
        });

      component.openFilmMaker();

      expect(
        component
          .availableExportRanges()
          .map((range) => [range.start, range.end])
      ).toEqual([
        [0, 7.742],
        [7.742, 15],
      ]);
      expect(
        component
          .availableExportRanges()
          .map((range) => component.rangeGroupLabel(range))
      ).toEqual(['BAR 1–4', 'BAR 5–8']);

      await component.queueSelectedRanges();
      component.downloadExportManifest();
      const blob = exportService.downloadBlob.mock.calls[0][0] as Blob;
      const manifest = JSON.parse(
        new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()))
      );
      expect(
        manifest.sections.map((section: any) => [
          section.barStart,
          section.barEnd,
        ])
      ).toEqual([
        [1, 4],
        [5, 8],
      ]);
    });

    it('offers 4, 8, 16, and 32-bar parts and replans the music video', async () => {
      const { component, videoEngine } = await createComponent();
      component.selectProductionMode('music');
      videoEngine.duration.set(100);
      component.openFilmMaker();

      expect(component.musicBarsPerPartOptions).toEqual([4, 8, 16, 32]);

      component.setMusicBarsPerPart(8);

      expect(component.musicBarsPerPart()).toBe(8);
      expect(component.musicBarsPerSection()).toBe(8);
      expect(component.availableExportRanges()[0]).toEqual({
        index: 0,
        start: 0,
        seconds: 16,
        end: 16,
      });
      expect(component.availableExportRanges()).toHaveLength(7);
      expect(component.selectedRangeCount()).toBe(7);
      expect(
        component.rangeGroupLabel(component.availableExportRanges()[0])
      ).toBe('BAR 1–8');
    });

    it('caps an oversized bar choice at the recorder window', async () => {
      const { component, videoEngine } = await createComponent();
      component.selectProductionMode('music');
      videoEngine.duration.set(400);
      videoEngine.bpm.set(30);
      videoEngine.barSeconds.set(8);
      component.openFilmMaker();

      component.setMusicBarsPerPart(32);

      expect(component.musicBarsPerPart()).toBe(32);
      expect(component.musicBarsPerSection()).toBe(15);
      expect(component.availableExportRanges()[0].seconds).toBe(120);
      expect(component.makerSectionSummary()).toContain('15 BARS');
    });

    it('downloads a manifest mapping rendered files to timecodes', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      videoEngine.duration.set(250);
      const run = jest
        .spyOn(component as any, 'runExportRange')
        .mockImplementation(async (_start, _seconds, hint) => {
          component.lastExportFileName.set(`${hint}.mp4`);
          return true;
        });

      await component.queueExportRanges();
      component.downloadExportManifest();

      expect(run).toHaveBeenCalledTimes(3);
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.json$/)
      );
      const blob = exportService.downloadBlob.mock.calls[0][0] as Blob;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const manifest = JSON.parse(new TextDecoder().decode(bytes));
      expect(manifest.format).toBe('smuve-film-manifest/v1');
      expect(manifest.sectionSeconds).toBe(120);
      expect(manifest.sections).toHaveLength(3);
      expect(manifest.sections[0]).toMatchObject({
        start: 0,
        end: 120,
        status: 'rendered',
      });
      expect(manifest.sections[0].fileName).toMatch(/\.mp4$/);
      expect(component.aiFeedback()).toBe(
        'FILM MAKER MANIFEST DOWNLOADED FOR 3 SECTIONS. KEEP IT WITH THE MASTER FILES.'
      );
    });

    it('orders staged stitch files by part filename', async () => {
      const { component } = await createComponent();
      const input = document.createElement('input');
      Object.defineProperty(input, 'files', {
        value: [
          new File(['two'], 'part-002.mp4', { type: 'video/mp4' }),
          new File(['one'], 'part-001.mp4', { type: 'video/mp4' }),
        ],
      });

      component.onStitchFiles({ target: input } as unknown as Event);

      expect(component.stitchFiles().map((file) => file.name)).toEqual([
        'part-001.mp4',
        'part-002.mp4',
      ]);
    });

    it('stitches staged sections into one downloaded MP4', async () => {
      const { component, exportService, ffmpegExport } =
        await createComponent();
      const sections = [
        new File(['one'], 'part-001.mp4', { type: 'video/mp4' }),
        new File(['two'], 'part-002.mp4', { type: 'video/mp4' }),
      ];
      component.stitchFiles.set(sections);

      await component.stitchFilm();

      expect(ffmpegExport.stitchToMp4).toHaveBeenCalledWith(
        sections,
        expect.objectContaining({ onProgress: expect.any(Function) })
      );
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.mp4$/)
      );
      expect(component.stitchStatus()).toContain('STITCHED 2 SECTIONS');
      expect(component.stitchProgress()).toBe(100);
    });

    it('uses section wording for stitch status and errors in movie mode and part wording in music mode', async () => {
      const { component, ffmpegExport } = await createComponent();
      const stage = (names: string[]) => {
        const input = document.createElement('input');
        Object.defineProperty(input, 'files', {
          value: names.map(
            (name) => new File(['x'], name, { type: 'video/mp4' })
          ),
        });
        component.onStitchFiles({ target: input } as unknown as Event);
      };
      const checkMessages = async (singular: string, plural: string) => {
        stage([`${singular}-001.mp4`]);
        expect(component.stitchStatus()).toBe(
          `1 ${singular} READY TO STITCH.`
        );
        stage([`${singular}-001.mp4`, `${singular}-002.mp4`]);
        expect(component.stitchStatus()).toBe(
          `2 ${plural} READY TO STITCH.`
        );
        stage([]);
        expect(component.stitchStatus()).toBe(
          `CHOOSE AT LEAST TWO MP4 OR WEBM ${plural}.`
        );
        component.stitchFiles.set([]);
        await component.stitchFilm();
        expect(component.stitchStatus()).toBe(
          `CHOOSE AT LEAST TWO ${plural} TO STITCH.`
        );

        const files = [
          new File(['one'], `${singular}-001.mp4`, { type: 'video/mp4' }),
          new File(['two'], `${singular}-002.mp4`, { type: 'video/mp4' }),
        ];
        component.stitchFiles.set(files);
        let release!: (blob: Blob) => void;
        ffmpegExport.stitchToMp4.mockImplementationOnce(
          () =>
            new Promise<Blob>((resolve) => {
              release = resolve;
            })
        );
        const run = component.stitchFilm();
        expect(component.stitchStatus()).toBe(`STITCHING 2 ${plural}...`);
        release(new Blob(['stitched'], { type: 'video/mp4' }));
        await run;
        expect(component.stitchStatus()).toBe(
          `STITCHED 2 ${plural} INTO ONE MP4 MASTER.`
        );

        ffmpegExport.stitchToMp4.mockRejectedValueOnce(null);
        component.stitchFiles.set(files);
        await component.stitchFilm();
        expect(component.stitchStatus()).toBe(
          `THE ${plural} COULD NOT BE STITCHED.`
        );
      };

      await checkMessages('SECTION', 'SECTIONS');
      component.selectProductionMode('music');
      await checkMessages('PART', 'PARTS');
    });

    it('uses section wording for manifest feedback in movie mode and part wording in music mode', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      const emptyMessage = (unit: string) =>
        `NO ${unit} YET. QUEUE A RANGE BEFORE DOWNLOADING A MANIFEST.`;
      const blockedMessage = (singular: string, plural: string) =>
        `MANIFEST NOT READY — ${singular} 1 FAILED TO RENDER. FIX THE ${plural} BEFORE DOWNLOADING.`;
      const downloadedMessage = (maker: string, unit: string) =>
        `${maker} MANIFEST DOWNLOADED FOR 1 ${unit}. KEEP IT WITH THE MASTER FILES.`;
      const checkMessages = async (
        maker: string,
        singular: string,
        plural: string
      ) => {
        component.exportSections.set([]);
        expect(component.manifestReadiness().issues).toEqual([
          `No ${singular.toLowerCase()} files have been queued yet.`,
        ]);
        component.downloadExportManifest();
        expect(component.aiFeedback()).toBe(emptyMessage(plural));

        component.exportSections.set([
          {
            index: 0,
            start: 0,
            seconds: 4,
            end: 4,
            fileName: null,
            status: 'failed',
          },
        ]);
        component.downloadExportManifest();
        expect(component.aiFeedback()).toBe(blockedMessage(singular, plural));

        component.exportSections.set([
          {
            index: 0,
            start: 0,
            seconds: 4,
            end: 4,
            fileName: `${singular.toLowerCase()}-001.mp4`,
            status: 'rendered',
          },
        ]);
        component.downloadExportManifest();
        expect(component.aiFeedback()).toBe(
          downloadedMessage(maker, singular)
        );
      };

      videoEngine.duration.set(4);
      await checkMessages('FILM MAKER', 'SECTION', 'SECTIONS');
      component.selectProductionMode('music');
      videoEngine.duration.set(4);
      await checkMessages('MUSIC VIDEO MAKER', 'PART', 'PARTS');
      expect(component.aiFeedback()).not.toContain('SECTION');
      expect(exportService.downloadBlob).toHaveBeenCalledTimes(2);
    });

    it('starts a master at the selected timeline offset', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(7200);
      component.exportStart.set(3600);
      component.exportWindow.set(30);

      expect(component.exportPlan()).toEqual(
        expect.objectContaining({ start: 3600, seconds: 30, end: 3630 })
      );
      expect(component.exportRangeLabel()).toContain('1:00:00');
      expect(component.exportRangeNotice()).toContain('NEXT PASS');
    });

    it('seeks to the selected start instead of always capturing from zero', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      const { complete } = installRecorder(exportService);
      jest.useFakeTimers();
      videoEngine.duration.set(7200);
      component.exportStart.set(180);
      component.exportWindow.set(5);

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();

      expect(videoEngine.seek).toHaveBeenCalledWith(180);
      expect(component.aiFeedback()).toContain('FROM 3:00');
      jest.advanceTimersByTime(5250);
      complete(new Blob(['video-bytes'], { type: 'video/webm' }));
      await run;
    });

    it('clamps a range that would run past the end of the timeline', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(12);
      component.setExportStart(20);
      component.exportWindow.set(5);

      expect(component.exportStart()).toBeCloseTo(11.95);
      const plan = component.exportPlan();
      expect(plan.start).toBeCloseTo(11.95);
      expect(plan.seconds).toBeCloseTo(0.05);
      expect(plan.end).toBeCloseTo(12);
    });

    it('arms the next range from the playhead', async () => {
      const { component, videoEngine } = await createComponent();
      component.exportStart.set(0);
      videoEngine.currentTime.set(245.4);
      videoEngine.snapTime.mockReturnValue(246);

      component.usePlayheadAsExportStart();

      expect(component.exportStart()).toBe(246);
      expect(component.aiFeedback()).toContain('EXPORT START SET TO 4:06');
    });

    it('records the user-selected capture window off the master canvas', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      const { recorderStop, complete } = installRecorder(exportService);
      jest.useFakeTimers();
      component.exportWindow.set(5);

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();

      expect(exportService.startVideoExport).toHaveBeenCalledWith(
        expect.any(HTMLCanvasElement),
        expect.objectContaining({
          fps: 30,
          withAudio: true,
          bitsPerSecond: expect.any(Number),
          frameLocked: true,
          durationSeconds: 5,
          onFrame: expect.any(Function),
        })
      );
      expect(videoEngine.seek).toHaveBeenCalledWith(0);
      expect(videoEngine.play).toHaveBeenCalledTimes(1);
      expect(component.isExporting()).toBe(true);

      jest.advanceTimersByTime(5250);
      expect(recorderStop).toHaveBeenCalledTimes(1);
      // Paused once to rewind to 0, then again when the window closed. A capture
      // that ends before this window is handed back by ExportService instead.
      expect(videoEngine.pause).toHaveBeenCalledTimes(2);

      complete(new Blob(['video-bytes'], { type: 'video/webm' }));
      await run;

      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringContaining('smuve_movie_movie-cinema-4k_')
      );
      expect(component.exportProgress()).toBe(100);
      expect(component.isExporting()).toBe(false);
      expect(component.aiFeedback()).toContain('VIDEO EXPORT COMPLETE');
    });

    it('skips the MP4 pass when the fast WebM codec is selected', async () => {
      const { component, exportService, ffmpegExport } = await createComponent();
      const { complete } = installRecorder(exportService);
      jest.useFakeTimers();
      component.exportCodec.set('webm');

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(component.exportWindow() * 1000 + 250);
      complete(new Blob(['webm-bytes'], { type: 'video/webm' }));
      await run;

      expect(ffmpegExport.transcodeToMp4).not.toHaveBeenCalled();
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.webm$/)
      );
      expect(component.aiFeedback()).toContain('WEBM MASTER');
    });

    it('captures a clean master at the preset raster, not the preview cap', async () => {
      const { component, exportService } = await createComponent();
      const { complete } = installRecorder(exportService);
      jest.useFakeTimers();

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();

      const mastered = exportService.startVideoExport.mock
        .calls[0][0] as HTMLCanvasElement;
      // A preset called "4K" must not download a 1920-wide file just because
      // the program monitor is capped there.
      expect(mastered).not.toBe(component.previewCanvas.nativeElement);
      expect({ width: mastered.width, height: mastered.height }).toEqual({
        width: 3840,
        height: 1606,
      });
      expect(exportService.setClipAudioLevel).toHaveBeenCalledWith(1);

      jest.advanceTimersByTime(component.exportWindow() * 1000);
      complete(new Blob(['video-bytes'], { type: 'video/webm' }));
      await run;

      // The tap closes again so preview playback is not doubled after a take.
      expect(exportService.setClipAudioLevel).toHaveBeenLastCalledWith(0);
    });

    it('rates film and music masters above social cuts at the same raster', async () => {
      const { component, videoEngine } = await createComponent();
      component.exportScale.set('2160p');
      component.exportFps.set(30);
      const master = component.exportBitrate();
      expect(master).toBeGreaterThan(26_000_000);

      videoEngine.productionMode.set('stream');
      expect(component.exportBitrate()).toBeLessThan(master);
    });

    it('honours a manual raster rung and rates the encoder for it', async () => {
      const { component } = await createComponent();

      component.exportScale.set('1080p');
      expect(component.exportDimensions()).toEqual({ width: 1920, height: 804 });

      component.exportFps.set(60);
      expect(component.exportSummary()).toContain('1920x804 - 60fps');
      expect(component.exportSummary()).toContain('Mbps');
      expect(component.exportBitrate()).toBeGreaterThan(6_000_000);
    });

    it('names the download for the container the browser actually muxed', async () => {
      const { component, exportService } = await createComponent();
      let finish: ((blob: Blob) => void) | null = null;
      exportService.startVideoExport.mockImplementationOnce(() => ({
        recorder: { stop: jest.fn() },
        result: new Promise<Blob>((resolve) => {
          finish = resolve;
        }),
        mimeType: 'video/mp4',
      }));
      jest.useFakeTimers();

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(component.exportWindow() * 1000);
      finish?.(new Blob(['mp4-bytes'], { type: 'video/mp4' }));
      await run;

      // A `.webm` name on MP4 bytes is unopenable outside the browser.
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.mp4$/)
      );
    });

    it('delivers an MP4 after FFmpeg transcodes the capture', async () => {
      const { component, exportService, ffmpegExport } = await createComponent();
      const { complete } = installRecorder(exportService);
      jest.useFakeTimers();

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(component.exportWindow() * 1000);
      complete(new Blob(['webm-bytes'], { type: 'video/webm' }));
      await run;

      expect(ffmpegExport.transcodeToMp4).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.objectContaining({ crf: 18, preset: 'fast' })
      );
      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.mp4$/)
      );
      expect(component.aiFeedback()).toContain('MP4/H.264');
    });

    it('keeps the original capture when FFmpeg transcode fails', async () => {
      const { component, exportService, ffmpegExport } = await createComponent();
      const { complete } = installRecorder(exportService);
      ffmpegExport.transcodeToMp4.mockRejectedValueOnce(new Error('core download failed'));
      jest.useFakeTimers();

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(component.exportWindow() * 1000);
      complete(new Blob(['webm-bytes'], { type: 'video/webm' }));
      await run;

      expect(exportService.downloadBlob).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.webm$/)
      );
      expect(component.aiFeedback()).toContain('KEPT THE ORIGINAL CAPTURE');
    });

    it('reports a no-frames export honestly and resets progress', async () => {
      const { component, exportService } = await createComponent();
      const { complete } = installRecorder(exportService);
      jest.useFakeTimers();

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(10_000);
      complete(new Blob([], { type: 'video/webm' }));
      await run;

      expect(exportService.downloadBlob).not.toHaveBeenCalled();
      expect(component.exportProgress()).toBe(0);
      expect(component.aiFeedback()).toContain('NO VIDEO FRAMES');
      expect(component.isExporting()).toBe(false);
    });

    it('surfaces an export that cannot start', async () => {
      const { component, exportService } = await createComponent();
      exportService.startVideoExport.mockRejectedValueOnce(
        new Error('Video export is not supported in this browser.')
      );

      await component.exportVideo();

      expect(component.isExporting()).toBe(false);
      expect(component.aiFeedback()).toContain('NOT SUPPORTED IN THIS BROWSER');
    });

    it('restores playback when the transport was already running', async () => {
      const { component, videoEngine, exportService } =
        await createComponent();
      const { complete } = installRecorder(exportService);
      videoEngine.isPlaying.set(true);
      jest.useFakeTimers();

      const run = component.exportVideo();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(component.exportWindow() * 1000 + 250);
      complete(new Blob(['video-bytes'], { type: 'video/webm' }));
      await run;

      // Callback started the render pass, then handed the transport back.
      expect(videoEngine.play).toHaveBeenCalledTimes(2);
      expect(videoEngine.pause).toHaveBeenCalledTimes(2);
      expect(component.isExporting()).toBe(false);
    });
  });

  describe('teardown', () => {
    it('hands the camera back when the module is closed', async () => {
      const { component, camera, fixture } = await createComponent();
      await component.toggleCamera();
      expect(camera.isLive()).toBe(true);

      fixture.destroy();

      // Releasing the stream is the only way the OS frees the camera light.
      expect(camera.stop).toHaveBeenCalled();
      expect(camera.isLive()).toBe(false);
    });

    it('stops and unloads every cached clip on close', async () => {
      const { videoEngine, fixture, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([createVideoClip()]);
      renderFrame();
      const cached = decodeVideo(videos[0]);
      cached.setPaused(false);
      pauseSpy.mockClear();

      expect(() => fixture.destroy()).not.toThrow();

      expect(pauseSpy).toHaveBeenCalled();
      expect(videos[0].getAttribute('src')).toBe('');
    });

    it('survives a host whose media element cannot be paused', async () => {
      const { videoEngine, fixture, renderFrame } = await createComponent();
      const videos = installVideoElement();
      videoEngine.getActiveClips.mockReturnValue([createVideoClip()]);
      renderFrame();
      const cached = decodeVideo(videos[0]);
      cached.setPaused(false);
      pauseSpy.mockImplementation(() => {
        throw new TypeError('Illegal invocation');
      });

      // A partial media implementation must never break component teardown.
      expect(() => fixture.destroy()).not.toThrow();
    });

    it('revokes the object URLs it created for ingested files', async () => {
      const revoke = jest.spyOn(URL, 'revokeObjectURL');
      const { component, fixture } = await createComponent();
      await component.onFileUpload({
        target: { files: [{ name: 'thumb.png', type: 'image/png' }] },
      });

      fixture.destroy();

      expect(revoke).toHaveBeenCalledWith('blob:test');
    });

    it('drops a pending history commit when the module closes', async () => {
      const { videoEngine, fixture } = await createComponent();
      // Fake timers drive the 300ms history debounce directly; the neighbours
      // in this suite already run on them.
      jest.useFakeTimers();
      // A debounced edit is queued, not committed: this is that window.
      videoEngine.markers.set([
        { id: 'm1', time: 2, label: 'One', kind: 'scene' },
      ]);
      TestBed.flushEffects();
      videoEngine.snapshot.mockClear();

      expect(() => fixture.destroy()).not.toThrow();
      jest.advanceTimersByTime(400);

      // The commit would otherwise snapshot a timeline whose services have
      // already been torn down and push an undo step onto a closed document.
      expect(videoEngine.snapshot).not.toHaveBeenCalled();
    });
  });

  describe('mobile touch controls and gestures (Android pointer path)', () => {
    /**
     * Pointer-event factory that mirrors what Android Chrome emits for touch:
     * `pointerType: 'touch'`, `isPrimary` only on the first contact, and a
     * button value of 0 for a finger. Multi-touch is expressed through
     * pointer ids and isPrimary, exactly as the platform does.
     */
    const touchPointer = (
      overrides: Partial<PointerEvent> & { pointerId?: number } = {}
    ): PointerEvent =>
      ({
        pointerId: 1,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX: 0,
        clientY: 0,
        currentTarget: null,
        // The clip handler stops lane click-through, so the synthetic event
        // needs the propagation API like a real Android pointer event.
        stopPropagation: jest.fn(),
        preventDefault: jest.fn(),
        ...overrides,
      } as unknown as PointerEvent);

    /** Pointer event whose currentTarget owns a fixed rect. */
    const onRuler = (
      clientX: number,
      pointerId = 1,
      overrides: Partial<PointerEvent> = {}
    ): PointerEvent =>
      touchPointer({
        clientX,
        pointerId,
        currentTarget: {
          getBoundingClientRect: () => ({ left: 100, width: 900, top: 0, height: 24 }),
        },
        ...overrides,
      });

    it('scrubs the playhead by dragging a finger across the ruler', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      component.onRulerPointerDown(onRuler(100));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(0);

      component.onRulerPointerMove(onRuler(550));
      component.onRulerPointerMove(onRuler(1000));
      component.onRulerPointerUp(onRuler(1000));

      // 900px lane at 10px/s (base zoom): 100→1000 maps 0→90s.
      expect(videoEngine.seek).toHaveBeenLastCalledWith(90);
      expect(component.zoomLevel()).toBe(1); // gesture never zooms
    });

    it('keeps the ruler scrub following the finger after pointer capture', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      const target = {
        getBoundingClientRect: () => ({ left: 100, width: 900, top: 0, height: 24 }),
        setPointerCapture: jest.fn(),
        releasePointerCapture: jest.fn(),
      } as unknown as HTMLElement;

      component.onRulerPointerDown(
        touchPointer({ clientX: 100, currentTarget: target })
      );
      // Capture is requested on Android so the drag keeps tracking after the
      // finger drifts off the strip; release happens on pointerup.
      expect(target.setPointerCapture).toHaveBeenCalledWith(1);

      component.onRulerPointerUp(
        touchPointer({ clientX: 100, currentTarget: target })
      );
      expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
    });

    it('ignores secondary pointer contacts during a multi-touch scrub', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      component.onRulerPointerDown(onRuler(100));
      // A second finger lands: non-primary, must not hijack the scrub.
      component.onRulerPointerDown(onRuler(500, 2, { isPrimary: false }));
      component.onRulerPointerMove(onRuler(700, 2, { isPrimary: false }));

      expect(videoEngine.seek).toHaveBeenLastCalledWith(0);

      // The primary finger still drives the playhead.
      component.onRulerPointerMove(onRuler(460));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(36);
    });

    it('cancels the one-finger scroll gesture during a ruler scrub', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);
      const touchMove = (touches: number, cancelable = true) =>
        ({
          touches: Array.from({ length: touches }, () => ({})),
          cancelable,
          preventDefault: jest.fn(),
        } as unknown as TouchEvent);

      // No scrub is active: the ruler leaves the gesture alone.
      const idle = touchMove(1);
      component.onRulerTouchMove(idle);
      expect(idle.preventDefault).not.toHaveBeenCalled();

      // One finger dragging the ruler must cancel the browser's pan gesture
      // so Chromium keeps synthesizing clicks for the next tap.
      component.onRulerPointerDown(onRuler(100));
      const scrub = touchMove(1);
      component.onRulerTouchMove(scrub);
      expect(scrub.preventDefault).toHaveBeenCalledTimes(1);

      // A second finger outside the timeline scroller never reaches the
      // pinch handler: the scrub stays live and its moves stay cancelled.
      const outside = touchMove(2);
      component.onRulerTouchMove(outside);
      expect(outside.preventDefault).toHaveBeenCalledTimes(1);
      component.onRulerPointerMove(onRuler(460));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(36);

      // If the browser has already marked the move non-cancelable, skip it.
      const locked = touchMove(1, false);
      component.onRulerTouchMove(locked);
      expect(locked.preventDefault).not.toHaveBeenCalled();

      component.onRulerPointerUp(onRuler(1000));
      const after = touchMove(1);
      component.onRulerTouchMove(after);
      expect(after.preventDefault).not.toHaveBeenCalled();
    });

    it('stops cancelling ruler moves once a second finger hands the gesture to pinch', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);
      const touchMove = (touches: number) =>
        ({
          touches: Array.from({ length: touches }, () => ({})),
          cancelable: true,
          preventDefault: jest.fn(),
        } as unknown as TouchEvent);

      component.onRulerPointerDown(onRuler(100));
      component.onTimelinePointerDown(
        touchPointer({ pointerId: 1, clientX: 100, clientY: 0 })
      );
      component.onTimelinePointerDown(
        touchPointer({
          pointerId: 2,
          isPrimary: false,
          clientX: 300,
          clientY: 10,
        })
      );
      expect(component.scrubBubble()).toBeNull();

      const pinch = touchMove(2);
      component.onRulerTouchMove(pinch);
      expect(pinch.preventDefault).not.toHaveBeenCalled();

      const seeksBefore = (videoEngine.seek as jest.Mock).mock.calls.length;
      component.onRulerPointerMove(onRuler(500));
      expect(videoEngine.seek).toHaveBeenCalledTimes(seeksBefore);
    });

    it('stops scrubbing when the drag comes from a different pointer id', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      component.onRulerPointerDown(onRuler(100));
      // Moves arriving under a stale/other id (e.g. a pen lifting and a new
      // touch starting) must not move the playhead.
      component.onRulerPointerMove(onRuler(400, 7));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(0);

      component.onRulerPointerUp(onRuler(1000, 7));
      // The original drag is still live: a move under its own id still works.
      component.onRulerPointerMove(onRuler(280));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(18);
    });

    it('rejects non-touch pointers that are not a primary left press', async () => {
      const { component, videoEngine } = await createComponent();

      component.onRulerPointerDown(onRuler(100, 1, { isPrimary: false }));
      component.onRulerPointerDown(onRuler(100, 1, { button: 2 }));
      component.onRulerPointerMove(onRuler(500));

      expect(videoEngine.seek).not.toHaveBeenCalled();
    });

    it('drags a clip along a finger and reports the snap state', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);
      const clip = createVideoClip({ startTime: 0 });
      videoEngine.findClip.mockReturnValue(clip);

      component.onClipPointerDown(
        touchPointer({
          clientX: 100,
          currentTarget: {
            setPointerCapture: jest.fn(),
            releasePointerCapture: jest.fn(),
          },
        }),
        clip
      );
      expect(component.selectedClipId()).toBe('clip-v');

      component.onClipPointerMove(touchPointer({ clientX: 250 }));
      // 150px at 10px/s base zoom = 15s shift.
      expect(videoEngine.moveClip).toHaveBeenCalledWith('clip-v', {
        startTime: 15,
      });

      component.onClipPointerUp(touchPointer({ clientX: 250 }));
      expect(videoEngine.findClip).toHaveBeenCalledWith('clip-v');
    });

    it('drops a finger-dragged clip onto the lane underneath it', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ startTime: 0 });
      videoEngine.findClip.mockReturnValue(clip);
      videoEngine.moveClip.mockReturnValue(true);
      videoEngine.trackOfClip.mockReturnValue({
        id: 't1',
        name: 'Visuals',
        locked: false,
      });
      videoEngine.tracks.set([
        { id: 't1', name: 'Visuals', locked: false, clips: [] },
        { id: 't2', name: 'Voiceover', locked: false, clips: [] },
      ] as never);

      const lane = document.createElement('div');
      lane.setAttribute('data-track-id', 't2');
      document.body.appendChild(lane);
      const hitTest = document as unknown as {
        elementFromPoint: (x: number, y: number) => Element | null;
      };
      const originalHitTest = hitTest.elementFromPoint;
      hitTest.elementFromPoint = () => lane;

      try {
        component.onClipPointerDown(
          touchPointer({
            clientX: 100,
            clientY: 200,
            currentTarget: {
              setPointerCapture: jest.fn(),
              releasePointerCapture: jest.fn(),
            },
          }),
          clip
        );
        // Mostly vertical: a finger dragging toward the lane below.
        component.onClipPointerMove(touchPointer({ clientX: 102, clientY: 260 }));
        component.onClipPointerUp(touchPointer({ clientX: 102, clientY: 260 }));
      } finally {
        hitTest.elementFromPoint = originalHitTest;
        lane.remove();
      }

      expect(videoEngine.moveClip).toHaveBeenLastCalledWith('clip-v', {
        trackId: 't2',
      });
      expect(component.aiFeedback()).toContain('VOICEOVER');
    });

    it('trims a clip edge from its handle under a finger', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ startTime: 0, duration: 10 });
      videoEngine.findClip.mockReturnValue(clip);
      videoEngine.setClipTrim.mockReturnValue(true);
      const handle = {
        setPointerCapture: jest.fn(),
        releasePointerCapture: jest.fn(),
      };

      component.onTrimPointerDown(
        touchPointer({ clientX: 100, currentTarget: handle }),
        clip,
        'start'
      );
      expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
      expect(component.selectedClipId()).toBe('clip-v');

      // The handle owns the gesture: no clip move may be started under it.
      expect(videoEngine.moveClip).not.toHaveBeenCalled();
      component.onTrimPointerMove(touchPointer({ clientX: 250 }));
      // 150px at the suite's 10px/s zoom is 15s of head trim.
      expect(videoEngine.setClipTrim).toHaveBeenLastCalledWith(
        'clip-v',
        'start',
        15
      );

      component.onTrimPointerUp(
        touchPointer({ clientX: 250, currentTarget: handle })
      );
      expect(handle.releasePointerCapture).toHaveBeenCalledWith(1);
      expect(videoEngine.moveClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('HEAD TRIM');
    });

    it('does not move a clip until the finger exceeds the drag threshold', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ startTime: 0 });
      videoEngine.findClip.mockReturnValue(clip);

      component.onClipPointerDown(
        touchPointer({
          clientX: 100,
          currentTarget: {
            setPointerCapture: jest.fn(),
            releasePointerCapture: jest.fn(),
          },
        }),
        clip
      );
      component.onClipPointerMove(touchPointer({ clientX: 102 }));
      expect(videoEngine.moveClip).not.toHaveBeenCalled();

      component.onClipPointerMove(touchPointer({ clientX: 104 }));
      expect(videoEngine.moveClip).toHaveBeenCalledWith('clip-v', {
        startTime: 0.4,
      });
    });

    it('recovers from pointercancel (browser scroll steal) and clears the drag', async () => {
      const { component, videoEngine } = await createComponent();
      const clip = createVideoClip({ startTime: 0 });
      videoEngine.findClip.mockReturnValue(clip);

      component.onClipPointerDown(
        touchPointer({
          clientX: 100,
          currentTarget: {
            setPointerCapture: jest.fn(),
            releasePointerCapture: jest.fn(),
          },
        }),
        clip
      );
      component.onClipPointerMove(touchPointer({ clientX: 300 }));
      // Android Chrome fires pointercancel when it claims the gesture.
      component.onClipPointerUp(touchPointer({ clientX: 300 }));

      // A later move under the same id must not teleport the clip.
      component.onClipPointerMove(touchPointer({ clientX: 600 }));
      expect(videoEngine.moveClip).toHaveBeenCalledTimes(1);
    });

    it('ignores pointer moves for drags that were never started', async () => {
      const { component, videoEngine } = await createComponent();

      component.onClipPointerMove(touchPointer({ clientX: 500 }));
      component.onClipPointerUp(touchPointer({ clientX: 500 }));

      expect(videoEngine.moveClip).not.toHaveBeenCalled();
    });

    it('supresses the synthetic tap-seek that follows a completed clip drag', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);
      const clip = createVideoClip({ startTime: 0 });
      videoEngine.findClip.mockReturnValue(clip);
      const laneTarget = {
        getBoundingClientRect: () => ({ left: 100, width: 900, top: 0, height: 480 }),
      } as unknown as HTMLElement;

      component.onClipPointerDown(
        touchPointer({
          clientX: 100,
          currentTarget: {
            setPointerCapture: jest.fn(),
            releasePointerCapture: jest.fn(),
          },
        }),
        clip
      );
      component.onClipPointerMove(touchPointer({ clientX: 400 }));
      component.onClipPointerUp(touchPointer({ clientX: 400 }));
      const seeksAfterDrag = (videoEngine.seek as jest.Mock).mock.calls.length;

      // The browser's synthetic click after the drag must not re-seek.
      component.onTimelineClick({
        clientX: 400,
        currentTarget: laneTarget,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as unknown as MouseEvent);
      expect(videoEngine.seek as jest.Mock).toHaveBeenCalledTimes(seeksAfterDrag);

      // A genuine tap afterwards seeks normally again.
      component.onTimelineClick({
        clientX: 550,
        currentTarget: laneTarget,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as unknown as MouseEvent);
      expect(videoEngine.seek).toHaveBeenLastCalledWith(45);
    });

    it('does not suppress a plain tap before any drag happened', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);
      const laneTarget = {
        getBoundingClientRect: () => ({ left: 100, width: 900, top: 0, height: 480 }),
      } as unknown as HTMLElement;

      component.onTimelineClick({
        clientX: 550,
        currentTarget: laneTarget,
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
      } as unknown as MouseEvent);

      expect(videoEngine.seek).toHaveBeenCalledWith(45);
    });

    it('clears a stale suppression when a new drag starts', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);
      const laneTarget = {
        getBoundingClientRect: () => ({ left: 100, width: 900, top: 0, height: 480 }),
      } as unknown as HTMLElement;
      const clickEvent = (x: number) =>
        ({
          clientX: x,
          currentTarget: laneTarget,
          preventDefault: jest.fn(),
          stopPropagation: jest.fn(),
        } as unknown as MouseEvent);

      // Cancelled ruler gesture (pointercancel under a different id) leaves
      // no suppression; verify via a drag then a *new* gesture down.
      component.onRulerPointerDown(onRuler(100));
      component.onRulerPointerUp(onRuler(300));
      component.onRulerPointerDown(onRuler(100));

      component.onTimelineClick(clickEvent(550));
      // The down of the new gesture cleared the first drag's suppression.
      expect(videoEngine.seek).toHaveBeenCalledWith(45);
    });

    it('clamps finger scrubbing outside the ruler bounds', async () => {
      const { component, videoEngine } = await createComponent();
      videoEngine.duration.set(900);

      component.onRulerPointerDown(onRuler(100));
      component.onRulerPointerMove(onRuler(-50));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(0);

      component.onRulerPointerMove(onRuler(5000));
      expect(videoEngine.seek).toHaveBeenLastCalledWith(490);
    });
  });
  /**
   * Neural Assets and the Broadcast Kit.
   *
   * Both groups shipped controls that could not do anything: the Synthesize
   * tile called a generator that returned immediately because nothing on the
   * surface could set `imagePrompt`, and the viewer link could be copied by the
   * component but had no control (and no live status) in the console.
   */
  it('keeps streaming account and RTMP setup out of the Lab', () => {
    const template = readFileSync(
      join(__dirname, 'image-video-lab.component.html'),
      'utf8',
    );
    expect(template).toContain('routerLink="/settings/streaming"');
    expect(template).not.toContain('<app-streaming-accounts-panel');
    expect(template).toContain('Settings → Streaming');
  });

  describe('neural assets and broadcast kit', () => {
    const aiMock = () =>
      TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
        getAIResponse: jest.Mock;
      };

    const liveRecord = {
      id: 7,
      shareToken: 'tok-7',
      hostId: 'artist-1',
      hostDisplayName: 'Test Artist',
      platform: 'youtube' as const,
      gameId: null,
      lobbyId: null,
      payload: null,
      active: true,
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: null,
      viewerJoins: 0,
      shareUrl: 'https://smuve.example/live/tok-7',
    };

    it('says what is missing instead of silently ignoring Synthesize', async () => {
      const { component } = await createComponent();
      const ai = aiMock();
      ai.generateImage.mockClear();

      await component.generateImage();

      expect(ai.generateImage).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('DESCRIBE THE CONCEPT');
      expect(component.isGenerating()).toBe(false);
    });

    it('shows visible help for AI VFX presets and terse clip tools', async () => {
      const { component } = await createComponent();
      const preset = component.aiVfxPresetsForStyle()[0];
      component.showAiVfxPresetHint(preset);
      expect(component.aiVfxPresetHint()).toContain(`${preset.name}:`);
      component.selectAiVfxStyle(component.aiVfxStyles[0].id);
      expect(component.aiVfxPresetHint()).toBeNull();

      component.showClipToolHint('path');
      expect(component.clipToolHint()).toContain('DRAW PATH');
      component.showClipToolHint('whisper');
      expect(component.clipToolHint()).toContain('WHISPER CLIP');
    });

    it('loads the shelf recipe when the AI VFX provider replies with malformed JSON', async () => {
      const { component } = await createComponent();
      const ai = aiMock();
      ai.getAIResponse.mockResolvedValueOnce(
        '{"name":"Broken","passes":[{"id":"not-a-pass"}]'
      );
      component.aiVfxBrief.set('vhs tape glitch');

      await component.generateAiVfx();

      expect(component.aiVfxRecipe()?.origin).toBe('preset');
      expect(component.aiVfxRecipe()?.name).toBe('VHS Glitch');
      expect(component.aiVfxStatus()).toContain('PROVIDER OUT OF REACH');
      expect(component.aiVfxStatus()).toContain('"VHS GLITCH"');
      expect(component.aiVfxBusy()).toBe(false);
    });

    it('loads the shelf recipe when the AI VFX provider call rejects', async () => {
      const { component } = await createComponent();
      const ai = aiMock();
      ai.getAIResponse.mockRejectedValueOnce(
        new Error('Keep the artist request under 3000 characters')
      );

      await component.generateAiVfx();

      expect(component.aiVfxRecipe()?.origin).toBe('preset');
      expect(component.aiVfxRecipe()?.name).toBe('Neon Pulse');
      expect(component.aiVfxStatus()).toContain('AI DIRECTION FAILED');
      expect(component.aiVfxStatus()).toContain('"NEON PULSE"');
      expect(component.aiVfxBusy()).toBe(false);
    });

    const stageablePlan = () => ({
      title: 'Night Drive',
      logline: 'A headlight-lit cut.',
      editorial: [],
      origin: 'smuve' as const,
      shots: [
        {
          index: 1,
          title: 'Dashboard',
          description: 'Wide',
          size: 'wide' as const,
          bars: 2,
          startTime: 0,
          durationSeconds: 8,
          section: 'Feature',
        },
        {
          index: 2,
          title: 'Verse',
          description: 'Close',
          size: 'close' as const,
          bars: 2,
          startTime: 8,
          durationSeconds: 8,
          section: 'Hook',
        },
      ],
    });

    const visualsLane = (engine: any) =>
      (engine.tracks() as Array<{ id: string; clips: any[] }>).find(
        (track) => track.id === 't1'
      )!;

    it('marks a staged card as a storyboard frame, not footage', async () => {
      const { component } = await createComponent();

      expect(component.isShotCard({ source: 'ai', type: 'overlay', url: '' })).toBe(true);
      expect(component.isShotCard({ source: 'camera', type: 'video', url: 'blob:take' })).toBe(
        false
      );
      // An overlay that does have media is a real overlay, not a placeholder.
      expect(component.isShotCard({ source: 'ai', type: 'overlay', url: 'blob:overlay' })).toBe(
        false
      );
    });

    it('keeps footage already on the visuals lane when staging a plan', async () => {
      const { component, videoEngine: engine } = await createComponent();
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [
        {
          id: 'take-1',
          name: 'Hero take',
          url: 'blob:take',
          startTime: 0,
          duration: 12,
          offset: 0,
          trackId: 't1',
          type: 'video',
          source: 'camera',
        },
      ];
      (engine.addClip as jest.Mock).mockClear();
      (engine.removeClip as jest.Mock).mockClear();

      component.stageShotPlan();

      expect(engine.removeClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('1 EXISTING CLIP(S) KEPT');
      const placed = (engine.addClip as jest.Mock).mock.calls.map(
        ([, clip]: [string, { startTime: number }]) => clip
      );
      expect(placed).toHaveLength(2);
      // The cards follow the take instead of landing on top of it.
      expect(placed[0].startTime).toBeCloseTo(12);
      expect(placed[1].startTime).toBeCloseTo(20);
    });

    it('restages its own shot cards instead of stacking duplicates', async () => {
      const { component, videoEngine: engine } = await createComponent();
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [
        {
          id: 'card-1',
          name: '01 · Dashboard',
          url: '',
          startTime: 0,
          duration: 8,
          offset: 0,
          trackId: 't1',
          type: 'overlay',
          source: 'ai',
        },
      ];
      (engine.addClip as jest.Mock).mockClear();
      (engine.removeClip as jest.Mock).mockClear();

      component.stageShotPlan();

      expect(engine.removeClip).toHaveBeenCalledWith('card-1');
      expect(component.aiFeedback()).toContain('PREVIOUS CARD(S) RESTAGED');
    });

    it('opens on the project shot list and says it was restored', async () => {
      const { component, cinemaProjects } = await createComponent();
      cinemaProjects.open.mockResolvedValueOnce({
        ok: true,
        message: 'PROJECT OPENED: NIGHT DRIVE. Shot list restored.',
        directorShotPlan: {
          brief: 'Night drive',
          plan: {
            title: 'Night Drive',
            logline: 'A headlight-lit cut.',
            editorial: [],
            origin: 'smuve',
            shots: [
              {
                index: 1,
                title: 'Dashboard',
                description: 'Wide',
                size: 'wide',
                bars: 4,
                startTime: 0,
                durationSeconds: 8,
                section: 'Feature',
              },
            ],
          },
        },
      });

      await component.openProject('p1');

      expect(component.aiFeedback()).toContain('RESTORED');
      expect(component.director.plan()?.title).toBe('Night Drive');
    });

    it('drops Film Maker progress when another project is opened', async () => {
      const { component, videoEngine, cinemaProjects } = await createComponent();
      videoEngine.duration.set(250);
      jest.spyOn(component as any, 'runExportRange').mockResolvedValue(true);

      await component.queueExportRanges();
      const queued = component.exportSections().length;
      expect(queued).toBeGreaterThan(0);
      expect(component.queueCompleted()).toBe(queued);
      expect(component.queueTotal()).toBe(queued);

      cinemaProjects.open.mockResolvedValueOnce({
        ok: true,
        message: 'PROJECT OPENED: NIGHT DRIVE.',
      });
      await component.openProject('p1');

      expect(component.exportSections()).toEqual([]);
      expect(component.blockingExportSections()).toEqual([]);
      expect(component.queueCompleted()).toBe(0);
      expect(component.queueTotal()).toBe(0);
    });

    it('lists every planned shot with whether its card is on the lane', async () => {
      const { component, videoEngine: engine } = await createComponent();
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [
        {
          id: 'card-1',
          name: '01 · Dashboard',
          url: '',
          startTime: 0,
          duration: 8,
          offset: 0,
          trackId: 't1',
          type: 'overlay',
          source: 'ai',
        },
      ];

      const rows = component.plannedShotRows();

      expect(rows.map((row) => row.cardName)).toEqual(['01 · Dashboard', '02 · Verse']);
      expect(rows.map((row) => row.staged)).toEqual([true, false]);
    });

    it('reports no shot as staged when the lane holds no cards', async () => {
      const { component, videoEngine: engine } = await createComponent();
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [];

      expect(component.plannedShotRows().every((row) => !row.staged)).toBe(true);
    });

    it('does not count footage as a staged shot', async () => {
      const { component, videoEngine: engine } = await createComponent();
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [
        {
          id: 'take-1',
          name: '01 · Dashboard',
          url: 'blob:take',
          startTime: 0,
          duration: 8,
          offset: 0,
          trackId: 't1',
          type: 'video',
          source: 'camera',
        },
      ];

      expect(component.plannedShotRows().every((row) => !row.staged)).toBe(true);
    });

    it('clears its own cards without touching footage on the lane', async () => {
      const { component, videoEngine: engine } = await createComponent();
      visualsLane(engine).clips = [
        {
          id: 'take-1',
          name: 'Hero take',
          url: 'blob:take',
          startTime: 0,
          duration: 12,
          offset: 0,
          trackId: 't1',
          type: 'video',
          source: 'camera',
        },
        {
          id: 'card-1',
          name: '01 · Dashboard',
          url: '',
          startTime: 12,
          duration: 8,
          offset: 0,
          trackId: 't1',
          type: 'overlay',
          source: 'ai',
        },
      ];
      (engine.removeClip as jest.Mock).mockClear();

      component.clearShotCards();

      expect(engine.removeClip).toHaveBeenCalledTimes(1);
      expect(engine.removeClip).toHaveBeenCalledWith('card-1');
      expect(component.aiFeedback()).toContain('1 CLIP(S) OF FOOTAGE KEPT');
    });

    it('says there is nothing to clear instead of silently doing nothing', async () => {
      const { component, videoEngine: engine } = await createComponent();
      visualsLane(engine).clips = [];
      (engine.removeClip as jest.Mock).mockClear();

      component.clearShotCards();

      expect(engine.removeClip).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('NO SHOT CARDS');
    });

    it('still names the model that answered in a restored shot list', async () => {
      const { component } = await createComponent();
      component.director.restoreShotPlan({
        brief: 'Night drive',
        plan: {
          title: 'Night Drive',
          logline: 'A headlight-lit cut.',
          editorial: [],
          origin: 'smuve',
          call: { model: 'gemini-2.5-flash', attempts: 2, latencyMs: 1400 },
          shots: [
            {
              index: 1,
              title: 'Dashboard',
              description: 'Wide',
              size: 'wide',
              bars: 4,
              startTime: 0,
              durationSeconds: 8,
              section: 'Feature',
            },
          ],
        },
      });

      expect(component.planAttribution()).toBe(
        'AI DIRECTED · gemini-2.5-flash · 1.4s · 2 TRIES'
      );
    });

    it('clears a restored plan and the record the next save carries', async () => {
      const { component } = await createComponent();
      component.director.restoreShotPlan({
        brief: 'Night drive',
        plan: {
          title: 'Night Drive',
          logline: 'A headlight-lit cut.',
          editorial: [],
          origin: 'local',
          shots: [
            {
              index: 1,
              title: 'Dashboard',
              description: 'Wide',
              size: 'wide',
              bars: 4,
              startTime: 0,
              durationSeconds: 8,
              section: 'Feature',
            },
          ],
        },
      });

      component.clearShotPlan();

      expect(component.director.plan()).toBeNull();
      expect(component.director.shotPlanRecord()).toBeNull();
      expect(component.aiFeedback()).toContain('CLEARED');
    });

    it('keeps the prompt a failed synthesize sent so it can be reshoot', async () => {
      const { component } = await createComponent();
      const ai = aiMock();
      ai.generateImage.mockClear();
      ai.generateImage.mockRejectedValueOnce(new Error('The AI provider timed out.'));
      component.imagePrompt.set('a rain-slick street at 3am');

      await component.generateImage();

      expect(component.failedImagePrompt()).toContain('a rain-slick street at 3am');
      expect(component.aiFeedback()).toContain('TIMED OUT');
      expect(component.isGenerating()).toBe(false);
    });

    it('reshoots the failed prompt as-is after the field has changed', async () => {
      const { component } = await createComponent();
      const ai = aiMock();
      ai.generateImage.mockClear();
      ai.generateImage.mockRejectedValueOnce(new Error('provider down'));
      component.imagePrompt.set('the frame that failed');
      await component.generateImage();
      const failed = component.failedImagePrompt();
      expect(failed).toBeTruthy();

      component.imagePrompt.set('a different idea typed afterwards');
      ai.generateImage.mockResolvedValueOnce('data:image/png;base64,AAAA');
      await component.retryConceptImage();

      expect(ai.generateImage).toHaveBeenLastCalledWith(failed);
      expect(component.imagePrompt()).toBe('a different idea typed afterwards');
      expect(component.failedImagePrompt()).toBeNull();
    });

    it('sends the staged prompt and lands the frame on the overlay lane', async () => {
      const { component, videoEngine } = await createComponent();
      const ai = aiMock();
      ai.generateImage.mockResolvedValue('https://cdn.example/frame.png');
      videoEngine.addClip.mockClear();

      component.applyTemplate(component.templates[0].prompt);
      expect(component.imagePrompt()).toBe(component.templates[0].prompt);

      await component.generateImage();

      expect(ai.generateImage).toHaveBeenCalledWith(
        expect.stringContaining(component.templates[0].prompt)
      );
      expect(videoEngine.addClip).toHaveBeenCalledWith(
        't2',
        expect.objectContaining({
          type: 'image',
          source: 'ai',
          url: 'https://cdn.example/frame.png',
        })
      );
      expect(component.generatedImageUrl()).toBe('https://cdn.example/frame.png');
    });

    it('ignores a second Synthesize while the first is still running', async () => {
      const { component } = await createComponent();
      const ai = aiMock();
      let finish!: (url: string) => void;
      ai.generateImage.mockImplementation(
        () => new Promise<string>((resolve) => (finish = resolve))
      );

      component.imagePrompt.set('rain-slicked alley at night');
      const first = component.generateImage();
      await component.generateImage();

      expect(ai.generateImage).toHaveBeenCalledTimes(1);

      finish('https://cdn.example/one.png');
      await first;
      expect(component.isGenerating()).toBe(false);
    });

    it('explains that there is no viewer link before going live', async () => {
      const { component } = await createComponent();
      component.liveStream.currentStream.set(null);

      await component.copyShareUrl();

      expect(component.aiFeedback()).toContain('NO VIEWER LINK');
    });

    it('mirrors the issued stream and copies its viewer link', async () => {
      const { component } = await createComponent();
      component.liveStream.currentStream.set(liveRecord);
      const copy = jest
        .spyOn(component.liveStream, 'copyShareUrl')
        .mockResolvedValue(true);

      // The console renders the status line from this computed value.
      expect(component.broadcastStream()?.shareUrl).toBe(liveRecord.shareUrl);

      await component.copyShareUrl();

      expect(copy).toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('VIEWER LINK COPIED');
      copy.mockRestore();
    });

    it('sends every selected destination in one Go Live request', async () => {
      const { component } = await createComponent();
      const golive = jest
        .spyOn(component.liveStream, 'golive')
        .mockResolvedValue(null);

      component.toggleLiveDestination('kick');
      component.toggleLiveDestination('facebook');
      await component.goLive();

      expect(golive).toHaveBeenCalledTimes(1);
      expect(golive).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: 'smuve',
          destinations: ['smuve', 'kick', 'facebook'],
        })
      );
      golive.mockRestore();
    });

    it('refuses a second broadcast while one is already on air', async () => {
      const { component } = await createComponent();
      component.liveStream.currentStream.set(liveRecord);
      const golive = jest.spyOn(component.liveStream, 'golive');

      await component.goLive();

      expect(golive).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('ALREADY ON AIR');
      golive.mockRestore();
    });

    it('asks the director about the frame on the monitor', async () => {
      const { component } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        analyzeFrame: jest.Mock;
      };
      const canvas = component.previewCanvas.nativeElement;
      canvas.width = 1920;
      canvas.toDataURL = () => 'data:image/jpeg;base64,GRAB';
      component.frameAnalysisQuestion.set('What is wrong with this frame?');

      await component.analyzeCurrentFrame();

      expect(ai.analyzeFrame).toHaveBeenCalledWith(
        'data:image/jpeg;base64,GRAB',
        'What is wrong with this frame?'
      );
      expect(component.lastFrameThumb()).toBe('data:image/jpeg;base64,GRAB');
      expect(component.frameAnalysis()).toBe('Tighten the frame on the face.');
      expect(component.isAnalyzingFrame()).toBe(false);
    });

    it('declines to describe a frame that is not on the monitor yet', async () => {
      const { component } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        analyzeFrame: jest.Mock;
      };
      component.previewCanvas.nativeElement.width = 0;

      await component.analyzeCurrentFrame();

      expect(ai.analyzeFrame).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('NO FRAME');
    });

    it('enhances a Photo Studio photo and places it on the overlay lane', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        enhancePhoto: jest.Mock;
      };
      component.photoSource.set('data:image/png;base64,PHOTO');

      await component.enhancePhoto();

      expect(ai.enhancePhoto).toHaveBeenCalledWith('data:image/png;base64,PHOTO', 2);
      expect(component.enhancedPhotoUrl()).toBe('https://cdn.example.test/enhanced.png');
      expect(component.aiFeedback()).toContain('ENHANCED');

      component.placePhoto('https://cdn.example.test/enhanced.png', 'Enhanced Photo');
      const calls = (engine.addClip as jest.Mock).mock.calls;
      const placed = calls[calls.length - 1];
      expect(placed[0]).toBe('t2');
      expect(placed[1]).toMatchObject({
        name: 'Enhanced Photo',
        url: 'https://cdn.example.test/enhanced.png',
        type: 'image',
        source: 'ai',
      });
    });

    it('cuts a Photo Studio photo out with the AI background removal', async () => {
      const { component } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        cutoutPhoto: jest.Mock;
      };
      component.photoSource.set('data:image/png;base64,PHOTO');

      await component.cutoutPhoto();

      expect(ai.cutoutPhoto).toHaveBeenCalledWith('data:image/png;base64,PHOTO');
      expect(component.cutoutPhotoUrl()).toBe('https://cdn.example.test/cutout.png');
      expect(component.aiFeedback()).toContain('CUTOUT READY');
    });

    it('styles a planned shot and cuts the still to the lane', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [];
      (engine.addClip as jest.Mock).mockClear();

      await component.generateShotConcept(component.director.plan()!.shots[0]);

      expect(component.director.plan()?.shots[0].conceptImageUrl).toBe(
        'https://cdn.example.test/still.png'
      );
      expect(component.aiFeedback()).toContain('CONCEPT STYLED');
      const placements = (engine.addClip as jest.Mock).mock.calls;
      expect(placements).toHaveLength(1);
      expect(placements[0][0]).toBe('t1');
      expect(placements[0][1]).toMatchObject({
        url: 'https://cdn.example.test/still.png',
        type: 'image',
        startTime: 0,
        duration: 8,
      });
    });

    it('retires the shot card when the still lands', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [
        {
          id: 'card-1',
          name: '01 · Dashboard',
          url: '',
          startTime: 0,
          duration: 8,
          offset: 0,
          trackId: 't1',
          type: 'overlay',
          source: 'ai',
        },
      ];
      (engine.removeClip as jest.Mock).mockClear();
      (engine.addClip as jest.Mock).mockClear();

      await component.generateShotConcept(component.director.plan()!.shots[0]);

      expect(engine.removeClip).toHaveBeenCalledWith('card-1');
      const placement = (engine.addClip as jest.Mock).mock.calls[0]?.[1];
      expect(placement.url).toBe('https://cdn.example.test/still.png');
    });

    it('animates a styled shot and cuts the video to the lane', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateShotVideo: jest.Mock;
      };
      ai.generateShotVideo.mockResolvedValue({
        url: 'https://cdn.example.test/shot.mp4',
        duration: 5,
      });
      const plan = stageablePlan();
      plan.shots[0] = {
        ...plan.shots[0],
        conceptImageUrl: 'https://cdn.example.test/still.png',
      };
      component.director.plan.set(plan);
      visualsLane(engine).clips = [];
      (engine.addClip as jest.Mock).mockClear();

      await component.animateShot(plan.shots[0]);

      expect(ai.generateShotVideo).toHaveBeenCalledWith(
        'https://cdn.example.test/still.png',
        expect.stringContaining('Dashboard'),
        8
      );
      expect(component.director.plan()?.shots[0].videoUrl).toBe(
        'https://cdn.example.test/shot.mp4'
      );
      expect(component.aiFeedback()).toContain('ANIMATED');
      const placement = (engine.addClip as jest.Mock).mock.calls[0]?.[1];
      expect(placement).toMatchObject({
        type: 'video',
        url: 'https://cdn.example.test/shot.mp4',
        startTime: 0,
        duration: 5,
      });
    });

    it('explains that a shot must be styled before it can move', async () => {
      const { component } = await createComponent();
      component.director.plan.set(stageablePlan());

      await component.animateShot(stageablePlan().shots[0]);

      expect(component.aiFeedback()).toContain('STYLE THE SHOT FIRST');
    });

    it('frames concept stills through the active camera angle', async () => {
      const { component } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      component.director.plan.set(stageablePlan());

      await component.generateShotConcept(component.director.plan()!.shots[0]);

      expect(ai.generateImage).toHaveBeenCalledWith(
        expect.stringContaining('Camera angle: Front')
      );
    });

    it('renders a talking head from the still and the overlay bed', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        lipSync: jest.Mock;
      };
      ai.lipSync.mockResolvedValue({
        url: 'https://cdn.example.test/talking-head.mp4',
        duration: 8,
      });
      component.photoSource.set('data:image/png;base64,STILL');
      const channel = new Float32Array(16_000 * 8).fill(0.25);
      (engine.audioOverlay as any).set({
        name: 'bed.wav',
        url: 'blob:bed',
        duration: 8,
        buffer: {
          sampleRate: 16_000,
          duration: 8,
          length: channel.length,
          getChannelData: () => channel,
        },
      });
      visualsLane(engine).clips = [];
      (engine.addClip as jest.Mock).mockClear();

      await component.generateTalkingHead();

      expect(ai.lipSync).toHaveBeenCalledWith(
        'data:image/png;base64,STILL',
        expect.stringMatching(/^data:audio\/wav;base64,/),
        8
      );
      const placed = (engine.addClip as jest.Mock).mock.calls[0]?.[1];
      expect(placed).toMatchObject({
        name: 'Talking Head',
        url: 'https://cdn.example.test/talking-head.mp4',
        startTime: 0,
        duration: 8,
        type: 'video',
      });
      expect(component.aiFeedback()).toContain('TALKING HEAD RENDERED');
    });

    it('explains that a talking head needs a face first', async () => {
      const { component } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        lipSync: jest.Mock;
      };

      await component.generateTalkingHead();

      expect(ai.lipSync).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('LOAD A STILL FIRST');
    });

    it('starts the journey at the audio bed', async () => {
      const { component } = await createComponent();

      const journey = component.coachJourney();

      expect(journey[0]).toMatchObject({ id: 'audio', state: 'active' });
      expect(journey).toHaveLength(6);
    });

    it('moves the journey marker as steps land', async () => {
      const { component, videoEngine: engine } = await createComponent();
      engine.audioOverlay.set({
        name: 'bed.wav',
        url: 'blob:bed',
        duration: 12,
      });
      component.director.plan.set(stageablePlan());

      const journey = component.coachJourney();

      expect(journey[0].state).toBe('done');
      expect(journey[1].state).toBe('done');
      expect(journey.find((step) => step.state === 'active')?.id).toBe('stage');
    });

    it('asks the coach with the verified console state', async () => {
      const { component, coach, videoEngine: engine } = await createComponent();
      engine.audioOverlay.set({
        name: 'bed.wav',
        url: 'blob:bed',
        duration: 12,
      });
      const plan = stageablePlan();
      plan.shots[0] = {
        ...plan.shots[0],
        conceptImageUrl: 'https://cdn.example.test/still.png',
      };
      component.director.plan.set(plan);
      visualsLane(engine).clips = [
        {
          id: 'card-1',
          name: '01 · Dashboard',
          url: '',
          startTime: 0,
          duration: 8,
          offset: 0,
          trackId: 't1',
          type: 'overlay',
          source: 'ai',
        },
        {
          id: 'take-1',
          name: 'Hero take',
          url: 'blob:take',
          startTime: 0,
          duration: 12,
          offset: 0,
          trackId: 't1',
          type: 'video',
          source: 'camera',
        },
      ];

      await component.askCoach();

      expect(coach.coach).toHaveBeenCalledWith(
        expect.objectContaining({
          hasPlan: true,
          planTitle: 'Night Drive',
          shotCount: 2,
          stagedShots: 1,
          styledShots: 1,
          animatedShots: 0,
          hasOverlay: true,
          overlayName: 'bed.wav',
          overlayDurationSeconds: 12,
          laneClipCount: 1,
          hasTalkingHead: false,
        }),
      );
      expect(component.coachReport()?.headline).toBe('Style the shots');
      expect(component.aiFeedback()).toContain('COACHED');
    });

    it('reads its coaching aloud', async () => {
      const { component, speechSynthesis } = await createComponent();
      component.coachReport.set({
        headline: 'Export it',
        narration: 'Every step is done.',
        nextAction: 'Export the cut.',
        steps: [],
      });

      component.hearCoach();

      expect(speechSynthesis.speak).toHaveBeenCalledWith(
        'Export it. Every step is done. Next move: Export the cut.',
      );
      expect(component.aiFeedback()).toContain('COACHING READ ALOUD');
    });

    /** The autopilot's preconditions: the bed, and a buffer to perform it. */
    const withBed = (engine: any, duration = 8) => {
      const channel = new Float32Array(16_000 * duration).fill(0.25);
      engine.audioOverlay.set({
        name: 'bed.wav',
        url: 'blob:bed',
        duration,
        buffer: {
          sampleRate: 16_000,
          duration,
          length: channel.length,
          getChannelData: () => channel,
        },
      });
    };

    it('auto-directs the whole video as one job and lets the coach grade it', async () => {
      const { component, coach, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
        generateShotVideo: jest.Mock;
        lipSync: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      ai.generateShotVideo.mockResolvedValue({
        url: 'https://cdn.example.test/shot.mp4',
        duration: 5,
      });
      ai.lipSync.mockResolvedValue({
        url: 'https://cdn.example.test/talking-head.mp4',
        duration: 8,
      });
      withBed(engine);
      component.photoSource.set('data:image/png;base64,STILL');
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [];

      await component.autoDirect();

      expect(ai.generateImage).toHaveBeenCalledTimes(2);
      expect(ai.generateShotVideo).toHaveBeenCalledTimes(2);
      expect(ai.lipSync).toHaveBeenCalledTimes(1);
      const placements = (engine.addClip as jest.Mock).mock.calls.map(
        ([, clip]: [string, Record<string, unknown>]) => clip,
      );
      const media = placements.filter((clip) => clip.url !== '');
      expect(media.some((clip) => clip.name === 'Talking Head')).toBe(true);
      expect(coach.coach).toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('AUTO-DIRECT COMPLETE');
      expect(component.aiFeedback()).toContain('2 SHOTS STYLED, 2 ANIMATED');
      expect(component.aiFeedback()).toContain('TALKING HEAD CUT');
      expect(component.autoDirectProgress()).toBeNull();
    });

    it('asks for the audio bed before flying the autopilot', async () => {
      const { component } = await createComponent();

      await component.autoDirect();

      expect(component.aiFeedback()).toContain('AUDIO BED FIRST');
      expect(component.autoDirectProgress()).toBeNull();
    });

    it('writes the plan itself when none exists', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
        generateShotVideo: jest.Mock;
        getAIResponse: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      ai.generateShotVideo.mockResolvedValue({
        url: 'https://cdn.example.test/shot.mp4',
        duration: 5,
      });
      withBed(engine);
      // The director restores its plan from localStorage between tests;
      // force the plan-less state the autopilot should have to repair.
      component.director.plan.set(null);

      await component.autoDirect();

      expect(ai.getAIResponse).toHaveBeenCalled();
      expect(component.director.plan()?.title).toBe('Auto Video');
      expect(ai.generateImage).toHaveBeenCalledTimes(1);
      expect(ai.generateShotVideo).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain('AUTO-DIRECT COMPLETE');
    });

    it('resumes past shots that already landed', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
        generateShotVideo: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      ai.generateShotVideo.mockResolvedValue({
        url: 'https://cdn.example.test/shot.mp4',
        duration: 5,
      });
      withBed(engine);
      const plan = stageablePlan();
      plan.shots[0] = {
        ...plan.shots[0],
        conceptImageUrl: 'https://cdn.example.test/still.png',
        videoUrl: 'https://cdn.example.test/shot.mp4',
      };
      component.director.plan.set(plan);
      visualsLane(engine).clips = [];

      await component.autoDirect();

      expect(ai.generateImage).toHaveBeenCalledTimes(1);
      expect(ai.generateShotVideo).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain('2 SHOTS STYLED, 2 ANIMATED');
    });

    it('continues past a failed render and reports the count', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
        generateShotVideo: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      ai.generateShotVideo
        .mockRejectedValueOnce(new Error('provider said no'))
        .mockResolvedValue({
          url: 'https://cdn.example.test/shot.mp4',
          duration: 5,
        });
      withBed(engine);
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [];

      await component.autoDirect();

      expect(ai.generateImage).toHaveBeenCalledTimes(2);
      expect(component.aiFeedback()).toContain('1 FAILED');
      expect(component.aiFeedback()).toContain('1 ANIMATED');
      expect(component.autoDirectProgress()).toBeNull();
    });

    it('refreshes the AI budget after spending it', async () => {
      const { component } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        enhancePhoto: jest.Mock;
        getQuota: jest.Mock;
      };
      ai.enhancePhoto.mockResolvedValue('https://cdn.example.test/enhanced.png');
      component.photoSource.set('data:image/png;base64,PHOTO');

      await component.enhancePhoto();

      expect(ai.getQuota).toHaveBeenCalled();
      expect(component.aiQuota()?.image.used).toBe(3);
      expect(component.aiQuota()?.video.remaining).toBe(19);
    });

    it('hides an unreadable budget instead of guessing it', async () => {
      const { component } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        getQuota: jest.Mock;
      };
      ai.getQuota.mockRejectedValue(new Error('ledger down'));
      component.aiQuota.set({
        image: { used: 1, limit: 100, remaining: 99, resetsAt: null },
        video: { used: 0, limit: 20, remaining: 20, resetsAt: null },
      });

      await component.refreshQuota();

      expect(component.aiQuota()).toBeNull();
    });

    it('pauses between shots when cancelled', async () => {
      const { component, videoEngine: engine } = await createComponent();
      const ai = TestBed.inject(AiService) as unknown as {
        generateImage: jest.Mock;
        generateShotVideo: jest.Mock;
      };
      ai.generateImage.mockResolvedValue('https://cdn.example.test/still.png');
      // Cancel lands while the first shot's video is queued: the honest
      // granularity is the shot boundary, so shot 2 never renders.
      ai.generateShotVideo.mockImplementation(() => {
        component.cancelAutoDirect();
        return Promise.resolve({
          url: 'https://cdn.example.test/shot.mp4',
          duration: 5,
        });
      });
      withBed(engine);
      component.director.plan.set(stageablePlan());
      visualsLane(engine).clips = [];

      await component.autoDirect();

      expect(ai.generateImage).toHaveBeenCalledTimes(1);
      expect(ai.generateShotVideo).toHaveBeenCalledTimes(1);
      expect(component.aiFeedback()).toContain('AUTO-DIRECT PAUSED');
      expect(component.autoDirectProgress()).toBeNull();
    });
  });

  describe('broadcast preview lifecycle', () => {
    it('starts one capture across repeat PREVIEW clicks', async () => {
      const { component, fixture } = await createComponent();
      const social = TestBed.inject(SocialNetworkingService);
      let resolvePreview: (value: boolean) => void = () => undefined;
      const start = jest.spyOn(social, 'startPreview').mockImplementation(() => {
        social.previewStarting.set(true);
        return new Promise<boolean>((resolve) => {
          resolvePreview = resolve;
        });
      });
      const stop = jest.spyOn(social, 'stopPreview');

      const first = component.startBroadcastPreview();
      const second = component.startBroadcastPreview();

      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();

      resolvePreview(true);
      social.previewStarting.set(false);
      social.previewActive.set(true);
      await first;
      await second;
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      fixture.destroy();
    });

    it('does not stop an immediately-started preview on the second click', async () => {
      const { component, fixture } = await createComponent();
      const social = TestBed.inject(SocialNetworkingService);
      const start = jest.spyOn(social, 'startPreview').mockImplementation(() => {
        social.previewActive.set(true);
        social.previewStarting.set(false);
        return Promise.resolve(true);
      });
      const stop = jest.spyOn(social, 'stopPreview');

      await Promise.all([
        component.startBroadcastPreview(),
        component.startBroadcastPreview(),
      ]);

      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      expect(component.aiFeedback()).toContain('PREVIEW LIVE');
      fixture.destroy();
    });

    it('dispatches a real DOM double-click to the mounted PREVIEW control', async () => {
      const { fixture } = await createComponent();
      const social = TestBed.inject(SocialNetworkingService);
      let resolvePreview: (value: boolean) => void = () => undefined;
      jest.spyOn(social, 'startPreview').mockImplementation(() => {
        social.previewStarting.set(true);
        return new Promise<boolean>((resolve) => {
          resolvePreview = resolve;
        });
      });
      const stop = jest.spyOn(social, 'stopPreview');
      fixture.detectChanges();
      const buttons = Array.from(
        fixture.nativeElement.querySelectorAll('button'),
      ) as HTMLButtonElement[];
      const start = buttons.find((button) =>
        button.textContent?.includes('START PREVIEW'),
      );
      const stopButton = buttons.find((button) =>
        button.textContent?.includes('STOP PREVIEW'),
      );
      expect(start).toBeTruthy();
      expect(stopButton).toBeTruthy();
      expect(stopButton!.disabled).toBe(true);
      expect(start!.parentElement).toBe(stopButton!.parentElement);
      expect(
        Array.from(start!.parentElement!.querySelectorAll('button')).indexOf(
          start!,
        ),
      ).toBeLessThan(
        Array.from(
          stopButton!.parentElement!.querySelectorAll('button'),
        ).indexOf(stopButton!),
      );

      start!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      start!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      fixture.detectChanges();

      expect(social.startPreview).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      expect(stopButton!.isConnected).toBe(true);

      resolvePreview(true);
      await Promise.resolve();
      fixture.destroy();
    });

    it('reports a deliberate pending cancel without a failure message', async () => {
      const { component, fixture } = await createComponent();
      const social = TestBed.inject(SocialNetworkingService);
      let resolvePreview: (value: boolean) => void = () => undefined;
      jest.spyOn(social, 'startPreview').mockImplementation(() => {
        social.previewStarting.set(true);
        return new Promise<boolean>((resolve) => {
          resolvePreview = resolve;
        });
      });
      jest.spyOn(social, 'stopPreview').mockImplementation(() => {
        social.previewStarting.set(false);
        social.previewActive.set(false);
        social.previewCancelled.set(true);
      });

      const pending = component.startBroadcastPreview();
      component.stopBroadcastPreview();

      expect(component.aiFeedback()).toContain('PREVIEW CANCELLED');

      resolvePreview(false);
      await pending;

      expect(component.aiFeedback()).not.toContain('COULD NOT START');
      fixture.destroy();
    });

    it('releases a pending preview when the Lab is left', async () => {
      const { fixture } = await createComponent();
      const social = TestBed.inject(SocialNetworkingService);
      social.previewStarting.set(true);
      const stop = jest.spyOn(social, 'stopPreview');

      fixture.destroy();

      expect(stop).toHaveBeenCalled();
    });
  });

  describe('host capture warning', () => {
    const liveRow = {
      id: 3,
      shareToken: 'tok_lab',
      hostId: '1',
      hostDisplayName: 'NOVA',
      platform: 'smuve' as const,
      gameId: null,
      lobbyId: null,
      payload: null,
      active: true,
      startedAt: new Date().toISOString(),
      endedAt: null,
      viewerJoins: 0,
      shareUrl: 'https://x',
    };

    it('warns on air when capture produced no video', async () => {
      const { component, fixture } = await createComponent();
      const social = TestBed.inject(SocialNetworkingService);
      component.liveStream.currentStream.set(liveRow);

      // On air with no local media: the room exists but has nothing to send.
      expect(component.hostFeedMissing()).toBe(true);

      social.localStream.set({
        getVideoTracks: () => [{ readyState: 'live' }],
      } as unknown as MediaStream);
      expect(component.hostFeedMissing()).toBe(false);

      social.localStream.set(null);
      component.liveStream.currentStream.set(null);
      expect(component.hostFeedMissing()).toBe(false);
      fixture.destroy();
    });

    it('retries capture from the warning', async () => {
      const { component, fixture } = await createComponent();
      const retry = jest
        .spyOn(component.liveVideo, 'retryHostFeed')
        .mockResolvedValue(true);

      await component.retryHostCapture();

      expect(retry).toHaveBeenCalled();
      fixture.destroy();
    });
  });

});
