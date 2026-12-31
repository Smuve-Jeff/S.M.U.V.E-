import { expect, devices, type Locator, type Page } from '@playwright/test';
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
  for (let index = 0; index < 24; index += 1) {
    const collapsed = page.locator(
      '.cinema-shell button.section-toggle[aria-expanded="false"]'
    );
    if ((await collapsed.count()) === 0) break;
    await collapsed.first().evaluate((el: HTMLElement) => el.click());
    await page.waitForTimeout(50);
  }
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

// ── Film Maker production helpers ──────────────────────────────────────────

/**
 * Deterministic WebCodecs boundary: `VideoEncoder.isConfigSupported` refuses
 * every candidate while `__videoEncodeAllowed` is false, so the real
 * frame-locked path reports the unsupported-browser failure. When a test
 * allows encoding, the stub emits real EncodedVideoChunk objects so the
 * frame-locked loop and WebM muxer complete quickly without a codec.
 */
export const installFakeVideoEncoder = async (page: Page) => {
  await page.addInitScript(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = false;
    scope.__videoEncodeDelayMs = 0;
    class FakeVideoEncoder {
      pending = 0;
      output: (chunk: any, meta?: any) => void;
      error: (error: any) => void;
      static async isConfigSupported(config: any) {
        return { supported: scope.__videoEncodeAllowed === true, config };
      }
      constructor(init: any) {
        this.output = init.output;
        this.error = init.error;
      }
      get encodeQueueSize() {
        return this.pending;
      }
      configure() {}
      encode(frame: any, options?: any) {
        scope.__encodedFrames = (scope.__encodedFrames ?? 0) + 1;
        const chunk = new EncodedVideoChunk({
          type: options?.keyFrame ? 'key' : 'delta',
          timestamp: frame.timestamp,
          duration: frame.duration,
          data: new Uint8Array([0x12, 0x34, 0x56]),
        });
        this.pending += 1;
        const emit = () => {
          this.pending -= 1;
          this.output(chunk, undefined);
        };
        const delay = Number(scope.__videoEncodeDelayMs) || 0;
        if (delay > 0) setTimeout(emit, delay);
        else emit();
      }
      async flush() {
        while (this.pending > 0) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }
      close() {}
    }
    scope.VideoEncoder = FakeVideoEncoder;
  });
};

/** Open Film Maker on an already-ready Lab page and wait for its rows. */
export const launchFilmMaker = async (page: Page): Promise<Locator> => {
  await page.locator('.film-maker-launch').click();
  const film = page.locator('.film-maker');
  await expect(film).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.film-maker-row').first()).toBeVisible({
    timeout: 10_000,
  });
  return film;
};

/** Open the Lab, add one still to the timeline and open Film Maker. */
export const openFilmMaker = async (
  page: Page,
  zoom: boolean
): Promise<Locator> => {
  await openReadyLab(page, zoom);
  await uploadTimelineStill(page);
  return launchFilmMaker(page);
};

const setFilmMakerStartFromEnd = async (
  film: Locator,
  secondsFromEnd: number
) => {
  const startInput = film.locator(
    'input[aria-label="Film Maker export start in seconds"]'
  );
  const max = Number(await startInput.getAttribute('max'));
  expect(max).toBeGreaterThan(secondsFromEnd);
  await startInput.fill(String(max - secondsFromEnd));
};

