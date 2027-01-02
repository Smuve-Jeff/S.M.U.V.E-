import { test, expect, type Page } from '@playwright/test';
import {
  expectFilmMakerCancelledQueueFits,
  expectFilmMakerFailedQueueFits,
  expectFilmMakerMovieManifestFits,
  expectFilmMakerMoviePausedQueueFits,
  expectFilmMakerPausedCaptureFits,
  expectFilmMakerPartiallyRetriedQueueFits,
  expectFilmMakerPausedQueueFits,
  expectFilmMakerQuickReturnCaptureFits,
  expectFilmMakerFailedSectionFits,
  expectFilmMakerMusicManifestFits,
  expectFilmMakerMusicStitchFits,
  expectFilmMakerProductionFits,
  expectFilmMakerRetriedSectionFits,
  expectFilmMakerSkippedSectionFits,
  expectFilmMakerStitchFailureFits,
} from './image-video-lab-film-maker-fixtures';
import {
  installLiveBroadcastSession,
  openReadyLab,
  productionStateProfiles,
  settleLabText,
  setupProductionLabPage,
  tinyPng,
} from './image-video-lab-production-fixtures';

/**
 * Production-build checks for the populated Broadcast Kit, Photo Studio failure
 * replies and Film Maker delivery states. The app runs without window.ng
 * seeding: broadcast viewers and chat arrive through the socket handshake,
 * photo failures come from mocked server replies, and Film Maker queues run
 * through the real UI with only browser boundaries stubbed. Every panel is
 * measured at 320 px / 200% text, 360 px touch and 1280 px desktop.
 */

test.beforeEach(async ({ page }) => {
  await setupProductionLabPage(page);
});

const expectLiveBroadcastPopulatedFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const socket = await installLiveBroadcastSession(page);
  await openReadyLab(page, options.zoom);
  await page
    .locator('.production-mode-card')
    .filter({ hasText: 'Social Streaming' })
    .click();
  const consoleEl = page.locator('.broadcast-console');
  await expect(consoleEl).toBeVisible({ timeout: 10_000 });
  await page
    .locator('.broadcast-console button')
    .filter({ hasText: /^\s*GO LIVE\s*$/ })
    .first()
    .click();
  await expect(consoleEl).toContainText('ON AIR', { timeout: 20_000 });
  await expect(page.locator('.ai-feedback-card')).toContainText(
    'SMUVE IS LIVE',
    { timeout: 10_000 }
  );
  await expect.poll(socket.token, { timeout: 15_000 }).not.toBeNull();
  const hostToken = socket.token();

  for (const viewer of [
    { socketId: 'viewer-1', viewerName: 'Maya Chen' },
    {
      socketId: 'viewer-2',
      viewerName: 'Maya Longviewer-Name-With-A-Very-Long-Unbroken-Handle_2026',
    },
    { socketId: 'viewer-3', viewerName: 'Priya Caution' },
    { socketId: 'viewer-4', viewerName: 'Nadia Failed' },
  ]) {
    socket.send('live_stream_viewer_joined', {
      streamToken: hostToken,
      ...viewer,
    });
  }
  socket.send('live_stream_chat_message', {
    id: 'chat-in-1',
    fromUserId: 'viewer-1',
    fromUserName: 'Maya Chen',
    message:
      'Hello from the audience — this line is long enough to wrap several times at 320 pixels and 200 percent text size, including an unbroken token ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ.',
    timestamp: Date.now(),
  });
  socket.send('live_stream_chat_message', {
    id: 'chat-in-2',
    fromUserId: 'viewer-2',
    fromUserName:
      'A_Very_Long_Unbroken_Viewer_Handle_Without_Any_Spaces_2026_XYZ',
    message: 'Second line.',
    timestamp: Date.now(),
  });

  const strip = page.locator('app-live-relay-strip');
  const chat = page.locator('app-live-chat');
  const chips = strip.locator('.relay-chip');
  await expect(chips).toHaveCount(4, { timeout: 10_000 });
  await expect(chat.locator('.live-chat-line')).toHaveCount(2, {
    timeout: 10_000,
  });
  await expect(
    strip.locator('.relay-row').filter({ hasText: 'Turn Relay' }).locator('.relay-value')
  ).toHaveText('MANAGED TURN READY', { timeout: 10_000 });
  await expect(
    strip.locator('.relay-row').filter({ hasText: 'Feed Route' }).locator('.relay-value')
  ).toHaveText('2 DIRECT | 1 RELAY | 1 FAILED | 2 POOR', { timeout: 12_000 });

  await expect(chips.nth(0)).toContainText('Maya Chen · direct 80 MS', {
    timeout: 12_000,
  });
  await expect(chips.nth(0)).toHaveClass(/direct/);
  await expect(chips.nth(0)).not.toHaveClass(/poor/);
  await expect(chips.nth(0)).toContainText(/\d+\.\d MBPS/);

  await expect(chips.nth(1)).toContainText('relay 520 MS', {
    timeout: 12_000,
  });
  await expect(chips.nth(1)).toHaveClass(/relay/);
  await expect(chips.nth(1)).toHaveClass(/poor/);
  await expect(chips.nth(1).locator('.relay-flag')).toHaveText('POOR');
  await expect(chips.nth(1)).toContainText(/\d+ KBPS/);
  const poorTitle = (await chips.nth(1).getAttribute('title')) ?? '';
  expect(poorTitle).toContain('relayed through TURN');
  expect(poorTitle).toContain('high round-trip time (520 ms');
  expect(poorTitle).toContain('low bitrate');

  // Caution: a direct peer above the fair limits but below the poor limits.
  await expect(chips.nth(2)).toContainText('Priya Caution · direct 140 MS', {
    timeout: 12_000,
  });
  await expect(chips.nth(2)).toHaveClass(/direct/);
  await expect(chips.nth(2)).not.toHaveClass(/poor/);
  await expect(chips.nth(2).locator('.relay-flag')).toHaveCount(0);
  await expect(chips.nth(2)).toContainText(/\d+ KBPS/);
  const cautionTitle = (await chips.nth(2).getAttribute('title')) ?? '';
  expect(cautionTitle).toContain('elevated round-trip time (140 ms');
  expect(cautionTitle).toContain('reduced bitrate');
  expect(cautionTitle).not.toContain('high round-trip time');
  expect(cautionTitle).not.toContain('low bitrate');

  // Failed: stats polling catches the failure and flags the chip poor.
  await expect(chips.nth(3)).toContainText('Nadia Failed · failed', {
    timeout: 12_000,
  });
  await expect(chips.nth(3)).toHaveClass(/poor/);
  await expect(chips.nth(3).locator('.relay-flag')).toHaveText('POOR');
  const failedTitle = (await chips.nth(3).getAttribute('title')) ?? '';
  expect(failedTitle).toBe('connection failed');

  const healthLimits = await strip
    .locator('.relay-row')
    .filter({ hasText: 'Health Limits' })
    .locator('.relay-value')
    .innerText();
  expect(healthLimits).toMatch(/^\d+\/\d+ MS · \d+\/\d+ KBPS$/);

  const chatInput = chat.locator('input[aria-label="Live chat message"]');
  await expect(chatInput).toBeEnabled();
  await expect(chatInput).toHaveAttribute('placeholder', 'Message');
  await chatInput.fill('Host reply from the studio');
  await chat.locator('.live-chat-composer button').click();
  await expect(chat.locator('.live-chat-line')).toHaveCount(3, {
    timeout: 10_000,
  });
  await expect(chat.locator('.live-chat-line').last()).toContainText(
    'Host reply from the studio'
  );
  await expect(chatInput).toHaveValue('');
  await settleLabText(page);

  const layout = await page.evaluate(() => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const consoleEl = document.querySelector(
      '.broadcast-console'
    ) as HTMLElement | null;
    const stripEl = document.querySelector(
      'app-live-relay-strip'
    ) as HTMLElement | null;
    const chatEl = document.querySelector('app-live-chat') as HTMLElement | null;
    if (!consoleEl || !stripEl || !chatEl) {
      return { issues: ['missing populated Broadcast Kit parts'], ...scan.pageOverflow() };
    }
    if (consoleEl.scrollWidth > consoleEl.clientWidth + 1) {
      issues.push(
        `Broadcast Kit overflow sw=${consoleEl.scrollWidth} cw=${consoleEl.clientWidth}`
      );
    }
    issues.push(
      ...scan.scanChildren(consoleEl, {
        name: 'broadcast',
        boundary: consoleEl,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input, textarea, a',
      })
    );
    const consoleRect = consoleEl.getBoundingClientRect();
    for (const el of [stripEl, chatEl]) {
      const rect = el.getBoundingClientRect();
      if (rect.left < consoleRect.left - 1 || rect.right > consoleRect.right + 1) {
        issues.push(`${el.tagName.toLowerCase()} escapes console`);
      }
      if (el.scrollWidth > el.clientWidth + 1) {
        issues.push(
          `${el.tagName.toLowerCase()} overflow sw=${el.scrollWidth} cw=${el.clientWidth}`
        );
      }
    }
    const actions = [...consoleEl.querySelectorAll('.director-actions button')].map(
      (button) => ({
        text: (button.textContent ?? '').trim().replace(/\s+/g, ' '),
        disabled: (button as HTMLButtonElement).disabled,
      })
    );
    const action = (label: string) =>
      actions.find((entry) => entry.text === label);
    if (!action('GO LIVE')?.disabled) issues.push('GO LIVE is not disabled on air');
    if (action('END LIVE')?.disabled !== false) issues.push('END LIVE is not enabled on air');
    if (action('COPY VIEWER LINK')?.disabled !== false) {
      issues.push('COPY VIEWER LINK is not enabled on air');
    }
    if (!(consoleEl.textContent ?? '').includes('LIVE — COPY THE VIEWER LINK')) {
      issues.push('Broadcast Kit next step is not live');
    }
    issues.push(
      ...scan.scanChildren(stripEl, {
        name: 'relay strip',
        boundary: stripEl,
        vertical: true,
        overflow: false,
        nowrap: false,
      })
    );
    issues.push(
      ...scan.scanChildren(chatEl, {
        name: 'live chat',
        boundary: chatEl,
        vertical: false,
        overflow: false,
        nowrap: false,
        targets: 'button, input',
      })
    );
    for (const chip of [...stripEl.querySelectorAll('.relay-chip')] as HTMLElement[]) {
      if (chip.scrollWidth > chip.clientWidth + 1) {
        issues.push(`relay chip clips: ${(chip.textContent ?? '').trim()}`);
      }
    }
    const list = chatEl.querySelector('.live-chat-list') as HTMLElement | null;
    if (!list) issues.push('missing live chat list');
    else if (list.scrollWidth > list.clientWidth + 1) {
      issues.push(`live chat list overflows sw=${list.scrollWidth} cw=${list.clientWidth}`);
    }
    for (const line of [...chatEl.querySelectorAll('.live-chat-line')] as HTMLElement[]) {
      const lineRect = line.getBoundingClientRect();
      if (lineRect.left < consoleRect.left - 1 || lineRect.right > consoleRect.right + 1) {
        issues.push('live chat line escapes console');
      }
      if (line.scrollWidth > line.clientWidth + 1) {
        issues.push(`live chat line overflows sw=${line.scrollWidth} cw=${line.clientWidth}`);
      }
      for (const part of [...line.children] as HTMLElement[]) {
        const partRect = part.getBoundingClientRect();
        if (partRect.left < lineRect.left - 1 || partRect.right > lineRect.right + 1) {
          issues.push('live chat line part escapes line');
        }
        if (part.scrollWidth > part.clientWidth + 1) {
          issues.push('live chat line part overflows');
        }
      }
    }
    return {
      issues: [...new Set(issues)].slice(0, 30),
      chatCount: (chatEl.querySelector('.live-chat-count')?.textContent ?? '').trim(),
      chips: [...stripEl.querySelectorAll('.relay-chip')].map((chip) =>
        (chip.textContent ?? '').trim().replace(/\s+/g, ' ')
      ),
      routes: [...stripEl.querySelectorAll('.relay-value')].map((el) =>
        (el.textContent ?? '').trim()
      ),
      ...scan.pageOverflow(),
    };
  });
  expect(layout.issues).toEqual([]);
  expect(layout.chatCount).toBe('3');
  expect(layout.chips.length).toBe(4);
  expect(layout.chips[0]).toContain('Maya Chen · direct 80 MS');
  expect(layout.chips[1]).toContain('relay 520 MS');
  expect(layout.chips[1]).toContain('POOR');
  expect(layout.chips[2]).toContain('Priya Caution · direct 140 MS');
  expect(layout.chips[2]).not.toContain('POOR');
  expect(layout.chips[3]).toContain('Nadia Failed · failed');
  expect(layout.chips[3]).toContain('POOR');
  expect(layout.routes[0]).toBe('MANAGED TURN READY');
  expect(layout.routes[1]).toBe('2 DIRECT | 1 RELAY | 1 FAILED | 2 POOR');
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectPhotoFailureLayoutFits = async (
  page: Page,
  expectedError: string
) => {
  const layout = await page.evaluate((errorText) => {
    const scan = (window as any).__labLayoutScanner;
    const issues: string[] = [];
    const studio = document.querySelector('.photo-studio') as HTMLElement | null;
    const feedback = document.querySelector(
      '.ai-feedback-card'
    ) as HTMLElement | null;
    const aside = document.querySelector('.cinema-aside') as HTMLElement | null;
    if (!studio || !feedback || !aside) {
      return {
        issues: ['missing Photo Studio or feedback card'],
        feedbackText: '',
        ...scan.pageOverflow(),
      };
    }
    const studioRect = studio.getBoundingClientRect();
    const parentRect = studio.parentElement!.getBoundingClientRect();
    if (studioRect.left < parentRect.left - 1 || studioRect.right > parentRect.right + 1) {
      issues.push('Photo Studio escapes its column');
    }
    if (studio.scrollWidth > studio.clientWidth + 1) {
      issues.push(`Photo Studio overflow sw=${studio.scrollWidth} cw=${studio.clientWidth}`);
    }
    const buttons = [...studio.querySelectorAll('button')] as HTMLButtonElement[];
    if (buttons.length !== 2) issues.push(`photo buttons=${buttons.length}`);
    for (const button of buttons) {
      const text = (button.textContent ?? '').trim();
      const rect = button.getBoundingClientRect();
      if (rect.left < studioRect.left - 1 || rect.right > studioRect.right + 1) {
        issues.push(`photo button escapes: ${text}`);
      }
      if (button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1) {
        issues.push(`photo button clips: ${text}`);
      }
      if (button.disabled) issues.push(`photo button still busy: ${text}`);
    }
    if (studio.querySelector('img[alt="Enhanced photo"], img[alt="Cutout photo"]')) {
      issues.push('Photo Studio left a result image after a failure');
    }
    if (studio.querySelector('button')) {
      for (const button of [...studio.querySelectorAll('button')]) {
        if ((button.textContent ?? '').includes('Place on lane')) {
          issues.push('Photo Studio left a Place on lane button after a failure');
        }
      }
    }
    for (const img of [...studio.querySelectorAll('img')] as HTMLElement[]) {
      const rect = img.getBoundingClientRect();
      if (rect.left < studioRect.left - 1 || rect.right > studioRect.right + 1) {
        issues.push('Photo Studio image escapes card');
      }
    }
    issues.push(
      ...scan.scanChildren(studio, {
        name: 'Photo Studio',
        boundary: studio,
        vertical: true,
        overflow: false,
        nowrap: false,
        targets: 'button, select, input[type="file"], label',
      })
    );
    const feedbackRect = feedback.getBoundingClientRect();
    const asideRect = aside.getBoundingClientRect();
    if (feedbackRect.left < asideRect.left - 1 || feedbackRect.right > asideRect.right + 1) {
      issues.push('AI feedback escapes sidebar');
    }
    if (feedback.scrollWidth > feedback.clientWidth + 1) {
      issues.push(`AI feedback overflow sw=${feedback.scrollWidth} cw=${feedback.clientWidth}`);
    }
    const copy = feedback.querySelector('p') as HTMLElement | null;
    const feedbackText = (copy?.textContent ?? '').trim();
    if (!copy) issues.push('missing AI feedback text');
    else if (
      copy.scrollWidth > copy.clientWidth + 1 ||
      copy.scrollHeight > copy.clientHeight + 1
    ) {
      issues.push(`AI feedback text clips sw=${copy.scrollWidth} cw=${copy.clientWidth} sh=${copy.scrollHeight} ch=${copy.clientHeight}`);
    } else if (!feedbackText.includes(errorText)) {
      issues.push(`AI feedback lost error text: ${feedbackText.slice(0, 80)}`);
    }
    return {
      issues: [...new Set(issues)].slice(0, 30),
      feedbackText,
      ...scan.pageOverflow(),
    };
  }, expectedError);
  expect(layout.issues).toEqual([]);
  expect(layout.feedbackText).toContain(expectedError);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
};

const expectPhotoStudioFailuresFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  let enhanceCalls = 0;
  await page.route('**/api/ai/photo/enhance', (route) => {
    enhanceCalls += 1;
    if (enhanceCalls === 1) {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error:
            'ENHANCE_UPSTREAM_FAILED: provider rejected the upscale request because the account quota is exhausted; check Settings → AI Provider.',
        }),
      });
    }
    // Second enhance call: a plain HTML gateway page, not JSON.
    return route.fulfill({
      status: 503,
      contentType: 'text/html',
      body: '<!doctype html><html><body><h1>503 Service Unavailable</h1><p>Upstream photo relay returned a non-JSON error page.</p></body></html>',
    });
  });
  await page.route('**/api/ai/photo/cutout', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'CUTOUT_PROVIDER_ERROR_' + 'X'.repeat(90),
      }),
    })
  );
  await openReadyLab(page, options.zoom);
  await page
    .locator('input[aria-label="Load a photo for the Photo Studio"]')
    .setInputFiles({
      name: 'photo-failure.png',
      mimeType: 'image/png',
      buffer: tinyPng(),
    });
  const studio = page.locator('.photo-studio');
  const feedback = page.locator('.ai-feedback-card');
  await expect(
    studio.locator('img[alt="Photo loaded for the Photo Studio"]')
  ).toBeVisible({ timeout: 10_000 });
  const enhance = studio.locator('button').filter({ hasText: 'Enhance' });
  const cutout = studio.locator('button').filter({ hasText: 'Cut out' });

  await enhance.click();
  await expect(feedback).toContainText('ENHANCE_UPSTREAM_FAILED', {
    timeout: 10_000,
  });
  await expect(feedback).toContainText('CHECK SETTINGS');
  await expect(enhance).toBeEnabled();
  await expect(cutout).toBeEnabled();
  await expect(studio.locator('img[alt="Enhanced photo"]')).toHaveCount(0);
  await expect(studio.locator('button', { hasText: 'Place on lane' })).toHaveCount(0);
  await expectPhotoFailureLayoutFits(page, 'ENHANCE_UPSTREAM_FAILED');

  await cutout.click();
  await expect(feedback).toContainText('CUTOUT_PROVIDER_ERROR_', {
    timeout: 10_000,
  });
  await expect(feedback).toContainText('X'.repeat(40));
  await expect(studio.locator('img[alt="Cutout photo"]')).toHaveCount(0);
  await expect(enhance).toBeEnabled();
  await expect(cutout).toBeEnabled();
  await expectPhotoFailureLayoutFits(page, 'CUTOUT_PROVIDER_ERROR_');

  await enhance.click();
  await expect(feedback).toContainText('HTTP FAILURE RESPONSE FOR', {
    timeout: 10_000,
  });
  await expect(feedback).toContainText('503 SERVICE UNAVAILABLE');
  await expect(studio.locator('img[alt="Enhanced photo"]')).toHaveCount(0);
  await expect(enhance).toBeEnabled();
  await expect(cutout).toBeEnabled();
  await expectPhotoFailureLayoutFits(page, 'HTTP FAILURE RESPONSE FOR');
  expect(enhanceCalls).toBe(2);
};

