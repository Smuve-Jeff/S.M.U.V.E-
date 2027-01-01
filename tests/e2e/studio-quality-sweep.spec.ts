import { test, expect as baseExpect } from '@playwright/test';
import { isPhoneViewport, mockAppApi, seedAuthenticatedSession } from './helpers';

/**
 * The Studio defers its heavy workspaces (`@defer (on viewport)`), so on a cold
 * dev server a view can take a few seconds past first paint to mount. The
 * default 5s assertion budget is shorter than that chunk fetch, which showed up
 * as "app-mixer not found" rather than as a real failure. Assertions are
 * unchanged; only the budget is realistic.
 */
const expect = baseExpect.configure({ timeout: 20_000 });

const views = [
  'arrangement', 'session', 'piano-roll', 'drum-machine', 'channel-rack', 'mixer',
  'effects-rack', 'vocal-suite', 'dj', 'performance', 'mastering', 'ai-produce',
  'sound-browser', 'sound-pad', 'synthesizer', 'chord-editor', 'sampler', 'score',
  'sample-library', 'plugins', 'audio-recorder', 'performer',
];

test.beforeEach(async ({ page }) => {
  await seedAuthenticatedSession(page);
  await mockAppApi(page);
});

for (const view of views) {
  test(`phone Studio canvas and primary controls: ${view}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/studio-classic?view=${view}`);
    await expect(page.locator('[data-studio-workspace]')).toHaveAttribute('data-studio-workspace', view);
    const canvas = page.locator('.studio-primary-canvas');
    await expect(canvas).toBeVisible();
    const geometry = await canvas.boundingBox();
    expect(geometry!.width).toBeGreaterThan(300);
    expect(geometry!.height).toBeGreaterThan(180);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await expect(page.getByRole('button', { name: 'Start playback (Space)', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop playback (returns to bar 1)', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

// Tablet sizes: portrait keeps the mobile navigation while landscape uses the
// desktop shell with a much shorter central canvas (344px at 1024x768).
const tabletViewports = [
  { name: 'tablet portrait', width: 820, height: 1180 },
  { name: 'tablet landscape', width: 1024, height: 768 },
];

// Regression checks for the tablet-landscape layout pass: these panes used to
// collapse to a few pixels (or a three-row header) inside the 344px canvas.
const tabletPaneChecks: Record<string, { selector: string; minHeight?: number; maxHeight?: number }> = {
  'drum-machine': { selector: '.dm-body', minHeight: 80 },
  'sound-browser': { selector: '.sb-list', minHeight: 180 },
  'sample-library': { selector: '.sl-grid', minHeight: 180 },
  'effects-rack': { selector: '.er-body', minHeight: 180 },
  'channel-rack': { selector: '.channel-rack-list', minHeight: 180 },
  'piano-roll': { selector: '.pr-header', maxHeight: 120 },
  score: { selector: '.score-scroll', minHeight: 180 },
};

// Deep-link boot for every view runs in the phone loop above. The tablet
// sizes switch views in place so each view keeps its full layout check
// without a fresh app boot.
for (const viewport of tabletViewports) {
  test(`${viewport.name} Studio canvas and primary controls: every view`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/studio-classic?view=arrangement');
    const workspace = page.locator('[data-studio-workspace]');
    const canvas = page.locator('.studio-primary-canvas');
    await expect(workspace).toHaveAttribute('data-studio-workspace', 'arrangement');
    await expect(canvas).toBeVisible();

    let activeView = 'arrangement';
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(`${activeView}: ${error.message}`));

    for (const view of views) {
      activeView = view;
      await page.evaluate((target) => {
        const studio = (window as any).ng.getComponent(
          document.querySelector('app-studio'),
        );
        studio.setActiveView(target);
      }, view);
      await expect(workspace).toHaveAttribute('data-studio-workspace', view);
      await expect(canvas).toBeVisible();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const geometry = await canvas.boundingBox();
      expect.soft(geometry!.width, `${view} canvas width`).toBeGreaterThan(600);
      expect.soft(geometry!.height, `${view} canvas height`).toBeGreaterThan(180);
      expect.soft(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        `${view} page horizontal overflow`,
      ).toBeLessThanOrEqual(1);
      await expect(page.getByRole('button', { name: 'Start playback (Space)', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Stop playback (returns to bar 1)', exact: true })).toBeVisible();
      if (viewport.width === 1024 && tabletPaneChecks[view]) {
        const check = tabletPaneChecks[view];
        const height = await page.locator(check.selector).first().evaluate((el) => el.clientHeight);
        if (check.minHeight !== undefined) {
          expect.soft(height, `${view} pane below min height`).toBeGreaterThan(check.minHeight);
        }
        if (check.maxHeight !== undefined) {
          expect.soft(height, `${view} pane above max height`).toBeLessThan(check.maxHeight);
        }
      }
    }
    expect(errors).toEqual([]);
  });
}

test('workspace save failures stay visible and exported bundles restore project state', async ({ page }) => {
  await page.goto('/studio-classic?view=mixer');
  await expect(page.locator('app-mixer')).toBeVisible();
  const failure = await page.evaluate(async () => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    const workspace = studio.projectWorkspace;
    // Keep the simulated failure on screen until Retry save is clicked; a
    // scheduled autosave would otherwise clear it and detach the button.
    workspace.autoSaveEnabled.set(false);
    const storage = workspace.storage;
    const original = storage.saveItem.bind(storage);
    workspace.updateMetadata({ name: 'Quality Sweep Session' });
    storage.saveItem = async () => { throw new Error('QA simulated disk full'); };
    try {
      const saved = await studio.saveProject();
      return { saved, dirty: workspace.isDirty(), error: workspace.persistenceError() };
    } finally { storage.saveItem = original; }
  });
  expect(failure).toEqual({ saved: false, dirty: true, error: 'QA simulated disk full' });
  await expect(page.getByRole('alert').filter({ hasText: 'QA simulated disk full' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry save', exact: true }).click();
  await expect(page.locator('.studio-save-warning')).toHaveCount(0);
  await expect(page.locator('.studio-project-status')).toBeVisible();
  await expect(page.locator('.studio-project-status')).toContainText('Saved locally');

  const roundtrip = await page.evaluate(async () => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    const workspace = studio.projectWorkspace;
    const trackId = studio.musicManager.tracks()[0].id;
    const lane = workspace.automationService.addLane(trackId, 'volume');
    workspace.automationService.addPoint(lane.id, 0, 0.45);
    studio.musicManager.structure.set([{ id: 'verse', name: 'Verse', start: 0, length: 8 }]);
    workspace.projectNotes.set('QA session notes');
    const bundle = JSON.parse(JSON.stringify(workspace.createSnapshot()));
    const before = studio.musicManager.tracks();
    const invalid = await workspace.importProjectBundle({ metadata: {}, tracks: [] });
    const unchanged = studio.musicManager.tracks() === before;
    workspace.automationService.lanes.set([]);
    workspace.projectNotes.set('');
    const restored = await workspace.importProjectBundle(bundle);
    return { invalid, unchanged, restored, lanes: workspace.automationService.lanes(), structure: studio.musicManager.structure(), notes: workspace.projectNotes() };
  });
  expect(roundtrip.invalid).toBe(false);
  expect(roundtrip.unchanged).toBe(true);
  expect(roundtrip.restored).toBe(true);
  expect(roundtrip.lanes).toHaveLength(1);
  expect(roundtrip.structure).toEqual([{ id: 'verse', name: 'Verse', start: 0, length: 8 }]);
  expect(roundtrip.notes).toBe('QA session notes');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export project bundle', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^Quality_Sweep_Session_v\d+\.smuve$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const artifact = JSON.parse(
    readArchiveEntry(Buffer.concat(chunks), 'project.json').toString('utf8'),
  );
  expect(artifact.metadata.name).toBe('Quality Sweep Session');
  expect(artifact.automation.lanes).toHaveLength(1);
  expect(artifact.notes).toBe('QA session notes');
});

test('WAV export downloads RIFF PCM and honors track gain and mute in a real offline context', async ({ page }) => {
  await page.goto('/studio-classic?view=mixer');
  await expect(page.locator('app-mixer')).toBeVisible();
  const render = await page.evaluate(async () => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    const transport = (window as any).ng.getComponent(document.querySelector('app-transport-bar'));
    const exporter = transport.exportService;
    const manager = studio.musicManager;
    const source = { ...manager.tracks()[0], type: 'midi', clips: [], muted: false, soloed: false, gain: 0,
      notes: [{ id: 'qa-note', midi: 60, step: 0, length: 4, velocity: 0.8 }], synthParams: { type: 'sine' } };
    manager.activeLoopBars.set(1);
    manager.tracks.set([source]);
    const silent = await exporter.renderProjectOffline();
    const silentPeak = Math.max(...silent.getChannelData(0).subarray(0, 44100).map(Math.abs));
    manager.tracks.set([{ ...source, gain: 0.8 }]);
    const audible = await exporter.renderProjectOffline();
    const audiblePeak = Math.max(...audible.getChannelData(0).subarray(0, 44100).map(Math.abs));
    return { silentPeak, audiblePeak };
  });
  expect(render.silentPeak).toBe(0);
  expect(render.audiblePeak).toBeGreaterThan(0.01);
  // Export lives in the transport bar's secondary studio-controls panel.
  await page.getByLabel(/^Studio controls — click volume/).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export WAV', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.wav$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.subarray(8, 12).toString()).toBe('WAVE');
  expect(bytes.length).toBeGreaterThan(44);
});

test('real offline render voices an audible synth patch and applies its filter cutoff', async ({ page }) => {
  await page.goto('/studio-classic?view=mixer');
  await expect(page.locator('app-mixer')).toBeVisible();
  const result = await page.evaluate(async () => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    const transport = (window as any).ng.getComponent(document.querySelector('app-transport-bar'));
    const exporter = transport.exportService;
    const manager = studio.musicManager;
    const base = {
      ...manager.tracks()[0],
      instrumentId: 'analog-warmth',
      type: 'midi',
      clips: [],
      muted: false,
      soloed: false,
      gain: 0.8,
      notes: [{ id: 'qa-voice', midi: 57, step: 0, length: 8, velocity: 0.9 }],
      synthParams: {
        type: 'sawtooth',
        oscillator: 'sawtooth',
        cutoff: 12000,
        q: 1,
        attack: 0.005,
        decay: 0.08,
        sustain: 0.7,
        release: 0.12,
      },
    };
    const analyze = (buffer: AudioBuffer) => {
      const data = buffer.getChannelData(0);
      const start = Math.floor(buffer.sampleRate * 0.03);
      const end = Math.min(data.length, Math.floor(buffer.sampleRate * 0.45));
      let sum = 0;
      let diff = 0;
      let peak = 0;
      for (let i = start; i < end; i++) {
        const value = data[i];
        peak = Math.max(peak, Math.abs(value));
        sum += value * value;
        if (i > start) {
          const delta = value - data[i - 1];
          diff += delta * delta;
        }
      }
      return {
        rms: Math.sqrt(sum / Math.max(1, end - start)),
        peak,
        brightness: sum > 0 ? diff / sum : 0,
      };
    };

    manager.activeLoopBars.set(1);
    manager.tracks.set([base]);
    const bright = analyze(await exporter.renderProjectOffline());
    manager.tracks.set([
      { ...base, synthParams: { ...base.synthParams, cutoff: 120 } },
    ]);
    const dark = analyze(await exporter.renderProjectOffline());
    return { bright, dark };
  });

  expect(result.bright.rms).toBeGreaterThan(0.01);
  expect(result.bright.peak).toBeGreaterThan(0.05);
  expect(result.bright.brightness).toBeGreaterThan(result.dark.brightness * 3);
  expect(result.dark.rms).toBeGreaterThan(0);
});

test('live Tone synth produces audible audio through the live engine graph', async ({ page }) => {
  await page.goto('/studio?view=performer');
  await expect(page.locator('app-performer')).toBeVisible();
  // A real click gives this page its own user gesture before any AudioContext
  // starts; the test must not inherit a gesture from another tab.
  await page.locator('app-performer .perf-header h1').click();
  const result = await page.evaluate(async () => {
    const performer = (window as any).ng.getComponent(
      document.querySelector('app-performer'),
    );
    const live = performer.liveEngine;
    await live.resumeContext();
    await live.initialize();
    await live.setInstrument('analog-warmth');
    const ctx = live.audioEngine.ctx as AudioContext;
    if (ctx.state === 'suspended') await ctx.resume();

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    // Tap after the Tone filter and panner so this measures the real synth.
    live.outputNode.connect(analyser);
    const sample = () => {
      const buffer = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      let peak = 0;
      for (const value of buffer) {
        sum += value * value;
        peak = Math.max(peak, Math.abs(value));
      }
      return { rms: Math.sqrt(sum / buffer.length), peak };
    };

    const silence = sample();
    live.triggerNoteStart(57, 0.9);
    await new Promise((resolve) => setTimeout(resolve, 220));
    const during = sample();
    live.triggerNoteEnd(57);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const after = sample();
    try {
      live.outputNode.disconnect(analyser);
    } catch {
      /* already detached */
    }
    return {
      state: ctx.state,
      preset: live.activeInstrument(),
      activated:
        (navigator as any).userActivation?.hasBeenActive ?? true,
      silence,
      during,
      after,
    };
  });

  expect(result.state).toBe('running');
  expect(result.preset).toBe('analog-warmth');
  expect(result.activated).toBe(true);
  expect(result.silence.peak).toBeLessThan(0.01);
  expect(result.during.rms).toBeGreaterThan(0.02);
  expect(result.during.peak).toBeGreaterThan(0.05);
  expect(result.after.rms).toBeLessThan(result.during.rms * 0.25);
});

test('engine loop schedules the selected region and meter sweep reports representative timing', async ({ page }) => {
  await page.goto('/studio-classic?view=mixer');
  await expect(page.locator('app-mixer')).toBeVisible();
  const results = await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    const mixer = (window as any).ng.getComponent(document.querySelector('app-mixer'));
    const engine = studio.audioEngine;
    const schedule = engine.onScheduleStep;
    const steps: number[] = [];
    engine.onScheduleStep = (step: number) => steps.push(step);
    engine.setPlaybackLoop(16, 20);
    engine.playbackLoopEnabled.set(true);
    engine.songEnded.set(false);
    engine.isPlaying.set(true);
    for (let tick = 0; tick < 6; tick++) engine.handleTick(tick, engine.ctx.currentTime, 0.1);
    engine.stop();
    engine.playbackLoopEnabled.set(false);
    engine.setPlaybackLoop(null, null);
    engine.onScheduleStep = schedule;
    const original = mixer.tracks();
    mixer.tracks.set(Array.from({ length: 32 }, (_, i) => ({ ...original[0], id: `bench-${i}`, name: `Track ${i}` })));
    mixer.updateMeters();
    const buffer = mixer.analyserBuffers.get('bench-0');
    const rounds: number[] = [];
    for (let round = 0; round < 5; round++) {
      const start = performance.now();
      for (let update = 0; update < 1000; update++) mixer.updateMeters();
      rounds.push(performance.now() - start);
    }
    const reused = buffer === mixer.analyserBuffers.get('bench-0');
    const bounded = Object.values(mixer.trackLevels()).every((value: any) => value >= 0 && value <= 1);
    mixer.tracks.set(original);
    mixer.updateMeters();
    return { steps, rounds, reused, bounded, remainingMeters: mixer.analyserMap.size, tracks: original.length };
  });
  expect(results.steps).toEqual([16, 17, 18, 19, 16, 17]);
  expect(results.reused).toBe(true);
  expect(results.bounded).toBe(true);
  expect(results.remainingMeters).toBe(results.tracks);
  console.log('32-track mixer / 1,000 updates in ms:', results.rounds);
});

test('automation curves add, edit, and delete arrangement keyframes', async ({ page }) => {
  await page.goto('/studio-classic?view=arrangement');
  await expect(page.locator('[data-studio-workspace]')).toHaveAttribute('data-studio-workspace', 'arrangement');
  // The seeded session opens in beginner mode, which swaps the arrangement
  // view for the wizard — switch to pro mode first.
  await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    studio.uiService.beginnerMode.set(false);
  });

  const arrangementHandle = await page
    .locator('app-arrangement-view:visible')
    .first()
    .elementHandle();
  await arrangementHandle!.evaluate((element) => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    const manager = studio.musicManager;
    if (manager.tracks().length === 0) manager.addTrack('QA Automation', 'grand-piano');
    manager.selectedTrackId.set(manager.tracks()[0].id);
    (window as any).ng.getComponent(element).showAutomation.set(true);
  });

  await expect(page.locator('.automation-editor:visible')).toBeVisible();
  await page.locator('.automation-add-btn:visible').click();
  await expect(page.locator('.automation-lane:visible')).toHaveCount(1);

  // Clicking the lane canvas adds a keyframe through the real pointer path.
  await page.evaluate(() => {
    const svg = document.querySelector('.automation-canvas') as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    svg.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: rect.left + 120,
        clientY: rect.top + rect.height / 2,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.locator('.automation-point')).toHaveCount(1);

  const state = await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    return studio.projectWorkspace.automationService.lanes();
  });
  expect(state).toHaveLength(1);
  expect(state[0].points).toHaveLength(1);
  expect(state[0].points[0].time).toBeGreaterThan(0);

  // Right-click deletes the keyframe.
  await page.evaluate(() => {
    document
      .querySelector('.automation-point')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
  await expect(page.locator('.automation-point')).toHaveCount(0);
});

