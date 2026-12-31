import { test, expect, type Page } from '@playwright/test';
import {
  installLiveBroadcastSession,
  openReadyLab,
  productionStateProfiles,
  settleLabText,
  setupProductionLabPage,
  tinyPng,
  uploadTimelineStill,
} from './image-video-lab-production-fixtures';

/**
 * Production-build checks for the populated Broadcast Kit and Photo Studio
 * failure states. The app runs without window.ng seeding: broadcast viewers
 * and chat arrive through the socket handshake, and photo failures come from
 * mocked server replies. Every panel is measured at 320 px / 200% text, 360 px
 * touch and 1280 px desktop.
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

const collectFilmMakerLayout = (page: Page) =>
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

const expectFilmMakerProductionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const longFile =
    'smuve_film_section_UNBROKEN_FILENAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.mp4';
  await openReadyLab(page, options.zoom);
  await uploadTimelineStill(page);
  await page.locator('.film-maker-launch').click();
  const film = page.locator('.film-maker');
  await expect(film).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.film-maker-row').first()).toBeVisible({
    timeout: 10_000,
  });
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

const expectFilmMakerSkippedSectionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await openReadyLab(page, options.zoom);
  await uploadTimelineStill(page);
  await page.locator('.film-maker-launch').click();
  const film = page.locator('.film-maker');
  await expect(film).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.film-maker-row').first()).toBeVisible({
    timeout: 10_000,
  });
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
  await page.addInitScript(() => {
    const Native = (window as any).VideoEncoder;
    if (typeof Native === 'function') {
      (window as any).VideoEncoder = class extends Native {
        static async isConfigSupported(config: any) {
          return { supported: false, config };
        }
      };
    }
  });
  await openReadyLab(page, options.zoom);
  await uploadTimelineStill(page);
  await page.locator('.film-maker-launch').click();
  const film = page.locator('.film-maker');
  await expect(film).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.film-maker-row').first()).toBeVisible({
    timeout: 10_000,
  });
  const initialRows = await page.locator('.film-maker-row').count();
  expect(initialRows).toBeGreaterThan(1);
  const startInput = film.locator(
    'input[aria-label="Film Maker export start in seconds"]'
  );
  const max = Number(await startInput.getAttribute('max'));
  expect(max).toBeGreaterThan(startSecondsFromEnd);
  await startInput.fill(String(max - startSecondsFromEnd));
  return film;
};

const expectFilmMakerFailedSectionFits = async (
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

const expectFilmMakerFailedQueueFits = async (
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

const expectFilmMakerStitchFailureFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  // Simulate an unreachable FFmpeg CDN so the real stitch button and service
  // catch run without downloading the 30 MB wasm core.
  await page.route('**/ffmpeg-core*', (route) => route.abort('failed'));
  await openReadyLab(page, options.zoom);
  await uploadTimelineStill(page);
  await page.locator('.film-maker-launch').click();
  const film = page.locator('.film-maker');
  await expect(film).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.film-maker-row').first()).toBeVisible({
    timeout: 10_000,
  });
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
}
