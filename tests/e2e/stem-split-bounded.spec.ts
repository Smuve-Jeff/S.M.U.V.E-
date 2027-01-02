import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * The bounded Arrangement stem splitter in a real browser.
 *
 * A readable WAV and compressed MP3/OGG files must each split into all five
 * stems without a full decode call, align with a single full decode at every
 * 10 s compressed decode window boundary and at the stem end (with trailing
 * encoder padding trimmed), keep different files with equal metadata apart in
 * the cache, and restore those stems after reload without decoding. Cancel and
 * error paths are checked too.
 */

const expectApp = expect.configure({ timeout: 30_000 });

const wavFixture = (variant = 0): Buffer => {
  const sampleRate = 48_000;
  const seconds = 1;
  const channels = 2;
  const frames = sampleRate * seconds;
  const dataBytes = frames * channels * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);
  let offset = 44;
  const shift = variant * 250;
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    const left =
      0.22 * Math.sin(2 * Math.PI * (100 + shift) * t) +
      0.28 * Math.sin(2 * Math.PI * (1000 + shift) * t) +
      0.18 * Math.sin(2 * Math.PI * (3000 + shift) * t);
    const right =
      0.2 * Math.sin(2 * Math.PI * (120 + shift) * t) +
      0.26 * Math.sin(2 * Math.PI * (900 + shift) * t) +
      0.16 * Math.sin(2 * Math.PI * (2800 + shift) * t);
    buffer.writeInt16LE(Math.round(left * 32767), offset);
    buffer.writeInt16LE(Math.round(right * 32767), offset + 2);
    offset += 4;
  }
  return buffer;
};

const enterArrangement = async (page: Page) => {
  await expectApp(page.locator('[data-studio-workspace]')).toHaveAttribute(
    'data-studio-workspace',
    'arrangement',
  );
  await page.evaluate(() => {
    const studio = (window as any).ng?.getComponent?.(
      document.querySelector('app-studio'),
    );
    studio?.uiService?.beginnerMode?.set(false);
  });
  await expectApp(page.locator('app-arrangement-view')).toBeVisible();
};

const instrumentSeparate = async (page: Page) => {
  await page.evaluate(() => {
    const host = document.querySelector('app-arrangement-view') as any;
    const component = (window as any).ng?.getComponent?.(host);
    const service = component?.stemSvc;
    const store = window as any;
    store.__stemSeparateCalls = 0;
    if (!service || typeof service.separate !== 'function') return;
    const original = service.separate.bind(service);
    service.separate = (...args: unknown[]) => {
      store.__stemSeparateCalls += 1;
      return original(...args);
    };
  });
};

const stemRmsAfter = (page: Page, seconds: number) =>
  page.evaluate((after) => {
    const host = document.querySelector('app-arrangement-view') as any;
    const component = (window as any).ng?.getComponent?.(host);
    const stems = component?.stemStems?.();
    if (!stems) return null;
    let sumSquares = 0;
    let count = 0;
    for (const value of Object.values(stems) as any[]) {
      const wav = value?.wav as ArrayBuffer | undefined;
      const channels = value?.channels ?? 0;
      const rate = value?.sampleRate ?? 0;
      if (!wav || !channels || !rate) continue;
      const view = new DataView(wav);
      const frames = Math.floor((wav.byteLength - 44) / (channels * 2));
      const start = Math.min(frames, Math.ceil(after * rate));
      for (let frame = start; frame < frames; frame += 37) {
        for (let channel = 0; channel < channels; channel += 1) {
          const sample =
            view.getInt16(44 + (frame * channels + channel) * 2, true) /
            32768;
          sumSquares += sample * sample;
          count += 1;
        }
      }
    }
    return { rms: count ? Math.sqrt(sumSquares / count) : 0, count };
  }, seconds);

