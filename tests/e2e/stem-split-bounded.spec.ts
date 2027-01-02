import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * The bounded Arrangement stem splitter in a real browser.
 *
 * A readable WAV and compressed MP3/OGG files must each split into all five
 * stems without a full decode call, cache the WAV blobs, and restore those
 * stems from the IndexedDB cache after a reload still without decoding.
 */

const expectApp = expect.configure({ timeout: 30_000 });

const wavFixture = (): Buffer => {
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
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    const left =
      0.22 * Math.sin(2 * Math.PI * 100 * t) +
      0.28 * Math.sin(2 * Math.PI * 1000 * t) +
      0.18 * Math.sin(2 * Math.PI * 3000 * t);
    const right =
      0.2 * Math.sin(2 * Math.PI * 120 * t) +
      0.26 * Math.sin(2 * Math.PI * 900 * t) +
      0.16 * Math.sin(2 * Math.PI * 2800 * t);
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
    expect(stem.sampleRate).toBe(44_100);
    expect(stem.channels).toBe(2);
    expect(stem.hasBuffer).toBe(false);
  }
  expect(splitBytes.size).toBe(1);
  const stemBytes = [...splitBytes][0];
  const stemFrames = Math.round(
    (split.stems as any)?.vocals?.duration * 44_100,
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
  });
});
