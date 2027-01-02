import { expect, type Download, type Locator, type Page } from '@playwright/test';
import {
  expectPageOverflowFits,
  installFakeWakeLock,
  installTabVisibilityStub,
  openReadyLab,
  settleLabText,
  uploadTimelineStill,
} from './image-video-lab-production-fixtures';

/**
 * Production-build helpers for Film Maker delivery states. They drive the real
 * Lab UI and stub only browser boundaries with no remote peer: the WebCodecs
 * encoder and MediaRecorder, the FFmpeg CDN, and file downloads.
 */

/**
 * Deterministic WebCodecs boundary: `VideoEncoder.isConfigSupported` refuses
 * every candidate while `__videoEncodeAllowed` is false, so the real
 * frame-locked path reports the unsupported-browser failure. When a test
 * allows encoding, the stub emits real EncodedVideoChunk objects so the
 * frame-locked loop and WebM muxer complete quickly without a codec.
 */
const installFakeVideoEncoder = async (page: Page) => {
  await page.addInitScript(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = false;
    // Optional count of successful encoder setups before support is refused.
    scope.__videoEncodeAllowedParts = 0;
    scope.__videoEncodeDelayMs = 0;
    class FakeVideoEncoder {
      pending = 0;
      output: (chunk: any, meta?: any) => void;
      error: (error: any) => void;
      static async isConfigSupported(config: any) {
        const allowed =
          scope.__videoEncodeAllowed === true ||
          scope.__videoEncodeAllowedParts > 0;
        if (
          allowed &&
          scope.__videoEncodeAllowed !== true &&
          scope.__videoEncodeAllowedParts > 0
        ) {
          scope.__videoEncodeAllowedParts -= 1;
        }
        return { supported: allowed, config };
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

/** Record every download triggered by the real UI path. */
const trackFilmMakerDownloads = (page: Page) => {
  const downloads: Download[] = [];
  const names: string[] = [];
  page.on('download', (download) => {
    downloads.push(download);
    names.push(download.suggestedFilename());
  });
  return { downloads, names };
};

/** Open Film Maker on an already-ready Lab page and wait for its rows. */
const launchFilmMaker = async (page: Page): Promise<Locator> => {
  await page.locator('.film-maker-launch').click();
  const film = page.locator('.film-maker');
  await expect(film).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.film-maker-row').first()).toBeVisible({
    timeout: 10_000,
  });
  return film;
};

/** Open the Lab, add one still to the timeline and open Film Maker. */
const openFilmMaker = async (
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

type MusicCutdownPlatform = 'Instagram / Facebook Feed' | 'Pre-roll / Trailer';

/** Open Music Video Maker with short four-bar parts for a queue check. */
const openMusicVideoMakerQueue = async (
  page: Page,
  zoom: boolean,
  cutdownPlatform: MusicCutdownPlatform
): Promise<Locator> => {
  await installFakeVideoEncoder(page);
  await openReadyLab(page, zoom);
  await page
    .locator('.production-mode-card')
    .filter({ hasText: /MUSIC VIDEOS/i })
    .first()
    .click();
  await page
    .locator(`button[aria-label="Arm ${cutdownPlatform} cutdown"]`)
    .click();
  await page.locator('select[aria-label="Export codec"]').selectOption('webm');
  await page
    .locator('select[aria-label="Export resolution"]')
    .selectOption('1080p');
  const film = await launchFilmMaker(page);
  await expect(page.locator('.film-maker-launch')).toHaveAttribute(
    'title',
    'Choose delivery parts, export a manifest, and stitch the master'
  );
  const stitchPanel = film.locator('.film-maker-panel[aria-label="Stitch parts"]');
  await expect(stitchPanel.locator('.film-maker-help')).toContainText(
    'Select the downloaded part files. They are ordered by part filename. MP4 parts are joined without re-encoding'
  );
  await expect(stitchPanel.locator('.film-maker-help')).not.toContainText(
    'section'
  );
  await expect(stitchPanel.locator('.film-maker-file span')).toHaveText(
    'CHOOSE PART FILES'
  );
  await film
    .locator('select[aria-label="Bars per Music Video Maker part"]')
    .selectOption('4');
  await expect(page.locator('.film-maker-row').first()).toBeVisible({
    timeout: 10_000,
  });
  return film;
};

/** Shared locators for the queue panel and its readiness feedback. */
const filmMakerQueueLocators = (page: Page, film: Locator) => {
  const queuePanel = film.locator('.film-maker-panel').first();
  return {
    queueButton: queuePanel.locator('.film-maker-primary'),
    meta: queuePanel.locator('.film-maker-meta span').first(),
    manifestButton: queuePanel.locator('.film-maker-meta button'),
    readiness: film.locator('.film-maker-readiness'),
    feedback: page.locator('.ai-feedback-card'),
    retry: film.locator('.film-maker-retry'),
  };
};

type FilmMakerLayout = {
  issues: string[];
  shellScrollWidth: number;
  shellClientWidth: number;
  docScrollWidth: number;
  viewportWidth: number;
  readiness?: string;
  stitchStatus?: string;
  rows?: number;
  fileRows?: number;
};

/** Shared fit checks for every Film Maker panel state. */
const expectFilmMakerLayoutFits = (layout: FilmMakerLayout) => {
  expect(layout.issues).toEqual([]);
  expect(layout.shellScrollWidth).toBeLessThanOrEqual(
    layout.shellClientWidth + 1
  );
  expect(layout.docScrollWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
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

export const expectFilmMakerProductionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const longFile =
    'smuve_film_section_UNBROKEN_FILENAME_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.mp4';
  const film = await openFilmMaker(page, options.zoom);
  await expect(page.locator('.film-maker-launch')).toHaveAttribute(
    'title',
    'Choose delivery sections, export a manifest, and stitch the master'
  );
  const stitchPanel = film.locator(
    '.film-maker-panel[aria-label="Stitch sections"]'
  );
  await expect(stitchPanel.locator('.film-maker-help')).toContainText(
    'Select the downloaded section files. They are ordered by section filename. MP4 sections are joined without re-encoding'
  );
  await expect(stitchPanel.locator('.film-maker-file span')).toHaveText(
    'CHOOSE SECTION FILES'
  );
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
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toContain('MANIFEST BLOCKED:');
  expect(layout.stitchStatus).toBe('2 SECTIONS READY TO STITCH.');
  expect(layout.fileRows).toBe(2);
  expect(layout.rows).toBe(rowCount);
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
    'Section 1 was not captured (skipped).'
  );
  await expect(queueButton).toContainText(/QUEUE 0\/\d+/);
  await expect(film.locator('.film-maker-retry')).toHaveText(
    'CAPTURE 1 BLOCKING SECTION'
  );
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toContain(
    'MANIFEST BLOCKED: Section 1 was not captured (skipped).'
  );
  expect(layout.rows).toBeGreaterThan(0);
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
  await expect(readiness).toHaveText('MANIFEST BLOCKED: Section 1 failed to render.', {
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
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toBe('MANIFEST BLOCKED: Section 1 failed to render.');
  expect(layout.rows).toBe(1);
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
    'MANIFEST BLOCKED: Section 1 failed to render. +1 MORE ISSUE.',
    { timeout: 20_000 }
  );
  // Section 2 was queued and became skipped; both sections stay planned.
  await expect(queuePanel.locator('.film-maker-meta span').first()).toHaveText(
    '0 / 2 RENDERED'
  );
  const retry = film.locator('.film-maker-retry');
  await expect(retry).toHaveText('CAPTURE 2 BLOCKING SECTIONS');
  await expect(retry).toHaveAttribute(
    'title',
    'Capture only failed, incomplete and skipped sections; rendered files are kept'
  );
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
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toBe(
    'MANIFEST BLOCKED: Section 1 failed to render. +1 MORE ISSUE.'
  );
  expect(layout.rows).toBe(2);
};

/**
 * Stage part files in Music Video Maker and confirm the stitch panel reports
 * part wording, then fails cleanly when the FFmpeg CDN is unreachable.
 */
export const expectFilmMakerMusicStitchFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  await page.route('**/ffmpeg-core*', (route) => route.abort('failed'));
  const film = await openMusicVideoMakerQueue(
    page,
    options.zoom,
    'Pre-roll / Trailer'
  );
  await expect(page.locator('.film-maker-row')).toHaveCount(2, {
    timeout: 10_000,
  });
  const stitchPanel = film.locator(
    '.film-maker-panel[aria-label="Stitch parts"]'
  );
  const stitchInput = stitchPanel.locator('input[type="file"]');
  const stitchButton = stitchPanel.locator('.film-maker-primary');
  const stitchStatus = stitchPanel.locator('.film-maker-meta span[role="status"]');
  await expect(stitchButton).toBeDisabled();

  await stitchInput.setInputFiles([]);
  await expect(stitchStatus).toHaveText('CHOOSE AT LEAST TWO MP4 OR WEBM PARTS.');
  await expect(stitchStatus).not.toContainText('SECTION');
  await stitchInput.setInputFiles([
    { name: 'part-001.mp4', mimeType: 'video/mp4', buffer: Buffer.from('aaa') },
  ]);
  await expect(stitchStatus).toHaveText('1 PART READY TO STITCH.');
  await expect(stitchButton).toBeDisabled();
  await stitchInput.setInputFiles([
    { name: 'part-001.mp4', mimeType: 'video/mp4', buffer: Buffer.from('aaa') },
    { name: 'part-002.mp4', mimeType: 'video/mp4', buffer: Buffer.from('bbb') },
  ]);
  await expect(stitchStatus).toHaveText('2 PARTS READY TO STITCH.');
  await expect(stitchStatus).not.toContainText('SECTION');
  await expect(stitchButton).toBeEnabled();
  await expect(stitchPanel.locator('.film-maker-file-list li')).toHaveCount(2);

  await stitchButton.click();
  await expect(stitchStatus).toHaveText(
    'THE FFMPEG CORE COULD NOT LOAD. CHECK THE CONNECTION AND RETRY.',
    { timeout: 15_000 }
  );
  await expect(stitchStatus).not.toContainText('SECTION');
  await expect(stitchButton).toBeEnabled();
  await expect(stitchButton).toHaveText('STITCH TO MP4');
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(layout);
  expect(layout.stitchStatus).toBe(
    'THE FFMPEG CORE COULD NOT LOAD. CHECK THE CONNECTION AND RETRY.'
  );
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
  expectFilmMakerLayoutFits(layout);
  expect(layout.stitchStatus).toBe(
    'THE FFMPEG CORE COULD NOT LOAD. CHECK THE CONNECTION AND RETRY.'
  );
  expect(layout.readiness).toBe('');
};

/** Retry the failed final second and confirm the queue and count reset. */
export const expectFilmMakerRetriedSectionFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const { names: downloads } = trackFilmMakerDownloads(page);
  const film = await openFilmMakerForFailedCapture(page, options, 1);
  await page.locator('select[aria-label="Export codec"]').selectOption('webm');
  await page
    .locator('select[aria-label="Export resolution"]')
    .selectOption('1080p');
  await expect(page.locator('.film-maker-row')).toHaveCount(1, {
    timeout: 10_000,
  });
  const { queueButton, meta, manifestButton, readiness, feedback, retry } =
    filmMakerQueueLocators(page, film);
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await page.evaluate(() => {
    (window as any).MediaRecorder = undefined;
  });
  await queueButton.click();

  await expect(readiness).toHaveText('MANIFEST BLOCKED: Section 1 failed to render.', {
    timeout: 20_000,
  });
  await expect(meta).toHaveText('0 / 1 RENDERED');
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
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toBe('');
  expect(layout.rows).toBe(1);
  expect(downloads).toHaveLength(1);
  expect(downloads[0]).toMatch(
    /^smuve_movie_movie-cinema-4k_\d{8}_\d{6}_part-001_1-59-59\.webm$/
  );
};

/**
 * Fail the second part of a multi-part queue after the first part renders,
 * then retry the failed and skipped parts and keep the downloaded first file.
 */
export const expectFilmMakerPartiallyRetriedQueueFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const { downloads } = trackFilmMakerDownloads(page);
  const film = await openMusicVideoMakerQueue(
    page,
    options.zoom,
    'Instagram / Facebook Feed'
  );
  const partCount = await page.locator('.film-maker-row').count();
  expect(partCount).toBeGreaterThanOrEqual(3);
  const { queueButton, meta, manifestButton, readiness, feedback, retry } =
    filmMakerQueueLocators(page, film);
  await expect(queueButton).toHaveText(`QUEUE ${partCount} PARTS`);
  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = false;
    scope.__videoEncodeAllowedParts = 1;
    scope.__videoEncodeDelayMs = 0;
    scope.MediaRecorder = undefined;
  });

  await queueButton.click();
  const extraIssues = partCount - 2;
  const extraLabel =
    extraIssues === 1 ? '1 MORE ISSUE' : `${extraIssues} MORE ISSUES`;
  await expect(readiness).toHaveText(
    `MANIFEST BLOCKED: Part 2 failed to render. +${extraLabel}.`,
    { timeout: 60_000 }
  );
  await expect(meta).toHaveText(`1 / ${partCount} RENDERED`);
  await expect(retry).toHaveText(`CAPTURE ${partCount - 1} BLOCKING PARTS`);
  await expect(retry).toHaveAttribute(
    'title',
    'Capture only failed, incomplete and skipped parts; rendered files are kept'
  );
  await expect(retry).toBeEnabled();
  await expect(queueButton).toHaveText(`QUEUE ${partCount} PARTS`);
  await expect(queueButton).toBeEnabled();
  await expect(manifestButton).toBeDisabled();
  await expect(feedback).toContainText(
    'FRAME-LOCKED EXPORT FAILED: THIS BROWSER CANNOT ENCODE VP9 OR VP8 VIDEO.'
  );
  await expect(feedback).toContainText(
    `EXPORT QUEUE STOPPED AT PART 2 OF ${partCount}.`
  );
  await expect.poll(() => downloads.length).toBe(1);
  const firstFile = downloads[0].suggestedFilename();

  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeDelayMs = 0;
  });
  await retry.click();
  await expect(meta).toHaveText(`${partCount} / ${partCount} RENDERED`, {
    timeout: 60_000,
  });
  await expect(readiness).toHaveCount(0);
  await expect(film.locator('.film-maker-retry')).toHaveCount(0);
  await expect(queueButton).toHaveText(`QUEUE ${partCount} PARTS`);
  await expect(queueButton).toBeEnabled();
  await expect(manifestButton).toBeEnabled();
  await expect(feedback).toContainText(
    `EXPORT QUEUE COMPLETE: ${partCount - 1} PARTS DOWNLOADED. DOWNLOAD THE MANIFEST BEFORE STITCHING.`
  );
  await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(partCount);
  const renderedFiles = downloads.map((download) =>
    download.suggestedFilename()
  );
  expect(renderedFiles[0]).toBe(firstFile);
  for (let part = 1; part <= partCount; part += 1) {
    const marker = `_part-${String(part).padStart(3, '0')}_`;
    expect(
      renderedFiles.filter((name) => name.includes(marker)),
      `part ${part} downloaded once`
    ).toHaveLength(1);
  }
  for (const name of renderedFiles) {
    expect(name).toMatch(
      /^smuve_music_music-video-master_\d{8}_\d{6}_part-\d{3}_\d+-\d{2}\.webm$/
    );
  }

  // The manifest keeps the first rendered file name and marks every part done.
  await manifestButton.click();
  await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(
    partCount + 1
  );
  const stream = await downloads[partCount].createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  expect(manifest.sections).toHaveLength(partCount);
  expect(manifest.sections.map((section: any) => section.status)).toEqual(
    Array(partCount).fill('rendered')
  );
  expect(
    manifest.sections.map((section: any) => section.fileName)
  ).toEqual(renderedFiles);
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toBe('');
  expect(layout.rows).toBe(partCount);
};

