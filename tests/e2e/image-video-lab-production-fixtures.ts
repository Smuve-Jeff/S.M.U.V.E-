import { expect, devices, type Page } from '@playwright/test';
import {
  installLayoutScanner,
  installLiveCameraStub,
  mockAppApi,
  seedAuthenticatedSession,
} from './helpers';

/**
 * Shared fixtures for the production-build Lab state checks.
 *
 * These helpers open the real production bundle and drive real clicks, camera
 * capture, live-stream API calls and socket events. Only browser boundaries
 * with no remote peer (camera tracks, RTCPeerConnection, Socket.IO server) are
 * stubbed, so the component templates and services run unchanged.
 */

const pixel7: Partial<typeof devices['Pixel 7']> = { ...devices['Pixel 7'] };
delete pixel7.defaultBrowserType;

export const productionStateProfiles = [
  {
    name: '320×800 200% phone',
    options: { ...pixel7, viewport: { width: 320, height: 800 } },
    zoom: true,
  },
  {
    name: '360×800 normal touch phone',
    options: { ...pixel7, viewport: { width: 360, height: 800 } },
    zoom: false,
  },
  {
    name: '1280×800 normal desktop',
    options: { viewport: { width: 1280, height: 800 } },
    zoom: false,
  },
];

export const setupProductionLabPage = async (page: Page) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
  await installLayoutScanner(page);
  await page.route('**/api/ai/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  );
};

export const settleLabText = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

/**
 * Open every folded Lab section in one browser-side pass. Stacked layouts
 * mount each section after its toggle is clicked, so wait for Angular to
 * apply aria-expanded before looking for the next toggle. One round trip
 * replaces a Playwright click plus fixed sleep per section.
 */
export const expandLabSections = async (page: Page) => {
  await page.evaluate(async () => {
    const selector =
      '.cinema-shell button.section-toggle[aria-expanded="false"]';
    const nextFrame = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve())
      );
    for (let index = 0; index < 40; index += 1) {
      const collapsed = document.querySelector<HTMLElement>(selector);
      if (!collapsed) return;
      collapsed.click();
      const deadline = performance.now() + 1000;
      while (
        collapsed.isConnected &&
        collapsed.getAttribute('aria-expanded') === 'false' &&
        performance.now() < deadline
      ) {
        await nextFrame();
      }
    }
  });
};

export const waitForLabReady = async (page: Page, zoom: boolean) => {
  await expect(page.locator('.cinema-resume-overlay')).toHaveCount(0, {
    timeout: 60_000,
  });
  if (zoom) {
    const client = await page.context().newCDPSession(page);
    await client.send('Page.setFontSizes', {
      fontSizes: { standard: 32, fixed: 26 },
    });
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
      )
      .toBe('32px');
  }
  await settleLabText(page);
  await expandLabSections(page);
};

export const openReadyLab = async (page: Page, zoom: boolean) => {
  await page.goto('/image-video-lab');
  await expect(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });
  await waitForLabReady(page, zoom);
};

export const tinyPng = () =>
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );

/** Add one still to the timeline through the real device upload input. */
export const uploadTimelineStill = async (page: Page) => {
  await page
    .locator('input[aria-label="Upload a video or image from this device"]')
    .setInputFiles({
      name: 'film-maker-still.png',
      mimeType: 'image/png',
      buffer: tinyPng(),
    });
  await expect(page.locator('.clip-block').first()).toBeVisible({
    timeout: 15_000,
  });
  await settleLabText(page);
};

/** Check that the Lab shell and document do not scroll sideways. */
export const expectPageOverflowFits = async (page: Page) => {
  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    return scan.pageOverflow();
  });
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

