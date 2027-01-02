import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * The streamed Cinema Engine audio bed in a real browser: a WAV bed loads
 * without decoding, plays through a media element source on the master bus,
 * follows seek/loop/volume, and still lands in an exported video's audio track.
 */

const expectApp = expect.configure({ timeout: 30_000 });

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
  await page.addInitScript(() => {
    const store = window as any;
    store.__decodeCalls = [];
    store.__mediaSources = 0;
    store.__mediaPlayCalls = [];
    store.__mediaPauseCalls = 0;
    store.__resumeCalls = [];
    const proto = window.AudioContext?.prototype;
    if (!proto) return;
    const originalDecode = proto.decodeAudioData;
    proto.decodeAudioData = function (...args: any[]) {
      store.__decodeCalls.push(
        (args[0] as ArrayBuffer | undefined)?.byteLength ?? null,
      );
      return originalDecode.apply(this, args as any);
    };
    const originalResume = proto.resume;
    if (typeof originalResume === 'function') {
      proto.resume = function (...args: any[]) {
        const record: any = { state: this.state, error: null };
        store.__resumeCalls.push(record);
        const result = originalResume.apply(this, args as any);
        if (result && typeof result.catch === 'function') {
          result.catch((error: unknown) => {
            record.error = String(error);
          });
        }
        return result;
      };
    }
    const originalMediaSource = proto.createMediaElementSource;
    proto.createMediaElementSource = function (...args: any[]) {
      store.__mediaSources += 1;
      return originalMediaSource.apply(this, args as any);
    };
    const originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args: any[]) {
      const record: any = {
        currentTime: this.currentTime,
        loop: this.loop,
        error: null,
      };
      store.__mediaPlayCalls.push(record);
      const result = originalPlay.apply(this, args as any);
      if (result && typeof result.catch === 'function') {
        result.catch((error: unknown) => {
          record.error = String(error);
        });
      }
      return result;
    };
    const originalPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.pause = function (...args: any[]) {
      store.__mediaPauseCalls += 1;
      return originalPause.apply(this, args as any);
    };
  });
});

const ingestStill = async (page: Page, name = 'bed-frame.png') => {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d')!;
    const gradient = ctx.createLinearGradient(0, 0, 320, 180);
    gradient.addColorStop(0, '#10b981');
    gradient.addColorStop(1, '#0f172a');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 320, 180);
    return canvas.toDataURL('image/png');
  });
  await page.evaluate(
    ({ dataUrl, name }) => {
      const binary = atob(dataUrl.split(',')[1]);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], name, { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = document.querySelector(
        'input[aria-label="Upload a video or image from this device"]',
      ) as HTMLInputElement | null;
      if (!input) throw new Error('no media input on the lab');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { dataUrl, name },
  );
};