test('MIDI import creates a Studio track from a Standard MIDI File', async ({ page }) => {
  await page.goto('/studio-classic?view=arrangement');
  await expect(page.locator('[data-studio-workspace]')).toHaveAttribute('data-studio-workspace', 'arrangement');
  const before = await page.evaluate(
    () => (window as any).ng.getComponent(document.querySelector('app-studio')).musicManager.tracks().length,
  );

  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'S.M.U.V.E. Stage — tap to open project menu' }).click();
  await page.locator('.comp-project-menu-item', { hasText: 'Import MIDI' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'qa-sweep.mid', mimeType: 'audio/midi', buffer: midiFixture() });

  // The Studio runs its snackbars in quiet mode: a plain success confirmation
  // is recorded in the Activity panel instead of painting a toast over the
  // workspace, so assert the surface that actually carries the report.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const studio = (window as any).ng.getComponent(
          document.querySelector('app-studio'),
        );
        return studio
          .actionLog()
          .some((entry: any) =>
            String(entry.message).includes('Imported 1 MIDI track'),
          );
      }),
    )
    .toBe(true);
  const after = await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    const tracks = studio.musicManager.tracks();
    const imported = tracks[tracks.length - 1];
    return { count: tracks.length, name: imported.name, notes: imported.notes.length, firstStep: imported.notes[0]?.step };
  });
  expect(after.count).toBe(before + 1);
  expect(after.name).toBe('QA Sweep');
  expect(after.notes).toBe(2);
  expect(after.firstStep).toBe(0);
});