const verifyStemAccuracy = (
  page: Page,
  base64: string,
  boundaries: number[],
) =>
  page.evaluate(
    async ({ base64, boundaries }) => {
      const host = document.querySelector('app-arrangement-view') as any;
      const component = (window as any).ng?.getComponent?.(host);
      const stems = component?.stemStems?.();
      if (!stems) throw new Error('No stems to compare');
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const baseCtx = component.musicManager.engine.ctx;
      const stemRate = Number(stems.vocals.sampleRate);
      const ctx =
        baseCtx && baseCtx.sampleRate === stemRate
          ? baseCtx
          : new OfflineAudioContext(
              Number(stems.vocals.channels) || 2,
              1,
              stemRate,
            );
      const decoded = (await ctx.decodeAudioData(
        bytes.buffer.slice(0),
      )) as AudioBuffer;
      const reference = await component.stemSvc.separate(decoded);
      const keys = ['vocals', 'drums', 'bass', 'instrumental', 'other'];
      const half = 4096;
      const compare = (startFrame: number, endFrame: number) => {
        let max = 0;
        let sum = 0;
        let count = 0;
        for (const key of keys) {
          const wav = stems[key].wav as ArrayBuffer;
          const view = new DataView(wav);
          const channels = stems[key].channels as number;
          const frames = Math.floor((wav.byteLength - 44) / (channels * 2));
          const ref = reference[key] as AudioBuffer;
          const end = Math.min(frames, decoded.length, endFrame);
          for (let frame = Math.max(0, startFrame); frame < end; frame += 1) {
            for (let channel = 0; channel < channels; channel += 1) {
              const actual = view.getInt16(
                44 + (frame * channels + channel) * 2,
                true,
              );
              const sample = Math.max(
                -1,
                Math.min(1, ref.getChannelData(channel)[frame]),
              );
              const quantized = Math.trunc(
                sample < 0 ? sample * 0x8000 : sample * 0x7fff,
              );
              const difference = Math.abs(actual - quantized);
              if (difference > max) max = difference;
              sum += difference;
              count += 1;
            }
          }
        }
        return { max, mean: count ? sum / count : 0, count };
      };
      const windows = boundaries.map((seconds) => ({
        seconds,
        ...compare(Math.round(seconds * decoded.sampleRate) - half, Math.round(seconds * decoded.sampleRate) + half),
      }));
      const vocalsWav = stems.vocals.wav as ArrayBuffer;
      const vocalsChannels = stems.vocals.channels as number;
      const stemFrames = Math.floor(
        (vocalsWav.byteLength - 44) / (vocalsChannels * 2),
      );
      const endStop = Math.min(stemFrames, decoded.length);
      const end = {
        startFrame: Math.max(0, endStop - half),
        endFrame: endStop,
        ...compare(Math.max(0, endStop - half), endStop),
      };
      return {
        sampleRate: decoded.sampleRate,
        decodedFrames: decoded.length,
        stemFrames,
        windows,
        end,
      };
    },
    { base64, boundaries },
  );

const stemChecksum = (page: Page, stem = 'vocals') =>
  page.evaluate((key) => {
    const host = document.querySelector('app-arrangement-view') as any;
    const component = (window as any).ng?.getComponent?.(host);
    const wav = component?.stemStems?.()?.[key]?.wav as ArrayBuffer | undefined;
    if (!wav) return null;
    const bytes = new Uint8Array(wav);
    let hash = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i += 1) {
      hash = Math.imul(hash ^ bytes[i], 0x01000193);
    }
    return hash >>> 0;
  }, stem);