/**
 * Hide and show the tab during a single Film Maker capture, then confirm the
 * interrupted pass restarts, finishes its one download and reuses one wake
 * lock for the returned capture.
 */
export const expectFilmMakerQuickReturnCaptureFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const { names: downloads } = trackFilmMakerDownloads(page);
  await installTabVisibilityStub(page);
  await installFakeWakeLock(page);
  await installFakeVideoEncoder(page);
  await openReadyLab(page, options.zoom);
  await uploadTimelineStill(page);
  await page
    .locator('select[aria-label="Video export capture window in seconds"]')
    .selectOption('5');
  await page.locator('select[aria-label="Export codec"]').selectOption('webm');
  await page
    .locator('select[aria-label="Export resolution"]')
    .selectOption('1080p');
  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeAllowedParts = 0;
    scope.__videoEncodeDelayMs = 12;
    scope.MediaRecorder = undefined;
  });
  const exportButton = page.locator('button.export-primary');
  const feedback = page.locator('.ai-feedback-card');
  await exportButton.click();
  await expect(exportButton).toContainText('RENDERING', { timeout: 10_000 });
  await expect(feedback).toContainText('AUDIO CAPTURED - RENDERING', {
    timeout: 10_000,
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__encodedFrames ?? 0), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);

  // Hide and show in one turn: the return event lands before the interrupted
  // frame loop exits, so no later visibility event can restart it.
  await page.evaluate(() => {
    (window as any).__setTabHidden(true);
    (window as any).__setTabHidden(false);
  });
  await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(1);
  expect(downloads).toHaveLength(1);
  await expect(exportButton).toHaveText('EXPORT VIDEO');
  await expect(feedback).toContainText('FRAME-LOCKED EXPORT COMPLETE');
  await expect(feedback).toContainText('150/150 EXACT FRAMES');
  await expect(feedback).not.toContainText('EXPORT PAUSED');
  expect(downloads[0]).toMatch(
    /^smuve_movie_movie-cinema-4k_\d+\.webm$/
  );
  const wake = await page.evaluate(() => ({
    requests: (window as any).__wakeLockRequests,
    releases: (window as any).__wakeLockReleases,
    active: (window as any).__wakeLockActive,
    types: (window as any).__wakeLockTypes,
  }));
  expect(wake.requests).toBe(2);
  expect(wake.releases).toBe(1);
  expect(wake.active).toBe(0);
  expect(wake.types).toEqual(['screen', 'screen']);
  await settleLabText(page);
  await expectPageOverflowFits(page);
};

