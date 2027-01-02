import { test, expect as baseExpect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * End checks for bounded compressed-take playback and WAV export.
 *
 * Each compressed file is longer than the 10 s compressed decode window and
 * carries trailing encoder padding that the bounded reader trims. Playback
 * schedules the full take in bounded chunks; export renders the kept region
 * through bounded reads. Both must end at the same frame as one full decode,
 * and the last chunk / exported tail must match that decode.
 */

const expect = baseExpect.configure({ timeout: 30_000 });

const CASES = [
  {
    name: 'MP3',
    path: 'src/assets/samples/factory/audio-salamander-a2.mp3',
    mime: 'audio/mpeg',
    frames: 702_741,
    sampleRate: 44_100,
  },
  {
    name: 'Vorbis',
    path: 'tests/e2e/fixtures/long-stem.ogg',
    mime: 'audio/ogg',
    frames: 702_741,
    sampleRate: 44_100,
  },
  {
    name: 'Opus',
    path: 'tests/e2e/fixtures/long-stem.opus',
    mime: 'audio/ogg',
    frames: 764_889,
    sampleRate: 48_000,
  },
  {
    name: 'FLAC',
    path: 'tests/e2e/fixtures/long-stem.flac',
    mime: 'audio/flac',
    frames: 702_741,
    sampleRate: 44_100,
  },
  {
    name: 'M4A AAC',
    path: 'tests/e2e/fixtures/long-stem.m4a',
    mime: 'audio/mp4',
    frames: 702_741,
    sampleRate: 44_100,
  },
] as const;

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
});

/**
 * Install after navigation: Firefox does not expose AudioContext when
 * addInitScript runs, so the probe would not attach there.
 */
const installAudioProbe = (page: Page) =>
  page.evaluate(() => {
    const store = window as any;
    if (store.__audioProbeInstalled) return;
    store.__audioProbeInstalled = true;
    store.__decodeCalls = [];
    store.__auditionChunks = [];
    store.__captureAudition = false;
    const proto = window.AudioContext.prototype;
    const originalDecode = proto.decodeAudioData;
    proto.decodeAudioData = function (...args: any[]) {
      store.__decodeCalls.push(
        (args[0] as ArrayBuffer | undefined)?.byteLength ?? null,
      );
      return originalDecode.apply(this, args as any);
    };
    const originalCreateSource = proto.createBufferSource;
    proto.createBufferSource = function (...args: any[]) {
      const node = originalCreateSource.apply(this, args as any);
      const originalStart = node.start.bind(node);
      node.start = (...startArgs: any[]) => {
        if (store.__captureAudition) {
          store.__auditionChunks.push({
            buffer: node.buffer,
            when: startArgs[0] ?? 0,
            offsetArg: startArgs[1] ?? null,
            durationArg: startArgs[2] ?? null,
            contextTime: this.currentTime,
          });
        }
        return originalStart(...(startArgs as []));
      };
      return node;
    };
  });

const injectTake = (page: Page, bytes: Buffer, mime: string) =>
  page.evaluate(
    ({ base64, type }) => {
      const binary = atob(base64);
      const data = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) data[i] = binary.charCodeAt(i);
      const el = document.querySelector('app-vocal-suite');
      const component = (window as any).ng.getComponent(el);
      component.micService.recordedBlob.set(new Blob([data], { type }));
      (window as any).__vs = component;
      return component.takeBlob()?.size ?? 0;
    },
    { base64: bytes.toString('base64'), type: mime },
  );

const waitForIdle = (page: Page) =>
  page.waitForFunction(
    () => (window as any).__vs && !(window as any).__vs.isProcessingTake(),
    undefined,
    { timeout: 30_000 },
  );

