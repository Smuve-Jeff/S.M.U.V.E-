import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { UIService } from './ui.service';
import { UserProfileService } from './user-profile.service';

describe('UIService responsive breakpoints', () => {
  let service: UIService;

  const originalMatchMedia = window.matchMedia;

  const setViewport = (width: number, height: number, touch = false) => {
    Object.defineProperty(window, 'innerWidth', {
      value: width,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'innerHeight', {
      value: height,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches:
          query === '(pointer: coarse)'
            ? touch
            : query === '(orientation: portrait)'
              ? height >= width
              : false,
        media: query,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      }),
    });
    window.dispatchEvent(new Event('resize'));
  };

  afterEach(() => {
    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    } else {
      delete (window as any).matchMedia;
    }
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { navigateByUrl: jest.fn() } },
        {
          provide: UserProfileService,
          useValue: { profile: () => null, updateProfile: jest.fn() },
        },
      ],
    });
    service = TestBed.inject(UIService);
  });

  it('defaults beginner mode when the store is unreadable at construction', () => {
    const getItem = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('storage blocked');
      });

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { navigateByUrl: jest.fn() } },
        {
          provide: UserProfileService,
          useValue: { profile: () => null, updateProfile: jest.fn() },
        },
      ],
    });

    let blocked: UIService | null = null;
    expect(() => {
      blocked = TestBed.inject(UIService);
    }).not.toThrow();
    expect(blocked!.beginnerMode()).toBe(true);

    getItem.mockRestore();
  });

  it('enables the compact mobile shell on phones (≤768px)', () => {
    setViewport(400, 800);

    expect(service.isCompactMobile()).toBe(true);
    expect(service.isPortraitTablet()).toBe(false);
    expect(service.showMobileNav()).toBe(true);
  });

  it('enables the mobile nav for touch portrait tablets (769–1024px, portrait)', () => {
    setViewport(900, 1200, true);

    expect(service.isCompactMobile()).toBe(false);
    expect(service.isPortraitTablet()).toBe(true);
    expect(service.showMobileNav()).toBe(true);
  });

  it('counts a square touch window as portrait, matching CSS orientation', () => {
    setViewport(900, 900, true);

    expect(service.isCompactMobile()).toBe(false);
    expect(service.isPortraitTablet()).toBe(true);
    expect(service.showMobileNav()).toBe(true);
  });

  it('keeps the desktop shell for a desktop Chrome portrait window with a mouse', () => {
    setViewport(900, 1200, false);

    expect(service.isCompactMobile()).toBe(false);
    expect(service.isPortraitTablet()).toBe(false);
    expect(service.showMobileNav()).toBe(false);
  });

  it('enables the compact shell on touch landscape phones (769–932px landscape)', () => {
    setViewport(844, 390, true);

    expect(service.isCompactMobile()).toBe(true);
    expect(service.isPortraitTablet()).toBe(false);
    expect(service.showMobileNav()).toBe(true);
  });

  it('keeps the desktop shell for a desktop Chrome landscape window in the 932px tier', () => {
    setViewport(900, 600, false);

    expect(service.isCompactMobile()).toBe(false);
    expect(service.isPortraitTablet()).toBe(false);
    expect(service.showMobileNav()).toBe(false);
  });

  it('keeps the desktop shell for landscape tablets (wider than tall)', () => {
    setViewport(1024, 768, true);

    expect(service.isCompactMobile()).toBe(false);
    expect(service.isPortraitTablet()).toBe(false);
    expect(service.showMobileNav()).toBe(false);
  });

  it('keeps the desktop shell above 1024px', () => {
    setViewport(1440, 900, true);

    expect(service.isCompactMobile()).toBe(false);
    expect(service.isPortraitTablet()).toBe(false);
    expect(service.showMobileNav()).toBe(false);
  });

  it('falls back to geometry and touch points when matchMedia is missing', () => {
    delete (window as any).matchMedia;
    const originalTouchPoints = Object.getOwnPropertyDescriptor(
      navigator,
      'maxTouchPoints',
    );
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 5,
      configurable: true,
    });

    try {
      Object.defineProperty(window, 'innerWidth', {
        value: 900,
        configurable: true,
      });
      Object.defineProperty(window, 'innerHeight', {
        value: 900,
        configurable: true,
      });
      window.dispatchEvent(new Event('resize'));

      expect(service.isPortraitTablet()).toBe(true);
      expect(service.showMobileNav()).toBe(true);
    } finally {
      if (originalTouchPoints) {
        Object.defineProperty(navigator, 'maxTouchPoints', originalTouchPoints);
      } else {
        delete (navigator as any).maxTouchPoints;
      }
    }
  });
});

describe('UIService assistant drawer state', () => {
  let service: UIService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { navigateByUrl: jest.fn() } },
        {
          provide: UserProfileService,
          useValue: { profile: () => null, updateProfile: jest.fn() },
        },
      ],
    });
    service = TestBed.inject(UIService);
  });

  it('keeps the legacy and canonical names on the same signal', () => {
    expect(service.isChatbotOpen).toBe(service.showChatbot);

    service.showChatbot.set(true);

    expect(service.isChatbotOpen()).toBe(true);
  });

  it('opens and closes the shared assistant drawer idempotently', () => {
    service.openChatbot();
    service.openChatbot();
    expect(service.isChatbotOpen()).toBe(true);

    service.closeChatbot();
    service.closeChatbot();
    expect(service.isChatbotOpen()).toBe(false);
  });

  it('toggles the shared assistant drawer in both directions', () => {
    service.toggleChatbot();
    expect(service.isChatbotOpen()).toBe(true);

    service.toggleChatbot();
    expect(service.isChatbotOpen()).toBe(false);
  });

  it('opens the console with a queued question and hands it over once', () => {
    service.askChatbot('  Work the Mix Bus room.  ');

    expect(service.isChatbotOpen()).toBe(true);
    expect(service.pendingChatPrompt()).toBe('Work the Mix Bus room.');
    expect(service.takePendingChatPrompt()).toBe('Work the Mix Bus room.');
    // A second caller must not replay the same question.
    expect(service.takePendingChatPrompt()).toBeNull();
  });

  it('bounds a queued question to the AI request budget', () => {
    service.askChatbot('x'.repeat(5000));

    expect(service.pendingChatPrompt()?.length).toBe(2800);
  });
});

describe('UIService with blocked storage', () => {
  let service: UIService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { navigateByUrl: jest.fn() } },
        {
          provide: UserProfileService,
          useValue: { profile: () => null, updateProfile: jest.fn() },
        },
      ],
    });
    service = TestBed.inject(UIService);
  });

  it('tracks recent and pinned workspaces in memory when writes are blocked', () => {
    const setItem = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('storage blocked');
      });
    const mode = service.getViewModes().find((view) => view !== 'login')!;

    try {
      expect(() => service.recordRecentView(mode)).not.toThrow();
      expect(() => service.togglePinnedView(mode)).not.toThrow();
    } finally {
      setItem.mockRestore();
    }

    expect(service.recentViewModes()).toContain(mode);
    expect(service.pinnedViewModes()).toContain(mode);
  });
});