/** Let a test toggle the browser's own tab visibility and fire the real event. */
export const installTabVisibilityStub = async (page: Page) => {
  await page.addInitScript(() => {
    let hidden = false;
    (window as any).__setTabHidden = (value: boolean) => {
      hidden = value;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    Object.defineProperty(Document.prototype, 'hidden', {
      configurable: true,
      get: () => hidden,
    });
    Object.defineProperty(Document.prototype, 'visibilityState', {
      configurable: true,
      get: () => (hidden ? 'hidden' : 'visible'),
    });
  });
};

/** Count screen wake-lock requests and releases from the real UI path. */
export const installFakeWakeLock = async (page: Page) => {
  await page.addInitScript(() => {
    const scope = window as any;
    const locks: { active: boolean }[] = [];
    scope.__wakeLockRequests = 0;
    scope.__wakeLockReleases = 0;
    scope.__wakeLockActive = 0;
    scope.__wakeLockTypes = [];
    // The browser releases a screen lock when the document hides.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      for (const lock of locks) {
        if (!lock.active) continue;
        lock.active = false;
        scope.__wakeLockActive -= 1;
      }
    });
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async (type?: string) => {
          scope.__wakeLockRequests += 1;
          scope.__wakeLockTypes.push(type ?? null);
          const lock = { active: true };
          locks.push(lock);
          scope.__wakeLockActive += 1;
          return {
            release: async () => {
              scope.__wakeLockReleases += 1;
              if (!lock.active) return;
              lock.active = false;
              scope.__wakeLockActive -= 1;
            },
          };
        },
      },
    });
  });
};

/** Reuses the shared live camera stub from helpers.ts at a 640×360 feed. */
export const installProductionCamera = (page: Page) =>
  installLiveCameraStub(page, { width: 640, height: 360 });

/**
 * Four host peers, one per viewer join order:
 * 1. direct good: host candidate, 80 ms, ~2.2 Mbps;
 * 2. relay poor: relay candidate, 520 ms, ~310 kbps;
 * 3. direct caution: 140 ms, ~880 kbps (fair threshold exceeded, not poor);
 * 4. failed: connects, then fails silently so the next 4 s stats poll reports
 *    a failed peer without the browser event closing the peer first.
 */
export const installFakePeerConnections = async (page: Page) => {
  await page.addInitScript(() => {
    let peerCount = 0;
    class FakeStats {
      private rows = new Map<string, any>();
      constructor(rows: [string, any][]) {
        for (const [key, value] of rows) {
          this.rows.set(key, { ...value, id: key });
        }
      }
      forEach(cb: (value: any) => void) {
        this.rows.forEach((value) => cb(value));
      }
      get(key: string) {
        return this.rows.get(key);
      }
    }
    class FakeRTCPeerConnection {
      connectionState = 'new';
      onicecandidate: ((event: any) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      localDescription: any = null;
      private startedAt = Date.now();
      private index: number;
      private profile: 'direct-good' | 'relay-poor' | 'caution' | 'failed';
      constructor() {
        peerCount += 1;
        this.index = peerCount;
        this.profile =
          this.index === 2
            ? 'relay-poor'
            : this.index === 3
              ? 'caution'
              : this.index === 4
                ? 'failed'
                : 'direct-good';
      }
      addTrack() {
        return { replaceTrack: async () => {} };
      }
      async createOffer() {
        return {
          type: 'offer',
          sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n',
        };
      }
      async setLocalDescription(description: any) {
        this.localDescription = description;
        this.connectionState = 'connected';
        if (this.profile === 'failed') {
          setTimeout(() => {
            if (this.connectionState === 'connected') {
              this.connectionState = 'failed';
            }
          }, 700);
        }
        setTimeout(() => this.onconnectionstatechange?.(), 0);
      }
      async setRemoteDescription() {}
      async addIceCandidate() {}
      close() {
        this.connectionState = 'closed';
      }
      async getStats() {
        const relay = this.profile === 'relay-poor';
        const caution = this.profile === 'caution';
        const elapsed = Date.now() - this.startedAt;
        const base = relay ? 50_000 : caution ? 70_000 : 100_000;
        const rate = relay ? 35 : caution ? 100 : 250;
        const bytes = base + elapsed * rate;
        return new FakeStats([
          [
            'pair-1',
            {
              type: 'candidate-pair',
              state: 'succeeded',
              selected: true,
              nominated: true,
              localCandidateId: 'local-1',
              remoteCandidateId: 'remote-1',
              currentRoundTripTime: relay ? 0.52 : caution ? 0.14 : 0.08,
              bytesSent: bytes,
            },
          ],
          [
            'local-1',
            { type: 'local-candidate', candidateType: relay ? 'relay' : 'host' },
          ],
          ['remote-1', { type: 'remote-candidate', candidateType: 'host' }],
          ['rtp-video', { type: 'outbound-rtp', kind: 'video', bytesSent: bytes }],
          [
            'rtp-audio',
            { type: 'outbound-rtp', kind: 'audio', bytesSent: bytes / 10 },
          ],
        ]);
      }
    }
    (window as any).RTCPeerConnection = FakeRTCPeerConnection;
  });
};

export interface FakeLiveSocket {
  token: () => string | null;
  send: (event: string, data: unknown) => void;
}

export const seedHostAuth = async (page: Page) => {
  await page.addInitScript(() => {
    localStorage.setItem('smuve_jwt_token', 'e2e.jwt.token');
    localStorage.setItem('smuve_jwt_source', 'api');
  });
};

export const mockLiveBroadcastApi = async (page: Page) => {
  await page.route('**/live-streams/ice*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        iceServers: [{ urls: 'stun:stun.example.test:3478' }],
        turn: {
          configured: true,
          managed: true,
          available: true,
          source: 'cloudflare',
        },
      }),
    })
  );
  await page.route('**/api/users/*/live-streams', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 77,
        shareToken: 'tok-live-probe-1',
        hostId: 'user_e2e_exec',
        hostDisplayName: 'Executive Artist',
        platform: 'smuve',
        gameId: null,
        lobbyId: null,
        payload: null,
        active: true,
        startedAt: '2026-12-30T09:00:00.000Z',
        endedAt: null,
        viewerJoins: 0,
        shareUrl: 'https://smuve.live/watch/tok-live-probe-1',
      }),
    });
  });
};