/**
 * Pause a single Film Maker capture when the tab hides, confirm the paused
 * notice and feedback, then return and confirm the same pass restarts and
 * downloads one section file.
 */
export const expectFilmMakerPausedCaptureFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const { names: downloads } = trackFilmMakerDownloads(page);
  await installTabVisibilityStub(page);
  await installFakeWakeLock(page);
  await installFakeVideoEncoder(page);
  await openReadyLab(page, options.zoom);
  await uploadTimelineStill(page);
  await page
    .locator('select[aria-label="Video export capture window in seconds"]')
    .selectOption('5');
  await page.locator('select[aria-label="Export codec"]').selectOption('webm');
  await page
    .locator('select[aria-label="Export resolution"]')
    .selectOption('1080p');
  const film = await launchFilmMaker(page);
  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeAllowedParts = 0;
    scope.__videoEncodeDelayMs = 12;
    scope.MediaRecorder = undefined;
  });
  const exportButton = page.locator('button.export-primary');
  const feedback = page.locator('.ai-feedback-card');
  await exportButton.click();
  await expect(exportButton).toContainText('RENDERING', { timeout: 10_000 });
  await expect(feedback).toContainText('AUDIO CAPTURED - RENDERING', {
    timeout: 10_000,
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__encodedFrames ?? 0), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);

  await page.evaluate(() => (window as any).__setTabHidden(true));
  const paused = film.locator('.film-maker-paused');
  await expect(paused).toBeVisible({ timeout: 10_000 });
  await expect(paused).toContainText(
    'Export paused — return to this tab and the active section will restart. Completed sections are kept.'
  );
  await expect(feedback).toContainText(
    'EXPORT PAUSED — THE TAB WENT HIDDEN. THE ACTIVE SECTION WILL RESTART WHEN YOU RETURN; COMPLETED SECTIONS ARE KEPT.'
  );
  await expect(feedback).not.toContainText('RETRY IT');
  expect(downloads).toHaveLength(0);
  await settleLabText(page);
  const pausedLayout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(pausedLayout);
  expect(pausedLayout.readiness).toBe('');
  expect(pausedLayout.rows).toBeGreaterThan(0);

  await page.evaluate(() => (window as any).__setTabHidden(false));
  await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(1);
  expect(downloads[0]).toMatch(/^smuve_movie_movie-cinema-4k_\d+\.webm$/);
  await expect(paused).toHaveCount(0);
  await expect(exportButton).toHaveText('EXPORT VIDEO');
  await expect(feedback).toContainText('FRAME-LOCKED EXPORT COMPLETE');
  await expect(feedback).toContainText('150/150 EXACT FRAMES');
  await expect(feedback).not.toContainText('EXPORT PAUSED');
  const wake = await page.evaluate(() => ({
    requests: (window as any).__wakeLockRequests,
    releases: (window as any).__wakeLockReleases,
    active: (window as any).__wakeLockActive,
  }));
  expect(wake.requests).toBe(2);
  expect(wake.releases).toBe(1);
  expect(wake.active).toBe(0);
  await settleLabText(page);
  const resumedLayout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(resumedLayout);
  expect(resumedLayout.readiness).toBe('');
};

