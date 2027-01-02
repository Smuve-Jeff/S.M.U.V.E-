import { test, expect as baseExpect, type Page } from '@playwright/test';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * Missing-take relink in a real Chromium browser: a project clip with no audio
 * fails to save, the Audio Repair sheet lists it, and picking a WAV file on
 * the sheet turns the clip into a live streamed clip without decoding the
 * whole file.
 */
const expect = baseExpect.configure({ timeout: 30_000 });

function makeWavBuffer(frames = 8000, sampleRate = 8000): Buffer {
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    const value = Math.sin((i / sampleRate) * Math.PI * 2 * 220) * 0.2;
    data.writeInt16LE(Math.round(value * 0x7fff), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await page.addInitScript(() => {
    localStorage.setItem('smuve_music_map_seen', '1');
    const store = window as any;
    store.__decodeCalls = [];
    const proto = window.AudioContext?.prototype;
    if (!proto) return;
    const originalDecode = proto.decodeAudioData;
    proto.decodeAudioData = function (...args: any[]) {
      store.__decodeCalls.push(
        (args[0] as ArrayBuffer | undefined)?.byteLength ?? null,
      );
      return originalDecode.apply(this, args as any);
    };
  });
  await mockAppApi(page);
});

async function addMissingTakeClip(
  page: Page,
): Promise<{ trackId: string; clipId: string }> {
  return page.evaluate(() => {
    const studio = (window as any).ng.getComponent(
      document.querySelector('app-studio'),
    );
    const manager = studio.musicManager;
    const trackId = manager.addTrack('Lead Vocal', 'grand-piano', 'audio');
    if (!trackId) throw new Error('Could not add the vocal track');
    manager.addClipToTrack(trackId, {
      name: 'Take 2',
      type: 'audio',
      audioRefId: 'missing-take-e2e',
      start: 0,
      length: 4,
    });
    const track = manager.tracks().find((item: any) => item.id === trackId);
    const clip = track?.clips?.[track.clips.length - 1];
    if (!clip?.id) throw new Error('Could not add the missing-take clip');
    return { trackId, clipId: clip.id as string };
  });
}

test('relinks a missing take from a WAV file through Audio Repair into a live streamer', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/studio-classic?view=arrangement');
  await expect(page.locator('[data-studio-workspace]')).toBeVisible({
    timeout: 60_000,
  });

  const ids = await addMissingTakeClip(page);
  expect(ids.clipId).toBeTruthy();

  // A save must fail on the missing take and open the repair sheet.
  const saved = await page.evaluate(async () => {
    const studio = (window as any).ng.getComponent(
      document.querySelector('app-studio'),
    );
    return studio.saveProject();
  });
  expect(saved).toBe(false);
  await expect(page.locator('.studio-save-warning')).toBeVisible();
  await expect(page.locator('.studio-save-warning')).toContainText(
    /no matching take/i,
  );

  const repairDialog = page.getByRole('dialog', {
    name: 'Repair missing takes',
  });
  if (!(await repairDialog.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Repair audio' }).click();
  }
  await expect(repairDialog).toBeVisible();
  await expect(repairDialog).toContainText('Take 2');
  await expect(repairDialog).toContainText('Lead Vocal');
  await expect(repairDialog).toContainText(
    'The take file is missing from this project',
  );

  // Clear anything the Studio decoded while adding the clip or saving.
  await page.evaluate(() => {
    (window as any).__decodeCalls = [];
  });

  const wav = makeWavBuffer();
  const chooserPromise = page.waitForEvent('filechooser');
  await repairDialog.getByRole('button', { name: 'Relink file' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'relinked-take.wav',
    mimeType: 'audio/wav',
    buffer: wav,
  });

  await page.waitForFunction(
    () => {
      const studio = (window as any).ng.getComponent(
        document.querySelector('app-studio'),
      );
      return studio?.projectWorkspace?.audioIntegrity()?.ok === true;
    },
    undefined,
    { timeout: 30_000 },
  );
  await expect(repairDialog).toBeHidden();

  const result = await page.evaluate(({ trackId, clipId }) => {
    const studio = (window as any).ng.getComponent(
      document.querySelector('app-studio'),
    );
    const manager = studio.musicManager;
    const workspace = studio.projectWorkspace;
    const track = manager.tracks().find((item: any) => item.id === trackId);
    const clip = track?.clips?.find((item: any) => item.id === clipId);
    const streamer = clip?.clipStreamer;
    return {
      audioRefId: clip?.audioRefId as string | undefined,
      hasStreamer: Boolean(streamer),
      liveStreamer:
        typeof streamer?.getResidentBuffer === 'function' &&
        (typeof streamer?.setPlayhead === 'function' ||
          typeof streamer?.prepareWindowAt === 'function'),
      residentFrames: (streamer?.getResidentBuffer?.()?.length ?? 0) as number,
      origin: clip?.clipOriginSeconds as number | undefined,
      length: clip?.clipLengthSeconds as number | undefined,
      sampleRate: clip?.clipSampleRate as number | undefined,
      channels: clip?.clipChannels as number | undefined,
      cacheHasClip: manager.stemAudioCache.has(clip?.id),
      reportOk: workspace.audioIntegrity()?.ok === true,
      issues: workspace.audioIntegrity()?.issues ?? [],
      decodeCalls: (window as any).__decodeCalls as unknown[],
    };
  }, ids);

  expect(result.audioRefId).toBe(ids.clipId);
  expect(result.hasStreamer).toBe(true);
  expect(result.liveStreamer).toBe(true);
  expect(result.residentFrames).toBe(8000);
  expect(result.origin).toBe(0);
  expect(result.length).toBeCloseTo(1, 2);
  expect(result.sampleRate).toBe(8000);
  expect(result.channels).toBe(1);
  expect(result.cacheHasClip).toBe(false);
  expect(result.reportOk).toBe(true);
  expect(result.issues).toEqual([]);
  expect(result.decodeCalls).toEqual([]);
  expect(errors).toEqual([]);
});
