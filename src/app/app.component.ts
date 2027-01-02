import { Component, inject, effect, signal, HostListener, computed, DestroyRef, Injector, ViewChild, ElementRef, afterNextRender } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule, Location } from '@angular/common';
import {
  RouterLink,
  RouterOutlet,
  Router,
  NavigationEnd,
} from '@angular/router';
import { trigger, transition, style, animate, query } from '@angular/animations';
import { filter } from 'rxjs/operators';
import { SwUpdate, VersionReadyEvent } from '@angular/service-worker';

import { AuthService } from './services/auth.service';
import { UIService } from './services/ui.service';
import { ChatbotComponent } from './components/chatbot/chatbot.component';
import { NotificationToastComponent } from './components/notification-toast/notification-toast.component';
import { SmuveAdvisorComponent } from './components/smuve-advisor/smuve-advisor.component';
import { SmuveTvPersistentPlayerComponent } from './components/smuve-tv-persistent-player/smuve-tv-persistent-player.component';
import { NotificationService } from './services/notification.service';
import { SessionSafetyService } from './services/session-safety.service';
import { MainViewMode } from './services/user-context.service';
import {
  DatabaseService,
  PROFILE_SYNC_ENDPOINT,
} from './services/database.service';
import { AutoSaveStatusService } from './services/auto-save-status.service';
import { CommandPaletteComponent } from './components/command-palette/command-palette.component';
import { ArtistLifecycleCommandIntegrationService } from './services/artist-lifecycle-command-integration.service';
import { ArtistLifecycleService } from './services/artist-lifecycle.service';
import {
  NextBestMoveQueueItem,
  NextBestMoveQueueService,
} from './services/next-best-move-queue.service';
import { CommandPaletteService } from './services/command-palette.service';
import { StudioSurfaceCommandsService } from './studio/studio-surface-commands.service';
import { UserProfileService } from './services/user-profile.service';
import { OfflineSyncService } from './services/offline-sync.service';
import { InteractionDialogComponent } from './components/interaction-dialog/interaction-dialog.component';
import { InteractionDialogService } from './services/interaction-dialog.service';
import { ChallengeInboxService } from './services/challenge-inbox.service';
import { LoggingService } from './services/logging.service';
import { ViewConfig } from './services/workspace-registry';
import { SessionContinuityService } from './services/session-continuity.service';
import { LocalSchemaService } from './services/local-schema.service';

/** What the tablet resume chip can show on one 62px row. */
const RESUME_SHORT_MAX = 9;

/** Words that qualify a surface without naming it: "intel lab" -> "Intel". */
const SURFACE_QUALIFIERS = new Set([
  'arena',
  'base',
  'browse',
  'center',
  'centre',
  'editor',
  'hub',
  'lab',
  'machine',
  'pipeline',
  'rack',
  'roll',
  'studio',
  'suite',
  'tour',
  'view',
  'wizard',
]);

const RESUME_ACRONYMS = new Set(['dj', 'ai']);

/** Surfaces whose own name is longer than the chip allows. */
const SHORT_SURFACE_NAMES: Record<string, string> = {
  arrangement: 'Arrange',
  masterclass: 'Class',
  networking: 'Network',
  onboarding: 'Tour',
  performance: 'Show',
  songwriting: 'Songs',
  synthesizer: 'Synth',
};
import { LocalBackupService } from './services/local-backup.service';
import {
  GUEST_AI_LOCK_NOTICE,
  isGuestRouteAllowed,
} from './services/guest-access';
import { masterclassRouteTarget } from './studio/studio-guide/masterclass-route-guide';

/**
 * Route paths that render the Studio workspace itself (see `app.routes.ts`).
 * `studio-classic` is an alias of `studio` for legacy links, so both live in
 * the full-page tier — otherwise the alias renders inside the Hub frame and
 * loses a phone's height to chrome it duplicates.
 */
const STUDIO_ROUTE_PATHS = new Set(['studio', 'studio-classic']);

/** The Lab and its legacy aliases share one enter animation rule. */
const LAB_ROUTE_PATHS = [
  'image-video-lab',
  'image-editor',
  'video-editor',
] as const;
const LAB_ROUTE_ENTER = LAB_ROUTE_PATHS.map((path) => `* => ${path}`).join(
  ', '
);

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
  prompt(): Promise<void>;
}

interface NavigationGroup {
  category: ViewConfig['category'];
  label: string;
  description: string;
  items: ViewConfig[];
}

/** The dock has seven tabs; full navigation labels truncate on tablets. */
const MOBILE_NAV_SHORT_LABELS: Record<string, string> = {
  'Label Hub': 'Hub',
  'Adaptive Profile': 'Adaptive',
  'Artist Coach': 'Coach',
  'Intel Lab': 'Intel',
};

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    RouterOutlet,
    RouterLink,
    ChatbotComponent,
    NotificationToastComponent,
    SmuveAdvisorComponent,
    SmuveTvPersistentPlayerComponent,
    CommandPaletteComponent,
    InteractionDialogComponent,
  ],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css'],
  animations: [
    trigger('routeAnim', [
      /*
        The Lab opens a fixed resume gate while a saved project loads. A route
        enter transform makes the entering host the containing block for fixed
        children, so the gate centred on the tall page instead of the viewport
        for the first 320ms. Fade the Lab in without a transform; other routes
        keep the slide.
      */
      transition(LAB_ROUTE_ENTER, [
          query(
            ':enter',
            [
              style({ opacity: 0 }),
              animate(
                '320ms cubic-bezier(0.22, 1, 0.36, 1)',
                style({ opacity: 1 })
              ),
            ],
            { optional: true }
          ),
        ]
      ),
      transition('* <=> *', [
        query(
          ':enter',
          [
            style({ opacity: 0, transform: 'translateY(12px)' }),
            animate(
              '320ms cubic-bezier(0.22, 1, 0.36, 1)',
              style({ opacity: 1, transform: 'translateY(0)' })
            ),
          ],
          { optional: true }
        ),
      ]),
    ]),
  ],
})
export class AppComponent {
  authService = inject(AuthService);
  uiService = inject(UIService);
  notificationService = inject(NotificationService);
  private readonly sessionSafety = inject(SessionSafetyService);
  databaseService = inject(DatabaseService);
  autoSaveStatus = inject(AutoSaveStatusService);
  commandPalette = inject(CommandPaletteService);
  /** Registers one palette action per studio surface; injecting it is the point. */
  private readonly surfaceCommands = inject(StudioSurfaceCommandsService);
  // Publishes the pathway's next move and blocked phases into the palette.
  private lifecycleCommands = inject(ArtistLifecycleCommandIntegrationService);
  private lifecycleService = inject(ArtistLifecycleService);
  private moveQueueService = inject(NextBestMoveQueueService);
  profileService = inject(UserProfileService);
  offlineSync = inject(OfflineSyncService);
  location = inject(Location);
  private injector = inject(Injector);
  private logger = inject(LoggingService);
  dialog = inject(InteractionDialogService);
  inboxService = inject(ChallengeInboxService);
  swUpdate = inject(SwUpdate, { optional: true });
  router = inject(Router);
  destroyRef = inject(DestroyRef);
  continuity = inject(SessionContinuityService);
  /** Previous route, offered as a "back to where you were" shortcut. */
  resumeTarget = signal<string | null>(null);