const setStemFileBytes = async (
  page: Page,
  file: { name: string; type: string; bytes: Buffer; lastModified: number },
) => {
  await page.evaluate(
    ({ base64, name, type, lastModified }) => {
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const upload = new File([bytes], name, { type, lastModified });
      const input = document.querySelector(
        '[aria-label="Stem Splitter"] input[type="file"]',
      ) as HTMLInputElement;
      const transfer = new DataTransfer();
      transfer.items.add(upload);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { ...file, base64: file.bytes.toString('base64') },
  );
};

const readState = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector('app-arrangement-view') as any;
    const component = (window as any).ng?.getComponent?.(host);
    const stems = component?.stemStems?.() ?? null;
    const decode = (bytes: ArrayBuffer, at: number) =>
      new TextDecoder().decode(new Uint8Array(bytes, at, 4));
    const stemInfo = stems
      ? Object.fromEntries(
          Object.entries(stems).map(([key, value]: [string, any]) => [
            key,
            {
              bytes: value?.wav?.byteLength ?? 0,
              riff: value?.wav ? decode(value.wav, 0) : '',
              wave: value?.wav ? decode(value.wav, 8) : '',
              duration: value?.duration ?? null,
              sampleRate: value?.sampleRate ?? null,
              channels: value?.channels ?? null,
              hasBuffer: typeof value?.getChannelData === 'function',
            },
          ]),
        )
      : null;
    const dialog = document.querySelector('[aria-label="Stem Splitter"]');
    return {
      stems: stemInfo,
      cards: dialog?.querySelectorAll('.stem-card').length ?? 0,
      cardNames: Array.from(
        dialog?.querySelectorAll('.stem-card-name') ?? [],
      ).map((node) => node.textContent?.trim()),
      cachedBadge: Boolean(dialog?.querySelector('.stem-cached-badge')),
      savedRows: component?.stemSaved?.().length ?? 0,
      busy: component?.stemBusy?.() ?? false,
      progress: component?.stemProgress?.() ?? 0,
      stage: component?.stemStage?.() ?? null,
      error: component?.stemError?.() ?? null,
      applyEnabled:
        (dialog?.querySelector('.stem-apply-btn') as HTMLButtonElement | null)
          ?.disabled === false,
      decodeCalls: ((window as any).__decodeCalls ?? []) as unknown[],
      separateCalls: (window as any).__stemSeparateCalls ?? 0,
    };
  });

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
  await page.addInitScript(() => {
    const store = window as any;
    store.__decodeCalls = [];
    const proto = window.BaseAudioContext?.prototype;
    if (!proto || typeof proto.decodeAudioData !== 'function') return;
    const original = proto.decodeAudioData;
    proto.decodeAudioData = function (...args: any[]) {
      store.__decodeCalls.push(
        (args[0] as ArrayBuffer | undefined)?.byteLength ?? null,
      );
      return original.apply(this, args as any);
    };
  });
});

test('splits a WAV into five stems and restores them from cache without decoding', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/studio-classic?view=arrangement');
  await enterArrangement(page);
  await instrumentSeparate(page);

  await page.locator('button.stem-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(dialog).toBeVisible();
  await expectApp(dialog.locator('.stem-card')).toHaveCount(0);
  await expectApp.poll(async () => (await readState(page)).busy).toBe(false);

  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'bounded-stem.wav',
    mimeType: 'audio/wav',
    buffer: wavFixture(),
  });

  await expectApp
    .poll(async () => (await readState(page)).stems?.['vocals']?.bytes ?? 0, {
      timeout: 60_000,
    })
    .toBeGreaterThan(44);
  await expectApp(dialog.locator('.stem-card')).toHaveCount(5);

  const split = await readState(page);
  expect(Object.keys(split.stems ?? {}).sort()).toEqual([
    'bass',
    'drums',
    'instrumental',
    'other',
    'vocals',
  ]);
  expect(split.cardNames).toEqual([
    'Vocals',
    'Drums',
    'Bass',
    'Instrumental',
    'Other',
  ]);
  for (const stem of Object.values(split.stems ?? {}) as any[]) {
    expect(stem.bytes).toBe(44 + 48_000 * 2 * 2);
    expect(stem.riff).toBe('RIFF');
    expect(stem.wave).toBe('WAVE');
    expect(stem.duration).toBeCloseTo(1, 2);
    expect(stem.sampleRate).toBe(48_000);
    expect(stem.channels).toBe(2);
    expect(stem.hasBuffer).toBe(false);
  }
  expect(split.applyEnabled).toBe(true);
  expect(split.decodeCalls).toEqual([]);
  expect(split.separateCalls).toBe(0);
  expect(split.cachedBadge).toBe(false);

  // The split is persisted to IndexedDB and listed as a saved split.
  await expectApp
    .poll(async () => (await readState(page)).savedRows, { timeout: 15_000 })
    .toBeGreaterThan(0);
  await expectApp(dialog.locator('.stem-saved-row')).toContainText(
    'bounded-stem.wav',
  );

  // Reload: cache restore must bring back all five stems with no decode call.
  await page.reload();
  await enterArrangement(page);
  await instrumentSeparate(page);
  await page.locator('button.stem-btn').click();
  const restoredDialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(restoredDialog).toBeVisible();
  await expectApp(restoredDialog.locator('.stem-card')).toHaveCount(5);

  const restored = await readState(page);
  expect(restored.cachedBadge).toBe(true);
  expect(restored.cardNames).toEqual([
    'Vocals',
    'Drums',
    'Bass',
    'Instrumental',
    'Other',
  ]);
  expect(restored.decodeCalls).toEqual([]);
  expect(restored.separateCalls).toBe(0);
  expect(restored.stems?.['vocals']?.riff).toBe('RIFF');
  expect(restored.stems?.['vocals']?.bytes).toBe(44 + 48_000 * 2 * 2);
  expect(errors).toEqual([]);
});