/**
 * Render one Film Maker section, download its manifest and confirm the
 * feedback, file name and manifest record all describe one section.
 */
export const expectFilmMakerMovieManifestFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const { downloads } = trackFilmMakerDownloads(page);
  await installFakeVideoEncoder(page);
  const film = await openFilmMaker(page, options.zoom);
  await setFilmMakerStartFromEnd(film, 1);
  await page.locator('select[aria-label="Export codec"]').selectOption('webm');
  await page
    .locator('select[aria-label="Export resolution"]')
    .selectOption('1080p');
  await expect(page.locator('.film-maker-row')).toHaveCount(1, {
    timeout: 10_000,
  });
  await expect(page.locator('.film-maker-part')).toHaveText('SECTION 1');
  const { queueButton, meta, manifestButton, readiness, feedback } =
    filmMakerQueueLocators(page, film);
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeDelayMs = 0;
    scope.MediaRecorder = undefined;
  });

  await queueButton.click();
  await expect(meta).toHaveText('1 / 1 RENDERED', { timeout: 30_000 });
  await expect(readiness).toHaveCount(0);
  await expect(queueButton).toHaveText('QUEUE 1 SECTION');
  await expect(manifestButton).toBeEnabled();
  await expect(feedback).toContainText(
    'EXPORT QUEUE COMPLETE: 1 SECTION DOWNLOADED. DOWNLOAD THE MANIFEST BEFORE STITCHING.'
  );
  await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(1);
  const sectionFile = downloads[0].suggestedFilename();
  expect(sectionFile).toMatch(
    /^smuve_movie_movie-cinema-4k_\d{8}_\d{6}_part-001_1-59-59\.webm$/
  );

  await manifestButton.click();
  await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(2);
  await expect(feedback).toContainText(
    'FILM MAKER MANIFEST DOWNLOADED FOR 1 SECTION. KEEP IT WITH THE MASTER FILES.'
  );
  expect(downloads[1].suggestedFilename()).toMatch(
    /^smuve_film_manifest_\d{8}_\d{6}\.json$/
  );
  const stream = await downloads[1].createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  expect(manifest.format).toBe('smuve-film-manifest/v1');
  expect(manifest.productionMode).toBe('movie');
  // A movie delivery carries no beat grid or bar span.
  expect(manifest.music).toBeUndefined();
  expect(manifest.sections).toHaveLength(1);
  expect(manifest.sections[0]).toMatchObject({
    index: 0,
    start: 7199,
    end: 7200,
    seconds: 1,
    status: 'rendered',
    fileName: sectionFile,
  });
  expect(manifest.sections[0].barStart).toBeUndefined();
  expect(manifest.sections[0].barEnd).toBeUndefined();
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toBe('');
  expect(layout.rows).toBe(1);
};