  private lastRoute: string | null = null;
  /**
   * The auth doors are not surfaces an artist returns to: their URLs carry a
   * `returnUrl` query that reads as gibberish in a one-line chip.
   */
  private static readonly NON_RESUMABLE =
    /^\/(login|signup|register|guest-access|forgot-password|reset-password)(\/|\?|$)/;
  localSchema = inject(LocalSchemaService);
  localBackup = inject(LocalBackupService);

  isSidebarOpen = signal(true);
  isFullPageMode = signal(false);
  isMobile = signal(false);
  isAuthRoute = signal(false);
  isSyncCenterOpen = signal(false);
  /** Live queue re-read while the sync center stays open. */
  private syncCenterRefreshTimer?: ReturnType<typeof setInterval>;
  private static readonly SYNC_CENTER_REFRESH_MS = 5000;
  isMobileWorkspaceTrayOpen = signal(false);
  installPrompt = signal<BeforeInstallPromptEvent | null>(null);
  /**
   * A downloaded build waiting to be activated. It is never applied on its
   * own: activation reloads the page, which would end a live take, a bounce,
   * or an edit autosave has not committed yet. The artist reloads between
   * takes; the shell only announces that a build is ready.
   */
  pendingUpdate = signal(false);
  isApplyingUpdate = signal(false);
  /** True while the banner is persisting the set before reloading. */
  isSavingForUpdate = signal(false);

  /**
   * Unsaved work is the one blocker the banner can resolve itself: a real
   * save clears it. Recording, an armed take or a write already in flight
   * still need the artist's hands on the transport.
   */
  canSaveAndReload = computed(() => {
    const session = this.sessionSafety;
    if (!this.pendingUpdate() || this.isApplyingUpdate()) return false;
    if (session.isRecording() || session.armedTakeCount() > 0) return false;
    if (this.isSavingForUpdate()) return true;
    return session.hasUnsavedChanges() && !session.isProjectSaving();
  });

  /**
   * Why a reload would cost the artist work, in their terms. The Studio
   * mirrors its live state into SessionSafetyService, so this computed never
   * loads the audio engine or the project graph into the shell.
   */
  reloadBlockedReason = computed<string | null>(() => {
    const session = this.sessionSafety;
    if (session.isRecording()) {
      return 'A take is recording. Stop the take before reloading.';
    }
    if (session.isProjectSaving()) {
      return 'A save is finishing. Reload when it completes.';
    }
    if (session.hasUnsavedChanges()) {
      return 'This set has unsaved changes. Save or export it before reloading.';
    }
    if (session.armedTakeCount() > 0) {
      return 'A track is armed for recording. Disarm it before reloading.';
    }
    return null;
  });

  /** Full URL including query, so `?view=` can select the matching lesson. */
  private readonly activeUrl = signal('');
  navigationGroups = computed(() => this.buildNavigationGroups());
  /** The route currently teaching the artist, resolved to a real lesson. */
  readonly teachTarget = computed(() =>
    masterclassRouteTarget(this.activeUrl())
  );
  activeViewConfig = computed(
    () =>
      this.uiService.getViewConfig(this.uiService.mainViewMode()) ?? {
        mode: this.uiService.mainViewMode(),
        label: this.uiService.getViewLabel(this.uiService.mainViewMode()),
        description: this.uiService.getViewDescription(
          this.uiService.mainViewMode()
        ),
        icon: 'token',
        category: 'CORE' as const,
      }
  );
  pinnedViews = computed(() =>
    this.allowViews(this.uiService.getPinnedViewConfigs())
  );
  recentViews = computed(() =>
    this.allowViews(this.uiService.getRecentViewConfigs())
  );
  relatedViews = computed(() =>
    this.allowViews(
      this.uiService.getRelatedViewConfigs(this.uiService.mainViewMode())
    ).slice(0, 4)
  );
  mobilePrimaryViews = computed(() =>
    this.allowViews(this.uiService.getPrimaryMobileViewConfigs())
  );

  /** The dead-lettered endpoint replaying right now; one retry at a time. */
  readonly retryingEndpoint = signal<string | null>(null);

  /** Replay one dead-lettered endpoint: profile writes keep their verified path. */
  async retryDeadLetteredEndpoint(endpoint: string): Promise<void> {
    if (this.retryingEndpoint()) return;
    this.retryingEndpoint.set(endpoint);
    try {
      if (endpoint === PROFILE_SYNC_ENDPOINT) {
        await this.databaseService.retryProfileCloudSync();
      } else {
        await this.offlineSync.retryDeadLetteredEndpoint(endpoint);
      }
    } finally {
      this.retryingEndpoint.set(null);
    }
  }