test('splits an MP3 into five stems and restores them from cache without decoding', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/studio-classic?view=arrangement');
  await enterArrangement(page);
  await instrumentSeparate(page);

  await page.locator('button.stem-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(dialog).toBeVisible();
  await expectApp(dialog.locator('.stem-card')).toHaveCount(0);
  await expectApp.poll(async () => (await readState(page)).busy).toBe(false);

  // A real 2.56 s mono 44.1 kHz MP3 from the factory samples. It crosses
  // several 32,768-frame bounded chunks and uses the compressed reader.
  const mp3 = readFileSync(
    resolve(
      process.cwd(),
      'src/assets/samples/factory/audio-casio-a1.mp3',
    ),
  );
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'compressed-stem.mp3',
    mimeType: 'audio/mpeg',
    buffer: mp3,
  });

  await expectApp
    .poll(async () => (await readState(page)).stems?.['vocals']?.bytes ?? 0, {
      timeout: 60_000,
    })
    .toBeGreaterThan(44);
  await expectApp(dialog.locator('.stem-card')).toHaveCount(5);

  const split = await readState(page);
  expect(Object.keys(split.stems ?? {}).sort()).toEqual([
    'bass',
    'drums',
    'instrumental',
    'other',
    'vocals',
  ]);
  expect(split.cardNames).toEqual([
    'Vocals',
    'Drums',
    'Bass',
    'Instrumental',
    'Other',
  ]);
  const splitBytes = new Set<number>();
  for (const stem of Object.values(split.stems ?? {}) as any[]) {
    splitBytes.add(stem.bytes);
    expect(stem.riff).toBe('RIFF');
    expect(stem.wave).toBe('WAVE');
    expect(stem.duration).toBeGreaterThan(2.4);
    expect(stem.duration).toBeLessThan(2.7);
    expect(stem.sampleRate).toBe(44_100);
    expect(stem.channels).toBe(1);
    expect(stem.hasBuffer).toBe(false);
  }
  expect(splitBytes.size).toBe(1);
  const stemBytes = [...splitBytes][0];
  const stemFrames = Math.round((split.stems as any)?.vocals?.duration * 44_100);
  expect(stemBytes).toBe(44 + stemFrames * 2);
  expect(split.applyEnabled).toBe(true);
  expect(split.decodeCalls).toEqual([]);
  expect(split.separateCalls).toBe(0);
  expect(split.cachedBadge).toBe(false);

  // The end of the MP3 stems matches one full decode, with LAME trailing
  // encoder padding trimmed.
  const accuracy = await verifyStemAccuracy(page, mp3.toString('base64'), []);
  expect(accuracy.sampleRate).toBe(44_100);
  expect(accuracy.decodedFrames).toBe(111_734);
  expect(accuracy.stemFrames).toBe(accuracy.decodedFrames);
  expect(accuracy.end.count).toBeGreaterThan(0);
  expect(accuracy.end.mean, 'end mean').toBeLessThan(1);
  expect(accuracy.end.max, 'end max').toBeLessThanOrEqual(4);

  // The split is persisted to IndexedDB and listed as a saved split.
  await expectApp
    .poll(async () => (await readState(page)).savedRows, { timeout: 15_000 })
    .toBeGreaterThan(0);
  await expectApp(dialog.locator('.stem-saved-row')).toContainText(
    'compressed-stem.mp3',
  );

  // Reload: cache restore must bring back all five stems with no decode call.
  await page.reload();
  await enterArrangement(page);
  await instrumentSeparate(page);
  await page.locator('button.stem-btn').click();
  const restoredDialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(restoredDialog).toBeVisible();
  await expectApp(restoredDialog.locator('.stem-card')).toHaveCount(5);

  const restored = await readState(page);
  expect(restored.cachedBadge).toBe(true);
  expect(restored.cardNames).toEqual([
    'Vocals',
    'Drums',
    'Bass',
    'Instrumental',
    'Other',
  ]);
  expect(restored.decodeCalls).toEqual([]);
  expect(restored.separateCalls).toBe(0);
  expect(restored.stems?.['vocals']?.riff).toBe('RIFF');
  expect(restored.stems?.['vocals']?.bytes).toBe(stemBytes);
  expect(errors).toEqual([]);
});