/**
 * Render two music-video parts, download the manifest and confirm the
 * feedback, file name and manifest record use part wording.
 */
export const expectFilmMakerMusicManifestFits = async (
  page: Page,
  options: { zoom: boolean }
) => {
  const { downloads } = trackFilmMakerDownloads(page);
  const film = await openMusicVideoMakerQueue(
    page,
    options.zoom,
    'Pre-roll / Trailer'
  );
  await expect(page.locator('.film-maker-row')).toHaveCount(2, {
    timeout: 10_000,
  });
  // Four bars at the session tempo: the header, the row labels and the
  // manifest must all name the same beat grid.
  await expect(film.locator('.film-maker-copy')).toContainText(
    /124\.0 BPM\s*·\s*4 BARS\/PART/
  );
  await expect(page.locator('.film-maker-part')).toHaveText([
    'BAR 1–4',
    'BAR 5–8',
  ]);
  const { queueButton, meta, manifestButton, readiness, feedback } =
    filmMakerQueueLocators(page, film);
  await expect(queueButton).toHaveText('QUEUE 2 PARTS');
  await expect(manifestButton).toBeDisabled();
  await page.evaluate(() => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeDelayMs = 0;
    scope.MediaRecorder = undefined;
  });

  await queueButton.click();
  await expect(meta).toHaveText('2 / 2 RENDERED', { timeout: 60_000 });
  await expect(readiness).toHaveCount(0);
  await expect(queueButton).toHaveText('QUEUE 2 PARTS');
  await expect(manifestButton).toBeEnabled();
  await expect(feedback).toContainText(
    'EXPORT QUEUE COMPLETE: 2 PARTS DOWNLOADED. DOWNLOAD THE MANIFEST BEFORE STITCHING.'
  );
  await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(2);
  const partFiles = downloads.map((download) => download.suggestedFilename());
  for (const name of partFiles) {
    expect(name).toMatch(
      /^smuve_music_music-video-master_\d{8}_\d{6}_part-\d{3}_\d+-\d{2}\.webm$/
    );
  }

  await manifestButton.click();
  await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(3);
  await expect(feedback).toContainText(
    'MUSIC VIDEO MAKER MANIFEST DOWNLOADED FOR 2 PARTS. KEEP IT WITH THE MASTER FILES.'
  );
  await expect(feedback).not.toContainText('SECTION');
  expect(downloads[2].suggestedFilename()).toMatch(
    /^smuve_music_video_manifest_\d{8}_\d{6}\.json$/
  );
  const stream = await downloads[2].createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  expect(manifest.format).toBe('smuve-film-manifest/v1');
  expect(manifest.productionMode).toBe('music');
  expect(manifest.music.bpm).toBe(124);
  expect(manifest.music.beatSeconds).toBeCloseTo(60 / 124, 12);
  expect(manifest.music.barSeconds).toBeCloseTo((60 / 124) * 4, 12);
  expect(manifest.music.barsPerSection).toBe(4);
  expect(manifest.sectionSeconds).toBeCloseTo(
    manifest.music.barsPerSection * manifest.music.barSeconds,
    12
  );
  expect(manifest.sections).toHaveLength(2);
  expect(manifest.sections.map((section: any) => section.status)).toEqual([
    'rendered',
    'rendered',
  ]);
  expect(manifest.sections.map((section: any) => section.fileName)).toEqual(
    partFiles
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
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toBe('');
  expect(layout.rows).toBe(2);
};