/**
 * Minimal Socket.IO v4 server over Playwright's WebSocket mock. It answers the
 * Engine.IO handshake, records the host join token, and echoes host chat lines
 * back as live chat events so the production chat composer runs end to end.
 */
export const installFakeLiveSocket = async (
  page: Page
): Promise<FakeLiveSocket> => {
  let hostToken: string | null = null;
  let server: { send: (message: string) => void } | null = null;
  let echoCount = 0;
  await page.routeWebSocket(/socket\.io\//, (ws) => {
    server = { send: (message) => ws.send(message) };
    ws.send(
      '0{"sid":"e2e-engine","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}'
    );
    ws.onMessage((raw) => {
      const text = typeof raw === 'string' ? raw : raw.toString();
      if (text.startsWith('40')) {
        ws.send('40{"sid":"e2e-socket"}');
        return;
      }
      if (text === '2') {
        ws.send('3');
        return;
      }
      if (!text.startsWith('42')) return;
      try {
        const [event, data] = JSON.parse(text.slice(2));
        if (event === 'live_stream_host_join') {
          hostToken = data?.token ?? null;
        }
        if (event === 'live_stream_chat') {
          echoCount += 1;
          server?.send(
            '42' +
              JSON.stringify([
                'live_stream_chat_message',
                {
                  id: `chat-echo-${echoCount}`,
                  fromUserId: 'user_e2e_exec',
                  fromUserName: 'Executive Artist',
                  message: data?.message,
                  timestamp: Date.now(),
                },
              ])
          );
        }
      } catch {
        /* ignore non-chat frames */
      }
    });
  });
  return {
    token: () => hostToken,
    send: (event, data) => {
      if (!server) throw new Error('socket server not connected');
      server.send('42' + JSON.stringify([event, data]));
    },
  };
};

/**
 * Full broadcast fixture: fake socket plus host auth, camera, peer stats and
 * the ICE / live-stream API routes. Call before opening the Lab.
 */
export const installLiveBroadcastSession = async (
  page: Page
): Promise<FakeLiveSocket> => {
  const socket = await installFakeLiveSocket(page);
  await seedHostAuth(page);
  await installProductionCamera(page);
  await installFakePeerConnections(page);
  await mockLiveBroadcastApi(page);
  return socket;
};