const runLongCompressedStemSplit = async (
  page: Page,
  options: {
    path: string;
    name: string;
    mimeType: string;
    minDuration: number;
    maxDuration: number;
    boundarySeconds: number;
    boundaries?: number[];
    expectedFrames?: number;
    expectedSampleRate?: number;
  },
) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/studio-classic?view=arrangement');
  await enterArrangement(page);
  await instrumentSeparate(page);

  await page.locator('button.stem-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(dialog).toBeVisible();
  await expectApp(dialog.locator('.stem-card')).toHaveCount(0);
  await expectApp.poll(async () => (await readState(page)).busy).toBe(false);

  // A real stereo 44.1 kHz compressed file. It crosses one or two 10 s
  // compressed decode window boundaries, and the audio after the last
  // boundary must not become silence.
  const audio = readFileSync(resolve(process.cwd(), options.path));
  await dialog.locator('input[type="file"]').setInputFiles({
    name: options.name,
    mimeType: options.mimeType,
    buffer: audio,
  });

  await expectApp
    .poll(async () => (await readState(page)).stems?.['vocals']?.bytes ?? 0, {
      timeout: 120_000,
    })
    .toBeGreaterThan(44);
  await expectApp(dialog.locator('.stem-card')).toHaveCount(5);

  const split = await readState(page);
  expect(Object.keys(split.stems ?? {}).sort()).toEqual([
    'bass',
    'drums',
    'instrumental',
    'other',
    'vocals',
  ]);
  expect(split.cardNames).toEqual([
    'Vocals',
    'Drums',
    'Bass',
    'Instrumental',
    'Other',
  ]);
  const splitBytes = new Set<number>();
  for (const stem of Object.values(split.stems ?? {}) as any[]) {
    splitBytes.add(stem.bytes);
    expect(stem.riff).toBe('RIFF');
    expect(stem.wave).toBe('WAVE');
    expect(stem.duration).toBeGreaterThan(options.minDuration);
    expect(stem.duration).toBeLessThan(options.maxDuration);
    expect(stem.sampleRate).toBe(options.expectedSampleRate ?? 44_100);
    expect(stem.channels).toBe(2);
    expect(stem.hasBuffer).toBe(false);
  }
  expect(splitBytes.size).toBe(1);
  const stemBytes = [...splitBytes][0];
  const stemFrames = Math.round(
    (split.stems as any)?.vocals?.duration *
      ((split.stems as any)?.vocals?.sampleRate ?? 44_100),
  );
  expect(stemBytes).toBe(44 + stemFrames * 2 * 2);
  expect(split.applyEnabled).toBe(true);
  expect(split.decodeCalls).toEqual([]);
  expect(split.separateCalls).toBe(0);
  expect(split.cachedBadge).toBe(false);

  // Audio after the last 10 s window boundary is present in the stems.
  const tail = await stemRmsAfter(page, options.boundarySeconds);
  expect(tail?.count).toBeGreaterThan(0);
  expect(tail?.rms).toBeGreaterThan(0.0005);

  // Compare the stem end and any window-boundary samples with one full
  // decode and one full separation pass. The end check catches trailing
  // encoder padding and a late stem end.
  const accuracy = await verifyStemAccuracy(
    page,
    audio.toString('base64'),
    options.boundaries ?? [],
  );
  expect(accuracy.sampleRate).toBe(options.expectedSampleRate ?? 44_100);
  expect(accuracy.stemFrames).toBeLessThanOrEqual(accuracy.decodedFrames);
  if (options.expectedFrames !== undefined) {
    expect(accuracy.stemFrames).toBe(options.expectedFrames);
  }
  expect(accuracy.end.count, 'end count').toBeGreaterThan(0);
  expect(accuracy.end.mean, 'end mean').toBeLessThan(1);
  expect(accuracy.end.max, 'end max').toBeLessThanOrEqual(4);
  for (const window of accuracy.windows) {
    expect(window.count, `boundary ${window.seconds}s`).toBeGreaterThan(0);
    expect(window.mean, `boundary ${window.seconds}s mean`).toBeLessThan(1);
    expect(window.max, `boundary ${window.seconds}s max`).toBeLessThanOrEqual(4);
  }

  // The split is persisted to IndexedDB and listed as a saved split.
  await expectApp
    .poll(async () => (await readState(page)).savedRows, { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expectApp(dialog.locator('.stem-saved-row')).toContainText(options.name);

  // Reload: cache restore must bring back all five stems with no decode call.
  await page.reload();
  await enterArrangement(page);
  await instrumentSeparate(page);
  await page.locator('button.stem-btn').click();
  const restoredDialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(restoredDialog).toBeVisible();
  await expectApp(restoredDialog.locator('.stem-card')).toHaveCount(5);

  const restored = await readState(page);
  expect(restored.cachedBadge).toBe(true);
  expect(restored.cardNames).toEqual([
    'Vocals',
    'Drums',
    'Bass',
    'Instrumental',
    'Other',
  ]);
  expect(restored.decodeCalls).toEqual([]);
  expect(restored.separateCalls).toBe(0);
  expect(restored.stems?.['vocals']?.riff).toBe('RIFF');
  expect(restored.stems?.['vocals']?.bytes).toBe(stemBytes);
  const restoredTail = await stemRmsAfter(page, options.boundarySeconds);
  expect(restoredTail?.rms).toBeGreaterThan(0.0005);
  expect(errors).toEqual([]);
};

test('splits a long MP3 past the 10 s compressed decode window and restores it from cache without decoding', async ({
  page,
}) => {
  await runLongCompressedStemSplit(page, {
    path: 'src/assets/samples/factory/audio-salamander-a2.mp3',
    name: 'long-compressed-stem.mp3',
    mimeType: 'audio/mpeg',
    minDuration: 15.5,
    maxDuration: 16.5,
    boundarySeconds: 10,
    expectedFrames: 702_741,
  });
});

test('splits a long OGG past the 10 s compressed decode window and restores it from cache without decoding', async ({
  page,
}) => {
  await runLongCompressedStemSplit(page, {
    path: 'tests/e2e/fixtures/long-stem.ogg',
    name: 'long-vorbis-stem.ogg',
    mimeType: 'audio/ogg',
    minDuration: 15.5,
    maxDuration: 16.5,
    boundarySeconds: 10,
    boundaries: [10],
    expectedFrames: 702_741,
  });
});

test('splits a compressed file past two 10 s decode windows and restores it from cache without decoding', async ({
  page,
}) => {
  await runLongCompressedStemSplit(page, {
    path: 'src/assets/samples/factory/audio-salamander-a1.mp3',
    name: 'two-window-compressed-stem.mp3',
    mimeType: 'audio/mpeg',
    minDuration: 23,
    maxDuration: 23.6,
    boundarySeconds: 20,
    boundaries: [10, 20],
    expectedFrames: 1_027_746,
  });
});

test('splits a long Ogg Opus file and trims trailing padding at the granule', async ({
  page,
}) => {
  await runLongCompressedStemSplit(page, {
    path: 'tests/e2e/fixtures/long-stem.opus',
    name: 'long-opus-stem.opus',
    mimeType: 'audio/ogg',
    minDuration: 15.5,
    maxDuration: 16.5,
    boundarySeconds: 10,
    boundaries: [10],
    expectedFrames: 764_889,
    expectedSampleRate: 48_000,
  });
});

test('splits a long FLAC file and matches the full-decode end', async ({
  page,
}) => {
  await runLongCompressedStemSplit(page, {
    path: 'tests/e2e/fixtures/long-stem.flac',
    name: 'long-flac-stem.flac',
    mimeType: 'audio/flac',
    minDuration: 15.5,
    maxDuration: 16.5,
    boundarySeconds: 10,
    boundaries: [10],
    expectedFrames: 702_741,
    expectedSampleRate: 44_100,
  });
});

test('splits a long M4A AAC file and matches the full-decode end', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Full AAC decode is not available in this browser on this host',
  );
  await runLongCompressedStemSplit(page, {
    path: 'tests/e2e/fixtures/long-stem.m4a',
    name: 'long-aac-stem.m4a',
    mimeType: 'audio/mp4',
    minDuration: 15.5,
    maxDuration: 16.5,
    boundarySeconds: 10,
    boundaries: [10],
    expectedFrames: 702_741,
    expectedSampleRate: 44_100,
  });
});