test('Performance pad MIDI mapping panel edits and stores a pad note', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/studio-classic?view=performance');
  const perf = page.locator('app-performance-mode');
  await expect(perf).toBeVisible();

  await perf.locator('.performance-midi-toggle').click();
  await expect(perf.locator('.perf-midi-panel')).toBeVisible();
  await expect(perf.locator('.perf-midi-title')).toHaveText('MIDI NOTE MAP');
  await expect(perf.locator('.perf-midi-row')).toHaveCount(8);

  const firstSlider = perf.locator('.perf-midi-slider').first();
  await firstSlider.evaluate((element: HTMLInputElement) => {
    element.value = '42';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(perf.locator('.perf-midi-row').first().locator('.perf-midi-number')).toHaveText('42');
  const stored = await page.evaluate(() => {
    const raw = localStorage.getItem('smuve_performance_pad_midi_map_v1');
    return raw ? JSON.parse(raw) : null;
  });
  expect(stored).not.toBeNull();
  expect(Object.values(stored.pads as Record<string, number>)).toContain(42);
});

test('Effects Rack modulation matrix saves several LFO routes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/studio-classic?view=effects-rack');
  const rack = page.locator('app-effects-rack-ui');
  await expect(rack.locator('.effects-rack-mod-matrix')).toBeVisible();
  const rows = rack.locator('.effects-rack-mod-row');
  await expect(rows).toHaveCount(4);

  const cutoff = rack.locator('input[aria-label^="LFO cutoff matrix depth"]');
  await cutoff.evaluate((element: HTMLInputElement) => {
    element.value = '0.25';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const pitch = rack.locator('input[aria-label^="LFO pitch matrix depth"]');
  await pitch.evaluate((element: HTMLInputElement) => {
    element.value = '0.5';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });

  await expect
    .poll(() =>
      page.evaluate(() => {
        const studio = (window as any).ng.getComponent(
          document.querySelector('app-studio'),
        );
        return studio.musicManager.selectedTrack()?.synthParams?.lfo?.routes ?? null;
      }),
    )
    .toEqual({ cutoff: 0.25, pitch: 0.5, volume: 0, pan: 0 });
  await expect(rows.nth(0)).toContainText('25%');
  await expect(rows.nth(1)).toContainText('50%');
});

for (const viewport of [
  { width: 740, height: 360 },
  { width: 667, height: 375 },
  { width: 844, height: 390 },
  { width: 1440, height: 900 },
]) {
  test.describe(`classic project menu at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: isPhoneViewport(viewport) });
    test(`classic project menu stays inside short landscape viewports at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/studio-classic?view=arrangement');
    await expect(page.locator('.comp-shell')).toBeVisible();
    await page.evaluate(() => {
      const studio = (window as any).ng.getComponent(
        document.querySelector('app-studio'),
      );
      studio.headerCollapsed.set(false);
    });
    await page
      .getByRole('button', { name: 'S.M.U.V.E. Stage — tap to open project menu', exact: true })
      .click();
    const menu = page.locator('.comp-project-menu');
    await expect(menu).toBeVisible();
    await expect
      .poll(() =>
        menu.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            rect.top >= 0 &&
            rect.bottom <= innerHeight &&
            getComputedStyle(element).overflowY === 'auto'
          );
        }),
      )
      .toBe(true);
    });
  });
}

