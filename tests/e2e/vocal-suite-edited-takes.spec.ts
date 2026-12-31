import { test, expect as baseExpect, type Page } from '@playwright/test';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * Edited takes in a real Chromium browser: a WAV take goes through Normalize,
 * Trim silence and Voice changer through the bounded take pipeline, then
 * plays as streamed audition chunks — no full-take decode and no single
 * full-region AudioBuffer.
 */
const expect = baseExpect.configure({ timeout: 30_000 });

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
  await page.addInitScript(() => {
    const store = window as any;
    store.__decodeCalls = [];
    store.__bufferCalls = [];
    store.__sourceStarts = [];
    const proto = window.AudioContext?.prototype;
    if (!proto) return;
    const originalDecode = proto.decodeAudioData;
    proto.decodeAudioData = function (...args: any[]) {
      store.__decodeCalls.push(
        (args[0] as ArrayBuffer | undefined)?.byteLength ?? null,
      );
      return originalDecode.apply(this, args as any);
    };
    const originalCreateBuffer = proto.createBuffer;
    proto.createBuffer = function (
      channels: number,
      length: number,
      sampleRate: number,
    ) {
      store.__bufferCalls.push({ channels, length, sampleRate });
      return originalCreateBuffer.call(this, channels, length, sampleRate);
    };
    const originalCreateSource = proto.createBufferSource;
    proto.createBufferSource = function (...args: any[]) {
      const node = originalCreateSource.apply(this, args as any);
      const originalStart = node.start.bind(node);
      node.start = (...startArgs: any[]) => {
        store.__sourceStarts.push(startArgs[0] ?? 0);
        return originalStart(...(startArgs as []));
      };
      return node;
    };
  });
});

/** Put a quiet, silence-padded WAV take on the Vocal Suite input. */
async function injectWavTake(page: Page): Promise<number> {
  return page.evaluate(() => {
    const sampleRate = 8000;
    const frames = sampleRate * 4;
    const bytes = new Uint8Array(44 + frames * 2);
    const view = new DataView(bytes.buffer);
    const tag = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i++) {
        view.setUint8(offset + i, value.charCodeAt(i));
      }
    };
    tag(0, 'RIFF');
    view.setUint32(4, 36 + frames * 2, true);
    tag(8, 'WAVE');
    tag(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, frames * 2, true);
    for (let frame = 0; frame < frames; frame++) {
      const t = frame / sampleRate;
      // Silence outside 0.5 s..3.5 s so Trim silence has edges to remove; a
      // quiet tone so Normalize has gain to apply.
      const audible = t >= 0.5 && t <= 3.5;
      const value = audible ? Math.sin(t * Math.PI * 2 * 220) * 0.05 : 0;
      view.setInt16(44 + frame * 2, Math.round(value * 0x7fff), true);
    }
    const el = document.querySelector('app-vocal-suite');
    const component = (window as any).ng.getComponent(el);
    component.micService.recordedBlob.set(
      new Blob([bytes], { type: 'audio/wav' }),
    );
    (window as any).__vs = component;
    return component.takeBlob()?.size ?? 0;
  });
}

async function waitForIdle(page: Page): Promise<void> {
  await page.waitForFunction(
    () => (window as any).__vs && !(window as any).__vs.isProcessingTake(),
    undefined,
    { timeout: 30_000 },
  );
}