/**
 * Pause a running two-part queue when the tab hides, then confirm the queue
 * restarts the interrupted part when the tab returns.
 */
const expectPausedQueueFits = async (
  page: Page,
  options: { zoom: boolean },
  mode: 'movie' | 'music'
) => {
  const music = mode === 'music';
  const unit = music ? 'PART' : 'SECTION';
  const unitTitle = music ? 'Part' : 'Section';
  const unitLower = music ? 'part' : 'section';
  const units = music ? 'PARTS' : 'SECTIONS';
  const { names: downloads } = trackFilmMakerDownloads(page);
  await installTabVisibilityStub(page);
  let film: Locator;
  if (music) {
    film = await openMusicVideoMakerQueue(
      page,
      options.zoom,
      'Pre-roll / Trailer'
    );
  } else {
    // Start 121 seconds before the end: the queue offers one 120 s section
    // and a final 1 s section. With no audio recorder, the encoder stub
    // reaches the frame loop at once so the pause lands in section 1. No
    // timeline media is needed: the default 7200 s project supplies the
    // ranges, and an empty programme keeps each software-painted frame cheap.
    await installFakeVideoEncoder(page);
    await openReadyLab(page, options.zoom);
    film = await launchFilmMaker(page);
    await setFilmMakerStartFromEnd(film, 121);
    await page.locator('select[aria-label="Export codec"]').selectOption('webm');
    await page
      .locator('select[aria-label="Export resolution"]')
      .selectOption('1080p');
  }
  const rows = page.locator('.film-maker-row');
  await expect(rows).toHaveCount(2, { timeout: 10_000 });
  if (!music) {
    await expect(page.locator('.film-maker-part')).toHaveText([
      'SECTION 1',
      'SECTION 2',
    ]);
  }
  const { queueButton, meta, manifestButton, readiness, feedback } =
    filmMakerQueueLocators(page, film);
  await expect(queueButton).toHaveText(`QUEUE 2 ${units}`);
  await page.evaluate((delayMs) => {
    const scope = window as any;
    scope.__videoEncodeAllowed = true;
    scope.__videoEncodeDelayMs = delayMs;
    scope.MediaRecorder = undefined;
  }, music ? 12 : 0);

  await queueButton.click();
  await expect(feedback).toContainText('AUDIO CAPTURED - RENDERING', {
    timeout: 10_000,
  });
  if (music) {
    await page.evaluate(() => (window as any).__setTabHidden(true));
  } else {
    await expect
      .poll(() => page.evaluate(() => (window as any).__encodedFrames ?? 0), {
        timeout: 10_000,
      })
      .toBeGreaterThan(0);
    await page.evaluate(() => (window as any).__setTabHidden(true));
  }
  await expect(feedback).toContainText(
    `${unit} 1 PAUSED — THE TAB IS HIDDEN. RETURN TO THIS TAB TO RESTART IT; COMPLETED ${units} ARE KEPT.`
  );
  const paused = film.locator('.film-maker-paused');
  await expect(paused).toBeVisible();
  await expect(paused).toContainText(
    `Export paused — return to this tab and the active ${unitLower} will restart. Completed ${unitLower}s are kept.`
  );
  if (music) await expect(paused).not.toContainText('section');
  await expect(meta).toHaveText('0 / 2 RENDERED');
  const blocked =
    `MANIFEST BLOCKED: ${unitTitle} 1 was interrupted and is incomplete. +1 MORE ISSUE.`;
  await expect(readiness).toHaveText(blocked);
  await expect(queueButton).toHaveText('QUEUE 0/2');
  await expect(queueButton).toBeDisabled();
  await expect(manifestButton).toBeDisabled();
  expect(downloads).toHaveLength(0);
  await settleLabText(page);
  const pausedLayout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(pausedLayout);
  expect(pausedLayout.readiness).toBe(blocked);
  expect(pausedLayout.rows).toBe(2);

  const framesAtPause = await page.evaluate(
    () => (window as any).__encodedFrames ?? 0
  );
  await page.evaluate(() => (window as any).__setTabHidden(false));
  await expect
    .poll(() => page.evaluate(() => document.hidden), {
      timeout: 15_000,
      message: 'tab visibility stub did not return to visible',
    })
    .toBe(false);
  // Prove the paused queue really restarted its encoder before waiting for
  // the long software-rendered section to finish. On a shared two-worker host
  // that section can take more than the old 150s budget.
  await expect
    .poll(() => page.evaluate(() => (window as any).__encodedFrames ?? 0), {
      timeout: 60_000,
      message: 'Film Maker queue did not resume encoding after the tab returned',
    })
    .toBeGreaterThan(framesAtPause);
  await expect(meta).toHaveText('2 / 2 RENDERED', {
    timeout: music ? 120_000 : 300_000,
  });
  await expect(readiness).toHaveCount(0);
  await expect(film.locator('.film-maker-paused')).toHaveCount(0);
  await expect(queueButton).toHaveText(`QUEUE 2 ${units}`);
  await expect(queueButton).toBeEnabled();
  await expect(manifestButton).toBeEnabled();
  await expect(feedback).toContainText(
    `EXPORT QUEUE COMPLETE: 2 ${units} DOWNLOADED. DOWNLOAD THE MANIFEST BEFORE STITCHING.`
  );
  await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(2);
  if (music) {
    expect(downloads[0]).toMatch(
      /^smuve_music_music-video-master_\d{8}_\d{6}_part-001_0-00\.webm$/
    );
    expect(downloads[1]).toMatch(
      /^smuve_music_music-video-master_\d{8}_\d{6}_part-002_\d+-\d{2}\.webm$/
    );
  } else {
    expect(downloads[0]).toMatch(
      /^smuve_movie_movie-cinema-4k_\d{8}_\d{6}_part-001_1-57-59\.webm$/
    );
    expect(downloads[1]).toMatch(
      /^smuve_movie_movie-cinema-4k_\d{8}_\d{6}_part-002_1-59-59\.webm$/
    );
  }
  await settleLabText(page);
  const resumedLayout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(resumedLayout);
  expect(resumedLayout.readiness).toBe('');
  expect(resumedLayout.rows).toBe(2);
};