export const collectFilmMakerLayout = (page: Page) =>
  page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const film = document.querySelector('.film-maker') as HTMLElement | null;
    const shell = document.querySelector('.cinema-shell') as HTMLElement | null;
    if (!film || !shell) {
      return { issues: ['missing Film Maker'], ...scan.pageOverflow() };
    }
    const shellRect = shell.getBoundingClientRect();
    if (film.scrollWidth > film.clientWidth + 1) {
      issues.push(`film-maker overflow sw=${film.scrollWidth} cw=${film.clientWidth}`);
    }
    for (const selector of [
      '.film-maker-head',
      '.film-maker-panel',
      '.film-maker-readiness',
      '.film-maker-meta',
      '.film-maker-meta span[role="status"]',
      '.film-maker-file-list',
      '.film-maker-file-list li',
      '.film-maker-list',
    ]) {
      for (const el of [...film.querySelectorAll(selector)] as HTMLElement[]) {
        const rect = el.getBoundingClientRect();
        if (rect.left < shellRect.left - 1 || rect.right > shellRect.right + 1) {
          issues.push(`${selector} escapes shell`);
        }
        if (el.scrollWidth > el.clientWidth + 1) {
          issues.push(`${selector} overflow sw=${el.scrollWidth} cw=${el.clientWidth}`);
        }
      }
    }
    issues.push(
      ...scan.scanChildren(film, {
        name: 'film maker',
        boundary: film,
        escapeTolerance: 2,
        overflow: false,
        nowrap: false,
        buttonText: false,
      })
    );
    for (const panel of [...film.querySelectorAll('.film-maker-panel')] as HTMLElement[]) {
      issues.push(
        ...scan.scanChildren(panel, {
          name: 'film-maker panel',
          boundary: panel,
          escapeTolerance: 2,
          overflow: false,
          nowrap: false,
          buttonText: false,
        })
      );
    }
    for (const row of [...film.querySelectorAll('.film-maker-file-list li')] as HTMLElement[]) {
      const rowRect = row.getBoundingClientRect();
      for (const span of [...row.querySelectorAll('span')] as HTMLElement[]) {
        const rect = span.getBoundingClientRect();
        if (rect.left < rowRect.left - 2 || rect.right > rowRect.right + 2) {
          issues.push('file row child escapes row');
        }
        if (span.scrollWidth > span.clientWidth + 1 || span.scrollHeight > span.clientHeight + 1) {
          issues.push('file row child clips');
        }
      }
    }
    for (const el of [
      ...film.querySelectorAll(
        '.film-maker-primary, .film-maker-secondary, .film-maker-close, .film-maker-bulk button, .film-maker-row'
      ),
    ] as HTMLElement[]) {
      const rect = el.getBoundingClientRect();
      if (rect.left < shellRect.left - 1 || rect.right > shellRect.right + 1) {
        issues.push(`control escapes shell: ${(el.textContent ?? '').trim().slice(0, 30)}`);
      }
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
        issues.push(`control clips: ${(el.textContent ?? '').trim().slice(0, 30)}`);
      }
    }
    const readinessEl = film.querySelector('.film-maker-readiness') as HTMLElement | null;
    const statusEl = film.querySelector(
      '.film-maker-meta span[role="status"]'
    ) as HTMLElement | null;
    if (readinessEl && readinessEl.scrollWidth > readinessEl.clientWidth + 1) {
      issues.push(`readiness overflow sw=${readinessEl.scrollWidth} cw=${readinessEl.clientWidth}`);
    }
    if (!statusEl) issues.push('missing stitch status');
    else if (statusEl.scrollWidth > statusEl.clientWidth + 1) {
      issues.push(`stitch status overflow sw=${statusEl.scrollWidth} cw=${statusEl.clientWidth}`);
    }
    return {
      issues: [...new Set(issues)].slice(0, 30),
      readiness: (readinessEl?.textContent ?? '').trim().replace(/\s+/g, ' '),
      stitchStatus: (statusEl?.textContent ?? '').trim(),
      fileRows: film.querySelectorAll('.film-maker-file-list li').length,
      rows: film.querySelectorAll('.film-maker-row').length,
      ...scan.pageOverflow(),
    };
  });