for (const profile of productionStateProfiles) {
  test.describe(`Populated Broadcast Kit on ${profile.name}`, () => {
    test.use(profile.options);

    test('shows relay chips, viewer health and live chat inside the console', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectLiveBroadcastPopulatedFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Photo Studio failure replies on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps Enhance and Cut out errors inside the card and sidebar', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectPhotoStudioFailuresFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker production states on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps long section files and the blocked manifest inside the panels', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerProductionFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker skipped section on ${profile.name}`, () => {
    test.use(profile.options);

    test('shows the skipped section and blocking capture action inside the panel', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerSkippedSectionFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker stitch failure on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps the FFmpeg load error inside the stitch panel and re-enables actions', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerStitchFailureFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker music stitch on ${profile.name}`, () => {
    test.use(profile.options);

    test('shows part stitch status and keeps the FFmpeg error inside the panel', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerMusicStitchFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker failed capture on ${profile.name}`, () => {
    test.use(profile.options);

    test('shows the failed section, stopped queue and retry action inside the panel', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerFailedSectionFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker failed multi-section queue on ${profile.name}`, () => {
    test.use(profile.options);

    test('stops at the first failed section and counts the skipped remainder as planned', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerFailedQueueFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker retried section on ${profile.name}`, () => {
    test.use(profile.options);

    test('resets the queue count, unlocks the manifest and renders the section', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerRetriedSectionFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker partial retry on ${profile.name}`, () => {
    test.use(profile.options);

    test('keeps the rendered part when retry recaptures the failed and skipped parts', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerPartiallyRetriedQueueFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker paused queue on ${profile.name}`, () => {
    test.use(profile.options);

    test('pauses the active part when the tab hides and resumes it when the tab returns', async ({
      page,
    }) => {
      test.setTimeout(240_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerPausedQueueFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker paused capture on ${profile.name}`, () => {
    test.use(profile.options);

    test('pauses a single section capture when the tab hides and restarts it when the tab returns', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerPausedCaptureFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker movie manifest on ${profile.name}`, () => {
    test.use(profile.options);

    test('downloads one rendered section manifest with section wording', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerMovieManifestFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker music manifest on ${profile.name}`, () => {
    test.use(profile.options);

    test('downloads a two-part manifest with part wording', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerMusicManifestFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker quick-return capture on ${profile.name}`, () => {
    test.use(profile.options);

    test('restarts the single capture and reuses one wake lock after a quick hide and show', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerQuickReturnCaptureFits(page, {
        zoom: profile.zoom,
      });
      expect(pageErrors).toEqual([]);
    });
  });

  test.describe(`Film Maker cancelled queue on ${profile.name}`, () => {
    test.use(profile.options);

    test('stops after the current part and counts the skipped remainder as planned', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerCancelledQueueFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}

// A movie section is a fixed 120 s real-time capture, so the paused movie
// queue only runs on desktop. The 320px/200% and 360px touch profiles already
// cover the same paused panel in the music paused queue, whose short parts run
// the identical queue machinery.
for (const profile of productionStateProfiles.filter(
  (entry) => entry.options.viewport?.width === 1280
)) {
  test.describe(`Film Maker movie paused queue on ${profile.name}`, () => {
    test.use(profile.options);

    test('pauses the active section when the tab hides and resumes it when the tab returns', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await expectFilmMakerMoviePausedQueueFits(page, { zoom: profile.zoom });
      expect(pageErrors).toEqual([]);
    });
  });
}