test('safe-area insets keep classic Studio chrome clear of the notch', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'safe-area inset override needs Chromium CDP',
  );
  const cdp = await context.newCDPSession(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/studio-classic?view=arrangement');
  await expect(page.locator('.comp-shell')).toBeVisible();
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 47, bottom: 34, left: 0, right: 0 },
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const shell = document.querySelector('.comp-shell');
        const topbar = document.querySelector('.comp-topbar')?.getBoundingClientRect();
        const bottomBar = document.querySelector('.comp-bottombar');
        const bottom = bottomBar?.getBoundingClientRect();
        const tabs = Array.from(
          document.querySelectorAll('.comp-bottombar .comp-tab'),
        ).map((tab) => tab.getBoundingClientRect());
        if (!shell || !topbar || !bottomBar || !bottom || tabs.length === 0) {
          return false;
        }
        return (
          getComputedStyle(shell).paddingTop === '47px' &&
          getComputedStyle(bottomBar).paddingBottom === '34px' &&
          topbar.top >= 47 &&
          bottom.bottom <= innerHeight &&
          Math.max(...tabs.map((tab) => tab.bottom)) <=
            innerHeight - 34 + 0.5 &&
          document.documentElement.scrollWidth - innerWidth <= 1
        );
      }),
    )
    .toBe(true);

  await page.setViewportSize({ width: 667, height: 375 });
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 0, bottom: 21, left: 47, right: 47 },
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const shell = document.querySelector('.comp-shell');
        const topbar = document
          .querySelector('.comp-topbar')
          ?.getBoundingClientRect();
        const bottom = document
          .querySelector('.comp-bottombar')
          ?.getBoundingClientRect();
        if (!shell || !topbar || !bottom) return false;
        const cs = getComputedStyle(shell);
        const safeLeft = 47;
        const safeRight = innerWidth - 47 + 0.5;
        return (
          cs.paddingLeft === '47px' &&
          cs.paddingRight === '47px' &&
          topbar.left >= safeLeft &&
          topbar.right <= safeRight &&
          bottom.left >= safeLeft &&
          bottom.right <= safeRight &&
          document.documentElement.scrollWidth - innerWidth <= 1
        );
      }),
    )
    .toBe(true);
});