export const expectFilmMakerProductionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const longFile =
    'smuve_film_section_UNBROKEN_FILENAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.mp4';
  const film = await openFilmMaker(page, options.zoom);
  const rowCount = await page.locator('.film-maker-row').count();
  expect(rowCount).toBeGreaterThan(0);
  const queueButton = film
    .locator('.film-maker-panel')
    .first()
    .locator('.film-maker-primary');
  await expect(queueButton).toContainText(/QUEUE \d+ (SECTION|SECTIONS)/);

  const stitchInput = page.locator('.film-maker-file input[type="file"]');
  await stitchInput.setInputFiles([
    { name: longFile, mimeType: 'video/mp4', buffer: Buffer.from('aaa') },
    {
      name: `second_${longFile}`,
      mimeType: 'video/mp4',
      buffer: Buffer.from('bbb'),
    },
  ]);
  await expect(page.locator('.film-maker-file-list li')).toHaveCount(2);
  await expect(
    page.locator('.film-maker-file-list li').first()
  ).toContainText('UNBROKEN_FILENAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  const stitchStatus = film.locator('.film-maker-meta span[role="status"]');
  await expect(stitchStatus).toHaveText('2 SECTIONS READY TO STITCH.');
  await expect(
    film.locator('.film-maker-panel[aria-label="Stitch sections"] .film-maker-primary')
  ).toBeEnabled();

  // Queueing the offered sections records them as pending, so the manifest
  // readiness line appears without seeding component state.
  await queueButton.click();
  const readiness = film.locator('.film-maker-readiness');
  await expect(readiness).toBeVisible({ timeout: 10_000 });
  await expect(readiness).toContainText('MANIFEST BLOCKED:');
  await expect(queueButton).toContainText(/QUEUE \d+\/\d+/);
  await settleLabText(page);

  const layout = await collectFilmMakerLayout(page);
  expect(layout.issues).toEqual([]);
  expect(layout.readiness).toContain('MANIFEST BLOCKED:');
  expect(layout.stitchStatus).toBe('2 SECTIONS READY TO STITCH.');
  expect(layout.fileRows).toBe(2);
  expect(layout.rows).toBe(rowCount);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

export const expectFilmMakerSkippedSectionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const film = await openFilmMaker(page, options.zoom);
  const rows = await page.locator('.film-maker-row').count();
  expect(rows).toBeGreaterThan(1);
  await page.locator('.film-maker-row input[type="checkbox"]').first().uncheck();
  const queueButton = film
    .locator('.film-maker-panel')
    .first()
    .locator('.film-maker-primary');
  await expect(queueButton).toHaveText(`QUEUE ${rows - 1} SECTIONS`);
  await queueButton.click();
  const readiness = film.locator('.film-maker-readiness');
  await expect(readiness).toBeVisible({ timeout: 10_000 });
  await expect(readiness).toContainText(
    'Part 1 was not captured (skipped).'
  );
  await expect(queueButton).toContainText(/QUEUE 0\/\d+/);
  await expect(film.locator('.film-maker-retry')).toHaveText(
    'CAPTURE 1 BLOCKING SECTION'
  );
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expect(layout.issues).toEqual([]);
  expect(layout.readiness).toContain(
    'MANIFEST BLOCKED: Part 1 was not captured (skipped).'
  );
  expect(layout.rows).toBeGreaterThan(0);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const openFilmMakerForFailedCapture = async (
  page: Page,
  options: { zoom: boolean },
  startSecondsFromEnd: number
) => {
  // Simulate a browser that exposes WebCodecs but has no VP9 or VP8 encoder.
  // The frame-locked capture path runs, then the real encoder setup fails and
  // the queue records the section as failed.
  await installFakeVideoEncoder(page);
  const film = await openFilmMaker(page, options.zoom);
  await setFilmMakerStartFromEnd(film, startSecondsFromEnd);
  return film;
};

export const expectFilmMakerFailedSectionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  // Keep the last second as the only offered section so the real-time audio
  // pass finishes quickly before the encoder failure is reported.
  const film = await openFilmMakerForFailedCapture(page, options, 1);
  await expect(page.locator('.film-maker-row')).toHaveCount(1, {
    timeout: 10_000,
  });
  const queueButton = film
    .locator('.film-maker-panel')
    .first()
    .locator('.film-maker-primary');
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await queueButton.click();

  const readiness = film.locator('.film-maker-readiness');
  await expect(readiness).toHaveText('MANIFEST BLOCKED: Part 1 failed to render.', {
    timeout: 20_000,
  });
  const retry = film.locator('.film-maker-retry');
  await expect(retry).toHaveText('CAPTURE 1 BLOCKING SECTION');
  await expect(retry).toBeEnabled();
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await expect(queueButton).toBeEnabled();
  await expect(
    film.locator('.film-maker-panel').first().locator('.film-maker-meta button')
  ).toBeDisabled();
  const feedback = page.locator('.ai-feedback-card');
  await expect(feedback).toContainText(
    'FRAME-LOCKED EXPORT FAILED: THIS BROWSER CANNOT ENCODE VP9 OR VP8 VIDEO.'
  );
  await expect(feedback).toContainText(
    'EXPORT QUEUE STOPPED AT SECTION 1 OF 1.'
  );
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expect(layout.issues).toEqual([]);
  expect(layout.readiness).toBe('MANIFEST BLOCKED: Part 1 failed to render.');
  expect(layout.rows).toBe(1);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

export const expectFilmMakerFailedQueueFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  // Start 121 seconds before the end: the queue offers one 120 s section and
  // a final 1 s section. With no audio recorder, the encoder failure stops the
  // queue before the long first section can record audio.
  const film = await openFilmMakerForFailedCapture(page, options, 121);
  await expect(page.locator('.film-maker-row')).toHaveCount(2, {
    timeout: 10_000,
  });
  const queuePanel = film.locator('.film-maker-panel').first();
  const queueButton = queuePanel.locator('.film-maker-primary');
  await expect(queueButton).toHaveText('QUEUE 2 SECTIONS');
  await page.evaluate(() => {
    (window as any).MediaRecorder = undefined;
  });
  await queueButton.click();

  const readiness = film.locator('.film-maker-readiness');
  await expect(readiness).toHaveText(
    'MANIFEST BLOCKED: Part 1 failed to render. +1 MORE ISSUE.',
    { timeout: 20_000 }
  );
  // Section 2 was queued and became skipped; both sections stay planned.
  await expect(queuePanel.locator('.film-maker-meta span').first()).toHaveText(
    '0 / 2 RENDERED'
  );
  const retry = film.locator('.film-maker-retry');
  await expect(retry).toHaveText('CAPTURE 2 BLOCKING SECTIONS');
  await expect(retry).toBeEnabled();
  await expect(queueButton).toHaveText('QUEUE 2 SECTIONS');
  await expect(queueButton).toBeEnabled();
  await expect(queuePanel.locator('.film-maker-meta button')).toBeDisabled();
  const feedback = page.locator('.ai-feedback-card');
  await expect(feedback).toContainText(
    'FRAME-LOCKED EXPORT FAILED: THIS BROWSER CANNOT ENCODE VP9 OR VP8 VIDEO.'
  );
  await expect(feedback).toContainText(
    'EXPORT QUEUE STOPPED AT SECTION 1 OF 2.'
  );
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expect(layout.issues).toEqual([]);
  expect(layout.readiness).toBe(
    'MANIFEST BLOCKED: Part 1 failed to render. +1 MORE ISSUE.'
  );
  expect(layout.rows).toBe(2);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

export const expectFilmMakerStitchFailureFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  // Simulate an unreachable FFmpeg CDN so the real stitch button and service
  // catch run without downloading the 30 MB wasm core.
  await page.route('**/ffmpeg-core*', (route) => route.abort('failed'));
  await openReadyLab(page, options.zoom);
  await uploadTimelineStill(page);
  const film = await launchFilmMaker(page);
  const stitchInput = page.locator('.film-maker-file input[type="file"]');
  await stitchInput.setInputFiles([
    { name: 'part-001.mp4', mimeType: 'video/mp4', buffer: Buffer.from('aaa') },
    { name: 'part-002.mp4', mimeType: 'video/mp4', buffer: Buffer.from('bbb') },
  ]);
  const stitchPanel = film.locator(
    '.film-maker-panel[aria-label="Stitch sections"]'
  );
  const stitchButton = stitchPanel.locator('.film-maker-primary');
  await expect(stitchButton).toBeEnabled();
  await stitchButton.click();
  const stitchStatus = stitchPanel.locator('.film-maker-meta span[role="status"]');
  await expect(stitchStatus).toHaveText(
    'THE FFMPEG CORE COULD NOT LOAD. CHECK THE CONNECTION AND RETRY.',
    { timeout: 15_000 }
  );
  await expect(stitchButton).toBeEnabled();
  await expect(stitchButton).toHaveText('STITCH TO MP4');
  await expect(
    stitchPanel.locator('.film-maker-secondary').filter({ hasText: 'CLEAR' })
  ).toBeEnabled();
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expect(layout.issues).toEqual([]);
  expect(layout.stitchStatus).toBe(
    'THE FFMPEG CORE COULD NOT LOAD. CHECK THE CONNECTION AND RETRY.'
  );
  expect(layout.readiness).toBe('');
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

/** Retry the failed final second and confirm the queue and count reset. */
export const expectFilmMakerRetriedSectionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  const film = await openFilmMakerForFailedCapture(page, options, 1);
  await page.locator('select[aria-label="Export codec"]').selectOption('webm');
  await page
    .locator('select[aria-label="Export resolution"]')
    .selectOption('1080p');
  await expect(page.locator('.film-maker-row')).toHaveCount(1, {
    timeout: 10_000,
  });
  const queuePanel = film.locator('.film-maker-panel').first();
  const queueButton = queuePanel.locator('.film-maker-primary');
  const meta = queuePanel.locator('.film-maker-meta span').first();
  const manifestButton = queuePanel.locator('.film-maker-meta button');
  const readiness = film.locator('.film-maker-readiness');
  const feedback = page.locator('.ai-feedback-card');
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await page.evaluate(() => {
    (window as any).MediaRecorder = undefined;
  });
  await queueButton.click();

  await expect(readiness).toHaveText('MANIFEST BLOCKED: Part 1 failed to render.', {
    timeout: 20_000,
  });
  await expect(meta).toHaveText('0 / 1 RENDERED');
  const retry = film.locator('.film-maker-retry');
  await expect(retry).toHaveText('CAPTURE 1 BLOCKING SECTION');
  await expect(retry).toBeEnabled();
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await expect(queueButton).toBeEnabled();
  await expect(manifestButton).toBeDisabled();
  await expect(feedback).toContainText(
    'FRAME-LOCKED EXPORT FAILED: THIS BROWSER CANNOT ENCODE VP9 OR VP8 VIDEO.'
  );
  await expect(feedback).toContainText(
    'EXPORT QUEUE STOPPED AT SECTION 1 OF 1.'
  );

  // Let the stub encode the retry, paced so the running queue state is visible.
  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeDelayMs = 40;
  });
  await retry.click();
  // The retry resets the queue counter and keeps the queue locked while it runs.
  await expect(queueButton).toHaveText('QUEUE 0/1');
  await expect(queueButton).toBeDisabled();

  await expect(meta).toHaveText('1 / 1 RENDERED', { timeout: 20_000 });
  await expect(readiness).toHaveCount(0);
  await expect(film.locator('.film-maker-retry')).toHaveCount(0);
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await expect(queueButton).toBeEnabled();
  await expect(manifestButton).toBeEnabled();
  await expect(feedback).toContainText(
    'EXPORT QUEUE COMPLETE: 1 SECTION DOWNLOADED. DOWNLOAD THE MANIFEST BEFORE STITCHING.'
  );
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expect(layout.issues).toEqual([]);
  expect(layout.readiness).toBe('');
  expect(layout.rows).toBe(1);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(downloads).toHaveLength(1);
  expect(downloads[0]).toMatch(
    /^smuve_movie_movie-cinema-4k_\d{8}_\d{6}_part-001_1-59-59\.webm$/
  );
};