for (const item of CASES) {
  test(`bounded playback and export end at the full decode for ${item.name}`, async ({
    page,
    browserName,
  }) => {
    test.setTimeout(120_000);
    test.skip(
      browserName !== 'chromium',
      'Headless Firefox suspends AudioContext; the bounded audio clock needs a running context',
    );
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const audio = readFileSync(resolve(process.cwd(), item.path));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/studio-classic?view=vocal-suite');
    await expect(page.locator('app-vocal-suite')).toBeVisible({
      timeout: 60_000,
    });
    await installAudioProbe(page);

    const size = await injectTake(page, audio, item.mime);
    expect(size).toBe(audio.length);
    await page.getByRole('tab', { name: 'Step 3: edit' }).click();
    await expect(
      page.getByRole('group', { name: 'Vocal edit actions' }),
    ).toBeVisible();
    await waitForIdle(page);
    await page.evaluate(() => {
      const component = (window as any).__vs;
      component.takeTrim.set({ start: 0, end: 100 });
    });

    const ab = page.getByRole('button', {
      name: 'Switch the audition between the take alone and the full mix',
    });
    if ((await ab.getAttribute('aria-pressed')) === 'true') await ab.click();
    await expect(ab).toHaveAttribute('aria-pressed', 'false');

    await page.evaluate(() => {
      const store = window as any;
      store.__decodeCalls = [];
      store.__auditionChunks = [];
      store.__captureAudition = true;
    });
    await page
      .getByRole('button', {
        name: "Audition the edited take over the song's mix",
      })
      .click();
    await page.waitForFunction(
      () => (window as any).__vs?.isAuditioning() === true,
      undefined,
      { timeout: 30_000 },
    );
    await page.waitForFunction(
      () => (window as any).__vs?.isAuditioning() === false,
      undefined,
      { timeout: 30_000 },
    );
    await page.evaluate(() => {
      (window as any).__captureAudition = false;
    });

    const result = await page.evaluate(
      async ({ base64, expectedFrames, expectedSampleRate }) => {
        const store = window as any;
        const component = store.__vs;
        const chunks = store.__auditionChunks as any[];
        const stoppedAt = component.audioEngine.ctx.currentTime as number;

        // Capture the WAV from downloadRecording() without starting a browser
        // download or a network uplink.
        component.uplinkService.initiateUplink = async () => true;
        component.showUplink?.set?.(false);
        const originalCreate = URL.createObjectURL.bind(URL);
        const originalClick = HTMLAnchorElement.prototype.click;
        URL.createObjectURL = (value: any) => {
          if (value instanceof Blob) store.__exportBlob = value;
          return originalCreate(value);
        };
        HTMLAnchorElement.prototype.click = function () {};
        store.__exportBlob = null;
        let exportError: string | null = null;
        try {
          await component.downloadRecording();
        } catch (error) {
          exportError = String(error);
        }
        URL.createObjectURL = originalCreate;
        HTMLAnchorElement.prototype.click = originalClick;
        component.showUplink?.set?.(false);
        const decodeCalls = (store.__decodeCalls as unknown[]).slice();
        const exportBlob = store.__exportBlob as Blob | null;
        const exportBytes = exportBlob
          ? new Uint8Array(await exportBlob.arrayBuffer())
          : null;

        // One full browser decode at the source sample rate is the reference.
        const bin = atob(base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        const refCtx = new OfflineAudioContext(2, 1, expectedSampleRate);
        const decoded = await refCtx.decodeAudioData(bytes.buffer.slice(0));

        let totalFrames = 0;
        let expectedWhen = chunks.length ? chunks[0].when : 0;
        let maxStartDrift = 0;
        for (const chunk of chunks) {
          const buffer = chunk.buffer as AudioBuffer;
          maxStartDrift = Math.max(
            maxStartDrift,
            Math.abs(chunk.when - expectedWhen),
          );
          expectedWhen += buffer.length / buffer.sampleRate;
          totalFrames += buffer.length;
        }
        const scheduledEnd = expectedWhen;
        const last = chunks[chunks.length - 1];
        const lastBuffer = last.buffer as AudioBuffer;
        const refStart = totalFrames - lastBuffer.length;
        let playbackMax = 0;
        let playbackSum = 0;
        let playbackCount = 0;
        let playbackRms = 0;
        for (let frame = 0; frame < lastBuffer.length; frame += 1) {
          for (let channel = 0; channel < lastBuffer.numberOfChannels; channel += 1) {
            const actual = lastBuffer.getChannelData(channel)[frame];
            const refFrame = refStart + frame;
            if (refFrame < 0 || refFrame >= decoded.length) continue;
            const reference = decoded.getChannelData(channel)[refFrame];
            const difference = Math.abs(actual - reference);
            if (difference > playbackMax) playbackMax = difference;
            playbackSum += difference;
            playbackRms += actual * actual;
            playbackCount += 1;
          }
        }

        let exportInfo: any = null;
        if (exportBytes) {
          const view = new DataView(
            exportBytes.buffer,
            exportBytes.byteOffset,
            exportBytes.byteLength,
          );
          const tag = (offset: number) =>
            new TextDecoder().decode(exportBytes!.subarray(offset, offset + 4));
          const channels = view.getUint16(22, true);
          const rate = view.getUint32(24, true);
          const bits = view.getUint16(34, true);
          const frames = Math.floor((exportBytes.length - 44) / (channels * 2));
          const end = Math.min(frames, decoded.length);
          const start = Math.max(0, end - 4096);
          let max = 0;
          let sum = 0;
          let count = 0;
          for (let frame = start; frame < end; frame += 1) {
            for (let channel = 0; channel < channels; channel += 1) {
              const actual = view.getInt16(
                44 + (frame * channels + channel) * 2,
                true,
              );
              const sample = Math.max(
                -1,
                Math.min(1, decoded.getChannelData(channel)[frame]),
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
          exportInfo = {
            riff: tag(0),
            wave: tag(8),
            bytes: exportBytes.length,
            channels,
            rate,
            bits,
            frames,
            max,
            mean: count ? sum / count : 0,
            count,
          };
        }

        return {
          decodeCalls,
          exportError,
          exportType: exportBlob?.type ?? '',
          chunks: chunks.length,
          totalFrames,
          sourceRate: chunks.length ? chunks[0].buffer.sampleRate : 0,
          maxStartDrift,
          scheduledEnd,
          stoppedAt,
          lastChunkFrames: lastBuffer.length,
          playbackTail: {
            max: playbackMax,
            mean: playbackCount ? playbackSum / playbackCount : 0,
            rms:
              playbackCount > 0
                ? Math.sqrt(playbackRms / playbackCount)
                : 0,
            count: playbackCount,
          },
          exportInfo,
        };
      },
      {
        base64: audio.toString('base64'),
        expectedFrames: item.frames,
        expectedSampleRate: item.sampleRate,
      },
    );

    expect(result.decodeCalls).toEqual([]);
    expect(result.exportError).toBeNull();
    expect(result.chunks).toBeGreaterThan(2);
    expect(result.totalFrames).toBe(item.frames);
    expect(result.sourceRate).toBe(item.sampleRate);
    expect(result.lastChunkFrames).toBeGreaterThan(0);
    expect(result.lastChunkFrames).toBeLessThanOrEqual(
      Math.ceil(item.sampleRate * 0.3),
    );
    expect(result.maxStartDrift).toBeLessThan(1e-6);
    // Playback must not stop before the final scheduled chunk ends.
    expect(result.stoppedAt).toBeGreaterThanOrEqual(result.scheduledEnd - 0.01);
    expect(result.playbackTail.count).toBeGreaterThan(0);
    expect(result.playbackTail.rms).toBeGreaterThan(0.00001);
    expect(result.playbackTail.mean).toBeLessThan(0.001);
    expect(result.playbackTail.max).toBeLessThan(0.01);

    expect(result.exportType).toBe('audio/wav');
    expect(result.exportInfo).not.toBeNull();
    expect(result.exportInfo.riff).toBe('RIFF');
    expect(result.exportInfo.wave).toBe('WAVE');
    expect(result.exportInfo.bits).toBe(16);
    expect(result.exportInfo.channels).toBe(2);
    expect(result.exportInfo.rate).toBe(item.sampleRate);
    expect(result.exportInfo.frames).toBe(item.frames);
    expect(result.exportInfo.count).toBeGreaterThan(0);
    expect(result.exportInfo.mean).toBeLessThan(1);
    expect(result.exportInfo.max).toBeLessThanOrEqual(4);
    expect(errors).toEqual([]);
  });
}