test('cloud version history lists saved versions for the current project', async ({ page }) => {
  await page.goto('/studio-classic?view=arrangement');
  await expect(page.locator('[data-studio-workspace]')).toHaveAttribute('data-studio-workspace', 'arrangement');
  await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    studio.projectWorkspace.updateMetadata({ name: 'Version QA Session' });
  });

  await page.getByRole('button', { name: 'S.M.U.V.E. Stage — tap to open project menu' }).click();
  await page.locator('.comp-project-menu-item', { hasText: 'Version History' }).click();
  await expect(page.locator('.comp-versions-panel')).toHaveClass(/comp-panel-open/);
  await expect(page.locator('.comp-versions-hint')).toBeVisible();

  await page.getByRole('button', { name: 'Save a new cloud version' }).click();
  await expect(page.locator('.comp-versions-row').first()).toBeVisible({ timeout: 15000 });
  const rows = await page.locator('.comp-versions-meta').allTextContents();
  expect(rows.join(' ')).toContain('Version QA Session');
  expect(rows[0]).toContain('v');
});

test('restores a version this device kept when the cloud is unreachable', async ({ page }) => {
  await page.goto('/studio-classic?view=arrangement');
  await expect(page.locator('[data-studio-workspace]')).toHaveAttribute('data-studio-workspace', 'arrangement');

  // The version is pushed with no cloud to accept it, so the tab keeps its own.
  await page.evaluate(async () => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    studio.projectWorkspace.updateMetadata({ name: 'Restore QA Session' });
    await studio.pushVersionSnapshot();
  });

  // Move the set on, so a restore is something the page can show.
  await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    studio.projectWorkspace.updateMetadata({ name: 'Mutated Session' });
  });
  await expect(page.locator('.comp-brand-tag')).toHaveText('Mutated Session');

  await page.getByRole('button', { name: 'S.M.U.V.E. Stage — tap to open project menu' }).click();
  await page.locator('.comp-project-menu-item', { hasText: 'Version History' }).click();

  const row = page.locator('.comp-versions-row').first();
  await expect(row).toContainText('Restore QA Session');
  await row.getByRole('button', { name: 'Restore' }).click();

  await expect(page.getByText('Restore version?')).toBeVisible();
  await page.getByRole('button', { name: 'Restore version' }).click();

  await expect(page.locator('.comp-brand-tag')).toHaveText('Restore QA Session');
});

