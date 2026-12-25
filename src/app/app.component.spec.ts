import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import {
  ActivatedRoute,
  NavigationEnd,
  Router,
  Routes,
} from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Subject, of } from 'rxjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AppComponent } from './app.component';
import { routes as appRoutes } from './app.routes';
import { AuthService } from './services/auth.service';
import { UIService } from './services/ui.service';
import { NotificationService } from './services/notification.service';
import { SessionSafetyService } from './services/session-safety.service';
import { AiService } from './services/ai.service';
import { SettingsIntegrationService } from './services/settings-integration.service';
import {
  DatabaseService,
  PROFILE_SYNC_ENDPOINT,
} from './services/database.service';
import { AutoSaveService } from './services/auto-save.service';
import { CommandPaletteService } from './services/command-palette.service';
import { UserProfileService } from './services/user-profile.service';
import { ArtistPathwayService } from './services/artist-pathway.service';
import { ArtistToolkitService } from './services/artist-toolkit.service';
import { OfflineSyncService } from './services/offline-sync.service';
import { InteractionDialogService } from './services/interaction-dialog.service';

describe('AppComponent', () => {
  const createComponent = async (
    routerUrl = '/hub',
    swUpdate?: unknown,
    realTemplate = false
  ) => {
    localStorage.clear();
    const routerEvents$ = new Subject<any>();
    const uiService = {
      mainViewMode: signal<'hub' | 'strategy'>('hub'),
      activeTheme: signal({ name: 'Light' }),
      performanceMode: signal(false),
      showScanlines: signal(false),
      isOnline: signal(true),
      showMobileNav: signal(false),
      isChatbotOpen: signal(false),
      openChatbot: jest.fn(() => uiService.isChatbotOpen.set(true)),
      closeChatbot: jest.fn(() => uiService.isChatbotOpen.set(false)),
      getViewModes: jest.fn().mockReturnValue(['hub', 'strategy']),
      getViewConfigs: jest.fn().mockReturnValue([
        {
          mode: 'hub',
          label: 'Label Hub',
          description:
            'Coordinate releases, assets, and day-to-day executive moves.',
          icon: 'grid_view',
          category: 'CORE',
        },
        {
          mode: 'strategy',
          label: 'Intel Lab',
          description:
            'Activate AI strategy, market intelligence, and audit flows.',
          icon: 'analytics',
          category: 'STRATEGY',
        },
      ]),
      getViewConfig: jest.fn((mode: 'hub' | 'strategy') =>
        uiService.getViewConfigs().find((view: any) => view.mode === mode)
      ),
      getViewLabel: jest.fn((mode: string) =>
        mode === 'strategy' ? 'Intel Lab' : 'Label Hub'
      ),
      getViewDescription: jest.fn((mode: string) =>
        mode === 'strategy'
          ? 'Activate AI strategy, market intelligence, and audit flows.'
          : 'Coordinate releases, assets, and day-to-day executive moves.'
      ),
      getRelatedViewConfigs: jest.fn().mockReturnValue([]),
      getPrimaryMobileViewConfigs: jest.fn().mockReturnValue([
        {
          mode: 'hub',
          label: 'Label Hub',
          description:
            'Coordinate releases, assets, and day-to-day executive moves.',
          icon: 'grid_view',
          category: 'CORE',
        },
      ]),
      getOverflowMobileViewConfigs: jest.fn().mockReturnValue([]),
      getPinnedViewConfigs: jest.fn().mockReturnValue([]),
      getRecentViewConfigs: jest.fn().mockReturnValue([]),
      setActiveViewFromRoute: jest.fn(),
      togglePinnedView: jest.fn(),
      isPinned: jest.fn().mockReturnValue(false),
      navigateToView: jest.fn(),
      toggleChatbot: jest.fn(),
      toggleTheme: jest.fn(),
      toggleScanlines: jest.fn(),
      togglePerformanceMode: jest.fn(),
    };
    const router = {
      url: routerUrl,
      events: routerEvents$.asObservable(),
      navigateByUrl: jest.fn(),
      navigate: jest.fn(),
    };
    const notificationService = {
      show: jest.fn(),
      notifications: signal([]),
    };
    const authService = {
      isAuthenticated: jest.fn().mockReturnValue(false),
      isGuest: jest.fn().mockReturnValue(false),
      logout: jest.fn(),
    };
    const offlineSync = {
      pendingCount: signal(0),
      deadLetterCount: signal(0),
      deadLetteredEndpoints: signal<string[]>([]),
      networkStatus: signal<'online' | 'offline'>('online'),
      refreshQueueStatus: jest.fn(async () => undefined),
      retryDeadLetteredEndpoint: jest.fn(async () => 1),
    };
    const dialog = {
      confirm: jest.fn().mockResolvedValue(false),
      confirmWithAlternate: jest.fn().mockResolvedValue('cancel'),
      activeDialog: signal(null),
      settle: jest.fn(),
    };
    const commandPalette = {
      handleGlobalKey: jest.fn(),
      togglePalette: jest.fn(),
      openGuide: jest.fn(),
      isOpen: signal(false),
      showGuide: signal(false),
      query: signal(''),
      filteredActions: signal([]),
      activeIndex: signal(0),
      keyboardShortcutNote: '',
      keyboardShortcuts: [],
      closePalette: jest.fn(),
      toggleGuide: jest.fn(),
      setActiveIndex: jest.fn(),
      updateQuery: jest.fn(),
      runAction: jest.fn(),
      // AppComponent now injects ArtistCoachCommandIntegrationService, whose
      // constructor publishes coach actions through this palette method.
      setExtensionActions: jest.fn(),
      activeTips: signal([
        {
          id: 'global-guide',
          title: 'Interaction Guide',
          description:
            'Press ? to reveal contextual controls for the active view.',
        },
        {
          id: 'global-palette',
          title: 'Command Palette',
          description:
            'Press Ctrl + K (or ⌘ + K) to launch rapid actions across every module.',
        },
      ]),
    };

    const testingModule = TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideNoopAnimations(),
        ...(swUpdate ? [{ provide: SwUpdate, useValue: swUpdate }] : []),
        { provide: AuthService, useValue: authService },
        { provide: UIService, useValue: uiService },
        { provide: NotificationService, useValue: notificationService },
        {
          provide: AiService,
          useValue: {
            systemStatus: signal({ latency: 42 }),
            performExecutiveAudit: jest.fn(),
          },
        },
        { provide: SettingsIntegrationService, useValue: {} },
        {
          provide: DatabaseService,
          useValue: {
            isSyncing: signal(false),
            lastSyncTime: signal(null),
            cloudSyncPending: signal(false),
            cloudSyncDeadLettered: signal(false),
            cloudSyncError: signal(null),
            retryProfileCloudSync: jest.fn(),
          },
        },
        {
          provide: AutoSaveService,
          useValue: {
            isSaving: signal(false),
            lastSavedAt: signal(null),
            lastError: signal(null),
          },
        },
        { provide: CommandPaletteService, useValue: commandPalette },
        {
          provide: UserProfileService,
          useValue: {
            profile: signal({ knowledgeBase: { strategicHealthScore: 0 } }),
          },
        },
        { provide: OfflineSyncService, useValue: offlineSync },
        { provide: InteractionDialogService, useValue: dialog },
        { provide: Router, useValue: router },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { params: {}, queryParams: {}, data: {} },
            params: of({}),
            queryParams: of({}),
            data: of({}),
          },
        },
      ],
    });
    if (!realTemplate) {
      testingModule.overrideComponent(AppComponent, {
        set: { template: '<div></div>' },
      });
    }
    await testingModule.compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();

    return {
      component,
      fixture,
      uiService,
      commandPalette,
      routerEvents$,
      router,
      notificationService,
      authService,
      dialog,
      offlineSync,
    };
  };

  it('offers a resume shortcut to the surface the artist just left', async () => {
    const { component, fixture, router } = await createComponent();

    component.resumeTarget.set('/studio?view=mixer');
    fixture.detectChanges();

    expect(component.resumeLabel()).toBe('Back to studio mixer');
    expect(component.resumeShortLabel()).toBe('Mixer');

    component.resumeLastRoute();

    expect(router.navigateByUrl).toHaveBeenCalledWith('/studio?view=mixer');
    expect(component.resumeTarget()).toBeNull();

    // Dismissing leaves nothing stale behind.
    component.resumeTarget.set('/hub');
    component.dismissResume();
    expect(component.resumeTarget()).toBeNull();
  });

  it('names the surface, not a qualifier, in the tablet chip', async () => {
    const { component } = await createComponent();
    const expectations: Record<string, string> = {
      '/hub': 'Hub',
      '/studio': 'Studio',
      '/studio?view=mixer': 'Mixer',
      '/studio?view=arrangement': 'Arrange',
      '/studio?view=ai-produce': 'Produce',
      '/intel-lab': 'Intel',
      '/masterclass': 'Class',
      '/songwriting': 'Songs',
      '/songwriting/pad': 'Pad',
      '/songwriting/cowrite': 'Cowrite',
      '/tha-spot': 'Tha Spot',
      '/tha-spot/room/42': 'Tha Spot',
      '/release-pipeline': 'Release',
      '/knowledge-base': 'Knowledge',
      '/image-video-lab': 'Image',
      '/adaptive-profile': 'Adaptive',
      '/business-pipeline/42': 'Business',
      '/canvas-piano-roll': 'Canvas',
      '/drum-machine': 'Drum',
      '/vocal-suite': 'Vocal',
      '/networking': 'Network',
      '/performance': 'Show',
      '/onboarding/tour': 'Tour',
      '/settings/streaming': 'Settings',
      '/artist/neil': 'Artist',
    };

    for (const [target, label] of Object.entries(expectations)) {
      component.resumeTarget.set(target);
      expect(`${target} -> ${component.resumeShortLabel()}`).toBe(
        `${target} -> ${label}`
      );
    }
  });

  it('keeps every resumable route inside the tablet chip', async () => {
    const { component } = await createComponent();
    const collect = (list: Routes, base = ''): string[] =>
      list.flatMap((route) => {
        if (route.path === '**' || route.redirectTo) return [];
        if (!route.path) {
          return route.children?.length ? collect(route.children, base) : [];
        }
        const path = `${base}/${route.path}`.replace(/:[^/]+/g, '42');
        return route.children?.length ? collect(route.children, path) : [path];
      });
    const paths = collect(appRoutes);

    expect(paths.length).toBeGreaterThan(40);
    for (const path of paths) {
      component.resumeTarget.set(path);
      const label = component.resumeShortLabel();
      expect(`${path} -> ${label}`).toMatch(
        /^\/[a-z0-9/-]+ -> [A-Za-z0-9][A-Za-z0-9 ]*$/
      );
      expect(label.length).toBeGreaterThanOrEqual(2);
      expect(label.length).toBeLessThanOrEqual(9);
    }
  });

  it('never offers an auth door as the surface to resume', async () => {
    const { component, routerEvents$, router } = await createComponent('/hub');

    router.url = '/studio';
    routerEvents$.next(new NavigationEnd(1, '/hub', '/studio'));
    expect(component.resumeTarget()).toBe('/hub');

    // Signing out lands on /login?returnUrl=…; that is not a surface to return to.
    router.url = '/login?returnUrl=%2Fstudio';
    routerEvents$.next(
      new NavigationEnd(2, '/studio', '/login?returnUrl=%2Fstudio')
    );
    expect(component.resumeTarget()).toBe('/studio');
  });

  it('boots the shell when storage reads are blocked', async () => {
    const getItem = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('storage blocked');
      });

    let fixture: Awaited<ReturnType<typeof createComponent>> | null = null;
    try {
      fixture = await createComponent();
    } finally {
      getItem.mockRestore();
    }

    expect(fixture).toBeTruthy();
    fixture!.fixture.destroy();
  });

  it('should create the app', async () => {
    const { component } = await createComponent();
    expect(component).toBeTruthy();
  });

  it('groups navigation for the shared shell', async () => {
    const { component } = await createComponent();

    expect(component.navigationGroups()).toEqual([
      expect.objectContaining({
        category: 'CORE',
        label: 'Core Systems',
        items: [
          expect.objectContaining({
            mode: 'hub',
            description:
              'Coordinate releases, assets, and day-to-day executive moves.',
          }),
        ],
      }),
      expect.objectContaining({
        category: 'STRATEGY',
        label: 'AI Strategy',
        items: [
          expect.objectContaining({
            mode: 'strategy',
            description:
              'Activate AI strategy, market intelligence, and audit flows.',
          }),
        ],
      }),
    ]);
  });

  it('exposes active view metadata and spotlight tips', async () => {
    const { component, uiService } = await createComponent();

    uiService.mainViewMode.set('strategy');

    expect(component.activeViewConfig().label).toBe('Intel Lab');
    expect(component.spotlightTips()).toHaveLength(2);
  });

  it('resolves the current workspace to a real Masterclass lesson', async () => {
    const { component } = await createComponent('/studio?view=mixer');

    expect(component.teachTarget()).not.toBeNull();
    expect(component.teachTarget()!.lessonId.length).toBeGreaterThan(3);
    expect(component.teachTarget()!.track.length).toBeGreaterThan(3);
  });

  it('opens the Masterclass at the current screen lesson', async () => {
    const { component, router } = await createComponent('/songwriting/pad');
    const target = component.teachTarget()!;

    component.openTeachScreen();

    expect(router.navigate).toHaveBeenCalledWith(['/masterclass'], {
      queryParams: { guide: target.track, lesson: target.lessonId },
    });
  });

  it('does not advertise the teaching action on auth routes', async () => {
    const { component } = await createComponent('/login');

    expect(component.teachTarget()).toBeNull();
  });

  it('does not advertise the teaching action on the Masterclass itself', async () => {
    const { component } = await createComponent('/masterclass?guide=atlas');

    expect(component.teachTarget()).toBeNull();
  });

  it('keeps the floating Teach Me action off the Tha Spot playfield', async () => {
    const { component } = await createComponent('/tha-spot/game/neon-drift');

    // The game still resolves to a lesson, so the guard — not a missing
    // target — is what keeps the fab from swallowing the touch controls.
    expect(component.teachTarget()).not.toBeNull();
    expect(component.showFloatingTeachAction()).toBe(false);
  });

  it('keeps the floating Teach Me action off the Performance take rail', async () => {
    const { component } = await createComponent('/performance');

    // The surface resolves to a lesson; the guard keeps the fab off its empty
    // take rail and the operator controls below the keyboard.
    expect(component.teachTarget()).not.toBeNull();
    expect(component.showFloatingTeachAction()).toBe(false);
  });

  it('still offers the floating Teach Me action on other full-page routes', async () => {
    const { component } = await createComponent('/dj');

    expect(component.teachTarget()).not.toBeNull();
    expect(component.showFloatingTeachAction()).toBe(true);
  });

  it('opens the interaction guide from the shell', async () => {
    const { component, commandPalette } = await createComponent();

    component.openInteractionGuide();

    expect(commandPalette.openGuide).toHaveBeenCalled();
  });

  it('should toggle the chatbot', async () => {
    const { component, uiService } = await createComponent();

    component.toggleChatbot();

    expect(uiService.toggleChatbot).toHaveBeenCalled();
  });

  it('offers the combined pathway, release, and rights queue in the mobile tray', async () => {
    const { component } = await createComponent();
    const queue = component.mobileMoveQueue();

    // The pathway still leads, exactly as it does in the Hub and palette.
    const ranked = TestBed.inject(ArtistPathwayService).readout(
      TestBed.inject(UserProfileService).profile()
    ).nextAction?.step;
    expect(queue[0].source).toBe('pathway');
    expect(queue[0].title).toBe(ranked?.title);
    expect(queue.some((move) => move.source === 'release')).toBe(true);
    expect(queue.some((move) => move.source === 'rights')).toBe(true);
    expect(component.mobileQueueSummary()).toContain('release milestones');
  });

  it('opens pathway and toolkit items from the mobile tray', async () => {
    const { component, router, uiService } = await createComponent();
    const queue = component.mobileMoveQueue();

    component.isMobile.set(true);
    component.isMobileWorkspaceTrayOpen.set(true);
    component.openMobileQueueMove(queue[0]);

    expect(uiService.navigateToView).toHaveBeenCalledWith('artist-development');
    expect(component.isMobileWorkspaceTrayOpen()).toBe(false);

    const release = queue.find((move) => move.source === 'release')!;
    component.isMobileWorkspaceTrayOpen.set(true);
    component.openMobileQueueMove(release);

    expect(router.navigateByUrl).toHaveBeenCalledWith('/toolkit?tab=blueprint');
    expect(component.isMobileWorkspaceTrayOpen()).toBe(false);

    const rights = queue.find((move) => move.source === 'rights')!;
    component.isMobileWorkspaceTrayOpen.set(true);
    component.openMobileQueueMove(rights);

    expect(router.navigateByUrl).toHaveBeenCalledWith('/toolkit?tab=rights');
  });

  it('completes a toolkit step from the mobile tray', async () => {
    const { component } = await createComponent();
    const toolkit = TestBed.inject(ArtistToolkitService);
    const firstRightsMove = component
      .mobileMoveQueue()
      .find((move) => move.source === 'rights')!;

    component.completeMobileQueueMove(firstRightsMove);

    expect(toolkit.isRightsTaskDone(firstRightsMove.toolkitId!)).toBe(true);
    expect(
      component
        .mobileMoveQueue()
        .find((move) => move.source === 'rights')?.toolkitId
    ).not.toBe(firstRightsMove.toolkitId);
  });

  it('returns directly to the Hub and closes workspace overlays from any route', async () => {
    const { component, router, uiService } = await createComponent('/tha-spot/game/modern-polytrack');
    component.isMobile.set(true);
    component.isSidebarOpen.set(true);
    component.isMobileWorkspaceTrayOpen.set(true);
    component.isSyncCenterOpen.set(true);
    component.navigateHome();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/hub');
    expect(component.isSidebarOpen()).toBe(false);
    expect(component.isMobileWorkspaceTrayOpen()).toBe(false);
    expect(component.isSyncCenterOpen()).toBe(false);
    expect(uiService.closeChatbot).toHaveBeenCalled();
  });

  it('uses the Hub as a back fallback on a cold deep link', async () => {
    const { component, router } = await createComponent('/mixer');
    const originalState = window.history.state;
    window.history.replaceState({ navigationId: 1 }, '');
    component.goBack();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/hub');
    window.history.replaceState(originalState, '');
  });

  it('treats password recovery as an auth route without workspace overlays', async () => {
    const { component } = await createComponent('/reset-password?token=fixture');
    expect(component.isAuthRoute()).toBe(true);
    expect(component.isFullPageMode()).toBe(true);
  });

  it('marks tha-spot as full-page mode', async () => {
    const { component } = await createComponent('/tha-spot');

    expect(component.isFullPageMode()).toBe(true);
  });

  /**
   * The Masterclass is a teaching workspace, not a Hub page. Left inside the
   * frame, a phone spent roughly 150px on the top bar and dock before the
   * guide's own header, and the floating Home pill would paint over the
   * lesson actions.
   */
  it('treats the Masterclass as a full-page workspace', async () => {
    const { component } = await createComponent(
      '/masterclass?guide=first-loop'
    );

    expect(component.isFullPageMode()).toBe(true);
    expect(component.showUniversalHomeLink()).toBe(false);
  });

  it('treats login as an auth-only full-page route', async () => {
    const { component, uiService } = await createComponent('/login');

    expect(component.isAuthRoute()).toBe(true);
    expect(component.isFullPageMode()).toBe(true);
    expect(uiService.closeChatbot).toHaveBeenCalled();
  });

  it('closes the shared assistant drawer when navigating to login', async () => {
    const { uiService, routerEvents$, router } = await createComponent('/hub');
    uiService.openChatbot();
    expect(uiService.isChatbotOpen()).toBe(true);

    router.url = '/login';
    routerEvents$.next(new NavigationEnd(1, '/hub', '/login'));

    expect(uiService.isChatbotOpen()).toBe(false);
    expect(uiService.closeChatbot).toHaveBeenCalledTimes(1);
  });

  /*
   * The login screen used to report a System Anomaly on arrival. Two causes,
   * both in the shell rather than the login form itself:
   *
   *  1. The route animation was bound to `RouterOutlet.isActivated`, which
   *     flips *after* the checked pass, so Angular reported NG0100 on every
   *     cold start.
   *  2. The persistent TV player rendered on the auth route, where there is
   *     no TV and no session to keep.
   */
  describe('login surface', () => {
    const template = readFileSync(
      join(__dirname, 'app.component.html'),
      'utf8'
    );
    const source = readFileSync(join(__dirname, 'app.component.ts'), 'utf8');

    it('drives the route animation from a signal settled before change detection', () => {
      // Reading the outlet's activation state is what made the binding change
      // mid-pass; the animation now reads the shell's own navigation signal.
      expect(source).not.toContain('outlet.isActivated');
      expect(source).toContain('activeRoutePath');
      expect(template).toContain('routeAnimState()');
      expect(template).not.toContain('routeAnimState(outlet)');
    });

    it('keeps the persistent TV player off the auth route', () => {
      // Every other shell overlay is gated the same way; the player was the
      // one surface that mounted on login.
      expect(template).toContain(
        '<app-smuve-tv-persistent-player *ngIf="!isAuthRoute()">'
      );
      expect(template).not.toContain(
        '<app-smuve-tv-persistent-player></app-smuve-tv-persistent-player>'
      );
    });
  });

  it('fades the Lab routes in without a transform for the fixed resume gate', () => {
    const source = readFileSync(join(__dirname, 'app.component.ts'), 'utf8');
    expect(source).toContain(
      "const LAB_ROUTE_PATHS = [\n  'image-video-lab',\n  'image-editor',\n  'video-editor',\n] as const;"
    );
    expect(source).toContain('const LAB_ROUTE_ENTER = LAB_ROUTE_PATHS.map');
    expect(source).toContain(
      '(LAB_ROUTE_PATHS as readonly string[]).includes(\n      this.activeRoutePath()\n    )'
    );
    const labTransition = source.slice(
      source.indexOf('transition(LAB_ROUTE_ENTER,'),
      source.indexOf("transition('* <=> *'")
    );
    expect(labTransition).toContain('opacity: 0');
    expect(labTransition).not.toContain('transform');
  });

  it('updates mobile shell state when the viewport changes', async () => {
    const { component } = await createComponent('/hub');
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 500,
    });
    component.onResize();

    expect(component.isMobile()).toBe(true);
    expect(component.isSidebarOpen()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    component.onResize();

    expect(component.isMobile()).toBe(false);
    expect(component.isSidebarOpen()).toBe(true);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('stops reacting to router events after the shell is destroyed', async () => {
    const { uiService, routerEvents$ } = await createComponent('/hub');

    uiService.setActiveViewFromRoute.mockClear();

    TestBed.resetTestingModule();
    routerEvents$.next(new NavigationEnd(1, '/strategy', '/strategy'));

    expect(uiService.setActiveViewFromRoute).not.toHaveBeenCalled();
  });

  /**
   * The Studio is a full-window DAW on every device. It used to be full-page
   * only on a phone, which left the desktop shell inside the Hub frame: at
   * 1440x900 that frame took 195px (the shell measured 705px tall) and the
   * timeline was left with 49% of the viewport, while duplicating the
   * navigation the Studio's own rail already provides. A resize must not move
   * the Studio in or out of that mode.
   */
  it('treats studio as full-page at every viewport width', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 500,
    });
    const { component } = await createComponent('/studio');

    expect(component.isMobile()).toBe(true);
    expect(component.isFullPageMode()).toBe(true);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    component.onResize();

    expect(component.isMobile()).toBe(false);
    expect(component.isFullPageMode()).toBe(true);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  /**
   * `studio-classic` is the same Studio component behind a legacy alias. It was
   * matched against `studio` only, so it rendered inside the Hub frame: on an
   * Android phone that meant 64px of app chrome in portrait and 159px in
   * landscape above the DAW, with the Studio's own bottom nav pushed past the
   * bottom of the screen.
   */
  it('treats the studio-classic alias as the same full-page Studio', async () => {
    const { component } = await createComponent('/studio-classic');

    expect(component.isFullPageMode()).toBe(true);
  });

  it('hides the floating home link on the mobile Studio shell that has its own Home tab', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 500,
    });
    const { component, uiService } = await createComponent('/studio');
    uiService.showMobileNav.set(true);

    expect(component.isFullPageMode()).toBe(true);
    expect(component.showUniversalHomeLink()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('keeps the floating home link on standalone full-page workspaces', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 500,
    });
    const { component, uiService } = await createComponent('/mixer');
    uiService.showMobileNav.set(true);

    expect(component.isFullPageMode()).toBe(true);
    expect(component.showUniversalHomeLink()).toBe(true);
    expect(component.usesInlineHomeLink()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('moves the floating Home shortcut into the drum-machine header', async () => {
    const { component } = await createComponent('/drum-machine');

    expect(component.usesInlineHomeLink()).toBe(true);
  });

  it('moves the floating Home shortcut into the performance header', async () => {
    const { component } = await createComponent('/performance');

    expect(component.usesInlineHomeLink()).toBe(true);
  });

  it('hides the floating home link on the studio landscape tier that shows the rail', async () => {
    const originalWidth = window.innerWidth;

    // 769–1024 landscape: showMobileNav() is false, so the old gate let the
    // floating link through — where it parked over the piano-roll's expand
    // button and the AI-assistant FAB. The workspace rail carries Home here.
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 844,
    });
    const { component, uiService } = await createComponent('/studio');
    uiService.showMobileNav.set(false);

    expect(component.isFullPageMode()).toBe(true);
    expect(component.showUniversalHomeLink()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('keeps the advisor FAB off the Studio shell at mobile and desktop sizes', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 844,
    });
    const { component } = await createComponent('/studio');

    expect(component.isMobile()).toBe(true);
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    component.onResize();

    expect(component.isMobile()).toBe(false);
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('keeps the advisor FAB on non-studio screens', async () => {
    const { component } = await createComponent('/hub');

    expect(component.showAdvisorFab()).toBe(true);
  });

  it('keeps the advisor FAB off the Songwriting writer and co-write tabs on a phone', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 844,
    });
    const { component } = await createComponent('/songwriting/pad');
    // It parked over the page strip and the top of the editor in landscape.
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    component.onResize();
    // Desktop has the room and keeps the header/global assistant entry point.
    expect(component.showAdvisorFab()).toBe(true);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('keeps the advisor FAB off the arcade at every width', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 844,
    });
    const { component } = await createComponent('/tha-spot');
    // It parked on the bottom-right catalog tile's name and tap target.
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1440,
    });
    component.onResize();
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('keeps the advisor FAB off the Lab timeline up to tablet width', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });
    const { component } = await createComponent('/image-video-lab');
    // It covered DELETE on the timeline toolbar and the capture tabs.
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 915,
    });
    component.onResize();
    // It covered the transport timecode in a 412px-tall viewport.
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1440,
    });
    component.onResize();
    // Desktop has room; the Advisor stays available there.
    expect(component.showAdvisorFab()).toBe(true);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('treats the image editor alias like the Lab', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });

    const { component } = await createComponent('/image-editor');
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('treats the video editor alias like the Lab', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });

    const { component } = await createComponent('/video-editor');
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('hides the advisor FAB on the phone Streaming settings form', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });
    const { component } = await createComponent('/settings/streaming');
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    component.onResize();
    expect(component.showAdvisorFab()).toBe(true);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it('hides the advisor FAB on the phone Settings page', async () => {
    const originalWidth = window.innerWidth;

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });
    const { component } = await createComponent('/settings');
    expect(component.showAdvisorFab()).toBe(false);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    component.onResize();
    expect(component.showAdvisorFab()).toBe(true);

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  });

  it.each([
    '/adaptive-profile',
    '/artist-coach',
    '/case-file',
    '/academy',
    '/hub',
    '/profile',
    '/release-pipeline',
  ])(
    'hides the advisor FAB on the phone %s surface',
    async (route) => {
      const originalWidth = window.innerWidth;

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 390,
      });
      const { component } = await createComponent(route);
      // The fixed FAB covered the middle of the evidence and coaching rows.
      expect(component.showAdvisorFab()).toBe(false);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
      expect(component.showAdvisorFab()).toBe(true);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: originalWidth,
      });
    }
  );

  /**
   * The shell's root scroll surface.
   *
   * `html, body { height: 100%; overflow-y: auto }` made <body> its own scroll
   * container while <html> stayed exactly viewport-sized, so every standard
   * scrolling mechanism — `window.scrollTo()`, `documentElement.scrollTop`, the
   * router's scroll handling — addressed a scroller that never moved. The
   * symptom was that opening a workspace from part-way down a long page kept
   * the previous offset, landing the opened surface mid-page.
   */
  describe('root scroll surface', () => {
    const styles = readFileSync(join(__dirname, '..', 'styles.css'), 'utf8');
    const config = readFileSync(join(__dirname, 'app.config.ts'), 'utf8');

    /** Declaration bodies of every rule whose selector list mentions `sel`. */
    const blocksFor = (sel: string, source = styles): string[] =>
      [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((rule) => rule[1].includes(sel))
        .map((rule) => rule[2]);

    it('scrolls the viewport instead of making <body> the scroller', () => {
      const body = blocksFor('body').join(' ');

      expect(body).toContain('overflow: visible');
      // A stray `hidden` on either axis would recompute the other to `auto` and
      // quietly make <body> a scroll container again.
      expect(body).not.toMatch(/body\s*\{[^}]*overflow[^:]*:\s*(hidden|auto)/);

      // The root keeps the scroll: the viewport is the surface, and horizontal
      // overflow stays clipped there.
      const root = blocksFor('html').join(' ');
      expect(root).toContain('overflow-y: auto');
      expect(root).toContain('overflow-x: hidden');
      expect(root).toContain('overscroll-behavior-y: none');
    });

    it('restores scroll position through the router', () => {
      expect(config).toContain('withInMemoryScrolling');
      expect(config).toContain("scrollPositionRestoration: 'enabled'");
    });
  });

  describe('sidebar drawer UX (mobile + desktop sweep)', () => {
    /** Touch helper matching the window-level listeners the shell uses. */
    const touchEvent = (x: number, y: number, sidebarTarget = true): TouchEvent =>
      ({
        touches: [{ clientX: x, clientY: y }],
        changedTouches: [{ clientX: x, clientY: y }],
        target: sidebarTarget
          ? { closest: (sel: string) => (sel === '.sidebar' ? {} : null) }
          : { closest: () => null },
      } as unknown as TouchEvent);

    const goMobile = (component: AppComponent) => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 500,
      });
      component.onResize();
    };

    it('closes the mobile drawer on a committed left swipe', async () => {
      const { component } = await createComponent('/hub');
      goMobile(component);
      component.isSidebarOpen.set(true);

      component.onSidebarTouchStart(touchEvent(300, 200));
      component.onSidebarTouchEnd(touchEvent(180, 205));

      expect(component.isSidebarOpen()).toBe(false);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
    });

    it('keeps the drawer open for small or vertical drags', async () => {
      const { component } = await createComponent('/hub');
      goMobile(component);
      component.isSidebarOpen.set(true);

      // Short, ambiguous nudge: must not close.
      component.onSidebarTouchStart(touchEvent(300, 200));
      component.onSidebarTouchEnd(touchEvent(270, 210));
      expect(component.isSidebarOpen()).toBe(true);

      // Vertical scroll inside the drawer: must not close.
      component.onSidebarTouchStart(touchEvent(300, 200));
      component.onSidebarTouchEnd(touchEvent(290, 320));
      expect(component.isSidebarOpen()).toBe(true);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
    });

    it('ignores swipes that start outside the drawer', async () => {
      const { component } = await createComponent('/hub');
      goMobile(component);
      component.isSidebarOpen.set(true);

      component.onSidebarTouchStart(touchEvent(300, 200, false));
      component.onSidebarTouchEnd(touchEvent(100, 200, false));

      expect(component.isSidebarOpen()).toBe(true);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
    });

    it('opens the drawer with a rightward swipe from the left edge', async () => {
      const { component } = await createComponent('/hub');
      goMobile(component);
      component.isSidebarOpen.set(false);

      // Contact inside the 32px edge strip, dragged rightward 120px.
      component.onSidebarTouchStart(touchEvent(12, 200, false));
      component.onSidebarTouchEnd(touchEvent(132, 205, false));
      expect(component.isSidebarOpen()).toBe(true);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
    });

    it('does not swipe-open when the gesture starts too far from the edge', async () => {
      const { component } = await createComponent('/hub');
      goMobile(component);
      component.isSidebarOpen.set(false);

      // Starts 300px in: content-owned gesture, not an edge swipe.
      component.onSidebarTouchStart(touchEvent(300, 200, false));
      component.onSidebarTouchEnd(touchEvent(420, 205, false));
      expect(component.isSidebarOpen()).toBe(false);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
    });

    it('never swipe-opens over a full-page route', async () => {
      const { component } = await createComponent('/dj');
      goMobile(component);
      component.isSidebarOpen.set(false);

      component.onSidebarTouchStart(touchEvent(12, 200, false));
      component.onSidebarTouchEnd(touchEvent(132, 205, false));
      expect(component.isSidebarOpen()).toBe(false);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
    });

    it('closes the mobile drawer with ESC but leaves the desktop sidebar alone', async () => {
      const { component } = await createComponent('/hub');

      // Desktop: sidebar open, ESC is a no-op.
      component.onEscapeKey();
      expect(component.isSidebarOpen()).toBe(true);

      goMobile(component);
      component.isSidebarOpen.set(true);
      component.onEscapeKey();
      expect(component.isSidebarOpen()).toBe(false);

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: 1280,
      });
      component.onResize();
    });

    it('desktop collapse keeps the rail mounted and hover re-opens it', async () => {
      const { component } = await createComponent('/hub');
      expect(component.isSidebarOpen()).toBe(true);

      component.toggleSidebar();
      expect(component.isSidebarOpen()).toBe(false);
      // Rail stays in the DOM for hover re-open (CSS affordance).
      expect(component.isFullPageMode()).toBe(false);

      component.toggleSidebar();
      expect(component.isSidebarOpen()).toBe(true);
    });
  });

  describe('downloaded build', () => {
    const versionReady = { type: 'VERSION_READY' };

    it('announces a waiting build instead of reloading over a live session', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component } = await createComponent('/studio', swUpdate);

      versionUpdates$.next(versionReady);

      // A DAW must not be restarted under the artist by a deployment: the
      // take, bounce or unsaved edit in flight would be gone.
      expect(component.pendingUpdate()).toBe(true);
      expect(swUpdate.activateUpdate).not.toHaveBeenCalled();

      const reload = jest
        .spyOn(component as any, 'reloadForUpdate')
        .mockImplementation(() => undefined);
      await component.applyPendingUpdate();

      expect(swUpdate.activateUpdate).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('lets the artist postpone the reload', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component } = await createComponent('/studio', swUpdate);

      versionUpdates$.next(versionReady);
      component.dismissPendingUpdate();

      expect(component.pendingUpdate()).toBe(false);
      expect(swUpdate.activateUpdate).not.toHaveBeenCalled();
    });

    it('refuses to reload over a live take and explains why', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component, notificationService } = await createComponent(
        '/studio',
        swUpdate,
      );
      TestBed.inject(SessionSafetyService).isRecording.set(true);
      versionUpdates$.next(versionReady);

      expect(component.reloadBlockedReason()).toContain('recording');

      await component.applyPendingUpdate();

      expect(swUpdate.activateUpdate).not.toHaveBeenCalled();
      expect(component.pendingUpdate()).toBe(true);
      expect(notificationService.show).toHaveBeenCalledWith(
        expect.stringContaining('recording'),
        'warning',
      );
    });

    it('refuses while the set has unsaved changes and allows it after saving', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component } = await createComponent('/studio', swUpdate);
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      versionUpdates$.next(versionReady);

      expect(component.reloadBlockedReason()).toContain('unsaved');
      await component.applyPendingUpdate();
      expect(swUpdate.activateUpdate).not.toHaveBeenCalled();

      // A save must clear the block; otherwise the update could never land.
      safety.hasUnsavedChanges.set(false);
      expect(component.reloadBlockedReason()).toBeNull();

      jest
        .spyOn(component as any, 'reloadForUpdate')
        .mockImplementation(() => undefined);
      await component.applyPendingUpdate();
      expect(swUpdate.activateUpdate).toHaveBeenCalledTimes(1);
    });

    it('refuses while a save is finishing or a take is armed', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component } = await createComponent('/studio', swUpdate);
      const safety = TestBed.inject(SessionSafetyService);

      safety.isProjectSaving.set(true);
      expect(component.reloadBlockedReason()).toContain('save is finishing');

      safety.isProjectSaving.set(false);
      safety.armedTakeCount.set(2);
      expect(component.reloadBlockedReason()).toContain('armed');

      await component.applyPendingUpdate();
      expect(swUpdate.activateUpdate).not.toHaveBeenCalled();
    });

    it('saves first and applies the update only after the save succeeds', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component } = await createComponent('/studio', swUpdate);
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      const save = jest.fn(async () => {
        safety.hasUnsavedChanges.set(false);
        return { ok: true };
      });
      safety.registerSaveHandler(save);
      versionUpdates$.next(versionReady);
      const reload = jest
        .spyOn(component as any, 'reloadForUpdate')
        .mockImplementation(() => undefined);

      expect(component.canSaveAndReload()).toBe(true);
      await component.saveAndReload();

      expect(save).toHaveBeenCalledTimes(1);
      expect(swUpdate.activateUpdate).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps the update waiting when the save is refused', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component, notificationService } = await createComponent(
        '/studio',
        swUpdate,
      );
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      safety.registerSaveHandler(
        jest.fn(async () => ({
          ok: false,
          message: 'Guest sessions are not saved.',
        })),
      );
      versionUpdates$.next(versionReady);

      await component.saveAndReload();

      expect(swUpdate.activateUpdate).not.toHaveBeenCalled();
      expect(component.pendingUpdate()).toBe(true);
      expect(notificationService.show).toHaveBeenCalledWith(
        'Guest sessions are not saved.',
        'error',
      );
    });

    it('does not reload if a take starts while the save is writing', async () => {
      const versionUpdates$ = new Subject<any>();
      const swUpdate = {
        isEnabled: true,
        versionUpdates: versionUpdates$.asObservable(),
        activateUpdate: jest.fn().mockResolvedValue(undefined),
      };
      const { component, notificationService } = await createComponent(
        '/studio',
        swUpdate,
      );
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      safety.registerSaveHandler(
        jest.fn(async () => {
          safety.isRecording.set(true);
          safety.hasUnsavedChanges.set(false);
          return { ok: true };
        }),
      );
      versionUpdates$.next(versionReady);

      await component.saveAndReload();

      expect(swUpdate.activateUpdate).not.toHaveBeenCalled();
      expect(notificationService.show).toHaveBeenCalledWith(
        expect.stringContaining('recording'),
        'warning',
      );
    });
  });

  describe('sign out', () => {
    it('signs out immediately when nothing is at risk', async () => {
      const { component, authService, dialog } = await createComponent();

      await component.signOut();

      expect(dialog.confirm).not.toHaveBeenCalled();
      expect(dialog.confirmWithAlternate).not.toHaveBeenCalled();
      expect(authService.logout).toHaveBeenCalledTimes(1);
    });

    it('offers save-and-sign-out for unsaved work', async () => {
      const { component, authService, dialog, notificationService } =
        await createComponent();
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      const save = jest.fn(async () => {
        safety.hasUnsavedChanges.set(false);
        return { ok: true };
      });
      safety.registerSaveHandler(save);
      dialog.confirmWithAlternate.mockResolvedValueOnce('confirm');

      await component.signOut();

      expect(dialog.confirm).not.toHaveBeenCalled();
      expect(dialog.confirmWithAlternate).toHaveBeenCalledWith(
        expect.objectContaining({
          confirmLabel: 'Save & sign out',
          alternateLabel: 'Sign out without saving',
          tone: 'danger',
          message: expect.stringContaining('unsaved changes'),
        }),
      );
      expect(save).toHaveBeenCalledTimes(1);
      expect(authService.logout).toHaveBeenCalledTimes(1);
      expect(notificationService.show).not.toHaveBeenCalled();
    });

    it('signs out without saving when the artist chooses to discard', async () => {
      const { component, authService, dialog } = await createComponent();
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      const save = jest.fn(async () => ({ ok: true }));
      safety.registerSaveHandler(save);
      dialog.confirmWithAlternate.mockResolvedValueOnce('alternate');

      await component.signOut();

      expect(save).not.toHaveBeenCalled();
      expect(authService.logout).toHaveBeenCalledTimes(1);
    });

    it('stays signed in and explains when the save fails', async () => {
      const { component, authService, dialog, notificationService } =
        await createComponent();
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      safety.registerSaveHandler(
        jest.fn(async () => ({
          ok: false,
          message: 'Guest sessions are not saved.',
        })),
      );
      dialog.confirmWithAlternate.mockResolvedValueOnce('confirm');

      await component.signOut();

      expect(authService.logout).not.toHaveBeenCalled();
      expect(notificationService.show).toHaveBeenCalledWith(
        'Guest sessions are not saved.',
        'error',
      );
    });

    it('honours a cancelled exit', async () => {
      const { component, authService, dialog } = await createComponent();
      TestBed.inject(SessionSafetyService).hasUnsavedChanges.set(true);
      dialog.confirmWithAlternate.mockResolvedValueOnce('cancel');

      await component.signOut();

      expect(authService.logout).not.toHaveBeenCalled();
    });

    it('uses the two-way warning for a live take, without offering a save', async () => {
      const { component, authService, dialog } = await createComponent();
      const safety = TestBed.inject(SessionSafetyService);
      safety.hasUnsavedChanges.set(true);
      safety.isRecording.set(true);
      dialog.confirm.mockResolvedValueOnce(false);

      await component.signOut();

      expect(dialog.confirmWithAlternate).not.toHaveBeenCalled();
      expect(dialog.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('take is recording'),
        }),
      );
      expect(authService.logout).not.toHaveBeenCalled();
    });
  });

  it('refreshes the offline queue when the sync center opens', async () => {
    const { component, offlineSync } = await createComponent();

    component.toggleSyncCenter();

    expect(component.isSyncCenterOpen()).toBe(true);
    expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(1);

    // Closing the panel changes nothing, so it does not pay for another read.
    component.toggleSyncCenter();
    expect(component.isSyncCenterOpen()).toBe(false);
    expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(1);
  });

  it('keeps reading the queue while the sync center stays open', async () => {
    const { component, offlineSync } = await createComponent();
    jest.useFakeTimers();
    try {
      component.toggleSyncCenter();
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(1);

      // A dead letter can land after the panel opened; the open panel keeps
      // reading instead of showing the snapshot it opened with.
      jest.advanceTimersByTime(5000);
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(5000);
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(3);

      // Closing stops the reads.
      component.toggleSyncCenter();
      jest.advanceTimersByTime(15000);
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('pauses polling while the tab is hidden and refreshes when it returns', async () => {
    const { component, offlineSync } = await createComponent();
    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    jest.useFakeTimers();
    try {
      component.toggleSyncCenter();
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(1);

      // A hidden tab stops reading; its throttled timers would tell nobody.
      visibility = 'hidden';
      jest.advanceTimersByTime(15000);
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(1);

      // Coming back reads at once, then polling resumes.
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(5000);
      expect(offlineSync.refreshQueueStatus).toHaveBeenCalledTimes(3);
    } finally {
      component.toggleSyncCenter();
      jest.useRealTimers();
      if (original) {
        Object.defineProperty(document, 'visibilityState', original);
      } else {
        delete (document as any).visibilityState;
      }
    }
  });

  it('keeps full URLs whole and humanizes smuve endpoints', async () => {
    const { component } = await createComponent();

    expect(component.endpointLabel('https://api.example.com/v1/sync?sig=abc')).toBe(
      'https://api.example.com/v1/sync?sig=abc'
    );
    expect(component.endpointLabel('http://legacy.test/queue')).toBe(
      'http://legacy.test/queue'
    );
    expect(component.endpointLabel(PROFILE_SYNC_ENDPOINT)).toBe('Profile Sync');
    expect(component.endpointLabel('/cloud/push')).toBe('Cloud Push');
  });

  it('retries a listed dead-lettered endpoint from its row', async () => {
    const { component, fixture, offlineSync } = await createComponent(
      '/hub',
      undefined,
      true
    );
    offlineSync.deadLetterCount.set(1);
    offlineSync.deadLetteredEndpoints.set(['/cloud/push']);

    component.toggleSyncCenter();
    fixture.detectChanges();

    const retry = (fixture.nativeElement as HTMLElement).querySelector(
      'button[aria-label="Retry Cloud Push"]'
    ) as HTMLButtonElement;
    expect(retry).toBeTruthy();
    retry.click();

    expect(offlineSync.retryDeadLetteredEndpoint).toHaveBeenCalledWith(
      '/cloud/push'
    );
  });

  it('names the dead-lettered endpoint in the sync panel', async () => {
    const { component, fixture, offlineSync } = await createComponent(
      '/hub',
      undefined,
      true
    );
    offlineSync.deadLetterCount.set(1);
    offlineSync.deadLetteredEndpoints.set([PROFILE_SYNC_ENDPOINT]);

    component.toggleSyncCenter();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    // A count alone leaves the artist guessing what is stuck.
    expect(text).toContain('Profile Sync');
    expect(text).not.toContain('smuve://profile-sync');
  });

  it('disables the retry button while a retry is in flight', async () => {
    const { component, fixture } = await createComponent('/hub', undefined, true);
    const database = TestBed.inject(DatabaseService) as any;
    database.cloudSyncDeadLettered.set(true);
    database.cloudSyncError.set(
      'Profile sync stopped after repeated retries. Reconnect, then retry the profile sync.'
    );
    let finishRetry!: () => void;
    database.retryProfileCloudSync.mockReturnValue(
      new Promise<void>((resolve) => {
        finishRetry = resolve;
      })
    );

    component.toggleSyncCenter();
    fixture.detectChanges();

    const retry = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button')
    ).find((button) =>
      (button.textContent ?? '').includes('Retry profile sync')
    ) as HTMLButtonElement;
    expect(retry).toBeTruthy();
    expect(retry.disabled).toBe(false);

    retry.click();
    fixture.detectChanges();
    expect(retry.disabled).toBe(true);

    finishRetry();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(retry.disabled).toBe(false);
  });

  it('shows manual retry for a dead-lettered profile sync and retries from the button', async () => {
    const { component, fixture } = await createComponent('/hub', undefined, true);
    const database = TestBed.inject(DatabaseService) as any;
    database.cloudSyncDeadLettered.set(true);
    database.cloudSyncError.set(
      'Profile sync stopped after repeated retries. Reconnect, then retry the profile sync.'
    );

    component.toggleSyncCenter();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain('Manual retry needed');
    expect(element.textContent).toContain('Reconnect, then retry');

    const retry = Array.from(element.querySelectorAll('button')).find((button) =>
      (button.textContent ?? '').includes('Retry profile sync')
    );
    expect(retry).toBeTruthy();
    retry!.click();

    expect(database.retryProfileCloudSync).toHaveBeenCalled();
  });
});