/** A 6 s 48 kHz mono WAV with short tone bursts so the bed has transients. */
const ingestWavBed = async (page: Page) => {
  await page.evaluate(() => {
    (window as any).__decodeCalls = [];
    const sampleRate = 48_000;
    const seconds = 6;
    const frames = sampleRate * seconds;
    const bytes = new Uint8Array(44 + frames * 2);
    const view = new DataView(bytes.buffer);
    const tag = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i += 1) {
        bytes[offset + i] = value.charCodeAt(i);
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
    for (let i = 0; i < frames; i += 1) {
      const t = i / sampleRate;
      const burst = (i % (sampleRate / 2)) < sampleRate / 6;
      const value = burst ? Math.sin(2 * Math.PI * 330 * t) * 0.35 : 0;
      view.setInt16(44 + i * 2, Math.round(value * 32767), true);
    }
    const file = new File([bytes], 'stream-bed.wav', { type: 'audio/wav' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector(
      'input[aria-label="Add a music or voice bed from this device"]',
    ) as HTMLInputElement | null;
    if (!input) throw new Error('no audio overlay input on the lab');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

const readEngine = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector('app-image-video-lab') as any;
    const component = (window as any).ng?.getComponent?.(host);
    const engine = component?.videoEngine;
    const overlay = engine?.audioOverlay?.();
    const element = engine?.audioOverlayElement as HTMLAudioElement | null;
    const gain = engine?.audioOverlayGain as GainNode | null;
    const audioCtx = (engine?.audioEngine?.ctx ?? component?.audioEngine?.ctx) as
      | AudioContext
      | undefined;
    return {
      overlayName: overlay?.name ?? null,
      overlayDuration: overlay?.duration ?? null,
      overlayHasBuffer: !!overlay && Object.prototype.hasOwnProperty.call(overlay, 'buffer'),
      overlayUrl: overlay?.url ?? null,
      transients: engine?.aiVfxTransientTrack?.()?.hits?.length ?? 0,
      isPlaying: engine?.isPlaying?.() ?? false,
      currentTime: engine?.currentTime?.() ?? 0,
      loop: engine?.audioOverlayLoop?.() ?? false,
      volume: engine?.audioOverlayVolume?.() ?? null,
      hasElement: !!element,
      elementPaused: element?.paused ?? null,
      elementTime: element?.currentTime ?? null,
      elementLoop: element?.loop ?? null,
      elementSrc: element?.src ?? null,
      elementReadyState: element?.readyState ?? null,
      elementNetworkState: element?.networkState ?? null,
      elementDuration: element?.duration ?? null,
      elementError: element?.error?.message ?? null,
      hasSource: !!engine?.audioOverlaySource,
      hasMediaSource: !!engine?.audioOverlayMediaSource,
      gainValue: gain?.gain?.value ?? null,
      ctxState: audioCtx?.state ?? null,
      decodeCalls: ((window as any).__decodeCalls ?? []) as unknown[],
      mediaSources: (window as any).__mediaSources as number,
      playCalls: (window as any).__mediaPlayCalls as unknown[],
      resumeCalls: (window as any).__resumeCalls as unknown[],
    };
  });

test('streams a WAV bed through play, seek, loop, volume, and export', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/image-video-lab');
  await expectApp(page.locator('.project-console')).toBeVisible({
    timeout: 60_000,
  });

  await ingestStill(page);
  await expectApp
    .poll(async () => {
      const state = await page.evaluate(() => {
        const host = document.querySelector('app-image-video-lab') as any;
        const component = (window as any).ng?.getComponent?.(host);
        return {
          clips: component?.videoEngine
            ?.tracks?.()
            .reduce((n: number, t: any) => n + t.clips.length, 0),
          duration: component?.videoEngine?.duration?.() ?? 0,
        };
      });
      return state.clips;
    })
    .toBeGreaterThan(0);

  await ingestWavBed(page);
  await expectApp
    .poll(async () => (await readEngine(page)).overlayName)
    .toBe('stream-bed.wav');

  const loaded = await readEngine(page);
  expect(loaded.overlayDuration).toBeCloseTo(6, 1);
  expect(loaded.overlayHasBuffer).toBe(false);
  expect(loaded.overlayUrl).toMatch(/^blob:/);
  expect(loaded.decodeCalls).toEqual([]);
  expect(loaded.transients).toBeGreaterThan(0);
  expect(loaded.hasSource).toBe(false);

  // Play through the real transport button.
  await page
    .locator('.monitor-transport-button.monitor-transport-primary')
    .click();
  await expectApp
    .poll(async () => (await readEngine(page)).elementTime ?? 0, {
      timeout: 10_000,
    })
    .toBeGreaterThan(0.15);
  const playing = await readEngine(page);
  expect(playing.isPlaying).toBe(true);
  expect(playing.hasElement).toBe(true);
  expect(playing.hasMediaSource).toBe(true);
  expect(playing.elementPaused).toBe(false);
  expect(playing.elementLoop).toBe(true);
  expect(playing.elementSrc).toMatch(/^blob:/);
  expect(playing.elementTime ?? 0).toBeGreaterThan(0.15);
  expect(playing.ctxState).toBe('running');
  expect(playing.hasSource).toBe(false);
  expect(playing.playCalls.length).toBeGreaterThan(0);

  // Seek with the monitor scrub control.
  await page.evaluate(() => {
    const scrub = document.querySelector(
      'input[aria-label="Scrub the playhead"]',
    ) as HTMLInputElement;
    scrub.value = '1.5';
    scrub.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expectApp
    .poll(async () => (await readEngine(page)).elementTime ?? 0, {
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(1.45);
  const sought = await readEngine(page);
  expect(sought.currentTime).toBeGreaterThanOrEqual(1.5);
  expect(sought.hasElement).toBe(true);
  expect(sought.elementPaused).toBe(false);
  expect(sought.elementTime ?? 0).toBeLessThan(2.6);

  // Toggle loop off, then back on.
  const loopButton = page.getByRole('button', { name: /Loop · on/ });
  await loopButton.click();
  await page.waitForTimeout(250);
  const loopOff = await readEngine(page);
  expect(loopOff.loop).toBe(false);
  expect(loopOff.elementLoop).toBe(false);
  await page.getByRole('button', { name: /Loop · off/ }).click();
  await page.waitForTimeout(250);
  const loopOn = await readEngine(page);
  expect(loopOn.loop).toBe(true);
  expect(loopOn.elementLoop).toBe(true);

  // Lower the bed fader through the real range control.
  await page.evaluate(() => {
    const slider = document.querySelector(
      'input[aria-label="Audio overlay level"]',
    ) as HTMLInputElement;
    slider.value = '35';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const quiet = await readEngine(page);
  expect(quiet.volume).toBeCloseTo(0.35, 2);
  expect(quiet.gainValue ?? 0).toBeCloseTo(0.35, 1);

  // Export a short WebM with the bed at full level; the exported audio must
  // carry the bed, not silence.
  await page.evaluate(() => {
    const host = document.querySelector('app-image-video-lab') as any;
    const component = (window as any).ng?.getComponent?.(host);
    component.setAudioOverlayLevel(100);
    component.exportCodec.set('webm');
    component.exportWindow.set(1);
    component.exportFps.set(6);
    (window as any).__decodeCalls = [];
  });

  const downloading = page.waitForEvent('download', { timeout: 150_000 });
  await page.getByRole('button', { name: 'EXPORT VIDEO' }).click();
  const download = await downloading;
  const failure = await download.failure();
  if (failure) throw new Error(`Video export download failed: ${failure}`);
  const path = await download.path();
  if (!path) throw new Error('Video export produced no local file');
  const exported = await readFile(path);
  await expectApp
    .poll(async () =>
      page.evaluate(() => {
        const host = document.querySelector('app-image-video-lab') as any;
        return (window as any).ng
          ?.getComponent?.(host)
          ?.isExporting?.();
      }),
    )
    .toBe(false);

  expect(exported.length).toBeGreaterThan(1000);
  expect(exported.includes(Buffer.from('A_OPUS'))).toBe(true);

  // Decode the exported audio with ffmpeg and measure it; a silent or missing
  // bed reads as zero RMS.
  const pcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', path, '-vn', '-f', 'f32le', '-ac', '1', '-ar', '16000', 'pipe:1'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const samples = new Float32Array(
    pcm.buffer,
    pcm.byteOffset,
    Math.floor(pcm.byteLength / 4),
  );
  let energy = 0;
  let peak = 0;
  for (const sample of samples) {
    energy += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  const rms = samples.length > 0 ? Math.sqrt(energy / samples.length) : 0;
  // A full 1 s pass yields about 16 000 samples at 16 kHz; a cut that stops
  // at the first MediaRecorder cluster reads only about 0.3 s.
  expect(samples.length).toBeGreaterThan(10_000);
  expect(rms).toBeGreaterThan(0.01);
  expect(peak).toBeGreaterThan(0.05);

  const afterExport = await readEngine(page);
  expect(afterExport.decodeCalls).toEqual([]);
  expect(errors).toEqual([]);
});