test('keeps different files with the same name and metadata in separate cache entries', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/studio-classic?view=arrangement');
  await enterArrangement(page);
  await instrumentSeparate(page);
  await page.locator('button.stem-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(dialog).toBeVisible();
  await expectApp.poll(async () => (await readState(page)).busy).toBe(false);

  const firstBytes = wavFixture(0);
  const secondBytes = wavFixture(1);
  expect(secondBytes.length).toBe(firstBytes.length);
  expect(secondBytes.equals(firstBytes)).toBe(false);
  const metadata = {
    name: 'same-name.wav',
    type: 'audio/wav',
    lastModified: 1234,
  };

  await setStemFileBytes(page, { ...metadata, bytes: firstBytes });
  await expectApp
    .poll(async () => (await readState(page)).stems?.['vocals']?.bytes ?? 0, {
      timeout: 60_000,
    })
    .toBeGreaterThan(44);
  await expectApp(dialog.locator('.stem-card')).toHaveCount(5);
  const firstChecksum = await stemChecksum(page);
  await expectApp
    .poll(async () => (await readState(page)).savedRows, { timeout: 15_000 })
    .toBe(1);
  const firstState = await readState(page);
  expect(firstState.cachedBadge).toBe(false);

  await setStemFileBytes(page, { ...metadata, bytes: secondBytes });
  await expectApp
    .poll(async () => (await stemChecksum(page)) !== firstChecksum, {
      timeout: 60_000,
    })
    .toBe(true);
  await expectApp(dialog.locator('.stem-card')).toHaveCount(5);
  await expectApp
    .poll(async () => (await readState(page)).savedRows, { timeout: 15_000 })
    .toBe(2);
  const secondState = await readState(page);
  expect(secondState.cachedBadge).toBe(false);
  expect(secondState.decodeCalls).toEqual([]);
  expect(secondState.separateCalls).toBe(0);
  await expectApp(dialog.locator('.stem-saved-row')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('cancels a running split without caching or showing its stems', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/studio-classic?view=arrangement');
  await enterArrangement(page);
  await instrumentSeparate(page);
  await page.locator('button.stem-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(dialog).toBeVisible();
  await expectApp.poll(async () => (await readState(page)).busy).toBe(false);

  const audio = readFileSync(
    resolve(process.cwd(), 'src/assets/samples/factory/audio-salamander-a1.mp3'),
  );
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'cancel-me.mp3',
    mimeType: 'audio/mpeg',
    buffer: audio,
  });
  await expectApp.poll(async () => (await readState(page)).busy).toBe(true);
  const cancel = dialog.getByRole('button', { name: 'Cancel stem split' });
  await expectApp(cancel).toBeVisible();
  await cancel.click();
  await expectApp.poll(async () => (await readState(page)).busy).toBe(false);
  await page.waitForTimeout(1500);

  const state = await readState(page);
  expect(state.stems).toBeNull();
  expect(state.cards).toBe(0);
  expect(state.progress).toBe(0);
  expect(state.stage).toBeNull();
  expect(state.error).toBeNull();
  expect(state.savedRows).toBe(0);
  expect(state.decodeCalls).toEqual([]);
  expect(state.separateCalls).toBe(0);
  expect(errors).toEqual([]);
});

test('shows a split error for an unreadable file and recovers on the next upload', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/studio-classic?view=arrangement');
  await enterArrangement(page);
  await instrumentSeparate(page);
  await page.locator('button.stem-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Stem Splitter' });
  await expectApp(dialog).toBeVisible();
  await expectApp.poll(async () => (await readState(page)).busy).toBe(false);

  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'broken.mp3',
    mimeType: 'audio/mpeg',
    buffer: Buffer.from('this is not a readable compressed audio file '.repeat(8)),
  });
  const alert = dialog.locator('.stem-error');
  await expectApp(alert).toContainText('Stem split failed');
  const failed = await readState(page);
  expect(failed.busy).toBe(false);
  expect(failed.progress).toBe(0);
  expect(failed.stage).toBeNull();
  expect(failed.stems).toBeNull();
  expect(failed.cards).toBe(0);
  expect(failed.decodeCalls.length).toBeGreaterThan(0);
  expect(failed.separateCalls).toBe(0);

  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'recovered.wav',
    mimeType: 'audio/wav',
    buffer: wavFixture(),
  });
  await expectApp(dialog.locator('.stem-card')).toHaveCount(5);
  await expectApp(alert).toHaveCount(0);
  const recovered = await readState(page);
  expect(recovered.busy).toBe(false);
  expect(recovered.error).toBeNull();
  expect(recovered.decodeCalls.length).toBe(failed.decodeCalls.length);
  expect(errors).toEqual([]);
});