test('edits a WAV take and auditions it in the browser without decoding it', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/studio-classic?view=vocal-suite');
  await expect(page.locator('app-vocal-suite')).toBeVisible({ timeout: 60_000 });

  const originalSize = await injectWavTake(page);
  expect(originalSize).toBeGreaterThan(44);

  await page.getByRole('tab', { name: 'Step 3: edit' }).click();
  const editActions = page.getByRole('group', { name: 'Vocal edit actions' });
  await expect(editActions).toBeVisible();

  // Clear anything the Studio boot decoded before touching the take.
  await page.evaluate(() => {
    (window as any).__decodeCalls = [];
    (window as any).__bufferCalls = [];
    (window as any).__sourceStarts = [];
  });

  // 1. Normalize: quiet take becomes louder, still a WAV blob.
  await page.getByRole('button', { name: 'Normalize recording loudness' }).click();
  await waitForIdle(page);
  const afterNormalize = await page.evaluate(() => {
    const component = (window as any).__vs;
    const blob = component.workingTakeBlob() as Blob;
    return {
      status: component.takeStatus() as string | null,
      size: blob?.size ?? 0,
      type: blob?.type ?? '',
      duration: component.editedTakeDuration() as number,
    };
  });
  expect(afterNormalize.status).toMatch(/normal/i);
  expect(afterNormalize.size).toBe(originalSize);

  // 2. Trim silence: the 0.5 s silent edges are removed, so the take shrinks.
  await page.getByRole('button', { name: 'Trim silence from recording edges' }).click();
  await waitForIdle(page);
  const afterTrim = await page.evaluate(() => {
    const component = (window as any).__vs;
    const blob = component.workingTakeBlob() as Blob;
    return {
      status: component.takeStatus() as string | null,
      size: blob?.size ?? 0,
    };
  });
  expect(afterTrim.status).toMatch(/trim/i);
  expect(afterTrim.size).toBeLessThan(originalSize);

  // 3. Voice changer: the edited take is pitch-shifted without decoding.
  await page.getByRole('button', { name: 'Voice changer: deep voice' }).click();
  await waitForIdle(page);
  const afterShift = await page.evaluate(() => {
    const component = (window as any).__vs;
    const blob = component.workingTakeBlob() as Blob;
    return {
      status: component.takeStatus() as string | null,
      size: blob?.size ?? 0,
      decodeCalls: (window as any).__decodeCalls as unknown[],
    };
  });
  expect(afterShift.status).toMatch(/voice|pitch|shift/i);
  expect(afterShift.size).toBeGreaterThan(44);
  expect(afterShift.decodeCalls).toEqual([]);

  // 4. Audition the edited take alone (solo, no transport) as streamed chunks.
  await page
    .getByRole('button', {
      name: 'Switch the audition between the take alone and the full mix',
    })
    .click();
  await expect(
    page.getByRole('button', {
      name: 'Switch the audition between the take alone and the full mix',
    }),
  ).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => {
    (window as any).__bufferCalls = [];
    (window as any).__sourceStarts = [];
  });

  await page
    .getByRole('button', {
      name: "Audition the edited take over the song's mix",
    })
    .click();
  await page.waitForFunction(() => (window as any).__vs?.isAuditioning() === true);
  // Let the lookahead window (1.5 s) schedule several chunks.
  await page.waitForTimeout(500);

  const audition = await page.evaluate(() => {
    const component = (window as any).__vs;
    const blob = component.workingTakeBlob() as Blob;
    const ctx = component.audioEngine.ctx as AudioContext;
    return {
      isAuditioning: component.isAuditioning() as boolean,
      takeSize: blob?.size ?? 0,
      sampleRate: ctx.sampleRate,
      regionSeconds: component.editedTakeDuration() || (blob.size - 44) / 2 / 8000,
      bufferCalls: (window as any).__bufferCalls as {
        channels: number;
        length: number;
        sampleRate: number;
      }[],
      sourceStarts: (window as any).__sourceStarts as number[],
    };
  });
  expect(audition.isAuditioning).toBe(true);
  // Chunks are 0.25 s of audio at the context rate; a whole edited take (3 s)
  // would be 12 times that.
  const maxChunkFrames = Math.ceil(audition.sampleRate * 0.3);
  const wholeTakeFrames = Math.ceil(
    audition.regionSeconds * audition.sampleRate,
  );
  expect(audition.bufferCalls.length).toBeGreaterThanOrEqual(2);
  expect(
    audition.bufferCalls.every((buffer) => buffer.length <= maxChunkFrames),
  ).toBe(true);
  expect(
    audition.bufferCalls.every(
      (buffer) => buffer.length < wholeTakeFrames * 0.5,
    ),
  ).toBe(true);
  // Chunks are scheduled on the audio clock, in order, at least 2 chunks.
  expect(audition.sourceStarts.length).toBeGreaterThanOrEqual(2);
  expect(audition.sourceStarts[0]).toBeLessThan(60);
  expect(audition.sourceStarts[1]).toBeGreaterThan(audition.sourceStarts[0]);

  await page.getByRole('button', { name: 'Stop the take audition' }).click();
  await page.waitForFunction(
    () => (window as any).__vs?.isAuditioning() === false,
  );

  // The take edit operations never called decodeAudioData in the real browser.
  expect(
    await page.evaluate(() => (window as any).__decodeCalls as unknown[]),
  ).toEqual([]);
  expect(errors).toEqual([]);
});