test('audio import tempo-match stretches the clip to the project tempo', async ({ page }) => {
  await page.goto('/studio-classic?view=arrangement');
  await expect(page.locator('[data-studio-workspace]')).toHaveAttribute('data-studio-workspace', 'arrangement');
  await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    studio.uiService.beginnerMode.set(false);
    studio.audioEngine.tempo.set(100);
    studio.showImportPanel.set(true);
  });

  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import audio files' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'qa-loop.wav', mimeType: 'audio/wav', buffer: wavFixture() });

  const matchRow = page
    .locator('.comp-import-slider-row')
    .filter({ hasText: 'Match BPM' });
  await expect(matchRow).toBeVisible();
  await page.getByLabel('Source tempo of the imported audio').fill('80');
  await page.getByRole('button', { name: 'Stretch the import to the project tempo' }).click();

  // Studio snackbars run in quiet mode, so the confirmation lands in the
  // activity log rather than over the workspace.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const studio = (window as any).ng.getComponent(
          document.querySelector('app-studio'),
        );
        return studio
          .actionLog()
          .some((entry: any) => String(entry.message).includes('Stretch set to'));
      }),
    )
    .toBe(true);
  const ratio = await page.evaluate(() => {
    const studio = (window as any).ng.getComponent(document.querySelector('app-studio'));
    return studio.audioImport.selectedAudio().stretchRatio;
  });
  expect(ratio).toBeCloseTo(0.8, 2); // 80 BPM source into a 100 BPM project
});

test('piano-roll drag snaps to the grid instead of leaving fractional steps', async ({ page }) => {
  await page.goto('/studio-classic?view=piano-roll');
  await expect(page.locator('.piano-roll-surface')).toBeVisible();
  // The piano roll is @defer-loaded; wait for the real component instance.
  const handle = await page
    .locator('app-piano-roll')
    .first()
    .elementHandle({ timeout: 15000 });

  const result = await handle!.evaluate((element) => {
    const roll = (window as any).ng.getComponent(element);
    const manager = roll.musicManager;
    const trackId = manager.selectedTrackId() ?? manager.addTrack('QA Roll', 'grand-piano');
    manager.tracks.update((tracks: any[]) =>
      tracks.map((t) =>
        t.id === trackId
          ? { ...t, notes: [{ id: 'qa-drag', midi: 60, step: 4, length: 1, velocity: 0.8 }] }
          : t,
      ),
    );
    manager.selectedTrackId.set(trackId);
    roll.setSnap('1/16');
    roll.selectedNoteIds.set(new Set(['qa-drag']));
    roll.startDraggingSelection(0, 0);
    roll.onPointerMove({ clientX: roll.cellWidth() * 1.6, clientY: -roll.rowHeight(), pointerType: 'mouse' });
    const dragged = roll.selectedTrack().notes[0];
    roll.onPointerUp({ pointerType: 'mouse' });
    return { step: dragged.step, midi: dragged.midi };
  });
  // 4 + 1.6 steps snaps to 6 on the 1/16 grid; the row moves up one semitone.
  expect(result.step).toBe(6);
  expect(result.midi).toBe(61);
});