export const expectFilmMakerPausedQueueFits = async (
  page: Page,
  options: { zoom: boolean }
) => expectPausedQueueFits(page, options, 'music');

export const expectFilmMakerMoviePausedQueueFits = async (
  page: Page,
  options: { zoom: boolean }
) => expectPausedQueueFits(page, options, 'movie');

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
  const { names: downloads } = trackFilmMakerDownloads(page);
  const film = await openMusicVideoMakerQueue(
    page,
    options.zoom,
    'Pre-roll / Trailer'
  );
  await expect(page.locator('.film-maker-row')).toHaveCount(2, {
    timeout: 10_000,
  });
  const { queueButton, meta, manifestButton, readiness, feedback, retry } =
    filmMakerQueueLocators(page, film);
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
  await expect(feedback).toContainText(
    'EXPORT QUEUE WILL STOP AFTER THE CURRENT PART.'
  );
  await expect(feedback).toContainText(
    'EXPORT QUEUE STOPPED AFTER 1 OF 2 PARTS.',
    { timeout: 60_000 }
  );
  await expect(stop).toHaveCount(0);
  await expect(readiness).toHaveText(
    'MANIFEST BLOCKED: Part 2 was not captured (skipped).'
  );
  // Part 2 was queued and became skipped; both parts stay planned.
  await expect(meta).toHaveText('1 / 2 RENDERED');
  await expect(queueButton).toHaveText('QUEUE 2 PARTS');
  await expect(queueButton).toBeEnabled();
  await expect(retry).toHaveText('CAPTURE 1 BLOCKING PART');
  await expect(retry).toHaveAttribute(
    'title',
    'Capture only failed, incomplete and skipped part; rendered files are kept'
  );
  await expect(retry).not.toHaveAttribute('title', /section/i);
  await expect(retry).toBeEnabled();
  await expect(manifestButton).toBeDisabled();
  await settleLabText(page);
  const layout = await collectFilmMakerLayout(page);
  expectFilmMakerLayoutFits(layout);
  expect(layout.readiness).toBe(
    'MANIFEST BLOCKED: Part 2 was not captured (skipped).'
  );
  expect(layout.rows).toBe(2);
  expect(downloads).toHaveLength(1);
  expect(downloads[0]).toMatch(
    /^smuve_music_music-video-master_\d{8}_\d{6}_part-001_0-00\.webm$/
  );
};