/**
 * Cancel a running two-part Music Video Maker queue. Four-bar parts (≈ 7 s)
 * after a 15 s cutdown keep each real capture pass short; without timeline
 * clips the programme paint stays cheap, and the stop still lands while part 1
 * is encoding.
 */
export const expectFilmMakerCancelledQueueFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await installFakeVideoEncoder(page);
  await openReadyLab(page, options.zoom);
  await page
    .locator('.production-mode-card')
    .filter({ hasText: /MUSIC VIDEOS/i })
    .first()
    .click();
  await page
    .locator('button[aria-label="Arm Pre-roll / Trailer cutdown"]')
    .click();
  await page.locator('select[aria-label="Export codec"]').selectOption('webm');
  await page
    .locator('select[aria-label="Export resolution"]')
    .selectOption('1080p');
  const film = await launchFilmMaker(page);
  await film
    .locator('select[aria-label="Bars per Music Video Maker part"]')
    .selectOption('4');
  await expect(page.locator('.film-maker-row')).toHaveCount(2, {
    timeout: 10_000,
  });
  const queuePanel = film.locator('.film-maker-panel').first();
  const queueButton = queuePanel.locator('.film-maker-primary');
  await expect(queueButton).toHaveText('QUEUE 2 PARTS');
  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeDelayMs = 12;
    scope.MediaRecorder = undefined;
  });

  await queueButton.click();
  const stop = page
    .locator('.export-queue-stop')
    .filter({ hasText: /^\s*STOP\s*$/ });
  await expect(stop).toBeVisible({ timeout: 5_000 });
  await stop.click();
  const feedback = page.locator('.ai-feedback-card');
  await expect(feedback).toContainText(
    'EXPORT QUEUE WILL STOP AFTER THE CURRENT PART.'
  );
  await expect(feedback).toContainText(
    'EXPORT QUEUE STOPPED AFTER 1 OF 2 PARTS.',
    { timeout: 60_000 }
  );
  await expect(stop).toHaveCount(0);
  const readiness = film.locator('.film-maker-readiness');
  await expect(readiness).toHaveText(
    'MANIFEST BLOCKED: Part 2 was not captured (skipped).'
  );
  // Part 2 was queued and became skipped; both parts stay planned.
  await expect(queuePanel.locator('.film-maker-meta span').first()).toHaveText(
    '1 / 2 RENDERED'
  );
  await expect(queueButton).toHaveText('QUEUE 2 PARTS');
  await expect(queueButton).toBeEnabled();
  const retry = film.locator('.film-maker-retry');
  await expect(retry).toHaveText('CAPTURE 1 BLOCKING PART');
  await expect(retry).toBeEnabled();
  await expect(queuePanel.locator('.film-maker-meta button')).toBeDisabled();
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expect(layout.issues).toEqual([]);
  expect(layout.readiness).toBe(
    'MANIFEST BLOCKED: Part 2 was not captured (skipped).'
  );
  expect(layout.rows).toBe(2);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(downloads).toHaveLength(1);
  expect(downloads[0]).toMatch(
    /^smuve_music_music-video-master_\d{8}_\d{6}_part-001_0-00\.webm$/
  );
};