test('phone piano roll keeps note utilities reachable and usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/studio-classic?view=piano-roll');
  const handle = await page
    .locator('app-piano-roll')
    .first()
    .elementHandle({ timeout: 15000 });

  await handle!.evaluate((element) => {
    const roll = (window as any).ng.getComponent(element);
    const manager = roll.musicManager;
    const trackId = manager.selectedTrackId() ?? manager.addTrack('QA Phone Roll', 'grand-piano');
    manager.tracks.update((tracks: any[]) =>
      tracks.map((t) =>
        t.id === trackId
          ? { ...t, notes: [{ id: 'qa-phone', midi: 60, step: 0, length: 1, velocity: 0.8 }] }
          : t,
      ),
    );
    manager.selectedTrackId.set(trackId);
    roll.selectedNoteIds.set(new Set(['qa-phone']));
  });

  const inspector = page.locator('.pr-inspector');
  await expect(inspector).toBeVisible();
  // Icon ligature text prefixes the accessible name, so match on visible text.
  await expect(inspector.locator('.pr-inspector-toggle').filter({ hasText: 'Duplicate' })).toBeVisible();
  await expect(inspector.locator('.pr-inspector-toggle').filter({ hasText: 'Delete' })).toBeVisible();
  // The phone strip must not push the page wider than the viewport.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  const notes = await handle!.evaluate((element) => {
    const roll = (window as any).ng.getComponent(element);
    roll.duplicateSelection();
    const afterDuplicate = roll.selectedTrack().notes.length;
    roll.deleteSelection();
    return { afterDuplicate, afterDelete: roll.selectedTrack().notes.length };
  });
  expect(notes.afterDuplicate).toBe(2);
  expect(notes.afterDelete).toBe(1);
});