  async retryProfileCloudSync(): Promise<void> {
    await this.retryDeadLetteredEndpoint(PROFILE_SYNC_ENDPOINT);
  }

  /** Readable endpoint name; URLs stay whole rather than becoming word salad. */
  endpointLabel(endpoint: string): string {
    if (/^https?:\/\//.test(endpoint)) return endpoint;
    const words = endpoint
      .replace(/^smuve:\/\//, '')
      .replace(/[?#].*$/, '')
      .split(/[/_-]+/)
      .filter(Boolean);
    if (!words.length) return endpoint;
    return words
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  mobileNavLabel(label: string): string {
    return MOBILE_NAV_SHORT_LABELS[label] ?? label;
  }

  mobileOverflowViews = computed(() =>
    this.allowViews(this.uiService.getOverflowMobileViewConfigs())
  );
  spotlightTips = computed(() => this.commandPalette.activeTips().slice(0, 3));
  unreadNotifications = this.inboxService.unreadCount;
  pendingChallenges = this.inboxService.pendingCount;
  syncSummary = computed(() => ({
    autoSaveBusy: this.autoSaveStatus.isSaving(),
    lastSavedAt: this.autoSaveStatus.lastSavedAt(),
    lastError: this.autoSaveStatus.lastError(),
    isCloudSyncing: this.databaseService.isSyncing(),
    lastCloudSync: this.databaseService.lastSyncTime(),
    cloudSyncPending: this.databaseService.cloudSyncPending(),
    cloudSyncDeadLettered: this.databaseService.cloudSyncDeadLettered(),
    cloudSyncError: this.databaseService.cloudSyncError(),
    pending: this.offlineSync.pendingCount(),
    deadLetter: this.offlineSync.deadLetterCount(),
    deadLetteredEndpoints: Array.from(
      new Set(this.offlineSync.deadLetteredEndpoints())
    ),
    offline: this.offlineSync.networkStatus() === 'offline',
  }));

  /** The routed host is the scroll container the studio modules scroll inside. */
  @ViewChild('routeHost')
  private routeHost?: ElementRef<HTMLElement>;

  private resetRouteScroll(): void {
    const host = this.routeHost?.nativeElement;
    if (!host) return;
    host.scrollTop = 0;
    // A routed view can reveal an active control during init (focus or an
    // explicit reveal), which scrolls the host again. Reset once after that.
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const latest = this.routeHost?.nativeElement;
        if (latest) latest.scrollTop = 0;
      });
    }
  }

  constructor() {
    this.breakIframeLoop();

    // Coach palette actions are not needed to paint the shell. Loading the
    // integration after the first render keeps the coach/adaptive graph in its
    // own chunk; its effect registers the palette actions once the chunk lands.
    afterNextRender(() => {
      void import('./services/artist-coach-command-integration.service')
        .then((module) =>
          this.injector.get(module.ArtistCoachCommandIntegrationService)
        )
        .catch(() => undefined);
    });
    this.applyMobileDefaultPerformanceMode();
    this.checkMobile();
    this.setupPwaListeners();
    this.setupAppUpdateNotifications();
    this.updateShellFromUrl(this.router.url);
    this.armAudioOnFirstUserGesture();
    this.startAutoSave();

    this.lastRoute = this.router.url;
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(() => {
        const url = this.router.url;
        // Offer the page the artist just left, not the one they are on.
        if (
          this.lastRoute &&
          this.lastRoute !== url &&
          !AppComponent.NON_RESUMABLE.test(this.lastRoute)
        ) {
          this.resumeTarget.set(this.lastRoute);
        }
        this.lastRoute = url;
        this.updateShellFromUrl(url);
        this.resetRouteScroll();
        this.continuity.record('route', url);
      });

    // Local stores are versioned; the registry starts empty and every store
    // that changes shape adds its migration here. A backup runs first so a
    // migration can always be undone from the file.
    this.localSchema.run([], {
      beforeMigrate: () => this.localBackup.download(),
    });

    effect(() => {
      if (!this.uiService.isOnline()) {
        this.notificationService.show('System Offline', 'error', 3000);
      }
    });
  }

  /** Human label for the resume shortcut's destination. */
  resumeLabel(): string {
    const target = this.resumeTarget();
    if (!target) return '';
    // Path segments name the surface; only `view` is worth keeping from the
    // query, so `?returnUrl=…` and tracking noise never reach the chip.
    const [path, query = ''] = target.split('?');
    const view = new URLSearchParams(query).get('view');
    const words = [...path.split('/').filter(Boolean), ...(view ? [view] : [])]
      .join(' ')
      .replace(/-/g, ' ');
    return `Back to ${words || 'home'}`;
  }

  /**
   * Compact label for the tablet header: the surface's own name, short enough
   * for the chip. "Intel Lab" must not collapse to "Lab", so qualifiers like
   * `lab`, `hub` and `suite` are dropped before anything is cut.
   */
  resumeShortLabel(): string {
    const target = this.resumeTarget();
    if (!target) return '';
    const [path, query = ''] = target.split('?');
    const view = new URLSearchParams(query).get('view');
    const words = [
      ...path.split('/').filter((part) => part && !part.startsWith(':')),
      ...(view ? [view] : []),
    ].flatMap((part) => part.split('-').filter(Boolean));
    const core = words.filter((word) => !SURFACE_QUALIFIERS.has(word));
    const named = core.length ? core : words;
    if (!named.length) return 'Hub';
    const titleCase = (value: string) =>
      value
        .split(' ')
        .map((word) =>
          RESUME_ACRONYMS.has(word.toLowerCase())
            ? word.toUpperCase()
            : word.replace(/^[a-z]/, (letter) => letter.toUpperCase())
        )
        .join(' ');

    // Longest leading run that still fits, so "tha spot room" keeps "tha spot"
    // and "ai produce" is not cut down to the two letters "ai".
    for (let end = named.length; end > 0; end--) {
      const candidate = named.slice(0, end).join(' ');
      if (candidate.length >= 3 && candidate.length <= RESUME_SHORT_MAX) {
        return titleCase(candidate);
      }
    }
    // A single over-long word: the specific view first, then the surface.
    const specific = named[named.length - 1];
    if (specific.length <= RESUME_SHORT_MAX) return titleCase(specific);
    const surface = named[0];
    return (
      SHORT_SURFACE_NAMES[surface] ??
      SHORT_SURFACE_NAMES[specific] ??
      titleCase(specific.slice(0, RESUME_SHORT_MAX))
    );
  }

  /** Return to the previous surface and offer nothing stale afterwards. */
  resumeLastRoute(): void {
    const target = this.resumeTarget();
    if (!target) return;
    this.resumeTarget.set(null);
    void this.router.navigateByUrl(target);
  }

  dismissResume(): void {
    this.resumeTarget.set(null);
  }

  @HostListener('window:beforeinstallprompt', ['$event'])
  onBeforeInstallPrompt(event: BeforeInstallPromptEvent) {
    event.preventDefault();
    this.installPrompt.set(event);
  }

  @HostListener('window:keydown', ['$event'])
  handleKeyboardEvent(event: KeyboardEvent) {
    this.commandPalette.handleGlobalKey(event);
  }

  @HostListener('window:resize')
  onResize() {
    this.checkMobile();
  }

  /** ESC closes the drawer on phones with external keyboards. */
  @HostListener('window:keydown.escape')
  onEscapeKey() {
    if (this.uiService.isChatbotOpen()) {
      this.closeChatbot();
    }
    if (this.isMobile() && this.isSidebarOpen() && !this.isFullPageMode()) {
      this.isSidebarOpen.set(false);
    }
    if (this.isMobileWorkspaceTrayOpen()) {
      this.isMobileWorkspaceTrayOpen.set(false);
    }
  }

  /**
   * Native drawer feel on touch: swipe left anywhere on the open drawer to
   * close it, or swipe right from the screen's left edge to open it — the
   * standard Android drawer pair.
   */
  /** Left-edge strip that arms an open swipe (px from the screen edge). */
  private readonly sidebarEdgeOpenPx = 32;
  private sidebarTouchStart: {
    x: number;
    y: number;
    fromSidebar: boolean;
  } | null = null;

  @HostListener('window:touchstart', ['$event'])
  onSidebarTouchStart(event: TouchEvent) {
    const touch = event.touches[0];
    if (!touch) return;
    const target = event.target as HTMLElement | null;
    const fromSidebar = !!target?.closest('.sidebar');
    // Only arm a gesture when it begins on the open drawer (close) or
    // inside the left-edge strip (open); everything else belongs to content.
    if (!fromSidebar && touch.clientX > this.sidebarEdgeOpenPx) return;
    this.sidebarTouchStart = {
      x: touch.clientX,
      y: touch.clientY,
      fromSidebar,
    };
  }

  @HostListener('window:touchend', ['$event'])
  onSidebarTouchEnd(event: TouchEvent) {
    const start = this.sidebarTouchStart;
    this.sidebarTouchStart = null;
    if (!start || !this.isMobile()) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    // Horizontal and committed: vertical content scrolling never toggles.
    if (Math.abs(dx) <= Math.abs(dy) * 1.4) return;
    if (start.fromSidebar) {
      // Leftward swipe on the open drawer closes it.
      if (this.isSidebarOpen() && dx < -56) {
        this.isSidebarOpen.set(false);
      }
    } else if (
      // Rightward swipe from the edge opens it — but full-page routes own
      // the whole viewport (DJ decks, timeline gestures), so never fight them.
      !this.isFullPageMode() &&
      !this.isSidebarOpen() &&
      dx > 56
    ) {
      this.isSidebarOpen.set(true);
    }
  }

  /**
   * One-time init: mobile devices default to performance mode because
   * heavy blur/particle effects cost real frames on mid-range GPUs. This
   * is a DEFAULT, not a law — a persisted user OFF (Settings) wins, and
   * unlike the previous checkMobile() placement, resizes never re-force
   * it back on over the user's explicit choice.
   */
  private applyMobileDefaultPerformanceMode() {
    if (typeof navigator === 'undefined') return;
    if (!/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) return;
    if (this.uiService.performanceMode()) return;
    const saved = (
      this.profileService.profile() as
        | { settings?: { ui?: { performanceMode?: boolean } } }
        | null
    )?.settings?.ui?.performanceMode;
    if (saved === false) return;
    this.uiService.togglePerformanceMode();
  }

  private checkMobile() {
    const isNowMobile = window.innerWidth <= 1024;
    if (isNowMobile !== this.isMobile()) {
      this.isMobile.set(isNowMobile);
      if (isNowMobile) {
        this.isSidebarOpen.set(false);
      } else {
        this.isSidebarOpen.set(true);
        this.isMobileWorkspaceTrayOpen.set(false);
      }
    }
    this.updateFullPageMode(this.router.url);
  }

  private updateShellFromUrl(url: string) {
    this.activeUrl.set(url);
    const path = this.getPrimaryRoute(url);
    if (path && this.uiService.getViewModes().includes(path as MainViewMode)) {
      this.uiService.setActiveViewFromRoute(path as MainViewMode);
    }
    this.updateFullPageMode(url);
  }

  private updateFullPageMode(url: string) {
    const path = this.getPrimaryRoute(url);
    this.activeRoutePath.set(url.split(/[?#]/)[0].replace(/^\/+/, ''));
    this.isAuthRoute.set(path === 'login' || path === 'reset-password');
    // Do not carry an invisible open drawer through login and then unexpectedly
    // reveal it after authentication returns to the Hub.
    if (this.isAuthRoute()) this.uiService.closeChatbot();
    this.isFullPageMode.set(
      this.isAuthRoute() ||
        [
          'dj',
          'piano-roll',
          'tha-spot',
          'networking',
          'mixer',
          'drum-machine',
          'performance',
          'mastering',
          // The Masterclass is a full teaching workspace, not a Hub page. In the
          // Hub frame the top bar and the Android dock took ~150px away from
          // the lesson, and the guide's own header already owns the way back
          // to the Studio.
          'masterclass',
        ].includes(path) ||
        // The Studio is a full-window DAW on every device, not a page inside
        // the Hub. On desktop the Hub frame (top bar + sidebar + footer) cost a
        // 1440x900 window 195px — 22% of the screen — while duplicating the
        // navigation the Studio's own rail already provides, and the timeline
        // was left with 49% of the viewport. `/studio` owns the window; its
        // rail Home item (and the header back control) return to the Hub.
        //
        // `studio-classic` is the same component behind a legacy/deep-link
        // alias, so it must get the same treatment: matched against `studio`
        // only, the alias rendered inside the Hub frame — 64px of app chrome in
        // portrait and 159px in landscape, which pushed the Studio's own bottom
        // nav (and the transport dock's clearance) off an Android phone screen.
        STUDIO_ROUTE_PATHS.has(path)
    );
  }

  /**
   * Audio is a protected capability, not a login prerequisite. The previous
   * shell injection created the full Web Audio graph while the auth route was
   * still rendering, which produced autoplay warnings and could take down the
   * entire app in embedded browsers without AudioContext. Defer the first
   * engine lookup until a real gesture on an authenticated surface; audio-aware
   * route components still inject the service normally when they load.
   */
  private armAudioOnFirstUserGesture(): void {
    if (typeof document === 'undefined' || !document.body) return;

    const body = document.body;
    const events = ['click', 'touchstart', 'keydown'];
    const cleanup = () =>
      events.forEach((event) =>
        body.removeEventListener(event, arm, { capture: true })
      );
    const arm = () => {
      // Keep the listener installed while the user is signing in. This avoids
      // constructing audio on the login page and still arms the engine as soon
      // as the first authenticated interaction arrives.
      if (this.isAuthRoute()) return;
      cleanup();
      // The engine and its signal graph are sizeable. The Studio route already
      // owns a direct reference, so importing here only costs a request on the
      // first interaction with a non-audio surface — never the boot bundle.
      void import('./services/audio-engine.service')
        .then(({ AudioEngineService }) =>
          this.injector.get(AudioEngineService).armOnFirstUserGesture()
        )
        .catch((error) => {
          // An unavailable audio implementation must not become a global
          // anomaly or prevent the rest of the workspace from rendering.
          this.logger.warn(
            'Audio engine unavailable; continuing without audio.',
            error
          );
        });
    };

    // The shell can be torn down by tests or an embedding host before the
    // first authenticated gesture. Do not leave a body listener behind that
    // can later resolve the injector after its component is gone.
    this.destroyRef.onDestroy(cleanup);

    events.forEach((event) =>
      body.addEventListener(event, arm, { capture: true })
    );
  }

  /**
   * Auto-save is a background concern, not boot chrome. Starting it after the
   * first paint keeps the project graph out of the initial bundle without
   * changing its app-wide scope: it still restores the last local project and
   * watches every workspace once the browser is idle.
   */
  private startAutoSave(): void {
    if (typeof window === 'undefined') return;

    const load = () => {
      void import('./services/auto-save.service')
        .then(({ AutoSaveService }) => {
          this.injector.get(AutoSaveService);
        })
        .catch((error) => {
          this.logger.warn(
            'Auto-save unavailable; continuing without background persistence.',
            error
          );
        });

      // Profile-backed audio and Stage FX settings were previously applied by
      // an eager shell import. Start the same effects once the browser is idle
      // instead of dropping them with the initial bundle.
      void import('./services/settings-integration.service')
        .then(({ SettingsIntegrationService }) => {
          this.injector.get(SettingsIntegrationService);
        })
        .catch((error) => {
          this.logger.warn(
            'Settings integration unavailable; continuing with stored UI state.',
            error
          );
        });
    };

    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(load, { timeout: 2000 });
    } else {
      window.setTimeout(load, 0);
    }
  }

  private setupPwaListeners() {
    if (typeof window === 'undefined') return;

    window.addEventListener('appinstalled', () => {
      this.installPrompt.set(null);
      this.notificationService.show(
        'S.M.U.V.E. successfully installed!',
        'success'
      );
    });
  }

  private isVersionReadyEvent(event: unknown): event is VersionReadyEvent {
    return (
      !!event &&
      typeof event === 'object' &&
      'type' in event &&
      (event as { type?: unknown }).type === 'VERSION_READY'
    );
  }

  private setupAppUpdateNotifications() {
    if (!this.swUpdate?.isEnabled) return;

    this.swUpdate.versionUpdates
      .pipe(
        filter((event) => this.isVersionReadyEvent(event)),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(() => {
        // Announce, never auto-apply. The previous behaviour activated the
        // waiting worker and reloaded on the spot, which in a DAW means a
        // recording pass, an offline bounce, or an unsaved edit can be cut
        // off mid-flight by a deployment. A production tool updates on the
        // artist's terms.
        this.pendingUpdate.set(true);
      });
  }

  /**
   * End the account session. Signing out ends the workspace, so a live take,
   * unsaved edits or an armed track deserve a warning the artist can cancel —
   * unlike the update banner, this is never refused outright: an artist must
   * always be able to leave a shared device.
   */
  async signOut(): Promise<void> {
    const risk = this.sessionSafety.exitRisk();
    if (risk) {
      // A live take would be saved half-written, and a save already in flight
      // cannot be joined, so those sessions get the two-way warning only.
      const canSaveFirst =
        this.sessionSafety.hasUnsavedChanges() &&
        !this.sessionSafety.isRecording() &&
        !this.sessionSafety.isProjectSaving();

      if (!canSaveFirst) {
        const proceed = await this.dialog.confirm({
          title: 'Sign out with work at risk?',
          message: `${risk} Signing out ends this session — save or export anything you need first.`,
          confirmLabel: 'Sign out anyway',
          cancelLabel: 'Stay signed in',
          tone: 'danger',
        });
        if (!proceed) return;
      } else {
        const choice = await this.dialog.confirmWithAlternate({
          title: 'Sign out with work at risk?',
          message: `${risk} Save this set before the session ends?`,
          confirmLabel: 'Save & sign out',
          alternateLabel: 'Sign out without saving',
          cancelLabel: 'Stay signed in',
          tone: 'danger',
        });
        if (choice === 'cancel') return;
        if (choice === 'confirm') {
          const result = await this.sessionSafety.saveForUpdate();
          if (!result.ok) {
            // Never sign out silently after a failed save: stay in the session
            // and show the store's own explanation.
            this.notificationService.show(
              result.message ??
                'This set could not be saved. You are still signed in.',
              'error',
            );
            return;
          }
        }
      }
    }
    this.authService.logout();
  }

  /**
   * Save the open set, then apply the waiting build — but only if the save
   * genuinely succeeded and no take started while it was writing.
   */
  async saveAndReload(): Promise<void> {
    if (this.isSavingForUpdate() || this.isApplyingUpdate()) return;
    if (!this.canSaveAndReload()) {
      const blocked = this.reloadBlockedReason();
      if (blocked) this.notificationService.show(blocked, 'warning');
      return;
    }
    this.isSavingForUpdate.set(true);
    try {
      const result = await this.sessionSafety.saveForUpdate();
      if (!result.ok) {
        this.notificationService.show(
          result.message ??
            'This set could not be saved. The update is still waiting.',
          'error',
        );
        return;
      }
      // The save is durable, so the artist's work is safe either way. A take
      // may have started during the write, though, and that still blocks the
      // reload.
      const blockedAfterSave = this.reloadBlockedReason();
      if (blockedAfterSave) {
        this.notificationService.show(
          `${blockedAfterSave} The update is still waiting.`,
          'warning',
        );
        return;
      }
      await this.applyPendingUpdate();
    } finally {
      this.isSavingForUpdate.set(false);
    }
  }

  /**
   * Apply the waiting build and reload. Only ever runs from the artist's
   * explicit action in the update banner.
   */
  async applyPendingUpdate(): Promise<void> {
    if (!this.pendingUpdate() || this.isApplyingUpdate()) return;
    // The banner disables this action while it is unsafe, but the method
    // re-checks: a disabled attribute is presentation, not enforcement.
    const blocked = this.reloadBlockedReason();
    if (blocked) {
      this.notificationService.show(blocked, 'warning');
      return;
    }
    const swUpdate = this.swUpdate;
    if (!swUpdate) return;
    this.isApplyingUpdate.set(true);
    try {
      await swUpdate.activateUpdate();
      this.reloadForUpdate();
    } catch (error) {
      this.isApplyingUpdate.set(false);
      // Activation can fail offline or on a stale hash. Keep the current
      // build and record why, rather than an unhandled rejection.
      console.warn(
        'S.M.U.V.E.: service worker update could not be activated',
        error,
      );
      this.notificationService.show(
        'The update could not be activated. Check your connection and try again.',
        'warning',
      );
    }
  }

  /** Keep the banner out of the way; the build stays waiting on the worker. */
  dismissPendingUpdate(): void {
    this.pendingUpdate.set(false);
  }

  /** Isolated so tests can observe the reload intent without navigating. */
  protected reloadForUpdate(): void {
    window.location.reload();
  }

  private breakIframeLoop() {
    if (typeof window === 'undefined' || window.self === window.top) return;

    const path = window.location.pathname;
    const isGameAsset = path.includes('/assets/games/');

    // If the iframe is pointed at a static game asset path we should NOT
    // immediately break the frame — many games are served as plain HTML
    // under /assets/games/*. However, the Service Worker or hosting may
    // accidentally return the SPA index (the Angular app) for a missing
    // asset, causing the full application to load inside the game's iframe.
    // That is the situation we DO want to detect and break. We can detect
    // this by checking for an <app-root> element which is present only when
    // the SPA was served.
    const appRootPresent =
      typeof document !== 'undefined' && !!document.querySelector('app-root');

    if (isGameAsset && appRootPresent) {
      console.error(
        '[AppComponent] Missing game asset detected (fallback to app) for path: ' +
          path +
          '. Breaking loop.'
      );
      window.location.replace('about:blank');
      return;
    }

    const isAppRoute = [
      '/',
      '/hub',
      '/tha-spot',
      '/studio',
      '/networking',
    ].some((r) => path === r || path.startsWith(r + '/'));
    if (isAppRoute) {
      console.error(
        '[AppComponent] App route detected in iframe: ' +
          path +
          '. Breaking loop.'
      );
      window.location.replace('about:blank');
    }
  }

  private getPrimaryRoute(url: string): string {
    const normalizedPath = url.split(/[?#]/)[0].replace(/^\/+/, '');
    return normalizedPath.split('/')[0] ?? '';
  }

  /**
   * The full route path, kept in a signal so the route animation has a value
   * that is already settled when change detection reads it.
   */
  private readonly activeRoutePath = signal('');

  toggleSidebar() {
    this.isSidebarOpen.update((v) => !v);
  }

  /**
   * Whether the floating shell home link should render.
   *
   * Full-screen workspaces keep it because the shell is hidden — except the
   * Studio, which always draws its own Home affordance: the bottom bar's Home
   * tab in the compact tier, the workspace rail above it. The floating link
   * (z-index 6000 vs the bar's 20) used to sit on top of the bar's rightmost
   * tab and swallow its taps, and in the 769–1024 landscape tier — where
   * showMobileNav() is false — it reappeared over the piano-roll's expand
   * button and the AI-assistant FAB.
   */
  showUniversalHomeLink(): boolean {
    if (!this.isFullPageMode() || this.isAuthRoute()) return false;
    // The Masterclass header carries its own Back-to-Studio control, and the
    // floating pill (z-index 6000) paints over the lesson actions in the
    // bottom-right corner of the full-window guide.
    if (this.routeAnimState() === 'masterclass') return false;
    return !this.isStudioShellRoute();
  }

  /**
   * `/studio` and `/studio-classic` are the same shell.
   *
   * The chrome suppressions below compared against `'studio'` alone, so on
   * `/studio-classic` the floating Home pill still rendered and sat on top of
   * the "Open Studio view drawer and tools" tab on phones, swallowing taps.
   */
  private isStudioShellRoute(): boolean {
    const route = this.routeAnimState();
    return route === 'studio' || route === 'studio-classic';
  }

  /** `/image-video-lab` and its two legacy editor aliases. */
  private isLabShellRoute(): boolean {
    return (LAB_ROUTE_PATHS as readonly string[]).includes(
      this.activeRoutePath()
    );
  }

  /**
   * Drum Machine and Performance put a Home pill in their own headers, so the
   * floating pill must not sit over grid steps or rack controls. Their headers
   * keep the action reachable on phones as a compact icon-only control.
   */
  usesInlineHomeLink(): boolean {
    return ['drum-machine', 'performance'].includes(this.routeAnimState());
  }

  /**
   * Whether the floating S.M.U.V.E. Advisor renders.
   *
   * In the Studio shell the global Advisor FAB occupied the same bottom-right
   * slot as the Studio's own "Open AI Assistant" FAB at every viewport size;
   * on phones it also covered the bottom bar's More tab and the piano-roll's
   * expand button. Studio has its own AI entry points (assistant FAB, topbar
   * AI button, AI band), so suppress the global Advisor across the Studio route
   * and keep it available everywhere else.
   */
  showAdvisorFab(): boolean {
    if (this.isStudioShellRoute()) return false;
    // The arcade's catalog fills the page, and the fixed launcher parked on the
    // bottom-right game tile's name and tap target at landscape-tablet widths.
    // These routes keep the header's assistant toggle, exactly like the
    // floating lesson action that a game canvas already suppresses.
    if (this.isGameRoute()) return false;
    // The Lab's own controls live in the bottom-right corner: the timeline's
    // DELETE button on a phone, the transport timecode in landscape, the
    // capture tabs on a small deck. The floating Advisor sat on top of them.
    // The Lab has its own Director console, so the global launcher steps aside
    // up to tablet width; desktop keeps it.
    if (this.isLabShellRoute() && window.innerWidth <= 1024) return false;
    // Songwriting already has its own Co-Write door, and on a landscape phone
    // the launcher covered the page tabs and the top of the editor. Keep the
    // global copy out of the writing surface up to tablet width.
    if (/^songwriting(\/|$)/.test(this.routeAnimState()) && window.innerWidth <= 1024) {
      return false;
    }
    // On phones the fixed launcher sat over the Hub hero, Profile headings,
    // Release Pipeline actions and the Artist Intelligence reading cards. The
    // header carries the same advisor toggle at every width, so the floating
    // copy steps aside instead of covering the surface underneath it.
    if (window.innerWidth <= 480) return false;
    return true;
  }

  /** A direct/deep-linked workspace must never send Home outside the app. */
  navigateHome(): void {
    this.isSidebarOpen.set(!this.isMobile());
    this.isMobileWorkspaceTrayOpen.set(false);
    this.closeSyncCenter();
    this.uiService.closeChatbot();
    void this.router.navigateByUrl('/hub');
  }

  goBack() {
    if (window.history.state?.navigationId > 1) {
      this.location.back();
    } else {
      this.navigateHome();
    }
  }

  toggleChatbot() {
    // AI is account-only: guest clearance never opens the advisor, even from a
    // keyboard shortcut that bypasses the (hidden) launcher button.
    if (this.authService.isGuest()) {
      this.notificationService.show(GUEST_AI_LOCK_NOTICE, 'warning', 5000);
      return;
    }
    this.uiService.toggleChatbot();
  }

  closeChatbot(): void {
    this.uiService.closeChatbot();
  }

  openInteractionGuide() {
    this.commandPalette.openGuide();
  }

  /** Open the Masterclass at the lesson that explains the current screen. */
  openTeachScreen(): void {
    const target = this.teachTarget();
    if (!target) return;

    this.uiService.closeChatbot();
    this.isMobileWorkspaceTrayOpen.set(false);
    this.closeSyncCenter();
    if (this.isMobile()) this.isSidebarOpen.set(false);

    void this.router.navigate(['/masterclass'], {
      queryParams: { guide: target.track, lesson: target.lessonId },
    });
  }

  /** Full-page surfaces hide the topbar, so they get a floating entry point. */
  showFloatingTeachAction(): boolean {
    if (!this.isFullPageMode() || this.isAuthRoute()) return false;
    const route = this.routeAnimState();
    if (route === 'studio' || route === 'studio-classic') return false;
    // The standalone drum machine and performance surfaces put Home in their
    // own headers and fill the bottom corners with pads, steps and transport.
    // The floating lesson button sat on step 14-16 of the drum grid on a
    // 390px phone and on the empty take rail in Performance, so those routes
    // keep the shortcut in their own chrome.
    if (route === 'drum-machine' || route === 'performance') return false;
    // A game owns the whole canvas and its own touch controls. A floating
    // lesson button over the playfield sat on the d-pad and swallowed input,
    // and the arcade's full-page chrome hides the top bar anyway, so those
    // routes keep no floating control at all.
    if (this.isGameRoute()) return false;
    return this.teachTarget() !== null;
  }

  /** True on the arcade routes, where overlays sit on the playfield. */
  private isGameRoute(): boolean {
    return /^(tha-spot|gaming-hub)(\/|$)/.test(this.activeRoutePath());
  }

  toggleSyncCenter() {
    if (this.isSyncCenterOpen()) {
      this.closeSyncCenter();
      return;
    }
    this.isSyncCenterOpen.set(true);
    // The panel must not open on cached counts, and must keep reading while it
    // stays open: a dead letter can appear after the first read.
    void this.offlineSync.refreshQueueStatus();
    this.startSyncCenterRefresh();
  }

  private closeSyncCenter(): void {
    this.isSyncCenterOpen.set(false);
    this.stopSyncCenterRefresh();
  }

  private startSyncCenterRefresh(): void {
    this.stopSyncCenterRefresh();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onSyncCenterVisibility);
    }
    this.syncCenterRefreshTimer = setInterval(() => {
      // A hidden tab has nothing to show, and browsers throttle its timers. The
      // visibility handler below reads once when the tab comes back instead.
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      void this.offlineSync.refreshQueueStatus();
    }, AppComponent.SYNC_CENTER_REFRESH_MS);
  }

  /** A returned tab reads once at once instead of waiting for the next tick. */
  private readonly onSyncCenterVisibility = (): void => {
    if (document.visibilityState === 'visible') {
      void this.offlineSync.refreshQueueStatus();
    }
  };

  private stopSyncCenterRefresh(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener(
        'visibilitychange',
        this.onSyncCenterVisibility
      );
    }
    if (this.syncCenterRefreshTimer === undefined) return;
    clearInterval(this.syncCenterRefreshTimer);
    this.syncCenterRefreshTimer = undefined;
  }

  ngOnDestroy(): void {
    this.stopSyncCenterRefresh();
  }

  toggleMobileWorkspaceTray() {
    this.isMobileWorkspaceTrayOpen.update((value) => !value);
  }

  /**
   * The same pathway-first queue the Hub shows, surfaced in the mobile workspace
   * tray. Toolkit items can be completed here, and every item keeps its own
   * destination so the tray never becomes a list of dead labels.
   */
  readonly mobileMoveQueue = computed<NextBestMoveQueueItem[]>(() => {
    const profile = this.profileService.profile();
    return this.moveQueueService.build(
      this.lifecycleService.snapshot(
        profile,
        (profile.knowledgeBase as any)?.currentRelease ?? null
      )
    );
  });

  readonly mobileQueueSummary = this.moveQueueService.toolkitSummary;

  openMobileQueueMove(move: NextBestMoveQueueItem): void {
    if (move.source === 'pathway') {
      this.navigateToView('artist-development');
      return;
    }
    this.isMobileWorkspaceTrayOpen.set(false);
    void this.router.navigateByUrl(
      move.source === 'rights' ? '/toolkit?tab=rights' : '/toolkit?tab=blueprint'
    );
  }

  completeMobileQueueMove(move: NextBestMoveQueueItem): void {
    this.moveQueueService.complete(move);
  }

  openMobileToolkit(): void {
    this.isMobileWorkspaceTrayOpen.set(false);
    void this.router.navigateByUrl('/toolkit');
  }

  trackMobileQueueItem(_index: number, move: NextBestMoveQueueItem): string {
    return move.id;
  }

  togglePinnedView(mode: MainViewMode) {
    this.uiService.togglePinnedView(mode);
  }

  async promptPwaInstall() {
    const prompt = this.installPrompt();
    if (!prompt) {
      this.notificationService.show(
        'Installation is not available at this moment.',
        'warning'
      );
      return;
    }
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice.outcome === 'accepted') {
      this.notificationService.show(
        'Beginning S.M.U.V.E. installation...',
        'info'
      );
    }
    this.installPrompt.set(null);
  }

  /**
   * Guest clearance filter for every navigation surface.
   *
   * The route guard is the enforcement point; this keeps the sidebar, pinned
   * and recent lists, and the mobile trays from advertising surfaces a guest
   * would only be bounced from. Recents/pins are persisted per browser, so
   * without this filter a guest would inherit a previous artist's shortcuts.
   */
  private allowViews<T extends ViewConfig>(views: T[]): T[] {
    if (this.authService.isGuest?.() !== true) return views;
    return views.filter((view) => {
      const routePath = this.uiService.getViewConfig(view.mode)?.routePath;
      return !routePath || isGuestRouteAllowed(routePath);
    });
  }

  private buildNavigationGroups(): NavigationGroup[] {
    const categoryMeta: Record<
      ViewConfig['category'],
      { label: string; description: string }
    > = {
      ARTIST: { label: 'Artist Intelligence', description: 'Profile-calibrated coaching and musical DNA.' },
      CORE: {
        label: 'Core Systems',
        description:
          'Primary production, identity, and release control surfaces.',
      },
      STRATEGY: {
        label: 'AI Strategy',
        description:
          'High-level insight, planning, and executive intelligence.',
      },
      CREATIVE: {
        label: 'Creative Labs',
        description: 'Experimental tools and asset generation workspaces.',
      },
      COMMUNITY: {
        label: 'Community',
        description:
          'Audience-facing spaces and collaborative engagement modules.',
      },
      UTILITY: {
        label: 'System Utilities',
        description: 'Visual, performance, and environment command settings.',
      },
    };

    return (Object.keys(categoryMeta) as ViewConfig['category'][])
      .map((category) => ({
        category,
        ...categoryMeta[category],
        items: this.allowViews(this.uiService.getViewConfigs()).filter(
          (view) => view.category === category
        ),
      }))
      .filter((group) => group.items.length > 0);
  }

  navigateToView(mode: MainViewMode) {
    if (!mode) return;
    this.uiService.navigateToView(mode);
    if (this.isMobile()) {
      this.isSidebarOpen.set(false);
      this.isMobileWorkspaceTrayOpen.set(false);
    }
  }

  /**
   * The route key the animation switches on.
   *
   * Read from the shell's own navigation signal rather than from the outlet's
   * activation state. `RouterOutlet.isActivated` flips *after* the current
   * change-detection pass, so binding to it made the value change between the
   * checked pass and the verification pass — Angular reported that as
   * NG0100 (ExpressionChangedAfterItHasBeenCheckedError) on every cold start,
   * including the login screen, where the shell is the very first thing to
   * render. The navigation signal updates from the router event, which runs
   * before change detection, so the binding is stable within a pass.
   */
  routeAnimState(): string {
    return this.activeRoutePath();
  }
}