for (const viewport of [
  { width: 360, height: 640 },
  { width: 844, height: 390 },
  { width: 900, height: 900 },
  { width: 1440, height: 900 },
]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, hasTouch: isPhoneViewport(viewport) });
    test(`Studio menus, mixer and panels remain reachable at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await page.goto('/studio-classic?view=mixer');
    await expect(page.locator('app-mixer')).toBeVisible();

    await expect.poll(() => page.locator('.mix-strip-master').evaluate((masterEl) => {
      const issues: string[] = [];
      for (const button of [...masterEl.querySelectorAll<HTMLElement>('.mix-msr-btn')]) {
        const box = button.getBoundingClientRect();
        const strip = button.closest('.mix-strip')?.getBoundingClientRect();
        if (!strip || box.left < strip.left || box.right > strip.right) {
          issues.push(`master control outside strip: ${(button.textContent ?? '').trim()}`);
        }
        button.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        if (!hit || !button.contains(hit)) {
          issues.push(`master control not reachable: ${(button.textContent ?? '').trim()}`);
        }
      }
      return issues;
    })).toEqual([]);

    // The portrait drawer must close once, not close then toggle open again.
    const drawerOpener = page.getByRole('tab', { name: 'Open Studio view drawer and tools', exact: true });
    if (await drawerOpener.isVisible()) {
      await drawerOpener.click();
      // The drawer opens phone-first with six primary surfaces; the full tool
      // map — where Sampler lives — is one tap away.
      await page.locator('.comp-drawer-all-toggle').click();
      const choice = page.locator('.comp-drawer-grid-btn').filter({ hasText: 'Sampler' });
      await choice.click();
      await expect(page.locator('.comp-drawer')).not.toHaveClass(/comp-drawer-open/);
      await expect(page).toHaveURL(/view=sampler/);
      await expect(page.locator('app-sampler')).toBeVisible();
    }

    // Short landscape starts with a collapsed topbar; reveal it before using
    // the actual project menu trigger, then reach every item by scrolling.
    await page.evaluate(() => (window as any).ng.getComponent(document.querySelector('app-studio')).headerCollapsed.set(false));
    const menuTrigger = page.getByRole('button', { name: 'S.M.U.V.E. Stage — tap to open project menu', exact: true });
    await menuTrigger.click();
    const menu = page.locator('.comp-project-menu');
    await expect(menu).toBeVisible();
    await expect.poll(() => menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    })).toBe(true);
    await expect.poll(() => menu.evaluate((menuEl) => {
      const issues: string[] = [];
      for (const item of [...menuEl.querySelectorAll<HTMLElement>('button')]) {
        item.scrollIntoView({ block: 'center', behavior: 'instant' });
        const rect = item.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        if (!hit || !item.contains(hit)) {
          issues.push(`menu item not reachable: ${(item.textContent ?? '').trim()}`);
        }
      }
      return issues;
    })).toEqual([]);
    await menu.locator('button').filter({ hasText: 'Project Details' }).click();

    const panels = [
      { flag: 'showProjectMetadata', selector: '.comp-meta-panel', close: 'Close project metadata' },
      { flag: 'showAiMixAssistant', selector: '.comp-aimix-panel', close: 'Close AI Mix panel' },
      { flag: 'showSmartRecordingPanel', selector: '.comp-rec-panel', close: 'Close recording panel' },
      { flag: 'showStudioInsights', selector: '.comp-insights-panel', close: 'Close Studio Insights panel' },
      { flag: 'showImportPanel', selector: '.comp-import-panel', close: 'Close import panel' },
      { flag: 'showVersionHistory', selector: '.comp-versions-panel', close: 'Close version history' },
      { flag: 'showSetsBrowser', selector: '.comp-sets-panel', close: 'Close the Sets browser' },
      { flag: 'showAiAssistant', selector: '.ai-shell', close: 'Close S.M.U.V.E. Studio assistant' },
    ];
    for (const { flag, selector, close } of panels) {
      await page.evaluate((flag) => (window as any).ng.getComponent(document.querySelector('app-studio'))[flag].set(true), flag);
      const panel = page.locator(selector);
      await expect.poll(() => panel.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const shell = document.querySelector('.comp-shell')!.getBoundingClientRect();
        return { panel: element.className, rect: rect.toJSON(), shell: shell.toJSON(), inside: rect.left >= shell.left - 1 && rect.right <= shell.right + 1 && rect.top >= shell.top - 1 && rect.bottom <= shell.bottom + 1 };
      })).toMatchObject({ inside: true });
      const closeButton = panel.getByRole('button', { name: close, exact: true });
      await expect.poll(() => closeButton.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return !!hit && element.contains(hit);
      })).toBe(true);
      await expect.poll(() => panel.evaluate((panelEl) => {
        const issues: string[] = [];
        const isVisible = (el: HTMLElement) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return false;
          const style = getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        };
        const controls = [...panelEl.querySelectorAll<HTMLElement>('button, input, select, textarea')]
          .filter((el) => !(el instanceof HTMLInputElement && el.type === 'checkbox'))
          .filter(isVisible);
        for (const control of controls) {
          control.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          const rect = control.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          if (!hit || !control.contains(hit)) {
            const label = control.getAttribute('aria-label') || (control.textContent ?? '').trim().slice(0, 40) || control.tagName;
            issues.push(`panel control not reachable: ${label}`);
          }
        }
        return issues;
      })).toEqual([]);
      await closeButton.click();
      await expect.poll(() => page.evaluate((flag) => (window as any).ng.getComponent(document.querySelector('app-studio'))[flag](), flag)).toBe(false);
    }
    await page.screenshot({ path: testInfo.outputPath('studio-sweep.png') });
    });
  });
}

/** Minimal 16-bit PCM WAV (8000 frames of a sine at 44.1 kHz). */
function wavFixture(): Buffer {
  const samples = 8000;
  const rate = 44100;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    data.writeInt16LE(Math.round(Math.sin(i / 20) * 8000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Minimal valid SMF: conductor-free, one named track with two notes. */
function midiFixture(): Buffer {
  const events = [
    0x00, 0xff, 0x03, 0x08, ...'QA Sweep'.split('').map((c) => c.charCodeAt(0)),
    0x00, 0x90, 0x3c, 0x64, // note on 60
    0x83, 0x60, 0x80, 0x3c, 0x40, // delta 480, note off 60
    0x00, 0x90, 0x40, 0x64, // note on 64
    0x83, 0x60, 0x80, 0x40, 0x40, // delta 480, note off 64
    0x00, 0xff, 0x2f, 0x00, // end of track
  ];
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b,
    (events.length >> 24) & 0xff,
    (events.length >> 16) & 0xff,
    (events.length >> 8) & 0xff,
    events.length & 0xff,
  ];
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 0x01, 0xe0]; // TPQN 480
  return Buffer.from([...header, ...trackHeader, ...events]);
}

/**
 * Pull one entry out of a `.smuve` archive.
 *
 * The bundle is a ZIP (manifest plus one raw Float32 file per audio asset) and
 * `zip.util.ts` writes STORE entries, so the local headers carry everything
 * needed without inflating anything.
 */
function readArchiveEntry(zip: Buffer, name: string): Buffer {
  let offset = 0;
  while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const size = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const entryName = zip
      .subarray(offset + 30, offset + 30 + nameLength)
      .toString('utf8');
    const dataStart = offset + 30 + nameLength + extraLength;
    if (entryName === name) return zip.subarray(dataStart, dataStart + size);
    offset = dataStart + size;
  }
  throw new Error(`The project archive has no ${name} entry.`);
}
